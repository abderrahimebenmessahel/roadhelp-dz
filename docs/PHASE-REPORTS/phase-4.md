# Phase 4 report — Provider app, KL-37, KL-40

- **Date**: 2026-11-18 (implementation), gate re-run 2026-12-07
- **Scope**: `docs/ROADMAP.md` Phase 4; KL-37 (token storage + real auth flow); KL-40 (public share-token
  read endpoint + its PWA page).
- **Status**: **implementation complete and gated; the roadmap's device acceptance is OUTSTANDING.**
  Read §6 before treating anything here as "the provider app works".

## 0. The honest summary first

- **What can be claimed**: the API routes exist and are covered by unit and integration tests against
  real PostGIS; the typed client and the committed OpenAPI contract agree (the parity test enforces
  it); the customer PWA has a real OTP login and holds its tokens in memory + `sessionStorage`; the
  share link resolves to a PWA page that renders the trip in Arabic and French; the Expo app
  typechecks, lints and passes 47 unit tests inside `verify:quick`.
- **What must not be claimed**: that the provider app works on a phone. No device, emulator or Metro
  client exists in this environment. Background location, permission prompts, push and the native
  navigation hand-off are **unverified** (KL-41). No screen of the app is rendered by a test (KL-42).
  MinIO is not reachable here, so the document-upload PUT is untested end to end (KL-43).
- **Seven real defects were found while building and reviewing, not while reading them in a
  document** (each is §3):
  1. the minted share URL pointed at the API (`…/trips/{token}/live`), so a recipient would have
     received JSON even once the route existed — the URL now points at the PWA (`CUSTOMER_APP_URL`);
  2. the provider job-status route's vocabulary omitted `LOADING`, though the state machine and
     migration 007 both allow `ARRIVED → LOADING → DONE`; a tow truck had no word for "the car is
     aboard" (fixed in the route, the client type, the OpenAPI schema — with a regression test);
  3. the public trip route coarsened the provider's position with `holding=true` (five decimals,
     ~1 m) while every document said three (~110 m); a forwardable link now gets the idle precision;
  4. the availability switch flipped a LOCAL boolean and never called the server, so the app could
     say "online" while the platform still considered the provider offline — it now sends the PATCH
     and shows the state the server stored;
  5. the provider app never exchanged its refresh token: fifteen minutes into a shift every call
     answered 401 and the only cure was a restart — every call now goes through one `apiRequest`
     that refreshes once and retries;
  6. the lost-race and refused-refresh checks read `error.code`/`error.status` at the top level,
     but the client throws `ApiError` with those fields under `problem` — so a real lost race showed
     "something went wrong" and a revoked refresh did not always sign out; both now read through one
     `api/errors.ts`, tested against the real class;
  7. the offline queue flushed before the tab had exchanged its refresh token, so a replayed
     request was sent unauthenticated, refused, and kept forever — the flush now waits for the
     session (caught by e2e, not by a unit test with a fake session).
- **The short version of KL-37/KL-40**: both are closed; KL-37 carries a stated residual (a browser
  cannot hide a token from its own JavaScript — what changed is the lifetime and the blast radius).

## 1. What was built

### 1.1 API routes (new)

| Route                                         | Auth                       | Rule it enforces                                                                                                                                                                                         |
| --------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/trips/{shareToken}/live`             | none, 60/min per address   | the token is the only key; unknown and expired answer identically; payload is status, provider name, class, pickup, coarse position, ETA — no phone, identity, price, address, request id or provider id |
| `GET /v1/providers/me/earnings?month=YYYY-MM` | bearer, PROVIDER, VERIFIED | the caller's own accepted offers, completed in a half-open month window, summed from the frozen snapshots                                                                                                |
| `GET /v1/providers/me/staging-suggestions`    | bearer, PROVIDER, VERIFIED | demand aggregated from `service_requests` in ~1.1 km cells, filtered by the caller's own class — never a provider's position                                                                             |

Shared scope helper `apps/api/src/dispatch/provider-scope.ts`: three distinct 403s (not a provider /
no provider row / not VERIFIED), used by all three provider routes, because a scope check that drifts
is an authorization bug.

The share route now mints `${CUSTOMER_APP_URL}/trips/{token}` (new env var, default
`http://localhost:5173`, validated at boot). The PWA reads the token from its own path.

### 1.2 Contract and client

`openapi.yaml` gained the three paths, `TripLive`, `ProviderEarnings`, `StagingSuggestions`,
`ProviderClass`, `ProviderStatus`, the `ShareToken` and `Month` parameters, and `LOADING` in
`ProviderJobStatus`. `packages/api-client` gained `readTripLive`, `readProviderEarnings`,
`readStagingSuggestions`, the `ProviderAvailability`/`StoredProviderAvailability` pair and a real
`setProviderAvailability` (PATCH, not a POST in disguise), and the client type aliases were renamed
to match the spec (`ProviderClassName → ProviderClass`). The bidirectional parity test covers both
directions, and the trip read sends no token even when the client holds one — asserted against the
real class, because the transport used to attach it anyway.

### 1.3 Customer PWA — KL-37

- `src/api/session.ts`: the real OTP flow (`requestCode`, `verifyCode`, `refreshSession`, `signOut`),
  access token in module memory only, refresh token in `sessionStorage`, single-flight refresh,
  refused refresh signs out, logout revokes server-side.
- `src/auth/AuthPanel.tsx` + `useSession.ts`: phone → code, no account-enumeration hint, the panel
  appears when a route answers 401 and the interrupted action is retried after sign-in.
- `src/api/base.ts`: the transport primitives, so the base URL and the error shape live in one place
  and `client.ts`/`session.ts` do not import each other.

### 1.4 Customer PWA — KL-40

`src/router.ts` (two routes, no router dependency), `src/trips/TripPage.tsx` (public page, no
session, refreshed on demand, both locales), e2e `trip-page.spec.ts` (cold open with no login, the
identical-404 sentence, French switch, zero console errors and zero CSP reports).

### 1.5 Provider app — `apps/mobile-provider`

Expo SDK 52 / React Native 0.76.9, in the pnpm workspace, gated by `typecheck`/`lint`/`test:unit`.

| Concern                                                                   | File                    | Tests |
| ------------------------------------------------------------------------- | ----------------------- | ----- |
| OTP + keystore session                                                    | `src/api/session.ts`    | 8     |
| Offer deadline, lost race                                                 | `src/api/offers.ts`     | 9     |
| Next job step (tow loads, others work in place)                           | `src/api/job.ts`        | 5     |
| Tracking policy (3 decimals idle / 5 holding; cadence; torn down offline) | `src/api/location.ts`   | 7     |
| Navigation hand-off URLs (coordinates only)                               | `src/api/navigation.ts` | 3     |
| Month arithmetic, formatting, ranking                                     | `src/api/history.ts`    | 7     |
| Catalogue completeness, both locales                                      | `src/i18n/messages.ts`  | 5     |

Screens: `AuthScreen`, `StatusScreen` (verification + document upload through the storage adapter),
`OffersScreen`, `JobScreen`, `MoneyScreen`, `WaitingPointsScreen`, composed by `src/App.tsx` with the
availability toggle. All logic with a rule in it lives outside the components (see §6).

## 2. Evidence — commands and their real output

### 2.1 The full gate

```
$ pnpm verify:full; echo "VERIFY_FULL_EXIT=$?"
VERIFY_FULL_EXIT=0

Unit, across the workspace (9 projects):
packages/api-client test:unit:       Tests  37 passed (37)
packages/shared test:unit:           Tests  176 passed (176)
apps/mobile-provider test:unit:      Tests  47 passed (47)
packages/dispatch test:unit:         Tests  94 passed (94)
packages/ui test:unit:               Tests  11 passed (11)
apps/web-admin test:unit:            Tests  4 passed (4)
apps/web-customer test:unit:         Tests  25 passed (25)
apps/worker test:unit:               Tests  40 passed (40)
apps/api test:unit:                  Tests  312 passed (312)

Integration, against real PostgreSQL+PostGIS and Redis containers:
 ✓ test/auth.integration.spec.ts             (11 tests)  12988ms
 ✓ test/directory.integration.spec.ts        (13 tests)  67913ms
 ✓ test/dispatch.integration.spec.ts          (9 tests)  50592ms
 ✓ test/health.integration.spec.ts            (3 tests)  16471ms
 ✓ test/idempotency.integration.spec.ts       (3 tests)  15425ms
 ✓ test/migrations.integration.spec.ts       (10 tests)  43995ms
 ✓ test/provider-portal.integration.spec.ts  (10 tests)  67120ms
 ✓ test/providers.integration.spec.ts         (9 tests)  49494ms
 ✓ test/requests-http.integration.spec.ts     (9 tests)  57158ms
 ✓ test/seed.integration.spec.ts              (3 tests)  29868ms
 ✓ test/simulator.integration.spec.ts         (1 test)  503713ms
 ✓ test/state-machine.integration.spec.ts     (4 tests)  16798ms

 Test Files  12 passed (12)
      Tests  85 passed (85)

The compose smoke test (24 checks over the running stack):

compose-smoke: PASS — 24 passed, 0 failed

The Playwright suite, against the built PWA and the running API:

 19 passed (1.1m)
```

### 2.2 Every integration suite, against a real PostGIS container

```
$ pnpm --filter @roadhelp/api run test:integration

 ✓ test/provider-portal.integration.spec.ts (10 tests)  76826ms
 ✓ test/auth.integration.spec.ts (11 tests)             18401ms
 ✓ test/requests-http.integration.spec.ts (9 tests)     69296ms
 ✓ test/directory.integration.spec.ts (13 tests)        71107ms
 ✓ test/providers.integration.spec.ts (9 tests)         50597ms
 ✓ test/dispatch.integration.spec.ts (9 tests)          51017ms
 ✓ test/migrations.integration.spec.ts (10 tests)       44423ms
 ✓ test/simulator.integration.spec.ts (1 test)         503641ms
 ✓ test/state-machine.integration.spec.ts (4 tests)     17164ms
 ✓ test/idempotency.integration.spec.ts (3 tests)       15572ms
 ✓ test/health.integration.spec.ts (3 tests)            17094ms
 ✓ test/seed.integration.spec.ts (3 tests)              30080ms

 Test Files  12 passed (12)
      Tests  85 passed (85)
```

The routing engine the trip route calls is INJECTED here (`routing: fakeRouting()` in
`nest-test-app.ts`), so the suite is green with nothing running but Docker: an integration test that
needed a live OSRM would be testing the machine, not the route.

### 2.3 The provider app's own gate

```
$ pnpm --filter @roadhelp/mobile-provider run typecheck
$ tsc --noEmit -p tsconfig.json      # no output: clean

$ pnpm --filter @roadhelp/mobile-provider run lint
$ eslint src --max-warnings 0        # no output: clean

$ pnpm --filter @roadhelp/mobile-provider run test:unit
 ✓ src/api/navigation.test.ts (3 tests)
 ✓ src/api/location.test.ts (7 tests)
 ✓ src/api/offers.test.ts (9 tests)
 ✓ src/api/history.test.ts (7 tests)
 ✓ src/api/session.test.ts (10 tests)
 ✓ src/api/job.test.ts (5 tests)
 ✓ src/i18n/messages.test.ts (6 tests)

 Test Files  7 passed (7)
      Tests  47 passed (47)
```

### 2.4 The PWA's unit tests

```
$ pnpm --filter @roadhelp/web-customer run test:unit
 ✓ src/api/session.spec.ts (12 tests)
 ✓ src/trips/TripPage.test.tsx (7 tests)
 ✓ src/App.test.tsx (6 tests)

 Test Files  3 passed (3)
      Tests  25 passed (25)

$ pnpm verify:e2e
 19 passed (1.1m)
```

The e2e suite (Playwright, real Chromium against the built PWA and the running stack) is part of the
gate now: `verify:full` = quick + integration + smoke + e2e.

```

## 3. The seven defects, and what each changed

1. **The share URL pointed at the API.** `POST /requests/{id}/share` minted
   `API_PUBLIC_URL + /trips/{token}/live`. Even once the public route existed, a recipient holding the
   SMS would have opened a JSON body with no way to follow the trip. The URL is now
   `CUSTOMER_APP_URL + /trips/{token}` and the PWA owns that page; the integration test asserts the
   minted host and the four-hour expiry, and the e2e opens the URL cold.
2. **`LOADING` was missing from the provider job-status route.** The route's comment claimed its
   vocabulary was the state machine's, and then omitted a step the machine and the database both
   allow. A tow truck that has winched a car aboard reported NEITHER arrived NOR working. Added to
   `PROVIDER_JOB_STATUSES`, the api-client type and the OpenAPI schema; a unit test walks
   ARRIVED → LOADING and asserts the transition attempted.
3. **The trip route used the active precision on a public page.** `reducePrecision(…, true)` keeps
   five decimals because the customer's own map is entitled to it; a shared link that can be
   forwarded, screenshotted or pasted into a group chat is not. The route now passes `false` (idle,
   three decimals) for both positions, and the OpenAPI text, the controller comment and the commit
   message agree with the code — the drift was the bug.
4. **The availability switch was decorative.** `onValueChange={setOnline}` flipped React state and
   nothing else: the server was never told, and a provider could read "online" while dispatch still
   held them offline. It now calls `PATCH /providers/me/availability`, disables itself in flight, and
   renders `isOnline` from the answer — the platform's truth, not an optimistic guess.
5. **The provider app expired after fifteen minutes.** The access token lives 900 s and nothing
   exchanged the refresh token; the offers list and the job buttons simply started failing. Added
   `apiRequest` (refresh once on a stale token or a 401, retry once) and routed every authenticated
   call through it. Two unit tests pin the behaviour.
6. **Two refusal checks read a field that does not exist.** The api-client throws `ApiError`, whose
   status and code live under `problem`, not at the top level; `isLostRace` and `isRefusedRefresh`
   both read the top level, so a real 409 lost race was reported as a generic failure and a refused
   refresh did not reliably end the session. Both now go through `src/api/errors.ts`, and the tests
   assert against the real `ApiError` rather than a spread object.
7. **The offline queue flushed before authentication.** On boot the tab holds only a refresh token;
   the flush ran on mount and sent the queued create with no bearer, which the API refused and the
   queue kept with an incremented attempt. The flush effect now waits for `signedIn` and re-runs when
   the session arrives. The e2e replay test is what caught it, because it exercises the real restore.

## 4. Reviews

### 4.1 `code-reviewer` — 6 blockers, 13 should-fix, 12 nits

Every finding was fixed; the ones worth naming here are the blockers, because each was a real failure
rather than a style preference:

| # | Finding | Fix |
| --- | --- | --- |
| 1 | `tab.waiting` absent from the catalogue: the fifth tab threw on render | added in Arabic and French; the catalogue test now DERIVES the tab keys from `TABS` |
| 2 | `job.next.LOADING` absent: the first tap after `ARRIVED` threw for a tow truck | added in both locales; the test derives every `job.next.*` from `nextStatus()` over both provider classes |
| 3 | the availability switch never called the API | `PATCH /providers/me/availability` wired, in-flight disabled, server's `isOnline` rendered; contract, client method and parity table added |
| 4 | `test:integration` pointed at a `vitest.integration.config.ts` that does not exist | script and the `tsconfig.tools.json` include removed |
| 5 | the share test expected 200 while the route (and OpenAPI) answer 201 | test corrected to 201, and the URL assertion now compares the stored token instead of re-deriving it from itself |
| 6 | the app never refreshed its token (defect 5 above) | `apiRequest` + every call site; two unit tests |

Should-fix findings included the trip SQL joining a stale `ACCEPTED` offer after the job ended (now
constrained to `PROVIDER_HELD_STATUSES`), `TripPage` treating every failure as "expired" (now 404
only, with a retry state and a "last known state" line on a failed refresh), `MoneyScreen` keeping
the previous month's total under a new month's label and a latching failure flag (both cleared, with
a stale-response guard), `OffersScreen` reporting any decline failure as a lost race (now
`isLostRace` only), e2e caching one refresh token for the whole run although refresh ROTATES on use
(fresh login per test; `signIn` seeds only when the key is absent), and the earnings test never
proving another provider's job is excluded (now inserts one and asserts it is not summed).
Integration tests no longer need a live OSRM: `nest-test-app.ts` injects `ROUTING_PORT`.

The nits were fixed too: the earnings null-snapshot comment now matches code that actually falls
back, the `as [number, number]` casts are gone, pg's `numeric` columns are typed as the strings they
are, the duplicate `describe`, the duplicated doc comment and the unused `navigate()`/`API_PUBLIC_URL`
are removed, the "—" on the trip page is a translated key, and `useTracking` clears `denied` on a new
policy run so a permission granted in the OS stops showing a warning.

### 4.2 `security-auditor` — 7 findings, all Low

- **F1** `CUSTOMER_APP_URL` could ship as loopback in production (a share link nobody can open):
  refused at boot in production, with 11 new env-schema tests.
- **F2** logout sent the 30-day refresh token as a bearer header: now in the body only.
- **F3** a network failure during refresh signed the provider out: only a REFUSED refresh does now.
- **F4** a refresh in flight during sign-out could re-persist the pair: generation counter.
- **F5** sign-out did not await the keystore delete: it does now.
- **F6** `trust proxy` was hard-coded to 1 behind any deployment shape: `TRUST_PROXY` env (0–10).
- **F7** the e2e reused one rotating refresh token: fresh login per test (above).

All are fixed. Nothing was deferred, so this phase adds no security entry to `docs/KNOWN-LIMITS.md`
beyond the stated residuals.


## 5. KNOWN-LIMITS and ASSUMPTIONS changes

- KL-05 → **partially resolved**: the app is in the workspace and gated; a device run is still owed.
- KL-37 → **RESOLVED**, with the browser-token residual stated in the row.
- KL-40 → **RESOLVED**, including the URL-origin fix and the page.
- New: **KL-41** (no device: background location, permissions, push, navigation hand-off unverified),
  **KL-42** (no rendered screens: RN's Flow source cannot be parsed by vitest without jest-expo),
  **KL-43** (MinIO unreachable: the upload PUT is untested end to end; the in-memory dev path stays
  clearly marked), **KL-44** (`@testing-library/react-native` declared but unused).
- New assumptions: A42 (`CUSTOMER_APP_URL` is where a share link resolves), A43 (the provider's tokens
  live in the device keystore; a locked keystore costs a cold start), A44 (the app's logic lives
  outside its components, which is why it can be tested without a device), A45 (`LOADING` belongs to
  the provider's vocabulary because the machine has it), A46 (the default API address is the Android
  emulator's host alias — reasoned, not observed).

## 6. What I could not verify

This is the section the phase exists to make honest.

- **The shell the gate ran in.** `pnpm verify:full` was run from Git Bash in this harness, not from
  PowerShell; the same script runs in both, and the exit code above is from that run. The owner's
  PowerShell environment is the one the constitution names (A29), and this line exists so the
  difference is recorded rather than glossed.
- **The app on a device.** No phone, no emulator, no Metro client. `expo start` has nothing to talk
  to. So: background location behaviour, the runtime permission prompts, the accuracy the OS actually
  delivers, push (not built), and whether a device resolves `google.navigation:` / `geo:` are all
  **unobserved**. KL-41 lists them; the roadmap's own acceptance says a device run is required, which
  is why Phase 4 is reported as outstanding on that item.
- **Rendered screens.** No screen of the provider app is rendered by a test (KL-42): React Native's
  published source is Flow-typed JSX, vitest's esbuild transform cannot parse it, and the vite-plugin
  workaround swallows vitest's own `node_modules` import first. The alternative is jest + jest-expo.
  The app's logic was deliberately put outside the components so this gap does not cover the rules.
- **The document upload's bytes step.** MinIO is not reachable here (KL-43), so the PUT to a pre-signed
  URL is untested. The routes and the adapter are covered, and the app reports the failure rather
  than pretending a document was stored.
- **The share link against a real phone SMS.** The e2e opens the minted path in Chromium; nobody has
  tapped the `sms:` link on a phone.
- **The provider app's default API address.** `http://10.0.2.2:4000/v1` is the Android emulator's
  documented alias for the host's localhost. No emulator was available to confirm it (A46).

## 7. Where things live

- API: `apps/api/src/trips/`, `apps/api/src/provider-portal/`, `apps/api/src/dispatch/provider-scope.ts`
- Contract: `openapi.yaml`; client `packages/api-client/src/{client,types}.ts`
- PWA: `apps/web-customer/src/{api/session.ts,auth/,trips/,router.ts}`
- Provider app: `apps/mobile-provider/src/**` (logic in `src/api/`, screens in `src/screens/`)
- Tests: `apps/api/test/provider-portal.integration.spec.ts`,
  `apps/web-customer/e2e/trip-page.spec.ts`, `apps/mobile-provider/src/**/*.test.ts`

## 8. Commits in this phase

The seven Part 1 commits (the grey map, ADR-0016, the e2e assertions) are already on `main`. Part 2:

```

02142ec feat(mobile-provider): the Expo provider app, gated in the workspace
961e1d8 feat(api-client): the availability contract, typed and in parity
d155db3 fix(api): let a provider report LOADING, the step the machine already had
d730d28 fix(api): answer with the platform's truth, not a stale row
a9b67c5 fix(api): configure the share-link origin and the proxy hop count at boot
be426f9 test(api): inject the routing port, expect the 201, and exclude a second provider
a4ff1c9 fix(web-customer): the token lives for the tab, and a dead network is not a sign-out
39eda6f fix(web-customer): replay after sign-in, and one h1 per page

```

This report and the register updates are the commit that follows them.

### 8.1 What was exercised live, beyond the suites

With the compose stack up, `PATCH /v1/providers/me/availability` answered `200` with
`{"providerId":"2d26e081-…","isOnline":false}` then `true`, for a real seeded provider signed in by
OTP out of the API's console channel. A request walked through the legal transitions to `LOADING`
with an accepted offer answered
`GET /v1/trips/{token}/live` with exactly the six fields, both positions at three decimals, and a
real OSRM ETA (`14534`). The fixture request was then deleted; the provider was left online, as the
seed had it. Those are smoke checks, not tests — the assertions live in the suites above.
```
