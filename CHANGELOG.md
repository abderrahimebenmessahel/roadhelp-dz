# Changelog

All notable changes to RoadHelp DZ are described in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html) **once a version is decided**.
No version has been decided, no version has been tagged, and nothing has been released. There is no
version history before this entry, because there are no earlier commits.

Licence status: **none granted**. See [`LICENSE`](LICENSE) and
[`docs/ADR/0014-deferred-licence-and-legal-form.md`](docs/ADR/0014-deferred-licence-and-legal-form.md).

## [Unreleased]

### Added

**Phase 0 — planning documents**

- `AGENTS.md`: the engineering constitution (working rules, Definition of Done, tooling commands,
  money/safety/privacy rules, subagent usage, language and locale rules).
- `docs/PRD.md`, `docs/ARCHITECTURE.md`, `docs/DATA-MODEL.md`, `docs/API-DESIGN.md`,
  `docs/SECURITY.md`, `docs/TEST-STRATEGY.md`, `docs/LEGAL-CHECKLIST.md`, `docs/ROADMAP.md`,
  `docs/ASSUMPTIONS.md`, `docs/INTEGRATIONS.md`.
- `docs/ADR/`: 15 accepted architecture decisions (ADR-0001 to ADR-0015) plus the ADR index and
  template, including ADR-0014 (deferred licence and legal form) and ADR-0015 (dispatch concurrency
  in the database).
- `docs/KNOWN-LIMITS.md`: the register of what is not done, not verified, or not runnable, with
  dates, causes, effects and resolution conditions.

**Monorepo scaffold and tooling**

- pnpm workspace root (`package.json`, `pnpm-workspace.yaml`) with the `verify:quick`,
  `verify:full` and `verify:release` scripts, the `infra:*`, `db:*`, `maps:*`, `seed`, `simulate`,
  `load:test` and `openapi:check` commands.
- `packages/config` with tsconfig presets (base, node, web, react-native).
- Root ESLint 9 flat config, Prettier configuration, `.editorconfig`, `.gitignore`,
  `.prettierignore`, `.env.example`, `Makefile`, `justfile`, `.nvmrc`.

**Tested shared domain package — `@roadhelp/shared`**

- Money and tariff: the tariff engine (base fare, per-km, vehicle class, surcharges, rounding to
  centimes) and the hard-cap clamp, with an injected clock and an immutable price-snapshot model.
- The request state machine: legal transitions only, illegal transitions throwing
  `IllegalTransitionError`, with the full transition matrix tested.
- Algerian `+213` phone normalisation, geo helpers, provider/dispatch types, the rule-based
  diagnostic tree with an explicit unknown outcome, i18n message keys, error types.
- 151 unit tests; 100% line, branch and function coverage reported by `vitest` on
  `packages/shared/src`.

**UI package — `@roadhelp/ui`**

- `RtlProvider` / `useRtl`, the `EmergencyNumbers` list, the `LanguageSwitcher` and locale names —
  RTL-aware React primitives with tests, shared by the customer app, the admin dashboard and
  (later) the provider app.

**Web shells — `@roadhelp/web-customer` and `@roadhelp/web-admin`**

- React + Vite applications that typecheck, lint and unit-test green, with Arabic (RTL) and French
  message catalogs and a locale switcher.
- The customer landing shell: SOS through the phone's native `sms:` and `tel:` links (no network
  required), the configurable emergency-number list, and the request-help entry point. The request
  flow itself is Phase 3.
- The admin dashboard shell.

**Infrastructure and scripts (configured, not yet present in the tree)**

- `docker compose` stack wiring for postgres (PostGIS 16 / 3.4), redis, minio, osrm, prometheus and
  grafana, wired to the root `infra:up` / `infra:down` / `infra:logs` scripts.
- Maps pipeline scripts (Geofabrik download, PMTiles, OSRM graph), k6 load runner, compose smoke
  test, secret scan, referenced from the root `package.json` and the Makefile. **These files do not
  exist yet and their absence is recorded in `docs/KNOWN-LIMITS.md`.**

**GitHub configuration**

- Pull-request template, bug / feature / legal-question issue forms, weekly and monthly
  Dependabot configuration, and a CI workflow running `verify:quick` on every push and pull request
  and `verify:full` after the compose stack is up.

### Known limitations

Everything that is not done, not verified or not runnable is recorded in
[`docs/KNOWN-LIMITS.md`](docs/KNOWN-LIMITS.md) — Docker unavailable on the development machine,
`apps/api` and `apps/worker` not present, no mobile-provider install, no live integration account,
no E2E or load numbers, no licence. No performance, capacity or availability claim is made anywhere
in this repository.

There is no remote repository yet, so no comparison link is published.
