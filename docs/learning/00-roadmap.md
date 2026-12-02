# Learning roadmap - from "vague notions of Kubernetes" to owning the whole CueSync stack

**Read this if** you want the multi-week study plan. To click the app first, use [`docs/00-start-here.md`](../00-start-here.md).

This repository is both a product and a **textbook**. The rule of the roadmap: *you only learn a technology by making
something with it break and then fixing it.* Every week has a reading part, a hands-on part and a "definition of done" you can verify.

**Pace:** about 6-8 hours a week for 8 weeks. Slower is fine; do not skip the hands-on parts.
**Companion documents:** the Kubernetes course (`01-kubernetes-course.md`) and the stack primers (`02-stack-primers.md`).

---

## How to study (the method)

1. **Read the test before the code.** Tests are executable documentation. `pnpm test` should always be green before you start.
2. **Predict, then run.** Before each command or lab, write down what you expect. Wrong predictions are where learning happens.
3. **Break it on purpose.** Remove a line, run the tests, see which one fails. If none fails, you found a missing test: write it.
4. **Explain it out loud** (or write 5 sentences) as if teaching a colleague. If you cannot, you have not learned it yet.
5. **One notebook entry per week:** "what I thought / what is true / what still confuses me".

---

## Week-by-week plan

### Week 1 - Foundations and the mental model
- Read `docs/00-start-here.md`, `docs/01-architecture.md`.
- Hands-on: `pnpm install`, then `pnpm test` (two commands; PowerShell has no `&&`). Read `packages/queue-engine/test/` then `src/`. Read `docs/04-queue-engine.md`.
- Break it: change `changeoverMs`, predict which tests fail.
- **Primers:** TypeScript strictness, monorepo (pnpm + Turborepo), Vitest.
- **Done when:** you can draw the architecture from memory and explain why the live queue has *one* owner per venue.

### Week 2 - Offline-first and idempotency
- Read `docs/02-offline-first.md`; read `packages/offline-sync` (db, outbox) and its tests; read `services/sync-service`.
- Hands-on: run the hall app (`pnpm --filter @cuesync/web dev`) and open http://localhost:5173/#autour. Follow [`docs/00-start-here.md`](../00-start-here.md). An older note said to tap "Check in" and watch an IndexedDB outbox. That English queue screen is not what the app draws. The outbox library is still in `packages/offline-sync`. Read it with [`docs/02-offline-first.md`](../02-offline-first.md) and its tests. The hall screens save the demo in `localStorage`.
- Break it: make the server ignore the idempotency key; write the test that catches it.
- **Primers:** PWA/service worker/IndexedDB, Fastify + zod.
- **Done when:** you can explain what happens if the response to a sync request is lost on the way back.

### Week 3 - Edge, identity and security
- Read `docs/03-edge-and-security.md`; read `apps/edge-gateway` (auth, router, queue-room) and tests.
- Hands-on: decode a JWT at its three parts by hand (base64url); in a test, tamper with the payload and see verification fail.
- **Primers:** Cloudflare Workers + Durable Objects, JWT/JWKS, zero trust.
- **Done when:** you can state the *trust boundary* (what is trusted after the Worker, what never is) and why identity headers are stripped before being re-added.

### Week 4 - Data, multi-tenancy, Go
- Read `docs/06-data-and-multitenancy.md`; run `pnpm --filter @cuesync/db test`; read `001_init.sql`.
- Hands-on: start a real PostGIS (`docker run postgis/postgis:16-3.4`), apply the migration, run the nearby-venues query.
- Read `services/ranking-service` and `tournament-service`; run `go test ./... -race`.
- **Primers:** PostgreSQL + RLS + PostGIS, Redis, Go.
- **Done when:** you can show that dropping one RLS policy makes a test fail, and explain the Elo formula on paper.

### Weeks 5-6 - Kubernetes (the big one)
- Work through `01-kubernetes-course.md`, lessons 1-11 with the labs, two lessons per few evenings.
- Run everything locally with `kind` (`./scripts/kind-up.sh`).
- **Done when:** you can, without notes, (a) deploy a new service with probes/limits/security context, (b) explain why a pod is `Pending`, `CrashLoopBackOff` or `OOMKilled`, (c) do a rolling update and a rollback, (d) prove a NetworkPolicy works.
- Bonus: start the CKAD study pointers at the end of the course.

### Week 7 - Docker, Terraform, CI/CD
- Read `docs/05-cicd.md`; read the three Dockerfiles; read the Terraform modules.
- Hands-on: build an image, inspect its layers and size; `terraform plan` on a free GCP project (nothing is applied until you say so).
- **Primers:** Docker multi-stage, Terraform, GitHub Actions.
- **Done when:** you can explain why the image is tagged by SHA, and what *Workload Identity Federation* replaces.

### Week 8 - Ship it
- Push the repo to GitHub (default branch `master`), configure the environments and variables of `docs/05-cicd.md`, and make the pipeline go green on a pull request.
- Publish the LinkedIn post (`docs/linkedin-post.md`) and write one short article about the thing that surprised you most.
- **Done when:** a pull request shows a preview URL and CI checks, and you can describe each job.

---

## What is NOT built yet (your portfolio backlog, in recommended order)

Each item is a self-contained project that practices a skill from the roadmap. Mark each as done only with a test or a demo.

| # | Item | Skill practiced | Definition of done |
|---|---|---|---|
| 1 | `PostgresMutationStore` for sync-service | transactions, idempotency, SQL | existing sync tests pass against PGlite; a crash-between-statements test proves atomicity |
| 2 | ~~`ticket-service`~~ in-memory version DONE; next: persist in PostgreSQL | domain modeling, payments boundary | tickets cannot be over-consumed even under concurrent requests |
| 3 | `venue-service` in-memory haversine DONE; next: PostGIS search | geo queries, indexes | `EXPLAIN` shows the GiST index is used; tests on a real PostGIS container |
| 4 | Migrations as a Kubernetes Job in the pipeline | expand/contract migrations | the `TODO` in `_deploy-env.yml` is gone; a failed migration blocks the rollout |
| 5 | Redis leaderboards: DONE (sorted sets, Lua, SSE, 12 real-Redis tests); next: rebuild from PostgreSQL after a flush | caching, sorted sets | leaderboard rebuilt from PostgreSQL after a Redis flush |
| 6 | `venue-screen` DONE (reconnecting WebSocket); next: resync test | WebSockets, resilient UIs | survives a dropped socket (reconnect + resync) |
| 7 | Playwright E2E with `context.setOffline(true)`: DONE as a script (`scripts/e2e-browser.mjs`); next: run it in CI | end-to-end testing | check-in offline -> reconnect -> outbox drains exactly once |
| 8 | Observability: structured logs, metrics, traces, dashboards, alerts | SRE | one dashboard + 3 alerts (error rate, queue latency, outbox backlog) |
| 9 | `admin-portal` behind Cloudflare Access | zero trust | unauthenticated request never reaches the origin |
| 10 | Load test (k6) | capacity planning | documented p95 latency and the HPA scaling under load |

Items 1, 4 and 7 turn the most "documented" claims into "proven" ones: start there.

---

## Self-assessment questions (answer without looking)

1. Why does the phone generate the UUID instead of the server?
2. What is the difference between a liveness and a readiness probe, and what breaks if you swap them?
3. Why `maxUnavailable: 0` in the Deployment's rolling update?
4. What would happen to tenant isolation if the app connected to PostgreSQL as a superuser?
5. Why does the Durable Object, not Redis, own the live queue?
6. What does `set_config(..., true)` protect you from when connections are pooled?
7. A pull request builds images but cannot deploy. Which two settings guarantee that?
8. Give one example of a change that is safe in a rolling deploy and one that is not (database column).

Answers are all in the documents; if you can answer 6 of 8 cleanly, you have the stack.
