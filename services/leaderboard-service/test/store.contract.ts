import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { Game } from '@cuesync/contracts';
import type { LeaderboardStore, SubmitInput } from '../src/store';

const D10 = Date.parse('2026-11-10T10:00:00Z'); // Tuesday, ISO week 2026-W46
const D09 = Date.parse('2026-11-09T10:00:00Z'); // Monday of the same week
const D03 = Date.parse('2026-11-03T10:00:00Z'); // the week before

export interface Harness {
  store: LeaderboardStore;
  cleanup(tenants: string[]): Promise<void>;
  close(): Promise<void>;
}

/** The SAME behavioural tests run against every implementation. If memory and Redis ever disagree, a test fails. */
export function storeContract(name: string, make: () => Promise<Harness>, skip = false) {
  describe.skipIf(skip)(`LeaderboardStore contract: ${name}`, () => {
    const tenants: string[] = [];
    const tenant = () => {
      const t = `t${randomUUID().slice(0, 8)}`;
      tenants.push(t);
      return t;
    };
    const sub = (
      userId: string,
      game: Game,
      score: number,
      at = D10,
      id: string = randomUUID(),
    ): SubmitInput => ({
      id,
      userId,
      userName: `name-${userId}`,
      game,
      score,
      at,
    });

    let h: Harness;
    const open = async () => (h ??= await make());
    afterEach(async () => {
      await h.cleanup(tenants.splice(0));
    });

    it('adds the score to the all-time board of the game and of "all games"', async () => {
      const { store } = await open();
      const t = tenant();
      await store.submit(t, sub('alice', '8-ball', 10));
      const r = await store.submit(t, sub('alice', '9-ball', 5));
      expect(r).toEqual({ duplicate: false, totalAll: 15, totalGame: 5 });
      expect((await store.rankOf(t, { game: 'all', bucket: 'all' }, 'alice')).score).toBe(15);
      expect((await store.rankOf(t, { game: '8-ball', bucket: 'all' }, 'alice')).score).toBe(10);
      expect((await store.rankOf(t, { game: '9-ball', bucket: 'all' }, 'alice')).score).toBe(5);
      expect((await store.rankOf(t, { game: 'snooker', bucket: 'all' }, 'alice')).rank).toBeNull();
    });

    it('is idempotent: the same submission id counts once', async () => {
      const { store } = await open();
      const t = tenant();
      const id = randomUUID();
      expect((await store.submit(t, sub('alice', '8-ball', 10, D10, id))).duplicate).toBe(false);
      expect((await store.submit(t, sub('alice', '8-ball', 10, D10, id))).duplicate).toBe(true);
      expect((await store.rankOf(t, { game: 'all', bucket: 'all' }, 'alice')).score).toBe(10);
      expect(await store.history(t, 'alice')).toHaveLength(1);
    });

    it('is idempotent under concurrency (two identical requests at the same instant)', async () => {
      const { store } = await open();
      const t = tenant();
      const id = randomUUID();
      const results = await Promise.all(
        Array.from({ length: 10 }, () => store.submit(t, sub('alice', '8-ball', 7, D10, id))),
      );
      expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
      expect((await store.rankOf(t, { game: 'all', bucket: 'all' }, 'alice')).score).toBe(7);
    });

    it('orders by score, then ties by user id DESCENDING (Redis ZREVRANGE rule)', async () => {
      const { store } = await open();
      const t = tenant();
      await store.submit(t, sub('a', '8-ball', 10));
      await store.submit(t, sub('b', '8-ball', 10));
      await store.submit(t, sub('c', '8-ball', 20));
      const { total, rows } = await store.top(t, { game: 'all', bucket: 'all' }, 0, 10);
      expect(total).toBe(3);
      expect(rows.map((r) => r.userId)).toEqual(['c', 'b', 'a']);
      expect(rows.map((r) => r.score)).toEqual([20, 10, 10]);
      expect((await store.rankOf(t, { game: 'all', bucket: 'all' }, 'a')).rank).toBe(3);
    });

    it('paginates with offset/limit', async () => {
      const { store } = await open();
      const t = tenant();
      for (let i = 1; i <= 5; i++) await store.submit(t, sub(`p${i}`, '8-ball', i * 10));
      const page = await store.top(t, { game: 'all', bucket: 'all' }, 1, 2);
      expect(page.rows.map((r) => r.userId)).toEqual(['p4', 'p3']);
      expect(page.total).toBe(5);
    });

    it('keeps separate day / week / month boards', async () => {
      const { store } = await open();
      const t = tenant();
      await store.submit(t, sub('alice', '8-ball', 1, D03)); // last week
      await store.submit(t, sub('alice', '8-ball', 10, D09)); // Monday this week
      await store.submit(t, sub('alice', '8-ball', 100, D10)); // today
      const score = async (bucket: `d:${string}` | `w:${string}` | `m:${string}` | 'all') =>
        (await store.rankOf(t, { game: 'all', bucket }, 'alice')).score;
      expect(await score('d:2026-11-10')).toBe(100);
      expect(await score('d:2026-11-09')).toBe(10);
      expect(await score('w:2026-W46')).toBe(110);
      expect(await score('w:2026-W45')).toBe(1);
      expect(await score('m:2026-11')).toBe(111);
      expect(await score('all')).toBe(111);
    });

    it('sums a range of days (used by reports)', async () => {
      const { store } = await open();
      const t = tenant();
      await store.submit(t, sub('alice', '8-ball', 1, D03));
      await store.submit(t, sub('alice', '8-ball', 10, D09));
      await store.submit(t, sub('bob', '8-ball', 100, D10));
      await store.submit(t, sub('alice', '8-ball', 100, D10));
      const week = { game: 'all' as const, days: ['2026-11-09', '2026-11-10'] };
      const { rows, total } = await store.top(t, week, 0, 10);
      expect(total).toBe(2);
      expect(rows).toEqual([
        { userId: 'alice', score: 110 }, // 10 + 100: the 1 from 2026-11-03 is outside the range
        { userId: 'bob', score: 100 },
      ]);
      expect((await store.rankOf(t, week, 'alice')).rank).toBe(1);
      expect((await store.top(t, { game: 'all', days: ['2026-11-01', '2026-11-02'] }, 0, 10)).total).toBe(0); // empty range
    });

    it('tenants are isolated: same user id, same game, separate boards, names and history', async () => {
      const { store } = await open();
      const a = tenant();
      const b = tenant();
      await store.submit(a, { ...sub('alice', '8-ball', 50), userName: 'Alice of A' });
      await store.submit(b, { ...sub('alice', '8-ball', 7), userName: 'Alice of B' });
      expect((await store.rankOf(a, { game: 'all', bucket: 'all' }, 'alice')).score).toBe(50);
      expect((await store.rankOf(b, { game: 'all', bucket: 'all' }, 'alice')).score).toBe(7);
      expect((await store.names(a, ['alice'])).get('alice')).toBe('Alice of A');
      expect((await store.names(b, ['alice'])).get('alice')).toBe('Alice of B');
      expect(await store.history(a, 'alice')).toHaveLength(1);
    });

    it('records history newest first and caps it at 1000 items', async () => {
      const { store } = await open();
      const t = tenant();
      for (let i = 0; i < 1003; i++) await store.submit(t, sub('alice', '8-ball', 1, D10 + i));
      const h2 = await store.history(t, 'alice');
      expect(h2).toHaveLength(1000);
      expect(h2[0]!.at).toBe(D10 + 1002);
      expect(h2.at(-1)!.at).toBe(D10 + 3);
    }, 30_000);

    it('rate limiter allows N per window then refuses', async () => {
      const { store } = await open();
      const t = tenant();
      const results = [];
      for (let i = 0; i < 5; i++) results.push(await store.allow(t, 'alice', 3, 60));
      expect(results).toEqual([true, true, true, false, false]);
      expect(await store.allow(t, 'bob', 3, 60)).toBe(true); // other users unaffected
    });

    it('publishes an update to subscribers of that tenant only, and stops after unsubscribe', async () => {
      const { store } = await open();
      const a = tenant();
      const b = tenant();
      const got: unknown[] = [];
      const other: unknown[] = [];
      const off = await store.subscribe(a, (e) => got.push(e));
      await store.subscribe(b, (e) => other.push(e));

      await store.submit(a, sub('alice', '8-ball', 1, D10));
      await new Promise((r) => setTimeout(r, 100));
      expect(got).toEqual([{ game: '8-ball', at: D10 }]);
      expect(other).toEqual([]);

      await off();
      await store.submit(a, sub('alice', '8-ball', 1, D10));
      await new Promise((r) => setTimeout(r, 100));
      expect(got).toHaveLength(1);
    });

    it('does not publish for a duplicate submission', async () => {
      const { store } = await open();
      const t = tenant();
      const got: unknown[] = [];
      await store.subscribe(t, (e) => got.push(e));
      const id = randomUUID();
      await store.submit(t, sub('alice', '8-ball', 1, D10, id));
      await store.submit(t, sub('alice', '8-ball', 1, D10, id));
      await new Promise((r) => setTimeout(r, 100));
      expect(got).toHaveLength(1);
    });
  });
}
