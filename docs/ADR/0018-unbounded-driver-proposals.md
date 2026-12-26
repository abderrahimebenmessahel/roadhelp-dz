# ADR-0018: Unbounded driver proposals, reference-only tariff cap

- **Status**: Accepted — supersedes the **proposal range** part of ADR-0017 (and the "bounded" wording
  in ADR-0010's partial supersession). ADR-0017's reference snapshot, proposal flow, selection
  concurrency, immutability and market-statistic rules remain in force.
- **Date**: 2026-12-26
- **Phase**: 5 extension (not Phase 6)
- **Supersedes**: ADR-0017 §2 and §4 (band validation) in part; ADR-0010's hard cap applies to the
  reference only.

## Context

ADR-0017 introduced driver proposals inside an administrator-configured band (default 80%–150% of the
reference), clamped to the tariff's floor and hard cap. That syntax coupled two different ideas:
the platform's **reference** price and the price a private driver is willing to work for. The tariff's
hard cap (ADR-0010) is a consumer protection for the reference the platform publishes; applying it to
the driver's own proposal also refused legitimate long-distance or night jobs, and the band was an
untested legal assumption about price-setting.

The owner decided (2026-12-26) that drivers may propose **any positive whole-dinar price**. The
percentage band is retained only as an optional, OFF-by-default administrative control so that a
later legal answer can be applied by configuration without a code change. Because the driver is no
longer price-limited, the customer's protection moves from a hidden ceiling to transparency: the
reference and the market average beside every proposal, a visible high-price warning, a clear
"one proposal only" notice, and the ability to decline every proposal and wait or widen the search.

## Decision

1. **The driver may propose any positive whole-dinar price.** The only server checks are technical
   sanity checks: a positive safe integer number of dinars and a very high configurable ceiling
   (`PROPOSAL_MAX_DZD`, default 10,000,000 DZD, hard maximum 21,474,836 DZD so `priceDzd * 100`
   stays inside PostgreSQL `int4`). The ceiling is a malformed-input guard, not a pricing policy.
2. **The percentage range is optional and OFF by default.** `proposal_ranges` gains `enabled boolean
NOT NULL DEFAULT false`; its existing `min_bp`/`max_bp` values remain editable but have no effect
   until an administrator explicitly enables that service × vehicle class (audited with before/after
   values). Every offer snapshots whether the range was enforced (`offers.range_enforced`) and the
   effective bounds (`range_min_minor`, `range_max_minor`), so a later setting change never moves an
   offer already on a driver's screen.
3. **The reference price and the tariff hard cap stay for the reference only.** `TariffService` and
   `price_snapshot` are unchanged. The tariff floor and HARD CAP (ADR-0010) are not applied to a
   driver's proposal; with the range off the offer snapshots the technical bounds 1 DZD .. the
   configured ceiling. The agreed price remains frozen and immutable after the customer selects.
4. **Customer protections do not limit the driver.**
   - Every proposal card shows the frozen **reference** and the published **market average** (mean;
     "—" when suppressed) beside the driver's price.
   - A visible high-price warning appears when the price exceeds a configurable multiple
     (`PROPOSAL_HIGH_PRICE_MULTIPLE`, default 2×) of the reference **or** of the published average.
     The effective threshold is the lower of the two available thresholds; the server computes the
     boolean per proposal.
   - A clear notice states that **only one proposal can be selected**; selecting one cancels the
     sibling proposals.
   - The customer can **decline all proposals and wait** for another dispatch round, or **decline all
     and widen the search**. Widen doubles the request's search radius (base 20 km, capped at 100 km)
     and resets dispatch attempts; the chosen next round is queued through the normal dispatch queue.
     Declined proposals and offers move to `CANCELLED` (append-only evidence), the request returns to
     `SEARCHING`, and an audit row records the choice.
5. **Provider app: free entry with guidance and an unusual-price confirmation.** The input accepts any
   valid whole-dinar price up to the offer's ceiling, starts at the reference, shows the reference and
   published market average, and asks for one explicit confirmation when the price exceeds a
   configurable multiple of the reference (`PROPOSAL_UNUSUAL_MULTIPLE`, default 3×). The threshold is
   sent by the server (`unusualPriceAboveMinor`) so it can change without an app release.
6. **The market statistic is unchanged.** `متوسط أسعار السائقين` is still computed only from explicit
   `price_source = 'PROPOSAL'` rows in the rolling 30-day window, grouped by vehicle class × trip
   distance band × wilaya, suppressed below 5 proposals from 3 distinct providers. Wider prices flow
   into the aggregate; `ACCEPT_REFERENCE` never enters it.
7. **Legal question remains open.** `docs/LEGAL-CHECKLIST.md` Annex P is updated to describe the
   unbounded model and the optional band as a configuration lever for counsel's answer. No claim of
   legal clearance is made.

## Options considered

- **Keep the mandatory 80%–150% band and tariff cap.** Rejected: it refuses legitimate prices above
  the platform's own reference, and the owner's direction is that the reference is guidance, not a
  ceiling on a private driver.
- **Remove the band table entirely.** Rejected: if counsel later requires bounded proposals, the
  owner wants that to be a configuration change, not a migration and redeploy.
- **A fixed hard cap on proposals (e.g. 5× reference).** Rejected: it is a pricing policy in
  disguise and would reproduce the problem the decision removes; only a technical sanity ceiling
  remains.
- **Block high prices in the customer app.** Rejected: the customer alone decides; transparency and
  warning inform the choice without overriding it.

## Consequences

- The maximum possible proposal is governed by configuration and database integer limits; the
  technical ceiling must be kept in sync between API and worker (`PROPOSAL_MAX_DZD`) and the default
  trigger fallback. A change beyond `MAX_PROPOSAL_MAX_DZD` requires a schema migration to `bigint`.
- High-price proposals are visible and warned about but never silently blocked. The market average
  reflects the wider distribution.
- The API schema `openapi.yaml` still bounds `priceDzd` at 21,474,836 for contract clarity; the
  runtime ceiling is `PROPOSAL_MAX_DZD` and is enforced server-side against the offer snapshot.
- A customer who declines all proposals triggers a new dispatch round; providers who already saw the
  request are not re-offered it, and widening expands the candidate pool rather than spamming the
  same drivers.
- Tests: shared unit rules (`packages/shared/src/proposals.spec.ts`); HTTP/DB invariants including
  the optional band, high-price warning and decline-all/widen
  (`apps/api/test/proposals-http.integration.spec.ts`); provider app unit and render tests; the
  500-request profile with a 50%–400% price distribution and SQL statistics oracle
  (`apps/api/test/simulator.integration.spec.ts`).
