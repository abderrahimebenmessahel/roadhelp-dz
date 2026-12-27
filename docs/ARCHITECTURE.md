# Architecture — RoadHelp DZ

- **Status**: Draft for approval (Phase 0)
- **Date**: 2026-11-09
- Mermaid diagrams render on GitHub. Every decision here has an ADR in `docs/ADR/`.

---

## 1. System context

```mermaid
flowchart TB
    subgraph clients["Clients"]
        CUST["Customer PWA<br/>(React + Vite, MapLibre, RTL)"]
        PROV["Provider app<br/>(Expo React Native)"]
        ADMIN["Admin dashboard<br/>(React)"]
        PARTNER["Partner system<br/>(e.g. Yassir)"]
    end

    subgraph platform["RoadHelp DZ platform"]
        EDGE["API gateway / NestJS app<br/>auth, validation, rate limits, RBAC"]
        WS["Realtime gateway<br/>Socket.IO"]
        ENGINE["Dispatch engine<br/>PostGIS + OSRM"]
        W["Worker<br/>BullMQ jobs"]
        DIR["Directory service<br/>community mechanics"]
    end

    subgraph data["Data & infra (self-hosted)"]
        PG[("PostgreSQL + PostGIS")]
        RD[("Redis<br/>queues, rate limits, presence")]
        S3[("MinIO<br/>documents & photos")]
        OSRM["OSRM<br/>routing"]
        TILES["PMTiles<br/>Algeria vector tiles"]
    end

    subgraph ext["External adapters (env-configured)"]
        SMS["SMS / OTP provider"]
        PUSH["FCM + Web Push / VAPID"]
        PAY["Payment (flag off)"]
        GEO["Geocoding"]
    end

    CUST --> EDGE
    PROV --> EDGE
    ADMIN --> EDGE
    PARTNER -->|"REST /v1 + webhooks (HMAC)"| EDGE
    CUST -.-> WS
    PROV -.-> WS
    ADMIN -.-> WS
    EDGE --> ENGINE
    EDGE --> PG
    EDGE --> RD
    ENGINE --> PG
    ENGINE --> OSRM
    W --> PG
    W --> RD
    W --> S3
    DIR --> PG
    EDGE --> S3
    EDGE --> SMS
    EDGE --> PUSH
    EDGE -.-> PAY
    EDGE -.-> GEO
    CUST -.-> TILES
    ADMIN -.-> TILES
```

### Why this shape

- One deployable API app (NestJS) that owns all writes, so authorization and money are enforced in
  exactly one place. Web and mobile clients never talk to the database.
- A separate worker for anything slow or scheduled (email, SMS, retention purge, offer timeouts,
  demand heatmap, webhook delivery). Keeps request latency predictable.
- Dispatch is a module inside the API app (synchronous path for correctness) but every long or
  retryable step goes through BullMQ.

---

## 2. Repository layout

```text
roadhelp-dz/
├── AGENTS.md                     # engineering constitution (read first)
├── docs/                         # PRD, ARCHITECTURE, ADR, DATA-MODEL, API-DESIGN, SECURITY…
├── apps/
│   ├── api/                      # NestJS: auth, requests, dispatch, admin, partner API
│   ├── worker/                    # BullMQ jobs: notifications, timers, retention, heatmap
│   ├── web-customer/             # React + Vite PWA (Arabic RTL default)
│   ├── web-admin/                # React dashboard
│   └── mobile-provider/          # Expo React Native
├── packages/
│   ├── shared/                   # domain types, tariff rules, request state machine, i18n keys
│   ├── dispatch/                 # the dispatch engine: PostGIS search, guarded acceptance,
│   │                            #   idempotency, queue contracts, OSRM adapter (API + worker share it)
│   ├── api-client/               # generated from the OpenAPI spec
│   ├── ui/                       # design-system components (RTL aware)
│   └── config/                   # tsconfig, eslint, prettier presets
├── compose/                      # docker-compose.yml and per-service configs
├── scripts/                      # verify, seed, migrate, osrm download, coverage gates
├── .github/                      # CI, PR and issue templates
└── Makefile                      # one-command entry points
```

---

## 3. Module map (inside `apps/api`)

| Module          | Responsibility                                                                                                                                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `auth`          | OTP login (`+213`), access tokens (short-lived), rotating refresh tokens, RBAC guards                                                                                                                                                                  |
| `users`         | Customer and provider profiles, consent, export/delete                                                                                                                                                                                                 |
| `providers`     | Onboarding, document upload, status lifecycle, online/offline, capability profile                                                                                                                                                                      |
| `requests`      | Request creation, frozen reference snapshot, proposal list/selection, budget, state machine, cancellation rules                                                                                                                                        |
| `tariff`        | Tariff versioning, surcharges, hard cap, price computation (server-side only)                                                                                                                                                                          |
| `dispatch`      | Candidate search, five-offer batches, reference+bounds snapshots (optional band OFF by default, ADR-0018), proposal submit/withdraw/select, decline-all/widen, timeouts, re-dispatch, fairness, concurrency (the engine itself is `packages/dispatch`) |
| `tracking`      | Provider location ingest (precision-bounded, throttled), ETA, live events over Socket.IO — every connection authenticated at the handshake, every room authorized from the database                                                                    |
| `directory`     | Community mechanics/stations, moderation, duplicate detection                                                                                                                                                                                          |
| `notifications` | SMS/OTP, push (FCM, Web Push), email fallback — behind ports                                                                                                                                                                                           |
| `messaging`     | `tel:` / `sms:` link builders, SOS escalation, share-trip tokens                                                                                                                                                                                       |
| `admin`         | Verification queue, disputes, reports, bans, audit log, metrics                                                                                                                                                                                        |
| `partner`       | `/v1` API keys with scopes, rate limits, HMAC webhooks, sandbox mode                                                                                                                                                                                   |
| `diagnostic`    | Rule-based question tree, pluggable (disabled) diagnosis interface                                                                                                                                                                                     |
| `observability` | Structured logs, OpenTelemetry traces, Prometheus metrics, health/readiness                                                                                                                                                                            |

The rule: **money and state transitions live in exactly one module each**, and they call
`packages/shared` for the pure rules (tariff formula, state machine) so those rules are unit-tested
without a database. Phase 2 added one more: **the dispatch engine lives in exactly one package**
(`packages/dispatch`), which the API and the worker both construct, because the worker's dispatch
round and the API's accept route must be the same code — a second copy is a second place for the
ranking, the offers and the guarded selection to be wrong. ADR-0017 extends that same package with
`ProposalService`: the request row is locked before the proposal/offer, exactly one selection wins, and
`agreed_price_minor` is written once beside the untouched reference snapshot.

---

## 4. Request lifecycle state machine

The single source of truth is `packages/shared/src/request-state-machine.ts`. Illegal transitions
**throw**. Any change requires an ADR.

```mermaid
stateDiagram-v2
    [*] --> DRAFT: customer starts request (offline queue allowed)
    DRAFT --> PENDING_PRICING: location + problem type resolved
    PENDING_PRICING --> AWAITING_CONFIRMATION: price computed and shown
    AWAITING_CONFIRMATION --> SEARCHING: customer confirms (price frozen in snapshot)
    SEARCHING --> OFFERED: up to five offers sent (response timeout running)
    OFFERED --> SEARCHING: offers declined/withdrawn/expired → re-dispatch (fairness++)
    OFFERED --> ACCEPTED: customer selects one proposal (row lock, single winner)
    ACCEPTED --> EN_ROUTE: provider starts navigation
    EN_ROUTE --> ARRIVED: provider at pickup (geofence confirmed)
    ARRIVED --> LOADING: non-towing help → IN_PROGRESS instead
    LOADING --> DONE: job complete
    DONE --> [*]
    AWAITING_CONFIRMATION --> CANCELLED: customer cancels free
    SEARCHING --> CANCELLED: customer cancels (fee rules apply after grace window)
    OFFERED --> CANCELLED: no provider after N attempts → admin escalation
    ACCEPTED --> CANCELLED: provider cancels → re-dispatch from SEARCHING
    EN_ROUTE --> CANCELLED: cancellation (both sides, rule-based)
    CANCELLED --> [*]
    DONE --> DISPUTED: report within window
    DISPUTED --> RESOLVED: admin action
    RESOLVED --> [*]
```

Cancellation and pricing rules are documented in `docs/API-DESIGN.md` §Cancellation.

---

## 5. Dispatch flow

```mermaid
sequenceDiagram
    participant C as Customer PWA
    participant A as API
    participant Q as BullMQ (Redis)
    participant PG as PostgreSQL + PostGIS
    participant O as OSRM
    participant P as Provider app

    C->>A: POST /v1/requests (Idempotency-Key)
    A->>A: validate, resolve location, compute price (tariff + cap)
    A->>PG: INSERT request (status SEARCHING, price snapshot)
    A->>Q: enqueue dispatch-request-jobs
    A-->>C: 201 { requestId, price, status }
    Q->>PG: SELECT eligible providers near pickup (PostGIS, service + class)
    loop offer rounds (max N)
        Q->>O: routing distance/ETA (cached, batch)
        Q->>PG: INSERT offers (status OFFERED, expiresAt)
        PG-->>P: realtime offer push
        alt accepts within timeout
            P->>A: POST /v1/offers/{id}/accept
            A->>PG: UPDATE ... WHERE id AND status='OFFERED' (atomic)
            alt row updated
                A->>PG: request → ACCEPTED, other offers → EXPIRED
                A-->>P: accepted
            else no row updated
                A-->>P: 409 offer already taken (another provider won)
            end
        else declined or timeout
            A->>PG: offer → DECLINED/EXPIRED, fairness counter++
            Q->>Q: next candidate / next round
        end
    end
    Q->>A: N attempts exhausted → admin escalation notification
```

**Concurrency safety**: acceptance is a single conditional `UPDATE offers SET status='ACCEPTED'
WHERE id=$1 AND status='OFFERED'` inside a transaction that then re-checks the request status.
A database constraint (one accepted offer per request) is the final backstop. See `docs/SECURITY.md`
and the integration tests in `apps/api/test/dispatch.integration.spec.ts` (Phase 2).

---

## 6. Data flow: location and privacy

```mermaid
flowchart LR
    subgraph collect["Collection"]
        A1["Provider GPS while ONLINE/JOB"]
        A2["Customer pickup + destination pins"]
        A3["Dropped pins (cancelled requests)"]
    end
    subgraph store["Storage policy"]
        B1["provider_positions: coarse when idle, fine when en route<br/>pruned by retention job"]
        B2["request_pickup: stored at dispatch precision only"]
        B3["dropped pins discarded after 24h unless j→job"]
    end
    A1 --> B1
    A2 --> B2
    A3 --> B3
    B1 -->|"purge job (BullMQ cron)"| J["retention_purge"]
    B2 --> J
    J --> K["audit_log entry per purge run"]
```

---

## 7. Realtime strategy

| Need                                         | Mechanism                                                                                                                          |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Live provider position on customer/admin map | Socket.IO room `request:{id}` (server → client), position updates throttled to ~1/5s                                               |
| Offer push to provider                       | Socket.IO room `provider:{id}` + push notification fallback (FCM)                                                                  |
| Status timeline updates                      | Socket.IO broadcast on every legal state transition                                                                                |
| Partner systems                              | Webhooks (HMAC-signed, retried with backoff, delivery log in DB). SSE for partners is a documented future option, not built in v1. |
| Connection loss                              | Client reconnects and re-syncs by fetching `GET /v1/requests/{id}` (idempotent, safe)                                              |

---

## 8. Offline and weak-network design (customer PWA)

1. **Local queue**: request drafts live in IndexedDB with an idempotency key minted on device.
2. **Background sync** (where supported) or manual retry with exponential backoff.
3. **Cached map area**: PMTiles for the current region cached by the service worker; the area is
   prefetched on first load.
4. **Optimistic UI**: the price screen is read-only; confirmation waits for the server's authoritative
   price snapshot.
5. **SOS**: a native `sms:` deep link with the location text and a `tel:` link to emergency numbers —
   no network required beyond cellular SMS.

---

## 9. Infrastructure topology (`docker compose up`)

| Service                  | Image                                               | Purpose                                           |
| ------------------------ | --------------------------------------------------- | ------------------------------------------------- |
| `postgres`               | `postgis/postgis:16-3.4`                            | primary datastore, spatial index                  |
| `redis`                  | `redis:7-alpine`                                    | queues, rate limits, presence, pub/sub            |
| `minio`                  | `minio/minio`                                       | S3-compatible object storage for documents/photos |
| `osrm`                   | `osrm/osrm-backend` (Algeria extract, custom build) | road routing distance/ETA                         |
| `api`                    | built from `apps/api`                               | NestJS app                                        |
| `worker`                 | built from `apps/worker`                            | BullMQ processors                                 |
| `web-customer`           | built from `apps/web-customer`                      | PWA (nginx static + SW)                           |
| `web-admin`              | built from `apps/web-admin`                         | admin dashboard                                   |
| `prometheus` / `grafana` | official images                                     | metrics and dashboards                            |

Ports, volumes and healthchecks are in `compose/docker-compose.yml`. Nothing here requires a paid
account or network egress beyond pulling images and the Geofabrik extract.

The region's vector tiles are a BUILD artifact, not a service: Planetiler produces
`data/maps/tiles/region.pmtiles` (OpenMapTiles schema, z0–z14), the `tileserver` nginx serves it and
the glyph ranges from the same origin. The commands, measurements and every asset's licence are in
`docs/MAP-PIPELINE.md`.

---

## 10. Environments

| Environment  | Purpose                              | Notes                                                                     |
| ------------ | ------------------------------------ | ------------------------------------------------------------------------- |
| `local`      | development and tests                | Testcontainers for integration tests; `docker compose` for the full stack |
| `ci`         | GitHub Actions                       | lint, typecheck, unit, integration, build, security scan                  |
| `staging`    | pre-production, sandbox for partners | fake providers, test credentials                                          |
| `production` | live                                 | documented in Phase 7 runbooks                                            |

Configuration is **env-only** and validated at boot (fail fast on a missing required variable).

---

## 11. Cross-cutting concerns

- **Logging**: structured JSON (pino) with a request id, never logging location payloads or tokens.
- **Tracing**: OpenTelemetry traces exported over OTLP to a collector defined in env (disabled by default locally).
- **Metrics**: Prometheus at `/metrics`, including dispatch latency, offer acceptance, acceptance
  timeouts, price-cap hits, and 5xx by route.
- **Health**: `/health/live` and `/health/ready` (DB, Redis, OSRM, MinIO reachability).
- **Errors**: Sentry-compatible hook, disabled unless `SENTRY_DSN` is set.

---

## 12. Known limits of this design

Recorded honestly in `docs/KNOWN-LIMITS.md`. Highlights: the live SMS/payment providers cannot be
tested without accounts; load-test numbers depend on the local machine; OSRM routing quality depends
on the Geofabrik extract we download.
