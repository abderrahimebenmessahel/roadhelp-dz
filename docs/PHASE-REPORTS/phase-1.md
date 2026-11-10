# Phase 1 report — Core domain

- **Phase**: 1 of 8 (`docs/ROADMAP.md` §2)
- **Date**: 2026-11-10
- **Status**: complete, `pnpm verify:full` exits 0. Awaiting the owner's approval for Phase 2.
- **Definition of Done** (`AGENTS.md` §3): every claim below is followed by the command and its output.

---

## 1. What was built

| Requirement from `docs/ROADMAP.md` Phase 1             | Where                                                          | Evidence                                                   |
| ------------------------------------------------------ | -------------------------------------------------------------- | ---------------------------------------------------------- |
| Schema + migrations, versioned and **reversible**      | `apps/api/src/db/migrations/001…007`                           | `pnpm db:verify` — 7 migrations apply, roll back, re-apply |
| Auth (OTP + RBAC)                                      | `apps/api/src/auth/**`                                         | 50 unit + 11 integration tests                             |
| Tariff engine with price cap                           | `apps/api/src/tariff/**` + `packages/shared/src/tariff.ts`     | 30 unit tests, verified over HTTP                          |
| Request state machine, legal transitions only          | `packages/shared/src/request-state-machine.ts` + migration 007 | 18 unit + 4 integration tests                              |
| Mechanic directory                                     | `apps/api/src/directory/**`                                    | 55 unit + 13 integration tests                             |
| Provider-document verification, **admin-configurable** | `apps/api/src/providers/**`                                    | 9 integration tests incl. the no-code-change proof         |
| Audit log                                              | `apps/api/src/audit/**` + migration 005                        | append-only triggers, ip/user_agent populated              |
| Seed + simulator                                       | `apps/api/src/db/seed.ts`, `apps/worker/src/simulate/**`       | 3 + 1 integration tests                                    |
| Launch region as configuration                         | `packages/shared/src/region.ts`                                | 18 unit tests; wilayas 19 (Sétif) + 34 (BBA)               |

---

## 2. Evidence — commands and their real output

### 2.1 Migrations apply and roll back cleanly

```text
$ pnpm db:verify
  applied:    7 migrations
  rolled back:7 migrations
  re-applied: 7 migrations
  PASS: all 7 migrations apply and roll back cleanly
    001-extensions.cjs (sha256 8e55facc3047…)
    002-identity.cjs   (sha256 13b05defc6e1…)
    003-tariffs.cjs    (sha256 746e84356479…)
    004-directory-and-providers.cjs (sha256 aeebb90786c0…)
    005-audit-log.cjs  (sha256 b4f2eb999643…)
    006-requests.cjs   (sha256 19a13660cb18…)
    007-transition-enforcement.cjs (sha256 624b828b28a6…)
```

This runs against the **real** PostgreSQL + PostGIS container and drops the schema between passes. It
is not a duplicate of the integration test, which starts its own container.

### 2.2 `pnpm verify:full` — GREEN

```text
$ pnpm run verify:full
verify:full exit=0

packages/shared      | 162 tests  (100% lines / branches / functions / statements)
packages/api-client  |  32 tests  (the OpenAPI parity test)
packages/ui          |  11 tests
apps/api             | 218 tests
apps/worker          |  30 tests
apps/web-customer    |   6 tests
apps/web-admin       |   4 tests
                         ────────
                         463 unit tests, 0 failures

apps/api  test:integration   | 6 files, 50 tests passed
apps/worker test:integration | 1 file, 1 test passed

compose-smoke: 20 passed, 0 failed
compose-smoke: PASS
```

The integration suites run against real PostgreSQL + PostGIS 16-3.4 (via Testcontainers) and real
Redis 7. They are not mocked — the double-acceptance test genuinely interleaves two
`UPDATE … WHERE status = 'OFFERED'` statements on the same offer from two connections.

### 2.3 The stack serves over HTTP

```text
$ curl -s "http://127.0.0.1:4000/v1/health/live"
{"status":"live"}

$ curl -s "http://127.0.0.1:4000/v1/tariffs/quote?distanceMeters=10000&vehicleClass=CITADINE"
{"tariffId":"00000000-0000-4000-8000-000000000001","tariffVersion":1,"currency":"DZD",
 "distanceMeters":10000,"billableKm":10,"baseFareMinor":120000,"distanceFareMinor":4500,
 "vehicleMultiplierBp":10000,"subtotalMinor":124500,"surcharges":[],"minFareApplied":false,
 "capApplied":false,"total":{"amountMinor":124500,"currency":"DZD"}}
```

The quote is served from the **database** tariff row, not the environment values Phase 0 used.

```text
$ curl -s -o /dev/null -w '%{http_code}' \
    "…/v1/tariffs/quote?distanceMeters=10000&vehicleClass=CITADINE&localHour=2"
400

$ curl -s -o /dev/null -w '%{http_code}' \
    "…/v1/tariffs/quote?distanceMeters=10000&vehicleClass=CITADINE&price=900000"
400

$ curl -s -X POST -d '{"phone":"0555123456"}' "…/v1/auth/otp/request"
{"sent":true,"channel":"SMS","expiresInSeconds":600}
# the console adapter prints: code for +213555123456 via SMS: <6 digits>

$ curl -s "…/v1/directory/entries?near[lat]=36.19&near[lng]=5.41&radius=50000&limit=3"
{"items":[{"id":"…","type":"MECHANIC","name":"ميكانيكي تجريبي 2",
           "location":{"lat":36.234,"lng":5.449},"address":"برج بوعريريج - الطريق",
           "wilaya":"34","status":"APPROVED","distanceMeters":6004.7,
           "phoneMasked":"+213 555 … 020…"}, …]}
```

Directory entries are in the owner's launch region (wilayas 19 and 34), phones are masked, and the
distance is real PostGIS metres.

### 2.4 The hard cap

```text
$ curl -s "…/v1/tariffs/quote?distanceMeters=1000000&vehicleClass=POIDS_LOURD"
… "capApplied":true, "total":{"amountMinor":800000,"currency":"DZD"}
```

1 000 km of a heavy vehicle is capped at the tariff's `max_fare_minor`, and the cap is **surfaced**,
never silently clamped (ADR-0010 §6).

### 2.5 Compose smoke test

```text
  [1] PASS: docker is installed and the daemon is reachable
  [2] PASS: docker compose config parses
  [3] PASS: roadhelp-postgres is healthy
  [4] PASS: roadhelp-redis is healthy
  [5] PASS: roadhelp-api is healthy
  [6] PASS: roadhelp-worker is healthy
  [7] PASS: roadhelp-web-customer is healthy
  [8] PASS: roadhelp-web-admin is healthy
  [9] PASS: roadhelp-prometheus is healthy
 [10] PASS: roadhelp-grafana is healthy
 [11] PASS: GET /v1/health/live returns {\"status\":\"live\"}
 [12] PASS: GET /v1/health/ready reports ready
 [13] PASS: tariff quote returns the documented 1245 DZD for a 10 km CITADINE trip
 [14] PASS: the hard cap holds on a 1 000 km heavy night trip
 [15] PASS: a client-supplied price is rejected with 400
 [16] PASS: a client-supplied localHour is rejected with 400
 [17] PASS: the diagnostic maps a flat tyre to a tyre change
 [18] PASS: web app on port 5173 serves its shell
 [19] PASS: web app on port 5174 serves its shell
 [20] PASS: PostGIS is enabled in the running database (version 3.4.3)
```

---

## 3. What the verification caught (all fixed)

Each of these was a real defect that a green unit suite had hidden, found by building the container
or running the route.

| #   | Defect                                                                                                                                                                    | How it surfaced                | Fix                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | -------------------------------------------------------------------------------- |
| 1   | The one-active-version exclusion constraint was **vacuous** — it excluded on `(id WITH =, range WITH &&)` and `id` is the primary key, so no two rows could ever share it | code review                    | a `tariff_key` column; `UNIQUE(version)`; a test asserting the constraint fires  |
| 2   | The transition trigger allowed **any status on INSERT**                                                                                                                   | code review                    | a request must be created as `DRAFT`; a test asserts it                          |
| 3   | `service_requests(pickup)` had a **btree** index on a geography column, which cannot serve `ST_DWithin`/KNN                                                               | code review                    | GiST                                                                             |
| 4   | Append-only did not survive **`TRUNCATE`**, which no row trigger catches                                                                                                  | code review                    | a statement-level `BEFORE TRUNCATE` guard on both tables                         |
| 5   | A suspended or deleted account could **mint a session**                                                                                                                   | code review                    | the check is now at the moment credentials are created, with the generic message |
| 6   | `JWT_ACCESS_SECRET` accepted a **one-character** HS256 key                                                                                                                | code review                    | ≥ 32 characters, enforced at boot                                                |
| 7   | The night surcharge's hour was a **client query parameter**                                                                                                               | code review                    | derived from an injected clock; `localHour` now 400                              |
| 8   | `z.coerce.number("")` returns **0**                                                                                                                                       | code review                    | an empty string is rejected, so `?distanceMeters=` is not a valid 0 km query     |
| 9   | The database tariff store was **dead code** — the service hardcoded the env store                                                                                         | code review                    | a provider; a token-based constructor                                            |
| 10  | Constructor injection **without an explicit token** resolved to `undefined` under esbuild                                                                                 | the container refused to serve | `@Inject` tokens everywhere                                                      |
| 11  | The compose stack ran `NODE_ENV=production` while MinIO is unreachable, so the schema's guard refused to boot **the whole stack**                                         | the smoke test                 | the compose file is the local stack and now says `development`                   |
| 12  | The container's `REDIS_URL`/`DATABASE_URL` pointed at `localhost`, which inside the compose network is the container itself                                               | `ECONNREFUSED` in the logs     | service names                                                                    |
| 13  | The smoke test asserted `localHour` worked **after** we removed support for it                                                                                            | the smoke test itself          | it now asserts `localHour` is rejected                                           |
| 14  | The `.env` JWT secret was too short for the new 32-character rule                                                                                                         | the container refused to boot  | the seed value lengthened                                                        |
| 15  | Duplicate key in the compose file                                                                                                                                         | `docker compose config`        | removed                                                                          |

Items 10-14 share a property worth stating plainly: **218 unit tests passed while the system could
not serve one quote.** The unit tests exercised the pure functions and the services with injected
fakes; the container exercised the assembly. That is the argument for the smoke test being part of
`verify:full`, and it is why items 13 and 15 — defects in the verification itself — are listed here
rather than quietly fixed.

---

## 4. The owner's decisions, implemented and proven

**1. Licence: kept deferred.** `LICENSE` is the placeholder from ADR-0014. No licence was chosen.

**2. Information/matching intermediary.** No code asserts a legal conclusion. The provider-document
flow records _what an admin reviewed and when_, never that a licence is _valid_ — the vocabulary is
"reviewed and approved". Migration 004 declares requirement document types as **data** with a
`CHECK` on the format, not as a Postgres enum, so adding one is a row and not a migration. A
`COMMENT ON TABLE provider_documents` says so in the schema itself.

The proof that a lawyer's answer changes configuration and not code
(`apps/api/test/providers.integration.spec.ts`): the test inserts a brand-new `document_requirements`
row (`CARGO_MANIFEST`) with plain SQL and asserts the verification output changes with **no code
change and no deploy** — before `isComplete: true, missingDocumentTypes: []`, after
`isComplete: false, missingDocumentTypes: ["CARGO_MANIFEST"]`.

**3. Launch region: Sétif and Bordj Bou Arreridj + the A1 segment, as configuration.**
`packages/shared/src/region.ts` holds all 58 wilayas, a `LaunchRegion`, `regionBoundingBox()` and
`simulationArea()`. `DEFAULT_LAUNCH_REGION` is the pilot (wilayas 19 and 34, 25 km margin, the A1
corridor). The seed, the simulator, the map bounding box and every test read it. Architecture, schema
and APIs stay country-wide; only the data is bounded. The integration tests derive the region rather
than asserting hard-coded codes, so changing it does not break them.

---

## 5. What is NOT verified

Honest, and recorded in `docs/KNOWN-LIMITS.md`:

| What                              | Why                                                                                                                       | Entry         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Object storage                    | `minio/minio` is unpullable from this network; no document has ever been stored and the pre-signed round trip is untested | KL-24 (KL-21) |
| Real OTP delivery                 | `OTP_DELIVERER=console` prints the code; no SMS gateway or SMTP server exists                                             | KL-25         |
| E2E, load, accessibility          | Playwright browsers and k6 are not installed                                                                              | KL-26 (KL-09) |
| Map pipeline                      | the Geofabrik extract, PMTiles and the OSRM graph are scripted but never built; `mediagis/nominatim` is unpullable        | KL-07, KL-22  |
| Provider app                      | `apps/mobile-provider` is deliberately outside the workspace until Phase 4                                                | KL-05         |
| Legal form and provider licensing | unresolved; a lawyer's answers gate launch                                                                                | KL-08         |

`docs/KNOWN-LIMITS.md` now carries 26 entries. Nothing in this phase was silently skipped.

---

## 6. Subagents

Two ran in parallel for this phase: the auth module (50 unit + 11 integration tests) and the
directory + provider-documents modules (55 unit + 22 integration tests). Both reported their own
command output; every claim in this report was re-verified here, and the defects each subagent
honestly reported about its own work (an open testcontainer pool leaking `57P01` errors; a type error
in the api-client fixture) are fixed in the tree. One subagent also found and fixed a real defect in
my migration runner: `node-pg-migrate` loads **every** file in the migrations directory, so a `.d.cts`
declaration placed there was being executed as a migration and killed every run. It moved the file
out and updated the reference.

After the modules landed, `code-reviewer` audited commit `cfd4893` and found 7 blockers and 12
majors. Every blocker and every major that was in scope for Phase 1 is fixed above; the rest are
listed with their phase in `docs/KNOWN-LIMITS.md`.

## 7. Git

```text
$ git log --oneline
4c25dae test(worker): add the worker integration suite and make verify:full green
012ae61 fix(api): wire every Phase 1 module into the app and close the boundary hole the live route exposed
760e352 feat(api): complete the Phase 1 modules and close the review's auth and security findings
ec741f7 feat(api): wire the tariff store through DI and remove the client-controlled night surcharge
dab59be fix(db): apply the code review's blockers and majors to the data layer
cfd4893 feat(api): Phase 1 schema, migrations, tariff store and seeded region
```

No remote and no push (`docs/KNOWN-LIMITS.md` KL-13).

---

## 8. What Phase 2 needs

1. Dispatch: PostGIS candidate search, OSRM routing, offer sequencing with timeouts and fairness,
   re-dispatch — `apps/api/src/dispatch/**` plus the offer-timer jobs in the worker.
2. The map pipeline (KL-07, KL-22) so OSRM is real rather than the straight-line fallback.
3. Idempotency keys on request creation, and the outbox for partner events.
4. The concurrency suite extended to two providers racing **two different offers** on one request —
   the current test uses one offer, which `WHERE status='OFFERED'` alone solves.
