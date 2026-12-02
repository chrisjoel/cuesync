# Stack primers - one page per technology

**Read this if** you want a one-page primer for a tool in the stack (TypeScript, Postgres, Terraform, and the rest). Section 16 is a vocabulary note for observability. Prometheus, Grafana, and Loki are not set up in this repo.

Each primer follows the same shape so you can scan it: **What it is -> Why CueSync uses it -> Concepts to own -> Where to look in this repo -> Exercise.**
Kubernetes has its own long course (`01-kubernetes-course.md`); CI/CD and data are covered in `docs/05` and `docs/06`.

Table of contents: 1 TypeScript - 2 Monorepo (pnpm, Turborepo) - 3 Testing (Vitest) - 4 zod contracts - 5 Fastify -
6 PWA, service worker, IndexedDB - 7 Cloudflare Workers, Durable Objects, Pages, WAF - 8 JWT, JWKS, zero trust, mTLS -
9 PostgreSQL, RLS, PostGIS - 10 Redis - 11 Go - 12 Docker - 13 Terraform - 14 GitHub Actions - 15 Kustomize and Kubernetes - 16 Observability - 17 The domain algorithms (Elo, brackets)

---

## 1. TypeScript (strict)

**What:** JavaScript plus a type checker that runs *before* your code does.
**Why here:** the same types describe the data on the phone, at the edge and in the services; a mismatch becomes a compile error, not a 3 a.m. incident.
**Concepts to own**
- `strict: true` (see `tsconfig.base.json`): no implicit `any`, `null` and `undefined` must be handled.
- *Union types and narrowing*: `'time' | 'frames'`; after `if (t.kind === 'time')` the compiler knows more.
- `unknown` vs `any`: `unknown` forces you to check before use - ideal for data coming from the network.
- *Generics* (`Promise<T>`), `type` vs `interface`, `as const` (turns an array into a fixed tuple of literal types: see `OUTBOX_TYPES`).
- Types vanish at runtime. They do **not** validate real data from the network - that is what zod is for (primer 4).
**Look at:** `packages/queue-engine/src/index.ts` (pure, well-typed domain logic).
**Exercise:** add a new `EntryStatus` value, then follow the compiler errors to every place that must handle it. That list is the value of strict typing.

## 2. Monorepo: pnpm workspaces + Turborepo

**What:** many packages in one repo. *pnpm* installs dependencies once, linking packages together; *Turborepo* runs tasks across packages in the right order and caches results.
**Why:** `@cuesync/contracts` is imported by the browser, the edge Worker and the services: one source of truth, changed in one pull request.
**Concepts:** `pnpm-workspace.yaml` (which folders are packages); `"@cuesync/queue-engine": "workspace:*"` (use the local copy); `turbo.json` tasks and `dependsOn: ["^build"]` (`^` = "my dependencies first"); `--filter` (run for one package); lockfile + `--frozen-lockfile` (CI refuses to change the lockfile).
**Look at:** `package.json`, `pnpm-workspace.yaml`, `turbo.json`.
**Exercise:** run `pnpm turbo run test` twice and compare times; change one file in `queue-engine` and see which packages re-run.

## 3. Testing with Vitest

**What:** a fast test runner (`describe`, `it`, `expect`).
**Concepts:** *pure function tests* (no mocks needed - why `queue-engine` takes `now` as a parameter instead of calling `Date.now()`); *fake dependencies* (fake IndexedDB for the outbox, in-memory store for sync-service); testing *failure* paths, not only success; the **test pyramid** (many unit tests, fewer integration tests, very few end-to-end).
**Look at:** `packages/offline-sync/test/outbox.test.ts`, `services/sync-service/test/sync.test.ts`, `infra/db/test/rls.test.ts` (a real database engine in a unit test).
**Exercise:** write a failing test first (red), make it pass (green), then clean up (refactor).

## 4. zod: runtime validation = the protocol

**What:** a library to declare a schema once and get both a runtime validator and a TypeScript type (`z.infer`).
**Why:** data crossing a boundary (phone -> edge -> service) is untrusted. Types alone do not protect you.
**Concepts:** `safeParse` (returns success/error instead of throwing); `discriminated` payloads per mutation type (`PAYLOAD_SCHEMAS`); *parse, don't validate* - after parsing you hold a value the compiler *knows* is valid.
**Look at:** `packages/contracts/src/index.ts`, and how `sync-service/src/app.ts` validates the batch and then each payload.
**Exercise:** add a new mutation type end to end (schema -> outbox type -> server handler -> test).

## 5. Fastify (Node.js HTTP server)

**What:** a fast, schema-friendly web framework.
**Concepts:** routes and *hooks* (`onRequest` runs before every handler - used to check identity headers); `bodyLimit` (never accept unbounded bodies); structured JSON logging; **graceful shutdown** (on SIGTERM stop accepting, finish in-flight requests - what Kubernetes expects); `/healthz` vs `/readyz`.
**Look at:** `services/sync-service/src/app.ts` and `server.ts`.
**Exercise:** make `/readyz` return 503 until a (fake) database connection is "ready" and observe in a test.

## 6. PWA, service worker, IndexedDB, the outbox

**What:** a website that installs and works offline.
**Concepts to own**
- *Service worker lifecycle*: `install` (pre-cache the shell) -> `activate` (clean old caches) -> `fetch` (intercept requests). It runs in a separate thread with no DOM.
- *Caching strategies*: cache-first, network-first, **stale-while-revalidate** (what `sw.js` uses for the app shell; never for the API).
- *Background Sync*: the browser wakes your worker when connectivity returns. **Not available on iOS Safari**, so the app also flushes on `online` and on tab focus.
- *IndexedDB*: transactional key-value/object database in the browser; asynchronous; survives restarts. Keep writes (local change + outbox row) in one transaction.
- *Outbox pattern*: never "send"; *record* the intent locally and let a separate reliable process deliver it. Add **exponential backoff with jitter** so thousands of phones do not retry in lockstep.
- *Idempotency*: delivering twice must equal delivering once.
**Look at:** `apps/web/public/sw.js`, `apps/web/src/main.ts`, `packages/offline-sync/`.
**Exercise:** DevTools -> Application -> Service Workers -> Offline; check in; inspect `outbox`; reconnect.

## 7. Cloudflare: Workers, Durable Objects, Pages, WAF

**What:** your code runs in data centers near the user.
**Concepts**
- *Worker*: a function `fetch(request, env, ctx) -> Response` in a V8 isolate (starts in milliseconds, no server to manage). Runs **before** your origin: ideal for auth, routing and cheap rejection of bad traffic.
- *Durable Object*: a Worker class with a **name**, **private storage** and a guarantee: **one live instance per name worldwide**, processing events one at a time. That serialization is why two staff members pressing "start" at once cannot corrupt a venue's queue.
- *WebSocket Hibernation*: the object can be evicted from memory while sockets stay connected, so idle venues cost almost nothing. *Alarms* wake it on a timer (used to expire no-shows).
- *Pages*: static hosting for the PWA. *WAF / rate limiting / bot protection*: rules evaluated before your Worker; configured as code in `infra/terraform/modules/cloudflare`.
- Secrets: `wrangler secret put`, never in `wrangler.toml`.
**Look at:** `apps/edge-gateway/src/{router,auth,queue-room}.ts`, `wrangler.toml`.
**Exercise:** read the QueueRoom tests; add a command `pause_table` with its state transition and test.

## 8. Identity: JWT, JWKS, zero trust, mTLS

**What:** how a request proves who it is.
**Concepts**
- *JWT* = `header.payload.signature` (base64url). The signature proves it was issued by someone holding the private key; anyone with the *public* key can verify it **without a database call**.
- *JWKS*: a URL publishing the issuer's public keys (supports key rotation). The Worker caches it.
- *Claims to always check*: `iss` (issuer), `aud` (audience), `exp` (expiry), and *algorithm allow-list* (reject `alg: none` attacks). Keep tokens **short-lived**.
- *Authorization* vs *authentication*: the JWT says who you are; roles (`venue_staff`, `organizer`...) say what you may do.
- *Trust boundary*: once the Worker verified the token, it **deletes any client-sent identity headers** and sets its own (`x-tenant-id`, `x-user-id`); services trust only requests carrying the shared origin secret.
- *Zero trust*: location is not identity. *mTLS*: both sides present certificates (venue devices, gateway -> origin). *Cloudflare Access*: identity-aware proxy for the admin portal.
**Look at:** `apps/edge-gateway/src/auth.ts`, `router.ts`; `docs/03-edge-and-security.md`.
**Exercise:** in a test, change one character of a token payload and confirm verification fails; then expire it and confirm it fails again.

## 9. PostgreSQL, Row-Level Security, PostGIS

Covered in depth in [`docs/06-data-and-multitenancy.md`](../06-data-and-multitenancy.md). Extra concepts to own:
- *Transactions and ACID*; *isolation levels* (default `READ COMMITTED`); **constraints** (`CHECK`, `UNIQUE`, `FOREIGN KEY`) as the last line of defense.
- *Indexes*: B-tree for equality/range, **GiST** for geography; composite index column order matters; always check with `EXPLAIN ANALYZE`.
- *Migrations*: forward-only, additive (**expand/contract**), run before the new code.
- *Connection pooling*: databases cope badly with thousands of connections; use a pooler.
**Exercise:** apply the migration to a real PostGIS container and run `EXPLAIN` on the nearby-venues query.

## 10. Redis (roadmap)

**What:** an in-memory data-structure server.
**Concepts:** *sorted sets* (leaderboards in O(log n)); TTLs; **cache-aside** (read cache, on miss read DB and fill); *cache invalidation* (the hard part); never the source of truth; persistence modes (RDB/AOF) and why you can still lose recent writes.
**Exercise (when built):** flush Redis, show that the leaderboard rebuilds from PostgreSQL.

## 11. Go (ranking-service, tournament-service)

**What:** a compiled, statically typed language with a great standard library, ideal for small fast services.
**Concepts to own:** `net/http` with the Go 1.22 pattern mux (`"POST /v1/brackets"`); structs and JSON tags; errors as values (`if err != nil`); **table-driven tests** (see `elo_test.go`); `go vet`; the **race detector** (`-race`); **graceful shutdown** with `context` and `signal.Notify`; timeouts (`ReadHeaderTimeout` defends against slow-loris attacks); a ~10 MB static binary in a tiny image.
**Look at:** `services/ranking-service/elo.go` and `services/tournament-service/bracket.go` + tests.
**Exercise:** the tournament service already supports `single`, `double` and `round_robin`. Add a `swiss` format (players with similar scores are paired each round), test-first, starting with a table-driven test for the pairing function.

## 12. Docker

**What:** package an app and its dependencies into an image that runs the same everywhere.
**Concepts:** layers and caching (copy lockfiles *before* source so dependency layers are reused); **multi-stage builds** (compile in a fat image, ship a tiny one: here the runtime stage has no compiler, no pnpm, no source); non-root user (`USER node`); `.dockerignore`; image size = attack surface + pull time; scanning (Trivy); tagging by commit SHA.
**Look at:** `services/sync-service/Dockerfile`, `.dockerignore`.
**Exercise:** `docker build`, then `docker history` and `docker images`; shrink the image further and measure.

## 13. Terraform (Infrastructure as Code)

**What:** describe infrastructure in files; Terraform computes the difference between what you wrote and what exists, then applies it.
**Concepts:** providers; resources/variables/outputs; **state** (a file mapping your code to real objects - stored remotely and locked, never in git; see `.gitignore`); `plan` before `apply`; modules (`gke`, `cloudsql`, `cloudflare`, `wif`) and environments (`envs/staging`, `envs/production`); drift; least-privilege IAM; **no long-lived keys** (Workload Identity Federation).
**Look at:** `infra/terraform/`.
**Exercise:** on a free-tier project, `terraform plan`; read the plan like a diff and explain every line.

## 14. GitHub Actions

See [`docs/05-cicd.md`](../05-cicd.md). Concepts: jobs/steps/matrix, `needs`, artifacts, environments with required reviewers, OIDC, reusable workflows, pinning actions to SHAs, `concurrency` (cancel superseded runs).

## 15. Kustomize and Kubernetes

Kubernetes: the course. **Kustomize** in one paragraph: a base set of manifests plus *overlays* that patch them per environment (replicas, image tags, resources) **without templates**. `kubectl apply -k infra/k8s/overlays/staging` renders and applies. The pipeline only runs `kustomize edit set image` to point an overlay at a new SHA. Compare with *Helm* (templates + values, a package manager): Helm is better for distributing software to others, Kustomize for deploying your own.

## 16. Observability (roadmap)

The three signals: **logs** (what happened; structured JSON with a request id), **metrics** (numbers over time: request rate, errors, latency percentiles - p50/p95/p99), **traces** (one request's path across services).
SRE vocabulary: **SLI** (a measurement, e.g. % of check-ins synced within 5 s), **SLO** (the target, e.g. 99.5%), *error budget*, *alert on symptoms, not causes*.
Good first CueSync signals: sync success rate, outbox age (client-reported), queue-update latency, 5xx rate, pod restarts, Durable Object errors.

## 17. The domain algorithms

- **Elo:** expected score `E = 1 / (1 + 10^((Rb - Ra)/400))`; new rating `R' = R + K * (S - E)` where `S` is 1 for a win, 0 for a loss. A 400-point gap = ~10:1 odds. `K` is larger for new players. It is **zero-sum**: points the winner gains are exactly what the loser loses. See `ranking-service/elo.go`.
- **Brackets:** single elimination needs a power-of-two slot count; extra slots are **byes** (a player advances without playing). Seeding spreads strong players apart. Double elimination adds a losers' bracket. Round-robin: everyone plays everyone (n(n-1)/2 matches). See `tournament-service/bracket.go`.
- **Queue projection:** simulate when each table becomes free, then assign waiting players in priority/FIFO order to the earliest-free table. See `docs/04-queue-engine.md`.
**Exercise:** hand-compute one Elo update (1500 vs 1700, the underdog wins, K=20) and compare with the service's answer.
