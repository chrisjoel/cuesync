import { Redis } from 'ioredis';
import type { ScoreHistoryItem } from '@cuesync/contracts';
import { bucketsFor, type Bucket } from './periods';
import {
  boardKey,
  eventsChannel,
  HISTORY_MAX,
  keyPrefix,
  type BoardSpec,
  type LeaderboardStore,
  type Row,
  type SubmitInput,
  type SubmitResult,
  type UpdateEvent,
} from './store';

/**
 * Redis data model (all keys carry the tenant in a {hash tag}):
 *
 *   cs:{t}:lb:<game|all>:all        ZSET  member = userId, score = total points      (all-time)
 *   cs:{t}:lb:<game|all>:d:2026-11-10   ZSET  ... same, for that UTC day                 (TTL 800 days)
 *   cs:{t}:lb:<game|all>:w:2026-W46     ZSET  ... for that ISO week
 *   cs:{t}:lb:<game|all>:m:2026-11      ZSET  ... for that month
 *   cs:{t}:users                    HASH  userId -> display name
 *   cs:{t}:hist:<userId>            LIST  newest-first JSON of the user's submissions (capped at 1000)
 *   cs:{t}:idem:<submissionId>      STRING "1"  (SET NX EX 7 days) idempotency guard
 *   cs:{t}:events                   PUB/SUB channel, one message per accepted score
 *
 * Commands used and why they are fast:
 *   ZINCRBY  add points to a player in O(log n)           ZREVRANGE ... WITHSCORES   top N in O(log n + N)
 *   ZREVRANK rank of one player in O(log n)               ZSCORE / ZCARD             O(1)
 *   ZUNIONSTORE  sum several day-buckets (reports)
 */
const TTL_SECONDS = 800 * 24 * 3600;
const IDEMPOTENCY_TTL_SECONDS = 7 * 24 * 3600;

// One atomic step: either everything below happens, or (duplicate submission) nothing does.
// Redis runs a Lua script without interleaving any other command, so there is no race between
// "have I seen this id?" and "add the points".
const SUBMIT_LUA = `
if redis.call('SET', KEYS[1], '1', 'NX', 'EX', ARGV[7]) == false then
  return {1, '0', '0'}
end
redis.call('HSET', KEYS[3], ARGV[2], ARGV[3])
local score = tonumber(ARGV[4])
local totalAll, totalGame = '0', '0'
for i = 4, 11 do
  local v = redis.call('ZINCRBY', KEYS[i], score, ARGV[2])
  if i == 4 then totalAll = v end
  if i == 8 then totalGame = v end
  if i ~= 4 and i ~= 8 then redis.call('EXPIRE', KEYS[i], ARGV[6]) end
end
redis.call('LPUSH', KEYS[2], ARGV[5])
redis.call('LTRIM', KEYS[2], 0, ${HISTORY_MAX - 1})
return {0, totalAll, totalGame}
`;

type RedisWithScripts = Redis & {
  submitScore(...args: (string | number)[]): Promise<[number, string, string]>;
};

export class RedisLeaderboardStore implements LeaderboardStore {
  private readonly redis: RedisWithScripts;
  private sub: Redis | null = null;
  private readonly listeners = new Map<string, Set<(e: UpdateEvent) => void>>();

  constructor(url: string) {
    this.redis = new Redis(url, { maxRetriesPerRequest: 2 }) as RedisWithScripts;
    this.redis.defineCommand('submitScore', { numberOfKeys: 11, lua: SUBMIT_LUA });
  }

  async submit(tenant: string, i: SubmitInput): Promise<SubmitResult> {
    const { day, week, month } = bucketsFor(new Date(i.at));
    const buckets: Bucket[] = ['all', `d:${day}`, `w:${week}`, `m:${month}`];
    const keys = [
      `${keyPrefix(tenant)}:idem:${i.id}`,
      `${keyPrefix(tenant)}:hist:${i.userId}`,
      `${keyPrefix(tenant)}:users`,
      ...buckets.map((b) => boardKey(tenant, 'all', b)),
      ...buckets.map((b) => boardKey(tenant, i.game, b)),
    ];
    const item: ScoreHistoryItem = { id: i.id, game: i.game, score: i.score, at: i.at };
    const [dup, totalAll, totalGame] = await this.redis.submitScore(
      ...keys,
      i.id,
      i.userId,
      i.userName,
      i.score,
      JSON.stringify(item),
      TTL_SECONDS,
      IDEMPOTENCY_TTL_SECONDS,
    );
    if (dup === 1) return { duplicate: true, totalAll: 0, totalGame: 0 };
    // Tell every service instance (and through them every connected phone) that a board changed.
    await this.redis.publish(
      eventsChannel(tenant),
      JSON.stringify({ game: i.game, at: i.at } satisfies UpdateEvent),
    );
    return { duplicate: false, totalAll: Number(totalAll), totalGame: Number(totalGame) };
  }

  /** A ready-made bucket is read directly. A day-range is summed into a short-lived temporary sorted set. */
  private async resolve(tenant: string, spec: BoardSpec): Promise<string> {
    if ('bucket' in spec) return boardKey(tenant, spec.game, spec.bucket);
    const tmp = `${keyPrefix(tenant)}:tmp:${spec.game}:${spec.days[0]}:${spec.days.at(-1)}`;
    const sources = spec.days.map((d) => boardKey(tenant, spec.game, `d:${d}`));
    // ZUNIONSTORE with no WEIGHTS/AGGREGATE sums the scores of the same member across all the sets.
    await this.redis
      .multi()
      .zunionstore(tmp, sources.length, ...sources)
      .expire(tmp, 10)
      .exec();
    return tmp;
  }

  async top(tenant: string, spec: BoardSpec, offset: number, limit: number) {
    const key = await this.resolve(tenant, spec);
    const [raw, total] = await Promise.all([
      this.redis.zrevrange(key, offset, offset + limit - 1, 'WITHSCORES'),
      this.redis.zcard(key),
    ]);
    const rows: Row[] = [];
    for (let i = 0; i < raw.length; i += 2) rows.push({ userId: raw[i]!, score: Number(raw[i + 1]) });
    return { total, rows };
  }

  async rankOf(tenant: string, spec: BoardSpec, userId: string) {
    const key = await this.resolve(tenant, spec);
    const [rank, score, total] = await Promise.all([
      this.redis.zrevrank(key, userId),
      this.redis.zscore(key, userId),
      this.redis.zcard(key),
    ]);
    return { rank: rank === null ? null : rank + 1, score: score === null ? 0 : Number(score), total };
  }

  async names(tenant: string, userIds: string[]) {
    const out = new Map<string, string>();
    if (userIds.length === 0) return out;
    const values = await this.redis.hmget(`${keyPrefix(tenant)}:users`, ...userIds);
    userIds.forEach((id, idx) => {
      const v = values[idx];
      if (v) out.set(id, v);
    });
    return out;
  }

  async history(tenant: string, userId: string) {
    const raw = await this.redis.lrange(`${keyPrefix(tenant)}:hist:${userId}`, 0, HISTORY_MAX - 1);
    return raw.map((r) => JSON.parse(r) as ScoreHistoryItem);
  }

  async allow(tenant: string, userId: string, limit: number, windowSec: number) {
    const key = `${keyPrefix(tenant)}:rl:${userId}`;
    // SET NX EX creates the counter with its expiry only if it does not exist yet; INCR then counts.
    const res = await this.redis.multi().set(key, 0, 'EX', windowSec, 'NX').incr(key).exec();
    const n = Number(res?.[1]?.[1] ?? Infinity);
    return n <= limit;
  }

  async subscribe(tenant: string, cb: (e: UpdateEvent) => void) {
    if (!this.sub) {
      // A connection in subscriber mode can run nothing else, hence a dedicated one.
      this.sub = this.redis.duplicate();
      this.sub.on('message', (channel: string, message: string) => {
        for (const fn of this.listeners.get(channel) ?? []) {
          try {
            fn(JSON.parse(message) as UpdateEvent);
          } catch {
            /* ignore malformed events */
          }
        }
      });
    }
    const channel = eventsChannel(tenant);
    let set = this.listeners.get(channel);
    if (!set) {
      this.listeners.set(channel, (set = new Set()));
      await this.sub.subscribe(channel);
    }
    set.add(cb);
    return () => {
      set.delete(cb);
      if (set.size === 0) {
        this.listeners.delete(channel);
        void this.sub?.unsubscribe(channel);
      }
    };
  }

  async ping() {
    await this.redis.ping();
  }

  async close() {
    await Promise.allSettled([this.sub?.quit(), this.redis.quit()]);
  }
}
