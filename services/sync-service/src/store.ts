import type { SyncResult } from '@cuesync/contracts';

export type StoredResult = Omit<SyncResult, 'id'>;

/**
 * Idempotency store: "run this mutation at most once, whatever happens".
 *
 * Production implementation (next step): PostgreSQL table `processed_mutations`
 *   (tenant_id, id) PRIMARY KEY, result jsonb
 * written in the SAME transaction as the business change, using
 *   INSERT ... ON CONFLICT DO NOTHING
 * so a crash can never apply a change without recording it, or the reverse.
 */
export interface MutationStore {
  runOnce(
    tenantId: string,
    id: string,
    apply: () => Promise<StoredResult>,
  ): Promise<{ result: StoredResult; replay: boolean }>;
}

/** In-memory version used by tests and local development. */
export class InMemoryMutationStore implements MutationStore {
  // Promises (not values) so that two concurrent requests with the same id also run `apply` only once.
  private readonly seen = new Map<string, Promise<StoredResult>>();

  async runOnce(tenantId: string, id: string, apply: () => Promise<StoredResult>) {
    const key = `${tenantId}:${id}`;
    const existing = this.seen.get(key);
    if (existing) return { result: await existing, replay: true };
    const pending = apply();
    this.seen.set(key, pending);
    try {
      return { result: await pending, replay: false };
    } catch (err) {
      this.seen.delete(key); // a crash must not be remembered as a result: allow a retry
      throw err;
    }
  }
}
