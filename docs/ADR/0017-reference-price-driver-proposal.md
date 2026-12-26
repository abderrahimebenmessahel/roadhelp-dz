# ADR-0017: Reference price, driver proposal, and the customer's selection

- **Status**: Superseded in part by ADR-0018 — §2 (mandatory percentage band) and §4's band validation are replaced by unbounded proposals with an optional OFF-by-default range. The reference snapshot, selection concurrency, immutability and market-statistic rules remain in force. Supersedes the "no bidding / fixed final price" decision recorded in ADR-0010 and in PRD §4; ADR-0010's **arithmetic** and its **server-side-only reference** remain in force.
- **Date**: 2026-12-14
- **Phase**: 5 extension (not Phase 6)

## Context

The launch promise was one fixed price, computed by the tariff engine and not negotiable. Field
research on the first provider builds showed two problems with that promise:

1. A single tariff cannot represent the real dispersion of Algerian roadside prices, especially for
   long tows and night work. Providers decline offers whose reference is below their cost, so the
   customer sees "no provider" while nearby drivers are available at a price both sides would accept.
2. Customers asked to see what drivers actually charge, per vehicle and distance, before choosing.
   A single number hides that market.

The owner decided to replace "no bidding" with a bounded proposal model. This ADR records the model,
the safety invariants and the reasons the alternatives were rejected. It **supersedes the earlier
no-bidding decision**; everything about how the reference price is computed stays as it was.

## Decision

1. **The reference price is unchanged.** The existing tariff engine (ADR-0010) computes it once at
   request creation and freezes it in `service_requests.price_snapshot`. It is never recomputed, and a
   later tariff change never rewrites it. It is shown to the customer before confirmation and to every
   offered driver.
2. **Every band is administratively configured and snapshotted.** `proposal_ranges` holds a minimum
   and maximum, in basis points of the reference, per service type × vehicle class (default 80%–150%).
   The effective band is clamped to the tariff floor and HARD CAP. An offer snapshots the reference and
   the band it was made under, so an administrator's later change cannot move an offer already on a
   driver's screen. Every change is audited (`proposal_range.updated`) with before/after values.
3. **Dispatch offers to several drivers at once.** Up to `OFFER_BATCH_SIZE` (default 5) nearest
   eligible providers receive the same request simultaneously, using the existing fairness rank. A
   provider still holds at most one open offer: `OFFERED` and `PROPOSED` both count, because a driver
   waiting for a customer decision is not free for a second job.
4. **A driver answers with a proposal, never an immediate acceptance.**
   - `ACCEPT_REFERENCE` submits the reference price; `PROPOSE(priceDzd)` submits a whole-dinar price
     inside the offer's band. Both create exactly one active `offer_proposals` row per offer.
   - The server re-validates the band against the offer snapshot, so a modified client cannot propose
     outside it.
   - A proposal is withdrawable until the customer selects it, and expires after
     `PROPOSAL_TTL_SECONDS` (default 60). The expiry sweep closes the offer and re-dispatches when no
     open offer remains.
5. **The customer selects.** The proposal list is ordered by price ascending, then ETA, then proposal
   creation, then id. A manual selection or a pre-set maximum budget resolves to exactly one job:
   - budget mode selects the **soonest ETA at or below the budget**, tie-broken by lower price, then
     earlier proposal, then id;
   - selection freezes `agreed_price_minor` on the request, marks the proposal `SELECTED`, the offer
     `ACCEPTED`, closes every sibling offer and proposal, and moves the request `OFFERED → ACCEPTED`.
   - exactly one selection can win: the request row is locked first, the database's
     `offers_one_accepted_per_request` index is the backstop, and an idempotency key makes a double tap
     a replay. A different proposal after the first is a 409.
6. **The agreed price is immutable.** `price_snapshot` remains the reference; the selected price lives
   beside it in `agreed_price_minor`/`agreed_price_source`/`selected_offer_id`. A trigger refuses any
   later change to either the price or the selected offer. Extra charges remain possible only through
   the existing admin-approved flow.
7. **The market statistic counts proposals only.** "متوسط أسعار السائقين" is computed in the worker
   from explicit `PROPOSE` prices in a rolling 30-day window, grouped by vehicle class × customer trip
   distance band (0–5, 5–10, 10–20, 20–40, 40+ km) × request wilaya. A cell is published only with at
   least 5 proposals from at least 3 distinct providers; otherwise the money fields are null and the
   clients show "—". Mean and median of the total and of the price per kilometre are published, with a
   separate series for proposals customers actually selected. `ACCEPT_REFERENCE` never enters the
   statistic. No individual proposal is ever exposed, and a provider never sees another provider's
   price.

## Rejected alternatives

- **Keep one fixed price and raise the tariff.** It hides the market, and a single number either
  overcharges short jobs or loses long ones. Rejected by the owner.
- **Free bidding without a band.** It invites price gouging at the roadside and makes the customer's
  "reference" meaningless. Rejected.
- **Let the provider accept immediately at the reference, as before, and only bid when they want
  more.** That is asymmetric: the customer never sees the cheaper reference-only option as a choice,
  and the "exactly one acceptance" race would coexist with a second selection path. Rejected.
- **Publish every proposal as the market statistic.** Fewer than five proposals identifies a driver;
  mixing reference prices would make the "market" a mirror of the tariff. Rejected.
- **Compute the statistic on each request.** A customer screen must not be able to make the platform
  aggregate the whole proposal table; the worker caches one snapshot.
- **Put the band in an environment variable.** An operator must be able to change a vehicle/service
  band without a redeploy, and the change must be audited. A table is the honest store.

## Consequences

- The customer's confirmed amount can differ from the reference; it is shown as a proposal before
  selection, and frozen after. Cancellation fees and earnings read the **agreed** price when it exists.
- The state machine is unchanged: `SEARCHING → OFFERED → ACCEPTED`. "ACCEPTED" now means "the customer
  selected a proposal", not "a driver tapped accept".
- The old `POST /offers/{id}/accept` route is gone, not aliased: a client that still calls it gets a
  404 rather than a silent change of meaning.
- Proposal and selection rows are append-only evidence; `audit_log` records
  `offer.proposed`, `offer.reference_accepted`, `offer.proposal_withdrawn` and
  `request.proposal_selected`.
- The competition-law risk of publishing a shared market signal is documented for counsel in
  `docs/LEGAL-CHECKLIST.md` §P, together with the mitigations (aggregates only, minimum cell size,
  explicit proposals only, no identity, no coordination channel).
- Tests: unit rules in `packages/shared/src/proposals.spec.ts`; HTTP/DB invariants in
  `apps/api/test/proposals-http.integration.spec.ts`; the 500-request profile and its independent SQL
  oracle in `apps/api/test/simulator.integration.spec.ts`.
