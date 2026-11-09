# ADR-0009: Vitest + Testcontainers + Playwright + k6

- **Status**: Accepted
- **Date**: 2026-11-09
- **Phase**: 0

## Context

We need tests at four levels: pure logic, database behaviour, browser behaviour, and throughput.
The tooling must be free, run locally in one command, and produce evidence we can paste into a phase
report.

## Decision

| Level       | Tool                                                         | Runs in                                          |
| ----------- | ------------------------------------------------------------ | ------------------------------------------------ |
| Unit        | **Vitest**                                                   | `verify:quick` (no Docker)                       |
| Integration | **Testcontainers** (PostgreSQL + PostGIS, Redis) with Vitest | `verify:full` (Docker required)                  |
| End-to-end  | **Playwright** driving the real PWA against `docker compose` | `verify:full`                                    |
| Load        | **k6** scripts against the running stack                     | `pnpm load:test` (manual, requires the stack up) |

Both `pnpm verify:quick` and `pnpm verify:full` exist and are wired into the `Stop` hook (which runs
`verify:quick`), CI, and the Definition of Done.

## Consequences

- Playwright browser downloads need network on first run; that is documented in
  `docs/KNOWN-LIMITS.md` and CI caches them.
- k6 is a native binary and is not installed by `pnpm install`; `scripts/load/k6.sh` checks for it and
  fails loudly with the install command rather than silently skipping.
- Load results are machine-dependent; the phase report must state the machine and the numbers, never
  a conclusion like "fast enough".
