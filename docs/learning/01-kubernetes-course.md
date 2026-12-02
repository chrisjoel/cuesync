# Kubernetes course - learn it on CueSync's own manifests

**Read this if** you want the evening-by-evening Kubernetes lessons. The hall app on your laptop does not need a cluster.

Welcome, Joel. You told me you have "vague notions" of Kubernetes. By the end of this course the notions will be
concrete: you will be able to read every line of `infra/k8s/`, predict what the cluster does, break it on purpose,
and fix it.

**How to use this course**

- 11 lessons. Each one: an idea, the CueSync manifest that uses it, a lab on your laptop, and "check yourself" questions.
- Do one lesson per evening. Labs are where the learning happens - do not skip them.
- Keep two terminals open: one to type commands, one running `kubectl -n cuesync get pods -w` (watch mode).
- Companion document: [`docs/07-kubernetes-in-this-project.md`](../07-kubernetes-in-this-project.md) maps every manifest
  field to its concept. Use it as a reference once you have done the lessons.

> **Honesty note.** The manifests in this repo were checked for structure and YAML validity, but they have **not** been
> applied to a real cluster by the author (no Docker daemon or `kubectl` was available when they were written).
> The lab outputs below are described as "roughly what you should see". If reality differs, that is not you failing -
> it is a bug report. Reading `kubectl describe` and `kubectl events` to find out *why* is the exact skill this course trains.

**Prerequisites (install once)**: [Docker](https://docs.docker.com/get-docker/), [kind](https://kind.sigs.k8s.io),
[kubectl](https://kubernetes.io/docs/tasks/tools/). Optional but great: [`k9s`](https://k9scli.io) (a terminal UI for the cluster).

---

## Lesson 1 - Why Kubernetes, and the one idea that explains everything

### The problem

You have two containers (`sync-service`, `ranking-service`). On one machine, `docker run` is enough. In production you need:

- several copies (so one crash does not take you down),
- spread over several machines (so one dead machine does not take you down),
- restarted automatically when they crash,
- updated without downtime,
- scaled up when busy and down when idle,
- found by each other by *name*, even though copies come and go and their IP addresses change.

Doing that by hand with scripts is what people did in 2012. Kubernetes (k8s) is the standard answer.

### The mental model: desired state + reconciliation loop

You do **not** tell Kubernetes *what to do* ("start a container on machine 3"). You tell it **what you want to be true**
("there must always be 2 healthy copies of sync-service"). Kubernetes then runs endless loops that compare
*desired state* with *actual state* and fix any difference.

> **Analogy - the thermostat.** You do not tell a thermostat "turn the heater on for 11 minutes". You set 21 °C.
> It measures, compares, acts, measures again, forever. If someone opens a window, it reacts without you.
> Kubernetes is a thermostat for your infrastructure, and a YAML file is the temperature you set.

```
        you: kubectl apply -f sync-service.yaml            ("I want replicas: 2")
                         |
                         v
               +-------------------+
               |  API server       |  stores desired state in etcd
               +-------------------+
                         ^
   controllers watch --- | --- "actual = 1, desired = 2 -> create 1 pod"   (reconcile)
```

Consequences you will feel in every lab:

1. `kubectl apply` returns immediately - it only records your wish. The cluster then *converges* over seconds.
2. If you delete a Pod that belongs to a Deployment, nothing is "lost": the loop sees 1 ≠ 2 and creates a new one.
3. Debugging means asking "what does Kubernetes believe the desired state is, and what is stopping it from reaching it?"
   (`describe`, `events`, `logs`).
4. YAML files are *declarative*: they live in git, they are reviewed in pull requests, and the pipeline applies them.
   Clicking in a console is the opposite of this.

### Check yourself

1. You run `kubectl delete pod sync-service-abc` and a new pod appears seconds later. Who created it and why?
2. Why is "declarative" better than a bash script that starts containers?

<details><summary>Answers</summary>

1. The ReplicaSet controller (created by the Deployment). It saw actual replicas (1) < desired (2) and created a pod.
2. A script describes steps and breaks when the starting state differs; a declaration describes the end state and the
   system works out the steps, repeatedly, forever. It is also diffable and reviewable in git.
</details>

---

## Lesson 2 - Architecture: who does what

A cluster = **control plane** (the brain) + **nodes** (the muscle, usually VMs).

```
                           CONTROL PLANE
   +-----------------------------------------------------------+
   | kube-apiserver  <-- the ONLY thing you (and everything)   |
   |      |              talks to. REST API, auth, validation.  |
   |      v                                                     |
   |    etcd           key-value store: the desired + actual   |
   |                   state. Lose it = lose the cluster.      |
   | kube-scheduler    picks a node for each new, unplaced Pod |
   | controller-manager runs the reconcile loops (Deployment,  |
   |                   ReplicaSet, Node, Endpoints, Job ...)   |
   +-----------------------------------------------------------+
        ^                      ^                       ^
        |                      |                       |
   +---------+            +---------+             +---------+
   | NODE 1  |            | NODE 2  |             | NODE 3  |
   | kubelet |            | kubelet |             | kubelet |   kubelet: "agent" - makes the
   | kube-proxy           | kube-proxy            | kube-proxy   containers of its node match
   | container runtime    | (containerd)          |              the Pods assigned to it, runs probes
   | [pod][pod]           | [pod]                 | [pod]        kube-proxy: programs the node's network
   +---------+            +---------+             +---------+    rules so Services work
```

| Component | One-line job | What you notice if it is broken |
|---|---|---|
| **API server** | Front door: validates, authenticates, stores objects | `kubectl` hangs / errors |
| **etcd** | Database of all objects | Cluster cannot change; (running pods keep running) |
| **Scheduler** | Assigns Pods to nodes using requests, affinity, spread rules | New pods stay `Pending` |
| **Controller manager** | Reconcile loops (Deployments, nodes, endpoints...) | Nothing converges |
| **kubelet** | Node agent: starts containers, runs probes, reports status | Node `NotReady`, pods on it lost |
| **kube-proxy** | Makes `Service` virtual IPs route to pods | Service IPs do not answer |
| **Container runtime** | Actually runs containers (containerd) | Pods stuck `ContainerCreating` |

**What happens on `kubectl apply -f deployment.yaml`** (memorise this story; interviews love it):

1. `kubectl` sends the YAML to the API server. It authenticates, validates, writes to etcd.
2. The Deployment controller notices a new Deployment, creates a **ReplicaSet**.
3. The ReplicaSet controller notices "0 of 2 pods exist", creates 2 **Pod** objects (still unplaced).
4. The scheduler notices unplaced pods, picks nodes, writes `nodeName` into each Pod.
5. The kubelet on that node notices a Pod assigned to it, asks the runtime to pull the image and start the container.
6. The kubelet runs the probes and reports `Ready`. The Endpoints controller then adds the pod to the Service.

Everything is "notice a difference in the API server, then fix it". No component calls another directly.

**On GKE Autopilot** (our production target) Google runs the control plane **and** manages the nodes for you. You still
write the same Deployments; you just never create or patch nodes. (More in Lesson 10.)

### Check yourself

1. Which component writes `nodeName` into a Pod?
2. If etcd is down, do already-running pods stop?
3. Which component runs the liveness probe?

<details><summary>Answers</summary>

1. The scheduler. 2. No - the kubelets keep running what they were told; you just cannot change anything. 3. The kubelet on the pod's node.
</details>

---

## Lesson 3 - Pods, ReplicaSets, Deployments and rolling updates

### Pod

The smallest unit: one or more containers that share an IP address and storage, always scheduled together. 99 % of the time
a Pod = one app container. Pods are **mortal and replaceable** - never treat one as a pet. Their IP changes every time.

You almost never create Pods directly. You create a **Deployment**, which creates a **ReplicaSet**, which creates Pods:

```
Deployment sync-service           <- you write this; it owns the "how to update" logic
  +- ReplicaSet sync-service-7d9f  <- keeps N identical pods alive (one RS per pod-template version)
       +- Pod sync-service-7d9f-aaaa
       +- Pod sync-service-7d9f-bbbb
```

### Our Deployment (`infra/k8s/base/sync-service.yaml`), the important parts

```yaml
spec:
  replicas: 2
  revisionHistoryLimit: 5          # keep 5 old ReplicaSets so `rollout undo` can go back
  selector:
    matchLabels:
      app.kubernetes.io/name: sync-service   # "the pods that are mine"
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 0            # never go below 2 Ready pods during an update
      maxSurge: 1                  # may temporarily run 1 extra (3 total)
  template:                        # the pod blueprint; labels here MUST match the selector above
    metadata:
      labels: *labels
```

### How a rolling update works (with our numbers)

You change the image tag. The Deployment creates a **new** ReplicaSet and shifts pods over:

```
start:        old: [A][B]                    Ready=2
step 1:       old: [A][B]  new: [C]          surge +1 (max 3 pods). C is not Ready yet -> keep both old
step 2:       C becomes Ready  -> kill A     old: [B]  new: [C]     Ready=2
step 3:       old: [B]  new: [C][D]          surge +1 again
step 4:       D Ready -> kill B              new: [C][D]            done, zero moments with < 2 Ready
```

- `maxUnavailable: 0` + `maxSurge: 1` = **safest**: capacity never drops, at the price of needing room for one extra pod.
- `maxUnavailable: 1, maxSurge: 0` = needs no extra room but runs with reduced capacity during the update.
- A new pod only counts once its **readiness probe** passes (Lesson 7). **So a broken new version cannot replace a good
  one** - the rollout just stalls with the old pods still serving. That is the safety net our pipeline relies on.

`kubectl rollout undo` simply points the Deployment back at the previous ReplicaSet.

### Lab 1 - bring CueSync up and look around

**Goal:** get a 3-node cluster and meet the objects.

```bash
./scripts/kind-up.sh                     # builds 2 images, creates the cluster, applies infra/k8s/overlays/local
kubectl get nodes                        # 1 control-plane + 2 workers, all Ready
kubectl -n cuesync get all               # deployments, replicasets, pods, services
kubectl -n cuesync get pods -o wide      # NODE column: which worker each pod landed on
kubectl -n cuesync describe deployment sync-service     # read: Replicas, StrategyType, RollingUpdateStrategy, Events
kubectl -n cuesync get deploy sync-service -o yaml | less   # the "real" object, with status filled in by controllers
```

**Roughly what you should observe:** `kubectl get nodes` lists `cuesync-control-plane`, `cuesync-worker`, `cuesync-worker2`.
The **local overlay sets replicas to 1** for each service, so you see 1 pod per service (see the HPA note in Lab 9).
`describe` shows `RollingUpdateStrategy: 0 max unavailable, 1 max surge`.

**Break it on purpose:** nothing yet - just read. Find, in the `describe` output, the line that proves the pod labels
match the selector. (Hint: `Selector:` and `Pod Template: Labels:`.)

### Lab 2 - self-healing (kill a pod, watch the loop)

**Goal:** feel reconciliation.

```bash
kubectl -n cuesync scale deployment/sync-service --replicas=3      # temporary; kubectl apply would reset it
kubectl -n cuesync get pods -l app.kubernetes.io/name=sync-service -w     # terminal 2: leave running
# terminal 1:
POD=$(kubectl -n cuesync get pod -l app.kubernetes.io/name=sync-service -o name | head -1)
kubectl -n cuesync delete $POD
```

**Roughly:** the deleted pod goes `Terminating`, and *immediately* a new pod appears `Pending -> ContainerCreating ->
Running`, with a different random suffix. Total pods returns to 3 within seconds.

**Break it harder:** kill the *container process* instead of the pod, to meet the kubelet's restart loop:

```bash
kubectl -n cuesync exec deploy/sync-service -- sh -c 'kill 1'     # node:alpine has a shell
kubectl -n cuesync get pods                                         # RESTARTS column becomes 1 (same pod, new container)
```

(`ranking-service` is distroless - it has **no shell**, so `exec ... sh` fails there. That is a feature: nothing for an
attacker to use. Use `kubectl debug` instead when you must look inside.)

### Lab 3 - ship a bad version and roll back

**Goal:** see why `maxUnavailable: 0` and readiness matter.

```bash
kubectl -n cuesync rollout history deployment/sync-service
kubectl -n cuesync set image deployment/sync-service sync-service=sync-service:does-not-exist
kubectl -n cuesync rollout status deployment/sync-service --timeout=60s     # will time out
kubectl -n cuesync get pods                                                  # one new pod: ErrImagePull / ImagePullBackOff
kubectl -n cuesync describe pod <the-failing-pod>                            # Events: "Failed to pull image ..."
kubectl -n cuesync get endpointslices -l kubernetes.io/service-name=sync-service   # the OLD pod is still listed and serving
kubectl -n cuesync rollout undo deployment/sync-service
kubectl -n cuesync rollout status deployment/sync-service
```

**Roughly:** with replicas 1 locally: `READY 1/1` old pod stays, a new pod sits in `ErrImagePull` then
`ImagePullBackOff` (Kubernetes retries with growing delays - that is the "BackOff"). `rollout status` says it is
waiting for the rollout to finish. After `undo`, the broken pod disappears and everything is clean. **Nothing was ever
unavailable** - that is the whole point.

(`set image` changes the live object but not git. In real life you change the image in git and let the pipeline apply it;
`set image` is for experiments only.)

### Check yourself

1. Deployment `replicas: 2`, `maxUnavailable: 0`, `maxSurge: 1`. What is the maximum number of pods that can exist during an update?
2. Why must `template.metadata.labels` match `selector.matchLabels`?
3. A rollout is stuck. Name the first two commands you run.

<details><summary>Answers</summary>

1. 3 (2 + surge 1). 2. The ReplicaSet uses the selector to find "its" pods; if they do not match, the API server rejects the Deployment (and a mismatch would make it spawn pods endlessly). 3. `kubectl rollout status deployment/X` then `kubectl describe pod <new-pod>` / `kubectl get events --sort-by=.lastTimestamp`.
</details>

---

## Lesson 4 - Services, DNS and the label -> endpoints link

Pods come and go; their IPs change. A **Service** gives a group of pods one stable name and virtual IP, and load-balances
across the *Ready* ones.

```yaml
apiVersion: v1
kind: Service
metadata:
  name: sync-service            # becomes a DNS name
spec:
  selector:
    app.kubernetes.io/name: sync-service      # <- the link: "all pods with this label"
  ports:
    - name: http
      port: 80                  # what CALLERS use:  http://sync-service/
      targetPort: http          # the pod's *named* port "http" (containerPort 8080)
```

How it works:

1. The Endpoints/EndpointSlice controller keeps a list of IPs of pods that match `selector` **and are Ready**.
2. `kube-proxy` on each node programs rules so traffic to the Service's virtual IP is spread across those IPs.
3. The cluster DNS (CoreDNS) answers names:
   - `sync-service` (from inside the same namespace)
   - `sync-service.cuesync` (from another namespace)
   - `sync-service.cuesync.svc.cluster.local` (fully qualified)

The default type, `ClusterIP`, is reachable **only inside the cluster**. That is intentional: in CueSync the internet
reaches the cluster only through the edge Worker (which checks the JWT), so these services are not exposed directly.
(Exposing an internal service to the outside world needs an Ingress/Gateway or a `LoadBalancer` Service - not yet in
`infra/k8s/base`; see [docs/07](../07-kubernetes-in-this-project.md), "Gaps".)

**Why `targetPort: http` (a name) instead of `8080`?** The Deployment names the port (`ports: - name: http`). If you
change the container port later, only one file changes.

### Lab 4 - talk to a Service, then break the label link

**Goal:** see that Services are just "label selector -> list of IPs".

```bash
# 1) From your laptop, via a tunnel to the Service:
kubectl -n cuesync port-forward svc/ranking-service 8081:80 &
curl -s localhost:8081/healthz                       # {"status":"ok"}
curl -s -X POST localhost:8081/v1/elo/compute -H 'x-origin-secret: local-dev-secret' \
     -d '{"a":{"rating":1500,"games":100},"b":{"rating":1500,"games":100},"winner":"a"}'
curl -s -X POST localhost:8081/v1/elo/compute -d '{}'      # 401 bad_origin: the shared secret protects /v1
kill %1

# 2) Look at the "list of IPs" behind the Service:
kubectl -n cuesync get endpointslices -l kubernetes.io/service-name=ranking-service
kubectl -n cuesync get pods -l app.kubernetes.io/name=ranking-service -o wide      # same IPs!

# 3) From INSIDE the cluster (a debug pod - needs the security fields, see Lesson 9 / Lab 10 for why):
kubectl -n cuesync apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata: { name: dbg }
spec:
  securityContext: { runAsNonRoot: true, runAsUser: 1000, seccompProfile: { type: RuntimeDefault } }
  containers:
    - name: dbg
      image: busybox:1.36
      command: ["sleep", "3600"]
      securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ["ALL"] } }
EOF
kubectl -n cuesync wait --for=condition=Ready pod/dbg
kubectl -n cuesync exec dbg -- wget -qO- http://ranking-service/healthz            # short name works: same namespace
kubectl -n cuesync exec dbg -- wget -qO- http://sync-service.cuesync.svc.cluster.local/healthz
kubectl -n cuesync exec dbg -- nslookup ranking-service
```

**Roughly:** the `curl` answers; the endpointslice lists the pod IPs, matching `get pods -o wide`; from `dbg` all names
resolve and answer `{"status":"ok"}`.

**Break it on purpose - the #1 Kubernetes mistake, "Service has no endpoints":**

```bash
kubectl -n cuesync patch svc ranking-service -p '{"spec":{"selector":{"app.kubernetes.io/name":"typo"}}}'
kubectl -n cuesync get endpointslices -l kubernetes.io/service-name=ranking-service      # ENDPOINTS: <unset>/none
kubectl -n cuesync exec dbg -- wget -qO- -T 3 http://ranking-service/healthz            # hangs / fails
# fix it:
kubectl apply -k infra/k8s/overlays/local
```

Lesson: a Service never "fails" loudly. A wrong selector (or no Ready pods) just gives an empty list. Always check endpoints.

### Check yourself

1. Why does a Service only route to *Ready* pods?
2. From a pod in namespace `tournament`, what name reaches `sync-service` in `cuesync`?
3. What does `targetPort: http` refer to?

<details><summary>Answers</summary>

1. So clients never get sent to a pod that is starting up or failing. Readiness gates membership of the endpoint list. 2. `sync-service.cuesync` (or the full `.svc.cluster.local`). 3. The container port *named* `http` in the pod spec (8080).
</details>

---

## Lesson 5 - Configuration and Secrets

Rule: **an image must be identical in every environment; only configuration changes.** Kubernetes injects config as
environment variables or files.

- **ConfigMap** - non-secret settings. (CueSync currently uses plain `env: value:` for `PORT`, `NODE_ENV`, `APP_ENV`.)
- **Secret** - sensitive values. Our pods read `ORIGIN_SHARED_SECRET` like this:

```yaml
env:
  - name: ORIGIN_SHARED_SECRET
    valueFrom:
      secretKeyRef:
        name: cuesync-secrets      # an object that must exist in the namespace
        key: ORIGIN_SHARED_SECRET
```

### The uncomfortable truth about Secrets

A Kubernetes Secret is **base64-encoded, not encrypted**. Base64 is a *format*, not protection:

```bash
echo -n 'local-dev-secret' | base64        # bG9jYWwtZGV2LXNlY3JldA==
echo 'bG9jYWwtZGV2LXNlY3JldA==' | base64 -d
```

Anyone who can `kubectl get secret -o yaml` can read it. So:

1. **Never commit secrets to git.** The `local` overlay generates a throw-away one (`secretGenerator` + `local-dev-secret`)
   precisely because it is worthless. Staging/production must not.
2. Restrict who can read Secrets with RBAC (`kubectl auth can-i get secrets -n cuesync --as=...`).
3. Production pattern: keep the real value in **Google Secret Manager** and sync it into the cluster with
   **External Secrets Operator** (or the GKE Secret Manager add-on / CSI driver). Git holds only a *reference*.
4. Enable encryption at rest (GKE encrypts etcd by default; you can add your own key with Cloud KMS).
5. Environment variables are read **once at container start**: after changing a Secret you must restart the pods
   (`kubectl rollout restart deployment/...`). Secrets mounted as *files* update automatically (after a delay).

Our code also **fails fast**: `server.ts` exits if `NODE_ENV=production` and the secret is empty. Better a pod that
refuses to start (and shows `CrashLoopBackOff`) than one that silently accepts forged requests.

### Lab 5 - read, rotate and lose a Secret

```bash
kubectl -n cuesync get secret cuesync-secrets -o yaml                    # data: ORIGIN_SHARED_SECRET: <base64>
kubectl -n cuesync get secret cuesync-secrets -o jsonpath='{.data.ORIGIN_SHARED_SECRET}' | base64 -d; echo
# rotate it:
kubectl -n cuesync create secret generic cuesync-secrets \
  --from-literal=ORIGIN_SHARED_SECRET=new-secret --dry-run=client -o yaml | kubectl apply -f -
kubectl -n cuesync port-forward svc/ranking-service 8081:80 &
curl -s -X POST localhost:8081/v1/elo/compute -H 'x-origin-secret: new-secret' -d '{}' ; echo     # still 401 (old secret in memory)
kubectl -n cuesync rollout restart deployment/ranking-service
kubectl -n cuesync rollout status deployment/ranking-service
curl -s -X POST localhost:8081/v1/elo/compute -H 'x-origin-secret: new-secret' \
     -d '{"a":{"rating":1500,"games":100},"b":{"rating":1500,"games":100},"winner":"a"}'; echo   # works now
kill %1
```

**Roughly:** before the restart the new secret is rejected (the env var is frozen in the process); after the restart it
works. (An empty `{}` body with the right secret returns `400 invalid_request`, which still proves the secret was accepted.)

**Break it on purpose - missing Secret:**

```bash
kubectl -n cuesync delete secret cuesync-secrets
kubectl -n cuesync rollout restart deployment/sync-service
kubectl -n cuesync get pods                                      # new pod: CreateContainerConfigError
kubectl -n cuesync describe pod <new-pod> | tail -20             # Event: secret "cuesync-secrets" not found
kubectl apply -k infra/k8s/overlays/local                        # recreates the generated secret
```

The old pod keeps serving (rolling update + `maxUnavailable: 0` again).

### Check yourself

1. Is a Secret encrypted? 2. You changed a Secret used via `env`. Do running pods see it? 3. Why does the app exit if the secret is empty in production?

<details><summary>Answers</summary>

1. No - base64-encoded; protect with RBAC, encryption at rest, and an external secret store. 2. No; restart them. 3. Fail fast: a misconfigured pod should be visibly broken, not silently insecure.
</details>

---

## Lesson 6 - Resources: requests, limits, QoS and OOM kills

Every container declares:

```yaml
resources:
  requests: { cpu: 100m, memory: 128Mi }   # what the scheduler RESERVES for you
  limits:   { memory: 256Mi }              # a hard ceiling
```

- `100m` = 100 *millicores* = 0.1 of one CPU core. `128Mi` = 128 mebibytes.
- **requests** are used for *placement* (the scheduler needs a node with that much unreserved) and for the HPA's
  percentages. They are a promise, not usage.
- **limits** are enforced by the kernel:
  - **Memory over the limit -> the container is killed** (`OOMKilled`, exit code 137) and restarted. Memory cannot be "throttled".
  - **CPU over the limit -> throttled** (slowed down, not killed). CPU throttling causes mysterious latency spikes.

CueSync sets a **memory limit but no CPU limit** on purpose: the memory limit protects the node from leaks; omitting
the CPU limit avoids throttling (a widely used practice - the CPU *request* still guarantees a fair share).

### QoS classes (who gets evicted first when a node runs out of memory)

| Class | When | Evicted |
|---|---|---|
| `Guaranteed` | every container has requests == limits for cpu AND memory | last |
| `Burstable` | at least one request/limit set, not Guaranteed - **our pods** | in the middle |
| `BestEffort` | nothing set | first |

`kubectl -n cuesync get pod <pod> -o jsonpath='{.status.qosClass}'` -> `Burstable`.

### How to choose numbers

Do not guess: run it, then look at real usage (`kubectl top pod`, needs metrics-server; or GKE's monitoring) and set the
*request* near typical usage and the *memory limit* with headroom (e.g. 1.5-2x the peak). Too-low requests = noisy
neighbours; too-high = money wasted (on Autopilot you **pay for requests**).

### Lab 6 - cause an OOMKill on purpose

**Goal:** recognise `OOMKilled` and exit code 137.

```bash
kubectl -n cuesync patch deployment sync-service --type=json \
  -p='[{"op":"replace","path":"/spec/template/spec/containers/0/resources/limits/memory","value":"8Mi"}]'
kubectl -n cuesync get pods -w
kubectl -n cuesync describe pod <new-pod> | grep -A6 "Last State"
```

**Roughly:** Node.js needs far more than 8 MiB, so the new container is killed almost immediately. You see
`Last State: Terminated  Reason: OOMKilled  Exit Code: 137`, status `CrashLoopBackOff`, and the rollout stalls while the old
pod keeps serving. (The `patch` is a live experiment; `kubectl apply -k infra/k8s/overlays/local` restores the real value.)

**Also try:** `kubectl -n cuesync get pod -l app.kubernetes.io/name=ranking-service -o jsonpath='{.items[0].status.qosClass}'`.

### Check yourself

1. Memory limit exceeded vs CPU limit exceeded - what happens in each case?
2. A pod is `Pending` with event `0/3 nodes are available: insufficient cpu`. Which field is responsible?
3. Why does the HPA say "70 % of *request*"?

<details><summary>Answers</summary>

1. Memory: killed (OOMKilled, 137). CPU: throttled. 2. `resources.requests.cpu` (the scheduler cannot find room for the reservation). 3. Utilisation is measured relative to what you reserved: 35 m used of a 50 m request = 70 %.
</details>

---

## Lesson 7 - Probes: how Kubernetes knows an app is healthy

Three different questions, three different probes. Ours (identical shape in both services):

```yaml
startupProbe:      # "has it finished booting?"  Until it passes, the others do not run.
  httpGet: { path: /healthz, port: http }
  periodSeconds: 2
  failureThreshold: 15          # up to 2 s x 15 = 30 s to start
livenessProbe:     # "is the process stuck/dead?"  FAIL => kubelet RESTARTS the container
  httpGet: { path: /healthz, port: http }
  periodSeconds: 10
readinessProbe:    # "can it take traffic right now?"  FAIL => removed from the Service, NOT restarted
  httpGet: { path: /readyz, port: http }
  periodSeconds: 5
```

| Probe | On failure | Use it for | Our endpoint |
|---|---|---|---|
| startup | restart (if threshold exceeded) | slow boots, without making liveness too lenient | `/healthz` |
| liveness | restart the container | deadlocks, unrecoverable state | `/healthz` (process is alive) |
| readiness | stop sending traffic | warming up, DB down, overloaded | `/readyz` |

**The classic mistake:** making liveness depend on the database. If Postgres hiccups, *every* pod fails liveness, all
restart at once, and you turn a small outage into a big one. Liveness checks only "am I alive?". Readiness may check
dependencies (our `/readyz` currently always answers ready - the code has a comment to add a DB check later).

**Graceful shutdown** completes the picture. When a pod is deleted, Kubernetes (1) marks it `Terminating` and removes it from
the endpoints, **concurrently** (2) runs `preStop`, (3) sends `SIGTERM`, (4) after `terminationGracePeriodSeconds` sends `SIGKILL`.
Because step 1 propagates to load balancers with a delay, we `preStop: sleep 5` so the pod keeps serving for a few seconds
while the world stops sending it traffic; then the app (see `server.ts` / `main.go`) finishes in-flight requests on SIGTERM.
5 s (sleep) + 10 s (Go shutdown timeout) fits inside the 30 s grace period.

> `lifecycle.preStop.sleep` is a native action in newer Kubernetes (beta/on by default from 1.30). It is used because the
> distroless Go image has no `sleep` binary to `exec`. Make sure your kind node image / GKE version is recent enough.

### Lab 7 - break readiness and watch the rollout protect you

```bash
kubectl -n cuesync patch deployment sync-service --type=json \
  -p='[{"op":"replace","path":"/spec/template/spec/containers/0/readinessProbe/httpGet/path","value":"/nope"}]'
kubectl -n cuesync rollout status deployment/sync-service --timeout=45s       # times out
kubectl -n cuesync get pods                                                    # old pod 1/1 Ready; new pod 0/1 Running (NOT restarted)
kubectl -n cuesync describe pod <new-pod> | grep -i -A3 readiness              # "Readiness probe failed: HTTP probe failed with statuscode: 404"
kubectl -n cuesync get endpointslices -l kubernetes.io/service-name=sync-service   # only the OLD pod's IP is listed
kubectl -n cuesync rollout undo deployment/sync-service
```

**Roughly:** the new pod is `Running` but `READY 0/1`, RESTARTS stays 0 (readiness never restarts), and the Service keeps
sending traffic only to the old pod.

**Now break liveness** to see the difference (restart behaviour):

```bash
kubectl -n cuesync patch deployment sync-service --type=json \
  -p='[{"op":"replace","path":"/spec/template/spec/containers/0/livenessProbe/httpGet/path","value":"/nope"}]'
kubectl -n cuesync get pods -w       # RESTARTS keeps climbing; events say "Liveness probe failed ... Container will be restarted"
kubectl apply -k infra/k8s/overlays/local      # restore
```

### Check yourself

1. Readiness fails: restart or not? Liveness fails: restart or not?
2. Why `startupProbe` when we already have `livenessProbe`?
3. What is the order SIGTERM / endpoint removal / preStop, and why the 5-second sleep?

<details><summary>Answers</summary>

1. Readiness: no restart, just removed from the Service. Liveness: yes, restart. 2. A slow boot would be killed by an impatient liveness probe; startup protects the boot phase so liveness can stay tight afterwards. 3. Endpoint removal and preStop begin together, then SIGTERM; the sleep gives load balancers time to stop routing to the pod so no request lands on a pod that is shutting down.
</details>

---

## Lesson 8 - Staying up: HPA, PodDisruptionBudget and topology spread

Three small objects, three different threats.

### HorizontalPodAutoscaler (HPA) - "load went up"

```yaml
kind: HorizontalPodAutoscaler
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: sync-service }
  minReplicas: 2
  maxReplicas: 6
  metrics:
    - type: Resource
      resource: { name: cpu, target: { type: Utilization, averageUtilization: 70 } }
```

Every ~15 s the HPA computes `desired = ceil(current × currentUtilization / 70)` and edits the Deployment's replica count.
It needs **metrics-server** (GKE has the equivalent built in; kind does not).

> **Gotcha you will actually meet.** The Deployment also hard-codes `replicas: 2` and the overlays set `replicas: N`.
> Every `kubectl apply` writes that number back, briefly fighting the HPA. The common fix is to **omit `replicas` from
> the Deployment** when an HPA owns the count. We kept it for readability; know the trade-off. Also, the *local* overlay
> sets replicas to 1 while the HPA says `minReplicas: 2`: the HPA (once it has metrics) raises it to 2.

### PodDisruptionBudget (PDB) - "someone is draining a node"

```yaml
kind: PodDisruptionBudget
spec:
  minAvailable: 1
  selector: { matchLabels: { app.kubernetes.io/name: sync-service } }
```

*Voluntary* disruptions (node drain for an upgrade, autoscaler scale-down) go through the **Eviction API**, which refuses to
evict a pod if that would leave fewer than `minAvailable` ready. It does **not** protect against crashes or hardware failure
(those are involuntary). Beware: `minAvailable` equal to `replicas` blocks drains forever.

### topologySpreadConstraints - "one machine died"

```yaml
topologySpreadConstraints:
  - maxSkew: 1
    topologyKey: kubernetes.io/hostname       # spread across nodes
    whenUnsatisfiable: ScheduleAnyway         # prefer spreading, never leave a pod Pending because of it
    labelSelector: { matchLabels: { app.kubernetes.io/name: sync-service } }
```

Without it the scheduler may put both replicas on one node, and "2 replicas" is really "1 point of failure".
(`sync-service` has it; `ranking-service` does not yet - a gap to fix in the capstone.)
In multi-zone clusters use `topology.kubernetes.io/zone` as the key too.

### Lab 8 - drain a node

**Goal:** see the PDB and the scheduler cooperate.

```bash
kubectl -n cuesync scale deployment/sync-service --replicas=2
kubectl -n cuesync get pods -o wide                                   # which node hosts which pod?
NODE=$(kubectl -n cuesync get pod -l app.kubernetes.io/name=sync-service -o jsonpath='{.items[0].spec.nodeName}')
kubectl cordon $NODE                    # mark unschedulable (existing pods stay)
kubectl get nodes                       # STATUS: Ready,SchedulingDisabled
kubectl drain $NODE --ignore-daemonsets --delete-emptydir-data       # evicts pods, respecting PDBs
kubectl -n cuesync get pods -o wide -w                              # pods reappear on the other worker
kubectl uncordon $NODE
```

**Roughly:** drain prints `evicting pod ...` lines, the pods are recreated on the other worker (with 3 nodes but a
control-plane that does not host workloads, you only have 2 workers - the cluster has little room, so pods may briefly
sit `Pending` until room exists).

**Break it on purpose - make the PDB block the drain:**

```bash
kubectl -n cuesync scale deployment/sync-service --replicas=1
kubectl -n cuesync get pdb                              # ALLOWED DISRUPTIONS: 0 for sync-service
kubectl drain $NODE --ignore-daemonsets --delete-emptydir-data --timeout=30s
# "Cannot evict pod as it would violate the pod's disruption budget." - retried until timeout
kubectl uncordon $NODE
```

(With 1 replica and `minAvailable: 1` there are no allowed disruptions. That is the PDB doing its job - and the reason
production runs at least 2.)

### Lab 9 - autoscale under load

```bash
# 1) metrics-server for kind:
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml
kubectl -n kube-system patch deployment metrics-server --type=json \
  -p='[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'   # kind's kubelet uses a self-signed cert
kubectl top nodes                         # works after ~1 minute
kubectl -n cuesync get hpa                # TARGETS: 3%/70% (it was <unknown> before metrics-server)

# 2) generate CPU load against ranking-service (request is only 50m, so little load is enough):
kubectl -n cuesync run load --image=busybox:1.36 --restart=Never --overrides='{"spec":{"securityContext":{"runAsNonRoot":true,"runAsUser":1000,"seccompProfile":{"type":"RuntimeDefault"}},"containers":[{"name":"load","image":"busybox:1.36","command":["sh","-c","while true; do wget -q -O- http://ranking-service/healthz >/dev/null; done"],"securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}}}]}}'
# (start 2-3 more with different names if one is not enough. If your kubectl rejects --overrides with a
#  container list, apply the same pod as YAML, like the "dbg" pod in Lab 4, with a `wget` loop as its command.)
kubectl -n cuesync get hpa -w             # TARGETS climbs above 70%, REPLICAS 2 -> 3 -> 4 (maxReplicas: 4)
kubectl -n cuesync delete pod load        # stop the load; replicas shrink after ~5 minutes (scale-down stabilisation)
```

**Roughly:** `healthz` is a very cheap endpoint; if CPU stays below the target, run several load pods. The HPA reacts within
about a minute to scale up, and waits ~5 minutes before scaling down (to avoid flapping). If `kubectl top` fails, check
`kubectl -n kube-system logs deploy/metrics-server`.

### Check yourself

1. Which object protects against (a) a traffic spike, (b) a node drain, (c) a node crashing?
2. Why can `minAvailable: 2` with `replicas: 2` be a trap?
3. HPA shows `<unknown>/70%`. First suspect?

<details><summary>Answers</summary>

1. (a) HPA, (b) PDB, (c) replicas>1 plus topologySpreadConstraints (PDB does not help with crashes). 2. No pod may ever be evicted, so node drains/upgrades hang forever. 3. metrics-server missing/unhealthy, or the container has no CPU *request*.
</details>

---

## Lesson 9 - Security inside the cluster

Defence in depth, layer by layer, all present in `infra/k8s/base`.

### 1. Pod Security Admission (the namespace gate)

```yaml
# namespace.yaml
labels:
  pod-security.kubernetes.io/enforce: restricted
```

The namespace **refuses** to create pods that violate the "restricted" profile (run as root, privilege escalation,
host paths, no seccomp profile, extra Linux capabilities...). That is why our debug pods needed a long `securityContext`.

### 2. securityContext (what each pod/container is allowed to be)

```yaml
# pod level
securityContext: { runAsNonRoot: true, runAsUser: 1000, seccompProfile: { type: RuntimeDefault } }
# container level
securityContext:
  allowPrivilegeEscalation: false      # no sudo/setuid tricks
  readOnlyRootFilesystem: true         # malware cannot write to the image filesystem
  capabilities: { drop: ["ALL"] }      # no special kernel powers (e.g. binding ports < 1024)
```

Note the app listens on **8080**, not 80: binding ports below 1024 needs a capability we dropped. The Service exposes 80
to callers and maps it to 8080.
`runAsUser` is `1000` for the Node image (`USER node`) and `65532` for distroless (`nonroot`).

### 3. ServiceAccount token off

```yaml
automountServiceAccountToken: false
```

By default every pod gets a token to call the Kubernetes API. Our apps never do, so we give them none: if a pod is
compromised, the attacker cannot use the API.

### 4. NetworkPolicy: default deny

Kubernetes is **open by default**: any pod can reach any pod. We flip that:

```yaml
# 1. deny all incoming traffic to every pod in the namespace
spec: { podSelector: {}, policyTypes: ["Ingress"] }
# 2. then allow only: from pods of this namespace, or from the "ingress" namespace, on TCP 8080
```

Policies are **additive**: the allowed traffic is the *union* of all policies that select a pod. There is no "deny" rule -
you deny by selecting a pod and not allowing something. NetworkPolicy is enforced by the **network plugin (CNI)**; if the CNI
does not support it, the objects are accepted and silently do nothing. (GKE: Dataplane V2 enforces it; Autopilot clusters use it - verify
with the Lab below on your own cluster.) The policy only restricts **ingress**; there is no egress policy yet.

### 5. RBAC

Who may do what to which objects. Test it with `kubectl auth can-i`:

```bash
kubectl auth can-i create pods -n cuesync                         # yes (you are cluster-admin on kind)
kubectl auth can-i get secrets -n cuesync --as=system:serviceaccount:cuesync:sync-service    # no
```

### Lab 10 - prove the namespace gate and the NetworkPolicy

**Part A - Pod Security Admission blocks a lazy pod**

```bash
kubectl -n cuesync run lazy --image=busybox:1.36 --restart=Never -- sleep 60
```

**Roughly:** `Error from server (Forbidden): pods "lazy" is forbidden: violates PodSecurity "restricted:latest": allowPrivilegeEscalation != false ... runAsNonRoot ... seccompProfile ...`.
(That is exactly why Lab 4 used a manifest with all the fields.)

**Part B - NetworkPolicy: inside the namespace OK, outside blocked**

```bash
# a pod in ANOTHER namespace (default has no PSA restrictions):
kubectl run outsider --rm -it --restart=Never --image=busybox:1.36 -- wget -qO- -T 3 http://ranking-service.cuesync/healthz
# the 'dbg' pod from Lab 4 lives INSIDE cuesync:
kubectl -n cuesync exec dbg -- wget -qO- -T 3 http://ranking-service/healthz
```

**Roughly:** `outsider` times out (`wget: download timed out`); `dbg` gets `{"status":"ok"}`.
**If `outsider` succeeds**, your cluster's network plugin is not enforcing NetworkPolicy (older kindnet). That is itself the lesson:
install Calico or Cilium in kind (or create the cluster with `disableDefaultCNI: true` and install one), then retry.

**Break it on purpose:** delete the allow policy and see that *everything* (even same-namespace traffic) is blocked, then restore it:

```bash
kubectl -n cuesync delete networkpolicy allow-http-from-ingress-and-namespace
kubectl -n cuesync exec dbg -- wget -qO- -T 3 http://ranking-service/healthz      # now blocked (if enforced)
kubectl apply -k infra/k8s/overlays/local
```

### Check yourself

1. Why is `readOnlyRootFilesystem: true` useful? What breaks if the app needs to write temp files?
2. Two NetworkPolicies select the same pod; one allows port 8080 from A, the other port 9090 from B. What is allowed?
3. A pod needs to call the Kubernetes API. What must you change?

<details><summary>Answers</summary>

1. An attacker (or a bug) cannot modify the container's filesystem. Apps that write temp files need an `emptyDir` volume mounted at that path. 2. Both (union): 8080 from A and 9090 from B. 3. Remove `automountServiceAccountToken: false` (or mount a token explicitly) and give its ServiceAccount a minimal Role via RBAC.
</details>

---

## Lesson 10 - Kustomize, the pipeline, and GKE Autopilot

### Kustomize: plain YAML, with overlays

No templating language: you keep a **base** (complete, valid manifests) and **overlays** that patch it per environment.

```
infra/k8s/
  base/                       # namespace, both services, network policies  (+ kustomization.yaml listing them)
  overlays/
    local/       images: sync-service:dev ; replicas: 1 ; secretGenerator (throw-away secret) ; imagePullPolicy patch
    staging/     images: <registry>/sync-service:<tag>
    production/  images + replicas 3/2 + HPA min/max patch
```

| Kustomize feature | Used for | Where |
|---|---|---|
| `resources:` | include the base | every overlay |
| `images:` | swap image name/tag without editing the Deployment | all overlays; the pipeline runs `kustomize edit set image` |
| `replicas:` | per-env replica counts | local (1), production (3 / 2) |
| `patches:` (JSON6902) | surgical edits | local `imagePullPolicy`, production HPA bounds |
| `secretGenerator:` | create a Secret from literals | **local only** |
| `namespace:` | stamp the namespace on everything | all |

Commands:

```bash
kubectl kustomize infra/k8s/overlays/production | less        # RENDER (does not touch the cluster) - always look first
kubectl diff -k infra/k8s/overlays/production                  # what WOULD change in the cluster
kubectl apply -k infra/k8s/overlays/production                 # apply
```

### How the pipeline uses it (`.github/workflows/_deploy-env.yml`)

1. Authenticate to Google Cloud with Workload Identity Federation (no stored key).
2. `terraform apply` (cluster, Cloudflare).
3. `get-gke-credentials` -> `kubectl` now points at `cuesync-<env>`.
4. `kustomize edit set image sync-service=<registry>/sync-service:<git sha> ...` - the **immutable git SHA** is the tag, never `latest`.
5. `kubectl apply -k overlays/<env>`, then `kubectl rollout status` per Deployment; on failure, `kubectl rollout undo` and fail the job.

### Lab 11 (optional, 15 min) - read what you will deploy

```bash
kubectl kustomize infra/k8s/overlays/local > /tmp/local.yaml
kubectl kustomize infra/k8s/overlays/production > /tmp/prod.yaml
diff /tmp/local.yaml /tmp/prod.yaml          # image names, replicas, HPA bounds, no generated Secret in prod
grep -n "kind: Secret" /tmp/prod.yaml        # none: production's cuesync-secrets must exist already
```

### GKE Autopilot - what changes for you

Autopilot = Google manages the nodes. You pay for **Pod resource requests** (not for nodes), nodes appear on demand, and
Google enforces best practices.

- **Requests are king**: Autopilot may *raise* your requests to its minimums and bills by them. Check current minimums in the GKE docs; our tiny
  `50m / 32Mi` for ranking-service may be rounded up.
- Some privileged features are forbidden (hostPath, privileged containers) - fine: we run `restricted`.
- Network policy is available (Autopilot clusters run on Dataplane V2) - verify with Lab 10 on the real cluster.
- Scale-up takes a minute or so while nodes are provisioned: new pods may sit `Pending` briefly. Plan `maxSurge` and HPA accordingly.
- You cannot SSH to nodes or run DaemonSets freely. Debug with `kubectl debug` and logs.
- Autopilot is regional by default: use `topology.kubernetes.io/zone` spread for real zone-level resilience.

### Check yourself

1. Why is the image tag the git SHA rather than `latest`?
2. Which `kubectl` command shows what an apply would change without applying it?
3. On Autopilot, what do you pay for?

<details><summary>Answers</summary>

1. Immutable and traceable: you know exactly which code runs, and `latest` can change underneath a restart/reschedule. 2. `kubectl diff -k <dir>`. 3. The CPU/memory/storage *requested* by running Pods.
</details>

---

## Lesson 11 - Troubleshooting playbook

Always start the same way:

```bash
kubectl -n cuesync get pods -o wide                         # status, restarts, node
kubectl -n cuesync describe pod <pod>                       # READ THE EVENTS AT THE BOTTOM
kubectl -n cuesync get events --sort-by=.lastTimestamp | tail -30
kubectl -n cuesync logs <pod> [-c container]                # current container
kubectl -n cuesync logs <pod> --previous                    # the container that just crashed
```

| Symptom (`STATUS`) | Meaning | Look at | Typical cause -> fix |
|---|---|---|---|
| `Pending` | Not scheduled | `describe pod` -> Events: `FailedScheduling` | Not enough CPU/memory on any node, unsatisfied selectors/taints, unbound PVC -> lower requests, add capacity |
| `ContainerCreating` (long) | Pulling image / mounting | Events | Slow registry, missing volume |
| `ErrImagePull` / `ImagePullBackOff` | Cannot fetch the image | Events: the exact registry error | Typo in tag, image not pushed, missing registry permission, **on kind: image not `kind load`ed** |
| `CreateContainerConfigError` | Bad config | Events | Missing Secret/ConfigMap or key (Lab 5) |
| `CrashLoopBackOff` | Container starts then exits, repeatedly | `logs --previous`, `describe` -> Last State + exit code | App error, missing env var (our fail-fast), bad command; exit 137 = OOMKilled (Lab 6) |
| `OOMKilled` (Last State) | Memory limit exceeded | `describe` | Raise limit or fix leak |
| `Running` but `0/1` Ready | Readiness failing | `describe` -> "Readiness probe failed" | Wrong path/port, dependency down (Lab 7) |
| `Running 1/1` but requests fail | Service wiring | `get endpointslices`, labels, ports | Selector typo (Lab 4), wrong `targetPort`, NetworkPolicy (Lab 10) |
| `Terminating` (stuck) | Waiting for shutdown/finalizer | `describe` | App ignores SIGTERM; or `kubectl delete pod --grace-period=0 --force` as a last resort |
| `Evicted` | Node out of memory/disk | `describe` | Set proper requests/limits |

**Decision tree for "my request fails":**
1. Are pods `Ready`? (`get pods`) -> no: probes/logs. yes -> 2.
2. Does the Service have endpoints? (`get endpointslices -l kubernetes.io/service-name=X`) -> no: labels/selector/readiness. yes -> 3.
3. Does it work from inside the cluster? (`exec dbg -- wget ...`, or `kubectl port-forward`) -> no: app bug / NetworkPolicy. yes -> the problem is *outside* (Ingress, edge Worker, DNS, WAF).

**Handy extras**

```bash
kubectl -n cuesync rollout status|history|undo deployment/X     # deployment lifecycle
kubectl -n cuesync rollout undo deployment/X --to-revision=2
kubectl -n cuesync top pods                                      # needs metrics-server
kubectl -n cuesync exec -it deploy/sync-service -- sh            # shell (node image only; distroless has none)
kubectl -n cuesync debug -it pod/ranking-service-xxx --image=busybox:1.36 --target=ranking-service    # ephemeral debug container for shell-less images
kubectl -n cuesync port-forward svc/X 8081:80                    # tunnel from your laptop
kubectl auth can-i <verb> <resource> -n cuesync --as=<user>      # RBAC test
kubectl -n cuesync get pod X -o yaml                             # the full object (check .status and .spec.nodeName)
kubectl api-resources && kubectl explain deployment.spec.strategy.rollingUpdate   # built-in documentation!
```

### Lab 12 - the broken cluster game (self-test)

Ask a friend (or future you) to break something with one of the `patch` commands above without telling you which.
Find it using only `get`, `describe`, `logs`, `events`. Time yourself; aim for under 3 minutes each.

### Check yourself

1. `CrashLoopBackOff` - which command shows *why* the last run died? 2. A Deployment rolled out fine but the site is down - what are the first three checks? 3. How do you get a shell in a distroless container?

<details><summary>Answers</summary>

1. `kubectl logs <pod> --previous` plus `describe pod` (exit code, Last State). 2. Pods Ready? Service endpoints? Request from inside the cluster works? (decision tree above). 3. `kubectl debug` with an ephemeral container (`--target` the app container).
</details>

---

## Cheat-sheet

```bash
# context & discovery
kubectl config get-contexts; kubectl config use-context kind-cuesync
kubectl get nodes|ns|all -A ; kubectl get pods -n cuesync -o wide --show-labels -l app.kubernetes.io/part-of=cuesync
kubectl explain pod.spec.containers.resources        # docs in your terminal
# apply / inspect
kubectl kustomize <dir> ; kubectl diff -k <dir> ; kubectl apply -k <dir> ; kubectl delete -k <dir>
kubectl get <kind> <name> -o yaml ; kubectl get <kind> <name> -o jsonpath='{.status.qosClass}'
kubectl describe <kind> <name> ; kubectl get events --sort-by=.lastTimestamp
# run / debug
kubectl logs [-f] [--previous] <pod> ; kubectl exec -it <pod> -- sh ; kubectl port-forward svc/X 8081:80
kubectl run ... ; kubectl debug ... ; kubectl cp <pod>:/path ./local ; kubectl top pods
# change safely
kubectl scale deploy/X --replicas=N ; kubectl rollout restart|status|history|undo deploy/X
kubectl cordon|drain|uncordon <node>
# security
kubectl auth can-i <verb> <res> --as=...
```

Shortcuts: `po`, `deploy`, `svc`, `hpa`, `pdb`, `ns`, `netpol`, `sa`; `alias k=kubectl`; `-n cuesync` can be set with
`kubectl config set-context --current --namespace=cuesync`.

## Glossary

- **Cluster / node / control plane** - the whole system / one machine / the brain (API server, etcd, scheduler, controllers).
- **Pod** - smallest deployable unit; containers sharing network and storage. **Container** - a running image.
- **ReplicaSet** - keeps N identical pods alive. **Deployment** - manages ReplicaSets to do rolling updates and rollbacks.
- **Service** - stable name/IP load-balancing across matching Ready pods. **Endpoints/EndpointSlice** - the live list of those pod IPs.
- **Label / selector** - key-value tags on objects / queries that pick objects by tags. The glue of Kubernetes.
- **Namespace** - a virtual partition of the cluster (names, quotas, policies, RBAC).
- **ConfigMap / Secret** - config / sensitive config (base64, not encrypted).
- **Probe** - startup / liveness / readiness health check run by the kubelet.
- **Requests / limits** - reserved resources / hard ceilings. **QoS** - Guaranteed / Burstable / BestEffort.
- **HPA** - autoscaler for replica counts. **PDB** - limit on voluntary disruptions. **Topology spread** - spread pods across nodes/zones.
- **Pod Security Admission** - namespace-level admission control of pod security. **securityContext** - per-pod/container security settings.
- **NetworkPolicy** - firewall rules between pods (needs a CNI that enforces them). **CNI** - the cluster's network plugin.
- **ServiceAccount / RBAC** - identity for pods / permissions model.
- **Kustomize** - patch-based manifest customisation (base + overlays). **Helm** - the templating alternative.
- **kind** - Kubernetes IN Docker; nodes are containers. **GKE Autopilot** - Google-managed nodes, pay per pod request.
- **Eviction / drain / cordon** - remove pods from a node / evict everything gracefully / stop new scheduling there.
- **CrashLoopBackOff / ImagePullBackOff** - restart / pull retries with exponentially growing delay.
- **Reconciliation** - the endless loop that moves actual state toward desired state.

## Study pointers: CKAD and CKA

- **CKAD** (Certified Kubernetes Application Developer) matches Lessons 3-9 closely: Deployments, probes, config, security
  contexts, NetworkPolicy, Services. Hands-on, 2 hours, in a terminal. Practise with `kubectl run/create ... --dry-run=client -o yaml`
  to generate YAML fast, and learn to read `kubectl explain`.
- **CKA** (Administrator) adds cluster internals: etcd backup, kubeadm upgrades, scheduling, RBAC, troubleshooting nodes - Lesson 2 is your starting point.
- Practice: [killer.sh](https://killer.sh) simulators, the free [Kubernetes docs](https://kubernetes.io/docs/) (allowed during the exam),
  and Kelsey Hightower's "Kubernetes the Hard Way" once you are curious about the control plane.
- Suggested path for your career goal (remote DevOps): finish this course -> CKAD -> use this repo to demonstrate it on LinkedIn.

---

## Capstone - add a service to the base with every production field

You will add `venue-service` (pretend it is a Go service like `ranking-service`, listening on 8080 with `/healthz` and `/readyz`).

1. Copy `infra/k8s/base/ranking-service.yaml` to `venue-service.yaml`. Replace every `ranking-service` with `venue-service`.
2. Add `venue-service.yaml` to `resources:` in `infra/k8s/base/kustomization.yaml`.
3. Add the image to all three overlays (`images:`) and to `replicas:` where relevant; add it to the pipeline's `kustomize edit set image` and `rollout status` loop in `_deploy-env.yml` (and the build matrix in `deploy.yml`).
4. **Add the missing hardening that ranking-service lacks** (compare with sync-service): `topologySpreadConstraints`.
5. Decide and write down: requests/limits, why no CPU limit, `minAvailable`, HPA bounds.
6. Run `kubectl kustomize infra/k8s/overlays/local` and read the output. Then `./scripts/kind-up.sh`-style deploy and run Lab 4, 7, 8 against your new service.
7. Checklist - your manifest is "production grade" when it has **all** of: ServiceAccount with token off, `runAsNonRoot`, `seccompProfile: RuntimeDefault`, `allowPrivilegeEscalation: false`, `readOnlyRootFilesystem`, `drop: ALL`, requests + memory limit, startup + liveness + readiness probes, `preStop` sleep, `RollingUpdate` with `maxUnavailable: 0`, a Service with a named port, HPA, PDB, topology spread, a NetworkPolicy that covers it, secrets only via `secretKeyRef`, and an immutable image tag from the pipeline.
8. Stretch: write an `Ingress` (or Gateway API `HTTPRoute`) for the edge Worker to reach `sync-service`, and explain which layer would authenticate the caller.

When you can do the capstone without looking at the solutions, you can put "Kubernetes (GKE)" on your CV and defend it in an interview.

Next: [`02-stack-primers.md`](02-stack-primers.md) for the rest of the stack (Cloudflare, Terraform, GitHub Actions, PostgreSQL RLS, offline-first, Go).
