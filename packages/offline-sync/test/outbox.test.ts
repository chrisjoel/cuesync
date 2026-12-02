import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { getDB, resetDBForTests } from '../src/db';
import { backoffMs, enqueueMutation, flushOutbox, pendingCount } from '../src/outbox';

const token = async () => 'test-token';

beforeEach(() => {
  // brand-new empty database for every test
  globalThis.indexedDB = new IDBFactory();
  resetDBForTests();
  vi.restoreAllMocks();
});

function mockServer(handler: (items: { id: string }[]) => { id: string; status: string; reason?: string }[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const { items } = JSON.parse(String(init.body)) as { items: { id: string }[] };
      return new Response(JSON.stringify({ results: handler(items) }), { status: 200 });
    }),
  );
}

async function checkin() {
  return enqueueMutation('queue.checkin', { venueId: 'v1', ticketId: 't1' }, async (tx) => {
    await tx
      .objectStore('queueState')
      .put({ venueId: 'v1', position: 3, etaMs: 600_000, updatedAt: Date.now() });
  });
}

describe('enqueueMutation', () => {
  it('writes the optimistic local change and the outbox entry together', async () => {
    const id = await checkin();
    const db = await getDB();
    expect((await db.get('outbox', id))?.status).toBe('pending');
    expect((await db.get('queueState', 'v1'))?.position).toBe(3);
    expect(await pendingCount()).toBe(1);
  });

  it('writes NOTHING when the local change throws (atomicity)', async () => {
    await expect(
      enqueueMutation('queue.checkin', {}, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await pendingCount()).toBe(0);
  });
});

describe('flushOutbox', () => {
  it('deletes applied and duplicate items, flags rejected ones as dead', async () => {
    const a = await checkin();
    const b = await checkin();
    const c = await checkin();
    mockServer(() => [
      { id: a, status: 'applied' },
      { id: b, status: 'duplicate' },
      { id: c, status: 'rejected', reason: 'ticket already consumed' },
    ]);

    await flushOutbox(token);

    const db = await getDB();
    expect(await db.get('outbox', a)).toBeUndefined();
    expect(await db.get('outbox', b)).toBeUndefined();
    const dead = await db.get('outbox', c);
    expect(dead?.status).toBe('dead');
    expect(dead?.lastError).toBe('ticket already consumed');
  });

  it('keeps items and schedules a retry with backoff when the network fails', async () => {
    const id = await checkin();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('offline'))),
    );

    await expect(flushOutbox(token)).rejects.toThrow('offline');

    const item = await (await getDB()).get('outbox', id);
    expect(item?.status).toBe('pending');
    expect(item?.attempts).toBe(1);
    expect(item!.nextAttemptAt).toBeGreaterThan(Date.now());
  });

  it('does not loop forever if the server answers nothing', async () => {
    await checkin();
    mockServer(() => []);
    await flushOutbox(token); // must return
    expect(await pendingCount()).toBe(1);
  });

  it('replaying the same batch is safe: a second flush finds nothing to send', async () => {
    const id = await checkin();
    mockServer(() => [{ id, status: 'applied' }]);
    await flushOutbox(token);
    await flushOutbox(token);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('backoffMs', () => {
  it('grows exponentially and is capped at 5 minutes', () => {
    const noJitter = () => 0;
    expect(backoffMs(1, noJitter)).toBe(2000);
    expect(backoffMs(3, noJitter)).toBe(8000);
    expect(backoffMs(20, noJitter)).toBe(300_000);
  });
});
