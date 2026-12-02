# 05 - CI/CD: how a commit becomes production

**Read this if** you want how a change is checked and, on `master`, deployed. This is not how you start the app on your laptop. For that, use [`00-start-here.md`](00-start-here.md).

**In plain words.** GitHub Actions starts on a pull request to `master`, or on a push to `master`. In parallel it checks lint, types, and formatting, scans for secrets and known-bad libraries, runs the tests, and checks the Terraform files. SonarQube runs only when `SONAR_HOST_URL` is set. Otherwise that job is skipped, not failed. On `master`, Docker builds three service images and pushes them to Google Artifact Registry, tagged with the commit id. A deploy then runs `terraform plan` and `terraform apply`, fetches GKE credentials, and applies the Kubernetes overlay. Production waits for a person to click Approve. This pipeline does not use JFrog or JMeter. The workflow file has not been run on GitHub yet. The honest status and the job-by-job detail below stay in force.

**You will learn:** what each pipeline job protects you from, how a change flows from a pull request to production,
the one-time setup the pipeline needs, and how to roll back.

Files: [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) (the orchestrator) and
[`.github/workflows/_deploy-env.yml`](../.github/workflows/_deploy-env.yml) (a *reusable workflow* that deploys one environment).

> **Honest status:** the YAML is syntactically valid and its job graph was checked, and every command it runs for the
> tests, lint and build was run locally. The workflow itself has **not run on GitHub yet**: the GCP/Cloudflare accounts,
> variables and secrets below do not exist yet. Expect a few fixes on the first runs - that is normal.

---

## 1. Vocabulary

| Term | Meaning |
|---|---|
| **Workflow** | One YAML file in `.github/workflows/`. Starts on an *event* (push, pull request). |
| **Job** | A group of steps running on one fresh virtual machine (`runs-on: ubuntu-latest`). Jobs run **in parallel** unless linked with `needs:`. |
| **Step** | One command (`run:`) or one packaged action (`uses:`). |
| **Matrix** | "Run this job once per value": `build-images` runs 3 times, one per service. |
| **Environment** | A GitHub setting (`staging`, `production`) holding its own secrets and **protection rules** (e.g. required reviewer = manual approval). |
| **Reusable workflow** | A workflow another workflow *calls* (`uses: ./.github/workflows/_deploy-env.yml`) so staging and production share the same steps. |
| **OIDC / Workload Identity Federation (WIF)** | GitHub proves "I am repo X on branch master" with a short-lived token; Google trusts that proof and hands out temporary credentials. **No password or JSON key is stored anywhere.** |

---

## 2. The flow at a glance

```mermaid
flowchart LR
  PR["Pull request to master"] --> Q & S & T & W & I
  PUSH["Push / merge to master"] --> Q & S & T & W & I
  subgraph gates["Quality gates (parallel)"]
    Q["quality<br/>ESLint, tsc strict, Prettier"]
    S["secrets-and-deps<br/>gitleaks + Trivy"]
    T["test<br/>Vitest + go test -race"]
    W["build-web<br/>Vite build"]
    I["iac-validate<br/>terraform fmt/validate + Trivy config"]
  end
  Q & T & S & I --> B["build-images (matrix x3)<br/>Docker build, push, Trivy image scan"]
  B --> PREV["deploy-preview<br/>(PRs only) Cloudflare Pages"]
  W --> PREV
  B --> STG["deploy-staging<br/>(master only)"]
  W --> STG
  STG --> SMOKE["smoke-staging<br/>curl checks"]
  SMOKE --> REL["release<br/>semantic-release"]
  REL -->|"new version?"| PROD["deploy-production<br/>manual approval"]
```

Two rules shape everything:

1. **Fail early, fail cheap.** Linting takes seconds; building and pushing images takes minutes; a production deploy is risky.
   So the cheap checks run first and `build-images` has `needs: [quality, test, secrets-and-deps, iac-validate]`: nothing is built unless all gates pass.
2. **Only `master` reaches real environments.** A pull request gets a *preview* (a throw-away website URL), never staging or production.

---

## 3. Job by job: what each one protects you from

### `quality` - "is the code consistent and type-safe?"
`pnpm turbo run lint typecheck` + `pnpm prettier --check .`
- **ESLint** catches likely bugs (unused variables, unhandled promises).
- **`tsc --noEmit` with `strict`** catches a whole class of "undefined is not a function" before users do. `--noEmit` = check only, write nothing.
- **Prettier** ends style arguments: formatting is a machine decision. Fix locally with `pnpm format`.

*Turborepo* runs the task in every package, in parallel, and **caches** results: unchanged package = instant.

### `secrets-and-deps` - "did someone commit a password, or use a vulnerable library?"
- **gitleaks** scans the **entire git history** (`fetch-depth: 0`) for API keys/tokens. A secret removed in a later commit is still in history - so it must be caught and rotated.
- **Trivy `fs`** scans lockfiles for known vulnerabilities (CVEs). `ignore-unfixed: true` = don't fail on problems that have no fix yet.

### `test` - "does it still behave?"
`pnpm turbo run test` (Vitest, TypeScript) then `go vet` + `go test -race` for each Go service.
`-race` makes Go detect data races (two goroutines touching the same memory unsafely). Coverage files are uploaded as artifacts.
That includes `infra/db`: the Row-Level Security tests run here, on a real Postgres engine (PGlite).

### `build-web` - "does the PWA build?"
Produces `apps/web/dist` and uploads it as an **artifact** (a file bundle shared *between jobs*, since each job has its own machine).

### `sonar` - optional
Static analysis server. The line `if: ${{ vars.SONAR_HOST_URL != '' }}` means: **skipped, not failed**, until you configure it.

### `iac-validate` - "is the infrastructure code valid?"
`terraform fmt -check` (formatting), `terraform init -backend=false` + `validate` (syntax and internal consistency - needs **no cloud credentials**), and Trivy in `config` mode (misconfigurations such as an open firewall).

### `build-images` - "package and scan the services"
Runs on **push to `master` only**. A pull request never receives registry credentials, so a fork cannot push images. The preview job does not wait on this job.
Matrix over `sync-service`, `ranking-service`, `tournament-service`:
1. `google-github-actions/auth` exchanges the GitHub OIDC token for temporary Google credentials (WIF).
2. `docker/build-push-action` builds from the **repo root** (the build needs `packages/` too) and pushes to **Artifact Registry** tagged with the **commit SHA** (`:${{ github.sha }}`).
3. Trivy scans the *pushed image* for CRITICAL vulnerabilities.

> **Why tag with the SHA, never `latest`?** A SHA identifies one exact build forever. "What is running in production?" has a precise
> answer, rollbacks are exact, and two deploys can never silently differ.

`fail-fast: false` = if one service fails, the other two still finish, so you see all problems at once.

### `deploy-preview` - pull requests only
Downloads `web-dist` and publishes it on **Cloudflare Pages** under the branch name `pr-<number>`; a bot comments the URL on the PR. Reviewers click and try the change.

### `deploy-staging` -> `smoke-staging` -> `release` -> `deploy-production` - master only
- `deploy-staging` calls the reusable workflow (section 4).
- `smoke-staging` is a tiny **post-deploy test on the real thing**: the site must answer, and calling the API without a token must return exactly **401**. That second check proves the security layer is really in front of the API.
- `release` runs **semantic-release**: it reads the commit messages since the last release.
  `feat:` -> minor version, `fix:`/`perf:` -> patch, `BREAKING CHANGE:` -> major, `docs:`/`chore:` -> **no release**.
  No release means `published == 'false'` and `deploy-production` is **skipped**.
- `deploy-production` targets the `production` GitHub Environment, which you configure with **required reviewers**: the job pauses until a human clicks *Approve*.

---

## 4. The reusable workflow `_deploy-env.yml`, step by step

1. **Authenticate to Google** with WIF (`GCP_DEPLOY_SA`).
2. **`terraform plan -out=tfplan` then `terraform apply tfplan`** for the environment: GKE cluster, Cloudflare DNS/WAF, etc. Applying the saved plan means the apply cannot pick up a change that appeared between plan and apply. If nothing changed, the plan is empty.
3. **Get cluster credentials**, then `kustomize edit set image ...` writes this commit's SHA into the overlay.
4. *(TODO, marked in the file)* **database migrations** must run as a Kubernetes Job *before* the rollout. Order matters: new code must never meet an old schema. Use the **expand/contract** rule - first add columns (old code ignores them), deploy code, only later remove old columns.
5. **`kubectl apply -k`** the overlay, then `kubectl rollout status` for each Deployment; on timeout it runs **`kubectl rollout undo`** automatically and fails the job.
6. **Edge:** build the PWA, `wrangler deploy` the Worker (+ Durable Objects), `wrangler pages deploy` the static site.

---

## 5. One-time setup (nothing here exists yet)

**GitHub -> Settings -> Environments:** create `staging` and `production` (add a *required reviewer* on production).

**Variables** (non-secret):

| Name | Example / meaning |
|---|---|
| `GCP_PROJECT_ID`, `GCP_REGION` | your project, `europe-west1` |
| `GCP_WIF_PROVIDER` | output of the `wif` Terraform module |
| `GCP_BUILD_SA`, `GCP_DEPLOY_SA` | service accounts created by the `wif` module |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID` | from the Cloudflare dashboard |
| `ORIGIN_IP` | public IP of the cluster ingress |
| `SONAR_HOST_URL` | optional |

**Secrets:** `CLOUDFLARE_API_TOKEN` (scoped: Workers, Pages, DNS, WAF), `ORIGIN_SHARED_SECRET` (long random string; the Worker adds it to every request, the services check it), `SONAR_TOKEN` (optional).

**Bootstrapping chicken-and-egg:** Terraform creates the WIF trust that lets the pipeline run Terraform. So the *first* `terraform apply` of the `wif` module is done by a human, from a laptop, once. After that, the pipeline is autonomous.

**How the trust is scoped (read `infra/terraform/modules/wif/main.tf`):**
- The identity *provider* only accepts tokens whose `repository` claim equals your repo (`attribute_condition`). A fork has a different repository name, so it is rejected outright.
- The **build** service account (can push images) may be used by any run of your repo, including pull-request builds.
- The **deploy** service account is bound to the `ref` claim `refs/heads/master` only. A pull-request run has `ref = refs/pull/<n>/merge`, so it can build images but can **never** deploy.

**Before going live:** pin every third-party action to a commit SHA (a tag can be moved by its owner; a SHA cannot) - `trivy-action` included - and confirm the `deploy_branch` variable of the `wif` module is `refs/heads/master`.

---

## 6. Rolling back

| Situation | Action |
|---|---|
| Rollout failed during deploy | Automatic (`rollout undo`). Nothing to do. |
| Bad release discovered later | Re-run the previous successful `deploy-production` run (same SHA). Or: `kubectl -n cuesync rollout undo deployment/<name>`. |
| Bad Worker | `wrangler rollback --env production` (Cloudflare keeps previous versions). |
| Bad migration | This is why migrations are **additive**. Fix forward with a new migration; never edit an applied one. |

---

## 7. Exercises

1. Make a deliberate lint error in a branch, open a PR, and watch only `quality` fail while the other gates stay green.
2. Commit `docs: fix typo` on master and `feat: add x` on master: which one triggers `deploy-production`, and why?
3. Add a `PNPM` cache hit check: compare the duration of `pnpm install` on a cold vs warm run.
4. Read `wif/main.tf` and explain in your own words why a pull request - from a fork *or* from a branch of your own repo - cannot assume `GCP_DEPLOY_SA`. (Two different mechanisms stop the two cases.)

---

## 8. Local observability (Prometheus, Grafana, Loki)

This is a laptop stack. It is not deployed to GCP, and it does not replace the pipeline. Nothing here is a production secret: ports listen on `127.0.0.1` only, and the Grafana password below is a local default.

**One command** (from the repo root, Docker Desktop already running):

```bash
docker compose -f docker-compose.observability.yml up -d
```

Stop it with `docker compose -f docker-compose.observability.yml down`. That removes Loki's stored lines (they live in the container). The alert rules come back from files the next time you start.

| What | URL |
|---|---|
| Grafana | http://127.0.0.1:3000 |
| Prometheus | http://127.0.0.1:9090 |
| Loki | http://127.0.0.1:3100 |

Grafana login: **admin** / **cuesync-dev**. Sign-up and anonymous access are off. Change the password by setting `GF_SECURITY_ADMIN_PASSWORD` before the first start if you want a different local value. Do not reuse it anywhere else.

`pnpm dev:stack` is separate. Prometheus scrapes itself, and it scrapes **sync-service** `GET /metrics` on the host at port **8081** (`host.docker.internal`). The other services only expose `/healthz`, which is JSON, so Prometheus does not scrape them (a scrape of JSON would look like a dead target). `/metrics` is unauthenticated, same as `/healthz`, and it counts method and status only. Do not put it on a public ingress.

### Read a log

Apps that use Fastify log JSON through Pino (`msg` is the sentence, `level` is a number: 30 info, 50 error). Promtail tails `observability/logs/*.log`, copies `level` onto a label (30 becomes `info`, 50 becomes `error`), and stores **only the `msg` text** as the line. Grafana Explore then shows a sentence, not the raw object.

The `log-demo` container appends those lines to `observability/logs/cuesync.log` (git-ignored) so the folder is not empty. To ship a real service, append its JSON stdout to a `*.log` file in that folder.

1. Open http://127.0.0.1:3000 and sign in.
2. Left menu **Explore**.
3. Datasource **Loki** (top left).
4. Query `{job="cuesync"}` and run it.
5. Each row's text is the sentence. The label `level` is `info` or `error`. A good info line reads `player checked in at table 3`.

Good line (what you want the process to print):

```json
{"level":"info","msg":"player checked in at table 3","venueId":"v1"}
```

Explore shows `player checked in at table 3` with label `level=info`. The id stays in a field, not in the sentence.

Bad line (a human has to parse a blob):

```json
{"level":"info","msg":"{\"venueId\":\"v1\",\"ticketId\":\"t1\",\"playerId\":\"u9\",\"action\":\"checkin\"}"}
```

Explore shows `{"venueId":"v1","ticketId":"t1",...}` because that whole blob was put in `msg`. Put the sentence in `msg`. Leave ids in their own fields.

### See an alert

Left menu **Alerting → Alert rules** (http://127.0.0.1:3000/alerting/list). A firing rule has state **Firing**. Click it for the query. Both rules send to the contact point **local-webhook** (Alerting → Contact points). The POST body also shows up at http://127.0.0.1:8090 (a local echo, not PagerDuty or Slack). Give it about a minute after `up -d`.

| Rule | When it fires |
|---|---|
| **sync-service target down** | `up{job="cuesync-sync"} == 0` for 30s. That is the normal state until `pnpm dev:stack` is running. After sync-service answers on port 8081, the rule returns to Normal. Prometheus itself stays up; check http://127.0.0.1:9090/targets. |
| **error log line** | At least one Loki line with label `level=error` in the last 5 minutes. `log-demo` writes `upstream unavailable` about once a minute, so this one fires while the stack is up. |

The small dashboard is **Dashboards → CueSync → CueSync health** (sync-service up or down, Prometheus up, request rate).

`docker compose -f docker-compose.observability.yml down` clears the log history. The demo file `observability/logs/cuesync.log` grows while `log-demo` runs; delete it when you want a fresh start, then `docker compose -f docker-compose.observability.yml restart promtail log-demo`.
