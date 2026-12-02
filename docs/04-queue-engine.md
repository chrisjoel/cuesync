# 04 - The queue engine, with a worked example

**Read this if** you want the rules that decide who plays next on a live queue. That engine is not the Tableau screen. Tableau is the bracket the player watches. See [`00-start-here.md`](00-start-here.md).

Code: `packages/queue-engine/src/index.ts` - Tests: `packages/queue-engine/test/queue-engine.test.ts`

The queue engine answers two questions for a venue:

1. **`projectQueue`** - *"If nothing unexpected happens, when will each person play, and for how long?"* (what the phone and the TV display)
2. **`sweepTimeouts`** - *"Right now, who has run out of time, who did not show up, and who should be told 'your table is ready'?"* (what the timer acts on)

## 1. Why these are pure functions

```ts
projectQueue(entries, cfg, now)   // returns numbers, touches nothing
sweepTimeouts(entries, cfg, now)  // returns *what should change*, changes nothing
```

No `Date.now()`, no database, no network, no mutation. `now` is a parameter. Consequences:

| Property | Benefit |
|---|---|
| **Deterministic** | Same input, same output. A bug report can be a JSON blob you replay. |
| **Testable without mocks** | A test passes `NOW = 1_000_000_000` and checks numbers. No fake timers, no Cloudflare. |
| **Reusable** | The Durable Object (live), the services (durable) and the PWA (offline estimate) can run *the same code* from `@cuesync/queue-engine`. |
| **Safe to call often** | Calling `projectQueue` on every broadcast has no side effects. |

The "impure shell" is the Durable Object: it reads storage, calls the pure function, **applies** the transitions the function returned
(`status: 'expired'`...), persists them, and broadcasts. That split is the "pure logic, impure shell" idea from `docs/00`.

## 2. The data

```ts
Ticket        { kind: 'time' | 'frames', purchased, consumed }   // minutes or frames
QueueEntry    { id, playerId, ticket, status, joinedAt, priority, notifiedAt?, startedAt?, tableId? }
QueueConfig   { tableIds[], avgFrameMs, changeoverMs, noShowGraceMs, maxRemainingMs? }
status        waiting -> notified -> playing -> done        (or notified -> expired when nobody shows up)
```

Key helper: `ticketRemainingMs(ticket, cfg)` = `max(purchased - consumed, 0)` converted to ms
(`time`: x 60 000; `frames`: x `avgFrameMs`), capped by `maxRemainingMs`.

## 3. `projectQueue`: a simulation in three passes

Think of each table as a clock that says "free at time T". We walk the people in the order they will be served and put each on the
table that frees up first.

```
Pass 1  playing   -> a table is busy until now + (what is left on the ticket); then +changeover
Pass 2  notified  -> they hold a table; position 1, 2, ...  (they get the table they were told about)
Pass 3  waiting   -> sorted by priority (high first), then joinedAt (early first);
                     each takes the table with the smallest freeAt, and pushes it to  start + duration + changeover
```

Details worth knowing:

- **Time tickets** persist `consumed` only when a session *ends*, so for a player who is playing right now the engine subtracts the
  live elapsed time `now - startedAt`. **Frames tickets** do not: `consumed` is bumped explicitly after each frame, and the remaining
  frames are converted at `avgFrameMs` *without* subtracting time spent on the current frame. So a frames player's ETA is a
  per-frame estimate that "resets" every time a frame is recorded.
- **Positions** are 1-based across `notified` first, then `waiting`; playing/finished entries have `position: null`.
- The result array has **one projection per input entry, in input order**.

## 4. Worked example (hand-computed, then checked against the code)

Venue: 2 tables `t1`, `t2`; `avgFrameMs = 10 min`; `changeoverMs = 1 min`; `noShowGraceMs = 3 min`.
All times are **minutes relative to now (T = 0)**.

| Who | Status | Ticket | Other facts |
|---|---|---|---|
| **A** | playing on `t1` | time, 30 min bought, `consumed = 0` | started at T-10 |
| **B** | playing on `t2` | frames, 3 bought, 2 played | started at T-20 |
| **C** | waiting | time, 20 min | joined at T-8, priority 0 |
| **D** | waiting | frames, 2 | joined at T-2, **priority 1** |

### Pass 1 - playing

- A: remaining on ticket = 30 min, minus 10 min elapsed = **20 min**. Ends at **T+20**. `t1` is free at 20 + 1 changeover = **21**.
- B: frames: 3 - 2 = 1 frame x 10 min = **10 min**. Ends at **T+10**. `t2` is free at 10 + 1 = **11**.

### Pass 3 - waiting (pass 2 is empty)

Order: **D first** (priority 1 beats C, even though C joined earlier), then C.

- **D** (needs 2 frames = 20 min): earliest-free table is `t2` (11) vs `t1` (21) -> `t2`. Starts **11**, ends **31**. `t2` is free again at 31 + 1 = **32**.
- **C** (needs 20 min): `t1` (21) vs `t2` (32) -> `t1`. Starts **21**, ends **41**.

| Entry | position | etaStart | etaEnd | remaining | expiresAt |
|---|---|---|---|---|---|
| A | null | -10 | 20 | 20 | 20 |
| B | null | -20 | 10 | 10 | 10 |
| **D** | **1** | **11** | **31** | 20 | null |
| **C** | **2** | **21** | **41** | 20 | null |

> Verified: I ran the real `projectQueue` with these inputs (a throw-away script, not committed) and it printed exactly
> `A: end=20 rem=20`, `B: end=10 rem=10`, `D: pos=1 start=11 end=31`, `C: pos=2 start=21 end=41`.

### `sweepTimeouts` as time passes (same scenario)

| At | Event | `sweepTimeouts` returns | Why |
|---|---|---|---|
| T+0 | nothing special | `{expired:[], finished:[], toNotify:[]}` | Both tables are held by A and B |
| T+10 | B plays the last frame: `consumed = 3` | `finished: [B]`, `toNotify: [D]` | `framesUp` is true; `t2` is free; one free table -> the first in turn (D) is notified |

The caller (the DO's `alarm()`) now applies it: B -> `done`; D -> `notified`, `notifiedAt = 10`, `tableId = 't2'`.

| At | State | Result | Why |
|---|---|---|---|
| T+11 | D notified (grace until 13) | `projectQueue`: D `position 1, start 11, expiresAt 13`; C `position 2, start 21` | Notified players hold their table; C's estimate is unchanged |
| T+12 | D has not shown up | `{expired:[], toNotify:[]}` | `12 - 10 = 2 min` < 3 min grace: still inside it |
| T+13 | D has not shown up | `expired: [D]`, `toNotify: [C]` | `13 - 10 = 3 >= 3`. D forfeits the slot (**ticket NOT consumed**); `t2` is free again, so C is called early (at T+13 instead of T+21) |

All rows of both tables above were also produced by the real code in the same throw-away script.

That last row is the whole business value: **a no-show costs the venue at most 3 minutes, not a whole slot.**

## 5. `sweepTimeouts` in detail

```
for each entry:
   notified  and  now - notifiedAt >= noShowGraceMs                   -> expired
   playing, time ticket,  now - startedAt >= remaining on the ticket  -> finished
   playing, frames ticket, consumed >= purchased                      -> finished
held tables  = tables of playing/notified entries that are NOT in expired/finished
free tables  = all tables - held
toNotify     = the first (#free tables) waiting entries, in turn order (priority, then joinedAt)
```

It returns ids only. It does **not** say which table each notified player gets - the caller has to work it out, and the current
Durable Object does it wrongly (`docs/03` section 6, item 6). **Recommended change:** return
`toNotify: Array<{ entryId: string; tableId: string }>` assigning the free tables in order, and add a test
"two free tables, two waiting players -> two different tables".

## 6. Complexity

Let `N` = entries, `T` = tables, `W` = waiting entries.

| Function | Time | Notes |
|---|---|---|
| `projectQueue` | `O(N log N + W x T)` | Sorting dominates; for each waiting player scan `T` tables. A venue has maybe 5-30 tables and < 100 people: microseconds. |
| `sweepTimeouts` | `O(N log N)` | One scan + one sort. |
| Memory | `O(N + T)` | Two small maps. |

Not worth optimising (a heap of `freeAt` would make it `O(W log T)`) until a venue has thousands of tables.

## 7. Edge cases and how the engine behaves

| Situation | Behaviour | Comment |
|---|---|---|
| Ticket `consumed > purchased` | `remaining = 0` (clamped) | The DB `CHECK (consumed <= purchased)` also forbids it |
| Playing player overran their time | `remaining = 0`, `etaEnd = now` | Table is "free at now + changeover" until the sweep marks them `done` |
| `maxRemainingMs` set | Session length capped | Safety net against absurd tickets |
| No tables (`tableIds = []`) | Waiting players get `etaStart = now` | Meaningless; validate config on write |
| `notified` entry **without** `tableId` | Ignored by pass 2; gets an empty projection (`position: null`) | This is how the `freeTable` bug becomes visible to users |
| `playing` entry without `tableId` | Ignored | Same remark |
| Equal priority and equal `joinedAt` | Order follows the array order (JS sort is stable) | Fine; unlikely with ms timestamps |
| Same player in the queue twice | Not prevented here | Enforce in the DO / DB (unique per venue+player while active) |
| Clock skew between device and server | The engine uses the `now` it is given | Always pass **server time**; devices only display |

## 8. How the tests protect you

`queue-engine.test.ts` contains: unit conversion, the "chain behind the player" example, priority ordering, multi-table spread, a
**randomised invariant test** (50 rounds with a tiny deterministic generator: positions are unique and contiguous, and
`etaEnd - etaStart === remainingMs`), and four `sweepTimeouts` cases. The invariant test is the pattern to copy when you extend the
engine: state the property that must always hold, throw random input at it. (Adding `fast-check` would give you shrinking - minimal
failing examples - for free.) **Missing test:** "no table is double-booked" is promised by a comment in the invariant test but not
actually asserted; adding it is a good first exercise.

## 9. Extending the engine

| Feature | Sketch |
|---|---|
| **Reservations** | Give an entry a `notBefore` time; in pass 3 use `start = max(tableFreeAt, notBefore)` and, if that leaves a gap, optionally let shorter walk-ins fill it (backfilling). |
| **Tournament matches** | Already possible: `priority > 0`. Make it explicit (`priority: 100`) and add an invariant test that tournament entries never wait behind walk-ins. |
| **Learned `avgFrameMs`** | Keep the last N frame durations per venue (Redis list or a DB table), set `avgFrameMs` to the **median** (robust to one 40-minute frame). Because `cfg` is a parameter, nothing in the engine changes. |
| **Fairness for long waiters** | Add aging: `effectivePriority = priority + floor(waitedMs / 30 min)`. Sort on that. |
| **Pause / break** | New status `paused` that frees nothing but stops the elapsed clock (store `pausedAt`, subtract in pass 1). |
| **Per-table speed / table types** | `tableIds` becomes `tables: {id, kind}[]`, entries gain `wantsKind`; pass 3 considers only matching tables. |

For every extension: write the failing test with concrete numbers first (like section 4), then change the code.
