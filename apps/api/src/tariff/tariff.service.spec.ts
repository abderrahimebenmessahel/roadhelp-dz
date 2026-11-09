import { describe, expect, it } from "vitest";
import { computePrice, type Tariff } from "@roadhelp/shared";
import { TariffService } from "./tariff.service.js";
import type { Env } from "../config/env.schema.js";

/** The seed environment a deployment gets from .env.example. */
const ENV = {
  SEED_TARIFF_NAME: "Base 2026",
  SEED_BASE_FARE_MINOR: 120000,
  SEED_PER_KM_MINOR: 450,
  SEED_MIN_FARE_MINOR: 80000,
  SEED_MAX_FARE_MINOR: 800000,
  SEED_CANCEL_FEE_MINOR: 30000,
  SEED_GRACE_WINDOW_SECONDS: 120,
  SEED_NIGHT_SURCHARGE_BP: 2000,
  SEED_REMOTE_SURCHARGE_BP: 1500,
  SEED_REMOTE_THRESHOLD_KM: 40,
} as unknown as Env;

const service = new TariffService(ENV);

describe("TariffService", () => {
  it("exposes the seed tariff that Phase 1 replaces with the database store", () => {
    const tariff = service.activeTariff();
    expect(tariff.baseFareMinor).toBe(120000);
    expect(tariff.maxFareMinor).toBe(800000);
    expect(tariff.currency).toBe("DZD");
  });

  it("delegates the arithmetic to the shared engine rather than reimplementing it", () => {
    const quote = service.compute({
      distanceMeters: 10_000,
      vehicleClass: "CITADINE",
      localHour: 12,
    });

    const expected = computePrice(service.activeTariff(), {
      distanceMeters: 10_000,
      vehicleClass: "CITADINE",
      atUnixSeconds: 0,
      localHour: 12,
    });

    // The only difference must be the timestamp, which is injected by the service.
    expect(quote.total.amountMinor).toBe(expected.total.amountMinor);
    expect(quote.result.subtotalMinor).toBe(expected.subtotalMinor);
  });

  it("computes the documented base + distance fare", () => {
    const { total } = service.compute({
      distanceMeters: 10_000,
      vehicleClass: "CITADINE",
      localHour: null,
    });
    // 1200 + (4.50 × 10) = 1245 DZD
    expect(total).toEqual({ amountMinor: 124500, currency: "DZD" });
  });

  it("never returns a price above the hard cap", () => {
    const { result, total } = service.compute({
      distanceMeters: 600_000,
      vehicleClass: "POIDS_LOURD",
      localHour: 23,
    });
    expect(result.capApplied).toBe(true);
    expect(total.amountMinor).toBe(800000);
  });

  it("rejects a negative distance before the engine does", () => {
    expect(() =>
      service.compute({ distanceMeters: -1, vehicleClass: "CITADINE", localHour: null }),
    ).toThrow(/non-negative/);
  });

  it("rejects a distance far beyond any Algerian journey", () => {
    expect(() =>
      service.compute({ distanceMeters: 1_000_001, vehicleClass: "CITADINE", localHour: null }),
    ).toThrow(/1 000/);
  });

  it("rejects an impossible local hour", () => {
    expect(() =>
      service.compute({ distanceMeters: 1000, vehicleClass: "CITADINE", localHour: 24 }),
    ).toThrow(/localHour/);
  });

  it("resolves the async path to the same number as the sync one", async () => {
    const input = { distanceMeters: 23_456, vehicleClass: "SUV_4X4" as const, localHour: 1 };
    const sync = service.compute(input);
    const asyncQuote = await service.computeAsync(input);
    expect(asyncQuote.total.amountMinor).toBe(sync.total.amountMinor);
  });

  it("uses the shared tariff type so a Phase 1 store is a drop-in", () => {
    const tariff: Tariff = service.activeTariff();
    expect(tariff.version).toBe(1);
    expect(Object.keys(tariff.vehicleClassMultipliersBp)).toHaveLength(6);
  });
});
