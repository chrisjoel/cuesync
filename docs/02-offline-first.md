# 02 - Offline-first, line by line

**Read this if** you want the library that saves a tap on the phone and sends it once when the network returns.

The hall app you open at http://localhost:5173 saves its demo in `localStorage`. It does not show the old English "Check in" button. This page is `packages/offline-sync`, used by the service stack.

Code: `packages/offline-sync/src/db.ts`, `outbox.ts` - Tests: `packages/offline-sync/test/outbox.test.ts` - Contract: `packages/contracts/src/index.ts`

## 1. The problem

A normal web app does: *user taps -> request to server -> wait -> update screen*. With no network, step 2 fails and the user is stuck.

Offline-first reverses it: *user taps -> **write locally** -> update screen -> **later** tell the server*.
That raises three hard questions. Each has a standard answer used in this project:

| Question | Answer | Where |
|---|---|---|
| How do we not **lose** a change if the app closes or crashes? | Persist it in IndexedDB in the **same transaction** as the local update | `enqueueMutation` |
| How do we not **apply a change twice** if the network drops after the server processed it but before we heard back? | **Idempotency key** (UUID made on the device) + server remembers processed ids | `sync-service/src/store.ts` |
| What if the server **disagrees** (ticket already used)? | The server is the judge: it answers `rejected`; the client keeps the item flagged `dead` and tells the user | `flushOutbox` |

## 2. Data model in IndexedDB (`db.ts`)

IndexedDB is a key-value database with "object stores" (like tables) and "indexes".

```
outbox      key: id (uuid)       index: by-created   <- changes waiting to be sent
tickets     key: id                                   <- active tickets (readable offline)
queueState  key: venueId                              <- last known position/ETA
venueMaps   key: venueId                              <- saved map data
```

An outbox row: `{ id, type, payload, createdAt, attempts, nextAttemptAt, status: 'pending'|'dead', lastError? }`.

`getDB()` uses the `idb` library (a thin promise wrapper over the clunky native API). `upgrade()` runs only when the database
version changes - **this is how you do schema migrations on a user's phone**: bump `DB_VERSION`, add `if (oldVersion < 2) {...}`.

## 3. Writing a change (`enqueueMutation`)

```ts
const tx = db.transaction(['outbox', 'tickets', 'queueState'], 'readwrite');
await applyLocally(tx);                       // 1. optimistic local change
await tx.objectStore('outbox').put({...});    // 2. the outbox entry
await tx.done;                                // 3. commit: both or neither
```

**Why one transaction?** If we did step 1 and the app crashed before step 2, the screen would show a check-in that will never be sent.
The test "writes NOTHING when the local change throws" proves the all-or-nothing behaviour.

The UUID is `crypto.randomUUID()`. It is created **once, on the device**, and travels with the item forever. That is what makes replays recognizable.

## 4. Delivering (`flushOutbox`)

Step by step:

1. **Lock** (`withFlushLock`): Web Locks API so two tabs (or the service worker + a tab) never flush at once. Falls back to an in-memory flag where `navigator.locks` is missing (like Node in tests).
2. **Select due items**: `status === 'pending' && nextAttemptAt <= now`, oldest first, max 25 (`BATCH_SIZE`). Order matters: "check in" must arrive before "redeem frame".
3. **POST** the batch with the bearer token.
4. **Network/HTTP error** -> every item in the batch gets `attempts + 1` and `nextAttemptAt = now + backoff`; after 8 attempts it becomes `dead`. The function **throws** so the browser's Background Sync knows to retry.
5. **Results** -> per item: `applied`/`duplicate` -> delete; `rejected` -> keep, mark `dead` + reason.
6. **Unanswered items** (server bug) -> retry later; and if *nothing* was answered we `return` instead of looping forever (test: "does not loop forever").

### Backoff with jitter (`backoffMs`)

`min(2^attempts * 1000, 5 min) + random(0..1 s)` -> 2 s, 4 s, 8 s ... capped at 5 minutes.
The random part ("jitter") matters: after an outage thousands of phones reconnect at the same second; jitter spreads the load so they do not stampede the server.

## 5. Triggers: when does a flush happen?

1. Right after a tap (try immediately).
2. **Background Sync** (`reg.sync.register('cuesync-outbox')`): the browser wakes the service worker when connectivity returns, even if the tab is closed (Chrome/Android).
   The service worker cannot import our modules, so it **messages an open tab** to flush (`apps/web/public/sw.js`). Honest limitation: if no tab is open, the message has no receiver. A production build should bundle the sync code into the service worker.
3. Fallbacks for iOS Safari (no Background Sync): the `online` event and `visibilitychange` (tab becomes visible) in `installSyncTriggers`.

## 6. The server side (`services/sync-service`)

```ts
const { result, replay } = await store.runOnce(tenantId, item.id, async () => {
  const check = PAYLOAD_SCHEMAS[item.type].safeParse(item.payload);
  if (!check.success) return { status: 'rejected', reason: 'invalid_payload' };
  return apply(ctx, item);
});
results.push({ id: item.id, ...(replay ? { status: 'duplicate' } : result) });
```

`runOnce` is the whole trick. The in-memory version stores **promises**, so two *concurrent* requests with the same id still run `apply` once (test: "two concurrent requests...").
The production version is PostgreSQL:

```sql
-- in ONE transaction with the business change
INSERT INTO processed_mutations (tenant_id, id, result) VALUES ($1, $2, $3)
ON CONFLICT (tenant_id, id) DO NOTHING;
-- 0 rows inserted => it was already processed => return the stored result as 'duplicate'
```

Tenants are part of the key, so tenant A can never "occupy" an id that tenant B uses (test: "keeps tenants apart").

## 7. Conflict policy (write it down - it is a product decision)

| Situation | Policy |
|---|---|
| Ticket already consumed elsewhere | Server `rejected`; UI shows "this ticket was already used"; local ticket is refreshed |
| Check-in for a venue that closed | `rejected`; user notified |
| Two check-ins by the same player | Second is a different UUID but the business rule (one active entry per player) rejects it |
| Phone clock is wrong | We send `clientTs` for information only; the **server** timestamps events. Never trust client clocks for ordering across devices |

## 8. What cannot be offline (and why)

Buying a ticket needs the payment provider. The design allows *showing* a purchased ticket and *using* it offline, not *creating* paid value offline.
Be explicit about this in product copy; users forgive "you need signal to buy" more than a purchase that silently fails.

## 9. Exercises

1. **Easy.** Add a new outbox type `'player.profile.update'`: add it to `OUTBOX_TYPES` and a payload schema in `contracts`; watch TypeScript force you to handle it in `PAYLOAD_SCHEMAS`.
2. **Medium.** Write a test showing that items are delivered **in creation order** across two batches.
3. **Medium.** Make `flushOutbox` stop retrying after the server returns HTTP 401 and call a `onAuthExpired()` callback instead of burning attempts.
4. **Hard.** Replace `InMemoryMutationStore` with a PostgreSQL implementation (`pg` library) using `INSERT ... ON CONFLICT` inside a transaction, and test it against a real PostgreSQL started with Docker.
5. **Hard.** Bundle the flush code into the service worker (Workbox `BackgroundSyncPlugin` or a Vite-built SW) so syncing works with no tab open.
