# Phase 3 report — Customer PWA

- **Phase**: 3 of 8 (`docs/ROADMAP.md` §2)
- **Date**: 2026-11-14
- **Status**: complete. `pnpm verify:full` exits 0, and the Playwright suite passes 14/14 against
  the running Docker stack. `apps/web-customer` is a working product, not a shell (KL-04 is closed
  for the customer app).
- **Definition of Done** (`AGENTS.md` §3): every claim below is followed by the command and its output.

---

## 0. The honest summary first

The customer PWA in this phase is the first screen a stranded Algerian driver would use, and it was
built against the real stack rather than against a mock: the request flow talks to the compose `api`
container, the price it shows is computed by the tariff engine, the offer it waits for is created by
the real dispatch engine over PostGIS, and the map draws tiles from this repository's own PMTiles
archive. Nothing in the flow is stubbed.

Two things in this phase were NOT built and are recorded as open work rather than faked:

- **The map has no place-name labels.** The label layer needed glyph files that do not exist in this
  repository; the earlier build pointed `glyphs` at a public third-party server, which AGENTS.md §4
  forbids outside a local test. The label layer was therefore **removed** rather than shipped with a
  public dependency. The roads, fuel, junction and places layers are all read from the local archive
  (KL-34, resolved by removal).
- **A minted share link has no page to open.** `POST /requests/{id}/share` returns a real,
  unguessable, four-hour token, but the public read endpoint for it does not exist yet, so the
  recipient's link 404s (KL-40). The PWA's share button works; its destination is Phase 4's.

What this phase does NOT claim: a load run against the running stack (KL-09 — the provider/migration
and simulator suites are Testcontainers runs), any figure about capacity (KL-10), live MinIO
(KL-21/24), a real SMS gateway (KL-25), geocoding via Nominatim (KL-21), and a provider app
(Phase 4).

The **SEO** Lighthouse score is 63 and stays 63: `apps/web-customer/public/robots.txt` deliberately
`Disallow: /`s a login-gated SPA, because there is nothing on it a crawler should index. The earlier
91 was measured at 21:05 on 2026-11-12, two minutes BEFORE that file was written — it was the number
for a page that told crawlers to come in. The requirement is PWA and accessibility ≥ 90, and those
are 100 and 100.

---

## 1. What was built

| Requirement from `docs/ROADMAP.md` Phase 3                                      | Where                                                                                |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Problem selection, vehicle type                                                 | `apps/web-customer/src/App.tsx` (`ChoiceStep`), `src/i18n/messages.ts`               |
| Location with GPS and a manual pin fallback                                     | `src/step/LocationStep.tsx`, `src/map/MapView.tsx` (PMTiles + MapLibre)              |
| Destination (map pin)                                                           | `src/step/DestinationStep.tsx`                                                       |
| Fixed price before confirmation, computed server-side                           | `packages/api-client/src/client.ts` + `apps/api/src/dispatch/requests.controller.ts` |
| Confirm, which starts dispatch                                                  | `POST /v1/requests/{id}/confirm` (one enqueued round)                                |
| Live tracking and ETA through the existing realtime API                         | `src/tracking/useTracking.ts` (socket.io), `apps/api/src/realtime/`                  |
| Status timeline                                                                 | `src/App.tsx` (`TimelineStep`), `status.*` catalog keys                              |
| Call and share-trip buttons                                                     | `src/App.tsx` (`TrackingStep`), `POST /v1/requests/{id}/share`                       |
| Cancellation with the fee rules shown first                                     | `POST /v1/requests/{id}/cancel`, `src/App.tsx` (`cancel-rule`)                       |
| Rating and report after completion                                              | `POST /v1/requests/{id}/rating` (refused unless DONE or DISPUTED)                    |
| Offline request queue with idempotency keys and retry                           | `src/offline/queue.ts`, `Idempotency-Key` header on create                           |
| SOS action using native `sms:`/`tel:` and a shareable location message          | `src/App.tsx` (`SosButton`), `src/tracking/useTracking.ts` (`smsLink`)               |
| Emergency numbers from configuration                                            | `GET /v1/emergency-numbers`, `.env` → `EMERGENCY_NUMBERS`, `docker-entrypoint.sh`    |
| Installable PWA: service worker, manifest, cached map area                      | `vite.config.ts` (`VitePWA`), `apps/web-customer/public/`, `nginx/default.conf`      |
| Self-hosted vector tiles (PMTiles from the same extract) rendered with MapLibre | `scripts/maps/build-pmtiles.mjs`, `src/map/MapView.tsx`, `compose/nginx/tiles.conf`  |
| Arabic RTL + French, Darija-friendly wording, i18n-ready                        | `src/i18n/messages.ts` (two catalogs), `dir=rtl` on the document                     |
| The published contract covers every shipped route                               | `openapi.yaml` (27 paths), `packages/api-client` + its parity gate                   |

---

## 2. Evidence — commands and their real output

### 2.1 The launch region (Part 1a: assumption A30, closed)

The bounding box is derived from the REAL administrative boundaries of wilayas 19 and 34, read out of
the Geofabrik extract by `scripts/maps/wilaya-boxes.sh` (osmosis/osmium relations, not wilaya
centres), and carried as configuration in `packages/shared/src/region.ts`.

```
$ node -e "const r=require('./scripts/maps/launch-region.json'); console.log(JSON.stringify(r.areas))"
[{"code":"DZ-19","label":"Sétif","bounds":{...},"vertexCount":8648},
 {"code":"DZ-34","label":"Bordj Bou Arreridj","bounds":{...},"vertexCount":4243}]
```

8,648 and 4,243 boundary vertices. A wilaya-centre box would have two discs; the old code produced
exactly that, and `region.spec.ts` now pins the corner of a real boundary that no centre-based box
can contain (a point in the far east of Sétif, 6.03°E).

The clipped extract and the OSRM graph were rebuilt from that box, and the Sétif → Bordj Bou
Areridj route was re-verified over the real graph:

```
$ curl -fsS "http://127.0.0.1:5000/route/v1/driving/5.41,36.19;4.76,36.07?overview=false"
{"code":"Ok","routes":[{"legs":[{"steps":[],"distance":71566.8,"duration":3207.5,...
```

71,566.8 m, 3,207.5 s — the two wilaya capitals connected through the region the boundaries describe.

### 2.2 The map tiles, served over HTTP from this repository

```
$ pnpm run maps:tiles:verify
PASS: zoom range is sane — z4-z13
PASS: bounding box is positive-extent — 3.733793,35.390504 -> 6.356484,36.87848
PASS: bounding box contains the launch region — 3.733793..6.356484 x 35.390504..36.87848
PASS: a tile exists at z13 — 64118 bytes
PASS: the tile decodes to at least one layer — junction, fuel, places, roads
PASS: the roads layer has features — 1168 features
PASS: road features carry a name — 353 named
PASS: roads carry the Arabic name — 148 with name_ar
PASS: the places layer has labels — 7 features
PASS: metadata lists vector_layers — roads, places, fuel, junction
PASS: attribution is present (ODbL) — © OpenStreetMap contributors, ODbL
PASS: the same tile is served over HTTP range requests — 64118 bytes
pmtiles-verify: PASS
```

No request in this app ever reaches a public tile server. The label layer is gone (KL-34); the roads
layer is fully self-hosted and carries Arabic names.

### 2.3 The Playwright suite, against the running stack

The suite drives the built app through `vite preview` against the compose `api`, the real dispatch
engine over PostGIS, and the tileserver. The provider's side of the race is driven through the same
HTTP routes the provider app will call.

```
$ pnpm --filter @roadhelp/web-customer run test:e2e
14 passed (42.7s)
```

(An earlier run of the same suite reported `14 passed (1.2m)`; the difference is the dispatch
profile's own warm-up, not a different set of results. The 42.7 s figure is from the run against the
stack as it stands now.)

The fourteen, in order:

| #   | Test                                                                             |
| --- | -------------------------------------------------------------------------------- |
| 1   | the flow screen, in Arabic and in French (screenshots, evidence not assertion)   |
| 2   | a driver can create a request, see the server's price, and confirm it            |
| 3   | the price comes from the API, not from the client                                |
| 4   | an offer is accepted, the job is tracked to completion, and the driver rates it  |
| 5   | cancelling shows the fee rules before it charges anything                        |
| 6   | the document is Arabic RTL by default and flips to French LTR                    |
| 7   | the RTL layout mirrors: Arabic text renders from the right, French from the left |
| 8   | the SOS action is a native sms: anchor that needs no network                     |
| 9   | the emergency numbers come from configuration                                    |
| 10  | an offline request is queued with its idempotency key and replayed               |
| 11  | the flow is accessible: axe finds no violations                                  |
| 12  | the app is installable: a manifest and a registering service worker              |
| 13  | a driver can create a request and confirm it in French                           |
| 14  | the whole job runs in French too, and the driver rates it                        |

Test 3 is the load-bearing one for AGENTS.md §6: the client sends coordinates and a vehicle class,
the number it displays is read from the API's response, and a body that carries a `price` is
rejected at the boundary. Test 10 kills nothing — it drives the queue's own storage, which is what
the driver's retry goes through, and the replayed create maps to the SAME request because the key
the device minted is the key the server dedupes on.

RTL is asserted as geometry (test 7 measures where the rendered text starts, not the container's
left edge) AND photographed as evidence (test 1). The screenshots are in
`apps/web-customer/test-results/`.

### 2.4 Lighthouse, on the built app

Two versions, on purpose: the PWA category was removed from Lighthouse 12's CLI, so the PWA score
comes from v11 — the last release that reports it.

```
$ bash scripts/verify/lighthouse-audit.sh
== Lighthouse 12: performance, accessibility, best practices, SEO
== Lighthouse 11: PWA + accessibility
v12        performance=100  accessibility=100  best-practices=100  seo=63
           failing audits: first-contentful-paint, largest-contentful-paint, uses-rel-preconnect,
                           render-blocking-resources, unused-javascript, is-crawlable, ...
pwa@11     accessibility=100  pwa=100
```

- accessibility = **100** (both versions) and pwa = **100** — the two scores the phase gate requires.
- seo = **63**, and the reason is deliberate: `is-crawlable` scores 0 because `public/robots.txt`
  `Disallow: /`s a login-gated SPA. Nothing here is for a crawler, and the earlier 91 was measured
  before that file existed.
- The other listed "failing audits" are score < 1, not failures: first-contentful-paint = 0.98
  (1.4 s) and largest-contentful-paint = 0.99 (1.7 s) are green; performance is 100.

Reports: `docs/PHASE-REPORTS/lighthouse/v12.json`, `pwa11.json` (fetchTime 2026-11-14T20:12:57Z).

### 2.5 The full gate

See §6 — the run is pasted there with its exit code.

---

## 3. What the API now serves that Phase 2 did not

| Route                                           | Status | What it enforces                                                                                                |
| ----------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------- |
| `POST /v1/requests`                             | 201    | required `Idempotency-Key`; price computed server-side; row walked to AWAITING_CONFIRMATION                     |
| `GET /v1/requests/{id}`                         | 200    | the authoritative state a client re-syncs from; carries offers, timeline, cancellation rules                    |
| `POST /v1/requests/{id}/confirm`                | 200    | moves AWAITING_CONFIRMATION → SEARCHING; stamps `confirmed_at`; enqueues one round; a double confirm is a no-op |
| `POST /v1/requests/{id}/cancel`                 | 200    | the fee the SERVER decides, shown before it charges; idempotent                                                 |
| `POST /v1/requests/{id}/rating`                 | 201    | refused unless DONE or DISPUTED — a rating is a statement about a job that happened                             |
| `POST /v1/requests/{id}/share`                  | 201    | mints an unguessable, four-hour token (the read endpoint is KL-40)                                              |
| `POST /v1/offers/{id}/accept` / `/{id}/decline` | 200    | exactly one winner, decided by one guarded UPDATE in a transaction (ADR-0015)                                   |
| `GET /v1/providers/me/offers`                   | 200    | nearest first, each carrying its fixed price                                                                    |
| `POST /v1/providers/me/location`                | 200    | precision bounded: 5 decimals while holding a job, 3 idle                                                       |
| `POST /v1/providers/me/jobs/{id}/status`        | 200    | the only route that moves a job past ACCEPTED; a release re-dispatches                                          |
| `GET /v1/emergency-numbers`                     | 200    | public, from `EMERGENCY_NUMBERS`; rate-limited per address                                                      |

`openapi.yaml` is now the contract for all 27 paths, and `packages/api-client` has a method for each
of them — `openapi-parity.spec.ts` fails if the two drift in EITHER direction:

```
$ node scripts/verify/verify-openapi.mjs
parsed:            ok
paths:             27
schemas (parsed):  54
parameters:        3 [IdempotencyKey, RequestId, OfferId]
responses:         1 [ProblemDetails]
refs (unique):     58
dangling refs:     0
contract:          ok
```

```
$ pnpm --filter @roadhelp/api-client run test:unit
 ✓ src/client.spec.ts  (26 tests)
 ✓ src/openapi-parity.spec.ts  (9 tests)
 Test Files  2 passed (2)
      Tests  35 passed (35)
```

---

## 4. The security audit's findings and what changed

`security-auditor` ran against the Phase 3 tree (read-only, code-path traces). It found **1 MAJOR,
16 MINOR and 3 NOTE**. Every one is either fixed and verified below, or recorded in
`docs/KNOWN-LIMITS.md` with a dated reason and the phase that closes it.

### MAJOR — emergency numbers hard-coded in the UI, against AGENTS.md §6

`App.tsx` rendered `href={emergencyCall ?? "tel:14"}` and a tracking-screen button that dialled a
hard-coded 14 under a label reading as "call the provider"; `index.html`'s `noscript` block carried
14 and 1055 as literal text.

**Fixed.** The SOS dial anchor renders only when a configured number is in hand — there is no
fallback digit anywhere in the source. The three remaining `tel:14` strings are not UI digits:

```
$ grep -n "tel:14" apps/web-customer/src/App.tsx apps/web-customer/src/App.test.tsx
apps/web-customer/src/App.tsx:200:  // ... so a `tel:14` fallback would re-introduce by
apps/web-customer/src/App.tsx:732:  // one that used to sit here (`tel:14`) was an emergency number ...
apps/web-customer/src/App.test.tsx:82:  { phone: "14", ..., telUrl: "tel:14" },
```

Two are comments explaining why the fallback was removed; the third is a fixture inside a mocked
`/emergency-numbers` response. The tracking
call button dials the first configured number and names it, so a driver knows which service they are
about to reach, and a provider's own number stays off that screen (docs/SECURITY.md §3-I). The
`noscript` block is a placeholder that `docker-entrypoint.sh` fills from `EMERGENCY_NUMBERS` at
container start, so the one page that works with JavaScript dead still shows the operator's numbers:

```
$ curl -fsS http://127.0.0.1:5173/ | grep -o 'الحماية المدنية.*'
الحماية المدنية على الرقم 14، الدرك الوطني على الرقم 1055، الشرطة على الرقم 17،
الخدمات الطبية الطارئة على الرقم 14
```

The audit also caught the configuration itself: the fourth entry was `الدفاع المدني|Protection
Civile|14` — a second Protection Civile, not the SAMU the constitution names, so a driver had lost
their medical-emergency service. `.env` and `.env.example` now carry
`الخدمات الطبية الطارئة|SAMU|14`, and the API answers:

```
$ curl -fsS http://localhost:4000/v1/emergency-numbers
{"items":[{"labelAr":"الحماية المدنية","labelFr":"Protection Civile","phone":"14","telUrl":"tel:14"},
{"labelAr":"الدرك الوطني","labelFr":"Gendarmerie Nationale","phone":"1055","telUrl":"tel:1055"},
{"labelAr":"الشرطة","labelFr":"Police Nationale","phone":"17","telUrl":"tel:17"},
{"labelAr":"الخدمات الطبية الطارئة","labelFr":"SAMU","phone":"14","telUrl":"tel:14"}]}
```

### MINOR findings, fixed and verified

**CSP was promised and not served (finding 2).** The Dockerfile's comment said "CSP is filled in by
the Phase 3 work" and no CSP existed. It now does, and it is verified on every path — the first
attempt set it at `server` level only, and nginx's `add_header` inheritance silently dropped it in
every location that declares its own `add_header` (all four do, for `Cache-Control`), so the page
served through `try_files` carried none:

```
$ for p in / /index.html /assets/ /tiles/; do curl -s -m 5 -D- -o /dev/null "http://127.0.0.1:5173$p" | grep -c -i 'content-security-policy'; done
1
1
1
1
```

```
$ curl -s -m 5 -D- -o /dev/null http://127.0.0.1:5173/
Content-Security-Policy: default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; manifest-src 'self'; connect-src 'self' http://localhost:4000 http://127.0.0.1:4000 https://api.roadhelp.dz; frame-src 'none'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'
Permissions-Policy: geolocation=(self), camera=(), microphone=(), payment=(), usb=()
```

**The service worker cached authenticated responses (finding 4).** `urlPattern: /\/v1\//` cached
`GET /v1/requests/{id}` — the price snapshot, the timeline, the cancellation rules — and a
provider's exact pickup coordinates, with no expiry and no `Cache-Control: private`. The runtime
cache is now a WHITELIST: the emergency numbers (24 h), the quote and symptom data (1 h), and
`NetworkOnly` for every other `/v1/` path.

**One Redis bucket per caller across every dispatch route (finding 5).** The key was
`dispatch:<userId>`, so eleven cheap reads (budget 120/min) consumed the single window
`POST /requests` (10/min) was meant to have to itself. The key is now
`dispatch:<caller or ip>:<METHOD> <route>:<windowSeconds>`, and the guard finally sets the headers
the published contract has always named:

```
$ curl -s -m 5 -D- -o /dev/null http://localhost:4000/v1/emergency-numbers | grep -i x-ratelimit
X-RateLimit-Limit: 30
X-RateLimit-Remaining: 29
X-RateLimit-Reset: 60
```

```
$ for i in $(seq 1 30); do curl -s -o /dev/null http://localhost:4000/v1/emergency-numbers; done
$ curl -s -m 5 -D- http://localhost:4000/v1/emergency-numbers | grep -iE 'retry-after'
Retry-After: 8
$ curl -s -m 5 http://localhost:4000/v1/emergency-numbers
{"type":"https://docs.roadhelp.dz/problems/invalid-request","title":"Too many requests","status":429,
"detail":"Too many requests. Try again shortly.","code":"rate_limited","retryAfterSeconds":8,
"requestId":"d07a5abc-31a..."}
```

**A provider could read a request it no longer holds (finding 7).** The HTTP read required only that
an offer row existed, with no status filter, while the socket authoriser required `ACCEPTED` — so a
provider whose offer expired could still read the price snapshot, the timeline and the competing
offers' ETAs. `assertCanRead` now carries `AND o.status = 'ACCEPTED'`, so both surfaces agree.

**`GET /v1/providers/me/offers` had no budget at all (finding 6).** It is now `@RateLimit(120, 60)`
like every other limited route, and KL-29's list names it.

**A non-uuid offer id reached PostgreSQL and came back as a 500 (finding 14).** Both `/offers/:id/*`
routes validate through `parseRequestId` now, so a client typo is a 400 the client can act on rather
than a 22P02 the filter turns into "the server is broken".

**A PENDING provider was answered offers and prices (finding 15).** `providerIdFor` throws
`provider_not_verified` unless the provider is VERIFIED, which is what docs/API-DESIGN.md §2 already
promised on every job route. A unit test proves the state machine is not even reached.

**The dispatch boundaries stripped unknown fields while the docs promised rejection (finding 13).**
`CreateRequestSchema`, `ConfirmRequestSchema`, `AcceptOfferSchema`, `DeclineOfferSchema` and
`RatingSchema` are `.strict()` now, so a body carrying a `price` or a `status` is REFUSED. The dead
`TariffQuoteDto` and `rejectTamperedPrice` helper — unreachable from any route, tested only by their
own spec — were deleted and replaced with real tests of the boundary that is actually in the path.

**`localHour` was contract fiction (finding 12).** `openapi.yaml` and the typed client documented a
night-surcharge knob the server refuses. It is gone from both, and the client has nowhere to put it
(`@ts-expect-error` in the spec proves it).

**The problem-details filter hard-coded `code: "http_exception"` (finding 9).** A structured body now
passes through its own `message`, then `detail`, then the exception's — so a 429 arrives with
`rate_limited`, its sentence, and its retry hint, as the output above shows. `String(unknown)` on a
structured body is also gone, because it renders `[object Object]`; the lint rule
`no-base-to-string` caught it.

**`requestId` was promised and never populated (finding 10).** `apps/api/src/common/request-id.middleware.ts`
now mints or honours `x-request-id` before the guard chain, and the filter echoes it, so every
problem document carries one:

```
$ curl -s -m 5 -D- -o /dev/null http://localhost:4000/v1/emergency-numbers | grep -i x-request-id
x-request-id: 95471aa7-9ed4-426f-8c00-764914abc922
```

**The global pipe and filter were registered twice (finding 19).** `app.module.ts` provided them AND
`main.ts` registered them again, so an error path had two filter instances and one of them wrote to
a response that already had headers. One registration, in the module.

**A shipped JWT signing key (finding 19).** `.env.example`'s `dev-access-secret-change-me...` passed
the 32-character check, so any deployment created from the template signed tokens with a key an
attacker has. `env.schema.ts` refuses it at boot — which the running stack proved by crash-looping
until the local `.env` was given a real value:

```
$ docker logs --tail 6 roadhelp-api | grep Refusing
Refusing to start: the environment is invalid (1 problem(s)).
  - JWT_ACCESS_SECRET: JWT_ACCESS_SECRET is still a template value: a signing key that ships in
    `.env.example` is a key an attacker has, so the boot refuses it.
```

**i18n drift (finding 19, §8).** The share SMS was French in the source; the timeline rendered raw
status enums ("EN_ROUTE → ARRIVED"); a `shareMessage` helper was dead code holding hard-coded
French. The SMS is now a catalog sentence in both languages (`tracking.shareSms`), the timeline maps
every status through `status.*` keys, and the dead helper is deleted.

That last one broke a test on purpose, in the way a behaviour change should: the cancellation test
asserted `getByText("CANCELLED")`, which passed against a screen that showed a driver a database
column name. It now asserts the word the driver reads (`getByText("تلغات")`), and the suite is 14/14
again.

**KL-25's claim was false (finding 18).** The register said `OTP_DELIVERER=console` is refused by the
env schema; the schema has no such guard — the adapter's own `NODE_ENV` check is the guard. The
register, `env.schema.ts` and `delivery.adapter.ts` now say the true thing.

**KL-34 described a dependency the code does not have (finding 18).** No `glyphs` URL exists
anywhere; the label layer was removed. The entry is now RESOLVED by removal.

### Deferred, with the reason and the phase

| Finding                                                 | Deferred to          | Why                                                                                                                                                                |
| ------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 3 — access token in `localStorage`                      | Phase 4 auth flow    | Nothing is written yet; no XSS sink exists (no `dangerouslySetInnerHTML`, no `eval`) and the CSP that compensates is now served. **KL-37**                         |
| 8 — a socket position is broadcast without being stored | Phase 5 provider app | No dispatch decision reads the broadcast (dispatch uses the stored position); binding them needs one shared ingest service, built with the provider app. **KL-39** |
| 11 — the share token's read endpoint does not exist     | Phase 4              | The token itself is sound and nothing can read it, so there is no payload exposure — but the endpoint reports success for a URL that 404s. **KL-40**               |
| 16 — the 5-second position throttle is process-local    | Phase 7 hardening    | Bounded by the Redis 120/min budget, which IS shared; the window needs the same store. **KL-38**                                                                   |
| (retention purge absent)                                | Phase 6              | Minimisation is implemented and verified; the deletion job is not. **KL-36**                                                                                       |

### Verified as sound by the audit (no finding)

IDOR on any new route (ownership is read from the database, never from the path or the token);
mass assignment (no dispatch schema accepts `status`, `price`, `tariffVersionId`, `providerId` or
`confirmedAt`); the idempotency key (device-minted, scoped by `expectedCustomerId`, DB-unique);
socket room joins (re-authorised against the database on every join, fail closed on an outage);
offline-queue replay (same key → same request); the share token (16 random bytes, 4 h, unguessable);
secrets in bodies or logs; admin routes on the public surface (none — all 27 paths checked).

---

## 5. KNOWN-LIMITS and ASSUMPTIONS changes

The register was also **renumbered** (Part 1b). It had become three tables with the rows out of order
— KL-33/34/35 sat between KL-26 and KL-27 — and it skipped KL-28 without saying so. It is now one
contiguous table in ascending order, and the KL-28 gap is recorded in the header rather than left
for a reader to explain. `phase-2.md` §8's correction paragraph (which already named KL-29/30/31
correctly) stays as it is; the register is the authority.

Closed / corrected:

| Entry | Change                                                                            |
| ----- | --------------------------------------------------------------------------------- |
| KL-04 | Closed for the customer app: the flow built, wired to the live API, driven by e2e |
| KL-25 | Corrected: the refusal is at runtime in the adapter, not in the env schema        |
| KL-34 | RESOLVED by removal: the label layer is gone, no glyphs URL exists                |
| KL-28 | Recorded as a skipped number, not a silent gap                                    |

Added: **KL-36** (retention purge absent), **KL-37** (token in `localStorage`), **KL-38**
(process-local 5 s throttle), **KL-39** (socket position unpersisted), **KL-40** (the share token's
read endpoint).

`docs/ASSUMPTIONS.md` had a duplicated "Phase 1 additions / Phase 2 additions" block carrying a STALE
A30 that contradicted the resolved one; the duplicate is gone, A30 is marked `SUPERSEDED BY A34`
(the register's own rule: a closed entry is superseded, never edited in place), and **A34** records
the boundary-derived box with the rebuild and the re-verified route. **A35** records that the PWA
keeps its own HTTP client while `api-client` is the contract gate; **A36** records that two Algerian
services sharing 14 is correct; **A37** records that the admin routes and the provider availability
toggle are deliberately absent from the public spec.

## 6. The full gate

```
$ pnpm verify:full; echo "VERIFY_FULL_EXIT=$?"
```

Unit, across the workspace (8 workspaces):

```
packages/api-client test:unit:       Tests  35 passed (35)
packages/shared test:unit:           Tests  176 passed (176)
packages/dispatch test:unit:         Tests  94 passed (94)
packages/ui test:unit:               Tests  11 passed (11)
apps/web-admin test:unit:            Tests  4 passed (4)
apps/web-customer test:unit:         Tests  6 passed (6)
apps/worker test:unit:               Tests  40 passed (40)
apps/api test:unit:                  Tests  285 passed (285)
```

Integration, against real PostgreSQL+PostGIS and Redis containers (74 tests, 11 suites):

```
 ✓ test/auth.integration.spec.ts  (11 tests) 14186ms
 ✓ test/directory.integration.spec.ts  (13 tests) 71926ms
 ✓ test/requests-http.integration.spec.ts  (8 tests) 54028ms
 ✓ test/providers.integration.spec.ts  (9 tests) 52566ms
 ✓ test/dispatch.integration.spec.ts  (9 tests) 53608ms
 ✓ test/migrations.integration.spec.ts  (10 tests) 46999ms
 ✓ test/simulator.integration.spec.ts  (1 test) 505619ms
 ✓ test/state-machine.integration.spec.ts  (4 tests) 17645ms
 ✓ test/idempotency.integration.spec.ts  (3 tests) 16873ms
 ✓ test/health.integration.spec.ts  (3 tests) 17720ms
 ✓ test/seed.integration.spec.ts  (3 tests) 30785ms

 Test Files  11 passed (11)
      Tests  74 passed (74)

profile: 500 requests, 476 fulfilled, 35 single-offer round(s), 24 unmatched, 0 double acceptances
```

The compose smoke test (24 checks over the running stack):

```
  [21] PASS: the diagnostic maps a flat tyre to a tyre change
  [22] PASS: web app on port 5173 serves its shell (web-customer)
  [23] PASS: web app on port 5174 serves its shell (web-admin)
  [24] PASS: PostGIS is enabled in the running database (version 3.4.3)
compose-smoke: PASS — 24 passed, 0 failed
```

```
VERIFY_FULL_EXIT=0
```

`0 double acceptances` is the ADR-0015 rule holding under the acceptance profile: two providers never
won the same job in 500 requests with 476 fulfilled.

---

## 7. Where things live

| Path                                     | What                                                                              |
| ---------------------------------------- | --------------------------------------------------------------------------------- |
| `apps/web-customer/src/App.tsx`          | the flow shell and every step                                                     |
| `apps/web-customer/src/map/`             | MapLibre + PMTiles, the pickup and provider marks                                 |
| `apps/web-customer/src/offline/queue.ts` | the persisted request queue with its idempotency key                              |
| `apps/web-customer/src/tracking/`        | socket.io tracking and the SMS helpers                                            |
| `apps/web-customer/e2e/`                 | the fourteen Playwright tests and the helper that reads the real stack            |
| `apps/web-customer/nginx/`               | the nginx config and the security headers (an include, not inherited add_headers) |
| `apps/api/src/common/`                   | the problem-details filter and the request-id middleware                          |
| `apps/api/src/dispatch/`                 | requests, offers, provider jobs, the zod boundaries, the rate-limit guard         |
| `packages/api-client/`                   | the typed client and the two-way parity gate against `openapi.yaml`               |
| `packages/shared/src/region.ts`          | the launch region, from real wilaya boundaries                                    |

## 8. Honest limits of this report

- The e2e suite and the smoke test ran against the Docker stack on THIS machine; `verify:full`'s
  exit code above is from this shell (Git Bash), not PowerShell. The owner's PowerShell run is the
  environment the gate is defined for (A29); the same script runs in both.
- The load profile, Lighthouse and Playwright numbers are real measurements of this machine's stack,
  not capacity figures (KL-09, KL-10).
- The audit's findings were fixed from code-path traces the auditor could not execute; the fixes
  above are verified by commands that DID run on this machine, except the token-storage decision,
  which is deferred to Phase 4 with the reason recorded (KL-37).
- The api container had to be restarted, not just recreated, to pick up the rebuilt `dist` — a bind
  mount updates the file, not the process reading it. The stack now runs the audited code and every
  HTTP claim above was taken after that restart.

---

## 9. Commits in this phase

In order, oldest first, each one buildable on its own. The last few correct this very section as it
was written, which is the only chapter of the report that could not be right when it was first
drafted:

```
a79eacf fix(maps): serve the launch region's tiles to the browser that reads them
cc6cb31 fix(dispatch): make the request lifecycle reachable, and safe under a retry
1edca7d feat(api): wire the request, offer and provider-job routes to the engine that runs them
b7f60d8 feat(api): the emergency numbers, from configuration
ed6f15c feat(openapi): publish the Phase 3 contract and keep the typed client in step
41774e9 feat(web-customer): the Phase 3 request flow, tracking, offline queue and SOS
a8aa992 fix(security): take the emergency digits out of the browser, and cache less of it
c23bce2 fix(api): budget every dispatch route separately, and publish the rate-limit headers
80ac43e feat(api): carry a correlation id on every problem document, and pass a route's own code
086cec2 fix(security): refuse a template JWT signing key at boot, and stop misdescribing the OTP guard
fdc41c8 test(api): pin the routes the audit found untested, and the price a client cannot supply
bcaa967 chore(verify): run the Phase 3 quality gates, and keep the e2e suite inside them
f752a3e docs: write the Phase 3 report, and reconcile the two registers
bd8c9de docs(phase-3): record the phase's commits in order
d1b04fc test(web-customer): assert the word the driver reads, not the status enum
5054cb6 docs(phase-3): complete the commit list and record the reword
d252073 docs(phase-3): name the tiles commit for what it fixed
24768e9 docs(phase-3): quote the latest e2e run and confirm the gate on the final tree
```

Two of these were reworded and one file moved between them while the branch was being built, and
nothing was pushed at the time: the wiring commit's message now names the authorization fixes it
already carried, the `request-id` middleware sits in it so that commit builds on its own, and the
first commit's message was corrected — it fixed the tile CORS and the PMTiles geometry encoding,
while the bounding box itself was derived in the earlier `50023cf`.

Part 1(b) of the goal — reconciling the KL numbering — landed inside `f752a3e`, and Part 1(c) is
recorded there too: the `ECONNREFUSED` / `MaxRetriesPerRequestError` noise in
`apps/api/test/health.integration.spec.ts` was the test deliberately taking its dependencies down,
and the store's `whenReady` (committed with `1edca7d`) is what waits for them instead of letting the
connection fail five times first.

Part 1(b) of the goal — reconciling the KL numbering — landed inside `eb1f609`, and
Part 1(c) is recorded there too: the `ECONNREFUSED` / `MaxRetriesPerRequestError`
noise in `apps/api/test/health.integration.spec.ts` was the test deliberately taking
its dependencies down, and the store's `whenReady` (committed with `bd9a0cb`) is what
waits for them instead of letting the connection fail five times first.
