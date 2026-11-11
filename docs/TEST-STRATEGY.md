# Testing Strategy — RoadHelp DZ (نجدة الطريق)

- **Status**: Draft for approval (Phase 0)
- **Date**: 2026-11-09
- **Owner**: Founding engineering team
- **Companion to**: `AGENTS.md` (constitution), `docs/ARCHITECTURE.md` (shape),
  `docs/INTEGRATIONS.md` (external adapters), `docs/KNOWN-LIMITS.md` (what we cannot prove).

A test is worth writing only if some future change can make it fail. Each test names the behaviour
it protects, and that behaviour is something a reviewer can break on purpose.

---

## 1. Test pyramid

```mermaid
flowchart TB
    subgraph layers["Layers (fewest to most)"]
        E2E["E2E — Playwright<br/>customer PWA flow, Arabic RTL + French"]
        LOAD["Load — k6<br/>200 providers / 500 requests"]
        INT["Integration — Testcontainers<br/>PostgreSQL+PostGIS, Redis"]
        UNIT["Unit — Vitest<br/>pure rules: money, state machine, tariff, adapters via mocks"]
    end
```

| Layer                   | Tool                                                                                      | Where it runs                                             | Runtime budget |
| ----------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------- | -------------- |
| Unit                    | Vitest, `*.spec.ts`                                                                       | every dev machine, every PR (pure Node/jsdom, no Docker)  | seconds        |
| Integration             | Vitest + Testcontainers (PostgreSQL 16 + PostGIS 3.4, Redis 7), MSW for HTTP adapters     | machines with Docker, CI with Docker service              | 2–5 min        |
| E2E                     | Playwright (Chromium + WebKit) against the real PWA served by `docker compose`            | locally before release; CI on `main` and release branches | 5–10 min       |
| Load                    | k6 (`scripts/load/k6/*.js`) against the compose stack or staging, driven by the simulator | on demand and per phase report                            | 10–20 min      |
| Contract (integrations) | Vitest + MSW replaying recorded HTTP fixtures (`apps/api/test/fixtures/**`)               | same machines as unit tests, no network                   | seconds        |

Two placement rules:

1. **Money and state transitions are unit-tested without a database.** `packages/shared` holds the
   pure rules, so the tariff formula and the request state machine are provable in milliseconds.
2. **Concurrency and SQL correctness are integration-tested only.** No test claims a row lock works
   by mocking the database. If the database's guarantee is the feature, the database is in the test.

---

## 2. The `verify:quick` / `verify:full` contract

Root `package.json` scripts:

```json
{
  "scripts": {
    "typecheck": "pnpm -r --if-present typecheck",
    "lint": "eslint . --max-warnings 0",
    "format:check": "prettier --check .",
    "test:unit": "vitest run",
    "test:integration": "vitest run --config vitest.integration.config.ts",
    "test:contracts": "vitest run --config vitest.contracts.config.ts",
    "test:e2e": "playwright test",
    "build": "pnpm -r --if-present build",
    "coverage:gate": "node scripts/coverage-gate.mjs",
    "verify:quick": "pnpm typecheck && pnpm lint && pnpm format:check && pnpm test:unit",
    "verify:full": "pnpm verify:quick && pnpm build && pnpm test:integration && pnpm test:e2e && pnpm coverage:gate"
  }
}
```

| Script              | Includes                                                                                                                                     | Docker required                   | Budget          |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | --------------- |
| `pnpm verify:quick` | typecheck (all workspaces, strict), ESLint (`--max-warnings 0`), Prettier check, Vitest unit + contract tests (pure, fixtures replayed only) | **No**                            | **under 3 min** |
| `pnpm verify:full`  | everything in `verify:quick`, production build, integration tests (Testcontainers), Playwright E2E, coverage gate                            | **Yes** — Docker Engine reachable | under 25 min    |

`verify:quick` is enforced by the Stop hook (AGENTS.md §4). It stays fast and pure because:

- Unit and contract tests run in-process; nothing pulls images, starts a container, or binds a port.
- No test in the quick set reaches a non-loopback host. A test that needs HTTP has its HTTP mocked
  (MSW) or it is an integration test. There is no third option.
- No test waits on wall-clock time; clocks are injected (see §5).
- If `verify:quick` exceeds 3 minutes in CI, that is a build break exactly like a red test.

`verify:full` is the Definition of Done for every phase (AGENTS.md §3) and runs on every push to
`main`. Run it as:

```bash
docker info                 # confirm Docker is up
pnpm verify:full            # paste output into docs/PHASE-REPORTS/phase-N.md
```

Testcontainers starts PostgreSQL and Redis by itself; only E2E-driven local runs want `pnpm infra:up`
first (§8).

---

## 3. Layout and naming

```text
packages/shared/src/tariff.spec.ts                 # unit test next to the source file
packages/shared/src/request-state-machine.spec.ts
apps/api/src/dispatch/offer.service.spec.ts        # unit, ports mocked
apps/api/test/dispatch.integration.spec.ts         # integration, Testcontainers
apps/api/test/simulator.integration.spec.ts       # the Phase 2 acceptance profile
apps/api/test/health.integration.spec.ts          # the public routes, with the guard global
apps/api/test/webhooks.spec.ts
apps/web-customer/e2e/request-flow.spec.ts         # Playwright
apps/web-customer/e2e/a11y.spec.ts
scripts/load/k6/dispatch.js                        # k6
```

- Unit tests: `<name>.spec.ts` in the same directory as the file under test.
- Integration tests: `apps/api/test/*.spec.ts` (one file per risky boundary), plus
  `apps/worker/test/*.spec.ts` for job processors.
- Names read as sentences: `clamps a price above the tariff hard cap to the cap`,
  `rejects a second provider accepting the same offer`. `it('works')` is a review failure.
- **One behaviour per test.** If the name needs "and", it is two tests.
- **Arrange–Act–Assert** with a blank line between the sections. Helpers (`makeRequest()`,
  `seedProvider()`) hold the arrange; the assert is one expectation wherever possible.

---

## 4. Mandatory test cases — the checklist the team is judged against

Every ID below must exist as named, green tests. A reviewer checks this table against the PR's test
files; a missing row blocks the merge.

| ID   | Required coverage                                                                                                                                                                                                                   | Location                                                                                                                                                                                                  | Level              |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| M-01 | Every money computation: base fare, per-km, vehicle class, night surcharge, remote surcharge, rounding to centimes, price-snapshot immutability                                                                                     | `packages/shared/src/tariff.spec.ts`                                                                                                                                                                      | unit               |
| M-02 | Tariff hard cap: a price above the cap is clamped and the clamp is recorded; raising the cap never mutates an existing price snapshot                                                                                               | `tariff.spec.ts` + `apps/api/test/tariff.spec.ts`                                                                                                                                                         | unit + integration |
| M-03 | Every **legal** transition of the request state machine succeeds and emits its documented event                                                                                                                                     | `packages/shared/src/request-state-machine.spec.ts`                                                                                                                                                       | unit               |
| M-04 | Every **illegal** transition throws `IllegalTransitionError` — assert the full transition matrix, including `CANCELLED → *`, `DONE → ACCEPTED`, `RESOLVED → DONE`                                                                   | same file                                                                                                                                                                                                 | unit               |
| M-05 | Double acceptance: two providers accept the same offer simultaneously — exactly one `200`, one `409`, exactly one `ACCEPTED` offer row, exactly one provider on the request                                                         | `apps/api/test/dispatch.integration.spec.ts` (Testcontainers: two providers racing on two offers of one request) and `apps/api/test/simulator.integration.spec.ts` (500 requests, zero double acceptance) | integration        |
| M-06 | Request-creation idempotency: same `Idempotency-Key` + same body returns the same request id, one row, one dispatch job; same key + different body returns `409`                                                                    | `apps/api/test/idempotency.integration.spec.ts` (replay, and two callers racing on one key)                                                                                                               | integration        |
| M-07 | RBAC denial at **each** role boundary: customer → accept offer (denied), provider → another provider's job (denied), unverified provider → offers (denied), partner `READ_ONLY` → write (denied), non-admin → admin routes (denied) | `apps/api/test/rbac.spec.ts`                                                                                                                                                                              | integration        |
| M-08 | Webhook HMAC: valid signature accepted; tampered body `400`; wrong secret `400`; replayed timestamp/nonce `409`                                                                                                                     | `apps/api/test/webhooks.spec.ts`                                                                                                                                                                          | unit + integration |
| M-09 | Rate limiting: OTP per phone and per IP, partner API per key, tracking ingest per provider — `429` with `Retry-After`, and a locked-out provider can still accept a live job it already holds                                       | `apps/api/test/rate-limit.spec.ts`                                                                                                                                                                        | integration        |
| M-10 | Retention purge actually deletes: rows older than the retention window are gone (count before/after), a fresh row survives, an audit entry is written per run                                                                       | `apps/api/test/retention.spec.ts`                                                                                                                                                                         | integration        |
| M-11 | Directory duplicate detection: a duplicate (same or near name + near coordinates) is flagged for moderation; a distinct nearby entry is accepted                                                                                    | `apps/api/test/directory.duplicates.spec.ts`                                                                                                                                                              | integration        |
| M-12 | Offer lifecycle: offer expires on the injected clock, re-dispatch advances the fairness counter, N attempts then admin escalation, and no provider is offered the same job twice in a row                                           | `apps/api/test/dispatch.offer-lifecycle.spec.ts`                                                                                                                                                          | integration        |

The table is the floor, not the ceiling: anything touching money, authorization, the state machine,
or concurrency needs a test even if it is not listed.

---

## 5. Flakiness policy

1. **No arbitrary sleeps.** `await new Promise(r => setTimeout(r, 2000))` and `waitForTimeout` are
   banned in unit and integration tests. Wait on a condition: `vi.waitUntil(...)`,
   `await expect(page.getByRole(...)).toBeVisible()`, or poll the database on a short interval.
2. **Deterministic time.** Time-based behaviour (offer timeout, retention window, night-surcharge
   cutoff, token expiry) reads the injected `Clock` port (`packages/shared/src/clock.ts`,
   `now(): Date`). Tests advance time explicitly with `vi.useFakeTimers()` or a `FakeClock`.
3. **No network in unit tests.** HTTP clients and adapters are replaced by port mocks or MSW
   handlers; `test:unit` runs with no egress.
4. **Retries only in E2E.** `playwright.config.ts` sets `retries: 2` on CI and `0` locally; Vitest
   sets `retry: 0` everywhere. A retry that makes a failing test green hides a bug.
5. **A failing test is fixed or quarantined — never disabled silently.** `test.skip` and `test.only`
   are rejected by lint in CI. Quarantine means an entry in `apps/api/test/quarantine.json` with the
   test name, reason, owner and a **date**; quarantined entries expire after 14 days, after which the
   build fails until the test is fixed or removed with an ADR.

---

## 6. Coverage targets and the no-drop gate

| Scope                                                                        | Lines               | Branches | Functions |
| ---------------------------------------------------------------------------- | ------------------- | -------- | --------- |
| `packages/shared` — money, tariff, state machine, i18n keys                  | **100%**            | **100%** | 100%      |
| `apps/api` business logic (dispatch, requests, tariff, auth, partner, admin) | 80%                 | 80%      | 80%       |
| `apps/worker` job processors                                                 | 70%                 | 70%      | 70%       |
| `packages/ui` and `apps/web-*`                                               | no numeric gate yet | —        | —         |

- Thresholds live in `vitest.config.ts` / `vitest.integration.config.ts`. Generated code, DTOs,
  migrations and `main.ts` are excluded, and every exclusion is listed in the config so it is visible.
- `scripts/coverage-gate.mjs` additionally fails when any covered directory falls below its value on
  merged `main`. Coverage that drops is a build break, not a warning.
- 100% on `packages/shared` is deliberately strict: pure functions with no branch value need a test,
  and an intentional exception requires an ADR naming the file and the line.

---

## 7. Accessibility and RTL

- **axe on every key screen.** `apps/web-customer/e2e/a11y.spec.ts` runs
  `new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()` after the flow reaches each
  screen. Any violation fails the suite; an accepted exception is an ADR plus a dated entry in
  `docs/KNOWN-LIMITS.md` — never an inline `disable`.
- **RTL visual checks.** The `ar-rtl` Playwright project (`locale: 'ar-DZ'`, app sets `dir="rtl"`)
  captures `toHaveScreenshot()` baselines of the request, price and tracking screens, committed under
  `apps/web-customer/e2e/**/__snapshots__`. A pixel diff beyond the configured threshold fails the
  build — this is how mirrored-layout regressions are caught.
- **Both languages, always.** Every flow spec runs twice, under projects `ar-rtl` and `fr`
  (`locale: 'fr-DZ'`). `pnpm test:i18n-parity` fails on a missing key or an untranslated string so
  Arabic and French cannot drift apart silently.
- Lighthouse accessibility ≥ 90 is measured per release, per the PWA quality target.

---

## 8. Running E2E locally

```bash
docker compose -f compose/docker-compose.yml up -d   # postgres+postgis, redis, minio, osrm, api, worker, web-customer
pnpm db:migrate
pnpm seed                # verified providers around Algiers/Oran/Constantine + directory entries
pnpm test:e2e            # Playwright drives the real PWA at http://localhost:5173
```

- The suite exercises **request → accept → track → finish** against the real API, database and
  dispatch engine. Provider-side steps (accept, start navigation, arrive, complete) call the same
  REST endpoints the Expo app calls, through Playwright's request context with a seeded provider
  token — same auth, same idempotency, no special test-only path.
- `PLAYWRIGHT_BASE_URL` points at the compose-served PWA; no mock server sits in the request path, so
  the suite also proves that `docker compose up` actually works.
- To iterate one spec while the stack is already up: `pnpm test:e2e -- --grep "request flow"`.

---

## 9. What cannot be tested — and how we record it

These are covered only as far as honesty allows. Each has a dated entry in `docs/KNOWN-LIMITS.md`
with a reason and a re-test trigger; this document never claims otherwise:

- **Live SMS / OTP delivery** to a real `+213` number: no provider account or contract. Covered by
  contract tests with recorded fixtures only (see `docs/INTEGRATIONS.md` §3.1).
- **Live payment**: the adapter is designed behind a flag, disabled, and no acquirer or confirmed
  public mobile-payment API exists yet.
- **Real GPS hardware**: test positions are injected; radio accuracy, cold-start time and drift are
  device properties we do not simulate.
- **Real device background location**: the Expo background-location path is exercised through its
  queue/upload logic in unit tests and on a developer's physical device during the pilot, not in CI.
- **Real weak-network behaviour on Algerian mobile networks**: E2E uses Chromium network throttling
  as an approximation; 3G/Edge behaviour on the ground is a pilot observation, not a test result.

The constitution's rule applies (AGENTS.md §2): if it cannot run, say so in plain words and record
it. Never a green checkmark that stands for nothing.

---

## 10. Test data and the simulator

`pnpm simulate` is the single source of fake reality: fake providers with plausible capability
profiles moving along **real roads** (routes seeded from the Geofabrik extract through the local
OSRM), and fake customers raising requests at a scripted rate around Algiers, Oran and Constantine.

- **Demo mode** (`pnpm simulate:demo`): about 20 providers at human speed, drives the demo and seed
  screens.
- **Load mode** (`pnpm simulate:load --providers 200 --requests 500`): the target profile —
  **200 concurrent providers and 500 requests** — used by the k6 scripts, run before every phase
  report and after any change to dispatch or pricing.
- The simulator shares the production dispatch path (same API, same queues, same database), so its
  numbers measure the real system rather than a mock of it.
- Each run records and pastes into the phase report as evidence: p95 offer→accept latency,
  acceptance rate, dispatch time, error rate, and any k6 threshold that failed.

A load-test threshold failure blocks the phase exactly like a failing test does.
