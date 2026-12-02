import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../src/app';
import { MemoryLeaderboardStore } from '../src/memory-store';

const SECRET = 's';
const NOW = Date.parse('2026-11-10T10:00:00Z');
const as = (userId: string, name: string, roles = 'player', tenant = 't1') => ({
  'x-origin-secret': SECRET,
  'x-tenant-id': tenant,
  'x-user-id': userId,
  'x-user-name': encodeURIComponent(name),
  'x-roles': roles,
});

function setup(over: { submitsPerMinute?: number } = {}) {
  const store = new MemoryLeaderboardStore();
  const app = buildApp({ store, originSecret: SECRET, now: () => NOW, logger: false, ...over });
  const submit = (who: ReturnType<typeof as>, game: string, score: number, id?: string) =>
    app.inject({
      method: 'POST',
      url: '/v1/scores',
      headers: who,
      payload: { game, score, ...(id ? { id } : {}) },
    });
  const get = (who: ReturnType<typeof as>, url: string) => app.inject({ url, headers: who });
  return { app, store, submit, get };
}

const alice = as('alice', 'Alice');
const bob = as('bob', 'Bob');
const staff = as('sam', 'Sam', 'venue_staff');

describe('auth and validation', () => {
  it('needs an identity', async () => {
    const { app } = setup();
    expect((await app.inject('/v1/leaderboard')).statusCode).toBe(401);
    expect(
      (await app.inject({ url: '/v1/leaderboard', headers: { 'x-origin-secret': SECRET } })).statusCode,
    ).toBe(401);
  });

  it('rejects invalid scores', async () => {
    const { submit } = setup();
    for (const [game, score] of [
      ['8-ball', 0],
      ['8-ball', -5],
      ['8-ball', 501],
      ['8-ball', 1.5],
      ['chess', 10],
    ] as const) {
      expect((await submit(alice, game, score)).statusCode, `${game} ${score}`).toBe(400);
    }
  });
});

describe('score submission (requirement 2)', () => {
  it('accepts a score and returns the new totals and ranks', async () => {
    const { submit } = setup();
    await submit(bob, '8-ball', 30);
    const res = await submit(alice, '8-ball', 20);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      duplicate: false,
      totals: { all: 20, game: 20 },
      ranks: { all: 2, game: 2 },
    });
  });

  it('replaying the same id is harmless (offline retries)', async () => {
    const { submit, get } = setup();
    const id = randomUUID();
    expect((await submit(alice, '8-ball', 20, id)).statusCode).toBe(201);
    const again = await submit(alice, '8-ball', 20, id);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ duplicate: true });
    expect((await get(alice, '/v1/leaderboard/me')).json().score).toBe(20);
  });

  it('rate limits a user, not everybody', async () => {
    const { submit } = setup({ submitsPerMinute: 2 });
    expect((await submit(alice, '8-ball', 1)).statusCode).toBe(201);
    expect((await submit(alice, '8-ball', 1)).statusCode).toBe(201);
    expect((await submit(alice, '8-ball', 1)).statusCode).toBe(429);
    expect((await submit(bob, '8-ball', 1)).statusCode).toBe(201);
  });
});

describe('global leaderboard (requirement 3)', () => {
  it('ranks players across all games, with names, and can be filtered by game and period', async () => {
    const { submit, get } = setup();
    await submit(alice, '8-ball', 50);
    await submit(alice, '9-ball', 40);
    await submit(bob, '8-ball', 70);

    const all = (await get(alice, '/v1/leaderboard')).json();
    expect(all.entries).toEqual([
      { rank: 1, userId: 'alice', username: 'Alice', score: 90 },
      { rank: 2, userId: 'bob', username: 'Bob', score: 70 },
    ]);
    expect(all).toMatchObject({ game: 'all', period: 'all', total: 2 });

    const eight = (await get(alice, '/v1/leaderboard?game=8-ball')).json();
    expect(eight.entries.map((e: { userId: string }) => e.userId)).toEqual(['bob', 'alice']);

    const today = (await get(alice, '/v1/leaderboard?period=day')).json();
    expect(today).toMatchObject({ period: 'day', from: '2026-11-10', to: '2026-11-10', total: 2 });
  });

  it('paginates and validates', async () => {
    const { submit, get } = setup();
    for (let i = 1; i <= 5; i++) await submit(as(`p${i}`, `P${i}`), '8-ball', i);
    const page = (await get(alice, '/v1/leaderboard?limit=2&offset=1')).json();
    expect(page.entries.map((e: { rank: number }) => e.rank)).toEqual([2, 3]);
    expect((await get(alice, '/v1/leaderboard?limit=0')).statusCode).toBe(400);
    expect((await get(alice, '/v1/leaderboard?period=year')).statusCode).toBe(400);
  });

  it('never mixes tenants', async () => {
    const { submit, get } = setup();
    await submit(alice, '8-ball', 50);
    const other = (await get(as('zed', 'Zed', 'player', 'other-tenant'), '/v1/leaderboard')).json();
    expect(other.entries).toEqual([]);
  });
});

describe('my ranking (requirement 4)', () => {
  it('returns rank, score, percentile and the players around me', async () => {
    const { submit, get } = setup();
    for (let i = 1; i <= 7; i++) await submit(as(`p${i}`, `P${i}`), '8-ball', i * 10); // p7 = 70 is first
    const me = (await get(as('p4', 'P4'), '/v1/leaderboard/me')).json();
    expect(me).toMatchObject({ rank: 4, score: 40, total: 7, percentile: 43 });
    expect(me.neighbors.map((n: { userId: string }) => n.userId)).toEqual(['p6', 'p5', 'p4', 'p3', 'p2']);
    expect(me.neighbors.map((n: { rank: number }) => n.rank)).toEqual([2, 3, 4, 5, 6]);
  });

  it('reports "unranked" for someone with no score', async () => {
    const { submit, get } = setup();
    await submit(alice, '8-ball', 5);
    expect((await get(bob, '/v1/leaderboard/me')).json()).toMatchObject({
      rank: null,
      score: 0,
      total: 1,
      percentile: null,
      neighbors: [],
    });
  });
});

describe('score history', () => {
  it('lists my submissions newest first, filtered by game', async () => {
    const { submit, get } = setup();
    await submit(alice, '8-ball', 1);
    await submit(alice, '9-ball', 2);
    await submit(bob, '8-ball', 99);
    const h = (await get(alice, '/v1/scores/history')).json();
    expect(h.total).toBe(2);
    expect(h.items.map((i: { score: number }) => i.score)).toEqual([2, 1]);
    expect((await get(alice, '/v1/scores/history?game=8-ball')).json().items).toHaveLength(1);
  });
});

describe('top players report (requirement 5)', () => {
  it('is for staff only', async () => {
    const { get } = setup();
    expect((await get(alice, '/v1/reports/top-players?from=2026-11-01&to=2026-11-10')).statusCode).toBe(403);
  });

  it('ranks players over a period and validates the range', async () => {
    const { submit, get } = setup();
    await submit(alice, '8-ball', 50);
    await submit(bob, '9-ball', 80);
    const r = (await get(staff, '/v1/reports/top-players?from=2026-11-01&to=2026-11-10&limit=5')).json();
    expect(r).toMatchObject({
      game: 'all',
      from: '2026-11-01',
      to: '2026-11-10',
      totalPlayers: 2,
      generatedAt: '2026-11-10T10:00:00.000Z',
    });
    expect(r.players.map((p: { username: string }) => p.username)).toEqual(['Bob', 'Alice']);

    expect((await get(staff, '/v1/reports/top-players?from=2026-11-10&to=2026-11-01')).statusCode).toBe(400);
    expect((await get(staff, '/v1/reports/top-players?from=2026-01-01&to=2026-12-31')).statusCode).toBe(400);
    expect(
      (await get(staff, '/v1/reports/top-players?from=2026-11-12&to=2026-11-13')).json().totalPlayers,
    ).toBe(0);
  });

  it('exports CSV and neutralises spreadsheet formulas in names', async () => {
    const { submit, get } = setup();
    await submit(as('evil', '=HYPERLINK("http://x","click")'), '8-ball', 10);
    const res = await get(staff, '/v1/reports/top-players?from=2026-11-10&to=2026-11-10&format=csv');
    expect(res.headers['content-type']).toContain('text/csv');
    const lines = res.body.split('\n');
    expect(lines[0]).toBe('rank,player,score');
    expect(lines[1]).toBe('1,"\'=HYPERLINK(""http://x"",""click"")",10');
  });
});

describe('real-time stream', () => {
  const apps: ReturnType<typeof setup>['app'][] = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((a) => a.close()));
  });

  it('pushes an "update" event to connected clients when a score is accepted, and shuts down cleanly', async () => {
    const { app, submit } = setup();
    apps.push(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;

    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/v1/leaderboard/stream`, {
      headers: as('alice', 'Alice'),
      signal: ac.signal,
    });
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = '';
    const read = async (until: string) => {
      const deadline = Date.now() + 3000;
      while (!text.includes(until) && Date.now() < deadline) {
        const { value } = await Promise.race([
          reader.read(),
          new Promise<{ value: undefined }>((r) => setTimeout(() => r({ value: undefined }), 500)),
        ]);
        if (value) text += dec.decode(value);
      }
    };
    await read('retry:');
    expect(text).toContain('retry: 3000');

    await submit(bob, '8-ball', 5);
    await read('event: update');
    expect(text).toContain('event: update');
    expect(text).toContain('"game":"8-ball"');
    ac.abort();
  });
});
