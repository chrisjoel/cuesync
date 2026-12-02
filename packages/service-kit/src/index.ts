/**
 * Trust boundary for every backend service.
 *
 * The edge Worker verifies the user's JWT, then forwards the request with identity headers
 * (x-tenant-id, x-user-id, x-user-name, x-roles) plus a secret (x-origin-secret) that only it knows.
 * Services trust those headers ONLY because the secret matches. Without the secret they refuse the request,
 * so nobody who reaches a service directly can pretend to be someone else.
 *
 * Service-to-service calls (e.g. sync-service -> leaderboard-service) use the same mechanism: they present the
 * shared secret and the identity of the user they act for.
 */
import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ROLES, type Role } from '@cuesync/contracts';

export interface Identity {
  tenantId: string;
  userId: string;
  userName: string;
  roles: Role[];
}

declare module 'fastify' {
  interface FastifyRequest {
    identity?: Identity;
  }
}

/**
 * Tenant and user ids end up inside Redis keys and channel names. Forbidding ':' '{' '}' and spaces here
 * means an id can never forge or collide with another key namespace.
 */
export const SAFE_ID = /^[\w.-]{1,64}$/;

/** Constant-time comparison: the response time must not reveal how many characters matched. */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

const ROLE_SET = new Set<string>(ROLES);

function header(req: FastifyRequest, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

/** Names travel URL-encoded (HTTP headers are ASCII). Strip control characters, cap the length. */
export function decodeUserName(raw: string | undefined): string {
  if (!raw) return '';
  let s = raw;
  try {
    s = decodeURIComponent(raw);
  } catch {
    /* keep the raw value */
  }
  // Drop control characters (code points < 32 and DEL) with a plain loop: no control chars inside a regex literal.
  let clean = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c >= 32 && c !== 127) clean += ch;
  }
  return clean.trim().slice(0, 40);
}

export interface IdentityOptions {
  /** the secret shared with the edge Worker. Strongly recommended; required for /internal routes. */
  originSecret?: string;
  /** path prefixes served without a user identity (still require the secret). */
  publicPrefixes?: string[];
}

export function registerIdentity(app: FastifyInstance, opts: IdentityOptions): void {
  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    const isInternal = path.startsWith('/internal/');
    if (!isInternal && !path.startsWith('/v1/')) return; // /healthz, /readyz: Kubernetes probes, no auth

    if (isInternal && !opts.originSecret) {
      return reply.code(503).send({ error: 'internal_routes_disabled' }); // fail closed
    }
    if (opts.originSecret) {
      const given = header(req, 'x-origin-secret') ?? '';
      if (!safeEqual(given, opts.originSecret)) return reply.code(401).send({ error: 'bad_origin' });
    }

    const isPublic = (opts.publicPrefixes ?? []).some((p) => path.startsWith(p));
    if (isPublic) return;

    const tenantId = header(req, 'x-tenant-id');
    const userId = header(req, 'x-user-id');
    if (!tenantId || !SAFE_ID.test(tenantId) || (!isInternal && (!userId || !SAFE_ID.test(userId)))) {
      return reply.code(401).send({ error: 'missing_identity' });
    }
    if (isInternal && userId && !SAFE_ID.test(userId)) {
      return reply.code(401).send({ error: 'missing_identity' });
    }
    req.identity = {
      tenantId,
      userId: userId ?? 'internal',
      userName: decodeUserName(header(req, 'x-user-name')),
      roles: (header(req, 'x-roles') ?? '')
        .split(',')
        .map((r) => r.trim())
        .filter((r): r is Role => ROLE_SET.has(r)),
    };
  });
}

/** Returns the identity, or answers 401 and returns null (call sites: `const id = need(req, reply); if (!id) return;`). */
export function need(req: FastifyRequest, reply: FastifyReply): Identity | null {
  if (!req.identity) {
    void reply.code(401).send({ error: 'missing_identity' });
    return null;
  }
  return req.identity;
}

export const STAFF_ROLES: Role[] = ['venue_staff', 'venue_admin', 'organizer', 'platform_admin'];

export function hasAnyRole(identity: Identity, allowed: readonly Role[]): boolean {
  return identity.roles.some((r) => allowed.includes(r));
}

/** Headers a service must send when it calls another service on behalf of a user. */
export function identityHeaders(
  secret: string,
  id: Pick<Identity, 'tenantId' | 'userId' | 'userName' | 'roles'>,
) {
  return {
    'x-origin-secret': secret,
    'x-tenant-id': id.tenantId,
    'x-user-id': id.userId,
    'x-user-name': encodeURIComponent(id.userName),
    'x-roles': id.roles.join(','),
  };
}
