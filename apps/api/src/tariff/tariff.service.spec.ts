import { describe, expect, it } from "vitest";
import { computePrice, fixedClock, type Tariff } from "@roadhelp/shared";
import { TariffService, type TariffStore } from "./tariff.service.js";

/** The seed tariff, now supplied by a store rather than the environment. */
function seedTariff(): Tariff {
  return {
    id: "seed-tariff",
    name: "Tarif de base 2026",
    version: 1,
    currency: "DZD",
    baseFareMinor: 120000,
    perKmFareMinor: 450,
    minFareMinor: 80000,
    maxFareMinor: 800000,
    cancelFeeMinor: 30000,
    graceWindowSeconds: 120,
    nightSurchargeBp: 2000, // +20%
    remoteSurchargeBp: 1500, // +15%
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

/** A store that always returns the seed tariff, so a test is about the service, not the database. */
function storeWith(tariff: Tariff): TariffStore {
  // A promise, because the port is async; no await, because there is nothing to wait for.
  return { active: (): Promise<Tariff> => Promise.resolve(tariff) };
}

/**
 * Clocks at specific LOCAL Algerian hours.
 *
 * The base instant is 08:00 UTC, so each offset below is (target local hour - 8) hours in UTC, because
 * Algeria is UTC+1 year-round. Spelling that out matters: an offset chosen by guessing "noon" put the
 * "night" clock at 07:00 local, and the test then passed while proving nothing.
 */
const BASE_UTC = 1_800_000_000; // 08:00 UTC
const DAY_CLOCK = fixedClock(BASE_UTC + 4 * 3600); // 12:00 local, outside 22-06
const NIGHT_CLOCK = fixedClock(BASE_UTC + 14 * 3600); // 23:00 local, inside 22-06
const WINDOW_EDGE_CLOCK = fixedClock(BASE_UTC + 21 * 3600); // 06:00 local, exactly at the close

describe("TariffService", () => {
  it("returns the store's tariff so an admin route can show what a quote would be", async () => {
    const service = new TariffService(storeWith(seedTariff()), DAY_CLOCK);
    const tariff = await service.activeTariff();
    expect(tariff.baseFareMinor).toBe(120000);
    expect(tariff.maxFareMinor).toBe(800000);
  });

  it("computes the documented base + distance fare in daytime", async () => {
    const service = new TariffService(storeWith(seedTariff()), DAY_CLOCK);
    const quote = await service.compute({ distanceMeters: 10_000, vehicleClass: "CITADINE" });
    // 1200 + (4.50 x 10) = 1245 DZD
    expect(quote.total).toEqual({ amountMinor: 124500, currency: "DZD" });
    expect(quote.result.subtotalMinor).toBe(124500);
    expect(quote.result.surcharges).toEqual([]);
  });

  it("applies the night surcharge when the CLOCK says it is night, not the caller", async () => {
    const night = new TariffService(storeWith(seedTariff()), NIGHT_CLOCK);
    const day = new TariffService(storeWith(seedTariff()), DAY_CLOCK);

    const nightQuote = await night.compute({ distanceMeters: 10_000, vehicleClass: "CITADINE" });
    const dayQuote = await day.compute({ distanceMeters: 10_000, vehicleClass: "CITADINE" });

    expect(nightQuote.result.surcharges.map((s) => s.code)).toEqual(["NIGHT"]);
    expect(nightQuote.total.amountMinor).toBe(149400); // 1245 x 1.2
    expect(dayQuote.result.surcharges).toEqual([]);
    expect(dayQuote.total.amountMinor).toBe(124500);
  });

  it("stops applying the night surcharge exactly at the window's close", async () => {
    const edge = new TariffService(storeWith(seedTariff()), WINDOW_EDGE_CLOCK);
    const quote = await edge.compute({ distanceMeters: 10_000, vehicleClass: "CITADINE" });
    // 06:00 local is outside 22-06, so no surcharge.
    expect(quote.result.surcharges).toEqual([]);
  });

  it("delegates the arithmetic to the shared engine rather than reimplementing it", async () => {
    const service = new TariffService(storeWith(seedTariff()), DAY_CLOCK);
    const quote = await service.compute({ distanceMeters: 10_000, vehicleClass: "CITADINE" });
    const expected = computePrice(seedTariff(), {
      distanceMeters: 10_000,
      vehicleClass: "CITADINE",
      atUnixSeconds: DAY_CLOCK.unixSeconds(),
      localHour: 12,
    });
    expect(quote.total.amountMinor).toBe(expected.total.amountMinor);
    expect(quote.result.subtotalMinor).toBe(expected.subtotalMinor);
  });

  it("never returns a price above the hard cap, and says so when it applied", async () => {
    const service = new TariffService(storeWith(seedTariff()), DAY_CLOCK);
    const quote = await service.compute({
      distanceMeters: 1_000_000,
      vehicleClass: "POIDS_LOURD",
    });
    expect(quote.result.capApplied).toBe(true);
    expect(quote.total.amountMinor).toBe(800000);
  });

  it("rejects a negative distance before reaching the engine", async () => {
    const service = new TariffService(storeWith(seedTariff()), DAY_CLOCK);
    await expect(service.compute({ distanceMeters: -1, vehicleClass: "CITADINE" })).rejects.toThrow(
      /non-negative/,
    );
  });

  it("rejects a distance far beyond any Algerian journey", async () => {
    const service = new TariffService(storeWith(seedTariff()), DAY_CLOCK);
    await expect(
      service.compute({ distanceMeters: 1_000_001, vehicleClass: "CITADINE" }),
    ).rejects.toThrow(/1 000/);
  });

  it("fails loudly when the store hands back a tariff with no multipliers", async () => {
    const empty = {
      ...seedTariff(),
      vehicleClassMultipliersBp: {} as Tariff["vehicleClassMultipliersBp"],
    };
    const service = new TariffService(storeWith(empty), DAY_CLOCK);
    await expect(
      service.compute({ distanceMeters: 1000, vehicleClass: "CITADINE" }),
    ).rejects.toThrow(/not validated|missing/);
  });

  it("keeps the shape a client reads: the flat PriceResult from the shared engine", async () => {
    const service = new TariffService(storeWith(seedTariff()), DAY_CLOCK);
    const quote = await service.compute({ distanceMeters: 10_000, vehicleClass: "CITADINE" });
    // The shape the API client reads: no nested wrapper, no timestamp the client sent.
    expect(quote.result).not.toHaveProperty("result");
    expect(quote.result.total).toEqual({ amountMinor: 124500, currency: "DZD" });
  });
});
