# RoadHelp DZ — نجدة الطريق

**Free, non-profit roadside assistance and towing for Algeria.**

RoadHelp DZ matches a stranded driver to the nearest verified provider at a **fixed price shown
before confirmation**, with live tracking, a crowd-sourced mechanic directory, and non-towing help
(fuel delivery, jump start, tyre change, mobile mechanic). It takes **no commission** and runs
**no bidding**. The plan is a self-hosted stack that brings up with `docker compose` at zero
cost. Nothing here is usable by a real customer yet — see the status below.

---

## No licence is granted yet

**No licence is granted to anyone, and this repository must not be distributed until the owner
decides the terms.** The root [`LICENSE`](LICENSE) is a deliberate placeholder with no licence
text: copyright is retained by the project owner, no permission to use, copy, modify or distribute
is granted, and the terms are to be decided later. The decision, and the reasoning, are recorded in
[`docs/ADR/0014-deferred-licence-and-legal-form.md`](docs/ADR/0014-deferred-licence-and-legal-form.md)
and in §7 of [`docs/LEGAL-CHECKLIST.md`](docs/LEGAL-CHECKLIST.md).

Do not fork, publish, or hand this repository to a third party. Do not treat any file in it as
covered by an open-source licence. Read [`CONTRIBUTING.md`](CONTRIBUTING.md) before writing any
code: without a licence grant, outside contributions cannot be merged.

---

## Status: Phase 0 — plan and scaffold

- **Phase**: 0 of 8. **Date of this state**: 2026-11-09.
- **The platform is not usable by a real customer.** No server has ever been started, no endpoint
  has ever been called, and no request has ever been dispatched.
- **What exists**: the domain rules, written and tested (151 unit tests, 100% line/branch/function
  coverage on `packages/shared`), the tooling presets, the two web shells, and the Phase 0
  document set that specifies every later phase.
- **What is next**: `apps/api` (Phase 1), the dispatch engine and `apps/worker` (Phase 2), the
  customer request flow in the PWA (Phase 3), the provider app (Phase 4).
- What cannot be proven today, and why, is listed in
  [`docs/KNOWN-LIMITS.md`](docs/KNOWN-LIMITS.md). It is not marketing; it is the register of
  skipped checks.

---

## Quick start

```bash
pnpm install                      # install the workspace dependencies
cp .env.example .env              # copy the environment template (no real values in it)
pnpm infra:up                     # docker compose up: postgres, redis, minio, osrm, monitoring
pnpm verify:quick                 # typecheck + lint + format check + fast unit tests
```

`pnpm verify:quick` is the check that must be green before every commit and pull request; it needs
no Docker. `pnpm verify:full` adds the integration and smoke layers and needs Docker running.

> **Honest state of these commands (2026-11-09).**
>
> - `pnpm install` installs the workspaces that exist. `pnpm verify:quick` runs, but its
>   `prettier --check .` step currently fails on **pre-existing** files (lines over the
>   100-character print width), so the quick check is **not green on the current tree**.
> - `pnpm infra:up` needs `compose/docker-compose.yml`, a Phase 0 deliverable that is **not present
>   in the working tree yet**, so it fails with "no configuration file provided". The same applies
>   to the scripts under `scripts/` that `maps:*`, `load:test`, `openapi:check` and the smoke step
>   of `verify:full` call.
> - Docker is not installed on the development machine, so `verify:full` cannot run at all.
>
> Every one of these gaps is an entry in [`docs/KNOWN-LIMITS.md`](docs/KNOWN-LIMITS.md) (KL-01,
> KL-02, KL-17) with the command and its output, rather than hidden here.

### The `pnpm` scripts

| Script                                    | What it does                                                                        | Docker |
| ----------------------------------------- | ----------------------------------------------------------------------------------- | ------ |
| `pnpm dev`                                | Runs every workspace that has a `dev` script in watch mode                          | no     |
| `pnpm verify:quick`                       | Typecheck (all workspaces, strict) + ESLint + Prettier check + fast unit tests      | no     |
| `pnpm verify:full`                        | `verify:quick` plus every `test:integration` and the compose smoke script           | yes    |
| `pnpm verify:release`                     | `verify:full` plus the security audit and secret scan                               | yes    |
| `pnpm infra:up`                           | `docker compose -f compose/docker-compose.yml --env-file .env up -d`                | yes    |
| `pnpm db:migrate`                         | Applies pending migrations (filters `@roadhelp/api`)                                | yes    |
| `pnpm seed`                               | Loads realistic seed data (filters `@roadhelp/api`)                                 | yes    |
| `pnpm simulate`                           | Fake providers moving on real roads plus fake requests (filters `@roadhelp/worker`) | yes    |
| `pnpm maps:download` / `:tiles` / `:osrm` | Geofabrik Algeria extract, PMTiles, local OSRM graph                                | yes    |
| `pnpm load:test`                          | The k6 load run driven by the simulator                                             | yes    |
| `pnpm openapi:check`                      | Regenerates the OpenAPI spec and fails on drift                                     | no     |

`make help` and `just --list` show the same commands as one-command entry points.

---

## Repository layout

```text
roadhelp-dz/
├── AGENTS.md                  # engineering constitution — read this first
├── package.json               # root scripts: verify:*, infra:*, db:*, maps, load:test
├── pnpm-workspace.yaml        # apps/* and packages/*
├── docs/                      # the Phase 0 document set (links below)
│   ├── ADR/                   # 15 accepted architecture decisions + template
│   └── KNOWN-LIMITS.md        # the register of what is not done and not verified
├── apps/
│   ├── web-customer/          # React + Vite PWA shell (Arabic RTL default)
│   └── web-admin/             # React dashboard shell
├── packages/
│   ├── shared/                # pure domain rules: money, tariff, state machine, phone, i18n keys
│   ├── ui/                    # RTL provider, emergency numbers, locale switcher
│   └── config/                # tsconfig / eslint / prettier presets
├── compose/                   # Phase 0 deliverable — NOT present in the tree yet
├── scripts/                   # verify, maps, load — NOT present in the tree yet
├── .github/                   # CI, PR and issue templates
├── Makefile / justfile        # one-command entry points
└── .env.example               # the only committed env file; it contains no real values
```

Planned but not yet in the tree: `apps/api`, `apps/worker`, `apps/mobile-provider`,
`packages/api-client`. See [`docs/ROADMAP.md`](docs/ROADMAP.md) §3 for the backlog.

---

## What works today, and what does not

| Area                                                                                                                                                                                              | State on 2026-11-09                                                                                                                | Phase   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `packages/shared` — money in centimes, tariff engine with the hard cap, request state machine, provider classes, Algerian `+213` phone normalisation, diagnostic rules, i18n keys, injected clock | Implemented and tested: **151 unit tests, 100% lines / branches / functions**                                                      | 0       |
| `packages/ui` — RTL provider, emergency-number list, locale switcher                                                                                                                              | Implemented, with tests                                                                                                            | 0       |
| `apps/web-customer`, `apps/web-admin` — React + Vite shells                                                                                                                                       | Landing screens only: SOS through native `sms:`/`tel:`, emergency list, locale switch. **No request flow, no API client, no map.** | 3       |
| Tooling presets — tsconfig, ESLint, Prettier                                                                                                                                                      | Present; `verify:quick` runs them, but its Prettier step is **not green** on the pre-existing files (KL-17)                        | 0       |
| `apps/api` (NestJS: auth, requests, tariff, dispatch, admin, partner)                                                                                                                             | **Not present in the tree.** No dependencies installed, no server ever started                                                     | 1       |
| `apps/worker` (BullMQ jobs)                                                                                                                                                                       | **Not present in the tree.**                                                                                                       | 2       |
| `apps/mobile-provider` (Expo React Native)                                                                                                                                                        | **Not present in the tree.** No Expo install, never typechecked                                                                    | 4       |
| Infra stack (PostGIS, Redis, MinIO, OSRM, Prometheus, Grafana)                                                                                                                                    | Scripted in `package.json` and the Makefile; `compose/docker-compose.yml` **not present**                                          | 0       |
| Maps pipeline (Geofabrik extract, PMTiles, OSRM graph)                                                                                                                                            | Scripted; **not downloaded, not built**                                                                                            | 0/7     |
| Integration tests (Testcontainers), Playwright E2E, k6 load                                                                                                                                       | **Cannot run locally**: Docker is not installed on the development machine                                                         | 1/2/3/7 |
| Live integrations (SMS/OTP, push, payment)                                                                                                                                                        | No provider accounts exist; status `verified-contract-only` or `not-tested`                                                        | 6       |
| CI (`.github/workflows/ci.yml`)                                                                                                                                                                   | Written, **never executed**: the repository has no remote and no commit yet                                                        | 0       |

---

## Documentation

| Document                                             | What it covers                                                                                  |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| [`AGENTS.md`](AGENTS.md)                             | The engineering constitution: working rules, Definition of Done, tooling commands.              |
| [`docs/PRD.md`](docs/PRD.md)                         | The problem, the users, the product rules, and what is explicitly out of scope.                 |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)       | System context, module map, dispatch and data-flow diagrams, environments.                      |
| [`docs/DATA-MODEL.md`](docs/DATA-MODEL.md)           | Every table, column and invariant of the PostgreSQL + PostGIS schema.                           |
| [`docs/API-DESIGN.md`](docs/API-DESIGN.md)           | REST conventions, endpoint contracts, error shape, cancellation rules, OpenAPI.                 |
| [`docs/SECURITY.md`](docs/SECURITY.md)               | The threat model: assets, trust boundaries, STRIDE, ASVS L2 controls, phase gates.              |
| [`docs/TEST-STRATEGY.md`](docs/TEST-STRATEGY.md)     | The test pyramid, mandatory cases M-01–M-12, flakiness policy, coverage gates.                  |
| [`docs/LEGAL-CHECKLIST.md`](docs/LEGAL-CHECKLIST.md) | The Algerian legal brief: one blocking question, thirteen open items, engineering duties.       |
| [`docs/ROADMAP.md`](docs/ROADMAP.md)                 | Phases 0–8 with acceptance criteria, backlog B-01–B-23, decision log.                           |
| [`docs/ASSUMPTIONS.md`](docs/ASSUMPTIONS.md)         | Every guess the build depends on, what would falsify it, and what was deliberately not assumed. |
| [`docs/INTEGRATIONS.md`](docs/INTEGRATIONS.md)       | The adapter catalogue: what is `verified-live`, `verified-contract-only`, `not-tested`.         |
| [`docs/KNOWN-LIMITS.md`](docs/KNOWN-LIMITS.md)       | The honesty register: what is not done, why, the effect, and when it is resolved.               |
| [`docs/ADR/`](docs/ADR/README.md)                    | 15 accepted architecture decisions and the ADR template.                                        |
| `docs/PHASE-REPORTS/`                                | Command output as evidence, one file per phase. **Phase 0 report not written yet.**             |

---

## Contributing, security, licence

- **Contributing**: see [`CONTRIBUTING.md`](CONTRIBUTING.md). Because no licence is granted yet,
  contributions cannot be merged; read the ADR above before opening a pull request. The short
  version: small Conventional Commits, `pnpm verify:quick` green, tests for new behaviour,
  evidence over claims.
- **Security**: see [`SECURITY.md`](SECURITY.md). **No security contact has been designated yet.**
  The repository is pre-launch; report to the repository owner directly until the owner configures
  an address. No email, URL or PGP key is published here because none exists — that is deliberate,
  not an oversight.
- **Licence**: none. See the notice at the top and
  [`docs/ADR/0014-deferred-licence-and-legal-form.md`](docs/ADR/0014-deferred-licence-and-legal-form.md).
- **Conduct**: see [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md). Its enforcement contact is a
  placeholder and no enforcement contacts have been designated yet.
- **Changelog**: [`CHANGELOG.md`](CHANGELOG.md) (Keep-a-Changelog format, `[Unreleased]`).
