# ADR-0003: Kysely + node-pg-migrate for data access and migrations

- **Status**: Accepted
- **Date**: 2026-11-09
- **Phase**: 0

## Context

The data layer is PostgreSQL + PostGIS. Dispatch requires hand-written spatial SQL (`ST_DWithin`,
`ST_Distance`, geography/geometry casts, GiST indexes) that ORMs with a typed entity model handle
badly. Migrations must be **versioned and reversible**, which rules out tools that generate `up`
only.

## Options

1. **Prisma** — excellent DX and migrations, but spatial support is raw-SQL-only and its migration
   tool generates `up` without `down`. Two hard requirements failed.
2. **Drizzle ORM + drizzle-kit** — typed, light, good raw-SQL escape hatch, but generated migrations
   are `up`-only; reversibility would be hand-written.
3. **Kysely + node-pg-migrate** — a typed query builder that stays close to SQL (so PostGIS is a
   first-class citizen), plus a boring, widely used migration tool where every migration is an
   explicit pair of `up`/`down` functions.
4. **TypeORM** — widely used, but decorator-heavy and its spatial story is no better than Prisma's.

## Decision

**Kysely for queries, node-pg-migrate for migrations.**

## Consequences

- Full PostGIS access with no impedance mismatch; spatial queries live in a repository module with
  explicit SQL and are covered by integration tests against a real PostGIS container.
- Migrations are reversible by construction; a CI job asserts that `down` leaves the schema equal to
  the previous migration's `up`.
- We give up Prisma's client ergonomics; accordingly all queries go through small repository classes
  so the surface to change later is small.
- Database types are generated into `packages/shared/db-types.ts` from the live schema in CI, so drift
  between the schema and the TypeScript types fails the build.
