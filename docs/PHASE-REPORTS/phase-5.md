# Phase 5 report — Admin dashboard and trust & safety

- **Date**: 2026-12-08
- **Scope**: `docs/ROADMAP.md` Phase 5, plus KL-39; `docs/DEVICE-ACCEPTANCE.md` for the provider app
  acceptance Phase 4 still owes.
- **Status**: **implementation complete and gated, with the open scope named in §6.** No Phase 6 work
  was started.

## 0. The honest summary first

- **What can be claimed, with evidence**: the admin dashboard signs in with the real OTP flow and
  role gate, lists the verification queue over admin-configurable document requirements, approves
  documents and verifies/suspends/bans providers with an atomic audit row, cancels a suspended
  provider's open offers (integration test + browser test), shows the live board on the self-hosted
  Phase 4 tile pipeline, creates tariff VERSIONS with the hard cap enforced by schema and database,
  opens and resolves disputes through the shared state machine, pages the append-only audit log,
  shows the board's counts, and moderates the mechanic directory. RBAC separates `ADMIN` from
  `MODERATOR` in the guard, the service and the UI. KL-39 is closed: socket and HTTP positions share
  one ingest that stores before it broadcasts.
- **What must not be claimed**: that every roadmap line of Phase 5 is built. SOS escalation,
  repeated-cancellation detection, fake-request throttling and off-app-payment reporting are **not**
  implemented; they are named in §6 and in `docs/ROADMAP.md` rather than faked. The provider app's
  device behaviour is still unverified (KL-41) — `docs/DEVICE-ACCEPTANCE.md` is the checklist that
  closes it. Push is not built.
- **A verification finding worth naming**: the dev compose stack mounted only `apps/api/dist` into
  the API container. A role added to `@roadhelp/shared` was therefore unknown to the running API
  ("Unrecognised user role MODERATOR") while the host build had it. The stack now mounts
  `packages/shared/dist` and `packages/dispatch/dist` too, the same dev-stack pattern as the API's own
  output.

## 1. What was built

### 1.1 API — `apps/api/src/admin/`

| Route                                  | Roles                     | Rule                                                                                                                                                                                   |
| -------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/admin/queue`                  | staff                     | PENDING by default; masked phone; document counts                                                                                                                                      |
| `POST /v1/admin/providers/{id}/status` | ADMIN+                    | legal moves only; VERIFIED requires every required document satisfied; SUSPENDED/BANNED cancels `OFFERED` offers and takes the provider offline, in one transaction with the audit row |
| `GET /v1/admin/audit`                  | staff                     | newest first, filters `entityType`/`entityId`/`action`, paged                                                                                                                          |
| `GET /v1/admin/metrics`                | staff                     | requests/providers by status, online count, open offers, open disputes, reports, today's created/completed                                                                             |
| `GET /v1/admin/live`                   | staff                     | active requests and online providers, positions at **3 decimals**                                                                                                                      |
| `GET/POST /v1/admin/tariffs`           | read staff / write ADMIN+ | a new VERSION closes the previous at `now()` (before insert, or the GiST exclusion refuses it) and carries the hard cap                                                                |
| `GET /v1/admin/disputes`               | staff                     | DISPUTED requests plus ratings that carry a report                                                                                                                                     |
| `POST /v1/admin/requests/{id}/dispute` | staff                     | `DONE -> DISPUTED` through `RequestStateMachine`, reason mandatory                                                                                                                     |
| `POST /v1/admin/requests/{id}/resolve` | staff                     | `DISPUTED -> RESOLVED`, same machine, history + audit                                                                                                                                  |

The existing provider-document and directory moderation routes now accept staff, with the narrower
matrix: a moderator reviews documents and moderates the directory but cannot change a provider's
status or configure requirements. `@Roles` is the first check, the service re-checks, and the UI does
not render the controls the role cannot use.

### 1.2 KL-39 — one position ingest

`PositionIngest.acceptPosition` is now the only entry point for a provider position: throttle →
reduce (3 decimals idle, 5 holding) → **store** → record the window. The socket handler calls it and
broadcasts only on success; the HTTP fallback calls the same method and returns the stored precision.
A database failure means no broadcast and does not consume the five-second window. The socket path
also refuses a principal whose role is not `PROVIDER`, so staff cannot move a provider's marker.

### 1.3 Admin dashboard — `apps/web-admin`

Real OTP sign-in (phone → code read from the API's console channel in dev), access token in module
memory, refresh token in `sessionStorage`, single-flight refresh, refresh-once-on-401, a role gate on
both sign-in and restore. Seven tabs over the routes above, French-first with full Arabic/RTL, a live
map on the same self-hosted PMTiles archive (MapLibre CSP build + same-origin worker + strict CSP in
the admin nginx config), and a catalogue whose missing key throws.

## 2. Evidence — commands and their real output

### 2.1 The API against a real PostGIS container

```
$ pnpm --filter @roadhelp/api exec vitest run --config src/vitest.integration.config.ts test/admin.integration.spec.ts
 ✓ test/admin.integration.spec.ts (7 tests) 42677ms

 Test Files  1 passed (1)
      Tests  7 passed (7)
```

Those seven prove, on the live database: the queue is staff-only and masks the phone; verification is
refused until the required documents are approved and then audited; suspension marks the open offer
`DECLINED`, sets `is_online=false`, and the NEXT dispatch round offers the request to the other
provider only; a tariff version with a cap below the floor is a 400, a valid one closes the previous
version, and a moderator gets 403; a dispute walks DONE → DISPUTED → RESOLVED with history and audit
rows and an early resolve is a 409; a moderator reviews a document and mints its short-lived download
URL but cannot change a provider's status; live positions are `{lat: 36.753, lng: 5.059}` and metrics
count what the database holds.

### 2.2 The dashboard in a real browser

```
$ pnpm --filter @roadhelp/web-admin run test:e2e
  ... admin suite:     8 passed (36.5s)
E2E_EXIT=0
```

The eight: verify a seeded PENDING provider through document approval then verification, and find the
decision in the audit screen; suspend a VERIFIED provider with an open offer and read `DECLINED` from
the database; the live map draws with every `/tiles/` answer 200/206 and axe finds no violations; a
tariff version with the current values is minted and the previous one is closed; a moderator sees no
status controls and the API refuses the action with 403; a dispute opens and resolves from the
customer's report; the login surface is usable in Arabic RTL, axe-clean; every signed-in screen passes
axe.

### 2.3 Unit and quick gate

```
$ pnpm --filter @roadhelp/api run test:unit
 Test Files  22 passed (22)
      Tests  324 passed (324)

$ pnpm --filter @roadhelp/web-admin run test:unit
 Test Files  2 passed (2)
      Tests  8 passed (8)

$ pnpm verify:quick
contract:          ok
secret-scan: clean (393 tracked files checked)
```

### 2.3.1 The tariff rule, after the fix

```
$ curl -s "http://127.0.0.1:4000/v1/tariffs/quote?distanceMeters=10000&vehicleClass=CITADINE"
{"tariffVersion":3,...,"total":{"amountMinor":149400,"currency":"DZD"}}
HTTP 200
```

### 2.4 The full gate

```
$ pnpm verify:full; echo "VERIFY_FULL_EXIT=$?"

Unit, across the workspace:
packages/api-client test:unit:       Tests  37 passed (37)
packages/shared test:unit:           Tests  176 passed (176)
apps/mobile-provider test:unit:      Tests  47 passed (47)
packages/dispatch test:unit:         Tests  95 passed (95)
packages/ui test:unit:               Tests  11 passed (11)
apps/web-admin test:unit:            Tests   8 passed (8)
apps/web-customer test:unit:         Tests  25 passed (25)
apps/worker test:unit:               Tests  40 passed (40)
apps/api test:unit:                  Tests 324 passed (324)

Integration: 13 files, 92 tests against real PostgreSQL+PostGIS and Redis — passed,
including test/admin.integration.spec.ts (7 tests).

compose-smoke: PASS — 24 passed, 0 failed.

Playwright: the customer suite 21 passed (2.0m), the admin suite 8 passed (36.5s).

VERIFY_FULL_EXIT=0
```

Run from Git Bash in this harness rather than the owner's PowerShell; `pnpm verify:full` is the same
script in both (A29).

## 3. The defects found while building, and what each changed

1. **The tariff insert hit the exclusion constraint.** The previous version was closed AFTER the new
   row was inserted; the GiST exclusion is checked at insert time, so a still-open predecessor is an
   overlap even inside one transaction. Closing it first is the fix, found by the integration test.
2. **The dispute screen posted `/open`, which does not exist.** The UI's word and the API's path are
   different vocabularies (`dispute`/`resolve`); the browser test caught the 404.
3. **A test fixture injected `uuid\nINSERT 0 1` as an id.** `psql -t -A` prints the command tag on a
   line after `RETURNING`; the helper now takes the first line only.
4. **The running API did not know `MODERATOR`.** The compose API container mounted only its own
   build output; `@roadhelp/shared` was the image's stale build. The stack now mounts the host's
   shared and dispatch dist too (the same development answer as the API's own mount).
5. **Admin origins were not in the CORS allowlist.** 5174 (compose) and 4175 (Playwright preview)
   were missing, so the dashboard's OTP login failed in the browser while working with curl.
6. **A tariff version without vehicle-class multipliers is an outage.** The multipliers live in
   `tariff_vehicle_classes`, not on the tariff row, and the admin form changes fares only. The first
   version it minted was active and unpriceable: every quote returned 400 "vehicleClassMultipliersBp
   is missing the MOTORBIKE class", and the customer e2e suite caught it as four failing flows. A new
   version now copies its predecessor's multipliers in the same transaction and refuses to exist
   without them; the integration test asserts the rows exist.

## 4. Reviews

### 4.1 code-reviewer

The reviewer ran on the Phase 5 diff and its findings were triaged one by one. The behaviour-changing
ones are in §3 (the tariff multipliers, the latest-document rule, the release path closing the ACCEPTED
offer, the socket `holdingFor` check, the throttle reservation, null-safe audit values, numeric Zod
coercion, directory masking/visibility, the tariff form re-sync, the audit cap). Two of its findings
were about the evidence rather than the code and were fixed the same day:

- **The admin build was broken.** An earlier edit had corrupted `apps/web-admin/index.html`: a comment
  had swallowed the module script, and Vite failed with `parse5 error code eof-in-comment`. The file is
  restored; `docker compose build web-admin` exits 0, and the browser suite was rerun against the
  FRESH bundle. That immediately exposed a duplicate-landmark axe violation the stale bundle had
  hidden; the map region now has its own label.
- **The review surface was narrower than claimed.** axe now runs over every signed-in screen (the
  eighth browser test), and the document download URL is asserted in the integration test rather than
  only described in this report. The document-requirement catalogue has no dedicated screen; that is
  stated in §6 instead of being implied.

### 4.2 security-auditor

The audit was scoped to the Phase 5 diff and its immediate neighbours. Nine findings; six fixed, three
deferred with dated register entries. No finding was a public unauthenticated compromise.

| #   | Severity | Finding                                                                                                                                      | Outcome                                                                                                                                                                                                                                                                                                                                |
| --- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | HIGH     | A provider kept its request-room subscription after releasing or losing a job, so it would receive the replacement provider's position.      | **Fixed.** `RealtimeGateway.evictUserFromRoom` walks the room's sockets, removes only that user's, and drops the memoised join answer. The release path calls it when the request leaves the held statuses; suspension/ban calls it for each cancelled offer's request. A unit test proves eviction + a rejoin re-asking the database. |
| 2   | MEDIUM   | A socket position event ran up to three database reads before the five-second throttle, giving a flooding client an unbounded SQL amplifier. | **Fixed.** A per-socket one-second floor is the first statement of `onPosition`, before any await; the unit test asserts the second immediate event never reaches authorization.                                                                                                                                                       |
| 3   | MEDIUM   | Suspension could race acceptance: a SUSPENDED provider could end up holding an ACCEPTED job.                                                 | **Fixed.** The acceptance transaction takes `FOR SHARE` on the provider row, which conflicts with the administrator's `FOR UPDATE`; either acceptance wins first (the job is held, which suspension keeps by design) or it sees the suspension and refuses. Unit test covers the ineligible row.                                       |
| 4   | LOW      | Minting a document download URL (a national-ID copy) left no audit row.                                                                      | **Fixed.** `provider_document.download_url_issued` is recorded with actor/IP/document/provider; the URL is not stored. Integration test asserts the row.                                                                                                                                                                               |
| 5   | LOW      | The "masked" phone kept seven of nine national digits.                                                                                       | **Fixed.** The mask is now operator prefix + last two digits (`+213 55 … 56`); every assertion updated.                                                                                                                                                                                                                                |
| 6   | LOW      | The socket holding check and write are two statements; a job ending between them can store one fine position.                                | **Deferred — KL-47**, dated, with the one-statement fix named. Not attacker-controlled; needs concurrent proof this suite does not have.                                                                                                                                                                                               |
| 7   | LOW      | `/auth/otp/verify` has no per-IP budget; its per-phone bucket can be burned by a third party (pre-existing).                                 | **Deferred — KL-48** to Phase 6 auth hardening.                                                                                                                                                                                                                                                                                        |
| 8   | LOW      | Admin read endpoints have no per-caller rate limit (staff-only).                                                                             | **Deferred — KL-49**, sized by Phase 7's load run.                                                                                                                                                                                                                                                                                     |
| 9   | LOW      | The browser suite ran on `vite preview`, which served no CSP; the policy existed only in nginx.                                              | **Fixed.** `preview.headers` mirrors `nginx/security-headers.conf`; the e2e now runs under the production policy.                                                                                                                                                                                                                      |

**Controls the auditor verified by reading** (cited in its report): the RBAC matrix is enforced twice
(route metadata and service re-check) and proved for both the allowed and refused path; the global
guard re-reads the account and role from the database on every request; suspension sets
`is_online=false` and cancels OFFERED offers in the same transaction as the audit row; disputes go
through the shared state machine under a request row lock; tariff versions close the predecessor
before insert under an advisory lock and the DB CHECKs enforce the cap; every admin query is
parameterised and every list bounded; the audit table refuses UPDATE/DELETE/TRUNCATE; no XSS sink
exists in the admin SPA and the document URL is scheme-checked before `window.open`; no hard-coded
secrets and generic error bodies; migration 011 is safe on the pinned PostgreSQL 16.

## 5. Registers and decisions

- KL-39 → **RESOLVED** (one ingest; socket stores before it broadcasts; unit tests cover store,
  throttle refusal and a failed write not consuming the window).
- New limits from the reviews: KL-42–KL-44 (the provider app's unrendered screens, MinIO and the
  unused RN testing library, carried from Phase 4), KL-45 (Tifinagh/`name:ar` label coverage),
  KL-46 (the four deferred trust-and-safety roadmap lines), KL-47 (the holding-check/write split),
  KL-48 (OTP verify has no per-IP budget) and KL-49 (admin read endpoints are not rate-limited).
- New assumptions A47–A50 (moderator mandate; suspension keeps a held job; live-map precision; the e2e
  seeds states with SQL but authenticates through the real UI).
- `docs/SECURITY.md` §3 carries the RBAC matrix; `docs/API-DESIGN.md` §7 now documents the routes that
  exist (it previously listed imagined ones).
- `docs/DEVICE-ACCEPTANCE.md` is the step-by-step Android checklist Phase 4 owed.

## 6. What I could not verify, and what is not built

- **Not built in this phase** (roadmap lines deliberately left open rather than faked): SOS
  escalation, repeated-cancellation detection, fake-request throttling, off-app-payment reporting.
  They are `Phase 5` roadmap items that need their own product rules; nothing in the UI pretends they
  exist.
- **Push notifications**: no provider push surface exists; the checklist marks it N/A until Phase 6.
- **The provider app on a device**: still unverified (KL-41); `docs/DEVICE-ACCEPTANCE.md` is the
  checklist for the owner's own phone.
- **MinIO**: unreachable here (KL-43), so the document viewer's download URL is exercised in the API
  tests against the in-memory adapter, not against bytes in object storage.
- **The socket eviction and the suspension/acceptance serialisation are proved at the unit level,
  not under a live race.** There is no socket e2e: the gateway test drives a fake Socket.IO server and
  asserts that only the released principal leaves and that a rejoin re-asks the database. The
  acceptance test asserts the `FOR SHARE` statement is issued between the request lock and the offer
  update, and that an ineligible row prevents the update; a two-connection integration race is Phase 7
  work.
- **Document-requirement configuration has no dedicated screen.** The rules are rows in
  `document_requirements`, managed through the ADMIN-only `document-requirements` routes; the queue
  and its document panel consume whatever the configured rules say. The dashboard does not render a
  disabled placeholder for a configuration screen that does not exist.
- **The admin map on a slow network**: the e2e runs against localhost; range-request behaviour under
  loss is not measured here.

## 7. Where things live

- API: `apps/api/src/admin/`, migration `011-moderator-and-dispute-index.cjs`,
  `apps/api/src/audit/audit-log.service.ts`
- KL-39: `apps/api/src/realtime/position.ingest.ts`, `realtime.gateway.ts`,
  `apps/api/src/dispatch/provider-jobs.controller.ts`
- Dashboard: `apps/web-admin/src/{App.tsx,api/,screens/,map/,i18n/}`, `apps/web-admin/nginx/`
- Tests: `apps/api/test/admin.integration.spec.ts`, `apps/web-admin/e2e/`

## 8. Commits in this phase

- `3206c14` `feat(realtime): store socket positions once and revoke access when the job ends`
- `604bfaf` `feat(admin): add the staff API for verification, tariffs, disputes and audit`
- `ae634b5` `feat(web-admin): build the operator dashboard on the real stack`
- `0cf4c1c` `test(admin): prove the dashboard flows in a real browser`
- this commit: `docs: record Phase 5, its reviews and the device checklist`
