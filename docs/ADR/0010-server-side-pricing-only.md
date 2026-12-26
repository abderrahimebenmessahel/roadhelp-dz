# ADR-0010: Prices are computed server-side only

- **Status**: Superseded in part by ADR-0017 and ADR-0018 — the arithmetic and server-side-only reference remain in force; the tariff floor/cap constrains the reference only, and the final price is the selected (possibly unbounded) proposal
- **Date**: 2026-11-09
- **Phase**: 0

## Context

The product's central trust promise is: _the customer sees a fixed price before confirming, and the
provider cannot change it_. Any client-side price computation breaks that promise by construction,
because a modified client could show a different number.

## Decision

1. The price is computed **only** in `apps/api`, in `TariffService`, using the active tariff version.
2. The client submits the _inputs_ (problem type, vehicle class, pickup, destination) and never a
   price. Requests that carry a price are rejected by a Zod schema that does not include the field.
3. On confirmation the computed price is **frozen** into an immutable `price_snapshot` on the request
   (tariff version id, base, per-km, distance, surcharges, cap applied, total, currency, computedAt).
4. A tariff change never retroactively changes an existing snapshot.
5. Extra charges are possible only through an admin-approved flow that writes an auditable record and
   a new price snapshot; a provider request is required and the customer sees it before paying.
6. There is a **hard price cap** per tariff version; hitting the cap is a metric, not a silent clamp.

## Superseded in part (2026-12-14)

ADR-0017 keeps this ADR's tariff arithmetic and its frozen reference snapshot, but the customer's
final price is now a driver's bounded proposal selected by the customer. The "provider cannot change
the price" sentence below applies to the reference; the agreed price is immutable after selection.

## Consequences

- The formula must be deterministic and unit-tested to 100% in `packages/shared`.
- Surge/dynamic pricing is impossible by construction. That is intentional: the product promises
  transparent fixed pricing, and a surge mechanism would contradict it.
- Disputes can be resolved by replaying the snapshot — which is also why the snapshot is immutable and
  versioned.
