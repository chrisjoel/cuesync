import { describe, expect, it } from 'vitest';
import { generateKeyPair, SignJWT, createLocalJWKSet, exportJWK } from 'jose';
import { verifyAccessJwt, verifyJwt, extractToken } from '../src/auth';
import { buildUpstreamRequest, route, type Env } from '../src/router';
import { applyCommand } from '../src/queue-room';

const env = {
  JWKS_URL: 'https://auth.example/.well-known/jwks.json',
  JWT_ISSUER: 'https://auth.example/',
  JWT_AUDIENCE: 'cuesync-api',
  ORIGIN_URL: 'https://origin.internal',
  ORIGIN_SHARED_SECRET: 'origin-secret',
} as unknown as Env;

async function makeToken(over: Record<string, unknown> = {}, opts: { exp?: string; iss?: string } = {}) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), alg: 'RS256', kid: 'k1' };
  const jwt = await new SignJWT({ tenant_id: 't1', roles: ['player'], ...over })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject('user-1')
    .setIssuer(opts.iss ?? env.JWT_ISSUER)
    .setAudience(env.JWT_AUDIENCE)
    .setExpirationTime(opts.exp ?? '5m')
    .sign(privateKey);
  return { jwt, keys: createLocalJWKSet({ keys: [jwk] }) };
}

describe('verifyJwt', () => {
  it('accepts a valid token', async () => {
    const { jwt, keys } = await makeToken();
    const claims = await verifyJwt(jwt, env, keys);
    expect(claims?.tenant_id).toBe('t1');
  });

  it('rejects wrong issuer, expired tokens and tokens without tenant claims', async () => {
    const wrongIssuer = await makeToken({}, { iss: 'https://evil.example/' });
    expect(await verifyJwt(wrongIssuer.jwt, env, wrongIssuer.keys)).toBeNull();

    const expired = await makeToken({}, { exp: '-1m' });
    expect(await verifyJwt(expired.jwt, env, expired.keys)).toBeNull();

    const noTenant = await makeToken({ tenant_id: undefined });
    expect(await verifyJwt(noTenant.jwt, env, noTenant.keys)).toBeNull();
  });

  it('rejects a token signed by a different key', async () => {
    const a = await makeToken();
    const b = await makeToken();
    expect(await verifyJwt(a.jwt, env, b.keys)).toBeNull();
  });
});

describe('verifyAccessJwt', () => {
  it('rejects a forged header and accepts a token signed by the team key', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(publicKey)), alg: 'RS256', kid: 'access-1' };
    const keys = createLocalJWKSet({ keys: [jwk] });
    const envAccess = { ACCESS_TEAM_DOMAIN: 'cuesync', ACCESS_AUD: 'aud-tag' };
    const good = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'access-1' })
      .setSubject('staff-1')
      .setIssuer('https://cuesync.cloudflareaccess.com')
      .setAudience('aud-tag')
      .setExpirationTime('5m')
      .sign(privateKey);

    expect(await verifyAccessJwt('x', envAccess, keys)).toBe(false);
    expect(await verifyAccessJwt(good, { ACCESS_TEAM_DOMAIN: 'cuesync' }, keys)).toBe(false);
    expect(await verifyAccessJwt(good, envAccess, keys)).toBe(true);

    const other = await generateKeyPair('RS256');
    const forged = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'access-1' })
      .setSubject('staff-1')
      .setIssuer('https://cuesync.cloudflareaccess.com')
      .setAudience('aud-tag')
      .setExpirationTime('5m')
      .sign(other.privateKey);
    expect(await verifyAccessJwt(forged, envAccess, keys)).toBe(false);
  });
});

describe('extractToken', () => {
  it('reads Bearer headers and the WebSocket query-string fallback', () => {
    expect(extractToken(new Request('https://x/y', { headers: { authorization: 'Bearer abc' } }))).toBe(
      'abc',
    );
    expect(extractToken(new Request('https://x/y?access_token=zzz'))).toBe('zzz');
    expect(extractToken(new Request('https://x/y'))).toBeNull();
  });
});

describe('buildUpstreamRequest (trust boundary)', () => {
  it('deletes forged identity headers and injects the verified identity', () => {
    const forged = new Request('https://edge/v1/tickets', {
      headers: { 'x-tenant-id': 'someone-elses-tenant', 'x-roles': 'platform_admin', 'x-user-id': 'admin' },
    });
    const claims = { sub: 'user-1', tenant_id: 't1', roles: ['player'] } as never;
    const up = buildUpstreamRequest(forged, env, claims);
    expect(up.url).toBe('https://origin.internal/v1/tickets');
    expect(up.headers.get('x-tenant-id')).toBe('t1');
    expect(up.headers.get('x-roles')).toBe('player');
    expect(up.headers.get('x-user-id')).toBe('user-1');
    expect(up.headers.get('x-origin-secret')).toBe('origin-secret');
  });

  it('anonymous (public) requests carry NO identity, even if the client sent some', () => {
    const forged = new Request('https://edge/v1/public/venues', { headers: { 'x-tenant-id': 'evil' } });
    const up = buildUpstreamRequest(forged, env, null);
    expect(up.headers.get('x-tenant-id')).toBeNull();
    expect(up.headers.get('x-origin-secret')).toBe('origin-secret');
  });

  it('strips /produit before forwarding and adds only the trusted origin secret', () => {
    const request = new Request('https://edge/produit/comptes', {
      method: 'POST',
      headers: { 'x-tenant-id': 'forged', 'x-origin-secret': 'forged' },
      body: '{"phone":"677900001"}',
    });
    const upstream = buildUpstreamRequest(request, env, null, '/comptes');
    expect(upstream.url).toBe('https://origin.internal/comptes');
    expect(upstream.headers.get('x-tenant-id')).toBeNull();
    expect(upstream.headers.get('x-origin-secret')).toBe('origin-secret');
  });

  it('routes product APIs without requiring the separate JWT identity provider', async () => {
    const calls: Request[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      calls.push(input instanceof Request ? input : new Request(input));
      return Response.json({ ok: true });
    };
    try {
      const envWithRateLimit = {
        ...env,
        RATE_LIMITER: { limit: async () => ({ success: true }) },
      } as unknown as Env;
      const response = await route(
        new Request('https://edge/produit/comptes', {
          method: 'POST',
          body: '{"phone":"677900001"}',
        }),
        envWithRateLimit,
      );
      expect(response.status).toBe(200);
      expect(calls[0]?.url).toBe('https://origin.internal/comptes');
      expect(calls[0]?.headers.get('x-origin-secret')).toBe('origin-secret');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('QueueRoom state machine', () => {
  const base = {
    id: 'e1',
    playerId: 'p1',
    ticket: { kind: 'time' as const, purchased: 30, consumed: 0 },
    joinedAt: 0,
    priority: 0,
    status: 'waiting' as const,
  };

  it('check-in is idempotent', () => {
    const once = applyCommand([], { cmd: 'checkin', entry: base }, 1000);
    const twice = applyCommand(once, { cmd: 'checkin', entry: base }, 2000);
    expect(twice).toHaveLength(1);
    expect(twice[0]!.joinedAt).toBe(1000);
  });

  it('start -> finish moves an entry through its lifecycle', () => {
    let s = applyCommand([], { cmd: 'checkin', entry: base }, 1000);
    s = applyCommand(s, { cmd: 'start', entryId: 'e1', tableId: 't1' }, 2000);
    expect(s[0]).toMatchObject({ status: 'playing', tableId: 't1', startedAt: 2000 });
    s = applyCommand(s, { cmd: 'finish', entryId: 'e1' }, 3000);
    expect(s[0]!.status).toBe('done');
  });
});

describe('identity: display name', () => {
  it('forwards the verified name URL-encoded and drops a forged one', () => {
    const forged = new Request('https://edge/v1/scores', { headers: { 'x-user-name': 'Admin' } });
    const claims = { sub: 'u', tenant_id: 't1', roles: ['player'], name: 'Joël' } as never;
    expect(buildUpstreamRequest(forged, env, claims).headers.get('x-user-name')).toBe('Jo%C3%ABl');
    expect(buildUpstreamRequest(forged, env, null).headers.get('x-user-name')).toBeNull();
  });
});

describe('POST /internal/venues/:id/command (service -> live queue)', () => {
  const calls: { name: string; url: string; body: string; tenant: string | null }[] = [];
  const fullEnv = {
    ...env,
    RATE_LIMITER: { limit: async () => ({ success: false }) }, // would block everything IF the internal route used it
    QUEUE_ROOM: {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        fetch: async (r: Request) => {
          calls.push({ name, url: r.url, body: await r.text(), tenant: r.headers.get('x-tenant-id') });
          return Response.json({ ok: true });
        },
      }),
    },
  } as unknown as Env;
  const post = (headers: Record<string, string>, method = 'POST') =>
    route(
      new Request('https://edge/internal/venues/v-bastos/command', {
        method,
        headers,
        body: method === 'POST' ? '{"cmd":"checkin"}' : undefined,
      }),
      fullEnv,
    );

  it('forwards to the right venue object (name = tenant:venue) when the secret matches', async () => {
    const res = await post({ 'x-origin-secret': 'origin-secret', 'x-tenant-id': 'demo' });
    expect(res.status).toBe(200);
    expect(calls.at(-1)).toMatchObject({
      name: 'demo:v-bastos',
      url: 'https://queue-room/command',
      body: '{"cmd":"checkin"}',
      tenant: 'demo',
    });
  });

  it('refuses a missing or wrong secret, and never reaches the Durable Object', async () => {
    const before = calls.length;
    expect((await post({ 'x-tenant-id': 'demo' })).status).toBe(401);
    expect((await post({ 'x-origin-secret': 'nope', 'x-tenant-id': 'demo' })).status).toBe(401);
    expect(calls.length).toBe(before);
  });

  it('needs a well-formed tenant; only POST is allowed', async () => {
    expect((await post({ 'x-origin-secret': 'origin-secret' })).status).toBe(400);
    expect((await post({ 'x-origin-secret': 'origin-secret', 'x-tenant-id': 'a:b' })).status).toBe(400);
    expect((await post({ 'x-origin-secret': 'origin-secret', 'x-tenant-id': 'demo' }, 'GET')).status).toBe(
      405,
    );
  });

  it('a user JWT cannot be used instead of the secret', async () => {
    const { jwt } = await makeToken();
    const res = await post({ authorization: `Bearer ${jwt}`, 'x-tenant-id': 'demo' });
    expect(res.status).toBe(401);
  });
});
