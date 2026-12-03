# 08 - Run the MVP on your machine

**Read this if** you want to boot the service stack (auth, gateway, tickets, halls, scores) on your laptop. The hall screens a beginner should click are in [`00-start-here.md`](00-start-here.md), at http://localhost:5173/#autour. Do not open the player app at `127.0.0.1:5173`.

**You will learn:** how all the pieces talk to each other, how to start them with one command, how to prove it works,
and what is still simulated.

> **Honest status.** Everything below was run and passed in the build environment (Linux): the stack boots, an 8-step
> API smoke test passes through the real gateway, and a real Chromium browser test (offline check-in included) passes.
> **Not tried on your Windows machine yet** - expect small path/shell surprises and tell me the exact error.
> Payments are simulated. The local `pnpm dev:stack` uses a JSON comptoir store; Docker Compose and Kubernetes use PostgreSQL. Staging has not been provisioned or smoke-tested yet.
> The Chromium check mentioned here targeted the older English queue screen. The current `apps/web` screen is the French hall app, and `scripts/e2e-browser.mjs` still looks for "Check in".

## 1. The picture

```
 phone (apps/web :5173)           TV / staff (apps/venue-screen :5174)
        |  /v1/* and /auth/* go to Vite, which proxies them
        v
 edge gateway  :8787  (Cloudflare Worker via `wrangler dev`)
   - verifies the JWT (keys fetched from dev-auth), strips forged identity headers
   - owns the LIVE QUEUE: one Durable Object per venue (WebSocket to phones/screens)
        |  adds trusted x-user-id / x-tenant-id / x-roles / x-origin-secret
        v
 dev origin router :8080  (plays the role of Kubernetes Ingress: picks a service by path)
   /v1/sync -> sync-service :8081      /v1/tickets -> ticket-service :8082
   /v1/public/venues -> venue-service :8083
   /v1/leaderboard, /v1/scores, /v1/reports -> leaderboard-service :8084 (Redis sorted sets, or memory)
 dev-auth :8788  = a FAKE identity provider (register / login / JWKS). Dev only; it refuses NODE_ENV=production.
```

Two flows worth understanding:

1. **Check-in (offline-first).** The phone writes the intent to IndexedDB (outbox) -> later POSTs `/v1/sync/batch` ->
   sync-service verifies the ticket with ticket-service -> calls the gateway's `/internal/venues/:id/command` (protected by the
   shared secret) -> the venue's Durable Object adds you to the queue and broadcasts a snapshot to every connected screen.
   The mutation id is the queue entry id, so a retry can never queue you twice.
2. **Score (roadmap.sh leaderboard project).** `score.submit` travels the same outbox path -> leaderboard-service adds the
   points with one Lua script that (a) refuses a replayed id, (b) `ZINCRBY`s the player into 8 sorted sets (day / week / month / all,
   for the game and for "all games") atomically. Reads are `ZREVRANGE` (top N), `ZREVRANK` (rank), `ZSCORE`; the browser listens on
   `/v1/leaderboard/stream` (Server-Sent Events) and refetches when anyone scores.

## 2. Start it

```bash
pnpm install
pnpm dev:stack                         # terminal 1: auth, 4 services, origin router, gateway
pnpm --filter @cuesync/web dev         # terminal 2: player app  http://localhost:5173
pnpm --filter @cuesync/venue-screen dev  # terminal 3: staff/TV http://localhost:5174 (?mode=tv for read-only)
```

Wait for `Ready on http://127.0.0.1:8787` in terminal 1. First run generates `apps/edge-gateway/.dev.vars` (git-ignored) with a random secret.
The same command starts **comptoir** on `http://127.0.0.1:8790`. The French app proxies `/produit` to it. That is the path for a phone account, a hall card, a ticket, and a bracket link. The developer stack uses an ignored local JSON store; Compose and Kubernetes use PostgreSQL as described below.
Staff login for the TV screen: `staff` / `staff-pass-123`. French app accounts are a Cameroon phone (`6` plus 8 digits) and a password of at least 8 characters. One phone opens both the player space and the hall space.

Real Redis (optional): `docker compose up -d redis`, then `REDIS_URL=redis://127.0.0.1:6379 pnpm dev:stack`.
Without it the leaderboard logs a warning and uses memory.

For a persistent local app instead of the developer stack, use Docker Compose from the repository root:

```bash
docker compose up --build
```

Open http://localhost:5173/#autour. Compose starts PostgreSQL, runs the comptoir migrations, then starts the comptoir and web app. State persists in the `postgres-data` volume. This is local-only; its credentials and origin secret are intentionally development defaults.

For Kind on Windows, run `.\scripts\kind-up.ps1`. It creates an ignored local secrets file with a random database password on first run, builds and loads the Kubernetes service images, applies the local PostgreSQL overlay, waits for migrations and rollouts. Keep `infra/k8s/overlays/local/kind-secrets.env` local; the generated password is reused on subsequent runs so the existing local database remains accessible. In another terminal, port-forward the comptoir and run Vite:

```powershell
kubectl -n cuesync port-forward svc/comptoir 8790:80
```

Then in a third terminal set the local origin secret and start Vite:

```powershell
$env:COMPTOIR_ORIGIN_SHARED_SECRET = 'local-dev-secret'
pnpm --filter @cuesync/web dev
```

Open http://localhost:5173/#autour. Stop the port-forward and cluster when finished. Staging deployment steps and prerequisites are in [`05-cicd.md`](05-cicd.md); no staging resources are created by these local commands.

Local metrics, logs, and alerts (separate compose file): `docker compose -f docker-compose.observability.yml up -d`.
How to read a log line and where an alert shows up: [`docs/05-cicd.md`](05-cicd.md) section 8.

## 3. Try it like a user

> **Stale click path.** The steps below describe an older English queue screen ("Create account", "Check in", "Your table is ready"). `apps/web/src/main.ts` now draws the French hall app (Autour, Tableau, Profil, FECABI, Gérant). Those buttons are not on the page. Follow [`00-start-here.md`](00-start-here.md) to use the app. `scripts/e2e-browser.mjs` still looks for a button named "Check in", so that script does not match the current screen. The service map in section 1 is still the service map.

1. Open http://localhost:5173, create an account, buy a ticket for the nearest venue.
2. DevTools -> Network -> **Offline**. Press **Check in**: the app says "1 waiting to sync" and works.
3. Back **Online**: the outbox drains, your position appears (or "Your table is ready!" if a table is free).
4. Open the venue screen as `staff`; press **Start** for you, then **Finish** - your ticket is charged the minutes played, exactly once.
5. Leaderboard tab: submit a score, watch your rank. Open two browsers: the second updates live.

## 4. Prove it (automated)

| Command | What it proves |
|---|---|
| `pnpm turbo run lint typecheck test` | 42 tasks: ~190 TypeScript tests (12 against real Redis when `REDIS_URL` is set) |
| `node scripts/smoke-e2e.mjs` (stack running) | 8 steps through gateway -> origin -> services, incl. replay = `duplicate`, report staff-only |
| `node scripts/e2e-venue-screen.mjs` (stack + venue-screen running) | staff screen in a real browser: live arrival, Start, Finish, ticket charged once, TV mode has no controls |
| `node scripts/e2e-browser.mjs` (stack + web running; needs Playwright) | real Chromium: offline check-in, outbox drain, live queue, leaderboard |

The browser test found three real bugs the unit tests missed (WebSocket token parameter name, no retry timer after backoff, a
re-render that erased the score input). Lesson: **test the seams**, not only the units.

## 5. Known limits (on purpose, for the MVP)

- The developer stack's comptoir data is local JSON; Compose/Kind use PostgreSQL for comptoir state. The live queue uses a Durable Object locally and its development state persists in `.wrangler/`.
- The comptoir PostgreSQL adapter serializes all requests against one JSONB aggregate row. It is suitable for a low-volume MVP, not normalized tenant/RLS isolation or high write volume.
- Payments are simulated (`payment.provider = "simulated"`). Match logging, Elo and tournaments are not wired into the apps yet.
- `/internal/*` on the gateway must never be exposed by a production ingress; it is protected by the shared secret only.
- The current staging ingress routes to the French comptoir API only. The other platform `/v1/*` services are not all routed through this ingress yet.
- Staging, Slack alert delivery, Cloud SQL backups and browser CORS against the deployed Pages domain remain unverified until the isolated staging environment is provisioned.

## 6. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Vite `ECONNREFUSED 8787` | `pnpm dev:stack` not running or still starting |
| Login works, everything else 401 | gateway not reaching `dev-auth` JWKS: check port 8788 |
| `Address already in use` | an old stack is running; stop it (Ctrl+C) or kill the leftover `node`/`workerd` |
| Check-in "waiting to sync" forever | gateway/sync down; the outbox retries by itself with backoff |
| Windows `pnpm` not found | `npm i -g pnpm@10.28.0` (see `docs/00-start-here.md`) |

## 7. Exercises

1. In `scripts/dev-origin.mjs`, comment out the `/v1/scores` route. Which user action breaks, and what does the app show?
2. Kill `ticket-service` while the stack runs, then check in: what status does sync return (hint: `UpstreamError`, HTTP 503) and why does the phone keep the item?
3. Submit the same score request twice with the same id using `curl` against `/v1/scores`: what is different about the second response?
