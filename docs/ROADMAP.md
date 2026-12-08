# Roadmap and Backlog — RoadHelp DZ

- **Status**: Draft for approval (Phase 0)
- **Date**: 2026-11-09
- Sequencing rule: a phase starts only when the previous one is **done** (Definition of Done in
  `AGENTS.md` §3), and each phase is executed with a single verifiable `/goal`.

---

## 1. Phase overview

```mermaid
gantt
    title RoadHelp DZ - phases (indicative, not a commitment on dates)
    dateFormat YYYY-MM-DD
    axisFormat %b
    section Plan
    Phase 0 Plan & scaffold            :a0, 2026-11-09, 14d
    section Core
    Phase 1 Core domain                :a1, after a0, 18d
    Phase 2 Dispatch & realtime        :a2, after a1, 20d
    section Clients
    Phase 3 Customer PWA               :a3, after a2, 18d
    Phase 4 Provider app               :a4, after a3, 18d
    section Operations
    Phase 5 Admin & trust/safety       :a5, after a4, 15d
    section Integration
    Phase 6 Adapters, notifications, partner API :a6, after a5, 20d
    section Hardening
    Phase 7 Hardening                  :a7, after a6, 20d
    section Hand-off
    Phase 8 Documentation & demo       :a8, after a7, 12d
```

> The durations above are **placeholders** for a single founding engineer working part-time on this.
> They are not commitments. `docs/ASSUMPTIONS.md` records this. What is verifiable is the acceptance
> criteria, not the estimate.

---

## 2. Phases and acceptance criteria

### Phase 0 — Plan and scaffold _(this phase)_

**Outputs (all written, this document set):**
`AGENTS.md`, `docs/PRD.md`, `docs/ARCHITECTURE.md`, `docs/ADR/`, `docs/DATA-MODEL.md`,
`docs/API-DESIGN.md`, `docs/SECURITY.md`, `docs/TEST-STRATEGY.md`, `docs/LEGAL-CHECKLIST.md`,
`docs/ROADMAP.md`, `docs/ASSUMPTIONS.md`, `docs/KNOWN-LIMITS.md`, `docs/INTEGRATIONS.md`.

**Deliverable:** the repository scaffold is real and working — pnpm monorepo, tsconfig/eslint/prettier
presets, `verify:quick` / `verify:full` scripts, `docker compose` bringing up PostGIS/Redis/MinIO/OSRM/
Prometheus/Grafana, `.env.example`, Makefile, GitHub Actions CI, PR and issue templates,
`CONTRIBUTING`, `CODE_OF_CONDUCT`, `SECURITY.md`, `CHANGELOG`, `LICENSE` placeholder, `.gitignore`.

**Exit criteria:** `pnpm install` works, `pnpm verify:quick` is green, `docker compose up` reaches
healthy, and every command output in `docs/PHASE-REPORTS/phase-0.md` is real. **Then STOP and ask for
approval.**

### Phase 1 — Core domain

Schema + reversible migrations for the whole data model; auth (OTP + RBAC + rotating refresh tokens);
tariff engine with the hard cap; the request state machine with legal-transition tests; the community
directory CRUD with moderation.

**Acceptance:** all migrations apply and roll back cleanly (`down` returns the previous schema);
`pytest`-grade unit tests prove the tariff formula and every legal and illegal transition; an OTP
login works end to end against the running stack; `verify:full` green; `code-reviewer` and
`security-auditor` findings fixed; `docs/PHASE-REPORTS/phase-1.md` written with command output.

### Phase 2 — Dispatch and realtime

PostGIS nearest-eligible-provider search, OSRM routing, sequential/small-batch offers with timeouts and
fairness, re-dispatch on decline/no-response, Socket.IO live tracking, idempotent request creation.

**Acceptance (this is the phase where correctness is hardest):** the double-acceptance concurrency test
proves exactly one winner among simultaneous acceptances; the idempotency test proves the same
`Idempotency-Key` never creates two requests; the simulator moves **200 providers and 500 requests**
through the real dispatch path with no double-booking and no lost offer; `verify:full` green; phase
report with the simulator's output.

### Phase 3 — Customer PWA

Full request flow in the PWA: problem type, vehicle class, location with manual pin, destination
choice, price-before-confirmation, live tracking, ETA, call/share, cancel with the fee dialog,
rating and report, emergency numbers, SOS, offline queue.

**Acceptance:** Playwright drives `request → accept → track → finish` in **Arabic RTL** and in
**French**; the offline queue survives a killed connection and retries with the idempotency key;
Lighthouse PWA and accessibility scores are **≥ 90** for both locales; `verify:full` green.

**Status: complete (2026-11-14).** `docs/PHASE-REPORTS/phase-3.md` carries the evidence: 14/14
Playwright tests against the running stack in Arabic RTL and French (including axe), Lighthouse
accessibility = 100 and pwa = 100 (seo = 63, deliberately — `robots.txt` disallows a login-gated SPA),
and `pnpm verify:full` exiting 0. Two pieces are recorded as open rather than faked: the map's
place-name labels (KL-34, resolved by removing the third-party glyph dependency) and the public
reader for a minted share link (KL-40). The customer PWA is no longer a shell (KL-04 closed for
`apps/web-customer`).

### Phase 4 — Provider app

Expo app: onboarding with document upload, PENDING/VERIFIED/SUSPENDED states, online/offline toggle,
background location with a battery-aware policy, offer accept/decline with timeout, navigation
hand-off, job state transitions, informational earnings history, staging suggestions.

**Acceptance:** the app runs on a real Android device or emulator; the accept/decline race is answered
identically to the web path; background location is verified on a real device **or** recorded in
`docs/KNOWN-LIMITS.md` as unverified; `code-reviewer` findings fixed.

**Status 2026-12-07: implementation complete, reviewed and gated; device acceptance OUTSTANDING.** The
app is in the workspace and its typecheck, lint and 47 unit tests run inside `pnpm verify:quick`. The
accept/decline race is the same server route the web path uses (the guarded UPDATE, ADR-0015), and
the provider-portal routes it calls have 10 integration tests against real PostGIS. What the roadmap
asks for first — "runs on a real Android device or emulator" — has NOT happened: no device or
emulator exists in this environment, and the untested native behaviours are enumerated in KL-41.
Phase 4 is not claimed complete until that run exists.

### Phase 5 — Admin dashboard and trust & safety

Verification queue with document viewer, live map, tariff management, disputes and reports,
ban/suspend, audit log viewer, metrics, directory moderation, repeated-cancellation detection,
fake-request throttling, off-app-payment reporting, SOS escalation.

**Acceptance:** an admin can take a provider from `PENDING` to `VERIFIED`, suspend them, and every one
of those actions appears in the audit log; the trust-and-safety signals are derived by a scheduled job,
not hard-coded; `security-auditor` findings fixed (this phase is security-critical).

**Status 2026-12-08: implementation complete and gated; device acceptance of the provider app is
still owed (Phase 4's KL-41).** The dashboard has the verification queue over admin-configurable
document requirements, the live map on the Phase 4 tile pipeline, tariff versioning with the hard
cap, disputes and reports, ban/suspend (with the offer-cancellation integration test), the audit-log
viewer, metrics, directory moderation, and RBAC between `ADMIN` and `MODERATOR`. KL-39 is closed: the
socket and HTTP position paths now share one ingest that stores before it broadcasts. SOS escalation,
repeated-cancellation detection, fake-request throttling and off-app-payment reporting are NOT built
in this phase and are recorded as open scope in the register/report rather than faked.

### Phase 6 — Adapters, notifications, partner API and webhooks

SMS/OTP + email fallback, FCM and Web Push, payment adapter behind the flag, partner keys with scopes
and rate limits, OpenAPI published, sandbox mode, HMAC webhooks with the outbox, contract tests with
recorded fixtures.

**Acceptance:** every adapter has a contract test that replays recorded HTTP fixtures and passes with
the network disabled; a partner key can create a request and receive its webhook events end to end in
sandbox; replay rejection is tested; `docs/INTEGRATIONS.md` honestly states `verified-contract-only`
for anything not tested live; `security-auditor` findings fixed.

### Phase 7 — Hardening

Security review, performance work, load tests (k6), accessibility, i18n polish, observability,
backups and a **restore drill**.

**Acceptance:** a `pg_dump` restore is performed and the runbook records the actual output; load-test
numbers are stated with the machine they came from; a11y checks pass in both locales; Grafana
dashboards show dispatch latency, offer acceptance and price-cap hits; `security-auditor` findings
fixed.

### Phase 8 — Documentation and hand-off

README, runbooks, published OpenAPI, partner integration guide, architecture wiki, demo script,
partner/investor one-pager, `docs/KNOWN-LIMITS.md` reviewed end to end.

**Acceptance:** a reviewer can clone, `docker compose up`, seed and run the demo from the README
alone; the one-pager contains only figures that were actually measured during earlier phases.

---

## 3. Backlog (epics, in priority order)

| #    | Epic                                                                    | Phase | Notes                   |
| ---- | ----------------------------------------------------------------------- | ----- | ----------------------- |
| B-01 | Monorepo scaffold + tooling + CI                                        | 0     | this phase              |
| B-02 | docker-compose stack (PostGIS, Redis, MinIO, OSRM, Prometheus, Grafana) | 0     |                         |
| B-03 | Map pipeline: Geofabrik extract → PMTiles + OSRM graph                  | 0/7   | scripted, not committed |
| B-04 | Migrations for the full data model + typed schema                       | 1     |                         |
| B-05 | OTP auth, RBAC, token rotation                                          | 1     |                         |
| B-06 | Tariff engine + hard cap + versioning                                   | 1     |                         |
| B-07 | Request state machine (shared package)                                  | 1     |                         |
| B-08 | Community directory + moderation + duplicate detection                  | 1     |                         |
| B-09 | Dispatch: PostGIS candidates + OSRM + offers + fairness                 | 2     |                         |
| B-10 | Realtime: Socket.IO rooms, tracking, re-sync                            | 2     |                         |
| B-11 | Idempotency + outbox + concurrency backstops                            | 2     |                         |
| B-12 | Simulator: 200 providers on real roads + 500 requests                   | 2     | also used by load tests |
| B-13 | Customer PWA flow + offline queue + SOS                                 | 3     |                         |
| B-14 | i18n (ar RTL / fr) + RTL design system                                  | 3     |                         |
| B-15 | Provider app + background location + documents                          | 4     |                         |
| B-16 | Admin dashboard + audit log + metrics                                   | 5     |                         |
| B-17 | Trust & safety signals                                                  | 5     |                         |
| B-18 | Notification adapters (SMS, email, FCM, Web Push)                       | 6     |                         |
| B-19 | Partner API + keys + rate limits + webhooks + sandbox                   | 6     |                         |
| B-20 | Retention purge job + export/delete endpoints                           | 6/7   |                         |
| B-21 | Load tests + performance tuning                                         | 7     |                         |
| B-22 | Backup + restore drill + runbooks                                       | 7     |                         |
| B-23 | Architecture wiki + partner guide + one-pager                           | 8     |                         |

## 4. Risks to the plan itself

| Risk                                   | Effect                                                              | Mitigation                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Docker unavailable on the dev machine  | Integration tests and compose never run; Phase 0 exit criteria fail | Documented in `docs/KNOWN-LIMITS.md`; owner runs the documented install step (see the Phase 0 report) |
| Playwright browser download blocked    | E2E cannot run locally                                              | Same treatment; CI caches browsers                                                                    |
| SMS account never obtained             | OTP stays `verified-contract-only` forever                          | Email OTP fallback is built and is the tested path                                                    |
| OSRM extract too large for the machine | Local routing falls back                                            | Straight-line fallback behind a flag with a loud warning, never silent                                |
| Legal blocker unresolved               | Provider licensing cannot be asserted                               | The app records documents and never asserts validity; launch is the owner's decision                  |

## 5. Decision log (only the owner can answer these)

| Question                                          | Blocks                   | Status                   |
| ------------------------------------------------- | ------------------------ | ------------------------ |
| Licence terms (deliberately deferred per Phase 0) | first public commit      | **Pending — owner**      |
| Legal entity / non-profit form                    | launch, partner contract | Pending — owner + lawyer |
| Launch region for the field pilot                 | Phase 8 demo             | **Pending — owner**      |
| Contact Yassir or not                             | commercial track         | **Pending — owner**      |
| Branding, name and logo                           | marketing                | Pending — owner          |

---

## 6. How each phase is executed

One `/goal` per phase, stated so that the verification hook can judge it, e.g.:

```text
/goal Complete Phase 1 of docs/ROADMAP.md: all migrations apply and roll back cleanly, auth and RBAC
and the tariff engine and the request state machine are implemented with tests, pnpm verify:full is
green, code-reviewer and security-auditor findings are fixed, docs/PHASE-REPORTS/phase-1.md is written
with the command outputs as evidence.
```

The definition of done is the acceptance criteria in §2, not the word "done".
