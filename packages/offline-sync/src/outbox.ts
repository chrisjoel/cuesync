import type { IDBPTransaction } from 'idb';
import type { OutboxType, SyncResult } from '@cuesync/contracts';
import { getDB, type CueSyncDB, type OutboxItem } from './db';

export const SYNC_ENDPOINT = '/v1/sync/batch';
export const MAX_ATTEMPTS = 8;
export const BATCH_SIZE = 25;
export const SYNC_TAG = 'cuesync-outbox';

export type LocalTx = IDBPTransaction<CueSyncDB, ['outbox', 'tickets', 'queueState'], 'readwrite'>;

/**
 * Optimistic local write + outbox entry in ONE IndexedDB transaction.
 * Either both happen or neither does, so the UI never shows a change that will never be synced.
 */
export async function enqueueMutation(
  type: OutboxType,
  payload: unknown,
  applyLocally: (tx: LocalTx) => Promise<void>,
): Promise<string> {
  const db = await getDB();
  const id = crypto.randomUUID();
  const now = Date.now();
  const tx = db.transaction(['outbox', 'tickets', 'queueState'], 'readwrite');
  await applyLocally(tx);
  await tx.objectStore('outbox').put({
    id,
    type,
    payload,
    createdAt: now,
    attempts: 0,
    nextAttemptAt: now,
    status: 'pending',
  });
  await tx.done;
  await requestBackgroundSync();
  return id;
}

/** Ask the browser to wake the service worker when connectivity returns (not available on iOS Safari). */
async function requestBackgroundSync(): Promise<void> {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    // NOT `.ready`: that promise never resolves when no service worker is registered (e.g. dev mode),
    // which would freeze every enqueueMutation() call. getRegistration() answers immediately.
    const reg = (await navigator.serviceWorker.getRegistration()) as
      | (ServiceWorkerRegistration & {
          sync?: { register(tag: string): Promise<void> };
        })
      | undefined;
    await reg?.sync?.register(SYNC_TAG);
  } catch {
    /* fallback triggers (online / visibilitychange) are installed by installSyncTriggers */
  }
}

/** Only one flush at a time, across tabs when the Web Locks API exists. */
let localLockBusy = false;
async function withFlushLock(fn: () => Promise<void>): Promise<void> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (locks) {
    await locks.request('cuesync-flush', { ifAvailable: true }, async (lock) => {
      if (lock) await fn();
    });
    return;
  }
  if (localLockBusy) return;
  localLockBusy = true;
  try {
    await fn();
  } finally {
    localLockBusy = false;
  }
}

/**
 * Send every due outbox item to the server, oldest first, in batches.
 * Safe to call from the service worker, on tab focus, or on the 'online' event.
 * Throws on network failure so that Background Sync retries later.
 */
export const OUTBOX_CHANGED = 'cuesync:outbox-changed';

export async function flushOutbox(getToken: () => Promise<string>): Promise<void> {
  try {
    await flushOutboxInner(getToken);
  } finally {
    // Tell the UI (any tab code) that the outbox may have changed, so counters refresh without polling.
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(OUTBOX_CHANGED));
  }
}

async function flushOutboxInner(getToken: () => Promise<string>): Promise<void> {
  await withFlushLock(async () => {
    const db = await getDB();
    for (;;) {
      const now = Date.now();
      const all = await db.getAllFromIndex('outbox', 'by-created');
      const due = all.filter((i) => i.status === 'pending' && i.nextAttemptAt <= now).slice(0, BATCH_SIZE);
      if (due.length === 0) return;

      let results: SyncResult[];
      try {
        const res = await fetch(SYNC_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${await getToken()}` },
          body: JSON.stringify({
            items: due.map(({ id, type, payload, createdAt }) => ({
              id,
              type,
              payload,
              clientTs: createdAt,
            })),
          }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        results = ((await res.json()) as { results: SyncResult[] }).results;
      } catch (err) {
        await Promise.all(due.map((i) => scheduleRetry(i, String(err))));
        throw err;
      }

      const answered = new Set<string>();
      const tx = db.transaction('outbox', 'readwrite');
      for (const r of results) {
        const item = due.find((i) => i.id === r.id);
        if (!item) continue;
        answered.add(r.id);
        if (r.status === 'applied' || r.status === 'duplicate') {
          await tx.store.delete(r.id);
        } else {
          // rejected: the server is authoritative. Keep it, flagged, so the UI can tell the user.
          await tx.store.put({ ...item, status: 'dead', lastError: r.reason ?? 'rejected' });
        }
      }
      await tx.done;

      // Items the server did not answer: retry later (prevents an endless loop on a buggy server).
      const unanswered = due.filter((i) => !answered.has(i.id));
      await Promise.all(unanswered.map((i) => scheduleRetry(i, 'no result from server')));
      if (unanswered.length === due.length) return;
    }
  });
}

/** Exponential backoff with jitter: 2s, 4s, 8s ... capped at 5 minutes. */
export function backoffMs(attempts: number, random: () => number = Math.random): number {
  return Math.min(2 ** attempts * 1000, 5 * 60_000) + random() * 1000;
}

async function scheduleRetry(item: OutboxItem, error: string): Promise<void> {
  const db = await getDB();
  const attempts = item.attempts + 1;
  await db.put('outbox', {
    ...item,
    attempts,
    lastError: error,
    status: attempts >= MAX_ATTEMPTS ? 'dead' : 'pending',
    nextAttemptAt: Date.now() + backoffMs(attempts),
  });
}

/** Number of items still waiting to be synced (for a small "3 pending" badge in the UI). */
export async function pendingCount(): Promise<number> {
  const db = await getDB();
  const all = await db.getAll('outbox');
  return all.filter((i) => i.status === 'pending').length;
}

/** Fallback triggers for browsers without Background Sync (iOS Safari). Returns a cleanup function. */
export function installSyncTriggers(getToken: () => Promise<string>): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Without a timer, an item in backoff would wait for the NEXT event (online / tab focus) that may never come.
  // After every flush, wake up at the earliest time a pending item becomes due.
  const schedule = async () => {
    clearTimeout(timer);
    const next = (await (await getDB()).getAll('outbox'))
      .filter((i) => i.status === 'pending')
      .map((i) => i.nextAttemptAt);
    if (next.length > 0 && navigator.onLine)
      timer = setTimeout(run, Math.max(500, Math.min(...next) - Date.now() + 50));
  };
  const run = () =>
    void flushOutbox(getToken)
      .catch(() => undefined)
      .then(schedule, schedule);
  const onVisible = () => {
    if (document.visibilityState === 'visible') run();
  };
  addEventListener('online', run);
  document.addEventListener('visibilitychange', onVisible);
  run();
  return () => {
    clearTimeout(timer);
    removeEventListener('online', run);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
