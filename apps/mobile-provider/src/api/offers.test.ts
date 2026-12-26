/**
 * The offer's deadline, from the server's own timestamp.
 *
 * WHAT THESE GUARD is the one thing that makes this screen honest: a countdown computed from when the
 * screen mounted would tell a provider they had time they had already spent. The deadline is the
 * server's, so a provider who opens an offer thirty seconds late is told they are late.
 */

import { describe, expect, it } from "vitest";
import { ApiError, type ProviderOffer } from "@roadhelp/api-client";
import {
  answerable,
  countdownLabel,
  firstAnswerable,
  isLostRace,
  openOffer,
  offerPrice,
} from "./offers";

/** A complete offer, with the deadline the server wrote and the band ADR-0017 snapshots on it. */
function offer(overrides: Partial<ProviderOffer> = {}): ProviderOffer {
  return {
    offerId: "offer-1",
    requestId: "request-1",
    rank: 1,
    expiresAt: new Date(Date.UTC(2026, 10, 17, 12, 5, 0)).toISOString(),
    distanceMeters: 1200,
    etaSeconds: 300,
    status: "OFFERED",
    problemType: "FLAT_TYRE",
    vehicleClass: "CITADINE",
    price: { totalMinor: 4500, currency: "DZD", distanceMeters: 1000, capApplied: false },
    referencePriceMinor: 4500,
    range: {
      minMinor: 100,
      maxMinor: 1_000_000_000,
      minDzd: 1,
      maxDzd: 10_000_000,
      serviceType: "TYRE_CHANGE",
      enforced: false,
    },
    unusualPriceAboveMinor: 13_500,
    proposal: null,
    marketAverage: null,
    pickup: { lat: 36.753, lng: 3.059 },
    destination: null,
    ...overrides,
  };
}

const NOON = Date.UTC(2026, 10, 17, 12, 0, 0);

/** The api client's own error shape, for the assertions below. */
function apiError(status: number, code: string): unknown {
  return Object.assign(new Error("the API refused"), { status, code });
}

describe("an open offer", () => {
  it("counts down from the server's own deadline", () => {
    const entry = openOffer(offer(), NOON);

    // Five minutes, as the server wrote it.
    expect(entry.remainingMs).toBe(5 * 60 * 1000);
    expect(entry.expired).toBe(false);
    expect(countdownLabel(entry.remainingMs)).toBe("5:00");
  });

  it("shows expired the moment the deadline has passed, and never a negative number", () => {
    const late = openOffer(offer(), Date.UTC(2026, 10, 17, 12, 9, 0));

    expect(late.expired).toBe(true);
    expect(late.remainingMs).toBe(0);
    expect(countdownLabel(late.remainingMs)).toBe("0:00");
  });

  it("treats an offer whose deadline has passed as expired, because accept would be refused", () => {
    // A request sent at the deadline is a request the server has already closed: refusing it here
    // saves the provider a 409 and saves the platform a race. Two seconds LEFT is still time, and the
    // rule says exactly that — expiry is a passed deadline, not a close one.
    const nearly = openOffer(offer(), Date.UTC(2026, 10, 17, 12, 5, 1));

    expect(nearly.expired).toBe(true);
  });

  it("keeps an expired proposal out of the waiting card, and an accepted row out of the list", () => {
    const now = NOON;
    const waiting = offer({
      offerId: "waiting",
      status: "PROPOSED",
      proposal: {
        proposalId: "proposal-1",
        priceMinor: 5000,
        priceSource: "PROPOSAL",
        expiresAt: new Date(NOON + 60_000).toISOString(),
      },
      expiresAt: new Date(NOON + 60_000).toISOString(),
    });
    const closed = offer({
      offerId: "closed",
      status: "PROPOSED",
      expiresAt: new Date(NOON - 1_000).toISOString(),
    });
    // The app builds this one for the job screen; it must never be offered back as answerable.
    const held = offer({ offerId: "held", status: "ACCEPTED" });

    const answerable_ = answerable([waiting, closed, held], now);

    expect(answerable_.map((entry) => entry.offer.offerId)).toEqual(["waiting"]);
  });

  it("answers the first of the server's own ordering, and never re-sorts", () => {
    // The API orders nearest first (`ORDER BY o.distance_m NULLS LAST, o.rank`); a client that
    // re-sorted would be deciding who gets dispatched.
    const near = offer({ offerId: "near", distanceMeters: 400 });
    const far = offer({ offerId: "far", distanceMeters: 9000 });

    expect(firstAnswerable([near, far], NOON)?.offer.offerId).toBe("near");
    // A list in the other order answers the same offer, because the choice is the FIRST.
    expect(firstAnswerable([far, near], NOON)?.offer.offerId).toBe("far");
  });

  it("carries the frozen price, and never computes one", () => {
    // The client never sends a price (AGENTS.md §6, ADR-0010), and it never derives one either: the
    // number on the button is the snapshot the server stored with the request.
    expect(offerPrice(offer())).toEqual({
      totalMinor: 4500,
      currency: "DZD",
      distanceMeters: 1000,
      capApplied: false,
    });
  });

  it("formats a countdown as whole seconds, rounding up so a provider is never shown early", () => {
    expect(countdownLabel(59_400)).toBe("1:00");
    expect(countdownLabel(61_000)).toBe("1:01");
    expect(countdownLabel(0)).toBe("0:00");
    expect(countdownLabel(-500)).toBe("0:00");
  });
});
describe("a lost race", () => {
  it("is a 409 whose code says so, and nothing else", () => {
    expect(isLostRace(apiError(409, "offer_already_taken"))).toBe(true);
    // The shape the client ACTUALLY throws: ApiError keeps the code inside the problem document.
    // Reading a top-level `.code` answered false for every real lost race, so the screen said
    // "something went wrong" to the half of a race that had just lost it.
    expect(
      isLostRace(
        new ApiError({
          type: "about:blank",
          title: "Offer already taken",
          status: 409,
          code: "offer_already_taken",
          detail: "another provider accepted this offer",
          requestId: "req-1",
        }),
      ),
    ).toBe(true);
    // A network failure is the ORDINARY kind of failure, and must not be reported as a lost race:
    // a driver with no signal has not lost a job, they cannot see one.
    expect(isLostRace(apiError(0, "unknown"))).toBe(false);
    expect(isLostRace(new Error("offline"))).toBe(false);
    expect(isLostRace(null)).toBe(false);
    expect(isLostRace("nope")).toBe(false);
  });
});
