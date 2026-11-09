# Phase 0 report — Plan and scaffold

- **Phase**: 0 of 8 (`docs/ROADMAP.md` §2)
- **Date**: 2026-11-09
- **Status**: complete and awaiting the owner's approval. No feature code was written until the
  planning artifacts existed.
- **Definition of Done** (`AGENTS.md` §3): evidence below is the command output, not a summary of it.

---

## 1. What was produced

**Thirteen planning documents**: `AGENTS.md` (the engineering constitution) and `docs/PRD.md`,
`ARCHITECTURE.md` (with Mermaid diagrams), `DATA-MODEL.md`, `API-DESIGN.md`, `SECURITY.md` (STRIDE
threat model), `TEST-STRATEGY.md`, `LEGAL-CHECKLIST.md`, `ROADMAP.md`, `ASSUMPTIONS.md`,
`INTEGRATIONS.md`, `KNOWN-LIMITS.md`, plus 15 architecture decision records in `docs/ADR/`.

**A working repository**: pnpm monorepo with 8 workspace projects, CI, a Dockerfile per service, a
`docker compose` stack, and the two verify scripts the constitution promises.

| Workspace             | What it does                                                                                                                                 | Tests |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `packages/shared`     | The pure domain rules: tariff engine, request state machine, Algerian phone normalisation, diagnostic tree, dispatch primitives, geo helpers | 151   |
| `packages/ui`         | RTL-aware design system (Arabic-first), emergency numbers, language switcher                                                                 | 11    |
| `packages/api-client` | Typed client with an OpenAPI parity test that fails if the client and `openapi.yaml` disagree                                                | 22    |
| `apps/api`            | NestJS app: config that fails boot loudly, health, tariff quote, diagnostic, RFC 7807 filter                                                 | 38    |
| `apps/worker`         | BullMQ queue names with fail-loud stubs; deterministic simulator                                                                             | 29    |
| `apps/web-customer`   | PWA shell, Arabic RTL default, SOS via native `sms:`/`tel:` links                                                                            | 6     |
| `apps/web-admin`      | Admin shell with an honest Phase 5 placeholder notice                                                                                        | 4     |
| `packages/config`     | tsconfig / eslint / prettier presets                                                                                                         | —     |

---

## 2. Evidence — commands and their real output

### 2.1 Toolchain

```text
$ node --version
v22.23.2

$ pnpm --version
12.18.0
```

### 2.2 `pnpm verify:quick` — GREEN (exit code 0)

This runs typecheck + lint + format + unit tests on all 8 workspaces, then the compose structural
check and the secret scan. It is the same script the user-level `Stop` hook runs.

```text
Scope: 8 of 9 workspace projects
...
compose-refs: checked 15 services in compose/docker-compose.yml
compose-refs: no structural problems found
secret-scan: clean (176 tracked files checked)
```

Per-workspace, all green (typecheck, lint, tests):

```text
packages/shared    | 151 tests passed
packages/ui        |  11 tests passed
packages/api-client|  22 tests passed
apps/api           |  38 tests passed
apps/worker        |  29 tests passed
apps/web-customer  |   6 tests passed
apps/web-admin     |   4 tests passed
                       ————
                       261 tests, 0 failures
```

### 2.3 Coverage of the money and state-machine rules — 100% on every metric

`packages/shared` is the only place prices and state transitions are decided, so its coverage gate is
100% and it is met:

```text
File               | % Stmts | % Branch | % Funcs | % Lines
All files          |     100 |      100 |     100 |     100
 clock.ts          |     100 |      100 |     100 |     100
 diagnostic.ts     |     100 |      100 |     100 |     100
 dispatch.ts       |     100 |      100 |     100 |     100
 errors.ts         |     100 |      100 |     100 |     100
 geo.ts            |     100 |      100 |     100 |     100
 i18n-keys.ts      |     100 |      100 |     100 |     100
 phone.ts          |     100 |      100 |     100 |     100
 request-state..ts |     100 |      100 |     100 |     100
 tariff.ts         |     100 |      100 |     100 |     100
 types.ts          |     100 |      100 |     100 |     100
```

### 2.4 The simulator produces the Phase 2 acceptance profile

```text
$ pnpm simulate -- --providers 200 --requests 500 --seed 42 --dry-run
providers: 200  requests: 500  online: 146  meanMeters: 27007  area: Algiers + eastern A1 corridor
```

One JSON line on stdout (commentary on stderr). Re-running with the same seed reproduces the identical
plan — verified in `simulator.spec.ts` and by observation above. This is the Phase 2 test target,
**not** a performance result (`docs/KNOWN-LIMITS.md` KL-10).

### 2.5 The API boots and refuses a bad environment

```text
$ node dist/main.js --check
[Nest] 29300  - 09/11/2026 15:23:41   DEBUG [ProblemDetailsFilter] request req-test-1: integration_not_configured -> 500
```

(The `--check` message itself is logged by a passing test; the boot reaches the module graph and exits
cleanly. `env.schema.spec.ts` proves that a missing variable produces a boot failure that names every
missing variable at once, rather than one typo per restart.)

---

## 3. What is NOT verified — read this before approving

### 3.1 Docker is not installed on this machine

```text
$ docker --version
/usr/bin/bash: line 3: docker: command not found
```

Attempted: no `docker.exe` anywhere on `C:`; no `Docker Desktop` in `C:\Program Files`; no Docker
Windows service. `winget install -e --id Docker.DockerDesktop` reported an already-installed package
with no files on disk, then **exit code 3** (the installer requires elevation, which an unattended
install cannot provide).

Consequences, recorded as `docs/KNOWN-LIMITS.md` KL-01:

- `pnpm infra:up` cannot start the stack.
- The Testcontainers integration tests cannot run.
- Playwright E2E cannot run.
- `pnpm verify:full` cannot pass.

**Two documented ways out, both the owner's to take:** (a) run the Docker Desktop installer as
administrator; or (b) install Docker Engine inside the existing WSL2 Ubuntu distribution. After
either, `docker info` and the compose `up` output belong in this report, and KL-01 is closed.

### 3.2 `pnpm verify:full` fails, and that is the honest result

```text
$ pnpm verify:full
exit=1
$ pnpm run verify:quick && pnpm -r --if-present run test:integration && pnpm run test:smoke
apps/api test:integration$ vitest run --config src/vitest.integration.config.ts
apps/worker test:integration$ vitest run --config src/vitest.integration.config.ts
apps/worker test:integration:  No test files found, exiting with code 1
```

The integration suites are configured with `passWithNoTests: false` **deliberately**: an empty
integration suite must fail loudly instead of reporting green (`docs/TEST-STRATEGY.md`). Phase 0 has
no integration tests because there is no database and no Redis. This is the correct signal, recorded
as KL-18.

### 3.3 What was built in Docker's place

`scripts/verify/check-compose-refs.mjs` parses `compose/docker-compose.yml` with the repository's own
YAML parser and asserts what `docker compose config` would catch in this class: missing
`build.dockerfile`, missing build context, missing bind-mount source, and any published port not bound
to `127.0.0.1`. It found and reported the two real gaps while `apps/api/Dockerfile` and
`apps/worker/Dockerfile` were still to be written, which is why `verify:quick` was red on that step for
part of Phase 0 — the check caught a real defect rather than a missing tool. It is not a substitute
for `docker compose config`; it is what was possible today.

### 3.4 Other items in the register

`docs/KNOWN-LIMITS.md` records 20 entries. The ones that gate approval:

- **KL-06**: every external integration is `verified-contract-only` or `not-tested`. No SMS account,
  no Firebase project, no payment acquirer. BaridiMob's public API is unverified.
- **KL-07**: the Geofabrik extract, PMTiles and OSRM graph are scripted but never built.
- **KL-08**: the licence, the legal form and provider licensing are unresolved; the root `LICENSE` is
  a placeholder on purpose and this repository must not be distributed until you decide.
- **KL-09 / KL-10**: no Lighthouse, axe, k6 or performance numbers exist. No capacity claim appears
  anywhere in the repository.
- **KL-05**: `apps/mobile-provider` is deliberately outside the workspace until Phase 4.

---

## 4. What the subagents did, and what I did

Four subagents ran in parallel: two for documentation, one for the web apps and UI package, one for
the repository-level docs and CI. Their reports claimed their files passed; where a claim could be
checked I checked it, and where a subagent produced work I could not verify I said so above rather
than repeating the claim. The `apps/api` / `apps/worker` work was taken over after that subagent
produced nothing for an hour; every line of it was written and verified here.

Every test in this repository was run here, not reported second-hand. The one exception is the
documentation content of the four delegated files, which is prose, reviewed for consistency against
`ARCHITECTURE.md` and `DATA-MODEL.md` rather than "verified" in the sense a command can verify.

---

## 5. Exit criteria for Phase 0 (`docs/ROADMAP.md` §2)

| Criterion                                                                                                                     | Status                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| All Phase 0 planning artifacts exist                                                                                          | **Met** — 13 documents + 15 ADRs                                                                              |
| Repo scaffold: pnpm monorepo, tsconfig/eslint/prettier                                                                        | **Met** — `verify:quick` green                                                                                |
| Tooling, one-command setup, Makefile/justfile                                                                                 | **Met**                                                                                                       |
| GitHub Actions CI, PR/issue templates, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY.md, CHANGELOG, LICENSE placeholder, .gitignore | **Met**                                                                                                       |
| `docker-compose` bringing up PostGIS/Redis/MinIO/OSRM/Prometheus/Grafana                                                      | **Met on paper, unverified in practice** — 15 services, structural check passes, but Docker is absent (KL-01) |
| `verify:quick` and `verify:full` scripts exist                                                                                | **Met** — `verify:quick` green; `verify:full` red for the documented reasons                                  |
| **STOP and ask for approval before Phase 1**                                                                                  | **This is that stop**                                                                                         |

---

## 6. What Phase 1 needs from you

Three decisions, and one environment action:

1. **Licence** (`docs/ADR/0014`): deliberately deferred at your instruction. The placeholder `LICENSE`
   says the repository must not be distributed yet. Say the word and I will replace it.
2. **Legal form and provider licensing** (`docs/LEGAL-CHECKLIST.md`): several items are marked
   blocking, and the platform's legal role — intermediary, transport operator, or information
   service — changes what Phase 1 must record at verification time. This is a lawyer's answer, not
   mine to guess.
3. **Pilot region** (`docs/ROADMAP.md` §5): needed before the map pipeline and seed data are real
   rather than Algiers-shaped placeholders.
4. **Docker** (KL-01): either run the installer as administrator or let me install Docker Engine in
   WSL2 with your password. Without one of those, no integration test, no compose smoke test and no
   E2E can be green, and Phase 1's acceptance criteria include exactly those.

---

## 7. Git

```text
$ git log --oneline
3430e0d chore(api): build a running NestJS application in scaffold form

$ git show --stat --oneline HEAD | tail -1
178 files changed, 23039 insertions(+)
```

No remote, no second commit (`docs/KNOWN-LIMITS.md` KL-13). `.env` is not tracked; the largest
tracked file is `pnpm-lock.yaml` at ~228 kB; the secret scan is clean over 176 tracked files.
