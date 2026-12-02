import { createLocalJWKSet, jwtVerify } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { loadOrCreateKey } from '../src/keys';
import { UserStore } from '../src/users';

let app: ReturnType<typeof buildApp>;
let key: Awaited<ReturnType<typeof loadOrCreateKey>>;

beforeAll(async () => {
  key = await loadOrCreateKey();
  const store = new UserStore();
  await store.create({
    username: 'staff',
    displayName: 'Staff',
    password: 'staff-pass-123',
    roles: ['venue_staff'],
  });
  app = buildApp({ store, key, issuer: 'http://auth/', audience: 'cuesync-api', logger: false });
});

const post = (url: string, payload: unknown) =>
  app.inject({ method: 'POST', url, payload: payload as object });

describe('register / login', () => {
  it('registers a player, and the token verifies against the published JWKS', async () => {
    const res = await post('/register', {
      username: 'Alice',
      password: 'correct horse',
      displayName: 'Alice N.',
    });
    expect(res.statusCode).toBe(201);
    const { token, user } = res.json();
    expect(user.roles).toEqual(['player']);

    const jwks = (await app.inject('/.well-known/jwks.json')).json();
    const { payload } = await jwtVerify(token, createLocalJWKSet(jwks), {
      issuer: 'http://auth/',
      audience: 'cuesync-api',
    });
    expect(payload).toMatchObject({ sub: user.id, tenant_id: 'demo', roles: ['player'], name: 'Alice N.' });
  });

  it('rejects duplicate usernames (case-insensitive) and weak input', async () => {
    await post('/register', { username: 'bob', password: 'password123' });
    expect((await post('/register', { username: 'BOB', password: 'password123' })).statusCode).toBe(409);
    expect((await post('/register', { username: 'x', password: 'password123' })).statusCode).toBe(400);
    expect((await post('/register', { username: 'carol', password: 'short' })).statusCode).toBe(400);
  });

  it('cannot self-register as staff: extra fields are ignored', async () => {
    const res = await post('/register', {
      username: 'mallory',
      password: 'password123',
      roles: ['platform_admin'],
    });
    expect(res.json().user.roles).toEqual(['player']);
  });

  it('logs in with the right password only; the error never says which part was wrong', async () => {
    await post('/register', { username: 'dave', password: 'password123' });
    expect((await post('/login', { username: 'dave', password: 'password123' })).statusCode).toBe(200);
    const wrong = await post('/login', { username: 'dave', password: 'nope-nope' });
    const unknown = await post('/login', { username: 'ghost', password: 'nope-nope' });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json()).toEqual(unknown.json());
  });

  it('seeded staff can log in and get the staff role', async () => {
    const res = await post('/login', { username: 'staff', password: 'staff-pass-123' });
    expect(res.json().user.roles).toEqual(['venue_staff']);
  });

  it('locks out after 5 failures', async () => {
    await post('/register', { username: 'erin', password: 'password123' });
    for (let i = 0; i < 5; i++) await post('/login', { username: 'erin', password: 'wrong-wrong' });
    expect((await post('/login', { username: 'erin', password: 'password123' })).statusCode).toBe(429);
  });
});
