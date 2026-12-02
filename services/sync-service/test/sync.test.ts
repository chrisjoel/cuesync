import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';
import { InMemoryMutationStore } from '../src/store';

const headers = { 'x-tenant-id': 'tenant-1', 'x-user-id': 'user-1', 'x-origin-secret': 's3cret' };

function setup(applyMutation?: Parameters<typeof buildApp>[0]['applyMutation']) {
  return buildApp({
    store: new InMemoryMutationStore(),
    originSecret: 's3cret',
    logger: false,
    applyMutation,
  });
}

const checkin = (id = crypto.randomUUID()) => ({
  id,
  type: 'queue.checkin',
  payload: { venueId: 'v1', ticketId: 't1' },
  clientTs: Date.now(),
});

describe('sync-service', () => {
  it('health endpoints need no auth', async () => {
    const app = setup();
    expect((await app.inject('/healthz')).statusCode).toBe(200);
    expect((await app.inject('/readyz')).statusCode).toBe(200);
  });

  it('exposes a prometheus metrics text without auth', async () => {
    const app = setup();
    await app.inject('/healthz');
    const res = await app.inject('/metrics');
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['content-type'])).toContain('text/plain');
    expect(res.body).toContain('cuesync_up{service="sync-service"} 1');
    expect(res.body).toContain(
      'cuesync_http_requests_total{service="sync-service",method="GET",status="200"}',
    );
    expect(res.body).not.toContain('s3cret');
  });

  it('refuses requests that did not come through the edge', async () => {
    const app = setup();
    const noSecret = await app.inject({
      method: 'POST',
      url: '/v1/sync/batch',
      payload: { items: [checkin()] },
      headers: { 'x-tenant-id': 't', 'x-user-id': 'u' },
    });
    expect(noSecret.statusCode).toBe(401);
    const noIdentity = await app.inject({
      method: 'POST',
      url: '/v1/sync/batch',
      payload: { items: [checkin()] },
      headers: { 'x-origin-secret': 's3cret' },
    });
    expect(noIdentity.statusCode).toBe(401);
  });

  it('applies a mutation once, then reports "duplicate" on replay without re-running it', async () => {
    const apply = vi.fn(async () => ({ status: 'applied' as const }));
    const app = setup(apply);
    const item = checkin();

    const first = await app.inject({
      method: 'POST',
      url: '/v1/sync/batch',
      headers,
      payload: { items: [item] },
    });
    expect(first.json().results).toEqual([{ id: item.id, status: 'applied' }]);

    const replay = await app.inject({
      method: 'POST',
      url: '/v1/sync/batch',
      headers,
      payload: { items: [item] },
    });
    expect(replay.json().results).toEqual([{ id: item.id, status: 'duplicate' }]);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('two concurrent requests with the same id still apply only once', async () => {
    const apply = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return { status: 'applied' as const };
    });
    const app = setup(apply);
    const item = checkin();
    const send = () =>
      app.inject({ method: 'POST', url: '/v1/sync/batch', headers, payload: { items: [item] } });
    const [a, b] = await Promise.all([send(), send()]);
    const statuses = [a.json().results[0].status, b.json().results[0].status].sort();
    expect(statuses).toEqual(['applied', 'duplicate']);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('rejects an item with an invalid payload but still processes the rest of the batch', async () => {
    const app = setup();
    const bad = { ...checkin(), payload: { venueId: '' } };
    const good = checkin();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/sync/batch',
      headers,
      payload: { items: [bad, good] },
    });
    expect(res.json().results).toEqual([
      { id: bad.id, status: 'rejected', reason: 'invalid_payload' },
      { id: good.id, status: 'applied' },
    ]);
  });

  it('keeps tenants apart: the same id in two tenants is two different mutations', async () => {
    const app = setup();
    const item = checkin();
    const a = await app.inject({
      method: 'POST',
      url: '/v1/sync/batch',
      headers,
      payload: { items: [item] },
    });
    const b = await app.inject({
      method: 'POST',
      url: '/v1/sync/batch',
      headers: { ...headers, 'x-tenant-id': 'tenant-2' },
      payload: { items: [item] },
    });
    expect(a.json().results[0].status).toBe('applied');
    expect(b.json().results[0].status).toBe('applied');
  });

  it('returns 400 on a malformed batch', async () => {
    const app = setup();
    const res = await app.inject({ method: 'POST', url: '/v1/sync/batch', headers, payload: { items: [] } });
    expect(res.statusCode).toBe(400);
  });
});
