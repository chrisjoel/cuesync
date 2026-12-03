# 05 - CI/CD: how a commit reaches staging

**Read this if** you want to know how a change is checked and how to manually deploy it to staging. This is not how you start the app on your laptop. For that, use [`00-start-here.md`](00-start-here.md).

**In plain words.** Pull requests and pushes to `master` run checks and the PWA build. They do not access the staging project or deploy. A person must manually dispatch the workflow from `master`, affirm the staging confirmation input, and pass the staging Environment approval to build/push images, run the staging Terraform plan/apply, deploy Kubernetes resources, deploy the Worker and publish the PWA. There is no production deployment job in this workflow. No cloud apply or staging deployment has been run in this session. SonarQube runs only when `SONAR_HOST_URL` is set; otherwise its job is skipped. This pipeline does not use JFrog or JMeter.

**You will learn:** what each pipeline job protects you from, how a change flows from a pull request to staging,
the one-time setup the pipeline needs, and how to roll back.

Files: [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) (the orchestrator) and
[`.github/workflows/_deploy-env.yml`](../.github/workflows/_deploy-env.yml) (a *reusable workflow* that deploys one environment).
Third-party GitHub Actions are pinned to full commit SHAs; the adjacent version comments are for review only. Update pins deliberately and verify them against the intended release.

> **Honest status:** GitHub Actions, GCP and Cloudflare wiring has not been exercised end to end. The staging project,
> state bucket, Pages project/domain, variables and secrets must be provisioned first. Terraform apply remains a separate
> cloud-side action: this repository change and this documentation are not authorization to run it.

---

## 1. Vocabulary

| Term | Meaning |
|---|---|
| **Workflow** | One YAML file in `.github/workflows/`. Starts on an *event* (push, pull request). |
| **Job** | A group of steps running on one fresh virtual machine (`runs-on: ubuntu-latest`). Jobs run **in parallel** unless linked with `needs:`. |
| **Step** | One command (`run:`) or one packaged action (`uses:`). |
| **Matrix** | "Run this job once per value": `build-images` runs 4 times, one per service. |
| **Environment** | A GitHub setting (`staging`) holding staging secrets and variables. |
| **Reusable workflow** | A workflow another workflow *calls* (`uses: ./.github/workflows/_deploy-env.yml`) to run the staging deployment steps. |
| **OIDC / Workload Identity Federation (WIF)** | GitHub proves "I am repo X on branch master" with a short-lived token; Google trusts that proof and hands out temporary credentials. **No password or JSON key is stored anywhere.** |

---

## 2. The flow at a glance

```mermaid
flowchart LR
  PR["Pull request to master"] --> Q & S & T & W & I
  PUSH["Push / merge to master"] --> Q & S & T & W & I
  DISPATCH["Manual workflow_dispatch<br/>confirm_staging_deploy=true"] --> Q & S & T & W & I
  subgraph gates["Quality gates (parallel)"]
    Q["quality<br/>ESLint, tsc strict, Prettier"]
    S["secrets-and-deps<br/>gitleaks + Trivy"]
    T["test<br/>Vitest + go test -race"]
    W["build-web<br/>Vite build"]
    I["iac-validate<br/>terraform fmt/validate + Trivy config"]
  end
  Q & T & S & I --> B["build-images (confirmed dispatch only, matrix x4)<br/>Docker build, push, Trivy image scan"]
  W --> PREV
  PREV["deploy-preview<br/>(PRs only) Cloudflare Pages"]
  W --> STG
  B --> STG["deploy-staging<br/>staging Environment approval"]
  STG --> SMOKE["smoke-staging<br/>curl checks"]
```

Two rules shape everything:

1. **Fail early, fail cheap.** Linting takes seconds; building and pushing images takes minutes; a cloud deploy is risky.
   So the cheap checks run first and `build-images` has `needs: [quality, test, secrets-and-deps, iac-validate]`: nothing is built unless all gates pass.
2. **Only a confirmed manual dispatch from `master` reaches staging.** Pull requests may get a Pages preview, but never staging.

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
Runs only on a **confirmed manual dispatch from `master`**, in the GitHub `staging` Environment. A pull request or ordinary push never receives registry credentials, so it cannot push images or access the staging project. The preview job does not wait on this job.
Matrix over `sync-service`, `ranking-service`, `tournament-service`, and `comptoir`:
1. `google-github-actions/auth` exchanges the GitHub OIDC token for temporary Google credentials (WIF).
2. `docker/build-push-action` builds from the **repo root**; each Dockerfile explicitly copies only its required workspace manifests and runtime source. Images are pushed to **Artifact Registry** tagged with the **commit SHA** (`:${{ github.sha }}`).
3. Trivy scans the *pushed image* for CRITICAL vulnerabilities.

> **Why tag with the SHA, never `latest`?** A SHA identifies one exact build forever. "What is running in staging?" has a precise
> answer, rollbacks are exact, and two deploys can never silently differ.

`fail-fast: false` = if one service fails, the other builds still finish, so you see all problems at once.

### `deploy-preview` - pull requests only
Downloads `web-dist` and publishes it on **Cloudflare Pages** under the branch name `pr-<number>`; a bot comments the URL on the PR. Reviewers click and try the change.

### `deploy-staging` -> `smoke-staging` - manual dispatch from master only
- The operator explicitly checks `confirm_staging_deploy` before the job can run.
- `deploy-staging` calls the reusable staging-only workflow (section 4), which applies Terraform and deploys the app.
- `smoke-staging` checks the Pages site, public product API, and that direct requests to the origin are rejected without the shared secret.
- There is no `release` or production deployment job in this workflow.

---

## 4. The reusable workflow `_deploy-env.yml`, step by step

1. **Authenticate to Google** with WIF (`GCP_DEPLOY_SA`).
2. **`terraform plan -out=tfplan` then `terraform apply tfplan`** for staging: GKE Autopilot, VPC/NAT, Cloud SQL, Cloudflare DNS/WAF, IAM and monitoring. Applying the saved plan means the apply cannot pick up a change that appeared between plan and apply. If nothing changed, the plan is empty. The CI path can apply infrastructure, so only enable it after reviewing the plan and confirming the GitHub project ID is the isolated staging project.
3. **Get cluster credentials**, then `kustomize edit set image ...` writes this commit's SHA into the overlay.
4. **Database migrations** run as a Kubernetes Job before the rollout. Migrations use a ledger and an advisory lock. Use the **expand/contract** rule - first add changes old code can tolerate, deploy code, and remove old schema only in a later migration.
5. **`kubectl apply -k`** the overlay, then `kubectl rollout status` for each Deployment; on timeout it runs **`kubectl rollout undo`** automatically and fails the job.
6. **Edge:** build the PWA with its staging API URL, `wrangler deploy --env staging` the Worker (+ Durable Objects), and `wrangler pages deploy` the static site to the `staging` branch.

---

## 5. One-time staging setup (nothing here exists yet)

**Staging isolation is mandatory.** Use a dedicated GCP project, separate from production, and a dedicated GCS Terraform state bucket with tightly restricted IAM. Do not place production resources or production credentials in these staging settings. A separate staging project prevents project-level CI permissions from crossing the environment boundary.

Before the first dispatch, a human must bootstrap the GCP project APIs, Terraform state bucket, Artifact Registry, Cloud Build/deploy service accounts, Workload Identity Federation and GitHub trust. The deploy service account also needs the permissions that the staging Terraform configuration grants to it; this initial IAM setup is circular and must be completed manually by a suitably privileged administrator. Review and run only a **staging Terraform plan**. The first cloud apply has not been authorized or performed here.

Create a GitHub `staging` Environment and configure required reviewers. Each deploy also requires the explicit `confirm_staging_deploy` input. Do not create or enable production deployment credentials for this workflow.

**Variables** (non-secret):

| Name | Example / meaning |
|---|---|
| `GCP_PROJECT_ID`, `GCP_REGION` | dedicated staging project and region, normally `europe-west1` |
| `GCP_TF_STATE_BUCKET` | pre-created, access-controlled GCS state bucket |
| `GCP_WIF_PROVIDER` | staging workload identity provider |
| `GCP_BUILD_SA`, `GCP_DEPLOY_SA` | staging-only service accounts |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID` | Cloudflare account and CueSync zone |
| `SLACK_TEAM`, `SLACK_CHANNEL` | Slack notification destination for staging alerts |
| `CLOUDFLARE_BOT_MANAGEMENT_ENABLED` | `true` only if the Cloudflare zone plan supports Bot Management |
| `SONAR_HOST_URL` | optional |

**Secrets:** `CLOUDFLARE_API_TOKEN` (scoped to the staging Worker, Pages, DNS and WAF), `ORIGIN_SHARED_SECRET` (long random string; the Worker adds it to requests and the comptoir checks it), `COMPTOIR_DATABASE_PASSWORD`, `MIGRATIONS_DATABASE_PASSWORD`, and `SLACK_AUTH_TOKEN`. `SONAR_TOKEN` is optional.

The staging Terraform state contains sensitive values, including database credentials and the Slack token. Lock down bucket access, enable bucket versioning, and do not upload or commit a plan file. The application database role and migration role are distinct.

Provision the Cloudflare Pages project named `cuesync-web`, attach the custom domain `staging.cuesync.app`, and confirm the Pages API token can deploy it. Terraform manages the API and origin DNS, but does not bootstrap the Pages project/domain. The API Worker hostname is `api-staging.cuesync.app`; its upstream is `origin-api-staging.cuesync.app`. Confirm staging authentication issuer/JWKS URLs exist before expecting authenticated flows to work.

The app's current comptoir uses one transactionally locked JSONB aggregate for all accounts and halls. It supports concurrent app replicas at low volume but is not yet a normalized tenant/RLS schema; do not treat it as a mature multi-tenant data boundary. Payments are recorded as methods only; no Orange Money or MTN debit integration is included.

---

## 6. Rolling back

| Situation | Action |
|---|---|
| Rollout failed during deploy | Automatic (`rollout undo`). Nothing to do. |
| Bad staging release discovered later | Re-run the previous successful staging workflow with its exact SHA, or use `kubectl -n cuesync rollout undo deployment/<name>`. |
| Bad Worker | Use the Cloudflare dashboard to roll back the staging Worker version. |
| Bad migration | Migrations are additive. Fix forward with a new migration; never edit an applied one. |

---

## 7. Exercises

1. Make a deliberate lint error in a branch, open a PR, and watch only `quality` fail while the other gates stay green.
2. Push a commit to `master`, then manually dispatch without confirming. Which deploy jobs run? Dispatch again with the confirmation enabled and compare.
3. Add a `PNPM` cache hit check: compare the duration of `pnpm install` on a cold vs warm run.
4. Read the WIF provider configuration and explain how repository and branch claims restrict which GitHub runs can assume the staging service account.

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

`pnpm dev:stack` is separate. Prometheus scrapes itself, **sync-service** `GET /metrics` on host port **8081**, and the local **comptoir** `GET /metrics` on **8790** (`host.docker.internal`). The comptoir endpoint is protected by the origin secret when running in production; do not expose it publicly. `/healthz` is JSON and is not a Prometheus metrics endpoint.

### Read a log

`pnpm dev:stack` writes service stdout/stderr to ignored files in `observability/logs/`. Promtail tails those files, copies `level` onto a label (30 becomes `info`, 50 becomes `error`), and stores the `msg` text as the line when the service emits JSON. Grafana Explore then shows the useful message. Container logs from the separate Docker Compose app are not currently shipped to Loki.

There is no synthetic log-demo service: an idle app may not produce an error alert. The `alert-webhook` container is only a local echo target, not a notification provider.

1. Open http://127.0.0.1:3000 and sign in.
2. Left menu **Explore**.
3. Datasource **Loki** (top left).
4. Query `{job="cuesync"}` and run it.
5. Each row's text is the sentence. The label `level` is `info` or `error`. A useful info line reads `player checked in at table 3`.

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
| **sync-service target down** | `up{job="cuesync-sync"} == 0` for 30s. Normal until `pnpm dev:stack` is running. Check http://127.0.0.1:9090/targets. |
| **error log line** | At least one real Loki line with label `level=error` in the last 5 minutes. It stays Normal if there are no errors. |

The small dashboard is **Dashboards → CueSync → CueSync health** (service metrics, Prometheus and request rates). Staging alerting is separate: Cloud Monitoring sends uptime and repeated comptoir restart alerts to the configured Slack channel. Delivery cannot be verified until staging is provisioned and Slack credentials are supplied.

`docker compose -f docker-compose.observability.yml down` clears Loki's container-backed history. Local log files are ignored by Git and can be cleared manually when you want a fresh local view.
