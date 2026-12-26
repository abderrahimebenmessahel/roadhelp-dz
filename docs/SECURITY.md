# Security — RoadHelp DZ

- **Status**: Draft for approval (Phase 0)
- **Date**: 2026-11-09
- Mindset: OWASP ASVS Level 2 and the OWASP Mobile Top 10, applied to a platform that stores
  **location data of stranded people** and negotiates **who gets to rescue them**. That combination
  is what makes this platform dangerous if it is built carelessly.
- This file is the threat model. Per-phase audit findings go in `docs/PHASE-REPORTS/phase-N.md`.

---

## 1. Assets

| Asset                         | Why it matters                                                             |
| ----------------------------- | -------------------------------------------------------------------------- |
| Customer location history     | A stranded driver's position over time reveals where they live and work    |
| Provider location & home base | Providers are identifiable people with vehicles                            |
| Phone numbers                 | Direct contact, SIM-swap and harassment risk                               |
| Service requests              | Reveal an accident, a breakdown, a person in distress                      |
| Tariff and price snapshots    | Commercial integrity; a manipulated price is a direct harm to the customer |
| Provider documents            | National ID, licence, vehicle papers, insurance — identity theft material  |
| Partner API keys              | A key is a bearer right to create requests on someone else's behalf        |
| Audit log                     | The evidence trail for disputes, bans and legal duties                     |
| Admin credentials             | Full control over providers, tariffs and money                             |

---

## 2. Trust boundaries

```mermaid
flowchart TB
    subgraph internet["Untrusted: internet"]
        C["Customer PWA (any browser)"]
        P["Provider phone (any device)"]
        X["Partner system (third party)"]
    end
    subgraph edge["Boundary 1 - TLS, rate limits, CORS, CSP"]
        A["API (NestJS)"]
    end
    subgraph inside["Boundary 2 - internal network, no public ingress"]
        W["Worker"]
        S["Socket.IO gateway"]
    end
    subgraph data["Boundary 3 - secrets from env only"]
        PG[("Postgres+PostGIS")]
        RD[("Redis")]
        M[("MinIO")]
    end
    C --> A
    P --> A
    X -->|signed webhooks out| X
    A <--> S
    A --> PG
    W --> PG
    W --> RD
    A --> RD
    A --> M
```

---

## 3. STRIDE analysis

### S — Spoofing

| Threat                                        | Mitigation                                                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Forging a customer request                    | OTP login (ADR-0007); access tokens are short-lived JWTs with a rotating key; every request route is behind an auth guard |
| Guessing an OTP                               | 6-digit code, hashed storage, 5-attempt cap, per-phone and per-IP rate limits                                             |
| Stealing a refresh token and using it forever | Opaque rotating tokens, stored hashed; **reuse detection revokes the whole family**                                       |
| Impersonating a partner                       | Per-partner API key, hashed at rest, scoped, revocable, rate-limited; sandbox keys cannot touch production data           |
| Forging a webhook to the partner              | HMAC-SHA256 signature over `ts.body`, timestamp within 5 minutes, secret per endpoint                                     |
| Replaying a signed webhook                    | Consumer-side dedup on `eventId`; the delivery log records every attempt                                                  |
| A compromised device                          | Short token lifetime + rotation limits the blast radius; provider device binding is a Phase 4 option                      |

### T — Tampering

| Threat                                                  | Mitigation                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client-side reference manipulation                      | The reference is computed server-side only (ADR-0010); a `price` field in the create body is a validation error                                                                                                                                                                 |
| Editing a price snapshot or the agreed price            | `price_snapshot` and `agreed_price_minor` are immutable; a trigger refuses later changes; extra charges need an admin approval                                                                                                                                                  |
| Proposing an absurd or forged price                     | Server re-validates the positive whole-dinar price against the offer snapshot: the technical ceiling (default 10,000,000 DZD) and, only if explicitly enabled, the optional band. No client-supplied bound is trusted; the tariff cap constrains the reference only (ADR-0018). |
| Guessing another driver's proposal                      | The customer list reveals no provider identity beyond a display name; providers never receive another provider's price; stats are suppressed below 5 proposals / 3 providers                                                                                                    |
| Tampering with request state                            | Legal transitions only, in the shared state machine; the DB transition is a guarded single `UPDATE`                                                                                                                                                                             |
| Mass assignment / over-posting                          | Zod schemas **reject unknown fields**; DTOs are explicit per endpoint                                                                                                                                                                                                           |
| Modifying a provider's document status                  | Verification is admin-only, audited, and the document status transitions are enforced in the DB                                                                                                                                                                                 |
| Tampering with a webhook body on its way to the partner | HTTPS + HMAC; the partner verifies with its own shared secret                                                                                                                                                                                                                   |

### R — Repudiation

| Threat                              | Mitigation                                                                                                      |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| "The provider never came"           | `request_status_history` is append-only, timestamped, with actor and role; `jobs` stores accepted/arrived times |
| "I never cancelled"                 | `cancelled_by` + reason + timing; the customer-facing cancel dialog shows the fee before the action             |
| "The app charged me more"           | Immutable price snapshot per request + tariff version id, replayable for a dispute                              |
| "An admin changed my tariff"        | `audit_log` on every money change and every ban/suspend, with before/after jsonb                                |
| A partner denies receiving an event | `webhook_deliveries` records every attempt with status, response code and error                                 |

### I — Information disclosure

| Threat                                                 | Mitigation                                                                                                                                                                               |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Another customer reads my request                      | Object-level authorization on every id: ownership is checked in SQL `WHERE` clauses, not only in a guard                                                                                 |
| Another provider sees a competitor's position          | Provider positions go only to the customer of the active request and admins; a provider's room membership is evicted when the job ends or the account is suspended (Phase 5 audit, HIGH) |
| Exact pickup address exposed via share-trip            | Share links show a **coarse** position, vehicle class and ETA only — never the phone number or address                                                                                   |
| Error messages leaking internals                       | RFC 7807 with a stable `code`; stack traces, SQL and internal ids never leave the process                                                                                                |
| Documents (ID, licence) exposed                        | MinIO objects are private; access is via short-lived pre-signed URLs bound to the admin who requested them                                                                               |
| Enumeration of phone numbers                           | OTP endpoints respond identically whether or not the number exists                                                                                                                       |
| Geocoding/ routing provider learning our users' habits | Self-hosted Nominatim and OSRM for production; public endpoints are development-only                                                                                                     |
| Logs containing location or tokens                     | Structured logging with an explicit field allow-list; location payloads are logged at debug level only, and never in production                                                          |
| OpenAPI spec leaking internal endpoints                | The published spec excludes admin routes and internal diagnostics                                                                                                                        |

### D — Denial of service

| Threat                             | Mitigation                                                                                                                        |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Fake request flood                 | Per-phone and per-IP rate limits, device fingerprint for the offline queue, and fake-request throttling that raises an admin flag |
| OTP bombing a phone number         | 3 requests / 15 min per number, 20 / hour per IP, and a cooldown after 5 failed verifications                                     |
| OSRM exhausted by routing calls    | OSRM responses cached by coordinate pair; per-route limits; a circuit breaker with a degraded fallback to straight-line distance  |
| Webhook retry storm                | 8 attempts with exponential backoff + jitter, then abandoned and alerted — never an unbounded loop                                |
| Expensive spatial queries          | PostGIS GiST index; bounded radius; the candidate query has a hard row cap                                                        |
| Redis as a single point of failure | BullMQ and rate-limited paths fail **loudly** (503 + alert) rather than silently allowing unlimited access                        |

### E — Elevation of privilege

**RBAC matrix (Phase 5).** `ADMIN` and `SUPER_ADMIN` may do everything. `MODERATOR` is a staff role
added in migration 011 with a deliberately narrower mandate — it can read every dashboard, review
submitted documents, moderate the directory and open/resolve disputes, but it cannot verify,
suspend or ban a provider, create a tariff version, or configure document requirements. The UI does
not render the controls it may not use, the guard refuses the route, and the service re-checks; the
tests assert both the allowed and the refused path.

| Action                                              | ADMIN / SUPER_ADMIN | MODERATOR   |
| --------------------------------------------------- | ------------------- | ----------- |
| Read queue, live, metrics, audit, tariffs, disputes | yes                 | yes         |
| Review a submitted document                         | yes                 | yes         |
| Approve / reject a directory entry                  | yes                 | yes         |
| Open or resolve a dispute                           | yes                 | yes         |
| Verify / suspend / ban a provider                   | yes                 | **no**      |
| Create a tariff version                             | yes                 | **no**      |
| Change a proposal band (service × vehicle)          | yes                 | **no**      |
| See suppressed market cells and their counts        | yes                 | yes         |
| Create / edit document requirements                 | yes                 | **no**      |
| See an unmasked directory phone                     | yes                 | no (masked) |

| Threat                                    | Mitigation                                                                                                                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A customer reaching admin routes          | RBAC on every route: a global bearer guard, `@Roles` metadata, and a service check; `ADMIN`, `SUPER_ADMIN` and `MODERATOR` are distinct (matrix above)                         |
| A provider reading another provider's job | Ownership checked in the query; a provider can only read the job it holds the accepted offer for                                                                               |
| A suspended provider continuing to work   | Suspension forces `is_online = false`, cancels open offers, and the job route re-checks provider status on every transition                                                    |
| A provider proposing after suspension     | `propose`/`accept-reference` take a SHARE lock on the provider row and require `VERIFIED`; selection re-checks it under the request lock                                       |
| Two customers selecting two proposals     | The request row is locked before the proposal/offer, a partial unique index allows one ACCEPTED offer per request, and a different proposal is a 409                           |
| Flooding proposals / selections           | Per-route per-minute limits on `propose`, `accept-reference`, `withdraw`, `select`, `budget` and `decline-all`; one active proposal per offer; withdrawn/declined offers close |
| A partner key escalating scope            | Scopes are enforced server-side on the key's own scope list; a key cannot be widened by a request body                                                                         |
| Token key compromise                      | `tokenVersion` per deployment; bumping it invalidates every access token immediately; the signing key is env-only                                                              |

---

## 4. Data protection by design (Law 18-07 mapping)

| Duty                          | Engineering obligation                                                                     | Where                   |
| ----------------------------- | ------------------------------------------------------------------------------------------ | ----------------------- |
| Consent                       | Per-purpose consent table; operations blocked without `ESSENTIAL_SERVICE`                  | `DATA-MODEL.md` §3      |
| Purpose limitation            | Location is used for dispatch and dispute evidence only; the retention job enforces it     | `DATA-MODEL.md` §11     |
| Minimisation                  | Idle positions stored coarse (≈1 km); share links are coarse; admin views are time-limited | ADR-0013, API-DESIGN §5 |
| Retention                     | Scheduled purge job with an audit-logged summary and a test that proves deletion           | `DATA-MODEL.md` §11     |
| Portability                   | `GET /v1/me/export`                                                                        | API-DESIGN §10          |
| Erasure                       | `POST /v1/me/delete-request` with an execution evidence record                             | `DATA-MODEL.md` §10     |
| Processor duties for partners | Partner DPA fields in the schema; sandbox vs production separation; webhook data minimised | API-DESIGN §8           |
| Breach duty                   | A documented breach procedure in the Phase 7 runbook (owner's decision to fill in)         | ROADMAP Phase 7         |

---

## 5. Controls checklist (ASVS L2 highlights)

- [ ] TLS everywhere, HSTS, secure cookies (`HttpOnly`, `Secure`, `SameSite=Lax`).
- [ ] CSP with no `unsafe-inline` (nonce or hash based) for both web apps; `frame-ancestors 'none'`.
- [ ] CORS allow-list per origin; no wildcard with credentials.
- [ ] Strict security headers (`X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`).
- [ ] Input validated at every boundary (HTTP, queue, webhook in, webhook out).
- [ ] Parameterised queries everywhere; Kysely for SQL, never string concatenation.
- [ ] Object-signed pre-signed URLs for MinIO with a 5-minute TTL and an explicit content-type.
- [ ] Dependency scanning and secret scanning in CI, with a blocking severity threshold.
- [ ] No secrets in the repo; `.env.example` is the only committed env file, and it contains no values.
- [ ] Rate limiting on every public endpoint; limits are configurable.
- [ ] Health endpoints leak no version or internal detail.
- [ ] Sentry-style error reporting is disabled unless `SENTRY_DSN` is set, and scrubs location fields.

## 6. Incident and escalation basics

- SOS escalation path exists in v1: `sos_events` + admin notification (Phase 5).
- Security disclosure: `SECURITY.md` at the repository root carries a reporting address placeholder
  that the **owner must replace before public release**. Until then, it states that no disclosure
  channel has been designated yet — deliberately honest, not a fabricated inbox.
- A breach procedure (notify authorities, notify affected users) is a Phase 7 deliverable whose legal
  content is a lawyer's, recorded in `docs/LEGAL-CHECKLIST.md`.

## 7. Phase gates

`security-auditor` runs at the end of phases 1, 2, 5, 6 and 7. Findings are either fixed or deferred
with a dated entry in `docs/KNOWN-LIMITS.md` that says who decided to defer it and why.
