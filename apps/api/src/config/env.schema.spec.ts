import { describe, expect, it } from "vitest";
import { buildConfig, parseEmergencyNumbers } from "./env.schema.js";

const VALID: Record<string, unknown> = {
  API_PUBLIC_URL: "http://localhost:4000",

  OSRM_BASE_URL: "http://localhost:5000",
  // Required, because an application that boots with no connection string fails on the first query
  // (AGENTS.md §2.2).
  DATABASE_URL: "postgresql://roadhelp:change-me@localhost:5432/roadhelp",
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
  // The auth identity (ADR-0007). No defaults for the signing key: a hard-coded secret is banned.
  JWT_ACCESS_SECRET: "unit-test-signing-secret-not-a-real-one",
  JWT_ISSUER: "roadhelp-dz-test",
  JWT_AUDIENCE: "roadhelp-dz-test",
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

  describe("the document storage configuration", () => {
    const MINIO_ENV = {
      DOCUMENT_STORAGE: "minio",
      S3_ENDPOINT: "http://localhost:9000",
      S3_REGION: "us-east-1",
      S3_BUCKET: "roadhelp-documents",
      S3_ACCESS_KEY: "roadhelp",
      S3_SECRET_KEY: "change-me-local-only",
      S3_FORCE_PATH_STYLE: "true",
      S3_PRESIGN_TTL_SECONDS: 300,
    };

    it("defaults to the in-memory storage, because no MinIO image is reachable (KL-21)", () => {
      const config = buildConfig(VALID);
      expect(config.DOCUMENT_STORAGE).toBe("memory");
    });

    it("accepts a complete MinIO configuration", () => {
      const config = buildConfig({ ...VALID, ...MINIO_ENV });
      expect(config.DOCUMENT_STORAGE).toBe("minio");
      expect(config.S3_BUCKET).toBe("roadhelp-documents");
      expect(config.S3_PRESIGN_TTL_SECONDS).toBe(300);
    });

    it("refuses to start when minio is selected but its variables are missing", () => {
      // A configured-but-broken adapter must fail the boot, not fall back to memory (AGENTS.md §2.2).
      expect(() => buildConfig({ ...VALID, DOCUMENT_STORAGE: "minio" })).toThrow(
        /DOCUMENT_STORAGE=minio but S3_ENDPOINT/,
      );
      expect(() => buildConfig({ ...VALID, ...MINIO_ENV, S3_SECRET_KEY: "" })).toThrow(
        /S3_SECRET_KEY is not set/,
      );
    });

    it("refuses an unknown storage adapter", () => {
      expect(() => buildConfig({ ...VALID, DOCUMENT_STORAGE: "filesystem" })).toThrow(
        /Refusing to start/,
      );
    });

    it("refuses to let production default to the in-memory storage", () => {
      // Every uploaded ID document would be lost on restart, and the platform would still claim to
      // have reviewed it (docs/LEGAL-CHECKLIST.md §3).
      expect(() =>
        buildConfig({ ...VALID, NODE_ENV: "production", DOCUMENT_STORAGE: "memory" }),
      ).toThrow(/NODE_ENV=production must set DOCUMENT_STORAGE=minio/);
    });

    it("accepts production with the MinIO adapter configured and a real app origin", () => {
      // A production deployment must also NAME the origin its share links resolve at; the loopback
      // default is refused there (see the CUSTOMER_APP_URL tests).
      const config = buildConfig({
        ...VALID,
        ...MINIO_ENV,
        NODE_ENV: "production",
        OTP_DELIVERER: "email",
        CUSTOMER_APP_URL: "https://app.roadhelp.dz",
      });
      expect(config.DOCUMENT_STORAGE).toBe("minio");
    });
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

describe("auth configuration (ADR-0007)", () => {
  it("requires the JWT signing key, issuer and audience, with no hard-coded default", () => {
    // A missing signing key must fail the boot; a default secret would be a hidden backdoor.
    expect(() => buildConfig({ ...VALID, JWT_ACCESS_SECRET: undefined })).toThrow(
      /JWT_ACCESS_SECRET/,
    );
    expect(() => buildConfig({ ...VALID, JWT_ISSUER: "" })).toThrow(/JWT_ISSUER/);
  });

  it("defaults the documented token lifetimes and OTP limits from .env.example", () => {
    const config = buildConfig(VALID);
    expect(config.ACCESS_TOKEN_TTL_SECONDS).toBe(900);
    expect(config.REFRESH_TOKEN_TTL_DAYS).toBe(30);
    expect(config.TOKEN_VERSION).toBe(1);
    expect(config.OTP_TTL_SECONDS).toBe(600);
    expect(config.OTP_MAX_ATTEMPTS).toBe(5);
    expect(config.OTP_MAX_PER_NUMBER_PER_15MIN).toBe(3);
    expect(config.OTP_MAX_PER_IP_PER_HOUR).toBe(20);
  });

  it("treats an empty REDIS_URL as not configured, but refuses an empty DATABASE_URL", () => {
    // REDIS_URL may be absent: the app should then fail loudly on the code path that needs it, which
    // is what IntegrationNotConfiguredError is for. DATABASE_URL may not: every feature module reads
    // from it, so an application that boots without one fails on the first query instead of at boot.
    expect(buildConfig({ ...VALID, REDIS_URL: "" }).REDIS_URL).toBeNull();
    expect(buildConfig({ ...VALID, REDIS_URL: "redis://localhost:6379/0" }).REDIS_URL).toBe(
      "redis://localhost:6379/0",
    );
    expect(() => buildConfig({ ...VALID, DATABASE_URL: "" })).toThrow(/DATABASE_URL/);
    expect(() => buildConfig({ ...VALID, DATABASE_URL: "not-a-url" })).toThrow(/DATABASE_URL/);
  });

  it("refuses a token version or OTP attempt cap of zero", () => {
    // A zero attempt cap means no code ever verifies; a zero token version collides with a
    // missing claim and would silently accept a token minted without one.
    expect(() => buildConfig({ ...VALID, TOKEN_VERSION: 0 })).toThrow();
    expect(() => buildConfig({ ...VALID, OTP_MAX_ATTEMPTS: 0 })).toThrow();
    expect(() => buildConfig({ ...VALID, OTP_TTL_SECONDS: -1 })).toThrow();
  });
});

describe("CUSTOMER_APP_URL — where a share link resolves", () => {
  it("defaults to the dev server, so an existing .env keeps booting", () => {
    expect(buildConfig(VALID).CUSTOMER_APP_URL).toBe("http://localhost:5173");
  });

  it("is reduced to its origin, so a stray path cannot leak into a minted link", () => {
    const env = buildConfig({
      ...VALID,
      CUSTOMER_APP_URL: "https://app.roadhelp.dz/some/page?x=1#y",
    });
    expect(env.CUSTOMER_APP_URL).toBe("https://app.roadhelp.dz");
  });

  it("refuses the public .env.example JWT placeholder so a clone cannot boot with a known key", () => {
    expect(() =>
      buildConfig({
        ...VALID,
        JWT_ACCESS_SECRET: "replace-me-with-openssl-rand-hex-32-output",
      }),
    ).toThrow(/template value/);
  });

  it("refuses a value with no scheme, which would mint a link no browser can open", () => {
    expect(() => buildConfig({ ...VALID, CUSTOMER_APP_URL: "app.roadhelp.dz" })).toThrow(
      /CUSTOMER_APP_URL/,
    );
  });

  it("refuses a loopback origin in production, where it would silently mint dead links", () => {
    expect(() =>
      buildConfig({
        ...VALID,
        NODE_ENV: "production",
        DOCUMENT_STORAGE: "minio",
        S3_ENDPOINT: "http://minio:9000",
        S3_REGION: "us-east-1",
        S3_BUCKET: "documents",
        S3_ACCESS_KEY: "key",
        S3_SECRET_KEY: "secret",
        OTP_DELIVERER: "email",
        CUSTOMER_APP_URL: "http://localhost:5173",
      }),
    ).toThrow(/CUSTOMER_APP_URL/);
  });

  it("accepts the deployed HTTPS origin in production", () => {
    const env = buildConfig({
      ...VALID,
      NODE_ENV: "production",
      DOCUMENT_STORAGE: "minio",
      S3_ENDPOINT: "http://minio:9000",
      S3_REGION: "us-east-1",
      S3_BUCKET: "documents",
      S3_ACCESS_KEY: "key",
      S3_SECRET_KEY: "secret",
      OTP_DELIVERER: "email",
      CUSTOMER_APP_URL: "https://app.roadhelp.dz",
    });
    expect(env.CUSTOMER_APP_URL).toBe("https://app.roadhelp.dz");
  });

  it("refuses console OTP delivery in production", () => {
    expect(() =>
      buildConfig({
        ...VALID,
        NODE_ENV: "production",
        DOCUMENT_STORAGE: "minio",
        S3_ENDPOINT: "http://minio:9000",
        S3_REGION: "us-east-1",
        S3_BUCKET: "documents",
        S3_ACCESS_KEY: "key",
        S3_SECRET_KEY: "secret",
        OTP_DELIVERER: "console",
        CUSTOMER_APP_URL: "https://app.roadhelp.dz",
      }),
    ).toThrow(/must not use OTP_DELIVERER=console/);
  });
});

describe("TRUST_PROXY — whose X-Forwarded-For is believed", () => {
  it("defaults to trusting NO proxy, because the compose stack exposes the API directly", () => {
    expect(buildConfig(VALID).TRUST_PROXY).toBe(0);
  });

  it("takes the hop count an operator sets", () => {
    expect(buildConfig({ ...VALID, TRUST_PROXY: "1" }).TRUST_PROXY).toBe(1);
  });

  it("refuses a hop count that cannot be meant", () => {
    expect(() => buildConfig({ ...VALID, TRUST_PROXY: "-1" })).toThrow(/TRUST_PROXY/);
  });
});
