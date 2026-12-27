# Architecture Decision Records

Every decision that is expensive to reverse lives here. A decision may only be changed by a **new**
ADR that supersedes the old one (status `Superseded by ADR-NNNN`); never edit history.

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-record-architecture-decisions.md) | Record architecture decisions | Accepted |
| [0002](0002-nestjs-for-api.md) | NestJS for the API application | Accepted |
| [0003](0003-kysely-and-node-pg-migrate.md) | Kysely + node-pg-migrate for data access and migrations | Accepted |
| [0004](0004-monorepo-pnpm-workspaces.md) | pnpm workspaces monorepo, TypeScript everywhere | Accepted |
| [0005](0005-postgresql-postgis-redis.md) | PostgreSQL + PostGIS, Redis, MinIO, self-hosted OSRM | Accepted |
| [0006](0006-socket-io-for-realtime.md) | Socket.IO for realtime; webhooks for partners | Accepted |
| [0007](0007-otp-auth-with-rotating-refresh-tokens.md) | SMS/email OTP auth with rotating refresh tokens | Accepted |
| [0008](0008-ports-and-adapters-for-integrations.md) | Ports and adapters for every external integration | Accepted |
| [0009](0009-vitest-testcontainers-playwright-k6.md) | Vitest + Testcontainers + Playwright + k6 | Accepted |
| [0010](0010-server-side-pricing-only.md) | Prices are computed server-side only | Accepted |
| [0011](0011-maplibre-and-pmtiles.md) | MapLibre GL JS + PMTiles, never public OSM/OSRM in production | Accepted |
| [0012](0012-cash-first-payments-behind-a-flag.md) | Cash-first payments behind a disabled feature flag | Accepted |
| [0013](0013-expo-for-provider-app.md) | Expo (React Native) for the provider app | Accepted |
| [0014](0014-deferred-licence-and-legal-form.md) | Licence and legal form deferred; placeholder only | Superseded by ADR-0019 |
| [0015](0015-dispatch-concurrency-in-the-database.md) | Dispatch concurrency is enforced in the database, not only in code | Accepted |
| [0016](0016-map-worker-without-blob-urls.md) | Map worker without blob URLs | Accepted |
| [0017](0017-reference-price-driver-proposal.md) | Reference price, driver proposal, customer selection | Superseded in part by ADR-0018 |
| [0018](0018-unbounded-driver-proposals.md) | Unbounded driver proposals, reference-only tariff cap | Accepted; supersedes range part of ADR-0017 |
| [0019](0019-apache-2-licence.md) | Apache-2.0 licence and public-repository release | Accepted; supersedes ADR-0014 |

Template: [TEMPLATE.md](TEMPLATE.md)
