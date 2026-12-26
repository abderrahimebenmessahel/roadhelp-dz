/**
 * The proposal rules a provider's answer depends on (ADR-0017).
 *
 * WHAT THESE GUARD, in order of how a mistake would hurt:
 *
 *  1. the input parser — `parseInt("12.5")` is 12, so a hand parser is what stops a provider sending
 *     a price they did not type;
 *  2. the band check — the client blocks an out-of-range price before a request, and the server blocks
 *     it again; the two must agree on the boundary;
 *  3. "answered" versus "selected" — an answer waits, a SELECTED proposal is the job. The whole
 *     pricing change exists so a driver is never told they hold a job they do not.
 */

import { describe, expect, it } from "vitest";
import type { ProviderOffer, ProviderProposal } from "@roadhelp/api-client";
import {
  checkProposalPrice,
  initialProposalDzd,
  isProposalResult,
  isUnusualProposal,
  offerWithAnswer,
  parseWholeDinars,
  priceProblemMessageKey,
  proposalResultKey,
  selectedProposalJob,
  selectedProposalOffer,
  waitingPriceMinor,
} from "./proposals";

function offer(overrides: Partial<ProviderOffer> = {}): ProviderOffer {
  return {
    offerId: "offer-1",
    requestId: "req-1",
    rank: 0,
    expiresAt: new Date(Date.now() + 20_000).toISOString(),
    distanceMeters: 3040,
    etaSeconds: 420,
    status: "OFFERED",
    problemType: "FLAT_TYRE",
    vehicleClass: "CITADINE",
    price: { totalMinor: 218_430, currency: "DZD", distanceMeters: 3040, capApplied: false },
    referencePriceMinor: 218_430,
    range: {
      minMinor: 100,
      maxMinor: 1_000_000_000,
      minDzd: 1,
      maxDzd: 10_000_000,
      serviceType: "TYRE_CHANGE",
      enforced: false,
    },
    unusualPriceAboveMinor: 655_290,
    proposal: null,
    marketAverage: null,
    pickup: { lat: 36.204, lng: 5.427 },
    destination: { lat: 36.19, lng: 5.41 },
    ...overrides,
  };
}

function proposal(overrides: Partial<ProviderProposal> = {}): ProviderProposal {
  return {
    proposalId: "proposal-1",
    offerId: "offer-1",
    requestId: "req-1",
    priceMinor: 250_000,
    priceSource: "PROPOSAL",
    status: "SELECTED",
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    requestStatus: "ACCEPTED",
    pickup: { lat: 36.20435, lng: 5.42778 },
    destination: { lat: 36.19001, lng: 5.41002 },
    ...overrides,
  };
}

describe("a typed price", () => {
  it("accepts a whole number of dinars and nothing else", () => {
    expect(parseWholeDinars("2500")).toBe(2500);
    expect(parseWholeDinars(" 2500 ")).toBe(2500);
    // The exact shapes that would otherwise be silently truncated or accepted as zero.
    expect(parseWholeDinars("2500.5")).toBeNull();
    expect(parseWholeDinars("")).toBeNull();
    expect(parseWholeDinars("0")).toBeNull();
    expect(parseWholeDinars("-2500")).toBeNull();
    expect(parseWholeDinars("2 500")).toBeNull();
    expect(parseWholeDinars("abc")).toBeNull();
    // Arabic-Indic digits are not the input the app formats with; the field is numeric Latin.
    expect(parseWholeDinars("٢٥٠٠")).toBeNull();
    expect(parseWholeDinars("99999999999999999999")).toBeNull();
  });

  it("accepts any positive whole-dinar price up to the technical ceiling by default", () => {
    const range = offer().range;

    expect(checkProposalPrice("1", range)).toEqual({ ok: true, priceDzd: 1 });
    expect(checkProposalPrice("2184", range)).toEqual({ ok: true, priceDzd: 2184 });
    expect(checkProposalPrice("9999", range)).toEqual({ ok: true, priceDzd: 9999 });
    expect(checkProposalPrice("10000000", range)).toEqual({ ok: true, priceDzd: 10_000_000 });
    expect(checkProposalPrice("10000001", range)).toEqual({ ok: false, problem: "above_max" });
    expect(checkProposalPrice("0", range)).toEqual({ ok: false, problem: "not_whole" });
    expect(checkProposalPrice("abc", range)).toEqual({ ok: false, problem: "not_whole" });
    expect(checkProposalPrice("", range)).toEqual({ ok: false, problem: "empty" });
  });

  it("enforces an optional admin-enabled band when the server marks it enforced", () => {
    const range = { ...offer().range, enforced: true, minDzd: 1748, maxDzd: 3276 };

    expect(checkProposalPrice("1747", range)).toEqual({ ok: false, problem: "below_min" });
    expect(checkProposalPrice("3277", range)).toEqual({ ok: false, problem: "above_max" });
    // The boundaries themselves are allowed: the server accepts min and max inclusive.
    expect(checkProposalPrice("1748", range)).toEqual({ ok: true, priceDzd: 1748 });
    expect(checkProposalPrice("3276", range)).toEqual({ ok: true, priceDzd: 3276 });
  });

  it("says an enforced band with no whole dinar cannot take a proposal", () => {
    const empty = { ...offer().range, enforced: true, minDzd: 10, maxDzd: 9 };

    expect(checkProposalPrice("10", empty)).toEqual({ ok: false, problem: "unavailable" });
    expect(priceProblemMessageKey("unavailable")).toBe("offers.proposalUnavailable");
    expect(priceProblemMessageKey("below_min")).toBe("offers.priceBelowRange");
    expect(priceProblemMessageKey("above_max")).toBe("offers.priceAboveRange");
    expect(priceProblemMessageKey("not_whole")).toBe("offers.priceInvalid");
  });

  it("starts the input at the reference, rounded into the offer bounds", () => {
    expect(initialProposalDzd(offer())).toBe(2184);
    const band = {
      ...offer(),
      range: { ...offer().range, enforced: true, minDzd: 1748, maxDzd: 3276 },
    };
    // A reference that rounds above the ceiling starts at the ceiling rather than on an invalid value.
    expect(initialProposalDzd({ ...band, referencePriceMinor: 327_699 })).toBe(3276);
    expect(initialProposalDzd({ ...band, referencePriceMinor: 100 })).toBe(1748);
  });

  it("flags a price above the server-supplied unusual threshold", () => {
    expect(isUnusualProposal(6552, offer())).toBe(false);
    expect(isUnusualProposal(6553, offer())).toBe(true);
    expect(isUnusualProposal(1, offer())).toBe(false);
  });
});

describe("an answer", () => {
  it("turns the offer into the waiting state with the proposal's own deadline", () => {
    const answer = {
      offerId: "offer-1",
      requestId: "req-1",
      proposal: {
        proposalId: "proposal-1",
        priceMinor: 250_000,
        priceSource: "PROPOSAL" as const,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      waiting: true,
      selected: false,
      result: null,
    };

    const answered = offerWithAnswer(offer(), answer);

    expect(answered.status).toBe("PROPOSED");
    expect(answered.proposal).toEqual(answer.proposal);
    expect(answered.expiresAt).toBe(answer.proposal.expiresAt);
    // The reference is still the platform's number; the proposal is what the provider asked for.
    expect(answered.referencePriceMinor).toBe(218_430);
    expect(waitingPriceMinor(answered)).toBe(250_000);
    expect(waitingPriceMinor(offer())).toBe(218_430);
  });
});

describe("a SELECTED proposal", () => {
  it("becomes the job with the agreed price and the exact points", () => {
    const base = offer({ status: "PROPOSED" });

    const job = selectedProposalOffer(proposal(), base);

    expect(job.status).toBe("ACCEPTED");
    expect(job.price).toEqual({
      totalMinor: 250_000,
      currency: "DZD",
      distanceMeters: base.price.distanceMeters,
      capApplied: false,
    });
    // Exact, not the coarsened points the offer carried.
    expect(job.pickup).toEqual({ lat: 36.20435, lng: 5.42778 });
    expect(job.destination).toEqual({ lat: 36.19001, lng: 5.41002 });
    // The class the sheet showed comes from the offer; the proposal list does not carry it.
    expect(job.problemType).toBe("FLAT_TYRE");
    expect(job.vehicleClass).toBe("CITADINE");
  });

  it("is restored only when the request is still held, so a finished job stays in history", () => {
    expect(selectedProposalJob([proposal()])).toMatchObject({
      requestId: "req-1",
      pickup: { lat: 36.20435, lng: 5.42778 },
      status: "ACCEPTED",
    });

    expect(
      selectedProposalJob([proposal({ status: "ACTIVE", requestStatus: "OFFERED" })]),
    ).toBeNull();
    expect(selectedProposalJob([proposal({ requestStatus: "DONE" })])).toBeNull();
    expect(selectedProposalJob([])).toBeNull();
  });
});

describe("a proposal result", () => {
  it("is one of the three terminal, not-selected outcomes — never ACTIVE or SELECTED", () => {
    expect(isProposalResult("CANCELLED")).toBe(true);
    expect(isProposalResult("EXPIRED")).toBe(true);
    expect(isProposalResult("WITHDRAWN")).toBe(true);
    expect(isProposalResult("ACTIVE")).toBe(false);
    expect(isProposalResult("SELECTED")).toBe(false);

    expect(proposalResultKey("CANCELLED")).toBe("offers.result.cancelled");
    expect(proposalResultKey("EXPIRED")).toBe("offers.result.expired");
    expect(proposalResultKey("WITHDRAWN")).toBe("offers.result.withdrawn");
  });
});
