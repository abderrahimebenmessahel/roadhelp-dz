import { describe, expect, it } from "vitest";
import { buildConfig, parseEmergencyNumbers } from "./env.schema.js";

const VALID: Record<string, unknown> = {
  API_PUBLIC_URL: "http://localhost:4000",
  EMERGENCY_NUMBERS:
    "الحماية المدنية|Protection Civile|14;الدرك الوطني|Gendarmerie Nationale|1055;الشرطة|Police Nationale|17",
  SEED_BASE_FARE_MINOR: 120000,
  SEED_PER_KM_MINOR: 450,
  SEED_MIN_FARE_MINOR: 80000,
  SEED_MAX_FARE_MINOR: 800000,
  SEED_CANCEL_FEE_MINOR: 30000,
  SEED_GRACE_WINDOW_SECONDS: 120,
  SEED_NIGHT_SURCHARGE_BP: 2000,
  SEED_REMOTE_SURCHARGE_BP: 1500,
};

describe("parseEmergencyNumbers", () => {
  it("parses the real .env.example string into labelled numbers", () => {
    const numbers = parseEmergencyNumbers(
      "الحماية المدنية|Protection Civile|14;الدرك الوطني|Gendarmerie Nationale|1055;الشرطة|Police Nationale|17;الدفاع المدني|Protection Civile|14",
    );
    expect(numbers).toHaveLength(4);
    expect(numbers[0]).toEqual({
      labelAr: "الحماية المدنية",
      labelFr: "Protection Civile",
      phone: "14",
    });
    expect(numbers.map((n) => n.phone)).toEqual(["14", "1055", "17", "14"]);
  });

  it("rejects a malformed entry rather than dropping it silently", () => {
    expect(() => parseEmergencyNumbers("Protection Civile|14")).toThrow(/malformed/);
    expect(() => parseEmergencyNumbers("label||")).toThrow(/malformed/);
  });

  it("refuses an empty list", () => {
    expect(() => parseEmergencyNumbers("")).toThrow(/empty/);
    expect(() => parseEmergencyNumbers("   ")).toThrow(/empty/);
  });
});

describe("buildConfig", () => {
  it("builds a typed config from a valid environment", () => {
    const config = buildConfig(VALID);
    expect(config.PORT).toBe(4000);
    expect(config.DEFAULT_LOCALE).toBe("ar");
    expect(config.SEED_MAX_FARE_MINOR).toBe(800000);
  });

  it("lists every missing required variable at once, not one per boot", () => {
    let message = "";
    try {
      buildConfig({ SEED_BASE_FARE_MINOR: 1000 });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("Refusing to start");
    // The variables that matter, all named.
    for (const name of [
      "API_PUBLIC_URL",
      "EMERGENCY_NUMBERS",
      "SEED_PER_KM_MINOR",
      "SEED_MIN_FARE_MINOR",
      "SEED_MAX_FARE_MINOR",
      "SEED_CANCEL_FEE_MINOR",
      "SEED_GRACE_WINDOW_SECONDS",
      "SEED_NIGHT_SURCHARGE_BP",
      "SEED_REMOTE_SURCHARGE_BP",
    ]) {
      expect(message, `the boot failure must name ${name}`).toContain(name);
    }
  });

  it("refuses a non-positive hard cap, because a cap of zero makes every job free", () => {
    expect(() => buildConfig({ ...VALID, SEED_MAX_FARE_MINOR: 0 })).toThrow(/greater than 0/);
  });

  it("refuses a negative fare component", () => {
    expect(() => buildConfig({ ...VALID, SEED_BASE_FARE_MINOR: -1 })).toThrow();
    expect(() => buildConfig({ ...VALID, SEED_PER_KM_MINOR: -1 })).toThrow();
  });

  it("requires Arabic to be among the supported locales", () => {
    expect(() => buildConfig({ ...VALID, SUPPORTED_LOCALES: "fr" })).toThrow(
      /Arabic must be supported/,
    );
  });

  it("treats an empty SENTRY_DSN as disabled rather than as a configured endpoint", () => {
    expect(buildConfig({ ...VALID, SENTRY_DSN: "" }).SENTRY_DSN).toBeNull();
    expect(buildConfig({ ...VALID, SENTRY_DSN: "https://sentry.example/1" }).SENTRY_DSN).toBe(
      "https://sentry.example/1",
    );
  });

  it("accepts a numeric string for every numeric variable", () => {
    const config = buildConfig({ ...VALID, SEED_BASE_FARE_MINOR: "120000", PORT: "4000" });
    expect(config.SEED_BASE_FARE_MINOR).toBe(120000);
    expect(config.PORT).toBe(4000);
  });

  it("rejects a port that is not a positive integer", () => {
    expect(() => buildConfig({ ...VALID, PORT: "-1" })).toThrow();
    expect(() => buildConfig({ ...VALID, PORT: "1.5" })).toThrow();
    expect(() => buildConfig({ ...VALID, PORT: "abc" })).toThrow();
  });
});
