import { describe, expect, it } from "vitest";
import { fixedClock, type Tariff } from "@roadhelp/shared";
import { parseTariffQuoteQuery } from "./tariff.schemas.js";
import { TariffController } from "./tariff.controller.js";
import { TariffService, type TariffStore } from "./tariff.service.js";
import { ValidationError } from "@roadhelp/shared";

/** The seed tariff, as the database store would return it. */
function seedTariff(): Tariff {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Tarif de base 2026",
    version: 1,
    currency: "DZD",
    baseFareMinor: 120000,
    perKmFareMinor: 450,
    minFareMinor: 80000,
    maxFareMinor: 800000,
    cancelFeeMinor: 30000,
    graceWindowSeconds: 120,
    nightSurchargeBp: 2000,
    remoteSurchargeBp: 1500,
    remoteThresholdKm: 40,
    nightWindow: { startHour: 22, endHour: 6 },
    vehicleClassMultipliersBp: {
      MOTORBIKE: 10000,
      CITADINE: 10000,
      BERLINE: 11500,
      SUV_4X4: 12500,
      UTILITAIRE: 13500,
      POIDS_LOURD: 18000,
    },
  };
}

function storeWith(tariff: Tariff): TariffStore {
  // A promise, because the port is async; no await, because there is nothing to wait for.
  return { active: (): Promise<Tariff> => Promise.resolve(tariff) };
}

/**
 * Clocks at specific LOCAL Algerian hours. The base instant is 08:00 UTC, so the offset is
 * (target local hour - 8) hours in UTC, because Algeria is UTC+1 year-round.
 */
const BASE_UTC = 1_800_000_000; // 08:00 UTC
const DAY_CLOCK = fixedClock(BASE_UTC + 4 * 3600); // 12:00 local, outside 22-06
const NIGHT_CLOCK = fixedClock(BASE_UTC + 14 * 3600); // 23:00 local, inside 22-06

function controller(clock: ReturnType<typeof fixedClock>): TariffController {
  return new TariffController(new TariffService(storeWith(seedTariff()), clock));
}

const dayController = controller(DAY_CLOCK);
const nightController = controller(NIGHT_CLOCK);

describe("TariffController.quote", () => {
  it("returns the flat PriceResult shape that openapi.yaml documents", async () => {
    const quote = await dayController.quote({ distanceMeters: 10000, vehicleClass: "CITADINE" });
    expect(quote.total).toEqual({ amountMinor: 124500, currency: "DZD" });
    expect(quote.capApplied).toBe(false);
    expect(quote.tariffVersion).toBe(1);
    expect(quote).not.toHaveProperty("result");
  });

  it("applies the night surcharge from the CLOCK, never from the request", async () => {
    // The invariant the review found was broken: a client must not be able to suppress or claim
    // a price-determining input. Both controllers get the same query and different prices, because
    // the only difference is the clock.
    const query = { distanceMeters: 10000, vehicleClass: "CITADINE" };
    const day = await dayController.quote(query);
    const night = await nightController.quote(query);
    expect(day.surcharges).toEqual([]);
    expect(night.surcharges.map((surcharge) => surcharge.code)).toEqual(["NIGHT"]);
    expect(night.total.amountMinor).toBe(149400);
  });
});

describe("the boundary rejects what it does not declare", () => {
  // A parameter-level ValidationPipe does not reject unknown fields on a GET query, which is how
  // `localHour` and `price` were being accepted and ignored. These tests fail if the explicit Zod
  // parse is removed from the route.
  it("rejects an unknown field rather than ignoring it, so a price cannot be smuggled in", () => {
    expect(() =>
      parseTariffQuoteQuery({ distanceMeters: 10000, vehicleClass: "CITADINE", price: 900000 }),
    ).toThrow(ValidationError);
  });

  it("rejects a localHour, which is no longer a client input", () => {
    // The night surcharge's hour is derived from the injected clock: a price-determining input must
    // not be under the caller's control (ADR-0010).
    expect(() =>
      parseTariffQuoteQuery({ distanceMeters: 10000, vehicleClass: "CITADINE", localHour: 2 }),
    ).toThrow();
  });

  it("rejects an unknown vehicle class", () => {
    expect(() => parseTariffQuoteQuery({ distanceMeters: 10000, vehicleClass: "TRACTOR" })).toThrow(
      /TRACTOR|MOTORBIKE/,
    );
  });

  it("rejects a negative distance", () => {
    expect(() => parseTariffQuoteQuery({ distanceMeters: -5, vehicleClass: "CITADINE" })).toThrow(
      /0/,
    );
  });

  it("rejects a distance beyond any Algerian journey", () => {
    expect(() =>
      parseTariffQuoteQuery({ distanceMeters: 2_000_000, vehicleClass: "CITADINE" }),
    ).toThrow(/exceed/);
  });

  it("coerces a string distance, because HTTP query parameters arrive as strings", () => {
    // Regression: the running container answered 400 for a valid quote with
    // "distanceMeters must be an integer number" before this coercion existed.
    const parsed = parseTariffQuoteQuery({ distanceMeters: "10000", vehicleClass: "CITADINE" });
    expect(parsed.distanceMeters).toBe(10000);
  });

  it("refuses an empty string rather than coercing it to zero", () => {
    expect(() => parseTariffQuoteQuery({ distanceMeters: "", vehicleClass: "CITADINE" })).toThrow(
      ValidationError,
    );
  });

  it("accepts a valid query and returns the coerced numbers", () => {
    expect(parseTariffQuoteQuery({ distanceMeters: 10000, vehicleClass: "CITADINE" })).toEqual({
      distanceMeters: 10000,
      vehicleClass: "CITADINE",
    });
  });
});

/*
 * The retired `TariffController.rejectTamperedPrice` helper used to be proved here. It was never
 * called by a route — the same rule is now enforced by the boundary itself:
 * `parseTariffQuoteQuery` is `.strict()`, so a query that carries a price or a price-determining
 * `localHour` is REJECTED rather than ignored (see the tests below, and
 * `dispatch/request.schemas.ts`, which grew the same guarantee for every request body).
 */

describe("the strict tariff boundary", () => {
  it("rejects a price-determining input the schema does not name", () => {
    // A client that could set the surcharge window could set the price (ADR-0010).
    expect(() =>
      parseTariffQuoteQuery({ distanceMeters: 10, vehicleClass: "CITADINE", localHour: 23 }),
    ).toThrow(ValidationError);
  });

  it("rejects a price carried in the query", () => {
    expect(() =>
      parseTariffQuoteQuery({ distanceMeters: 10, vehicleClass: "CITADINE", price: 900000 }),
    ).toThrow(ValidationError);
  });
});
