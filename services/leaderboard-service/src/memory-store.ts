import { EventEmitter } from 'node:events';
import type { ScoreHistoryItem } from '@cuesync/contracts';
import { bucketsFor, type Bucket } from './periods';
import {
  boardKey,
  HISTORY_MAX,
  type BoardSpec,
  type LeaderboardStore,
  type Row,
  type SubmitInput,
  type SubmitResult,
  type UpdateEvent,
} from './store';

/**
 * In-memory twin of the Redis store, for local development without Redis (e.g. Windows without Docker).
 * It reproduces Redis behaviour on purpose, including how ties are ordered: ZREVRANGE sorts equal scores
 * by member in DESCENDING lexicographic order.
 */
export class MemoryLeaderboardStore implements LeaderboardStore {
  private readonly boards = new Map<string, Map<string, number>>();
  private readonly names_ = new Map<string, string>();
  private readonly hist = new Map<string, ScoreHistoryItem[]>();
  private readonly idem = new Set<string>();
  private readonly limits = new Map<string, { n: number; resetAt: number }>();
  private readonly bus = new EventEmitter();

  private board(key: string): Map<string, number> {
    let b = this.boards.get(key);
    if (!b) this.boards.set(key, (b = new Map()));
    return b;
  }

  private bump(tenant: string, game: string, bucket: Bucket, userId: string, score: number): number {
    const b = this.board(boardKey(tenant, game, bucket));
    const v = (b.get(userId) ?? 0) + score;
    b.set(userId, v);
    return v;
  }

  async submit(tenant: string, i: SubmitInput): Promise<SubmitResult> {
    const idemKey = `${tenant}|${i.id}`;
    if (this.idem.has(idemKey)) return { duplicate: true, totalAll: 0, totalGame: 0 };
    this.idem.add(idemKey);

    this.names_.set(`${tenant}|${i.userId}`, i.userName);
    const { day, week, month } = bucketsFor(new Date(i.at));
    let totalAll = 0;
    let totalGame = 0;
    for (const scope of ['all', i.game] as const) {
      for (const bucket of ['all', `d:${day}`, `w:${week}`, `m:${month}`] as Bucket[]) {
        const v = this.bump(tenant, scope, bucket, i.userId, i.score);
        if (bucket === 'all') {
          if (scope === 'all') totalAll = v;
          else totalGame = v;
        }
      }
    }
    const hk = `${tenant}|${i.userId}`;
    const list = this.hist.get(hk) ?? [];
    list.unshift({ id: i.id, game: i.game, score: i.score, at: i.at });
    this.hist.set(hk, list.slice(0, HISTORY_MAX));

    this.bus.emit(tenant, { game: i.game, at: i.at } satisfies UpdateEvent);
    return { duplicate: false, totalAll, totalGame };
  }

  private resolve(tenant: string, spec: BoardSpec): Map<string, number> {
    if ('bucket' in spec) return this.board(boardKey(tenant, spec.game, spec.bucket));
    const sum = new Map<string, number>(); // like ZUNIONSTORE: sum the scores of the same member
    for (const day of spec.days) {
      for (const [u, s] of this.boards.get(boardKey(tenant, spec.game, `d:${day}`)) ?? [])
        sum.set(u, (sum.get(u) ?? 0) + s);
    }
    return sum;
  }

  private sorted(b: Map<string, number>): Row[] {
    return [...b.entries()]
      .map(([userId, score]) => ({ userId, score }))
      .sort((a, c) => c.score - a.score || (a.userId < c.userId ? 1 : a.userId > c.userId ? -1 : 0));
  }

  async top(tenant: string, spec: BoardSpec, offset: number, limit: number) {
    const rows = this.sorted(this.resolve(tenant, spec));
    return { total: rows.length, rows: rows.slice(offset, offset + limit) };
  }

  async rankOf(tenant: string, spec: BoardSpec, userId: string) {
    const rows = this.sorted(this.resolve(tenant, spec));
    const idx = rows.findIndex((r) => r.userId === userId);
    return {
      rank: idx === -1 ? null : idx + 1,
      score: idx === -1 ? 0 : rows[idx]!.score,
      total: rows.length,
    };
  }

  async names(tenant: string, userIds: string[]) {
    const out = new Map<string, string>();
    for (const id of userIds) {
      const n = this.names_.get(`${tenant}|${id}`);
      if (n) out.set(id, n);
    }
    return out;
  }

  async history(tenant: string, userId: string) {
    return [...(this.hist.get(`${tenant}|${userId}`) ?? [])];
  }

  async allow(tenant: string, userId: string, limit: number, windowSec: number) {
    const key = `${tenant}|${userId}`;
    const now = Date.now();
    const cur = this.limits.get(key);
    if (!cur || cur.resetAt <= now) {
      this.limits.set(key, { n: 1, resetAt: now + windowSec * 1000 });
      return true;
    }
    cur.n += 1;
    return cur.n <= limit;
  }

  async subscribe(tenant: string, cb: (e: UpdateEvent) => void) {
    this.bus.on(tenant, cb);
    return () => void this.bus.off(tenant, cb);
  }

  async ping() {}
  async close() {
    this.bus.removeAllListeners();
  }
}
