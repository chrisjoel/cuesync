import {
  extractToken,
  isStaff,
  safeEqual,
  verifyAccessJwt,
  verifyJwt,
  type AccessEnv,
  type AuthEnv,
  type Claims,
} from './auth';
import { FECABI_NEWS_PATH, fecabiNewsResponse } from './fecabi';

export interface Env extends AuthEnv, AccessEnv {
  ORIGIN_URL: string;
  /** secret shared with the cluster: proves a request really came through this Worker */
  ORIGIN_SHARED_SECRET: string;
  QUEUE_ROOM: DurableObjectNamespace;
  RATE_LIMITER: RateLimit;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Headers that identify the caller. Only THIS Worker may set them - clients' versions are deleted. */
const IDENTITY_HEADERS = ['x-user-id', 'x-tenant-id', 'x-roles', 'x-origin-secret', 'x-user-name'];

const SAFE_ID = /^[\w.-]{1,64}$/;

/**
 * Build the request we send to the cluster:
 *  1. copy the client request
 *  2. DELETE any identity header the client tried to forge
 *  3. add the real identity (from the verified JWT) + the shared secret
 */
export function buildUpstreamRequest(
  req: Request,
  env: Env,
  claims: Claims | null,
  upstreamPath?: string,
): Request {
  const url = new URL(req.url);
  const upstream = new Request(env.ORIGIN_URL + (upstreamPath ?? url.pathname) + url.search, req);
  for (const h of IDENTITY_HEADERS) upstream.headers.delete(h);
  upstream.headers.set('x-origin-secret', env.ORIGIN_SHARED_SECRET);
  if (claims) {
    upstream.headers.set('x-user-id', String(claims.sub));
    upstream.headers.set('x-tenant-id', claims.tenant_id);
    upstream.headers.set('x-roles', claims.roles.join(','));
    // Header values must be ASCII: names travel URL-encoded and are capped in length.
    if (typeof claims.name === 'string')
      upstream.headers.set('x-user-name', encodeURIComponent(claims.name.slice(0, 40)));
  }
  return upstream;
}

async function proxy(
  req: Request,
  env: Env,
  claims: Claims | null,
  cacheTtl?: number,
  upstreamPath?: string,
): Promise<Response> {
  const upstream = buildUpstreamRequest(req, env, claims, upstreamPath);
  return fetch(upstream, cacheTtl ? { cf: { cacheEverything: true, cacheTtl } } : undefined);
}

/**
 * Service -> live queue. sync-service validated the ticket and now asks the venue's Durable Object to add the
 * player. Not reachable by players: it needs the shared secret, which only our own services know.
 * It sits BEFORE the rate limiter because it is our own trusted traffic, not user traffic.
 */
async function internalVenueCommand(req: Request, env: Env, venueId: string): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  const given = req.headers.get('x-origin-secret') ?? '';
  if (!env.ORIGIN_SHARED_SECRET || !safeEqual(given, env.ORIGIN_SHARED_SECRET))
    return json(401, { error: 'bad_origin' });
  const tenant = req.headers.get('x-tenant-id');
  if (!tenant || !SAFE_ID.test(tenant)) return json(400, { error: 'missing_tenant' });
  const body = await req.text();
  if (body.length > 4096) return json(413, { error: 'too_large' });
  const stub = env.QUEUE_ROOM.get(env.QUEUE_ROOM.idFromName(`${tenant}:${venueId}`)); // same name as the WebSocket route
  return stub.fetch(
    new Request('https://queue-room/command', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tenant-id': tenant },
      body,
    }),
  );
}

export async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);

  const internal = /^\/internal\/venues\/([\w-]+)\/command$/.exec(url.pathname);
  if (internal) return internalVenueCommand(req, env, internal[1]!);

  // 1. Cheap abuse control BEFORE any cryptography.
  const ip = req.headers.get('cf-connecting-ip') ?? 'unknown';
  const { success } = await env.RATE_LIMITER.limit({ key: ip });
  if (!success) return json(429, { error: 'rate_limited' });

  // 2. FECABI news is read here, from a fixed https URL. The query string is ignored:
  //    this route is not a proxy and cannot be pointed at another host.
  if (url.pathname === FECABI_NEWS_PATH) {
    if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' });
    return fecabiNewsResponse();
  }

  const productPath = /^\/produit(?:\/(.*))?$/.exec(url.pathname);
  if (productPath) {
    const path = productPath[1] ? `/${productPath[1]}` : '/';
    return proxy(req, env, null, undefined, path);
  }

  // 3. Other public read-only routes: cacheable at the edge, no identity forwarded.
  if (req.method === 'GET' && url.pathname.startsWith('/v1/public/')) {
    return proxy(req, env, null, 30);
  }

  // 4. Everything else needs a valid JWT.
  const live = /^\/v1\/venues\/([\w-]+)\/live$/.exec(url.pathname);
  const token = extractToken(req);
  // The query-string token is only tolerated for the WebSocket route.
  const tokenFromQuery = !req.headers.get('authorization') && token !== null;
  if (!token || (tokenFromQuery && !live)) return json(401, { error: 'unauthenticated' });
  const claims = await verifyJwt(token, env);
  if (!claims) return json(401, { error: 'unauthenticated' });

  // 5. Admin routes: staff role in our JWT AND a signed Cloudflare Access assertion.
  //    The assertion is verified (issuer, audience, RS256). A made-up header is rejected.
  //    If ACCESS_TEAM_DOMAIN / ACCESS_AUD are unset, this fails closed.
  if (url.pathname.startsWith('/v1/admin/')) {
    const assertion = req.headers.get('cf-access-jwt-assertion') ?? '';
    if (!isStaff(claims) || !(await verifyAccessJwt(assertion, env)))
      return json(403, { error: 'forbidden' });
  }

  // 6. Realtime: one Durable Object per (tenant, venue).
  if (live) {
    if (req.headers.get('upgrade') !== 'websocket') return json(426, { error: 'websocket_required' });
    const id = env.QUEUE_ROOM.idFromName(`${claims.tenant_id}:${live[1]}`);
    const fwd = new Request(req);
    for (const h of IDENTITY_HEADERS) fwd.headers.delete(h);
    fwd.headers.set('x-user-id', String(claims.sub));
    fwd.headers.set('x-roles', claims.roles.join(','));
    return env.QUEUE_ROOM.get(id).fetch(fwd);
  }

  // 7. Default: proxy to the cluster with the trusted identity headers.
  return proxy(req, env, claims);
}
