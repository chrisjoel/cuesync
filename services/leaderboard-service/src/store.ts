import type { Game, ScoreHistoryItem } from '@cuesync/contracts';
import type { Bucket } from './periods';

export interface SubmitInput {
  /** idempotency key: submitting the same id twice counts once */
  id: string;
  userId: string;
  userName: string;
  game: Game;
  score: number;
  /** epoch ms, decided by the SERVER (a phone's clock is not trusted for leaderboards) */
  at: number;
}

export interface SubmitResult {
  duplicate: boolean;
  totalAll: number;
  totalGame: number;
}

/** Which sorted set to read: a ready-made bucket (all-time/day/week/month), or the sum of several day buckets. */
export type BoardSpec = { game: 'all' | Game; bucket: Bucket } | { game: 'all' | Game; days: string[] };

export interface Row {
  userId: string;
  score: number;
}

export interface UpdateEvent {
  game: Game;
  at: number;
}

export const HISTORY_MAX = 1000;

/**
 * Everything the service needs from storage. Two implementations behave identically
 * (store.contract.ts runs the same tests against both): Redis (real) and memory (local dev without Redis).
 * The tenant is always the FIRST argument and is part of every key: data never crosses tenants.
 */
export interface LeaderboardStore {
  submit(tenant: string, input: SubmitInput): Promise<SubmitResult>;
  /** `total` = number of ranked players on that board; `rows` = ranks offset+1 ... offset+limit */
  top(
    tenant: string,
    spec: BoardSpec,
    offset: number,
    limit: number,
  ): Promise<{ total: number; rows: Row[] }>;
  /** rank is 1-based, or null if the user has no score on this board */
  rankOf(
    tenant: string,
    spec: BoardSpec,
    userId: string,
  ): Promise<{ rank: number | null; score: number; total: number }>;
  names(tenant: string, userIds: string[]): Promise<Map<string, string>>;
  /** newest first, at most HISTORY_MAX */
  history(tenant: string, userId: string): Promise<ScoreHistoryItem[]>;
  /** fixed-window rate limit. true = allowed */
  allow(tenant: string, userId: string, limit: number, windowSec: number): Promise<boolean>;
  subscribe(tenant: string, cb: (e: UpdateEvent) => void): Promise<() => void>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

/** Key names. `{tenant}` is a Redis Cluster "hash tag": all of a tenant's keys land on the same shard, so Lua scripts and unions work. */
export const keyPrefix = (tenant: string) => `cs:{${tenant}}`;
export const boardKey = (tenant: string, game: string, bucket: Bucket) =>
  `${keyPrefix(tenant)}:lb:${game}:${bucket}`;
export const eventsChannel = (tenant: string) => `${keyPrefix(tenant)}:events`;
