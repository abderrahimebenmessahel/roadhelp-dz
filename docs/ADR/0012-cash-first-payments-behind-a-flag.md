# ADR-0012: Cash-first payments behind a disabled feature flag

- **Status**: Accepted
- **Date**: 2026-11-09
- **Phase**: 0

## Context

Algerian roadside assistance is paid in cash. Card penetration is limited, mobile payment (BaridiMob)
could not be confirmed to have a public API, and being a non-profit removes the reason to build a
payment rail at all.

## Decision

- `CASH` is the default and the only **enabled** payment method.
- A payment port exists with a `CASH` implementation that only records intent and settlement.
- Card / mobile-payment adapters are **designed** behind a feature flag (`PAYMENTS_ENABLED=false` by
  default) and are **not** wired to any provider.
- No claim about BaridiMob's public API is made. It is recorded as unverified in
  `docs/INTEGRATIONS.md` and `docs/KNOWN-LIMITS.md`.

## Consequences

- No PCI scope, no PSP account, no settlement reconciliation in v1.
- The settlement record is still written for every completed request, so a future rail has real data
  to reconcile against.
- The risk is that a future engineer flips the flag expecting it to work. The flag guard throws with an
  explicit message naming the unverified provider.
