import { describe, expect, it } from "vitest";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { fixedClock, type Tariff } from "@roadhelp/shared";
import { TariffQuoteDto, TariffController } from "./tariff.controller.js";
import { TariffService, type TariffStore } from "./tariff.service.js";
import { DomainError } from "@roadhelp/shared";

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
  it("returns the flat PriceResult shape that openapi.yaml documents", async () => {
    const quote = await dayController.quote(
      plainToInstance(TariffQuoteDto, {
        distanceMeters: 10000,
        vehicleClass: "CITADINE",
      }),
    );
    expect(quote.total).toEqual({ amountMinor: 124500, currency: "DZD" });
    expect(quote.capApplied).toBe(false);
    expect(quote.tariffVersion).toBe(1);
    expect(quote).not.toHaveProperty("result");
  });

  it("applies the night surcharge from the CLOCK, never from the request", async () => {
    // The invariant the review found was broken: a client must not be able to suppress or claim
    // a price-determining input. Both controllers get the same query and different prices, because
    // the only difference is the clock.
    const query = plainToInstance(TariffQuoteDto, {
      distanceMeters: 10000,
      vehicleClass: "CITADINE",
    });
    const day = await dayController.quote(query);
    const night = await nightController.quote(query);
    expect(day.surcharges).toEqual([]);
    expect(night.surcharges.map((surcharge) => surcharge.code)).toEqual(["NIGHT"]);
    expect(night.total.amountMinor).toBe(149400);
  });
});

describe("query strings arrive as strings and must be coerced before validation", () => {
  // Regression: the running container answered 400 for a valid quote with
  // "distanceMeters must be an integer number", because HTTP query parameters are strings.
  it("coerces a string distance and returns the same price as the number form", async () => {
    const fromString = await dayController.quote(
      plainToInstance(TariffQuoteDto, {
        distanceMeters: "10000",
        vehicleClass: "CITADINE",
      }),
    );
    const fromNumber = await dayController.quote(
      plainToInstance(TariffQuoteDto, {
        distanceMeters: 10000,
        vehicleClass: "CITADINE",
      }),
    );
    expect(fromString).toEqual(fromNumber);
    expect(fromString.total.amountMinor).toBe(124500);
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

  it("rejects a localHour, which is no longer a client input", async () => {
    // The night surcharge's hour is derived from the server's clock, so a request carrying one is a
    // request carrying a price-determining input, and it is refused.
    await expect(
      validateQuery({ distanceMeters: 10000, vehicleClass: "CITADINE", localHour: 2 }),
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

  it("accepts a valid query", async () => {
    const dto = await validateQuery({ distanceMeters: 10000, vehicleClass: "CITADINE" });
    expect(dto.vehicleClass).toBe("CITADINE");
  });
});

describe("TariffController.rejectTamperedPrice", () => {
  it("rejects any body that carries a price", () => {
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
    expect(() => TariffController.rejectTamperedPrice({ price: undefined })).not.toThrow();
  });
});
