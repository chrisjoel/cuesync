# 06 - Data and multi-tenancy

**Read this if** you want to understand the platform's tenant-aware schema and the French app's current persistence. The platform schema has RLS; the current comptoir MVP persists its own domain aggregate in PostgreSQL.

**You will learn:** why the database (not the application) must enforce tenant isolation, how Row-Level Security works,
how idempotency is stored, and where Redis and PostGIS fit.

Files: [`infra/db/migrations/001_init.sql`](../infra/db/migrations/001_init.sql),
[`infra/db/test/rls.test.ts`](../infra/db/test/rls.test.ts), [`services/sync-service/src/store.ts`](../services/sync-service/src/store.ts).

> **Verified vs not verified.**
> Verified by automated tests on a real PostgreSQL engine (PGlite, Postgres compiled to WebAssembly): the schema loads, tenant
> isolation works, "forgot to set the tenant" **fails closed**, cross-tenant writes are rejected, tickets cannot be over-consumed,
> a mutation id cannot be applied twice.
> **Not verified:** PostGIS (`geography`, `ST_DWithin`) - PGlite has no PostGIS, so that one column type was swapped for `point` in the test.
> The French app's comptoir data is not stored in these RLS tables. The comptoir persists its own data in PostgreSQL in Compose/Kubernetes, while the simple local developer stack uses JSON. The new aggregate adapter and Cloud SQL deployment have not yet been validated against a live staging instance.

---

## 1. What "multi-tenant" means here

A **tenant** is one customer organisation: a venue chain, a league, an organizer. All tenants share the same servers and the same
database tables, and **must never see each other's data**. This is cheaper than one deployment per customer, but the isolation
has to be airtight.

Three ways to isolate, from weakest to strongest:

1. **Convention in application code** - every query says `WHERE tenant_id = $1`. One forgotten `WHERE` = a data breach.
2. **Row-Level Security (RLS)** - the *database* adds the filter to every query. A forgotten `WHERE` returns nothing instead of leaking. **<- used by the platform schema in `001_init.sql`; not yet used by the French comptoir aggregate.**
3. **Database or schema per tenant** - strongest, but expensive to operate and migrate at scale.

---

## 2. Row-Level Security explained with the actual SQL

```sql
ALTER TABLE venues ENABLE ROW LEVEL SECURITY;   -- turn the feature on for this table
ALTER TABLE venues FORCE  ROW LEVEL SECURITY;   -- apply it even to the table's OWNER

CREATE POLICY tenant_isolation ON venues
  USING      (tenant_id = current_setting('app.tenant_id')::uuid)   -- which rows can I SEE / modify
  WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);  -- which rows can I WRITE
```

- `current_setting('app.tenant_id')` reads a *session variable* the application sets for each request.
- `USING` filters reads, updates and deletes. `WITH CHECK` validates new/changed rows.
- The application connects as role **`cuesync_app`**: not a superuser, not the owner. **Superusers bypass RLS entirely**, which is
  why the app must never connect as one. (The test seeds data as superuser, then does `SET ROLE cuesync_app` to behave like the app.)

### The per-request pattern

```sql
BEGIN;
SELECT set_config('app.tenant_id', '<tenant uuid from the VERIFIED JWT>', true);  -- true = this transaction only
-- ...all queries of this request...
COMMIT;
```

The `true` matters enormously with **connection pools**: connections are reused by different requests. A session-wide setting would
leak tenant A's identity to the next request. Transaction-local settings reset at `COMMIT`/`ROLLBACK`.

After the transaction ends the setting is an empty string, and `''::uuid` raises an error - so a request that forgets to set the tenant **fails**
instead of seeing everything. That is called *failing closed*, and the test `fails closed when the tenant was not set` proves it.

### What the tests prove (`pnpm --filter @cuesync/db test`)

| Test | Attack / mistake simulated | Result |
|---|---|---|
| fails closed | query without setting the tenant | error |
| only its own rows | tenant A reads `venues` | sees only `venue-A` |
| WITH CHECK | tenant A inserts a row tagged tenant B | rejected by RLS |
| cross-tenant UPDATE | tenant A updates tenant B's venue | 0 rows touched |
| ticket over-consume | `consumed > purchased` | rejected by `CHECK` |
| duplicate mutation | same `(tenant_id, id)` twice | rejected by primary key |

Try it: in `001_init.sql` comment out a `CREATE POLICY` and re-run the tests - watch isolation tests fail. A test that fails when you break the code is a test you can trust.

### Pitfalls worth knowing
- `BYPASSRLS` role attribute and superusers skip RLS. Migrations run as an owner role; the app runs as `cuesync_app`.
- Views run with their *owner's* rights by default and can bypass RLS (use `security_invoker` views on PG15+).
- RLS adds a filter to every query: keep `tenant_id` indexed (put it first in composite indexes for big tables).
- Tenant id must come from the **verified token** (the edge Worker puts it in `x-tenant-id` after checking the JWT), never from the request body.

---

## 3. The tables, and why they look like this

| Table | Purpose | Notable design choice |
|---|---|---|
| `tenants` | the customers | not RLS-protected: only the platform reads it |
| `venues` | a pool hall: `location geography(Point,4326)`, `table_count`, `amenities text[]` | GiST index on `location` makes "venues within 5 km" fast |
| `tickets` | what a player bought: `kind` (`time`/`frames`), `purchased`, `consumed` | `CHECK (consumed <= purchased)` - the database refuses over-consumption |
| `queue_entries` | who is waiting/playing | index `(venue_id, status, priority DESC, joined_at)` matches the queue's sort order exactly |
| `processed_mutations` | idempotency ledger | primary key `(tenant_id, id)` |
| `matches` | result of a game | `CHECK (winner_id IN (player_a, player_b))` |
| `ratings` | Elo per player per tenant | starts at 1500 |

**Principle: put invariants in the database.** Application code has bugs and races; a `CHECK` constraint holds even when two
servers handle the same ticket at the same millisecond.

---

## 4. Idempotency, end to end

The phone creates a UUID per change (`outbox.id`). It may send the same batch several times (bad network, retry, background sync
firing twice). The server must apply each change **once**:

```
POST /v1/sync/batch  { items: [ {id: U1, type: "queue.checkin", ...}, ... ] }
  for each item:
     store.runOnce(tenantId, U1, apply)
        first time  -> run apply(), remember the result      -> status "applied"
        second time -> do NOT run apply(); return the memory -> status "duplicate"
```

Production implementation (documented in `store.ts`, not built yet):

```sql
BEGIN;
SELECT set_config('app.tenant_id', $1, true);
INSERT INTO processed_mutations (tenant_id, id, result) VALUES ($1, $2, '{}')
  ON CONFLICT DO NOTHING;               -- 0 rows inserted => it is a replay
-- if inserted: apply the business change (e.g. UPDATE tickets SET consumed = consumed + 1 ...)
-- then UPDATE processed_mutations SET result = ... 
COMMIT;                                  -- ledger row and business change succeed or fail TOGETHER
```

The ledger row and the business change are in **one transaction** - the crucial point. If they were separate, a crash between the two would either
apply a change without recording it (double-apply on retry) or record without applying (lost change).

The in-memory version stores *promises*, so two concurrent requests carrying the same id also run `apply` only once. It forgets everything on restart, which is exactly why it is not enough for production.

---

## 5. Where Redis and PostGIS fit (roadmap)

**Redis** (not in the code yet): an in-memory store for data that is read very often and can be rebuilt.
- Leaderboards: a **sorted set** (`ZADD ranking:<tenant> 1623.5 player`, `ZREVRANGE ... 0 9`) gives the top 10 in O(log n).
- Short-lived caches of venue capacity.
- Never the *source of truth*: if Redis is wiped, PostgreSQL rebuilds it.
The live queue itself lives in the **Durable Object**, not Redis (see `01-architecture.md` for why).

**PostGIS** (schema ready, untested): "venues within 5 km, nearest first":

```sql
SELECT id, name, ST_Distance(location, ST_MakePoint($lng,$lat)::geography) AS metres
FROM venues
WHERE ST_DWithin(location, ST_MakePoint($lng,$lat)::geography, 5000)   -- uses the GiST index
ORDER BY metres LIMIT 20;
```
Note PostGIS takes **longitude first, then latitude**. A classic bug is swapping them (you land in the ocean). To test it for real, run `docker run -e POSTGRES_PASSWORD=x -p 5432:5432 postgis/postgis:16-3.4` and apply the migration.

**Read replicas** (`cloudsql` Terraform module): copies of the database that serve read-only queries (rankings, venue search), leaving the primary for writes.
Replicas lag by a few milliseconds, so *read-your-own-write* screens (e.g. just after buying a ticket) must read from the primary.

## 6. Current French app storage: serialized comptoir aggregate

The phone accounts, hall books, tickets, till entries, loyalty, shifts and tournament state use the `ComptoirStore` domain model. In the local `pnpm dev:stack`, this is an ignored JSON file for convenience. Docker Compose and Kubernetes run the PostgreSQL adapter and apply `infra/db/migrations/002_comptoir_state.sql`.

The PostgreSQL adapter stores the entire state as one JSONB row. Each request locks that row with `SELECT ... FOR UPDATE`, imports it into the domain store, and writes the new snapshot on commit. This prevents lost updates when two comptoir replicas serve the same time and makes state survive app restarts, but every write is serialized. It is an MVP bridge, not a normalized tenant model: current account/venue ownership checks are in application logic, not the RLS policies above. Before higher volume or stronger tenant isolation, move entities into normalized tables with tenant keys and policies, then add concurrency and migration tests.

Migration runner behavior: files are sorted by name, recorded in `cuesync_schema_migrations`, and applied under a PostgreSQL advisory lock. The staging migration Job runs before the app rollout. Never edit an applied migration; add a forward migration instead.

---

## 7. Exercises

1. Run `pnpm --filter @cuesync/db test`. Then delete the `FORCE ROW LEVEL SECURITY` line for one table and explain what changes for the table owner.
2. Add a `payments` table with RLS, extend the `FOREACH` list, and add a test proving tenant isolation for it.
3. Write a migration that *adds* a nullable column `venues.city`. Why is "add nullable column" safe during a rolling deploy but "rename column" is not?
4. Implement `PostgresMutationStore` behind the `MutationStore` interface and run the existing sync-service tests against it (use PGlite for the tests).
