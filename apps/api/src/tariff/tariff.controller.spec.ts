import { describe, expect, it } from "vitest";
import { TariffController, TariffQuoteDto } from "./tariff.controller.js";
import { TariffService } from "./tariff.service.js";
import type { Env } from "../config/env.schema.js";
import { validate } from "class-validator";
import { plainToInstance } from "class-transformer";
import { DomainError } from "@roadhelp/shared";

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

const controller = new TariffController(new TariffService(ENV));

async function validateQuery(raw: Record<string, unknown>): Promise<TariffQuoteDto> {
  const instance = plainToInstance(TariffQuoteDto, raw);
  const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: true });
  if (errors.length > 0) {
    throw new DomainError(
      "invalid_input",
      errors.map((error) => Object.values(error.constraints ?? {}).join("; ")).join(" "),
    );
  }
  return instance;
}

describe("TariffController.quote", () => {
  it("returns the flat PriceResult shape that openapi.yaml documents", () => {
    const quote = controller.quote(
      plainToInstance(TariffQuoteDto, {
        distanceMeters: 10000,
        vehicleClass: "CITADINE",
      }),
    );
    expect(quote.total).toEqual({ amountMinor: 124500, currency: "DZD" });
    expect(quote.capApplied).toBe(false);
    expect(quote.tariffVersion).toBe(1);
    // The shape the API client reads: no nested `result` wrapper.
    expect(quote).not.toHaveProperty("result");
  });

  it("applies the night surcharge when the local hour falls in the window", () => {
    const quote = controller.quote(
      plainToInstance(TariffQuoteDto, {
        distanceMeters: 10000,
        vehicleClass: "CITADINE",
        localHour: 23,
      }),
    );
    expect(quote.surcharges.map((surcharge) => surcharge.code)).toEqual(["NIGHT"]);
  });
});

describe("query strings arrive as strings and must be coerced before validation", () => {
  // Regression: the running container answered 400 for a valid quote with
  // "distanceMeters must be an integer number", because HTTP query parameters are strings and
  // @IsInt() rejects them. These tests fail if the @Transform coercion is removed.
  it("coerces a string distance and returns the same price as the number form", () => {
    const fromString = controller.quote(
      plainToInstance(TariffQuoteDto, {
        distanceMeters: "10000",
        vehicleClass: "CITADINE",
      }),
    );
    const fromNumber = controller.quote(
      plainToInstance(TariffQuoteDto, {
        distanceMeters: 10000,
        vehicleClass: "CITADINE",
      }),
    );
    expect(fromString).toEqual(fromNumber);
    expect(fromString.total.amountMinor).toBe(124500);
  });

  it("coerces a string local hour and applies the night surcharge", () => {
    const quote = controller.quote(
      plainToInstance(TariffQuoteDto, {
        distanceMeters: "10000",
        vehicleClass: "CITADINE",
        localHour: "23",
      }),
    );
    expect(quote.surcharges.map((surcharge) => surcharge.code)).toEqual(["NIGHT"]);
  });

  it("validates the coerced number, so a non-numeric string is still rejected", async () => {
    await expect(
      validateQuery({ distanceMeters: "abc", vehicleClass: "CITADINE" }),
    ).rejects.toThrow(/distanceMeters/);
  });

  it("rejects an empty string rather than coercing it to zero", async () => {
    await expect(validateQuery({ distanceMeters: "", vehicleClass: "CITADINE" })).rejects.toThrow(
      /distanceMeters/,
    );
  });
});

describe("the quote contract rejects what it does not declare", () => {
  it("rejects an unknown field rather than stripping it, so a price cannot be smuggled in", async () => {
    await expect(
      validateQuery({ distanceMeters: 10000, vehicleClass: "CITADINE", price: 900000 }),
    ).rejects.toThrow(DomainError);
  });

  it("rejects an unknown vehicle class", async () => {
    await expect(validateQuery({ distanceMeters: 10000, vehicleClass: "TRACTOR" })).rejects.toThrow(
      /vehicleClass/,
    );
  });

  it("rejects a negative distance", async () => {
    await expect(validateQuery({ distanceMeters: -5, vehicleClass: "CITADINE" })).rejects.toThrow(
      /distanceMeters/,
    );
  });

  it("rejects a distance beyond any Algerian journey", async () => {
    await expect(
      validateQuery({ distanceMeters: 2_000_000, vehicleClass: "CITADINE" }),
    ).rejects.toThrow(/distanceMeters/);
  });

  it("accepts a valid query with no local hour", async () => {
    const dto = await validateQuery({ distanceMeters: 10000, vehicleClass: "CITADINE" });
    expect(dto.vehicleClass).toBe("CITADINE");
    expect(dto.localHour).toBeUndefined();
  });

  it("accepts a local hour at the window boundary", async () => {
    const dto = await validateQuery({
      distanceMeters: 1000,
      vehicleClass: "CITADINE",
      localHour: 23,
    });
    expect(dto.localHour).toBe(23);
  });

  it("rejects a local hour outside 0-23", async () => {
    await expect(
      validateQuery({ distanceMeters: 1000, vehicleClass: "CITADINE", localHour: 24 }),
    ).rejects.toThrow(/localHour/);
  });
});

describe("TariffController.rejectTamperedPrice", () => {
  it("rejects any body that carries a price, at any value", () => {
    expect(() => TariffController.rejectTamperedPrice({ price: 900000 })).toThrow(DomainError);
    expect(() => TariffController.rejectTamperedPrice({ price: 1 })).toThrow(
      /must not carry a price/,
    );
    expect(() => TariffController.rejectTamperedPrice({ price: 0 })).toThrow(DomainError);
  });

  it("allows a body with no price field", () => {
    expect(() => TariffController.rejectTamperedPrice({ distanceMeters: 1000 })).not.toThrow();
    expect(() => TariffController.rejectTamperedPrice({})).not.toThrow();
    expect(() => TariffController.rejectTamperedPrice(null)).not.toThrow();
    expect(() => TariffController.rejectTamperedPrice("no")).not.toThrow();
  });

  it("allows an explicitly-undefined price, which a JSON body cannot carry anyway", () => {
    expect(() => TariffController.rejectTamperedPrice({ price: undefined })).not.toThrow();
  });
});
