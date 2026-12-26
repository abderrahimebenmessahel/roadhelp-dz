# Data Model — RoadHelp DZ

- **Status**: Draft for approval (Phase 0)
- **Date**: 2026-11-09
- Target: PostgreSQL 16 + PostGIS 3.4. See ADR-0003 for why Kysely + node-pg-migrate.

---

## 1. Conventions (apply to every table)

| Concern                | Rule                                                                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Primary key            | `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`                                                                                                       |
| Timestamps             | `timestamptz`, always UTC, never local time. Algeria has no DST (`Africa/Algiers` = UTC+1 year-round).                                                |
| Clock                  | All application clocks come from an injected `Clock` port; tests use a fake clock.                                                                    |
| Money                  | Integer **minor units** (`bigint`) plus an explicit `currency char(3)` (`DZD`). Never `float`.                                                        |
| Coordinates            | `geography(Point, 4326)` for real-world points; `geography` (not `geometry`) so distances are metres on the spheroid.                                 |
| Polygons               | `geography(Polygon, 4326)` for coverage areas.                                                                                                        |
| Enum-like columns      | A Postgres `ENUM`, plus a runtime check in `packages/shared`. The runtime type and the DB enum must never diverge — a CI job asserts the lists match. |
| Soft delete            | Only where the audit duty requires it (providers, directory entries). Everything else is hard-deleted by the retention job.                           |
| Immutability           | `price_snapshot` and `request_status_history` rows are never updated.                                                                                 |
| Every mutating request | Writes an `audit_log` row.                                                                                                                            |

---

## 2. Entity-relationship overview

```mermaid
erDiagram
    users ||--o{ user_consents : has
    users ||--o{ refresh_tokens : has
    users ||--|| providers : "becomes (1:1 for PROVIDER role)"
    users ||--o{ service_requests : "creates as customer"
    users ||--o{ directory_entries : adds
    users ||--o{ reports : files
    users ||--o{ ratings : writes
    providers ||--o{ provider_capabilities : has
    providers ||--o{ provider_documents : uploads
    providers ||--o{ provider_positions : reports
    providers ||--o{ provider_fairness : accrues
    providers ||--o{ offers : receives
    service_requests ||--o{ offers : "matched via"
    service_requests ||--o{ request_status_history : records
    service_requests ||--|| price_snapshot : "freezes"
    tariffs ||--o{ price_snapshot : "source of"
    tariffs ||--o{ tariff_vehicle_classes : has
    service_requests ||--o{ jobs : results_in
    jobs ||--o{ payment_records : settles
    jobs ||--o{ ratings : rated_after
    service_requests ||--o{ disputes : may_have
    service_requests ||--o{ extra_charges : may_incur
    directory_entries ||--o{ directory_reports : receives
    partners ||--o{ partner_api_keys : owns
    partners ||--o{ webhook_endpoints : owns
    webhook_endpoints ||--o{ webhook_deliveries : receives
    domain_events ||--o{ webhook_deliveries : fan_out_to
    service_requests ||--o{ sos_events : may_trigger
    audit_log }o--|| users : "records actions by"
```

---

## 3. Identity and access

### `users`

| Column                                 | Type                 | Notes                                                             |
| -------------------------------------- | -------------------- | ----------------------------------------------------------------- |
| `id`                                   | uuid pk              |                                                                   |
| `phone_e164`                           | text not null unique | `+213…`, the identity                                             |
| `role`                                 | enum `user_role`     | `CUSTOMER` \| `PROVIDER` \| `ADMIN` \| `PARTNER` \| `SUPER_ADMIN` |
| `display_name`                         | text                 | shown to the other party, may be a first name only                |
| `status`                               | enum `user_status`   | `ACTIVE` \| `SUSPENDED` \| `DELETED`                              |
| `locale`                               | text                 | `ar` \| `fr`, default `ar`                                        |
| `consent_given_at`                     | timestamptz          | null ⇒ no account activity allowed                                |
| `consent_version`                      | text                 | the document version accepted                                     |
| `deletion_requested_at` / `deleted_at` | timestamptz          | right-to-erasure trail                                            |
| `created_at`, `updated_at`             | timestamptz          |                                                                   |

### `user_consents` — purpose-level consent (Law 18-07)

`id, user_id, purpose enum(data_purpose), version, granted bool, created_at`.
Purposes: `ESSENTIAL_SERVICE`, `LOCATION_DISPATCH`, `MARKETING`, `SUPPORT_CONTACT`.
Consent is per purpose, revocable, and recorded (never updated in place — a new row supersedes).

### `auth_otps`

`id, phone_e164, code_hash, channel enum(otp_channel SMS|EMAIL), purpose enum(otp_purpose LOGIN|SIGNUP|VERIFY), attempts int, expires_at, consumed_at, created_at`.
The code is stored **hashed**, never plaintext. Max 5 attempts; then the OTP is dead and rate-limited.

### `refresh_tokens`

`id, user_id, token_hash unique, family_id, replaces_id null, revoked_at, expires_at, created_at`.
Rotation: a used refresh token is revoked and a new one issued in the same family. **Reuse of a
revoked token revokes the whole family** (reuse detection).

> Access tokens are stateless short-lived JWTs; nothing is stored for them beyond `token_version`.

---

## 4. Providers

### `providers`

`id, user_id unique, provider_class enum(provider_class TOW_TRUCK|MOBILE_MECHANIC|VULCANISATEUR|FUEL_DELIVERY), legal_name, status enum(PENDING|VERIFIED|SUSPENDED|BANNED), accepted_terms_at, coverage geography(Polygon,4326) null, is_online bool, last_position geography(Point,4326), last_position_at, created_at, updated_at`.

`is_online` is set only for `status = VERIFIED`; a suspended provider is forced offline and its
offers are cancelled.

### `provider_capabilities`

`id, provider_id, service_type enum(problem_type-derived), vehicle_class enum(vehicle_class)`.
The join of capability × vehicle class is what dispatch filters on. Unique `(provider_id, service_type, vehicle_class)`.

### `document_requirements` — ADMIN-CONFIGURABLE (migration 004)

`id, document_type text CHECK(upper-snake-case), is_required bool, applies_to_provider_class text null (= every class), requires_expiry bool, review_status enum(PENDING|APPROVED|REJECTED), description_ar, description_fr, is_active bool, created_by, created_at, updated_at`.
Unique on `(document_type, applies_to_provider_class)` via two partial unique indexes (one for the
class-wide rows, one for the class-specific ones), so `verificationStatus` can never be ambiguous.
**The owner's decision (docs/ASSUMPTIONS.md): which documents a provider must hand over is DATA, not
code.** A new document type is a row an administrator inserts — never a migration, never a code
change, never a Postgres enum. The six defaults are seeded as rows (matching `packages/shared`'s
`DOCUMENT_TYPES`): ID_CARD, DRIVING_LICENCE, TOWING_LICENCE (TOW_TRUCK only), VEHICLE_REGISTRATION,
INSURANCE, TRUCK_PHOTO (TOW_TRUCK only, optional). A lawyer's answer changes a row, and the
integration test `test/providers.integration.spec.ts` proves that the verification output follows
without a deploy.

### `provider_documents`

`id, provider_id, requirement_id (fk document_requirements, ON DELETE RESTRICT), storage_key, status enum(PENDING|APPROVED|REJECTED), rejection_reason, reviewed_by, reviewed_at, expires_at null, created_at`.
Only MinIO keys are stored, never blob data. `expires_at` drives a verification-expiry warning job.
A partial unique index allows one PENDING document per (provider, requirement) — the same mechanism
ADR-0015 uses for offers — and a CHECK makes a rejection reason mandatory.
The app records documents; it **never asserts that a licence is valid** (see `docs/LEGAL-CHECKLIST.md` §3).

### `provider_positions`

`id, provider_id, position geography(Point,4326), accuracy_m, speed_mps, heading_deg, precision enum(FINE|COARSE), sampled_at, created_at`.
`FINE` while on a job or en route; `COARSE` (rounded, ~1 km) while idle. The retention job keeps FINE
positions for a short window and prunes COARSE ones aggressively (see §9).

### `provider_fairness`

`id, provider_id unique, offers_received_7d, offers_declined_7d, last_offer_at, fairness_score numeric`.
Drives dispatch ordering so the same nearby provider is not offered every job and starved others get a turn.

---

## 5. Requests and pricing

### `service_requests`

| Column                          | Type                                                                                                      | Notes                                              |
| ------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `id`                            | uuid pk                                                                                                   |                                                    |
| `request_key`                   | text unique                                                                                               | **idempotency key** minted by the client           |
| `customer_id`                   | uuid fk users                                                                                             |                                                    |
| `problem_type`                  | enum (`FLAT_TYRE`, `BATTERY_DEAD`, `OUT_OF_FUEL`, `ACCIDENT`, `ENGINE`, `LOCKED_OUT`, `UNKNOWN`, `OTHER`) |                                                    |
| `vehicle_class`                 | enum (`MOTORBIKE`, `CITADINE`, `BERLINE`, `SUV_4X4`, `UTILITAIRE`, `POIDS_LOURD`)                         |                                                    |
| `pickup`                        | geography(Point,4326)                                                                                     | GPS or manual pin                                  |
| `pickup_manual`                 | bool                                                                                                      | true ⇒ the driver placed the pin, do not re-derive |
| `destination`                   | geography(Point,4326) null                                                                                | null for on-spot help (jump start, tyre)           |
| `destination_type`              | enum (`CUSTOM_PIN`, `FUEL_STATION`, `DIRECTORY_ENTRY`, `NONE`)                                            |                                                    |
| `distance_m`, `duration_s`      | int null                                                                                                  | OSRM result, frozen at match time                  |
| `status`                        | enum `request_status`                                                                                     | see the state machine in `docs/ARCHITECTURE.md` §4 |
| `price_snapshot`                | jsonb not null                                                                                            | immutable REFERENCE price, ADR-0010/0017           |
| `agreed_price_minor`            | int null                                                                                                  | selected proposal price; immutable once set        |
| `agreed_price_source`           | text null (`REFERENCE`/`PROPOSAL`)                                                                        | how the driver answered                            |
| `selected_offer_id`             | uuid fk offers null                                                                                       | the one selected proposal                          |
| `selected_at`, `selection_key`  | timestamptz, text unique null                                                                             | selection audit + idempotency                      |
| `max_budget_minor`              | int null                                                                                                  | customer's maximum; auto-select threshold          |
| `tariff_version_id`             | uuid fk tariffs                                                                                           | denormalised for audit                             |
| `dispatch_attempts`             | int                                                                                                       | incremented on re-dispatch; drives escalation      |
| `offered_providers`             | uuid[]                                                                                                    | fairness accounting                                |
| `cancel_reason`, `cancelled_by` | text, enum(`CUSTOMER`,`PROVIDER`,`SYSTEM`,`ADMIN`)                                                        |                                                    |
| `version`                       | int                                                                                                       | optimistic-concurrency backstop                    |
| `created_at`, `updated_at`      | timestamptz                                                                                               |                                                    |

Indexes: GIST(`pickup`) for the spatial candidate query; `status, created_at` for the dispatch poller;
`customer_id, created_at` for history.

### `request_status_history` (append-only)

`id, request_id, from_status, to_status, actor_id null, actor_role, reason, created_at`.
This is the "status timeline" the customer sees, and the evidence for any dispute.

### `price_snapshot` (jsonb shape — frozen, versioned)

```jsonc
{
  "tariffVersionId": "uuid",
  "currency": "DZD",
  "baseFareMinor": 120000,
  "perKmFareMinor": 450,
  "distanceMeters": 32000,
  "vehicleClassMultiplierBp": 10000,
  "surcharges": [{ "code": "NIGHT", "basisMinor": 123200, "rateBp": 2000, "amountMinor": 24640 }],
  "capApplied": true,
  "capMinor": 800000,
  "totalMinor": 800000,
  "computedAt": "2026-11-09T14:02:11Z",
}
```

### `tariffs`

`id, name, version, currency, base_fare_minor, per_km_minor, min_fare_minor, max_fare_minor (the hard cap), night_surcharge_bp, remote_surcharge_bp, night_window tstzrange, is_active, effective_from, effective_to, created_by, created_at`.

Only one active tariff version may overlap a given time range (an exclusion constraint on
`[effective_from, effective_to)`). A change **never** rewrites an existing snapshot (ADR-0010).

### `tariff_vehicle_classes`

`id, tariff_id, vehicle_class, multiplier_bp, created_at`. Basis points, so `10000` = ×1.0.

---

## 6. Jobs and money

### `jobs` (provider-side record of one accepted request)

`id, request_id unique, provider_id, accepted_at, en_route_at, arrived_at, loading_at, done_at, cancelled_at, final_distance_m, earnings_minor (informational only), created_at`.

### `payment_records`

`id, request_id, job_id, method enum(PAY_CASH), amount_minor, currency, status enum(EXPECTED|RECORDED), recorded_by, note, created_at`.
Cash is the only enabled method (ADR-0012). Recorded for reconciliation and future rails, never charged.

### `extra_charges`

`id, request_id, amount_minor, reason, requested_by (provider), status enum(PENDING_APPROVAL|APPROVED|REJECTED), approved_by, approved_at, customer_notified_at, created_at`.
The only path to a price change after confirmation (ADR-0010 §5); writes a new snapshot.

### `disputes`

`id, request_id, opened_by, reason enum(PRICE|NO_SHOW|DAMAGE|BEHAVIOUR|OTHER), description, status enum(OPEN|UNDER_REVIEW|RESOLVED), resolution, resolved_by, created_at, resolved_at`.

---

## 7. Offers (dispatch)

### `offers`

| Column                               | Type                                                                                      | Notes                              |
| ------------------------------------ | ----------------------------------------------------------------------------------------- | ---------------------------------- |
| `id`                                 | uuid pk                                                                                   |                                    |
| `request_id`                         | uuid fk                                                                                   |                                    |
| `provider_id`                        | uuid fk                                                                                   |                                    |
| `rank`                               | int                                                                                       | candidate order for this round     |
| `status`                             | enum (`OFFERED`, `PROPOSED`, `ACCEPTED`, `DECLINED`, `WITHDRAWN`, `EXPIRED`, `CANCELLED`) |                                    |
| `expires_at`                         | timestamptz                                                                               | offer response timeout             |
| `distance_m`, `eta_s`                | int null                                                                                  | OSRM at offer time                 |
| `reference_price_minor`              | int not null                                                                              | the request's frozen reference     |
| `range_min_minor`, `range_max_minor` | int not null                                                                              | bounds snapshotted on the offer    |
| `range_enforced`                     | boolean not null default false                                                            | true only if optional band enabled |
| `service_type`                       | enum                                                                                      | pricing service whose band applies |
| `selected_price_minor`               | int null                                                                                  | the price the customer agreed      |
| `price_source`, `selected_at`        | text null, timestamptz null                                                               | REFERENCE/PROPOSAL + selection     |
| `created_at`, `responded_at`         | timestamptz                                                                               |                                    |

Constraints (ADR-0015):

- **Partial unique index** on `request_id WHERE status = 'ACCEPTED'` — a request can be accepted once.
- **Partial unique index** on `provider_id WHERE status IN ('OFFERED','PROPOSED')` — a provider holds
  one open offer, and waiting for the customer still counts as holding it.
- `expires_at > created_at` (a check constraint); the pricing columns are positive and the max is at
  least the min.
- A BEFORE INSERT trigger fills the reference/bounds/service from the request's frozen quote if a
  writer omits them, so an offer without a reference cannot exist. With the optional range off (the
  default) it stores the technical bounds 100 .. 1,000,000,000 minor and `range_enforced = false`;
  the tariff floor/cap does not clamp a proposal (ADR-0018).

### `proposal_ranges`

`id, service_type enum, vehicle_class enum, enabled boolean not null default false, min_bp int,
max_bp int, updated_by uuid null, created_at, updated_at`. Unique `(service_type, vehicle_class)`,
check `0 < min_bp <= max_bp <= 20000`. Defaults (8000, 15000) are seeded for every pair but
`enabled = false` (ADR-0018): the range is OFF unless an administrator explicitly enables it, and
every change is audited (`proposal_range.updated`) with before/after values including `enabled`.

### `offer_proposals`

`id, offer_id unique, request_id, provider_id, price_minor int > 0, price_source
(REFERENCE|PROPOSAL), status (ACTIVE|WITHDRAWN|EXPIRED|SELECTED|CANCELLED), expires_at, created_at,
withdrawn_at, selected_at`. One row per offer (a withdrawn offer cannot be re-used; the driver remains
free for another request). Active proposals expire after `PROPOSAL_TTL_SECONDS`; the expiry sweep
closes the offer and lets dispatch re-dispatch when no open offer remains.

Selection is serialised on the request row (`SELECT … FOR UPDATE`), then the proposal/offer rows. The
selected proposal becomes `SELECTED`, its offer `ACCEPTED`, every sibling `CANCELLED`, and
`service_requests.agreed_price_minor` is written once. A trigger refuses any later change to the
agreed price or selected offer. `offer_proposals` is append-only evidence: withdrawals, expiry and
selection are status moves, never deletes.

### The market statistic

There is **no stored per-provider statistic**. The worker computes one JSON snapshot (rolling 30 days,
explicit `PROPOSE` rows only, grouped by vehicle class × distance band × wilaya), suppresses cells
with fewer than 5 proposals or fewer than 3 providers, and caches it under `market:stats:v1` in Redis.
Customers and providers see one published cell; admins see every cell and its counts. No individual
proposal is exposed. Unbounded proposals (ADR-0018) flow into the same aggregate; `ACCEPT_REFERENCE`
still never enters it.

### Search widening and decline-all

`service_requests.search_radius_m` (int null, positive when set) stores a per-request widened dispatch
radius. `POST /v1/requests/{id}/proposals/decline-all` cancels every ACTIVE proposal and open offer
(append-only status moves), moves `OFFERED -> SEARCHING`, and either waits at the current radius
(resetting exhausted dispatch attempts) or doubles `search_radius_m` (base 20 km, capped at 100 km)
for the next dispatch round. An audit row `request.proposals_declined_all` records the choice.

---

## 8. Community directory, ratings, trust and safety

### `directory_entries`

`id, type enum(MECHANIC|VULCANISATEUR|FUEL_STATION|TOW_PRO), name, phone_e164, location geography(Point,4326), address, wilaya, status enum(PENDING|APPROVED|REJECTED|DUPLICATE), added_by (user or provider), source enum(USER|PROVIDER|ADMIN|IMPORT), duplicate_of_id, verified_by, verified_at, created_at`.

### `directory_reports`

`id, entry_id, reporter_id, reason enum(WRONG_DATA|CLOSED|PRICE|OTHER), description, status enum(OPEN|ACTIONED|DISMISSED), created_at`.

### `ratings`

`id, request_id, rater_id, rated_provider_id, stars int check (1..5), comment, created_at`. Unique `(request_id, rater_id)`.

### `reports`

`id, request_id, reporter_id, target_type enum(PROVIDER|CUSTOMER|DIRECTORY_ENTRY), target_id, reason, description, status, escalated_at, created_at`.

Trust-and-safety signals are **derived**, not stored as scores: repeated cancellations come from
`request_status_history`, fake-request throttling from rate-limit counters, off-app-payment reports
from `reports`. Each has a scheduled job that raises an admin flag, and an `audit_log` trail.

---

## 9. Partner API and events

### `partners`

`id, name, status enum(ACTIVE|SUSPENDED), contact_email, sandbox_only bool, dpa_signed_at (data-processing agreement, see `docs/LEGAL-CHECKLIST.md`), created_at`.

### `partner_api_keys`

`id, partner_id, key_prefix, key_hash, scopes text[], rate_limit_rpm, sandbox_mode bool, last_used_at, revoked_at, expires_at, created_at`.
Only the prefix is stored in the clear; the secret is hashed and shown once at creation.

### `webhook_endpoints`

`id, partner_id, url, secret_hash, events text[], is_active, created_at`.

### `webhook_deliveries`

`id, endpoint_id, event_id, payload jsonb, attempt int, status enum(PENDING|DELIVERED|FAILED|ABANDONED), response_code, error, next_retry_at, created_at, delivered_at`.
Retry: exponential backoff with jitter, 8 attempts, then `ABANDONED` plus an admin alert.

### `domain_events` — transactional outbox

`id, sequence bigserial, type text, aggregate_type, aggregate_id, payload jsonb, occurred_at`.
Written **in the same transaction** as the state change it describes, then published by the worker, so
no event can be lost between "the row changed" and "the partner was told".

---

## 10. Operational tables

### `audit_log` (append-only, never pruned by retention)

`id, actor_id null, actor_role, action text, entity_type, entity_id, before jsonb, after jsonb, ip inet, user_agent, created_at`.
Required for every money change, every status change, every ban/suspend, every document review, every
data export or deletion of a customer's data.

### `sos_events`

`id, user_id, request_id null, kind enum(SOS|EMERGENCY_CALL), location geography null, created_at, escalated_at`.
An SOS action never requires the network (it is an `sms:`/`tel:` deep link); if it does reach the API
it is recorded and escalated to admins.

### `demand_heatmap` / `staging_points`

`demand_heatmap(id, geohash text, window_start, window_end, request_count)` — coarse aggregates, no
personal data, used for the provider staging suggestions. `staging_points(id, type, name, location,
geohash, wilaya, source)` — fuel stations and highway junctions used as recommendations.

### `notification_outbox`

`id, channel enum(SMS|EMAIL|PUSH_WEB|PUSH_FCM), recipient, template, payload jsonb, status, attempts,
next_retry_at, created_at`. Dead-letter after 8 attempts.

### `data_deletion_requests`

`id, user_id, status enum(RECEIVED|PROCESSING|COMPLETED|REJECTED), requested_at, executed_at, evidence jsonb, created_at`.
Law 18-07 right to erasure: the completion record itself is retained (it is the proof), the personal
data is not.

---

## 11. Retention and minimisation (what the purge job does)

| Table                         | Retention                               | Rationale                                                    |
| ----------------------------- | --------------------------------------- | ------------------------------------------------------------ |
| `provider_positions` (FINE)   | 7 days after the job ends               | dispatch and dispute evidence only                           |
| `provider_positions` (COARSE) | 24 h                                    | staging suggestions need coarse aggregates, not audit trails |
| `request_status_history`      | 24 months                               | disputes, stats, then anonymised                             |
| `offers` (EXPIRED/DECLINED)   | 90 days                                 | fairness analytics                                           |
| `audit_log`                   | never pruned                            | legal evidence duty                                          |
| `domain_events`               | 90 days                                 | delivery audit is in `webhook_deliveries`                    |
| `auth_otps`                   | 24 h after expiry                       | nothing to keep                                              |
| `refresh_tokens`              | 30 days after revocation                | reuse detection window                                       |
| `sos_events`                  | location nulled after 30 days, row kept | location no longer needed                                    |

The purge job runs on a BullMQ cron, is idempotent, writes one `audit_log` row per run with the row
counts, and a **test asserts it actually deletes** (see `docs/TEST-STRATEGY.md`, mandatory case M-10).

---

## 12. Migration rules

1. Every migration is a pair of `up`/`down` (ADR-0003); a CI job asserts `down` returns the schema to
   the previous migration's state.
2. A migration must be backward compatible with the currently deployed code (expand → migrate →
   contract) so a rolling deploy never breaks.
3. Adding a `NOT NULL` column to a live table requires a default or a backfill in the same migration.
4. Spatial indexes are created with `CREATE INDEX ... USING GIST`, and any table with more than a
   million rows must `ANALYZE` in the same migration.
5. `schema.ts` (the generated TypeScript types) is regenerated in CI and the build fails on drift.
