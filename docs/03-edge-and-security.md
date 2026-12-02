# 03 - The edge, authentication and security

**Read this if** you need the security design of the cloud door, including holes that are still open. The laptop click-path is in [`00-start-here.md`](00-start-here.md).

**In plain words.** Traffic is meant to be judged before it reaches the app servers. The Worker code that exists today checks a signed login token (a JWT), deletes identity headers a browser might invent, and adds a shared secret so the services can tell the call came through the Worker. A per-address limit in the Worker answers `429` when one IP sends too much. Cloudflare firewall rules are written in Terraform and have not been applied to a real account. Section 10 is the list of gaps that are still open. One of them: on check-in, the client can still supply its own queue entry. Do not read this page as "everything is locked down."

The hall app on your laptop is a separate layer. It stores the demo in the browser. It keeps a FECABI link only when it is `https` on `fecabi.org` or `www.fecabi.org`, and it strips HTML to text. A production build of `apps/web` adds a Content-Security-Policy. Those facts do not close the gaps in section 10.

Code: `apps/edge-gateway/src/{router,auth,queue-room,index}.ts`, `apps/edge-gateway/wrangler.toml`,
`infra/terraform/modules/cloudflare/main.tf` - Tests: `apps/edge-gateway/test/router.test.ts`

> Status legend used in this document: **[built]** = code exists and is unit-tested, **[config]** = written as configuration but
> never applied to a real Cloudflare account, **[gap]** = known hole, listed again in section 10.

## 1. Why an "edge" at all?

Without an edge, every request - good, bad, or hostile - travels to your cluster in Europe, wakes up a pod, and costs CPU.
With an edge, a request is judged in a Cloudflare data center **near the user** (Douala, Paris, Lagos...) and bad traffic is
dropped there. Three benefits, in the order they matter for CueSync:

| Benefit | Concrete effect here |
|---|---|
| **Cheap rejection** | A bot flood, a request without a token, a malformed method: stopped before reaching GKE. |
| **One place for identity** | The JWT is verified once, at the edge. The services receive *already verified* identity headers. |
| **Latency + realtime** | The live queue (WebSockets) runs in a Durable Object next to the players, not in a pod 5 000 km away. |

## 2. The journey of one request

```mermaid
sequenceDiagram
  autonumber
  participant P as Phone (PWA)
  participant CF as Cloudflare network<br/>(DDoS, WAF, bot, rate-limit rules)
  participant AC as Cloudflare Access<br/>(staff routes only)
  participant W as Worker edge-gateway
  participant DO as Durable Object QueueRoom
  participant K as GKE: sync-service / ranking-service

  P->>CF: HTTPS request (TLS 1.3)
  CF->>CF: L3/L4 DDoS filter, WAF custom rules, bot score, rate-limit rule
  alt /v1/admin/*
    CF->>AC: must present Access login (SSO / mTLS device cert)
    AC-->>W: request + Cf-Access-Jwt-Assertion header
  end
  CF->>W: request
  W->>W: 1. Workers rate limiter (per IP)
  alt GET /v1/public/*
    W->>K: proxy WITHOUT identity, cached 30 s at the edge
  else everything else
    W->>W: 2. extract token, 3. verify JWT (signature, iss, aud, exp)
    alt path is /v1/venues/:id/live
      W->>DO: forward (idFromName("tenant:venue"))
      DO-->>P: WebSocket upgrade, then live snapshots
    else normal API call
      W->>W: 4. DELETE client identity headers, ADD verified ones + origin secret
      W->>K: proxy
      K->>K: 5. check origin secret, read x-tenant-id / x-user-id
      K-->>P: response (back through the Worker)
    end
  end
```

The numbered steps 1-5 are exactly the numbered comments inside `route()` in `router.ts`. Read the function top to bottom
with this diagram next to it; it is only ~60 lines.

### The layers, outermost first

| Layer | What it does | Defined in | Status |
|---|---|---|---|
| Cloudflare DDoS protection | Absorbs floods automatically, always on, nothing to configure | (built into the network, proxied DNS record) | [config] |
| DNS record with `proxied = true` | Forces traffic through Cloudflare. Without the orange cloud, none of the rest applies. | `modules/cloudflare` `cloudflare_record.api` | [config] |
| WAF custom rules | Block weird HTTP methods; challenge low-score bots on POST | `cloudflare_ruleset.waf_custom` | [config] - see note |
| Rate-limit rule (Cloudflare) | 300 requests / 60 s per (data center, IP), then block 60 s | `cloudflare_ruleset.rate_limit` | [config] - see note |
| Cloudflare Access | Staff-only routes require SSO login or a device certificate (mTLS) | not in Terraform yet | [gap] |
| Worker rate limiter | 120 requests / 60 s per IP, answers `429` | `wrangler.toml` `[[unsafe.bindings]]` + `router.ts:46` | [built] |
| JWT verification | Signature + issuer + audience + expiry | `auth.ts` | [built] |
| Trust-boundary header rewrite | Delete forged identity headers, add real ones | `router.ts` `buildUpstreamRequest` | [built] |
| Origin secret | Shows the cluster that the call came through the Worker | `router.ts` + `sync-service/src/app.ts` | [built] |

> **Plan-dependent features.** `cf.bot_management.score` (WAF rule 2) needs the *Bot Management* add-on, which is an Enterprise
> feature; on a Free/Pro zone the Terraform apply will be refused or the rule will never match. Likewise, rate-limit rules on
> the Free plan only allow a 10-second period. Check the plan before relying on either rule. The Worker-level rate limiter and
> the JWT check work on every plan, which is why they exist as a second layer.

## 3. JWT verification, step by step (`auth.ts`)

A JWT is three base64 parts: `header.payload.signature`. The header names the algorithm and the key id (`kid`); the payload has
the claims (`sub`, `iss`, `aud`, `exp`, plus our `tenant_id` and `roles`); the signature proves that the issuer (your identity
provider) created it and that nobody changed a byte.

```ts
// auth.ts - the whole security decision
const { payload } = await jwtVerify(token, keyResolver ?? cachedJwks, {
  issuer: env.JWT_ISSUER,
  audience: env.JWT_AUDIENCE,
  algorithms: ['RS256', 'EdDSA'],
  clockTolerance: 5,
});
if (typeof payload.tenant_id !== 'string' || !Array.isArray(payload.roles)) return null;
```

| Step | Check | What breaks without it |
|---|---|---|
| 1 | **Where the token comes from** (`extractToken`): `Authorization: Bearer ...`; for the WebSocket route only, `?access_token=` | Tokens in URLs for normal routes would end up in logs and browser history (section 7) |
| 2 | **`algorithms` allow-list** `['RS256','EdDSA']` | The classic *`alg: none`* attack: an attacker writes a token that says "no signature needed". Also blocks "algorithm confusion" (asking an RS256 verifier to treat the public key as an HMAC secret) |
| 3 | **Signature** against the issuer's public keys, fetched from `JWKS_URL` (a JSON list of public keys identified by `kid`) | Anyone could mint tokens |
| 4 | **`iss`** equals `JWT_ISSUER` | A token from *another* tenant's or another product's identity provider would be accepted |
| 5 | **`aud`** equals `JWT_AUDIENCE` (`cuesync-api`) | A token issued for a different API of the same provider could be replayed against ours (the "confused deputy" problem) |
| 6 | **`exp`** not in the past (`clockTolerance: 5` seconds for clock drift) | A stolen token would work forever. Keep access tokens short (5-15 min) and refresh them |
| 7 | **Shape check**: `tenant_id` is a string, `roles` is an array | A valid token lacking our custom claims would crash or, worse, be treated as "no tenant = all tenants" |
| 8 | **Any failure returns `null`** and the Worker answers a generic `401 {"error":"unauthenticated"}` | Telling the client *why* (expired? wrong audience?) helps attackers probe |

### JWKS caching

`createRemoteJWKSet(new URL(env.JWKS_URL), { cooldownDuration: 30_000 })` is stored in a module-level variable
(`cachedJwks`). A Worker *isolate* is reused for many requests, so the key set is fetched once and kept in memory. When a token
arrives with an unknown `kid` (the provider rotated its keys) `jose` re-fetches, but at most once every 30 s (the cooldown), so
a flood of garbage tokens cannot turn your identity provider into a victim of your own Worker.

Trade-off: after a key rotation, tokens signed with the new key are rejected for up to 30 s on an isolate that cached the old
set. Providers publish the new key *before* using it, which hides the problem in practice.

## 4. The trust boundary and forged headers

The services do not verify JWTs. They believe two headers: `x-tenant-id` and `x-user-id`. That is only safe if **no client can
ever set those headers**. `buildUpstreamRequest` guarantees it:

```ts
const IDENTITY_HEADERS = ['x-user-id', 'x-tenant-id', 'x-roles', 'x-origin-secret'];
// ...
for (const h of IDENTITY_HEADERS) upstream.headers.delete(h);      // 1. delete what the client sent
upstream.headers.set('x-origin-secret', env.ORIGIN_SHARED_SECRET); // 2. add the shared secret
if (claims) { upstream.headers.set('x-tenant-id', claims.tenant_id); /* ... */ }  // 3. add verified identity
```

```
            UNTRUSTED                    |        TRUSTED
  phone / attacker / curl                |   Worker  ->  sync-service, ranking-service
                                         |
  x-tenant-id: <anything>  ---->  deleted by the Worker
                                         |   x-tenant-id: <from the verified JWT>
```

Order matters: **delete first, then add**. If you only added, a client sending two copies of a header could have its copy win.
The unit tests in `router.test.ts` check exactly this (a forged `x-tenant-id` never reaches the origin).

### Second lock: the origin secret

What if someone bypasses the Worker and calls the cluster IP directly? The services require `x-origin-secret` to equal
`ORIGIN_SHARED_SECRET` (`sync-service/src/app.ts:30`) for every `/v1/*` route, otherwise `401 bad_origin`. The secret exists in
two places that must always match: the Cloudflare Worker secret and the Kubernetes Secret `cuesync-secrets`
(rotation procedure: `docs/runbooks/rotate-origin-secret.md`).

`server.ts` refuses to boot in production without the secret (fail fast). Two weaknesses, both small:

- The comparison `!==` is not constant-time. A constant-time compare (`crypto.timingSafeEqual`) removes a theoretical timing leak.
- Outside production, an unset secret silently disables the check (fine for tests, dangerous if `NODE_ENV` is ever wrong).

### Third lock (production): make the origin unreachable except from Cloudflare

A shared secret is a *password*. A stronger lock is a *certificate*: **Authenticated Origin Pulls** (AOP) makes Cloudflare present a
client certificate when it connects to your origin, and your ingress rejects TLS connections without it (mTLS). Alternatives:
Cloudflare Tunnel (the cluster dials *out* to Cloudflare, so it has no public IP at all - the strongest and often simplest option),
or firewall rules allowing only Cloudflare's published IP ranges. **None of these is configured in the repository yet [gap]**:
there is no Ingress manifest and Terraform does not enable AOP.

## 5. Cloudflare Access for staff (`/v1/admin/*`)

Access puts a login screen (SSO, one-time PIN) and/or a device-certificate requirement in front of a hostname or path, and adds a
signed header `Cf-Access-Jwt-Assertion` to requests that passed. The Worker then requires **both**: a staff role in our JWT
*and* the Access header (`router.ts`, step 4). Two independent proofs: "this person has the right role" and "this request came
through the corporate gate".

The Worker verifies the Access JWT (`verifyAccessJwt` in `auth.ts`): RS256 only, issuer
`https://<ACCESS_TEAM_DOMAIN>.cloudflareaccess.com`, audience `ACCESS_AUD`, and a non-empty subject. A client who sends
`Cf-Access-Jwt-Assertion: x` is rejected. If those two settings are missing, `/v1/admin/*` fails closed (403) rather than
trusting a header that happens to be present. Set them in the Worker vars before staff routes are used. The Access
*application* in Cloudflare still has to cover the path; the signature check does not create that application for you.

## 6. The Durable Object: lifecycle of a live queue

A Durable Object (DO) is a Worker with a **name** and **private storage**. Cloudflare guarantees that for a given name only one instance
runs worldwide. We name it `"{tenant_id}:{venueId}"` (`router.ts:72`), so every phone and TV of one venue talks to the very same object.

```
   first connection            more connections             idle (nobody connected)
   ┌──────────────┐           ┌──────────────┐             ┌──────────────────┐
   │ DO created   │──────────▶│ same DO      │────────────▶│ HIBERNATES       │
   │ fetch() →    │           │ webSocket    │  no msgs    │ memory dropped,  │
   │ accept socket│           │ Message()    │  for a bit  │ sockets kept by  │
   │ set alarm    │           │ broadcast()  │             │ Cloudflare, $0   │
   └──────────────┘           └──────────────┘             └────────┬─────────┘
          ▲                                                         │ message arrives
          │                      alarm() every 15 s                 ▼  or alarm fires
          └──────── (only while a socket is connected) ──── DO wakes, constructor runs again,
                                                            state is read back from storage
```

| Concept | In the code | Why it matters |
|---|---|---|
| **Single-threaded** | Messages are processed one at a time per object | Two staff pressing "start" at the same instant are serialized: no locks, no double-booked table |
| **Storage** | `this.state.storage.put('entries', next)` | Survives hibernation and restarts. In-memory fields would be lost when the object sleeps - that is why the class has no instance fields besides `state` |
| **WebSocket Hibernation** | `this.state.acceptWebSocket(server)` (not `server.accept()`) | The connection stays open while the object is evicted from memory, so 200 idle venue TVs cost almost nothing |
| **Attachments** | `server.serializeAttachment({ roles })` / `deserializeAttachment()` | Remembers per-connection data (the caller's roles) across hibernation |
| **Alarm** | `setAlarm(Date.now() + 15_000)` and `async alarm()` | A timer that wakes the object: expire no-shows, finish sessions, notify the next player - even with zero clients if the alarm was armed |
| **Alarm re-arming** | `alarm()` re-arms only `if (getWebSockets().length > 0)`; `fetch()` re-arms if none is set | No connected screen means no ticking; the next connection restarts it. Consequence: a no-show is only expired when *someone* is connected |

State transitions are a **pure function** `applyCommand(entries, command, now)` (bottom of `queue-room.ts`), so the rules can be
unit-tested without Cloudflare. Commands are `checkin`, `start`, `finish`, `no_show`; everything except `checkin` needs a staff role.

### What the DO does NOT do yet [gap]

1. **It never tells PostgreSQL.** `queue-room.ts:77` is a literal `// TODO: forward command to ticket-service`. Until it does, the
   live queue and the durable truth can disagree, and a DO that is deleted loses the queue (see `docs/runbooks/stuck-queue-room.md`).
2. **Its configuration is never written.** `config()` reads `storage.get('config')` but nothing stores it, so every venue runs with
   `DEFAULT_CONFIG` (`tableIds: ['t1','t2']`). There is no admin endpoint to set tables, frame length or no-show grace.
3. **Commands are not schema-validated.** `JSON.parse(...) as Command` (`queue-room.ts:57`) is a cast, not a check.
4. **A player controls their own queue entry.** The `checkin` command carries a whole `QueueEntry` supplied by the client
   (`queue-room.ts:126`): `playerId`, `ticket`, `priority`. Only `status` and `joinedAt` are overwritten. A malicious player could
   send `priority: 99` or a 10 000-minute ticket. The DO must instead build the entry from **server-verified facts** (the JWT `sub`
   and the ticket looked up in PostgreSQL).
5. **`freeTable` assigns the same table to several players and ignores freed tables** (`queue-room.ts:88` and `:118`): it is computed
   from the *old* entry list, in which a just-finished or just-expired player still "holds" the table, and it is not updated between
   two players notified in the same sweep. Result: a notified player may get no table (`tableId: undefined`, so `projectQueue` gives
   them no position) or two players get the same table. `sweepTimeouts` should return `{entryId, tableId}` assignments instead.
6. **Role lists disagree.** The edge treats `venue_admin | organizer | platform_admin` as staff (`auth.ts:53`), the DO treats
   `venue_staff | venue_admin | platform_admin` as staff (`queue-room.ts:53`). A `venue_staff` member can run the queue but not the admin
   portal (probably intended), while an `organizer` can reach admin routes but not run a queue (also plausible) - but it should be
   one decision written once in `@cuesync/contracts`.
7. **Any logged-in user can create a DO for any venue id.** The name is tenant-scoped (good: no cross-tenant access) but the venue
   id is not checked against the database, so a user can spin up empty objects at will.

## 7. WebSocket tokens in the query string: a conscious trade-off

Browsers' `WebSocket` constructor cannot set an `Authorization` header. Options:

| Option | Pros | Cons |
|---|---|---|
| `?access_token=...` (what we do) | Simple, works everywhere | The token may be written to access logs, proxies, `Referer` |
| Subprotocol trick (`new WebSocket(url, ['bearer', token])`) | Not in the URL | Hacky; logged by some proxies too |
| Ticket exchange: `POST /v1/ws-ticket` returns a 30-second single-use random ticket; the socket uses that | Best | One more endpoint + a store for tickets |

Mitigations in place: the query-string token is accepted **only** for the `/live` route (`router.ts:57`, the `tokenFromQuery && !live` test);
Cloudflare log redaction can strip the parameter; access tokens are short-lived. Upgrade path: the ticket exchange.

## 8. Threat model (STRIDE)

STRIDE = Spoofing, Tampering, Repudiation, Information disclosure, Denial of service, Elevation of privilege.

| # | Threat | Category | Mitigation | Residual risk |
|---|---|---|---|---|
| 1 | Forge a JWT / use `alg:none` | S | Signature + algorithm allow-list + iss/aud/exp | Compromise of the identity provider's private key |
| 2 | Send `x-tenant-id: victim` to read another venue chain | S/E | Edge deletes identity headers; origin secret; RLS in PostgreSQL | None known (RLS: `docs/06`) |
| 3 | Call the cluster directly, skipping the edge | S | Origin secret on `/v1/*`; production: AOP/Tunnel, no public IP | AOP/Tunnel not configured yet [gap]; secret not constant-time |
| 4 | Replay a captured sync batch | T | Idempotency keys: replay returns `duplicate` with no side effect | None for the same tenant |
| 5 | Edit another player's ticket in a sync item | T/E | Payload validated by zod; `applyMutation` must check the ticket belongs to `userId` | Default `applyMutation` accepts everything [gap]: skeleton |
| 6 | Player gives themselves priority / a big ticket on check-in | T/E | **None yet** | Open [gap] (section 6, item 4) |
| 7 | Staff denies having ended a session | R | Not covered: need an audit log (who, what, when) written to PostgreSQL | Open |
| 8 | Token leaks through URL logs | I | Query token only for `/live`; short expiry; redact logs | Medium until ticket exchange |
| 9 | Another tenant reads venue data | I | RLS `tenant_isolation` policy + tenant-scoped DO names | Cross-tenant foreign keys possible (docs/06 section 3) |
| 10 | Bot flood on `/v1/sync/batch` | D | Cloudflare DDoS/WAF/rate rules + Worker limiter + HPA | **Mobile carriers share IPs (CGNAT)**: per-IP limits can throttle a whole neighbourhood. After auth, rate-limit by `sub` instead |
| 11 | Giant request body | D | `bodyLimit: 256 * 1024`, batch max 100 items (zod) | Fine |
| 12 | One tenant starves the cluster | D | Resource requests/limits, HPA, (roadmap) per-tenant quotas | Noisy-neighbour not modelled |
| 13 | Normal user calls `/v1/admin/*` | E | Staff role + Access header | Access header not verified [gap] |
| 14 | Compromised container escapes | E | Pod Security `restricted`, non-root, read-only filesystem, all capabilities dropped, no service-account token, NetworkPolicy default-deny | Standard container risk |

## 9. Things to try (learning exercises)

1. In `router.test.ts` find the forged-header test. Change `IDENTITY_HEADERS` to remove `'x-tenant-id'` and watch it fail.
2. Write a test that sends `?access_token=` to `/v1/sync/batch` and asserts `401` - then delete the `&& !live` condition and see it fail.
3. Run `wrangler dev` (needs a free Cloudflare account) and connect with `wscat -c "ws://localhost:8787/v1/venues/v1/live?access_token=..."`.
4. Fix gap 4: change `Command['checkin']` to `{ cmd: 'checkin', ticketId: string }`, build the entry inside the DO from `claims.sub`
   (forward it as `x-user-id`, as `router.ts` already does) and add a zod schema for all commands.
5. Fix gap 5: make `sweepTimeouts` return assignments and add a test with two free tables and two waiting players.

## 10. Known gaps - summary

| # | Gap | Where |
|---|---|---|
| 1 | Cloudflare Access JWT presence-checked, not verified | `router.ts` step 4 |
| 2 | DO does not forward commands to ticket-service | `queue-room.ts:77` |
| 3 | DO config never written; no admin endpoint | `queue-room.ts` `config()` |
| 4 | Client-supplied `QueueEntry` on check-in | `queue-room.ts:126` |
| 5 | No schema validation of WebSocket commands | `queue-room.ts:57` |
| 6 | `freeTable` bug (stale list, duplicate table) | `queue-room.ts:88,118` |
| 7 | Staff-role lists differ between edge and DO | `auth.ts:53` vs `queue-room.ts:53` |
| 8 | No Ingress, no Authenticated Origin Pulls / Tunnel | `infra/k8s`, `infra/terraform` |
| 9 | Access application and bot/rate rules not fully in Terraform; some need paid plans | `modules/cloudflare` |
| 10 | Non-constant-time secret compare; check skipped if secret unset outside production | `sync-service/src/app.ts:30` |
| 11 | Per-IP rate limiting hurts users behind carrier NAT | `router.ts:46` |
