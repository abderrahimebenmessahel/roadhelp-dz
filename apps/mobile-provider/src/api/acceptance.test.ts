/**
 * Accepting once, even when the provider taps twice.
 *
 * THE THREE CASES THAT MATTER:
 *
 *  1. success — the server's answer is returned and its status is what the app navigates with;
 *  2. a 409 where the request read succeeds — that read is holder-only, so it is the SAME job, and
 *     the result is success (the bug: this used to say "another mechanic took it");
 *  3. a 409 where the read is refused — another provider holds it, so the loss stands.
 *
 * Plus the key: one per offer, reused by a retry, forgotten on success.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AcceptedOffer, ProviderOffer, RequestDetail } from "@roadhelp/api-client";
import { apiFailure } from "../test/apiFailure";
import {
  acceptOfferIdempotently,
  forgetOfferKey,
  idempotencyKeyFor,
  type AcceptDeps,
} from "./acceptance";

const OFFER: ProviderOffer = {
  offerId: "offer-1",
  requestId: "req-1",
  rank: 0,
  expiresAt: new Date(Date.now() + 20_000).toISOString(),
  distanceMeters: 3040,
  etaSeconds: 420,
  status: "OFFERED",
  problemType: "FLAT_TYRE",
  vehicleClass: "POIDS_LOURD",
  price: { totalMinor: 218430, currency: "DZD", distanceMeters: 3040, capApplied: false },
  pickup: { lat: 36.204, lng: 5.427 },
  destination: null,
};

const ACCEPTED: AcceptedOffer = {
  requestId: "req-1",
  status: "ACCEPTED",
  pickup: { lat: 36.204, lng: 5.427 },
  destination: null,
};

function detail(status: RequestDetail["status"]): RequestDetail {
  return {
    id: "req-1",
    status,
    cancellation: {
      status,
      policy: "not_cancellable",
      feeMinor: 0,
      currency: "DZD",
      labelKey: "cancellation.notCancellable",
    },
  };
}

function deps(overrides: Partial<AcceptDeps>): AcceptDeps {
  return {
    accept: () => Promise.resolve(ACCEPTED),
    readRequest: () => Promise.reject(new Error("not the holder")),
    ...overrides,
  };
}

beforeEach(() => {
  forgetOfferKey(OFFER.offerId);
});

describe("acceptOfferIdempotently", () => {
  it("returns the server's answer and forgets the key", async () => {
    const accept = vi.fn((_offerId: string, _key: string) => Promise.resolve(ACCEPTED));

    const result = await acceptOfferIdempotently(OFFER, deps({ accept }));

    expect(result).toEqual({ ok: true, accepted: ACCEPTED, via: "accept" });
    expect(accept).toHaveBeenCalledWith("offer-1", expect.any(String));
    // A new attempt after success is a new key: the offer is closed, so nothing to reuse.
    expect(idempotencyKeyFor("offer-1")).not.toBe(accept.mock.calls[0]?.[1]);
  });

  it("treats a 409 plus a readable held request as the same job", async () => {
    // The exact phone failure: accept #2 gets 409, but the provider already holds the request.
    const accept = vi.fn(() => Promise.reject(apiFailure(409, "offer_already_taken")));
    const readRequest = vi.fn(() => Promise.resolve(detail("EN_ROUTE")));

    const result = await acceptOfferIdempotently(OFFER, deps({ accept, readRequest }));

    expect(result).toEqual({
      ok: true,
      via: "already-held",
      accepted: {
        requestId: "req-1",
        status: "EN_ROUTE",
        pickup: OFFER.pickup,
        destination: OFFER.destination,
      },
    });
    expect(readRequest).toHaveBeenCalledWith("req-1");
  });

  it("keeps a 409 as a loss when the request read is refused (another provider holds it)", async () => {
    const accept = vi.fn(() => Promise.reject(apiFailure(409, "offer_already_taken")));
    const readRequest = vi.fn(() => Promise.reject(apiFailure(403, "forbidden")));

    const result = await acceptOfferIdempotently(OFFER, deps({ accept, readRequest }));

    expect(result).toEqual({ ok: false, kind: "expired", code: "offer_already_taken" });
  });

  it("names a network failure as network", async () => {
    const accept = vi.fn(() => Promise.reject(new Error("fetch failed")));

    const result = await acceptOfferIdempotently(OFFER, deps({ accept }));

    expect(result).toEqual({ ok: false, kind: "network", code: null });
  });

  it("names a server failure as server", async () => {
    const accept = vi.fn(() => Promise.reject(apiFailure(503, "integration_unavailable")));

    const result = await acceptOfferIdempotently(OFFER, deps({ accept }));

    expect(result).toEqual({ ok: false, kind: "server", code: "integration_unavailable" });
  });

  it("reuses one key for a double tap on the same offer", () => {
    expect(idempotencyKeyFor("offer-9")).toBe(idempotencyKeyFor("offer-9"));
    expect(idempotencyKeyFor("offer-9")).not.toBe(idempotencyKeyFor("offer-10"));
  });
});
