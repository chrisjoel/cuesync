import { describe, expect, it, vi } from 'vitest';
import type { SyncItem } from '@cuesync/contracts';
import { makeApplyMutation, UpstreamError } from '../src/apply';

const ctx = { tenantId: 'demo', userId: 'alice', userName: 'Alice', roles: ['player' as const] };
const deps = {
  secret: 's3cret',
  ticketUrl: 'http://tickets',
  gatewayUrl: 'http://edge',
  leaderboardUrl: 'http://lb',
};
const ticket = {
  id: 'tk1',
  ownerId: 'alice',
  venueId: 'v-bastos',
  kind: 'time',
  purchased: 60,
  consumed: 10,
};
const item = (type: SyncItem['type'], payload: unknown): SyncItem => ({
  id: crypto.randomUUID(),
  type,
  payload,
  clientTs: 0,
});
const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fake network: route by URL substring. */
function fakeNet(routes: Record<string, (init: RequestInit) => Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    const key = Object.keys(routes).find((k) => u.includes(k));
    if (!key) throw new Error(`unexpected call ${u}`);
    return routes[key]!(init);
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

describe('queue.checkin', () => {
  const payload = { venueId: 'v-bastos', ticketId: 'tk1' };

  it('validates the ticket, then sends the check-in to the venue queue with the mutation id as entry id', async () => {
    const net = fakeNet({
      '/internal/tickets/tk1': () => json(200, ticket),
      '/internal/venues/v-bastos/command': () => json(200, { ok: true }),
    });
    const it1 = item('queue.checkin', payload);
    const res = await makeApplyMutation({ ...deps, fetch: net.fetch })(ctx, it1);
    expect(res).toEqual({ status: 'applied' });

    const cmd = net.calls.find((c) => c.url.includes('/command'))!;
    expect((cmd.init.headers as Record<string, string>)['x-origin-secret']).toBe('s3cret');
    expect((cmd.init.headers as Record<string, string>)['x-tenant-id']).toBe('demo');
    expect(JSON.parse(cmd.init.body as string)).toMatchObject({
      cmd: 'checkin',
      tables: 4, // Le Triangle Bastos has 4 tables
      entry: {
        id: it1.id,
        playerId: 'alice',
        playerName: 'Alice',
        ticketId: 'tk1',
        ticket: { kind: 'time', purchased: 60, consumed: 10 },
      },
    });
  });

  it.each([
    ['ticket does not exist', () => json(404), 'ticket_not_found'],
    ['ticket belongs to someone else', () => json(200, { ...ticket, ownerId: 'mallory' }), 'not_your_ticket'],
    ['ticket is for another venue', () => json(200, { ...ticket, venueId: 'v-essos' }), 'wrong_venue'],
    ['ticket is used up', () => json(200, { ...ticket, consumed: 60 }), 'ticket_used_up'],
  ])('rejects for good when the %s', async (_name, ticketReply, reason) => {
    const net = fakeNet({ '/internal/tickets/': ticketReply });
    expect(
      await makeApplyMutation({ ...deps, fetch: net.fetch })(ctx, item('queue.checkin', payload)),
    ).toEqual({ status: 'rejected', reason });
    expect(net.calls).toHaveLength(1); // never reached the queue
  });

  it('rejects an unknown venue without calling anyone', async () => {
    const net = fakeNet({});
    const res = await makeApplyMutation({ ...deps, fetch: net.fetch })(
      ctx,
      item('queue.checkin', { venueId: 'nope', ticketId: 'tk1' }),
    );
    expect(res).toEqual({ status: 'rejected', reason: 'venue_not_found' });
    expect(net.calls).toHaveLength(0);
  });

  it("passes the queue's refusal back (already in the queue)", async () => {
    const net = fakeNet({
      '/internal/tickets/': () => json(200, ticket),
      '/command': () => json(409, { error: 'already_in_queue' }),
    });
    expect(
      await makeApplyMutation({ ...deps, fetch: net.fetch })(ctx, item('queue.checkin', payload)),
    ).toEqual({ status: 'rejected', reason: 'already_in_queue' });
  });

  it('throws UpstreamError (=> the phone retries) when a dependency is down or errors', async () => {
    const down = fakeNet({ '/internal/tickets/': () => json(200, ticket), '/command': () => json(502) });
    await expect(
      makeApplyMutation({ ...deps, fetch: down.fetch })(ctx, item('queue.checkin', payload)),
    ).rejects.toBeInstanceOf(UpstreamError);

    const refused = vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await expect(
      makeApplyMutation({ ...deps, fetch: refused })(ctx, item('queue.checkin', payload)),
    ).rejects.toBeInstanceOf(UpstreamError);
  });
});

describe('score.submit', () => {
  it('forwards the score as the player, with the mutation id as idempotency key', async () => {
    const net = fakeNet({ '/v1/scores': () => json(201, {}) });
    const it1 = item('score.submit', { game: '8-ball', score: 25 });
    expect(await makeApplyMutation({ ...deps, fetch: net.fetch })(ctx, it1)).toEqual({ status: 'applied' });
    const call = net.calls[0]!;
    const h = call.init.headers as Record<string, string>;
    expect(h).toMatchObject({
      'x-origin-secret': 's3cret',
      'x-tenant-id': 'demo',
      'x-user-id': 'alice',
      'x-roles': 'player',
    });
    expect(JSON.parse(call.init.body as string)).toEqual({ id: it1.id, game: '8-ball', score: 25 });
  });

  it('treats the leaderboard being rate limited (429) as "retry later", not as a refusal', async () => {
    const net = fakeNet({ '/v1/scores': () => json(429) });
    await expect(
      makeApplyMutation({ ...deps, fetch: net.fetch })(
        ctx,
        item('score.submit', { game: '8-ball', score: 1 }),
      ),
    ).rejects.toBeInstanceOf(UpstreamError);
  });

  it('a 400 from the leaderboard is a permanent rejection', async () => {
    const net = fakeNet({ '/v1/scores': () => json(400) });
    expect(
      await makeApplyMutation({ ...deps, fetch: net.fetch })(
        ctx,
        item('score.submit', { game: '8-ball', score: 1 }),
      ),
    ).toEqual({ status: 'rejected', reason: 'score_refused' });
  });
});

describe('ticket.redeem and match.log', () => {
  it('redeem checks ownership, then consumes with the mutation id as key', async () => {
    const net = fakeNet({
      '/internal/tickets/tk1/consume': () => json(200, {}),
      '/internal/tickets/tk1': () => json(200, ticket),
    });
    const it1 = item('ticket.redeem', { ticketId: 'tk1', frames: 2 });
    expect(await makeApplyMutation({ ...deps, fetch: net.fetch })(ctx, it1)).toEqual({ status: 'applied' });
    const consume = net.calls.find((c) => c.url.endsWith('/consume'))!;
    expect(JSON.parse(consume.init.body as string)).toEqual({ key: it1.id, amount: 2 });
  });

  it("redeeming someone else's ticket is refused", async () => {
    const net = fakeNet({ '/internal/tickets/tk1': () => json(200, { ...ticket, ownerId: 'bob' }) });
    expect(
      await makeApplyMutation({ ...deps, fetch: net.fetch })(
        ctx,
        item('ticket.redeem', { ticketId: 'tk1', frames: 1 }),
      ),
    ).toEqual({ status: 'rejected', reason: 'not_your_ticket' });
  });

  it('match.log is honestly reported as not available yet', async () => {
    const res = await makeApplyMutation({ ...deps, fetch: fakeNet({}).fetch })(
      ctx,
      item('match.log', { venueId: 'v', playerAId: 'a', playerBId: 'b', winnerId: 'a' }),
    );
    expect(res).toEqual({ status: 'rejected', reason: 'not_available_yet' });
  });
});
