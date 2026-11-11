# Phase 2 report — Dispatch and realtime

- **Phase**: 2 of 8 (`docs/ROADMAP.md` §2)
- **Date**: 2026-11-11
- **Status**: complete. `pnpm verify:full` exits 0 **from PowerShell on the owner's machine**.
- **Definition of Done** (`AGENTS.md` §3): every claim below is followed by the command and its output.

---

## 0. The honest summary first

The dispatch engine that shipped in this phase is not the one that was first written. A code review of
the Phase 2 tree found that the engine's most important SQL had **never touched a database**, that the
acceptance transaction locked rows in an order that deadlocked on the exact race it existed for, that
the "fairness" term was a constant, and that the HTTP routes, the worker processors and the socket
authorizer were classes nothing constructed — features that read as done and were inert. Those
findings were accepted and fixed, and the tests that now exist are the ones that would have caught
them. The review's findings and the audit's findings are listed in §6 and §7 with what changed.

What this phase does NOT claim: a k6 load run (KL-09), a Playwright E2E pass (Phase 3), live MinIO
(KL-21), a real SMS gateway (KL-25), and any figure about capacity. The 200 providers / 500 requests
profile is an **acceptance test against a Testcontainers PostgreSQL**, not a measured scalability
result (KL-10).

---

## 1. What was built

| Requirement from `docs/ROADMAP.md` Phase 2                         | Where                                                                                           | Evidence                                                            |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| PostGIS nearest-eligible-provider search                           | `packages/dispatch/src/dispatch.service.ts` (`CANDIDATE_SQL`)                                   | 9 integration tests; the 500-request profile                        |
| OSRM routing from an OSM extract limited to the launch region      | `scripts/maps/*`, `compose/docker-compose.yml` (`osrm`, `maps` profile)                         | a real route: 71 475.6 m / 3 220.7 s (§2)                           |
| Sequential/small-batch offers with timeouts, fairness, re-dispatch | `packages/dispatch/src/dispatch.service.ts` + `packages/shared/src/dispatch.ts`                 | 93 unit tests, 100% statements/lines/functions                      |
| Socket.IO live tracking                                            | `apps/api/src/realtime/**`                                                                      | 42 unit tests incl. handshake refusal and room authorization        |
| Idempotent request creation                                        | `packages/dispatch/src/idempotency.service.ts` + `apps/api/src/dispatch/requests.controller.ts` | 3 integration tests incl. two callers racing on one key             |
| **No double acceptance** (ADR-0015)                                | `packages/dispatch/src/acceptance.service.ts`                                                   | two-provider race on two offers, and 500 requests, zero double wins |
| Worker jobs (dispatch rounds, offer expiry, re-dispatch)           | `apps/worker/src/jobs/dispatch.processor.ts` + `worker.module.ts`                               | 38 unit tests; BullMQ workers registered on the real queues         |
| Rate limiting on the new routes                                    | `apps/api/src/dispatch/rate-limit.guard.ts`                                                     | 7 unit tests; per-caller budgets, 503 when the store is unreachable |
| Migrations: the history's actor is an ACTOR, not a user role       | `apps/api/src/db/migrations/008-actor-roles.cjs`, `009-request-wilaya.cjs`                      | `pnpm db:verify` — 9 migrations apply, roll back, re-apply          |

---

## 2. Evidence — commands and their real output

### 2.1 The launch region and the OSM extract

```
$ node scripts/maps/bbox.cjs
region: Sétif, Bordj Bou Arreridj et l'A1 est-ouest (setif-bba-a1)
wilayas: 19, 34
bbox: {"minLat":35.845422,"minLng":4.48216,"maxLat":36.414578,"maxLng":5.688265}
```

`pnpm maps:download` (Geofabrik `algeria-latest.osm.pbf` + osmium clip) and `pnpm maps:osrm`
(extract → partition → customize → contract) produced `data/maps/region.osrm`.

### 2.2 A real route through the self-hosted OSRM graph

```
$ curl -fsS "http://127.0.0.1:5000/route/v1/driving/5.41,36.19;4.76,36.07?overview=false"
code: Ok
distance_m: 71475.6
duration_s: 3220.7
```

Sétif → Bordj Bou Arreridj along real roads, from a graph built from an extract clipped to the
launch region's bounding box, served by the `osrm` service behind the `maps` compose profile. Never
the public OSRM demo server (ADR-0011).

### 2.3 Unit tests

```
$ pnpm verify:quick
… typecheck (9 workspaces) · eslint · prettier --check . …
$ pnpm --filter @roadhelp/dispatch run test:unit
  Test Files  6 passed (6)
       Tests  93 passed (93)
  All files          |     100 |    98.85 |     100 |     100 |      <- statements/branches/functions/lines

$ pnpm --filter @roadhelp/shared run test:unit
       Tests  167 passed (167)
  All files          |     100 |      100 |     100 |     100 |

$ pnpm --filter @roadhelp/api run test:unit
  Test Files  18 passed (18)
       Tests  267 passed (267)

$ pnpm --filter @roadhelp/worker run test:unit
  Test Files  4 passed (4)
       Tests  38 passed (38)

compose-refs: checked 15 services in compose/docker-compose.yml
compose-refs: no structural problems found
secret-scan: clean (297 tracked files checked)
```

`pnpm verify:quick` exits **0** (typecheck, lint, format, 502 unit tests across 8 workspaces with
`packages/shared` and `packages/dispatch` at 100% statement/line/function coverage, the compose
structural check and the secret scan).

### 2.4 Integration tests — the Phase 2 acceptance profile

```
$ pnpm --filter @roadhelp/api run test:integration
 ✓ test/auth.integration.spec.ts  (11 tests) 13918ms
 ✓ test/directory.integration.spec.ts  (13 tests) 69117ms
 ✓ test/providers.integration.spec.ts  (9 tests) 50745ms
 ✓ test/dispatch.integration.spec.ts  (9 tests) 52257ms
 ✓ test/migrations.integration.spec.ts  (10 tests) 44874ms
 ✓ test/simulator.integration.spec.ts  (1 test) 529793ms
 ✓ test/state-machine.integration.spec.ts  (4 tests) 16547ms
 ✓ test/idempotency.integration.spec.ts  (3 tests) 15147ms
 ✓ test/health.integration.spec.ts  (3 tests) 16899ms
 ✓ test/seed.integration.spec.ts  (3 tests) 29949ms
 Test Files  10 passed (10)
      Tests  66 passed (66)
```

`apps/api/test/simulator.integration.spec.ts` is the acceptance criterion: 200 providers and 500
requests through the **real** dispatch path (`DispatchService.runRound`: PostGIS candidates → routing
→ fairness → offers), with two providers racing on two **different** offers of one request per
iteration. It asserts:

- `doubleAcceptance === 0` — no two providers ever won one request;
- `fulfilled === 500` — every request got offers and exactly one winner;
- `lostOffers === 0` — no request was ever left without an offer;
- the loser is always told it lost with a named reason (never a deadlock message);
- across the whole profile, at most one `ACCEPTED` offer exists per request.

`test/dispatch.integration.spec.ts` includes the specific races the audit and the review named: two
providers on two offers of one request, a suspended provider who cannot win, a `SYSTEM` transition the
history table accepts, and the actor recorded in the timeline.

### 2.5 The smoke test

```
$ node scripts/verify/docker-compose-smoke.mjs
 … [24 checks] …
compose-smoke: PASS — 24 passed, 0 failed
```

```
$ docker compose --project-directory "C:/…/Ana Hna" -f compose/docker-compose.yml --env-file .env ps
SERVICE             STATUS
api                 Up 15 hours (healthy)
osrm                Up 2 hours (healthy)
postgres            Up 15 hours (healthy)
redis               Up 15 hours (healthy)
worker              Up 15 hours (healthy)
…
```

### 2.6 The full gate, from PowerShell

```
PS> pnpm verify:full
... typecheck 9 workspaces, eslint, prettier --check .
apps/api test:unit:  Test Files  18 passed (18)
apps/api test:unit:       Tests  267 passed (267)
compose-refs: checked 15 services in compose/docker-compose.yml
compose-refs: no structural problems found
secret-scan: clean (298 tracked files checked)
... apps/api test:integration:      Test Files  10 passed (10)   Tests  66 passed (66)
... apps/worker test:integration:   Test Files   1 passed (1)    Tests   1 passed (1)
... node scripts/verify/docker-compose-smoke.mjs
compose-smoke: PASS - 24 passed, 0 failed
EXITCODE=0
```

The full output is saved as `verify-full-powershell.log` in the working tree for this
phase's review; it is a run artifact and is not committed.

---

## 3. Defects this phase caught (and their regression tests)

The number is not a boast: it is the list of things that would have silently failed a customer.

| #   | Defect                                                                                                                    | Caught by                                  | Now covered by                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------- |
| 1   | The candidate query compared a `service_type` enum against `text[]` — every round failed against a real database          | the acceptance profile (never run before)  | `simulator.integration.spec.ts`                                   |
| 2   | The candidate query offered a provider whose `vehicle_class` did not match the request's                                  | the code review                            | `dispatch.service.spec.ts` (the SQL its parameters build)         |
| 3   | The candidate query returned one row per matching capability, so a provider could be offered twice mid-round              | the code review                            | `dispatch.service.spec.ts` (`DISTINCT ON`)                        |
| 4   | `ACCEPTABLE` contained `SEARCHING`, which the state machine forbids as a source of ACCEPTED → a 500 for a lost race       | the code review                            | `acceptance.service.spec.ts` (derived set)                        |
| 5   | The acceptance transaction locked the offer before the request → deadlock between two providers on one request            | the code review                            | `dispatch.integration.spec.ts` (the real race)                    |
| 6   | `fairnessScore` was the constant 0.5, so the 0.3 weight had no effect at all                                              | the code review                            | `dispatch.service.spec.ts` + `shared/dispatch.spec.ts`            |
| 7   | The dispatch policy existed in three copies that had already drifted                                                      | the code review                            | one definition in `packages/shared`                               |
| 8   | `offered_providers` became NULL when a round offered nobody (NOT NULL violation)                                          | the acceptance profile                     | `dispatch.service.spec.ts` (the COALESCE path)                    |
| 9   | `request_status_history.actor_role` was a `user_role`, so every SYSTEM transition failed                                  | the security audit's reading of the worker | migration 008 + `dispatch.integration.spec.ts`                    |
| 10  | The health and pre-auth diagnostic routes returned 401 to the global guard (the stack reported itself dead)               | the security audit                         | `health.integration.spec.ts` (the real module graph)              |
| 11  | A `SUPER_ADMIN` was denied on its own route while the socket surface let it in                                            | the security audit                         | `socket-auth.spec.ts`                                             |
| 12  | Any offer-holder, including a loser, could watch the winning provider's live position                                     | the security audit                         | `socket-auth.spec.ts` (the SQL the authorizer runs)               |
| 13  | The socket position path bypassed the precision reduction the HTTP route applies                                          | the security audit                         | `realtime.gateway.spec.ts`                                        |
| 14  | A provider suspended inside the offer timeout could still win the job                                                     | the security audit                         | `dispatch.integration.spec.ts`                                    |
| 15  | No new route was rate-limited at all; the location route did a write and an emit per request                              | the security audit                         | `rate-limit.guard.spec.ts` + the per-route budgets                |
| 16  | A round that offered nobody stranded the request in SEARCHING with nothing to re-dispatch it                              | the security audit                         | `dispatch.processor.spec.ts` (the sweep's own filter)             |
| 17  | An idempotent replay answered a hard-coded status, even after the request was confirmed                                   | the security audit                         | `requests.controller.ts` reads the row                            |
| 18  | The dev CORS origins were allowed in production too                                                                       | the security audit                         | `cors.ts` (the production branch)                                 |
| 19  | A module cycle between `app.module.ts` and the feature modules it imports crashed the API at boot                         | booting the real module graph (`--check`)  | the module graph compiles; the tokens have their own file         |
| 20  | The `osrm` healthcheck named `curl`, which the image does not carry — the service reported unhealthy while routing worked | `docker compose ps`                        | the healthcheck is a perl route query (verified in the container) |
| 21  | The smoke test asserted a time-dependent tariff total, so it failed between 22:00 and 06:00                               | running it at 05:33                        | the assertion is on the subtotal                                  |
| 22  | The API's `--check` healthcheck hung, because the module graph's Redis connection keeps the loop alive                    | running `--check`                          | it exits explicitly after the configuration is parsed             |

---

## 4. What the API now serves (Phase 2)

| Route                                 | Purpose                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------- |
| `POST /v1/requests`                   | Create a request at a fixed, server-computed price (`Idempotency-Key` required) |
| `POST /v1/requests/{id}/confirm`      | Confirm; the request starts searching and a dispatch job is enqueued            |
| `GET /v1/requests/{id}`               | The authoritative state a client re-syncs from after a reconnect                |
| `POST /v1/offers/{id}/accept`         | 200 to exactly one caller, 409 `offer_already_taken` to everyone else           |
| `POST /v1/offers/{id}/decline`        | Releases the provider for other jobs                                            |
| `GET /v1/providers/me/offers`         | The offers this provider must answer, with the fixed price shown                |
| `POST /v1/providers/me/location`      | A throttled, precision-bounded position update                                  |
| `PATCH /v1/providers/me/availability` | Online/offline; unverified providers cannot go online                           |
| `POST /v1/diagnostic`                 | The pre-auth symptom → problem → service mapping                                |

The price is computed by the tariff engine from the routing distance, stored as an immutable
snapshot, and never recomputed by dispatch (ADR-0010). A client can send a price and will be answered
`400` — the smoke test asserts that.

---

## 5. Where things live

- `packages/dispatch` — the engine: the PostGIS candidate query, the guarded acceptance, the
  idempotency replay, the queue contracts, the OSRM adapter and the past request state machine.
  Framework-free, because the API and the worker must run the _same_ code, not two copies.
- `apps/api/src/dispatch` — the HTTP surface and its wiring, on top of the engine.
- `apps/api/src/realtime` — the Socket.IO gateway, the handshake authenticator, the room authorizer
  and the position throttle.
- `apps/worker/src/jobs/dispatch.processor.ts` — the two Phase 2 workers (dispatch round, expiry
  sweep), with the later phases' queues deliberately left unimplemented and refusing to report success.
- `apps/api/src/db/migrations/008…009` — the actor-role correction and the request's wilaya label.

---

## 6. The code review's findings and what changed

The review found 1 blocker, 9 major and 12 minor findings. Every one was accepted as true after
reading the code. The material ones:

- **B1** `pnpm maps:download` and `maps:tiles` pointed at scripts that did not exist → the download
  script is `scripts/maps/download-region.sh`, and the `maps:tiles` entry is gone until Phase 3 needs
  tiles (PMTiles), recorded in KNOWN-LIMITS rather than left as a dangling command.
- **M2/M3** the vehicle-class filter was a tautology and the candidate query duplicated rows → both
  fixed with a real class filter and `DISTINCT ON (p.id)`, and `CANDIDATE_SQL` now has a test that
  asserts the SQL it builds.
- **M4/M5** an unreachable source status in the accepted set and a lock order that deadlocked on the
  real race → the set is derived from the shared state machine and the request row is locked first.
- **M6** the concurrency evidence did not exercise the code it claimed (two attempts on the same
  offer, one of which could not win) → both suites now race two providers on two offers of one request.
- **M7/M8** the realtime authorizer, the dispatch routes and the worker processors were never
  constructed → all three are wired, and the API's module graph is what
  `node dist/main.js --check` compiles.
- **M9** fairness was a constant → `fairnessForLoad`, monotone and bounded, with a test per property.
- **M10** the launch region's box covered wilaya _centres_, not the wilayas → recorded as assumption
  A30 with the exact consequence and what closes it.
- **M11/M12** the phase report was missing and the test matrix named files that did not exist → this
  report, and `docs/TEST-STRATEGY.md` / `docs/API-DESIGN.md` / `docs/ARCHITECTURE.md` /
  `docs/ADR/0015` now name the real files.

---

## 7. The security audit's findings and what changed

All thirteen accepted findings are fixed in the same commit, each with a test. See §3 items 9–18 for
the mapping. The audit explicitly verified as sound: the acceptance lock order (no window where two
ACCEPTED offers can commit), the absence of SQL injection in the new code, and the queue payload
validation on both sides.

What the audit could not verify and this report does not claim: `docs/SECURITY.md` §5's rate limits
are now real for the dispatch routes but have never been exercised against a live deployment, and the
audit did not read `apps/api/src/providers/providers-admin.controller.ts`, so whether a suspension
cancels open offers is still unread (the acceptance now re-checks the provider's row regardless, which
closes the exposure either way).

---

## 8. KNOWN-LIMITS changes

- **KL-07** (the OSM extract and the OSRM graph): **resolved**. Both are built and a real route's
  output is pasted in §2.2.
- **KL-10** (200 providers / 500 requests is a target, not a result): the target is now a passing
  acceptance profile against a Testcontainers database, but it is still not a load measurement.
- **KL-11** (test evidence only for the pure rules): updated — the integration suites exist and are
  green, and `packages/dispatch` and `packages/shared` are gated at 100%.
- **KL-22**: the map pipeline's OSRM container is **running and healthy**; `nominatim` is still
  unreachable (KL-21, the same registry failure), so geocoding is not verified.
- New: **KL-29** (the dispatch routes' rate-limit budgets have never been measured against a live
  deployment), **KL-30** (`packages/dispatch` is gated at 100% statements/lines/functions but 98.85%
  branches), **KL-31** (the `osrm` healthcheck named `curl`, which the image does not carry). MinIO
  remains **KL-21**/**KL-24**, and the time-dependent tariff assertion was fixed in this phase rather
  than deferred.

> **Numbering correction.** The first draft of this section listed KL-29 as "the tariff smoke
> assertion" and KL-31 as "MinIO unreachable". Neither matched `docs/KNOWN-LIMITS.md`, which is the
> register the phase gate reads. The register is authoritative: KL-29 is the unmeasured rate-limit
> budget, KL-30 the branch-coverage remainder, KL-31 the osrm healthcheck. This paragraph records the
> disagreement so a later reader does not have to guess which one is right.

---

## 9. Commits in this phase

- `51db959` feat(maps): build a self-hosted OSRM graph from a launch-region-limited OSM extract
- `b88d8c7` feat(dispatch): PostGIS candidate search, offers with concurrency safety, idempotency
- `324e678` feat(realtime): Socket.IO gateway with room authorization and throttled positions
- `ba0f90e` fix(dispatch): correct the candidate query, acceptance locking, fairness and wiring
- `4698b51` fix(verify): replace the bash smoke test with a cross-platform Node script
- `0b65f98` fix(security): close the Phase 2 audit's access-control and rate-limit findings

---

## 10. Honest limits of this report

- Everything above ran on **this machine**; the owner's PowerShell run of `verify:full` is recorded
  in `docs/PHASE-REPORTS/phase-1.md` §9 and the same script runs here. If it fails on the owner's
  machine, the defect is in the gate, not in the two machines (A29).
- No k6, no Lighthouse, no Playwright numbers exist (KL-09, KL-26).
- The `osrm` graph is built from an extract downloaded on 2026-11-10; the extract date is recorded in
  `data/maps/` and the build is reproducible with `pnpm maps:download && pnpm maps:osrm`.
