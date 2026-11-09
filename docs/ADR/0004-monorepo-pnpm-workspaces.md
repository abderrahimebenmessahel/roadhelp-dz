# ADR-0004: pnpm workspaces monorepo, TypeScript everywhere

- **Status**: Accepted
- **Date**: 2026-11-09
- **Phase**: 0

## Context

Five applications and four shared packages must agree on domain types (request states, tariff
structures, money). Copy-pasting types between apps guarantees drift; duplicating pricing logic
guarantees a price mismatch between the customer app, the admin app and the API.

## Decision

- **One repository**, pnpm workspaces, `apps/*` and `packages/*`.
- **TypeScript everywhere**, `strict` + `noUncheckedIndexedAccess`, no `any` in application code
  without a written justification in the same file.
- `packages/shared` holds the pure rules: money, tariff formula, request state machine, provider
  capability types, i18n message keys.
- `packages/api-client` is **generated from the OpenAPI spec** so clients cannot hand-roll a wrong
  endpoint; generation runs in `verify:quick` and fails on drift.
- `packages/ui` holds the RTL-aware design system shared by `web-customer` and `web-admin`.
- `packages/config` holds the tsconfig / eslint / prettier presets so all packages lint identically.

## Consequences

- One `pnpm install` at the root; one lockfile; one version of every dependency.
- Cross-package changes are atomic in a single commit, which is what a domain type change needs.
- pnpm's content-addressable store keeps disk usage low on a single machine.
- The Expo app is built with Metro, not the web bundler, so its dependency graph is isolated via
  `pnpm-workspace.yaml` overrides; a React Native web-only dependency cannot leak into it.
