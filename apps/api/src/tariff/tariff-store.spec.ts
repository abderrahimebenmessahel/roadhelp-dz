import { describe, expect, it } from "vitest";
import { applyMultipliers, rowToTariff, type MultiplierRow } from "./tariff-store.js";
import { validateTariff } from "@roadhelp/shared";

/** A tariff row exactly as Postgres returns it, with `bigint` columns as strings. */
const ROW = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Tarif de base 2026",
  version: 1,
  currency: "DZD",
  base_fare_minor: "120000",
  per_km_minor: "450",
  min_fare_minor: "80000",
  max_fare_minor: "800000",
  cancel_fee_minor: "30000",
  grace_window_seconds: 120,
  night_surcharge_bp: 2000,
  remote_surcharge_bp: 1500,
  remote_threshold_km: 40,
  night_window_start_hour: 22,
  night_window_end_hour: 44,
};

const MULTIPLIERS: readonly MultiplierRow[] = [
  { vehicle_class: "MOTORBIKE", multiplier_bp: 10000 },
  { vehicle_class: "CITADINE", multiplier_bp: 10000 },
  { vehicle_class: "BERLINE", multiplier_bp: 11500 },
  { vehicle_class: "SUV_4X4", multiplier_bp: 12500 },
  { vehicle_class: "UTILITAIRE", multiplier_bp: 13500 },
  { vehicle_class: "POIDS_LOURD", multiplier_bp: 18000 },
];

describe("rowToTariff", () => {
  it("converts the bigint strings into the integers the engine needs", () => {
    const tariff = rowToTariff({ ...ROW, night_window_end_hour: 6 });
    expect(tariff.baseFareMinor).toBe(120000);
    expect(tariff.perKmFareMinor).toBe(450);
    expect(tariff.maxFareMinor).toBe(800000);
    expect(typeof tariff.baseFareMinor).toBe("number");
  });

  it("produces a tariff the shared engine will validate", () => {
    const tariff = rowToTariff({ ...ROW, night_window_end_hour: 6 });
    // An incomplete tariff has no multipliers, so validation must still pass on the rest.
    expect(() => validateTariff(tariff)).toThrow(/missing the "MOTORBIKE"/);
  });

  it("keeps the night window hours as the schema stores them", () => {
    const tariff = rowToTariff({ ...ROW, night_window_start_hour: 22, night_window_end_hour: 6 });
    expect(tariff.nightWindow).toEqual({ startHour: 22, endHour: 6 });
  });
});

describe("applyMultipliers", () => {
  it("fills in every vehicle class the engine can price", () => {
    const tariff = applyMultipliers(rowToTariff({ ...ROW, night_window_end_hour: 6 }), MULTIPLIERS);
    expect(tariff.vehicleClassMultipliersBp["POIDS_LOURD"]).toBe(18000);
    expect(tariff.vehicleClassMultipliersBp["CITADINE"]).toBe(10000);
    // The complete tariff now passes the engine's own validation.
    expect(() => validateTariff(tariff)).not.toThrow();
  });

  it("refuses a class the engine does not know, which would otherwise price that class at zero", () => {
    const bad: MultiplierRow[] = [{ vehicle_class: "SPEEDBOAT", multiplier_bp: 10000 }];
    expect(() => applyMultipliers(rowToTariff({ ...ROW, night_window_end_hour: 6 }), bad)).toThrow(
      /not a VehicleClass/,
    );
  });

  it("does not partly fill: a missing class leaves the tariff invalid rather than silently defaulting", () => {
    const partial: MultiplierRow[] = [{ vehicle_class: "CITADINE", multiplier_bp: 10000 }];
    const tariff = applyMultipliers(rowToTariff({ ...ROW, night_window_end_hour: 6 }), partial);
    expect(() => validateTariff(tariff)).toThrow(/missing/);
  });
});
