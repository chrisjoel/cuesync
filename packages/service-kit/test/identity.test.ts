import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { decodeUserName, hasAnyRole, identityHeaders, registerIdentity, safeEqual } from '../src';

function build(opts: Parameters<typeof registerIdentity>[1]) {
  const app = Fastify();
  registerIdentity(app, opts);
  app.get('/healthz', async () => ({ ok: true }));
  app.get('/v1/me', async (req) => req.identity ?? null);
  app.get('/v1/public/x', async () => ({ pub: true }));
  app.get('/internal/x', async (req) => req.identity ?? null);
  return app;
}

const good = { 'x-origin-secret': 's3cret', 'x-tenant-id': 't1', 'x-user-id': 'u1' };

describe('registerIdentity', () => {
  it('probes need no auth', async () => {
    const res = await build({ originSecret: 's3cret' }).inject('/healthz');
    expect(res.statusCode).toBe(200);
  });

  it('rejects a missing or wrong origin secret', async () => {
    const app = build({ originSecret: 's3cret' });
    expect(
      (await app.inject({ url: '/v1/me', headers: { ...good, 'x-origin-secret': '' } })).statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ url: '/v1/me', headers: { ...good, 'x-origin-secret': 'nope' } })).statusCode,
    ).toBe(401);
  });

  it('rejects missing identity and ids that could forge a Redis key namespace', async () => {
    const app = build({ originSecret: 's3cret' });
    expect((await app.inject({ url: '/v1/me', headers: { 'x-origin-secret': 's3cret' } })).statusCode).toBe(
      401,
    );
    for (const bad of ['t1:evil', 'a{b}', 'with space', '']) {
      const res = await app.inject({ url: '/v1/me', headers: { ...good, 'x-tenant-id': bad } });
      expect(res.statusCode, bad).toBe(401);
    }
  });

  it('exposes the identity, keeps only known roles and decodes the name', async () => {
    const app = build({ originSecret: 's3cret' });
    const res = await app.inject({
      url: '/v1/me',
      headers: { ...good, 'x-roles': 'player, root ,venue_staff', 'x-user-name': encodeURIComponent('Joël') },
    });
    expect(res.json()).toEqual({
      tenantId: 't1',
      userId: 'u1',
      userName: 'Joël',
      roles: ['player', 'venue_staff'],
    });
  });

  it('public prefixes skip the identity but still need the secret', async () => {
    const app = build({ originSecret: 's3cret', publicPrefixes: ['/v1/public/'] });
    expect(
      (await app.inject({ url: '/v1/public/x', headers: { 'x-origin-secret': 's3cret' } })).statusCode,
    ).toBe(200);
    expect((await app.inject('/v1/public/x')).statusCode).toBe(401);
  });

  it('internal routes fail closed when no secret is configured', async () => {
    const res = await build({}).inject({ url: '/internal/x', headers: { 'x-tenant-id': 't1' } });
    expect(res.statusCode).toBe(503);
  });

  it('internal routes need the secret and a tenant, not a user', async () => {
    const app = build({ originSecret: 's3cret' });
    const res = await app.inject({
      url: '/internal/x',
      headers: { 'x-origin-secret': 's3cret', 'x-tenant-id': 't1' },
    });
    expect(res.json()).toMatchObject({ tenantId: 't1', userId: 'internal' });
  });
});

describe('helpers', () => {
  it('safeEqual', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
  it('decodeUserName strips control chars and caps length', () => {
    expect(decodeUserName('a%0Ab')).toBe('ab');
    expect(decodeUserName('x'.repeat(100))).toHaveLength(40);
    expect(decodeUserName('%E0%A4%A')).toBe('%E0%A4%A'); // malformed encoding is kept, not a crash
  });
  it('hasAnyRole / identityHeaders', () => {
    expect(hasAnyRole({ tenantId: 't', userId: 'u', userName: '', roles: ['player'] }, ['venue_staff'])).toBe(
      false,
    );
    const h = identityHeaders('s', { tenantId: 't', userId: 'u', userName: 'Joël', roles: ['player'] });
    expect(h['x-user-name']).toBe('Jo%C3%ABl');
  });
});
