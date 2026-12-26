/**
 * The provider's side of proposal pricing (ADR-0017).
 *
 * THE FLOW THIS ENCODES: an offer is no longer accepted into a job. The provider either takes the
 * platform's reference price or submits a whole-dinar price inside the band snapshotted on the offer,
 * and then WAITS. The customer chooses one proposal, and only that selection becomes a job. So every
 * function here keeps "answered" and "selected" apart, because telling a driver they have a job they
 * do not have is the failure this change exists to prevent.
 *
 * The rules are pure and tested in node (ADR-0018):
 *  - the whole-dinar input is parsed by hand, because `parseInt("12.5")` is 12 and would silently
 *    submit a price the provider did not type;
 *  - any positive whole-dinar price up to the offer's technical ceiling is accepted; an optional
 *    admin-enabled band is enforced only when the server marks it enforced;
 *  - a price above the unusual threshold returns a warning flag so the screen can ask for one
 *    explicit confirmation before sending;
 *  - a SELECTED proposal becomes the job, with the exact points the proposal list carries.
 */

import type {
  GeoPoint,
  OfferProposalAnswer,
  ProviderOffer,
  ProviderProposal,
  ProviderProposalRange,
  ProviderProposalStatus,
} from "@roadhelp/api-client";
import type { RequestStatus } from "@roadhelp/shared";
import { isPoint } from "./geo";
import { isHeld } from "./job";

/** Why a typed price cannot be submitted. `unavailable` is the band with no whole dinar in it. */
export type ProposalPriceProblem =
  | "empty"
  | "not_whole"
  | "below_min"
  | "above_max"
  | "unavailable";

export type ProposalPriceCheck =
  | { readonly ok: true; readonly priceDzd: number }
  | { readonly ok: false; readonly problem: ProposalPriceProblem };

/** Digits only: no sign, no decimal separator, no grouping space. */
const WHOLE_DINARS = /^\d+$/;

/**
 * A whole number of dinars, or null.
 *
 * `Number.isSafeInteger` rejects a value past 2^53 that regex accepted, and the `> 0` rejects "0":
 * the server refuses both, so sending them would be a round trip for a message the app can show now.
 */
export function parseWholeDinars(text: string): number | null {
  const trimmed = text.trim();
  if (!WHOLE_DINARS.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * Check a typed price against the offer's own bounds.
 *
 * With the proposal range off (the default), only the technical sanity checks apply: a positive
 * whole number of dinars up to the offer's snapshotted ceiling. When an administrator explicitly
 * enabled an optional band, `range.enforced` is true and its minimum/maximum apply too. An enforced
 * band with `maxDzd < minDzd` has no whole-dinar price, so only reference acceptance is offered.
 */
export function checkProposalPrice(text: string, range: ProviderProposalRange): ProposalPriceCheck {
  if (range.enforced && range.maxDzd < range.minDzd) return { ok: false, problem: "unavailable" };
  const value = parseWholeDinars(text);
  if (value === null) {
    return { ok: false, problem: text.trim().length === 0 ? "empty" : "not_whole" };
  }
  if (range.enforced && value < range.minDzd) return { ok: false, problem: "below_min" };
  if (value > range.maxDzd) return { ok: false, problem: "above_max" };
  return { ok: true, priceDzd: value };
}

/** The i18n key for a rejected input. The screen owns the wording, not this module. */
export function priceProblemMessageKey(problem: ProposalPriceProblem): string {
  switch (problem) {
    case "below_min":
      return "offers.priceBelowRange";
    case "above_max":
      return "offers.priceAboveRange";
    case "unavailable":
      return "offers.proposalUnavailable";
    case "empty":
    case "not_whole":
      return "offers.priceInvalid";
  }
}

/**
 * The input's starting value: the reference price as whole dinars.
 *
 * The reference is stored in centimes and may not be a whole dinar, so it is rounded — and then
 * clamped into the offer's bounds, because a reference that rounds above `maxDzd` would start the
 * input on a value the send button has to refuse.
 */
export function initialProposalDzd(offer: ProviderOffer): number {
  if (offer.range.enforced && offer.range.maxDzd < offer.range.minDzd) return offer.range.minDzd;
  const rounded = Math.round(offer.referencePriceMinor / 100);
  return Math.min(Math.max(rounded, offer.range.minDzd), offer.range.maxDzd);
}

/**
 * True when a valid price is unusual enough to need a confirmation tap.
 *
 * The threshold comes from the server (`unusualPriceAboveMinor`, default 3x the reference), so a
 * deployment can tune it without shipping a new app build.
 */
export function isUnusualProposal(priceDzd: number, offer: ProviderOffer): boolean {
  return priceDzd * 100 > offer.unusualPriceAboveMinor;
}

/**
 * The offer as it looks after an answer: PROPOSED, carrying the proposal's own deadline.
 *
 * The server writes this state in the same transaction, but the app must not wait for the next poll
 * to stop showing an answer button for an offer it has already answered.
 */
export function offerWithAnswer(offer: ProviderOffer, answer: OfferProposalAnswer): ProviderOffer {
  return {
    ...offer,
    status: "PROPOSED",
    expiresAt: answer.proposal.expiresAt,
    proposal: answer.proposal,
  };
}

/** The price to show while waiting: the proposal's, or the reference when an old row has none. */
export function waitingPriceMinor(offer: ProviderOffer): number {
  return offer.proposal?.priceMinor ?? offer.referencePriceMinor;
}

/**
 * A SELECTED proposal as the offer-shaped job the existing `onAccepted` path takes.
 *
 * The proposal list carries the EXACT pickup (the provider now holds the job) but not the problem or
 * vehicle class, so those come from the offer the sheet was showing. `price` is the AGREED proposal
 * price, not the reference snapshot: the reference no longer describes what the customer pays.
 */
export function selectedProposalOffer(
  proposal: ProviderProposal,
  base: ProviderOffer,
): ProviderOffer {
  const pickup: GeoPoint = isPoint(proposal.pickup) ? proposal.pickup : base.pickup;
  const destination: GeoPoint | null =
    proposal.destination === null
      ? null
      : isPoint(proposal.destination)
        ? proposal.destination
        : base.destination;
  return {
    ...base,
    status: "ACCEPTED",
    expiresAt: proposal.expiresAt,
    price: {
      totalMinor: proposal.priceMinor,
      currency: "DZD",
      distanceMeters: base.price.distanceMeters,
      capApplied: base.price.capApplied,
    },
    proposal: {
      proposalId: proposal.proposalId,
      priceMinor: proposal.priceMinor,
      priceSource: proposal.priceSource,
      expiresAt: proposal.expiresAt,
    },
    pickup,
    destination,
  };
}

/** What the app needs to open the job screen after a restart. */
export interface RestoredJob {
  readonly requestId: string;
  readonly pickup: GeoPoint;
  readonly destination: GeoPoint | null;
  /** The request's own status, so tracking starts only for a status the provider still holds. */
  readonly status: RequestStatus;
}

/**
 * The held job a restart should restore, from the provider's own proposal list.
 *
 * SELECTED with a HELD request status is the only proof that this provider still owns a job: a
 * finished or cancelled one is shown by the history screens, not the map.
 */
export function selectedProposalJob(proposals: readonly ProviderProposal[]): RestoredJob | null {
  for (const proposal of proposals) {
    if (proposal.status !== "SELECTED") continue;
    if (!isHeld(proposal.requestStatus)) continue;
    if (!isPoint(proposal.pickup)) continue;
    return {
      requestId: proposal.requestId,
      pickup: proposal.pickup,
      // A malformed destination becomes "no destination", which the job screen already handles; it
      // must never become a pin at the Gulf of Guinea.
      destination: isPoint(proposal.destination) ? proposal.destination : null,
      status: proposal.requestStatus,
    };
  }
  return null;
}

/** The outcomes that are a result for the provider, never another chance to answer. */
export type ProposalResultKind = "CANCELLED" | "EXPIRED" | "WITHDRAWN";

export function isProposalResult(status: ProviderProposalStatus): status is ProposalResultKind {
  return status === "CANCELLED" || status === "EXPIRED" || status === "WITHDRAWN";
}

/** The i18n key for a result. The screen renders it; this module only names it. */
export function proposalResultKey(kind: ProposalResultKind): string {
  return `offers.result.${kind.toLowerCase()}`;
}
