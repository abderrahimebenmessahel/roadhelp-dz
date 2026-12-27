# RoadHelp DZ — نجدة الطريق

**Free, non-profit roadside assistance and towing for Algeria.** RoadHelp DZ connects a stranded
driver to nearby verified providers (tow trucks, mobile mechanics, tyre fitters, fuel delivery),
with a server-computed **reference price**, driver proposals selected by the customer, live
tracking, a community mechanic directory and non-towing help. No commission, no automated auction.

> **Project status:** this is a pre-launch engineering repository, not a production service. What
> is implemented, what is only contract-tested and what still needs legal/product decisions is
> stated plainly in [`docs/OPEN-SOURCE.md`](docs/OPEN-SOURCE.md) and
> [`docs/KNOWN-LIMITS.md`](docs/KNOWN-LIMITS.md). Licensed under **Apache-2.0** (see
> [`LICENSE`](LICENSE), [`NOTICE`](NOTICE) and [`THIRD-PARTY-LICENSES.md`](THIRD-PARTY-LICENSES.md)).

---

## ملخص بالعربية

**نجدة الطريق** منصة مجانية وغير ربحية لمساعدة السائقين المتعطلين في الجزائر: سحب، ميكانيكي متنقل،
إصلاح إطار، توصيل وقود، دليل ميكانيكيين مجتمعي وتتبع مباشر. السعر المرجعي يُحسب في الخادم، ويمكن
للسائقين اقتراح أي سعر صحيح بالدينار مع إرشادات وحماية للعميل (المرجع ومتوسط الأسعار، تنبيه السعر
المرتفع، واختيار عرض واحد فقط أو رفض الكل والانتظار/توسيع البحث).

- **المتطلبات:** Docker Desktop، Node.js 22 LTS (أو ≥20.11)، وpnpm 9 فأحدث (CI يستعمل 12.18.0).
- **التشغيل السريع بأمر واحد:** `pnpm quickstart` (ينشئ `.env` التطويري، يبني التطبيقات، يشغّل
  PostgreSQL وRedis، يطبّق الهجرات ويزرع البيانات، ثم يشغّل الـ API والعامل والواجهتين).
- **الخرائط:** لا تُرفع بيانات الخرائط الكبيرة إلى المستودع. بعد الاستنساخ شغّل:
  `pnpm maps:download` ثم `pnpm maps:osrm` ثم `pnpm maps:tiles` ثم `pnpm maps:glyphs`.
- **الاختبارات:** `pnpm verify:quick` (سريع بلا Docker)، و`pnpm verify:full` (تكامل + دخان + E2E،
  يتطلب Docker وبيانات الخرائط). مسارات المحاكي والهاتف موثقة في
  [`docs/EMULATOR-RUN.md`](docs/EMULATOR-RUN.md) و[`docs/DEVICE-ACCEPTANCE.md`](docs/DEVICE-ACCEPTANCE.md).
- **الترخيص:** Apache-2.0 مع الإسنادات المطلوبة في `NOTICE` و`THIRD-PARTY-LICENSES.md`.

---

## Requirements

| Tool                | Version / notes                                                                     |
| ------------------- | ----------------------------------------------------------------------------------- |
| **Node.js**         | 22 LTS recommended (`.nvmrc`); minimum 20.11.0                                      |
| **pnpm**            | 9 or newer; CI pins **12.18.0**                                                     |
| **Docker Desktop**  | With the Linux engine running (Compose v2). Used by the stack, integration and e2e. |
| **Git**             | Any recent version                                                                  |
| **Bash** (optional) | Needed by the map pipeline scripts on Windows (Git Bash/WSL)                        |
| **Android tooling** | Only for the emulator/phone provider flows: Android Studio AVD + JDK 17 + adb       |

The development stack is **local-only**: published ports bind `127.0.0.1`, `.env.example` contains
development placeholders (`change-me-local-only`) and OTP is delivered to the API log. Production
must generate real secrets, set `NODE_ENV=production`, use real SMS/email delivery (console OTP is
refused at boot) and MinIO-backed document storage.

## One-command quickstart

```bash
pnpm quickstart
```

`pnpm quickstart` is cross-platform (Node script; the older `pnpm stack:rebuild` is the Windows
PowerShell equivalent). It:

1. starts Docker Desktop's engine check, creates `.env` from `.env.example` if missing, and installs
   dependencies with the frozen lockfile if `node_modules` is absent;
2. starts PostgreSQL + Redis, builds `shared`, `dispatch`, `api`, `worker`, `web-customer`,
   `web-admin`, applies migrations and seeds the launch region;
3. recreates the API, worker and both web apps (and the self-hosted OSRM/tile services when the
   git-ignored map artefacts exist) and waits for `/v1/health/ready`.

Open:

- Customer PWA: <http://localhost:5173>
- Admin dashboard: <http://localhost:5174>
- API: <http://127.0.0.1:4000/v1> (`/v1/health/ready` should return `{"status":"ready"}`)

Seeded development logins (OTP is printed in `docker logs roadhelp-api`):

- Customer: `+213555000001`
- Admin: `+213555000002`
- Seeded providers: `+213555000101`, `+213555000102`, … (see `pnpm seed` output; all are test data)

Manual/advanced equivalent:

```bash
cp .env.example .env
pnpm install
pnpm infra:up        # or: docker compose -f compose/docker-compose.yml --env-file .env up -d postgres redis
pnpm db:migrate
pnpm seed
pnpm dev             # API + worker + web apps in watch mode (or build + compose up)
```

## Maps: OSM extract, routing graph and tiles

No large map data is committed. `data/maps/*` is git-ignored except the OFL font
(`data/maps/fonts/`) so the glyph pipeline works offline. To fetch and build the local launch-region
data (Sétif + Bordj Bou Arreridj and the A1 corridor; around 1.5 GB download and several minutes):

```bash
pnpm maps:download       # Geofabrik Algeria extract → clipped data/maps/region.osm.pbf
pnpm maps:osrm           # local OSRM graph data/maps/car/region.osrm (self-hosted routing)
pnpm maps:tiles          # Planetiler → data/maps/tiles/region.pmtiles (z0–z14)
pnpm maps:glyphs         # Noto Naskh Arabic SDF glyphs from the committed OFL font
pnpm maps:tiles:verify   # decode the archive + fetch a tile over HTTP range requests
```

Then rerun `pnpm quickstart` (it starts the `maps` Compose profile when the artefacts exist).
The scripts run the containers locally and never call public OSM tile or OSRM demo servers at
runtime; only the build-time Geofabrik/Planetiler inputs use the network. Details and licences:
[`docs/MAP-PIPELINE.md`](docs/MAP-PIPELINE.md), [`NOTICE`](NOTICE),
[`THIRD-PARTY-LICENSES.md`](THIRD-PARTY-LICENSES.md). Geofabrik/OSM data is © OpenStreetMap
contributors under ODbL 1.0.

## Architecture map

```text
roadhelp-dz/
├── apps/
│   ├── api/                 NestJS REST + Socket.IO API: auth, requests, pricing, proposals,
│   │                        dispatch, admin, directory, provider docs, tariffs, webhooks
│   ├── worker/              BullMQ processors: dispatch rounds, offer/proposal expiry,
│   │                        market statistics, retention (Phase 6 placeholder refuses)
│   ├── web-customer/        React + Vite PWA (Arabic RTL default, French), MapLibre + PMTiles
│   ├── web-admin/           React + Vite admin dashboard: verification, tariffs, pricing, disputes
│   └── mobile-provider/     Expo React Native provider app (offers, proposals, jobs, earnings)
├── packages/
│   ├── shared/              Pure rules: money, tariff arithmetic, request state machine,
│   │                        proposal bounds/warnings, phone normalisation, region, diagnostics
│   ├── dispatch/            Framework-free dispatch engine: PostGIS candidates, OSRM ranking,
│   │                        proposals, selection concurrency, idempotency, queue contracts
│   ├── api-client/          Typed API client mirrored by the hand-written OpenAPI spec
│   ├── ui/                  RTL-aware design-system pieces
│   └── config/              Shared tsconfig / ESLint / Prettier presets
├── compose/                 Local dev stack (PostGIS, Redis, OSRM, tiles, API, worker, web, Prometheus/Grafana)
├── scripts/                 verify (OpenAPI/compose/secret/licence/smoke), maps, device, dev quickstart, load
├── docs/                    PRD, ARCHITECTURE, DATA-MODEL, API-DESIGN, SECURITY, LEGAL-CHECKLIST,
│   └── ADR/                 architecture decision records (ADR-0001…ADR-0019)
└── .github/                 CI, issue/PR templates, CODEOWNERS, dependabot
```

Key decisions: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/PRD.md`](docs/PRD.md),
[`docs/ADR/README.md`](docs/ADR/README.md) (ADR-0017/0018 for pricing, ADR-0019 for Apache-2.0).

## Tests and verification

```bash
pnpm verify:quick   # typecheck + ESLint + Prettier + unit tests + scripts + OpenAPI/compose/secret/licence checks (no Docker)
pnpm verify:full    # verify:quick + integration (PostGIS/Redis Testcontainers) + compose smoke + Playwright e2e
pnpm verify:release # verify:full + dependency audit + secret scan
pnpm license:scan   # dependency licence classification (incompatible/unknown fail)
```

`pnpm verify:full` needs Docker running **and** the local map artefacts for the compose smoke/e2e map
tests (`pnpm maps:download && pnpm maps:osrm && pnpm maps:tiles && pnpm maps:glyphs`). Integration
tests start their own PostgreSQL/PostGIS and Redis containers; browser tests run against the local
Compose stack. CI runs `verify:quick`, an integration job with services, secret scan and licence
scan (see [`.github/workflows/ci.yml`](.github/workflows/ci.yml)).

### Provider emulator and phone flows

The provider app is exercised on an Android emulator first, then optionally a real phone on the same
Wi-Fi. Prerequisites: a **Google APIs x86_64** AVD (default images lack Play Services and Expo
Location fails), JDK 17, adb, and a development APK (`dz.roadhelp.provider`). Full steps and
troubleshooting are in [`docs/EMULATOR-RUN.md`](docs/EMULATOR-RUN.md) and the Arabic checklist in
[`docs/DEVICE-ACCEPTANCE.md`](docs/DEVICE-ACCEPTANCE.md).

```bash
pnpm stack:rebuild                     # Windows/PowerShell: rebuild host dist + recreate stack, verifies 60s timers
pnpm emulator:start                    # Windows: start the AVD, Metro and the app deep link
pnpm device:prepare -Emulator          # prepare ports/API base for the emulator
pnpm device:scenario                   # create a real request, offer it, answer/auto-select
pnpm emulator:move                     # move the mock GPS fix along the route
pnpm emulator:drive                    # drive the simulated provider step by step
pnpm device:scenario --slow            # keep the 60s offer/proposal TTLs for manual tapping
pnpm device:cleanup                    # restore seeded providers/state
```

On a physical phone use `pnpm device:prepare -Phone`, then `pnpm device:scenario`; the phone and host
must share the same Wi-Fi and the API must be reachable on the LAN (the scripts print the exact
commands). The scripts are development-only and refuse production mode.

## Security, licence and contributing

- **Security:** report vulnerabilities privately via GitHub **Security → Report a vulnerability**
  (GitHub Private Vulnerability Reporting); see [`SECURITY.md`](SECURITY.md). The threat model is
  [`docs/SECURITY.md`](docs/SECURITY.md).
- **Licence:** Apache License 2.0, copyright 2026 rimob. Required data/third-party attributions are
  in [`NOTICE`](NOTICE) and [`THIRD-PARTY-LICENSES.md`](THIRD-PARTY-LICENSES.md). The dependency scan
  (`pnpm license:scan`) currently reports 0 incompatible and 0 unknown licences.
- **Contributing:** read [`CONTRIBUTING.md`](CONTRIBUTING.md) (DCO sign-off, Conventional Commits,
  tests with real evidence) and [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
- **Readiness:** [`docs/OPEN-SOURCE.md`](docs/OPEN-SOURCE.md) plainly lists what is and is not
  production-ready; [`docs/KNOWN-LIMITS.md`](docs/KNOWN-LIMITS.md) is the honest register of gaps.

## Arabic documentation and notes

- [`docs/GLOSSARY.ar.md`](docs/GLOSSARY.ar.md) — agreed Arabic terminology.
- [`docs/DEVICE-ACCEPTANCE.md`](docs/DEVICE-ACCEPTANCE.md) — Arabic phone/emulator acceptance checklist.
- [`docs/LEGAL-CHECKLIST.md`](docs/LEGAL-CHECKLIST.md) — Algerian legal questions (not legal advice).
