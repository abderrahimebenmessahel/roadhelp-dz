# ADR-0008: Ports and adapters for every external integration

- **Status**: Accepted
- **Date**: 2026-11-09
- **Phase**: 0

## Context

SMS, push, payment, storage and geocoding are all supplied by third parties that we cannot test
against without accounts and keys. Coupling domain code to a vendor SDK would make the domain
untestable and would make the "not verified against the live provider" state invisible.

## Decision

For each capability there is a **port** (a TypeScript interface owned by our domain) and one or more
**adapters** (implementations). The active adapter is selected by an env variable at boot and the
boot fails if a required variable is missing. Each adapter has a **contract test** that replays
recorded HTTP fixtures from `apps/api/test/fixtures/<adapter>/`.

Rules:

1. Domain code imports the port type only — never a vendor SDK.
2. Every adapter has a timeout, a bounded retry with exponential backoff and jitter, and a
   dead-letter path for failed work.
3. `docs/INTEGRATIONS.md` carries a `VERIFIED` column per integration
   (`verified-live` / `verified-contract-only` / `not-tested`) with the reason and the date.
4. Promoting an integration from `verified-contract-only` to `verified-live` requires updating
   `docs/INTEGRATIONS.md` **and** `docs/KNOWN-LIMITS.md` in the same commit.

## Consequences

- Swapping a provider (or running against a sandbox) is a config change, not a code change.
- Tests never touch the network, so `verify:quick` stays fast and deterministic.
- The cost is a thin indirection layer; we accept it because the honesty requirement is a stated
  product rule, not a nice-to-have.
