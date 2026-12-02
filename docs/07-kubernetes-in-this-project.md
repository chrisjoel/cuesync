# 07 - Kubernetes in this project: every field, mapped

**Read this if** you want each Kubernetes file in `infra/k8s` explained. You do not need a cluster to use the hall app on your laptop.

Companion to [`docs/learning/01-kubernetes-course.md`](learning/01-kubernetes-course.md). The course teaches the concepts;
this page is the **reference**: for each manifest field, *what concept it is*, *why we chose that value*, and *what breaks
without it*. Source files: `infra/k8s/`.

> Status: these manifests were validated for structure and YAML only; they have **not** been applied to a real cluster yet.

## What runs where

| Piece | Runs on | Why |
|---|---|---|
| `sync-service` (Node) and `ranking-service` (Go) | Kubernetes (GKE Autopilot in staging/production, `kind` locally) | CPU/memory-bound services that need replicas, rolling updates, autoscaling |
| Live queue (`QueueRoom`), JWT check, WAF | Cloudflare edge, **not** Kubernetes | WebSockets and abuse control are better handled near the user |
| PostgreSQL | Cloud SQL (Terraform module, not in the cluster) | Managed backups and replicas for the durable data |

Also deployed: `tournament-service` (Go, same pattern as `ranking-service`) - see [`infra/k8s/base/tournament-service.yaml`](../infra/k8s/base/tournament-service.yaml).

Traffic path: browser -> Cloudflare (WAF, rate limit) -> edge Worker (JWT verified, identity headers set) -> cluster -> Service -> Pod.

---

## 1. `namespace.yaml`

| Field | Concept | Why this value | Without it |
|---|---|---|---|
| `kind: Namespace`, `name: cuesync` | Virtual partition of the cluster | Group everything of the project; policies and RBAC attach here | Everything lands in `default`, mixed with other things |
| `pod-security.kubernetes.io/enforce: restricted` | **Pod Security Admission** | The strictest built-in profile: non-root, no privilege escalation, seccomp, no host access | A misconfigured or malicious pod (root, privileged) is accepted |
| `enforce-version: latest` | Which version of the profile rules to use | Follow the cluster's current rules | Pinned to an older, laxer ruleset if omitted in some setups; `latest` may tighten on upgrade - pin it if upgrades surprise you |

## 2. `sync-service.yaml` (and `ranking-service.yaml`)

The two files have the same shape; differences are listed in section 3.

### ServiceAccount

| Field | Concept | Why | Without it |
|---|---|---|---|
| `kind: ServiceAccount name: sync-service` | Pod identity | One identity per app, so RBAC can be granular later | Pods use the namespace's `default` account shared by everyone |
| `automountServiceAccountToken: false` | No API credentials in the pod | The app never calls the Kubernetes API | A compromised pod holds a token it can use against the API |

### Deployment - metadata and rollout

| Field | Concept | Why | Without it |
|---|---|---|---|
| `labels: &labels` (YAML anchor) with `app.kubernetes.io/name`, `.../part-of` | Standard recommended labels; the anchor reuses them in the pod template | `name` is the selector key for Service/PDB/HPA/spread; `part-of: cuesync` is what the NetworkPolicy selects | Services and policies select nothing |
| `replicas: 2` | Desired copies | Survive one pod failure; overlays override (1 local, 3 prod) | Single point of failure |
| `revisionHistoryLimit: 5` | Old ReplicaSets kept | `rollout undo` can go back up to 5 versions | Default is 10 - fine, but then more clutter; `0` would make rollback impossible |
| `selector.matchLabels` | "Which pods are mine" | Must equal the template labels; **immutable** after creation | API server rejects the object; changing it later requires recreating the Deployment |
| `strategy: RollingUpdate`, `maxUnavailable: 0`, `maxSurge: 1` | Update policy | Never drop below desired Ready pods; allow one extra during updates | With the default 25 %/25 % capacity may dip; with `Recreate` there is downtime |

### Deployment - pod spec

| Field | Concept | Why | Without it |
|---|---|---|---|
| `serviceAccountName` | Use the identity above | Ties the pod to its own account | Falls back to `default` |
| `terminationGracePeriodSeconds: 30` | Time between SIGTERM and SIGKILL | 5 s `preStop` + app shutdown (10 s timeout in Go) fits inside | Default is also 30 s; shorten it and in-flight requests may be cut |
| pod `securityContext`: `runAsNonRoot: true`, `runAsUser: 1000` (Node) / `65532` (distroless) | Never run as root; UID matches the image's user | Required by PSA `restricted`; limits damage of a breakout | Pod rejected by the namespace; or runs as root |
| `seccompProfile: RuntimeDefault` | Syscall filter | Blocks dangerous syscalls; required by `restricted` | Pod rejected |
| `topologySpreadConstraints` (`maxSkew: 1`, `kubernetes.io/hostname`, `ScheduleAnyway`) - **sync-service only** | Spread replicas over nodes | One node dying cannot take every replica; `ScheduleAnyway` prefers but never blocks scheduling | Both replicas may land on one node |

### Container

| Field | Concept | Why | Without it |
|---|---|---|---|
| `image: sync-service` (no registry/tag) | Placeholder replaced by overlays | The same base for every environment; pipeline injects `registry/sync-service:<git sha>` | Base alone would try to pull a literal `sync-service` image |
| `ports: name: http, containerPort: 8080` | Named port | Services/probes refer to `http`, not a number; 8080 because ports < 1024 need a capability we dropped | Renaming the port later touches several files |
| `env PORT / NODE_ENV (sync) / APP_ENV (ranking)` | Plain config | `production` mode enables the fail-fast secret check in the code | The services would not enforce the secret requirement |
| `env ORIGIN_SHARED_SECRET` via `secretKeyRef` -> `cuesync-secrets` | Secret injected as env var | Proves the request came through the edge Worker; value never in git | `CreateContainerConfigError` if the Secret/key is missing (by design) |
| `resources.requests` sync `100m / 128Mi`; ranking `50m / 32Mi` | Scheduling reservation; basis of HPA % | Sized for a small Node vs a tiny Go binary | `BestEffort` QoS, evicted first; HPA cannot compute utilisation |
| `resources.limits.memory` 256Mi / 128Mi (no CPU limit) | Memory ceiling | A leak kills one container (OOMKilled) instead of the node; no CPU limit avoids throttling | A leak can starve the node; a CPU limit would add latency spikes |
| container `securityContext`: `allowPrivilegeEscalation: false`, `readOnlyRootFilesystem: true`, `capabilities.drop: [ALL]` | Container hardening | Required by `restricted`; read-only FS blocks tampering | Pod rejected; or an attacker can write files and gain powers. If an app needs temp files, mount an `emptyDir` |
| `startupProbe` `/healthz`, every 2 s, 15 failures | Boot grace (30 s) | Liveness stays tight but cannot kill a slow boot | A slow start is killed by liveness |
| `livenessProbe` `/healthz` every 10 s | Restart on dead process | Recover from deadlocks | A hung process keeps receiving traffic... or never restarts |
| `readinessProbe` `/readyz` every 5 s | Gate traffic | New pods get requests only when ready; stalls bad rollouts | Traffic hits pods that cannot answer; broken releases go through |
| `lifecycle.preStop.sleep.seconds: 5` | Delay before SIGTERM | Load balancers stop routing before the process shuts down; native `sleep` action works in the shell-less distroless image (needs a recent Kubernetes) | Brief 5xx during pod replacement |

### Service, HPA, PDB

| Object / field | Concept | Why | Without it |
|---|---|---|---|
| Service `selector` = `name` label | Label -> endpoints link | Routes to Ready pods with that label | No endpoints (the classic silent failure) |
| Service `port: 80` -> `targetPort: http` | Stable port for callers, mapped to the named container port | Callers use plain `http://sync-service/` | Callers would need `:8080` |
| Service type (default `ClusterIP`) | Internal-only | Only the edge reaches the cluster | Exposing publicly would bypass the JWT check |
| HPA `min 2 / max 6`, cpu `70 %` of request (sync); `2 / 4` (ranking) | Horizontal autoscaling | Scale with load, never below 2 | Manual scaling; traffic spikes saturate pods |
| PDB `minAvailable: 1` | Limit on voluntary disruptions | Node drains/upgrades cannot remove the last pod | An upgrade can briefly take all replicas down |

## 3. Differences between `ranking-service` and `sync-service`

| Aspect | sync-service | ranking-service | Reason |
|---|---|---|---|
| Runtime / image | `node:22-alpine`, `USER node` (1000) | distroless static, `nonroot` (65532) | Go compiles to a static binary; no shell, minimal attack surface |
| Requests / memory limit | 100m / 128Mi, 256Mi | 50m / 32Mi, 128Mi | Go uses far less memory |
| HPA max | 6 | 4 | Lower expected load |
| Spread constraint | yes | **no (gap)** | Add it for parity |
| Debug shell | `kubectl exec ... sh` works | none; use `kubectl debug` | Distroless has no shell |

## 4. `networkpolicy.yaml`

| Policy | Concept | Why | Without it |
|---|---|---|---|
| `default-deny-ingress`: `podSelector: {}`, `policyTypes: [Ingress]` | Deny all incoming traffic to every pod of the namespace | Kubernetes is open by default; flip to zero trust | Any pod in the cluster can call any service |
| `allow-http-from-ingress-and-namespace`: selects `part-of: cuesync` pods; from `podSelector: {}` (same namespace) and `namespaceSelector` `kubernetes.io/metadata.name: ingress`; TCP **8080** | Allow-list on top of deny-all | Pods talk to each other; the `ingress` namespace (a gateway controller) may reach them; port 8080 is the *pod* port after the Service mapping | With deny-all and no allow, nothing works, including cross-service calls |

Caveats: it only works if the CNI enforces NetworkPolicy (check with Lab 10); there is no egress policy yet; and the `ingress`
namespace must actually exist and host the controller that fronts the cluster (see Gaps).

## 5. Overlays

| Overlay | What it changes | Notes |
|---|---|---|
| `local` | Images `sync-service:dev`, `ranking-service:dev` (loaded by `kind load`); replicas 1/1; a **throw-away** Secret via `secretGenerator` (`ORIGIN_SHARED_SECRET=local-dev-secret`, `disableNameSuffixHash` so the name stays `cuesync-secrets`); JSON patch adding `imagePullPolicy: IfNotPresent` | Never use this Secret outside a laptop. Replica count 1 combined with PDB `minAvailable: 1` and HPA min 2 behaves differently from prod (see Lab 8/9) |
| `staging` | Images `europe-west1-docker.pkg.dev/REPLACE_PROJECT/cuesync/<svc>:latest` (placeholder) | The pipeline replaces the tag with the git SHA. `cuesync-secrets` must already exist in the cluster |
| `production` | Same images; replicas 3 (sync) and 2 (ranking); HPA patch `min 3`, `max 12` for sync-service | Secret must pre-exist; the `production` GitHub Environment requires a manual approval |

`REPLACE_PROJECT` must be replaced (or injected) before the first real deploy.

## 6. How the pipeline applies it (`.github/workflows/_deploy-env.yml`)

1. **Authenticate** to Google Cloud with Workload Identity Federation (the deploy service account is usable only from `master`).
2. **Terraform apply** for the environment (GKE Autopilot cluster, Cloudflare WAF/DNS).
3. **`get-gke-credentials`** points `kubectl` at `cuesync-<env>`.
4. **`kustomize edit set image`** in the overlay: `sync-service=<registry>/sync-service:<git sha>` (and ranking). Immutable tags, never `latest`.
5. **`kubectl apply -k infra/k8s/overlays/<env>`**.
6. **Wait and roll back:** for each Deployment `kubectl rollout status --timeout=300s`; if it fails, `kubectl rollout undo` and the job fails.
7. Then the edge Worker and the PWA are deployed (outside Kubernetes).

Why rollbacks are safe: `maxUnavailable: 0` + readiness means a bad version never replaces a good one, so by the time the
timeout fires, users are still on the old pods; `undo` just removes the failed ReplicaSet's pods.

Limits of this rollback: `rollout undo` reverts the **pod template** only. It does not revert Services, HPAs, NetworkPolicies, or
database migrations. A TODO in the workflow reserves a step for running SQL migrations as a Job **before** applying - follow
expand/contract migrations so that the previous version still works with the new schema.

## 7. Gaps and things to know (honest list)

1. **No Ingress / Gateway object** in `base`. Services are `ClusterIP`, and the edge Worker's `ORIGIN_URL` must reach them through
   *something* (a Gateway/Ingress/LoadBalancer in the `ingress` namespace the NetworkPolicy expects). That component is not written yet.
2. **`cuesync-secrets` for staging/production is not in git** (correct) and must be created by hand or by External Secrets; the first deploy fails without it.
3. **HPA vs hard-coded replicas:** `replicas` in the Deployment/overlays is re-applied on every deploy and fights the HPA. Consider removing it once the HPA owns the count.
4. **`ranking-service` lacks `topologySpreadConstraints`**, unlike `sync-service`.
5. **No egress NetworkPolicy;** all outbound traffic is allowed.
6. **Go graceful shutdown caveat (code, not YAML):** in `services/ranking-service/main.go`, `ListenAndServe` returns `ErrServerClosed` as soon as `Shutdown` is called, and `main` then returns, so the process can exit before in-flight requests drain. Fix by waiting for the shutdown goroutine (a `done` channel) before `main` returns.
7. **`/readyz` always returns ready** in both services; add a dependency check once PostgreSQL is wired in (but keep `/healthz` independent of it).
8. **kind and NetworkPolicy / metrics:** older kindnet may not enforce policies, and `metrics-server` is not installed (labs explain both).
9. **Autopilot may round up your resource requests** and bills by them; the tiny `50m/32Mi` ranking-service values may be raised.
10. **Single-zone assumptions:** the spread key is the hostname; add a zone-level spread for multi-zone production.
11. **Placeholders** (`REPLACE_PROJECT`, `cuesync.app` domains) must be replaced before deploying.
