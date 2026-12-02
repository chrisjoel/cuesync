import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { InMemoryTicketStore } from '../src/store';

const SECRET = 's';
const app = buildApp({ store: new InMemoryTicketStore(), originSecret: SECRET, logger: false });
const as = (userId: string, tenant = 't1') => ({
  'x-origin-secret': SECRET,
  'x-tenant-id': tenant,
  'x-user-id': userId,
});
const internal = (tenant = 't1') => ({ 'x-origin-secret': SECRET, 'x-tenant-id': tenant });

async function buy(
  userId: string,
  payload: object = { venueId: 'v-bastos', kind: 'time', amount: 60 },
  tenant = 't1',
) {
  return app.inject({ method: 'POST', url: '/v1/tickets', headers: as(userId, tenant), payload });
}

describe('buying tickets', () => {
  it('creates a ticket owned by the caller and lists only their own', async () => {
    const res = await buy('alice');
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      ownerId: 'alice',
      kind: 'time',
      purchased: 60,
      consumed: 0,
      payment: { provider: 'simulated' },
    });
    await buy('bob');
    const mine = (await app.inject({ url: '/v1/tickets', headers: as('alice') })).json().tickets;
    expect(mine.every((t: { ownerId: string }) => t.ownerId === 'alice')).toBe(true);
  });

  it('validates the request: unknown venue, bad amounts, bad kind', async () => {
    expect((await buy('alice', { venueId: 'nope', kind: 'time', amount: 60 })).statusCode).toBe(404);
    expect((await buy('alice', { venueId: 'v-bastos', kind: 'time', amount: 5 })).statusCode).toBe(400);
    expect((await buy('alice', { venueId: 'v-bastos', kind: 'frames', amount: 99 })).statusCode).toBe(400);
    expect((await buy('alice', { venueId: 'v-bastos', kind: 'gold', amount: 1 })).statusCode).toBe(400);
  });

  it('requires an identity', async () => {
    expect(
      (await app.inject({ url: '/v1/tickets', headers: { 'x-origin-secret': SECRET } })).statusCode,
    ).toBe(401);
  });

  it("tenants cannot see each other's tickets", async () => {
    const t = (await buy('alice', undefined, 'tenantA')).json();
    expect(
      (await app.inject({ url: `/internal/tickets/${t.id}`, headers: internal('tenantB') })).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ url: `/internal/tickets/${t.id}`, headers: internal('tenantA') })).statusCode,
    ).toBe(200);
  });
});

describe('consuming tickets (called by the queue when a session ends)', () => {
  it('is idempotent per key and never exceeds what was purchased', async () => {
    const t = (await buy('carol', { venueId: 'v-bastos', kind: 'time', amount: 30 })).json();
    const consume = (key: string, amount: number) =>
      app.inject({
        method: 'POST',
        url: `/internal/tickets/${t.id}/consume`,
        headers: internal(),
        payload: { key, amount },
      });

    expect((await consume('session-1', 20)).json()).toMatchObject({
      replay: false,
      ticket: { consumed: 20 },
    });
    expect((await consume('session-1', 20)).json()).toMatchObject({ replay: true, ticket: { consumed: 20 } }); // retried: not applied twice
    expect((await consume('session-2', 25)).json().ticket.consumed).toBe(30); // clamped at purchased
  });

  it('internal routes reject callers without the secret', async () => {
    expect(
      (await app.inject({ url: '/internal/tickets/x', headers: { 'x-tenant-id': 't1' } })).statusCode,
    ).toBe(401);
  });
});
