# API Design — RoadHelp DZ

- **Status**: Draft for approval (Phase 0)
- **Date**: 2026-11-09
- Base path: `/v1` (partner and internal apps share the same versioned surface).
- The OpenAPI spec is generated from the NestJS decorators; the committed copy is `openapi.yaml` and
  CI fails if the spec and code drift.

---

## 1. Conventions

| Concern     | Rule                                                                                                     |
| ----------- | -------------------------------------------------------------------------------------------------------- |
| Versioning  | Path-based, `/v1`. Breaking changes ship a new version; old versions stay for 6 months.                  |
| Time        | RFC 3339 UTC (`2026-11-09T14:02:11Z`). No local times, ever.                                             |
| Money       | Integer minor units with an explicit `currency` (`{"amountMinor": 120000, "currency": "DZD"}`).          |
| IDs         | UUIDs in responses, never sequential.                                                                    |
| Errors      | RFC 7807 `application/problem+json` with `type`, `title`, `status`, `detail`, `code`, and a `requestId`. |
| Validation  | Zod schema per handler; unknown fields are **rejected** (not stripped) on writes.                        |
| Idempotency | `Idempotency-Key` header on every unsafe customer request.                                               |
| Pagination  | Cursor-based: `?limit=&cursor=`; responses `{ "items": [...], "nextCursor": null }`.                     |
| Auth        | `Authorization: Bearer <access token>`; refresh via `POST /v1/auth/refresh`.                             |
| Rate limits | `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`; `429` with `Retry-After`.             |
| Language    | `Accept-Language` (`ar` default, `fr`), applied to enum→label maps returned to clients.                  |

### Error codes (stable, machine-readable)

`invalid_input`, `unauthenticated`, `forbidden`, `not_found`, `conflict`, `rate_limited`,
`invalid_state_transition`, `price_cap_applied`, `offer_expired`, `offer_already_taken`,
`integration_unavailable`, `feature_disabled`, `legal_consent_missing`, `payload_too_large`,
`unsupported_media_type`.

A JSON body larger than the parser's limit (Express's default, 100 kb) is rejected with the problem
document `413 payload_too_large`; an unsupported body encoding or charset with `415
unsupported_media_type`. Neither is a 500: the request is the problem, not the server.

---

## 2. Authentication

```http
POST /v1/auth/otp/request   { "phone": "0555 12 34 56", "channel": "SMS" }
POST /v1/auth/otp/verify    { "phone": "...", "code": "123456", "deviceName": "Chrome Android" }
POST /v1/auth/refresh       { "refreshToken": "<rotating>" }
POST /v1/auth/logout        { "refreshToken": "..." }
```

- Returns `{ accessToken, refreshToken, expiresIn, user }`.
- The access token is a short-lived JWT; the refresh token is opaque and rotates (ADR-0007).
- Rate limited: 3 OTP requests / 15 min / phone, 20 / hour / IP.
- `unauthenticated` is never distinguished from `forbidden` on OTP entry points (no account
  enumeration).
- A `PROVIDER` who is `PENDING` may authenticate but receives `403 forbidden` on every job route with
  the code `provider_not_verified` — and `verificationPending` on the profile endpoint.

### Provider verification status

```http
GET /v1/providers/me
=> { "id": "...", "status": "PENDING", "missingDocuments": ["TOWING_LICENCE"], ... }
```

---

## 3. Customer request flow

```http
POST /v1/requests
Idempotency-Key: 3f5a…  (minted on the device, persisted in the offline queue)
{
  "problemType": "FLAT_TYRE",
  "vehicleClass": "CITADINE",
  "pickup":     { "lat": 36.7538, "lng": 3.0588, "manual": false },
  "destination":{ "lat": 36.7641, "lng": 3.0599, "type": "DIRECTORY_ENTRY",
                  "directoryEntryId": "…" },
  "notes": "بطة على اليمين أمام المقبرة"
}
=> 201 { "requestId": "…", "status": "AWAITING_CONFIRMATION",
         "price": { "amountMinor": 246400, "currency": "DZD", "capApplied": false,
                    "tariffVersionId": "…", "breakdown": [ … ] } }
```

Rules:

1. **The client never sends a price.** A body containing a price field is rejected (ADR-0010).
2. The response price is a **quote**, not a commitment. Confirmation creates the authoritative,
   immutable snapshot.
3. `pickup.manual: true` means the driver placed the pin; the server must not silently re-derive it.
4. `destination` may be omitted for on-spot help (jump start, tyre change).
5. `problemType: "UNKNOWN"` is routed through the rule-based diagnostic (`GET /v1/diagnostic/questions`)
   which maps symptoms to a service; the client still confirms.

```http
POST /v1/requests/{id}/confirm
=> 200 { "requestId": "…", "status": "SEARCHING",
         "priceSnapshot": { …immutable… }, "dispatch": { "round": 1, "offersSent": 1 } }

GET  /v1/requests/{id}
=> { …, "status": "EN_ROUTE", "provider": { "name": "Karim", "class": "TOW_TRUCK",
         "phoneMasked": "+213 555 …", "rating": 4.7, "position": {…} },
     "etaSeconds": 540,
     "price": { …the frozen REFERENCE snapshot… },
     "agreedPrice": { "totalMinor": 520000, "currency": "DZD",
                      "source": "PROPOSAL", "offerId": "…" } | null,
     "budgetMinor": null, "timeline": [ … ] }

GET  /v1/requests/{id}/proposals
=> { "requestId": "…", "status": "OFFERED",
     "reference": { "totalMinor": 480000, "currency": "DZD", … },
     "range": { "minMinor": 100, "maxMinor": 1000000000, "minDzd": 1,
                "maxDzd": 10000000, "enforced": false },
     "highPriceWarningMultiple": 2, "highPriceWarningThresholdMinor": 960000,
     "budgetMinor": null, "selected": null,
     "marketAverage": { "meanTotalMinor": 512000, "medianTotalMinor": 500000,
                        "meanPerKmMinor": 64000, "medianPerKmMinor": 62000 } | null,
     "proposals": [ { "proposalId": "…", "priceMinor": 500000, "priceSource": "PROPOSAL",
                      "highPriceWarning": false, "etaSeconds": 420, "expiresAt": "…",
                      "provider": { "name": "Karim", "providerClass": "VULCANISATEUR",
                                    "rating": 4.7 } } ] }

# ADR-0018: the range is OFF by default (enforced=false); reference and market average are shown
# beside every proposal. highPriceWarning is true above PROPOSAL_HIGH_PRICE_MULTIPLE (default 2x)
# of the reference or published average (lower threshold wins).

POST /v1/requests/{id}/proposals/{proposalId}/select   Idempotency-Key required
=> 200 { "requestId": "…", "status": "ACCEPTED", "agreedPriceMinor": 500000,
         "priceSource": "PROPOSAL", "replayed": false }
=> 409 conflict "already_selected" | "proposal_not_active" | "proposal_expired"

PUT  /v1/requests/{id}/budget  { "maxBudgetDzd": 5200 }   # null clears it
=> 200 { "maxBudgetMinor": 520000, "selected": { "proposalId": "…", … } | null }

POST /v1/requests/{id}/proposals/decline-all  { "widenSearch": false | true }
=> 200 { "status": "SEARCHING", "declinedProposals": 2, "declinedOffers": 2,
         "widenSearch": true, "searchRadiusMeters": 40000, "dispatchQueued": true }
# ADR-0018: cancel every ACTIVE proposal and open offer (append-only), return OFFERED -> SEARCHING,
# get a fresh dispatch round at the same radius (wait) or at double the radius capped at 100 km
# (widen). Selecting one proposal still cancels the siblings; only one can ever be selected.

GET  /v1/requests/{id}/market-average
=> 200 { "requestId": "…", "available": true, "marketAverage": { … } }
   or { "available": false, "marketAverage": null }   # clients render "—"

GET  /v1/requests?status=SEARCHING,EN_ROUTE&cursor=…
```

### Cancellation

```http
POST /v1/requests/{id}/cancel { "reason": "FOUND_OWN_SOLUTION" }
=> 200 { "status": "CANCELLED", "fee": { "amountMinor": 0, "currency": "DZD" },
         "policy": "free_within_2min_of_confirmation" }
```

| Point in the flow                    | Customer cancel                                                                       | Provider cancel                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Before confirm                       | Free                                                                                  | n/a                                                          |
| ≤ 2 min after confirm (grace window) | Free                                                                                  | Not possible                                                 |
| While searching (after grace)        | Fee = `cancel_fee_minor` of the active tariff; shown **before** the action            | n/a                                                          |
| After acceptance                     | Fee + automatic re-dispatch; the customer is charged and the provider is offered back | Re-dispatch, provider's fairness score decays, admin sees it |
| En route / arrived                   | Fee; the amount is in the tariff                                                      | Fee; admin escalation                                        |

The fee is displayed in the cancel confirmation dialog before the request is sent.

---

## 4. Provider job flow

```http
GET   /v1/providers/me/offers              # open offers, nearest first; points COARSENED (~110 m)
POST  /v1/offers/{id}/accept-reference     # submit the reference price; wait for the customer
POST  /v1/offers/{id}/propose              { "priceDzd": 5200 }  # any positive whole dinars up to the ceiling
POST  /v1/offers/{id}/withdraw             # withdraw the active proposal before selection
POST  /v1/offers/{id}/decline              { "reason": "TOO_FAR" | "BUSY" | "OTHER" }
GET   /v1/providers/me/proposals           # ACTIVE (waiting), SELECTED, CANCELLED, EXPIRED results
GET   /v1/providers/me/offers/{id}/route   # both legs + OSRM steps; coarsened until ACCEPTED
PATCH /v1/providers/me/availability        { "isOnline": true }
POST  /v1/providers/me/location            { "lat": …, "lng": …, "accuracy": 12, "speed": 8.4 }
POST  /v1/providers/me/jobs/{id}/status    { "status": "ARRIVED", "manual": true }
GET   /v1/providers/me/jobs/{id}/route     # active leg from the live position; held-offer proof
GET   /v1/providers/me/dashboard           # today, acceptance, cancellation, notifications
GET   /v1/providers/me/earnings?month=2026-11
GET   /v1/providers/me/staging-suggestions
```

- An offer answer is a **proposal**, not an acceptance (ADR-0017/ADR-0018). `accept-reference` and
  `propose` each create one ACTIVE proposal and return `waiting: true`; the provider does not hold the
  job yet. A proposal price must be a positive whole number of dinars no higher than the offer's
  snapshotted technical ceiling (default 10,000,000 DZD); the tariff floor/cap do not constrain a
  driver's proposal. An enabled optional band is enforced too. A refusal is `400 invalid_input` with
  `minDzd`/`maxDzd`. A second proposal on the same offer is `409 conflict` (`proposal_exists`); a
  repeat at the same price is the same `200` (idempotent). The provider offer carries
  `unusualPriceAboveMinor` (default 3× the reference); the app asks for a confirmation tap above it.
- `POST /v1/requests/{id}/proposals/{pid}/select` locks the request, then the proposal/offer. Exactly
  one selection wins; a repeat of the same proposal is `200 replayed`; a different proposal after a
  selection is `409 already_selected`. The database has a partial unique index on one ACCEPTED offer
  per request as the backstop. `POST /v1/requests/{id}/proposals/decline-all` lets the customer decline
  every proposal and wait or widen the search; every declined proposal/offer becomes CANCELLED
  (append-only) and the request returns to SEARCHING. Tests: `apps/api/test/proposals-http.integration.spec.ts`
  (unbounded price, optional band, warning, decline-all/widen, list, select, replay, double selection),
  `apps/api/test/simulator.integration.spec.ts` (500 requests, 50%–400% distribution, zero double
  selections, SQL statistics oracle) and `apps/api/test/requests-http.integration.spec.ts`.
- The old `POST /v1/offers/{id}/accept` does **not** exist: a client from the fixed-price build gets a
  404 rather than a silent change of meaning.
- `POST /v1/providers/me/jobs/{id}/status` validates the transition against the shared state machine
  and returns `409 invalid_state_transition`. An `ARRIVED` is re-validated against the provider's stored
  position: `409 arrival_too_far` beyond `ARRIVAL_RADIUS_METERS` (default 150 m), or beyond
  `ARRIVAL_MANUAL_RADIUS_METERS` (default 500 m) when `manual: true`; a manual arrival writes an
  `audit_log` row. `409 position_unavailable` when the platform has no fix for the provider.
- Provider push location is throttled to at most 1 update / 5 s, and `FINE` precision is only kept
  while en route. Offer points are coarsened to three decimals until acceptance; the accept answer and
  both route endpoints return exact points, and the job route is holder-only.
- `GET /v1/providers/me/dashboard` computes acceptance over the last 100 answered offers
  (ACCEPTED / (ACCEPTED + DECLINED + EXPIRED)) and cancellation over the last 100 won jobs (provider
  `CANCELLED` history); a rate below five events is `null`. Notifications are derived from
  verification status, open offers and the held job — there is no stored read/unread state.
- `GET /v1/providers/me/{offers|jobs}/{id}/route` returns OSRM geometry (`[lng, lat]`) and steps;
  `503 routing_unavailable` when OSRM cannot answer, never a straight line passed off as a road.
- `GET /v1/providers/me/staging-suggestions` reads the coarse demand heatmap; it never exposes
  another provider's exact position.

---

## 5. Emergency and offline support

```http
GET /v1/emergency-numbers
=> { "items": [ { "label": "الحماية المدنية", "labelFr": "Protection Civile",
                  "phone": "14", "telUrl": "tel:14" },
                { "label": "الدرك الوطني", "phone": "1055", "telUrl": "tel:1055" },
                { "label": "الشرطة", "phone": "17", "telUrl": "tel:17" } ] }

GET /v1/trips/{shareToken}/live       # public, no auth, shareable link
POST /v1/sos { "requestId": "…", "location": {…} }
```

- `GET /v1/emergency-numbers` is **configurable per deployment** (env/admin table) and cached by the PWA
  so it works offline.
- `GET /v1/trips/{shareToken}/live` is an unguessable, expiring token showing only name, ETA, vehicle
  class and a coarse position — no phone number, no exact address.
- `POST /v1/sos` records and escalates; the **offline** SOS path is the client's native `sms:` link
  with a shareable location message, which needs no API at all.

---

## 6. Community directory

```http
POST /v1/directory/entries   { "type": "VULCANISATEUR", "name": "…", "phone": "…",
                               "location": {…}, "address": "…", "wilaya": "16" }
GET  /v1/directory/entries?near[lat]=&near[lng]=&radius=8000&type=VULCANISATEUR
POST /v1/directory/entries/{id}/reports  { "reason": "WRONG_DATA", "description": "…" }
```

- New entries are `PENDING`; only `ADMIN` approval makes them visible.
- Duplicate detection runs on create (same normalised name or < 60 m + same type) and flags
  `DUPLICATE` for moderation, never silently merging.
- Search returns only approved, active entries.

---

## 7. Admin

The internal dashboard (`apps/web-admin`) is the only caller. These routes are deliberately **not** in
`openapi.yaml` (docs/SECURITY.md §3): the published contract is what third parties may call, and the
dashboard is not a public API. Every route is behind the bearer guard; role checks happen in the
service AND in the guard (`@Roles`), and every mutation writes an `audit_log` row in the same
transaction as the change.

```http
GET  /v1/admin/queue?status=PENDING&limit=50       the verification queue, oldest first
GET  /v1/admin/providers/{id}/verification         requirement states + documents for one provider
POST /v1/admin/providers/{id}/status               { "status": "VERIFIED" | "SUSPENDED" | "BANNED", "reason"?: "…" }
GET  /v1/admin/audit?entityType=&entityId=&action=&limit=&offset=
GET  /v1/admin/metrics                             counts for the board
GET  /v1/admin/live                                active requests + online providers, COARSE positions
GET  /v1/admin/tariffs                             the version in force + recent versions
POST /v1/admin/tariffs                             a NEW version (never an edit), cap enforced
GET  /v1/admin/disputes                            DISPUTED requests + ratings that carry a report
POST /v1/admin/requests/{id}/dispute               DONE -> DISPUTED, reason required
POST /v1/admin/requests/{id}/resolve               DISPUTED -> RESOLVED, reason required
GET  /v1/admin/proposal-ranges                     the service × vehicle matrix (enabled=false by default)
PUT  /v1/admin/proposal-ranges/{service}/{class}   { "enabled": false, "minBp": 8000, "maxBp": 15000 }; audited
GET  /v1/admin/market-stats                        cached cells, counts and suppression flags
```

Existing provider-document routes also serve the queue: `GET/POST/PATCH /v1/admin/document-requirements`,
`POST /v1/admin/documents/{id}/review`, `POST /v1/admin/documents/{id}/download-url`; the directory's
moderation routes live under `/v1/admin/directory/entries`.

Rules the routes enforce:

- **Verify requires documents.** `VERIFIED` is refused with `409 conflict` while any required, active
  requirement is not satisfied (missing, pending, rejected, expired or expiry-less).
- **Suspend/ban cancels offers.** The status change, the cancellation of every `OFFERED` offer and the
  audit row commit together; `is_online` becomes false and dispatch's candidate query (which requires
  `VERIFIED`) excludes the provider. A job already HELD is left in place: the customer is mid-service,
  and re-dispatch is not a reason to strand them.
- **Tariffs are versions.** Creating one closes the previous version at `now()` and inserts the next
  `version`; a request's frozen snapshot still points at the version it was priced with (ADR-0010).
  The vehicle-class multipliers are COPIED from the predecessor in the same transaction: a version
  without them cannot price anything, so it is refused rather than activated.
- **Disputes use the state machine.** `DONE -> DISPUTED -> RESOLVED` through `@roadhelp/dispatch`'s
  persisted machine, with the history row; an illegal source status is `409`, not a silent no-op.
- **Live positions are coarse.** Three decimals (~110 m), the platform's idle precision, so a
  dashboard screenshot is no more precise than a customer's map.

## 8. Partner API (`/v1`) and webhooks

### Keys and scopes

| Scope            | Grants                                             |
| ---------------- | -------------------------------------------------- |
| `requests:read`  | Read request status and price snapshots            |
| `requests:write` | Create requests and cancel them                    |
| `directory:read` | Search the approved directory                      |
| `disputes:read`  | Read disputes raised by the partner's own requests |

`GET /v1/partner/me` returns the scopes and the remaining rate-limit budget.
`POST /v1/partner/sandbox-requests` runs the whole flow against fake providers (sandbox mode).

### Partner request creation

```http
POST /v1/requests
X-API-Key: rhp_live_…            # instead of a bearer token
Idempotency-Key: yassir-2026-11-09-0001
{ "externalId": "yassir-4821", "problemType": "OUT_OF_FUEL", "vehicleClass": "BERLINE",
  "pickup": {…}, "destination": {…}, "callbackUrl": "https://partner.example/hooks" }
=> 201 { "requestId": "…", "status": "SEARCHING", "externalId": "yassir-4821", "price": {…} }
```

The partner's own identifier is stored and returned unchanged, so a partner never has to keep a
mapping table.

### Webhooks

| Event                                                 | When                                |
| ----------------------------------------------------- | ----------------------------------- |
| `request.created`                                     | request accepted and priced         |
| `offer.sent`                                          | an offer was dispatched (debug/ops) |
| `request.accepted`                                    | a provider accepted                 |
| `proposals.changed`                                   | a proposal arrived/was withdrawn    |
| `offer.selected`                                      | this provider's proposal won        |
| `request.en_route`, `request.arrived`, `request.done` | job state changes                   |
| `request.cancelled`                                   | cancellation, with `cancelledBy`    |
| `extra_charge.requested`, `extra_charge.resolved`     | admin-approved price change         |
| `dispute.opened`, `dispute.resolved`                  | trust and safety                    |

Envelope:

```jsonc
{
  "eventId": "uuid",            // consumers MUST deduplicate on this
  "type": "request.done",
  "createdAt": "2026-11-09T14:41:02Z",
  "partnerId": "…",
  "apiVersion": "v1",
  "data": { … }
}
```

Signature header: `X-RoadHelp-Signature: t=<unix ts>,v1=<hex hmac of "ts.body">`, computed with the
endpoint secret. **The timestamp must be within 5 minutes** (replay protection) and the event id must
be deduplicated by the consumer. Delivery is at-least-once with exponential backoff and 8 attempts.

---

## 9. Realtime contract (Socket.IO)

| Room            | Who                                        | Events                                                                    |
| --------------- | ------------------------------------------ | ------------------------------------------------------------------------- |
| `request:{id}`  | customer (owner), admin, share-trip viewer | `status.changed`, `provider.position`, `eta.updated`, `price.cap.applied` |
| `provider:{id}` | provider                                   | `offer.received`, `offer.expired`, `job.assigned`, `job.cancelled`        |
| `admin:live`    | admins                                     | `request.created`, `provider.position`, `sos.escalated`                   |

- Every client must join rooms itself on connect (`rooms.join`); a client can only join a room it is
  authorised for, verified against the same RBAC rules as HTTP.
- On reconnect the client **re-syncs** with `GET /v1/requests/{id}` instead of trusting the stream.
- `provider.position` is throttled to 1/5 s and never contains the provider's phone number.

---

## 10. Data subject rights (Law 18-07)

```http
GET  /v1/me/export        # complete machine-readable export of the caller's data (JSON + CSV zip)
POST /v1/me/delete-request { "reason": "…" }
```

- The export is generated asynchronously; the caller receives a notification with a time-limited
  download link (24 h).
- Deletion removes personal data, keeps the minimum needed for legal and dispute records, and writes
  `data_deletion_requests` as the evidence of execution.
- An admin cannot request the export of another user's personal data without an audit-logged reason.

---

## 11. Open questions for Phase 1

- Exact tariff values, surcharge percentages, and the grace window are admin data, not code — the
  seed script sets a plausible starting set and `docs/ASSUMPTIONS.md` records it.
- Partner rate limits and sandbox behaviour are tuned in Phase 6.
