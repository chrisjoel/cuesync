# 01 - Architecture

**Read this if** you want the cloud picture (phone, Cloudflare, Kubernetes, databases). The screens you click on your laptop are in [`00-start-here.md`](00-start-here.md).

> The app at http://localhost:5173 is the French hall UI: Autour, Tableau, Profil, FECABI, and Gérant. It stores the demo in the browser. This page is the larger platform in the repo. Boxes marked roadmap are not running when you only start `apps/web`.

## The picture

```mermaid
flowchart TB
  subgraph Client["Client - PWA (low-end friendly)"]
    UI["UI: French hall app (Autour, Tableau, Profil, FECABI, Gérant)"]
    SW["Service Worker: app-shell cache + Background Sync"]
    IDB[("IndexedDB: tickets, queue snapshot, venue maps, OUTBOX")]
    UI <--> IDB
    SW -.wakes a tab.-> UI
  end

  subgraph Edge["Cloudflare edge"]
    WAF["DNS, TLS, WAF, bot rules, rate limiting"]
    ACCESS["Cloudflare Access (staff portal, mTLS devices)"]
    PAGES["Pages: static PWA"]
    WRK["Worker edge-gateway: JWT verify, routing, strips forged headers"]
    DO[["Durable Object QueueRoom (one per venue)"]]
  end

  subgraph GKE["GKE cluster (Kubernetes)"]
    SYNC["sync-service (Fastify)"]
    RANK["ranking-service (Go)"]
    TICKET["ticket-service (roadmap)"]
    VENUE["venue-service (roadmap)"]
    TOURN["tournament-service (roadmap)"]
  end

  subgraph Data["Data"]
    PG[("PostgreSQL + PostGIS + RLS")]
    RD[("Redis (roadmap)")]
  end

  UI -->|HTTPS| WAF --> WRK
  PAGES -.static files.-> UI
  ACCESS --> WRK
  WRK -->|WebSocket /v1/venues/:id/live| DO
  WRK -->|"REST + trusted identity headers"| SYNC & RANK
  DO -.persist commands (TODO).-> TICKET
  SYNC & TICKET & TOURN --> PG
  VENUE & RANK --> PG
  TICKET --> RD
```

## Three journeys through the system

### Journey A - check in while offline, then reconnect

1. **Tap.** `enqueueMutation()` opens one IndexedDB transaction: update the local queue snapshot **and** add an outbox row `{id: UUID, type: 'queue.checkin', payload}`. Both or neither (atomic).
2. **UI updates instantly** from IndexedDB. No network involved.
3. The browser registers a Background Sync tag. (iOS Safari does not support it, so `installSyncTriggers` also listens for `online` and tab focus.)
4. **Network returns.** `flushOutbox()` takes a lock (one flusher at a time), sends due items in order, in batches of 25, to `POST /v1/sync/batch`.
5. **Edge Worker:** rate limit -> verify JWT -> delete any forged identity headers -> add the verified `x-tenant-id` / `x-user-id` and the shared origin secret -> proxy to the cluster.
6. **sync-service:** checks the origin secret, then for each item runs `store.runOnce(tenant, id, ...)`. First time: validate payload, apply, remember result -> `applied`. Replay: return `duplicate` without applying.
7. **Phone:** `applied`/`duplicate` -> delete the outbox row. `rejected` -> keep it flagged `dead` so the UI can tell the user. Network error -> exponential backoff + jitter.

### Journey B - live queue on a venue TV

1. The TV app opens a WebSocket to `/v1/venues/:id/live`. The Worker verifies the JWT, then forwards to the Durable Object named `"{tenant}:{venue}"`.
2. `QueueRoom` accepts the socket (WebSocket Hibernation: no cost while idle), sends the current projection computed by `projectQueue()`.
3. A staff member sends `{cmd:'start', ...}`. The DO is single-threaded, so commands are processed one at a time: no locks, no race conditions. It updates its state and **broadcasts** the new projection to every connected socket.
4. An **alarm** (timer) wakes the DO every 15 s while someone is connected to run `sweepTimeouts()`: expire no-shows, finish sessions, notify the next player.

### Journey C - rating update

`ranking-service` exposes `POST /v1/elo/compute`. Given two players' rating + games played and the winner, it returns the new ratings. (In the finished product, `ticket-service` or the match log publishes an event; the ranking service consumes it and writes to PostgreSQL.)

## Decisions and trade-offs (ADR style)

| Decision | Alternatives considered | Why this one | Cost / risk |
|---|---|---|---|
| **Durable Object per venue** for live queue | Redis ZSET + pub/sub on k8s; Postgres `LISTEN/NOTIFY` | Single-threaded per venue -> atomicity for free; WebSockets handled at the edge, close to users; scales to zero | Vendor-specific (Cloudflare). Must still persist to Postgres for durability. |
| **PostgreSQL = durable truth**, DO = live projection | DO as the only store | Tickets are money. SQL constraints, backups, audits | Two places hold queue data; the DO must be rebuilt from Postgres if lost (design the "rehydrate" path) |
| **Offline outbox + idempotency keys** | Optimistic UI with retries only; CRDTs | Simple, explainable, exactly-once effect even with duplicates | Server must be the judge in conflicts (`rejected`); some actions (buying) cannot be offline |
| **JWT verified at the edge** | Verify inside every service | Bad traffic never reaches the cluster; one place to audit | Services trust the edge. Mitigated with the shared origin secret + (production) Authenticated Origin Pulls/mTLS |
| **Kubernetes (GKE Autopilot)** for core services | Cloud Run; plain VMs; everything on Workers | You want to learn and demonstrate Kubernetes; Autopilot removes node management | More moving parts than Cloud Run. For a tiny MVP, Cloud Run would be cheaper to operate. |
| **Monorepo (pnpm + Turborepo)** | Many repos | Shared `contracts` package means browser, edge and services can never disagree about the protocol | Tooling discipline needed; CI should build only what changed (Turborepo caching) |
| **Go for ranking/brackets, TypeScript elsewhere** | All TypeScript | CPU-bound, concurrent, tiny static binaries (distroless image); also good to learn | Two toolchains in CI |
| **Kustomize** (not Helm) for manifests | Helm | Plain YAML + overlays is easiest to learn and to read in code review | Less templating power; fine at this size |

## Failure modes - what happens when...

| Failure | What the user sees | Why it is safe |
|---|---|---|
| Phone has no network | App opens, shows last known queue, check-in works | Outbox in IndexedDB; app shell cached by the service worker |
| Phone sends the same batch twice (retry after a timeout) | Nothing odd | `processed_mutations` keyed by `(tenant, id)`; second call returns `duplicate` |
| Server crashes mid-batch | Phone keeps the unanswered items and retries later | Items are only deleted after the server answered; replays are harmless |
| A pod dies | Nothing (maybe one failed request, retried) | Deployment recreates it; 2+ replicas; readiness probe stops traffic to unready pods |
| A whole Kubernetes node is drained | Nothing | PodDisruptionBudget keeps at least 1 pod; topology spread puts replicas on different nodes |
| Durable Object evicted / restarted | Screens reconnect and receive a fresh snapshot | State is in DO storage; (roadmap) can be rebuilt from Postgres |
| Attacker forges `x-tenant-id` | Ignored | The edge deletes client-supplied identity headers; services require the origin secret |
| Developer forgets a tenant filter | Query returns nothing / errors | PostgreSQL Row-Level Security fails closed |
| Bad release | Rollout stalls | `maxUnavailable: 0` keeps old pods; the pipeline runs `kubectl rollout undo` on failure |

## What is deliberately NOT here yet

Payments, push notifications, maps/routing provider, production traces, PostgreSQL-backed
stores, Redis. A local Prometheus, Grafana, and Loki stack is in `docs/05-cicd.md` (section 8). Each gap is a clean extension point; see `docs/learning/00-roadmap.md`.
