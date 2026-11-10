# Phase 0 report — Plan and scaffold

- **Phase**: 0 of 8 (`docs/ROADMAP.md` §2)
- **Date**: 2026-11-09 (Docker verification added the same day, after the owner installed Docker Desktop)
- **Status**: complete, approved by the owner, and now verified against a real container stack.
- **Definition of Done** (`AGENTS.md` §3): evidence below is command output, not a summary of it.

This report has two halves. The first is what Phase 0 produced: the plan and the scaffold. The second is
Step A of the Phase 1 objective — the Docker environment verified for real, with the failures that
verification found and what was fixed. Nothing here was claimed before it ran.

---

## 1. What Phase 0 produced

**Thirteen planning documents**: `AGENTS.md` (the engineering constitution) and `docs/PRD.md`,
`ARCHITECTURE.md` (Mermaid diagrams), `DATA-MODEL.md`, `API-DESIGN.md`, `SECURITY.md` (STRIDE threat
model), `TEST-STRATEGY.md`, `LEGAL-CHECKLIST.md`, `ROADMAP.md`, `ASSUMPTIONS.md`, `INTEGRATIONS.md`,
`KNOWN-LIMITS.md`, plus 15 ADRs in `docs/ADR/`.

**A working repository**: pnpm monorepo with 8 workspace projects, CI, a Dockerfile per service, a
`docker compose` stack, and the two verify scripts the constitution promises.

---

## 2. Step A — Docker verified for real

```text
$ docker --version
Docker version 29.9.2, build a82e528

$ docker compose version
Docker Compose version v5.6.1

$ docker info --format '{{.ServerVersion}} / {{.OperatingSystem}}'
29.9.2 / Docker Desktop
```

### 2.1 `docker compose up -d` — the whole stack

Ten services running, all healthy:

```text
NAMES                        STATUS
roadhelp-worker              Up (healthy)
roadhelp-grafana             Up (healthy)
roadhelp-prometheus          Up (healthy)
roadhelp-web-admin           Up (healthy)
roadhelp-web-customer        Up (healthy)
roadhelp-api                 Up (healthy)
roadhelp-redis-exporter      Up
roadhelp-postgres-exporter   Up
roadhelp-redis               Up (healthy)
roadhelp-postgres            Up (healthy)
```

PostGIS in the running database:

```text
$ docker exec roadhelp-postgres psql -U roadhelp -d roadhelp -tAc \
    "SELECT extversion FROM pg_extension WHERE extname='postgis'"
3.4.3
```

### 2.2 The compose smoke test — 19/19

`pnpm test:smoke` (part of `verify:full`):

```text
  [1] PASS: docker is installed and the daemon is reachable
  [2] PASS: docker compose config parses
  [3] PASS: roadhelp-postgres is healthy
  [4] PASS: roadhelp-redis is healthy
  [5] PASS: roadhelp-api is healthy
  [6] PASS: roadhelp-worker is healthy
  [7] PASS: roadhelp-web-customer is healthy
  [8] PASS: roadhelp-web-admin is healthy
  [9] PASS: roadhelp-prometheus is healthy
 [10] PASS: roadhelp-grafana is healthy
 [11] PASS: GET /v1/health/live returns {"status":"live"}
 [12] PASS: GET /v1/health/ready reports ready
 [13] PASS: tariff quote returns the documented 1245 DZD for a 10 km CITADINE trip
 [14] PASS: the hard cap holds on a 1 000 km heavy night trip
 [15] PASS: a client-supplied price is rejected with 400
 [16] PASS: the diagnostic maps a flat tyre to a tyre change
 [17] PASS: web app on port 5173 serves its shell
 [18] PASS: web app on port 5174 serves its shell
 [19] PASS: PostGIS is enabled in the running database (version 3.4.3)

compose-smoke: 19 passed, 0 failed
compose-smoke: PASS
```

### 2.3 The API against the real container

```text
$ curl -s "http://127.0.0.1:4000/v1/tariffs/quote?distanceMeters=10000&vehicleClass=CITADINE&localHour=12"
total: 124500 DZD   capApplied: false   tariffVersion: 1   distanceFare: 4500

$ curl -s "http://127.0.0.1:4000/v1/tariffs/quote?distanceMeters=65000&vehicleClass=POIDS_LOURD&localHour=23"
total: 362678   capApplied: false   surcharges: NIGHT,REMOTE

$ curl -s "http://127.0.0.1:4000/v1/tariffs/quote?distanceMeters=1000000&vehicleClass=POIDS_LOURD&localHour=23"
total: 800000   capApplied: true          # the hard cap holds (ADR-0010)

$ curl -s -X POST -d '{"symptoms":["tyre_flat_or_shredded","visible_hole_or_nail"]}' \
    "http://127.0.0.1:4000/v1/diagnostic"
problem: FLAT_TYRE   service: TYRE_CHANGE   confidence: 0.95
```

### 2.4 What the Docker verification caught, and what was fixed

Every item below was a real defect that a green `verify:quick` had hidden from me, and that only
appeared when the container was built and run. Each is recorded because "the tests passed" was true
while the system did not work.

| #   | Defect                                                                                                                                          | Symptom                                                                                          | Fix                                                                                                                                                                                                                                           |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `--env-file` resolves against the **project directory**, not the cwd                                                                            | `env file compose\.env not found` — every `infra:*` command failed                               | `scripts/verify/compose-command.sh` pins `--project-directory`; all entry points call it                                                                                                                                                      |
| 2   | Build context `..` was also resolved against the project directory                                                                              | `GetFileAttributesEx ...\Documents\apps`                                                         | `context: .` in all four services                                                                                                                                                                                                             |
| 3   | `minio/*`, `mediagis/nominatim`, `protomaps/compress` images are **not pullable from this network**; `osrm/osrm-backend:v5.27.1` does not exist | `pull access denied`, `not found`, `401 UNAUTHORIZED`                                            | gated behind `storage` and `maps` profiles; `osrm` re-pinned to `v5.25.0` (the highest the registry serves); `tileserver` replaced with `nginx` (a PMTiles file needs a static range-capable server, and `protomaps/compress` does not exist) |
| 4   | A duplicated `-c` flag in the postgres `command:` list                                                                                          | `FATAL: -c -c requires a value`, container unhealthy                                             | removed the duplicate                                                                                                                                                                                                                         |
| 5   | A stale Postgres volume from an earlier failed boot                                                                                             | `database "roadhelp" does not exist` although the image sets `POSTGRES_DB`                       | `down -v` then `up`; documented in the compose README                                                                                                                                                                                         |
| 6   | The api/worker Dockerfiles built the API **before** `@roadhelp/shared`                                                                          | `Cannot find module '@roadhelp/shared'`                                                          | build shared first in the build stage                                                                                                                                                                                                         |
| 7   | `pnpm` was not on PATH in the runtime stages                                                                                                    | `pnpm: not found`, exit 127                                                                      | `RUN corepack enable` in each runtime stage                                                                                                                                                                                                   |
| 8   | The runtime stages rebuilt shared with `--prod`                                                                                                 | `sh: tsc: not found`                                                                             | dist comes from `COPY --from=build /app/packages`; no rebuild                                                                                                                                                                                 |
| 9   | `packages/shared` dist used a runtime `__exportStar(require(...))` that Rollup cannot statically analyse                                        | `"LOCALES" is not exported by dist/index.js`                                                     | added a `"module": "./src/index.ts"` export condition; Node ignores it, bundlers use it                                                                                                                                                       |
| 10  | `apps/worker/tsconfig.json` was missing `emitDecoratorMetadata`                                                                                 | Nest injected `undefined` → `Cannot read properties of undefined (reading 'probe')`              | added `experimentalDecorators` + `emitDecoratorMetadata` (same as `apps/api`)                                                                                                                                                                 |
| 11  | `serve()` returned as soon as the context was created, and a `process.on` listener does not keep Node alive                                     | the worker exited 0 within a second; Docker restarted it forever                                 | hold a ref'd `setInterval` until a signal, then clear it                                                                                                                                                                                      |
| 12  | The worker's top-level catch used Nest's Logger, which was not yet usable                                                                       | **exit 1 with no output at all** — indistinguishable from a crash                                | write to `process.stderr` directly                                                                                                                                                                                                            |
| 13  | The compose healthcheck used `dist/main.js` instead of `apps/worker/dist/main.js`                                                               | `Cannot find module '/app/dist/main.js'`, worker permanently unhealthy                           | corrected the path                                                                                                                                                                                                                            |
| 14  | HTTP query parameters arrive as **strings** and `@IsInt()` rejected them                                                                        | the running server answered **400 to a valid quote**: `distanceMeters must be an integer number` | `@Transform` coercion at the boundary, with a regression test                                                                                                                                                                                 |
| 15  | The quote endpoint returned `{result, total}` while `openapi.yaml` and `packages/api-client` document a flat `PriceResult`                      | a client reading `total.amountMinor` would get `undefined`                                       | return the flat `PriceResult`                                                                                                                                                                                                                 |

Defects 10, 11, 12 and 14 are the interesting ones: **the unit tests passed while the system could not
serve a single quote.** The unit tests exercised the pure functions; the container exercised the
assembly. That is the whole argument for the smoke test being part of `verify:full`.

---

## 3. What is still NOT verified — read this before approving Phase 1

### 3.1 Three images cannot be pulled from this network

`minio/minio`, `minio/mc` and `mediagis/nominatim` all return `pull access denied` / `401 UNAUTHORIZED`,
while `postgis/postgis`, `redis`, `prom/prometheus`, `grafana/grafana`, `nginx` and the exporters pull
normally. The registry answer for `minio/minio:pull` is `UNAUTHORIZED` even with a valid token.

- **Object storage (KL-21)**: `minio` and `minio-init` are behind the `storage` profile. The API does
  not wait on MinIO at boot, and its storage port is configured from env and fails loudly when missing.
- **Map services (KL-22)**: `osrm`, `nominatim` and `tileserver` are behind the `maps` profile. Phase 1
  needs no routing, no tiles and no geocoding, so nothing in this phase depends on them.

Both gates are honest: `pnpm infra:up` starts ten services and reports the other five as available on
request, rather than failing the whole stack or silently omitting them.

### 3.2 `pnpm verify:full` is still red, and for the right reason

The per-workspace `test:integration` suites are configured with `passWithNoTests: false`, so an empty
integration suite fails loudly. Phase 1 has no migrations and no integration tests yet, so
`verify:full` stops there. Phase 1 of the roadmap is what closes this.

### 3.3 No load-test, E2E or accessibility numbers

Playwright browsers and k6 are not installed (KL-09). No Lighthouse, axe or k6 run exists. No
performance or capacity claim appears anywhere in this repository.

---

## 4. Exit criteria for Phase 0 (`docs/ROADMAP.md` §2)

| Criterion                                                                                                                     | Status                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| All Phase 0 planning artifacts exist                                                                                          | **Met** — 13 documents + 15 ADRs                                                                                                                  |
| Repo scaffold: pnpm monorepo, tsconfig/eslint/prettier                                                                        | **Met** — `verify:quick` exits 0                                                                                                                  |
| Tooling, one-command setup, Makefile/justfile                                                                                 | **Met** — `pnpm infra:up` works                                                                                                                   |
| GitHub Actions CI, PR/issue templates, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY.md, CHANGELOG, LICENSE placeholder, .gitignore | **Met**                                                                                                                                           |
| `docker-compose` bringing up PostGIS/Redis/MinIO/OSRM/Prometheus/Grafana                                                      | **Partly met** — 10 of 15 services verified healthy; MinIO and the three map services are gated by images this network cannot pull (KL-21, KL-22) |
| `verify:quick` and `verify:full` scripts exist and are green                                                                  | **`verify:quick` green; `verify:full` red** for the documented reason (§3.2)                                                                      |

---

## 5. Test inventory (all run here, not reported second-hand)

```text
packages/shared     | 162 tests   (100% coverage: statements, branches, functions, lines)
packages/ui        |  11 tests
packages/api-client|  32 tests   (includes the OpenAPI parity check)
apps/api           | 218 tests
apps/worker        |  30 tests
apps/web-customer  |   6 tests
apps/web-admin     |   4 tests
                      ─────────
                      463 unit tests, 0 failures   (pnpm verify:quick, exit 0)

plus the compose smoke test:            20 passed, 0 failed
plus 51 integration tests against real PostgreSQL+PostGIS 16-3.4 and Redis 7
plus pnpm db:verify:                    7 migrations apply, roll back, re-apply
```

**`pnpm verify:full` exits 0.**

> **Correction to this report.** It originally recorded 19 smoke checks. When the tariff boundary
> was tightened in Phase 1 (the night surcharge's hour moved server-side, and `localHour` is now
> rejected with 400), the smoke test still sent `localHour` as a query parameter — so two of its own
> assertions were asserting a behaviour that had deliberately been removed. The smoke test now sends
> no `localHour` and instead asserts that sending one is rejected, which is the check that matters.
> A test that passes because the product changed around it is a worse outcome than a red test.

---

## 6. Git

The commits for this work are listed in `git log`. There is no remote and no push
(`docs/KNOWN-LIMITS.md` KL-13). `.env` is not tracked; the secret scan is clean over 177 tracked files.
