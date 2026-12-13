/**
 * Route JSON from the wire, validated before the map sees it.
 *
 * The phone can talk to an older API (404 on the new route endpoints), and a test can hand over a body
 * with fields missing. The client types are compile-time only, so these parsers are the runtime
 * boundary: a usable route or `null`, never a half-object whose `geometry` is undefined.
 */

import { describe, expect, it } from "vitest";
import type { PriceSnapshot } from "@roadhelp/api-client";
import { parseJourneyRoute, parseOfferRoute } from "./route";

const PRICE: PriceSnapshot = {
  totalMinor: 261_100,
  currency: "DZD",
  distanceMeters: 1800,
  capApplied: false,
};

const VALID = {
  distanceMeters: 1800,
  durationSeconds: 420,
  geometry: [
    [5.41, 36.19],
    [5.411, 36.191],
  ],
  steps: [
    {
      distanceMeters: 300,
      durationSeconds: 60,
      name: "شارع الاستقلال",
      maneuver: {
        type: "turn",
        modifier: "right",
        location: { lat: 36.1905, lng: 5.41 },
      },
    },
  ],
};

describe("a journey route", () => {
  it("accepts a complete response", () => {
    const route = parseJourneyRoute(VALID);
    expect(route?.distanceMeters).toBe(1800);
    expect(route?.geometry).toHaveLength(2);
    expect(route?.steps).toHaveLength(1);
    expect(route?.steps[0]?.name).toBe("شارع الاستقلال");
  });

  it("is null for empty, one-point or malformed geometry", () => {
    expect(parseJourneyRoute({ ...VALID, geometry: [] })).toBeNull();
    expect(parseJourneyRoute({ ...VALID, geometry: [[5.41, 36.19]] })).toBeNull();
    expect(parseJourneyRoute({ ...VALID, geometry: [[5.41]] })).toBeNull();
    expect(parseJourneyRoute({ ...VALID, geometry: "nope" })).toBeNull();
    expect(parseJourneyRoute({ ...VALID, geometry: undefined })).toBeNull();
  });

  it("is null when the summary is missing or not finite", () => {
    expect(parseJourneyRoute({ ...VALID, distanceMeters: undefined })).toBeNull();
    expect(parseJourneyRoute({ ...VALID, durationSeconds: Number.NaN })).toBeNull();
    expect(parseJourneyRoute({ ...VALID, distanceMeters: -1 })).toBeNull();
    expect(parseJourneyRoute(null)).toBeNull();
  });

  it("keeps the geometry when steps are missing and drops malformed steps", () => {
    const noSteps = parseJourneyRoute({ ...VALID, steps: undefined });
    expect(noSteps?.steps).toEqual([]);
    const mixed = parseJourneyRoute({
      ...VALID,
      steps: [null, { distanceMeters: 10 }, VALID.steps[0]],
    });
    expect(mixed?.steps).toHaveLength(1);
  });
});

describe("an offer route", () => {
  const fallback = {
    offerId: "offer-1",
    pickup: { lat: 36.204, lng: 5.427 },
    destination: { lat: 36.19, lng: 5.41 },
    price: PRICE,
    expiresAt: "2026-12-13T10:00:00.000Z",
  };

  it("fills a missing pickup and destination from the offer", () => {
    const route = parseOfferRoute(
      {
        offerId: "offer-1",
        coarsened: true,
        legs: { toPickup: VALID, toDestination: null },
      },
      fallback,
    );
    expect(route?.pickup).toEqual(fallback.pickup);
    expect(route?.destination).toEqual(fallback.destination);
    expect(route?.legs.toPickup?.distanceMeters).toBe(1800);
    expect(route?.legs.toDestination).toBeNull();
    expect(route?.price).toEqual(PRICE);
  });

  it("is null when neither the response nor the offer has a pickup", () => {
    expect(
      parseOfferRoute(
        { offerId: "offer-1", legs: { toPickup: VALID } },
        { ...fallback, pickup: null },
      ),
    ).toBeNull();
  });

  it("keeps a no-destination service null", () => {
    const route = parseOfferRoute(
      { offerId: "offer-1", destination: null, legs: {} },
      { ...fallback, destination: null },
    );
    expect(route?.destination).toBeNull();
    expect(route?.legs.toPickup).toBeNull();
    expect(route?.legs.toDestination).toBeNull();
  });

  it("is null for a non-object body", () => {
    expect(parseOfferRoute(null, fallback)).toBeNull();
    expect(parseOfferRoute("oops", fallback)).toBeNull();
  });
});
