# ADR-0002: NestJS for the API application

- **Status**: Accepted
- **Date**: 2026-11-09
- **Phase**: 0

## Context

The brief allows `NestJS or Fastify`. The API owns authentication, authorization, money (tariff and
price snapshots), the request state machine, and the partner-facing REST surface. It will be read by
a corporate partner's engineering team.

## Options

1. **NestJS** — opinionated modules, DI, guard/interceptor pipeline, first-class `@nestjs/swagger`
   (OpenAPI generation) and `@nestjs/bullmq`, class-validator/zod pipes.
2. **Fastify + a thin framework layer** — faster and lighter, but we would rebuild module boundaries,
   the validation pipeline, the auth guard chain and OpenAPI generation ourselves.
3. **Express** — most widely known, but the least structure of the three.

## Decision

**NestJS.** Reasons: OpenAPI generation is a hard requirement (the Partner API publishes a spec), and
`@nestjs/swagger` derives it from the same decorators that validate input, so the spec cannot drift
from the code. The guard pipeline makes RBAC enforcement uniform. Corporate reviewers recognise the
layout immediately.

## Consequences

- Heavier dependency tree and a slower cold start than Fastify. Acceptable for this scale.
- Decorators add ceremony; we mitigate by keeping pure logic (tariff formula, state machine) in
  `packages/shared` with no Nest dependency, so it stays unit-testable without the container.
- If a future ADR rejects this, the migration path is a rewrite of the transport layer only.
