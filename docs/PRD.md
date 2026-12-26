# Product Requirements Document — RoadHelp DZ (نجدة الطريق)

- **Status**: Draft for approval (Phase 0)
- **Date**: 2026-11-09
- **Owner**: Founding engineering team
- **Working name**: RoadHelp DZ. Arabic name under consideration: «نجدة الطريق».

---

## 1. Problem

A driver stranded on the A1 east–west axis, a desert road in the south, or a mountain road in
Kabylie faces:

1. **Arbitrary pricing.** Tow trucks set prices after seeing the driver's distress. There is no
   published tariff, no cap, and no way to compare.
2. **Fuel burned for nothing.** Providers roam or wait at informal "stations" hoping to find a
   customer, instead of being matched to a nearby job.
3. **No discovery of non-towing help.** A flat tyre does not need a tow truck, but nobody knows the
   nearest vulcanisateur. Mechanic knowledge is spread across word of mouth.
4. **No weak-network path.** Rural Algerian roads have intermittent data and low battery. An app
   that only works online is useless precisely where the emergency happens.
5. **Cash and distrust.** Payment is cash. Both sides fear being cheated, and there is no record.

## 2. Solution

A free, non-profit platform that:

- Publishes a **fixed reference price before confirmation** (the tariff engine's output, frozen) and
  lets nearby drivers answer it or **propose any positive whole-dinar price** (ADR-0018; the optional
  percentage band is OFF by default). The customer sees the reference and market average beside every
  proposal, a high-price warning and a one-selection notice, and may choose one proposal, set a
  maximum budget, or decline all and wait/widen the search.
- Dispatches to up to five **nearest eligible providers at once** using PostGIS + real road routing,
  with timeouts, fairness and re-dispatch (no commission, no free-form auction).
- Shows **live tracking and ETA** on a map, with a status timeline and a share-trip link.
- Maintains a **free community directory** of mechanics, vulcanisateurs and fuel stations, with
  moderation and duplicate detection.
- Handles **non-towing help**: fuel delivery, jump start, tyre change, mobile mechanic.
- Degrades gracefully: offline queue, idempotent retries, cached map area, and an **SOS action that
  works over the phone's native `sms:` and `tel:` links**.

## 3. Users and jobs to be done

| Actor                                                    | Job to be done                                                                                  | Primary surface             |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------- |
| **Customer** (stranded driver)                           | Get help at a known price, see who is coming, share location with family                        | Customer PWA                |
| **Provider** (tow truck, mobile mechanic, vulcanisateur) | Receive relevant, nearby jobs; accept/decline; navigate; keep an earnings history               | Provider mobile app (Expo)  |
| **Admin / moderator**                                    | Verify providers, moderate the directory, manage tariffs, resolve disputes, see live operations | Admin web dashboard         |
| **Partner system** (e.g. Yassir)                         | Create a request from its own app and receive status events, without replacing our system       | Partner REST API + webhooks |

### 3.1 Customer jobs

- **"I'm stuck, I need help now."** Pick problem type, vehicle type, location (GPS with manual pin
  fallback), destination. See the reference price. Confirm. Compare the drivers' proposals (price,
  ETA, rating, vehicle, with reference and market average beside each and a high-price warning), choose
  one or set a maximum budget, or decline all and wait/widen the search. Track. Rate.
- **"I need to tell my family."** One-tap shareable location link + an SOS path that works offline.
- **"Is my data safe?"** Consent, export, deletion. Law 18-07 duty.

### 3.2 Provider jobs

- **"Tell me about nearby work."** Online/offline toggle; offers with a reference price and market
  guidance; accept the reference or propose any positive whole-dinar price (with a confirmation for an
  unusual value); wait for the customer's choice; recommendations of good waiting points from a demand
  heatmap.
- **"Take me to the customer."** Navigation hand-off to a native maps app.
- **"Track what I earned."** Informational earnings history (informational only, not accounting).

### 3.3 Admin jobs

- **"Is this provider legit?"** Document review queue, approve/suspend/ban, audit trail.
- **"Something went wrong."** Disputes, reports, repeated-cancellation detection, off-app-payment
  reporting, SOS escalation.
- **"The tariff is wrong for the season."** Tariff management with effective dates and a hard cap.

## 4. Languages and locale

- **Arabic (RTL)** primary, **French** secondary, wording close to Algerian Darija.
- i18n-ready: message catalogs per locale, no hard-coded display strings, RTL-aware layout.
- `+213` phone formats everywhere; Arabic-Indic digits not required, but formatting must be locale-aware.

## 5. Algeria-specific requirements

| Requirement                   | Handling                                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Emergency numbers             | Protection Civile **14**, Gendarmerie **1055**, Police **17**, SAMU **14**. Configurable per deployment, exposed via `tel:` links, never buried. |
| Weak networks                 | Offline queue, idempotency keys, cached map tiles/area, optimistic UI with reconciliation, exponential backoff.                                  |
| Cash by default               | `CASH` is the default payment method. Card/mobile payment sits behind a feature flag behind an adapter.                                          |
| `+213` phone formats          | Validation and normalisation server-side; accept `0X XX XX XX XX` and `+213 X XX XX XX XX`.                                                      |
| Law 18-07 (personal data)     | Purpose limitation, consent, minimisation, retention purge, export and deletion endpoints. See `docs/LEGAL-CHECKLIST.md`.                        |
| Towing licences and liability | Documented as legal questions, not assumed. See `docs/LEGAL-CHECKLIST.md`.                                                                       |

## 6. Feature list

### 6.1 Customer PWA (React + Vite + PWA + MapLibre)

- Request flow: problem type, vehicle type, location, destination (map pin / fuel station /
  directory mechanic).
- **Reference price shown before confirmation**: base fare + per-km + vehicle class + optional night
  and remote surcharges set by admin, with a **hard price cap for the reference**. Computed
  server-side only and frozen. The cap no longer constrains a driver's proposal (ADR-0018).
- **Proposals**: drivers answer at the reference or propose any positive whole-dinar price up to the
  technical sanity ceiling; an optional OFF-by-default percentage band can be enabled by an
  administrator. Each proposal card shows the reference and market average, a high-price warning above
  the configured multiple (default 2×), and a clear "only one proposal" notice. The customer can
  select one, set a maximum budget, or decline all and wait or widen the search. The selected price is
  frozen and immutable.
- **Market guidance**: a suppressed-when-small aggregate of explicit driver proposals ("متوسط أسعار
  السائقين"), never an individual driver's price, never the reference price.
- Live provider tracking, ETA, status timeline, call button, share-trip button.
- Cancel with explicit rules (free window, then a fee), shown before cancelling.
- Rating and report after completion.
- Offline/weak network: queue requests, retry with idempotency keys, cached map area, an SOS action
  using native `sms:`/`tel:` links, and calls to emergency numbers.
- Non-towing help requests: fuel delivery, jump start, tyre change, mobile mechanic, accident,
  engine trouble, unknown.

### 6.2 Provider app (Expo React Native)

- Onboarding with document upload (ID, licence, vehicle papers, truck photos) → status
  `PENDING` / `VERIFIED` / `SUSPENDED`.
- Online/offline toggle; background location while online and on a job.
- Offers with a reference price, market-average guidance and free whole-dinar price entry; a
  confirmation above the unusual-value threshold (default 3× reference); one active proposal with a
  timeout; "waiting for the customer" and result states; re-dispatch if declined or unanswered.
- Navigation hand-off to a native maps app.
- Job states: `ACCEPTED → EN_ROUTE → ARRIVED → LOADING → DONE` (plus `CANCELLED`).
- Earnings history (informational only).
- Staging suggestions: recommended waiting points (fuel stations, highway junctions) from a
  historical demand heatmap.

### 6.3 Admin dashboard (React)

- Provider verification queue with document viewer.
- Live map of requests and providers.
- Tariff management (versioned, effective-dated, capped).
- Disputes and reports; ban/suspend; audit log; metrics; mechanic-directory moderation.

### 6.4 Community directory

- Users and providers add mechanics, vulcanisateurs, fuel stations.
- Moderation queue, duplicate detection, reporting wrong data.
- Geocoded entries with radius search; visibility only after approval.

### 6.5 Partner API

- Versioned REST (`/v1`), OpenAPI spec published, sandbox mode with fake providers.
- Webhooks signed with HMAC (replay-protected), with retries and a delivery log.
- API keys with scopes and rate limits; a partner can be `READ_ONLY` or `REQUEST_WRITE`.

### 6.6 Dispatch engine

- PostGIS nearest-eligible-provider search (service capability, provider class, online, verified,
  distance, current job).
- Routing distance/ETA from self-hosted OSRM.
- Sequential or small-batch offers with timeouts and fairness (a fairness score avoids starving
  the same provider).
- Re-dispatch on decline/no-response, with escalation after N attempts (manual admin review).
- **Strict request state machine with legal transitions only.**
- **Concurrency-safe**: exactly one proposal can be selected per request, enforced by row locks and a
  database constraint; a provider holds at most one open offer (`OFFERED` or `PROPOSED`).

### 6.7 Simple diagnostic

- Rule-based question tree mapping symptoms to the right service
  (flat tyre → vulcanisateur, not a tow truck).
- No paid AI. A clean, disabled-by-default interface so a vision/LLM module can be plugged later.

### 6.8 Trust and safety

- Provider verification, ratings, reports.
- Repeated-cancellation detection (rate-limited / penalised).
- Fake-request throttling.
- Off-app-payment reporting.
- SOS escalation (notify admin + emergency contact, log the event).

## 7. Non-goals (explicit)

- No commission and no automated auction. Drivers may propose any positive whole-dinar price
  (ADR-0018); the customer alone selects, with reference/average guidance and high-price warnings. An
  optional OFF-by-default percentage band remains configurable for a later legal answer.
- No in-app payment rails in v1 beyond `CASH` (adapter + flag only).
- No chat/messaging between customer and provider in v1 (call and share-trip only).
- No fleet-management features for businesses in v1.
- No paid AI/LLM diagnosis in v1.
- No native iOS/Android customer app in v1 (PWA only).

## 8. Success metrics

- **Operational**: median dispatch time (offer → accept), acceptance rate, cancellation rate,
  proportion of requests fulfilled within the promised ETA window.
- **Business (for the partner/investor conversation)**: requests per week, active providers,
  repeat-customer rate, cost per request (≈ 0 infra for free tier), geographic coverage.
- **Quality**: crash-free sessions, p95 API latency, Lighthouse PWA and accessibility ≥ 90.

## 9. Risks

| Risk                                        | Mitigation                                                                            |
| ------------------------------------------- | ------------------------------------------------------------------------------------- |
| Chicken-and-egg: no providers, no customers | Seeded simulator with realistic fake providers, plus a field pilot in one region      |
| Providers work off-app                      | Off-app-payment reporting, ratings, transparency of the reference price and proposals |
| Legal exposure (licences, liability)        | `docs/LEGAL-CHECKLIST.md`, lawyer review before launch                                |
| Map data freshness                          | Geofabrik extract refresh procedure documented                                        |
| Weak-network expectations unrealistic       | Offline queue + SMS SOS tested on a throttled connection                              |
| Model context limits during long builds     | Small phases, verifiable `/goal` objectives, phase reports as evidence                |

## 10. Open questions

Tracked in `docs/ASSUMPTIONS.md` (assumptions) and `docs/LEGAL-CHECKLIST.md` (legal). Questions
that only the product owner can answer are listed in `docs/ROADMAP.md` §Decision log.
