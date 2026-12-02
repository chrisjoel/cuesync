import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { OutboxType } from '@cuesync/contracts';

export interface OutboxItem {
  /** UUID generated on the device. Doubles as the server-side idempotency key. */
  id: string;
  type: OutboxType;
  payload: unknown;
  createdAt: number;
  attempts: number;
  /** exponential backoff: do not retry before this timestamp */
  nextAttemptAt: number;
  /** 'dead' = refused by the server or too many attempts. Kept so the UI can show it. */
  status: 'pending' | 'dead';
  lastError?: string;
}

export interface LocalTicket {
  id: string;
  venueId: string;
  kind: 'time' | 'frames';
  remaining: number;
  updatedAt: number;
}

export interface QueueSnapshot {
  venueId: string;
  position: number | null;
  etaMs: number | null;
  updatedAt: number;
}

export interface VenueMap {
  venueId: string;
  geojson: unknown;
  cachedAt: number;
}

export interface CueSyncDB extends DBSchema {
  outbox: { key: string; value: OutboxItem; indexes: { 'by-created': number } };
  tickets: { key: string; value: LocalTicket };
  queueState: { key: string; value: QueueSnapshot };
  venueMaps: { key: string; value: VenueMap };
}

export const DB_NAME = 'cuesync';
export const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<CueSyncDB>> | undefined;

/** Open (and on first run create) the local database. Safe to call many times. */
export function getDB(): Promise<IDBPDatabase<CueSyncDB>> {
  dbPromise ??= openDB<CueSyncDB>(DB_NAME, DB_VERSION, {
    upgrade(db) {
      const outbox = db.createObjectStore('outbox', { keyPath: 'id' });
      outbox.createIndex('by-created', 'createdAt');
      db.createObjectStore('tickets', { keyPath: 'id' });
      db.createObjectStore('queueState', { keyPath: 'venueId' });
      db.createObjectStore('venueMaps', { keyPath: 'venueId' });
    },
  });
  return dbPromise;
}

/** Tests only: forget the cached connection. */
export function resetDBForTests(): void {
  dbPromise = undefined;
}
