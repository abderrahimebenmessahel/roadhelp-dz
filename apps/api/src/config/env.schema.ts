/**
 * Environment configuration, validated at boot (ADR-0008).
 *
 * The rule this module enforces: the application must FAIL TO START with a readable list of every
 * missing variable, rather than start with a silently broken integration (AGENTS.md §2.2).
 *
 * Everything read from `process.env` anywhere in this package goes through here, so there is exactly
 * one place to look for the app's configuration surface.
 */

import { z } from "zod";

export interface EmergencyNumber {
  readonly labelAr: string;
  readonly labelFr: string;
  readonly phone: string;
}

export function parseEmergencyNumbers(raw: string): readonly EmergencyNumber[] {
  const segments = raw
    .split(";")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);

  if (segments.length === 0) {
    throw new Error(
      "EMERGENCY_NUMBERS parsed to an empty list. A platform that cannot show 14/1055/17 is not deployable.",
    );
  }

  const entries: EmergencyNumber[] = [];
  for (const [index, segment] of segments.entries()) {
    const parts = segment.split("|").map((part) => part.trim());
    if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
      throw new Error(
        `EMERGENCY_NUMBERS entry ${index} ("${segment}") is malformed; expected "label_ar|label_fr|number".`,
      );
    }
    const [labelAr, labelFr, phone] = parts as [string, string, string];
    entries.push({ labelAr, labelFr, phone });
  }
  return entries;
}

/** The environment schema. `z.string().min(1)` is what fails the boot loudly. */
export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  API_PUBLIC_URL: z.string().min(1),
  /**
   * Where the customer PWA is served, so `POST /requests/{id}/share` mints a link a recipient can
   * actually OPEN.
   *
   * The minted URL is `${CUSTOMER_APP_URL}/trips/{token}` and the PWA reads the token from its own
   * path, fetching the JSON from this API. A share URL that pointed at `API_PUBLIC_URL` would hand a
   * recipient a page of JSON with no way to follow the trip, which is the bug this replaces: the link
   * must resolve in a browser a family member waiting at home is holding.
   *
   * Validated as an absolute URL, then reduced to its ORIGIN: a configured path, query or fragment
   * would end up inside a share link that is appended to, and a value without a scheme (`app.roadhelp
   * .dz`) would mint a link no browser can open. `assertCustomerAppUrl` refuses a loopback or
   * non-HTTPS origin in production, where a defaulted value would silently mint dead links.
   */
  CUSTOMER_APP_URL: z
    .string()
    .url("CUSTOMER_APP_URL must be an absolute URL, for example https://app.roadhelp.dz")
    .transform((value) => new URL(value).origin)
    .default("http://localhost:5173"),
  /**
   * How many reverse-proxy hops in front of this API may be trusted for `X-Forwarded-For`.
   *
   * 0 — the default — means NONE: the compose stack publishes the API directly on loopback, and a
   * direct client must not be able to choose its own `req.ip` by sending a forged header, because
   * the public trip route's 60/minute budget is keyed per address. A deployment behind one nginx
   * sets 1; a second proxy makes it 2. Express's own rule, made explicit here instead of hard-coded.
   */
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
  DEFAULT_LOCALE: z.enum(["ar", "fr"]).default("ar"),
  // The catalogue ships two locales; a deployment adding a third must extend this and packages/shared.
  SUPPORTED_LOCALES: z
    .string()
    .default("ar,fr")
    .transform((value) => value.split(",").map((locale) => locale.trim()))
    .pipe(
      z
        .array(z.enum(["ar", "fr"]))
        .refine(
          (locales) => locales.includes("ar"),
          "Arabic must be supported; it is the primary language",
        ),
    ),
  // Parsed into the shape every consumer reads: `parseEmergencyNumbers` fails the boot on a
  // malformed list, so a deployment with a wrong emergency number never starts rather than serving
  // it (AGENTS.md §6).
  EMERGENCY_NUMBERS: z
    .string()
    .min(1)
    .transform((raw) => parseEmergencyNumbers(raw)),

  // Seed tariff (replaced by the PostGIS-backed store in Phase 1 — docs/ARCHITECTURE.md §Tariff).
  SEED_CURRENCY: z.enum(["DZD"]).default("DZD"),
  SEED_TARIFF_NAME: z.string().min(1).default("Base 2026"),
  SEED_BASE_FARE_MINOR: z.coerce.number().int().nonnegative(),
  SEED_PER_KM_MINOR: z.coerce.number().int().nonnegative(),
  SEED_MIN_FARE_MINOR: z.coerce.number().int().nonnegative(),
  SEED_MAX_FARE_MINOR: z.coerce.number().int().positive(),
  SEED_CANCEL_FEE_MINOR: z.coerce.number().int().nonnegative(),
  SEED_GRACE_WINDOW_SECONDS: z.coerce.number().int().positive(),
  SEED_NIGHT_SURCHARGE_BP: z.coerce.number().int().nonnegative(),
  SEED_REMOTE_SURCHARGE_BP: z.coerce.number().int().nonnegative(),
  SEED_REMOTE_THRESHOLD_KM: z.coerce.number().int().nonnegative().default(40),

  // Dispatch defaults (Phase 2 wires the engine; these are the values the engine will read).
  OFFER_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(60),
  /** How many nearest eligible providers are offered one request at once (ADR-0017 default 5). */
  OFFER_BATCH_SIZE: z.coerce.number().int().positive().default(5),
  /** How long a driver's proposal stays active while the customer decides (ADR-0017 default 60). */
  PROPOSAL_TTL_SECONDS: z.coerce.number().int().positive().default(60),
  /**
   * Technical sanity ceiling for one driver proposal, in whole dinars (ADR-0018).
   * 10,000,000 DZD is not a pricing policy; it only rejects malformed or forged values. The upper
   * bound keeps `priceDzd * 100` inside PostgreSQL's int4 price column.
   */
  PROPOSAL_MAX_DZD: z.coerce.number().int().positive().max(21_474_836).default(10_000_000),
  /** Show the customer a high-price warning above this multiple of the average or reference. */
  PROPOSAL_HIGH_PRICE_MULTIPLE: z.coerce.number().positive().max(100).default(2),
  /** Ask the provider to confirm a price above this multiple of the reference. */
  PROPOSAL_UNUSUAL_MULTIPLE: z.coerce.number().positive().max(100).default(3),
  /**
   * How close the provider's reported position must be for an AUTOMATIC arrival.
   *
   * 150 m is wider than the client's own 75 m trigger on purpose: GPS noise between the app's check
   * and the write must not refuse an arrival the driver legitimately reached.
   */
  ARRIVAL_RADIUS_METERS: z.coerce.number().int().positive().default(150),
  /** The manual "وصلت" fallback for poor GPS, wider and audited (docs/DECISIONS in ASSUMPTIONS). */
  ARRIVAL_MANUAL_RADIUS_METERS: z.coerce.number().int().positive().default(500),
  MAX_DISPATCH_ROUNDS: z.coerce.number().int().positive().default(5),

  RATE_LIMIT_GLOBAL_RPM: z.coerce.number().int().positive().default(600),

  // The web origins allowed to talk to this deployment, for both the REST API and the socket gateway
  // (apps/api/src/config/cors.ts is the single definition; a deployment adds its own here). The local
  // dev apps are always allowed, so `docker compose up` needs nothing extra.
  CORS_ORIGINS: z.string().default(""),

  // ── Authentication (ADR-0007: OTP login, short-lived JWTs, rotating refresh tokens) ───────────
  // The signing key is env-only and rotatable: a compromise is handled by bumping TOKEN_VERSION,
  // which invalidates every issued access token at once (docs/SECURITY.md §3, Elevation of
  // privilege). It has no default on purpose — a hard-coded secret is banned (AGENTS.md §2.2).
  // A one-character HS256 key signs tokens an attacker forges offline in seconds. The secret is the
  // single value whose leak is "catastrophic" (docs/SECURITY.md §3-E), so it is length-checked here
  // and rotatable via TOKEN_VERSION rather than being any non-empty string.
  JWT_ACCESS_SECRET: z
    .string()
    .min(
      32,
      "JWT_ACCESS_SECRET must be at least 32 characters; a short HS256 key is forgeable offline",
    )
    .refine(
      (secret) =>
        !/dev-access-secret-change-me|change-me|CHANGE_ME|replace-me|openssl-rand|template/i.test(
          secret,
        ),
      "JWT_ACCESS_SECRET is still a template value: a signing key that ships in `.env.example` is a " +
        "key an attacker has, so the boot refuses it. Set it from a secret manager or a generated " +
        "value (`openssl rand -hex 32`).",
    ),
  JWT_ISSUER: z.string().min(1),
  JWT_AUDIENCE: z.string().min(1),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  TOKEN_VERSION: z.coerce.number().int().positive().default(1),
  OTP_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  // The two OTP rate limits from docs/API-DESIGN.md §2, configurable per deployment
  // (docs/SECURITY.md §5: "limits are configurable").
  OTP_MAX_PER_NUMBER_PER_15MIN: z.coerce.number().int().positive().default(3),
  OTP_MAX_PER_IP_PER_HOUR: z.coerce.number().int().positive().default(20),
  // Empty means "not configured". The auth module then fails loudly with
  // IntegrationNotConfiguredError rather than allowing unlimited OTPs (AGENTS.md §2.2,
  // docs/SECURITY.md §3, Denial of service: the rate-limited path must never silently degrade).
  REDIS_URL: z
    .string()
    .default("")
    .transform((value) => (value.length === 0 ? null : value)),
  // The identity tables live in the primary database; the same variable the migration CLI uses.
  //
  // Required, never nullable-with-a-default: an application that boots with no connection string and
  // then fails on the first query is the "silently broken integration" AGENTS.md §2.2 bans. A missing
  // value must stop the boot with its name in the message.
  DATABASE_URL: z.string().url("DATABASE_URL must be a postgresql:// connection string"),

  // How a login code reaches a user. `console` prints it, which is right in development and a
  // security hole in production. `buildConfig` refuses console delivery at boot when
  // NODE_ENV=production, and `ConsoleOtpDelivery.deliver` keeps a second point-of-use guard.
  OTP_DELIVERER: z.enum(["console", "sms-generic-http", "email"]).default("console"),

  // ── Routing (ADR-0011): self-hosted OSRM only, never the public demo server ───────────────
  OSRM_BASE_URL: z.string().url("OSRM_BASE_URL must be a URL, e.g. http://osrm:5000"),
  OSRM_TIMEOUT_MS: z.coerce.number().int().positive().default(2500),
  OSRM_MAX_RETRIES: z.coerce.number().int().positive().default(2),
  OSRM_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(86400),
  // ── Provider document storage (docs/ADR/0008, docs/KNOWN-LIMITS.md KL-21) ─────────────────────
  // `memory` is the in-memory recorder (the integration tests, and a developer machine that cannot
  // pull the MinIO image — KL-21); `minio` is the real object store. A production deployment MUST say
  // `minio` explicitly, because defaulting to memory there would silently lose every uploaded ID
  // document on restart — the exact quiet wrongness AGENTS.md §2.2 bans.
  DOCUMENT_STORAGE: z.enum(["memory", "minio"]).default("memory"),
  S3_ENDPOINT: z.string().default(""),
  S3_REGION: z.string().default(""),
  S3_BUCKET: z.string().default(""),
  S3_ACCESS_KEY: z.string().default(""),
  S3_SECRET_KEY: z.string().default(""),
  // A string enum rather than a boolean on purpose: `z.coerce.boolean()` turns "false" into true,
  // and an unexpected value here must fail the boot rather than be guessed.
  S3_FORCE_PATH_STYLE: z.enum(["true", "false"]).default("true"),
  // Signed-URL lifetime for provider documents (docs/SECURITY.md §5: 5 minutes).
  S3_PRESIGN_TTL_SECONDS: z.coerce.number().int().positive().default(300),

  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  // Optional: when empty, error reporting stays disabled rather than pointing at a made-up endpoint.
  SENTRY_DSN: z
    .string()
    .default("")
    .transform((value) => (value.length === 0 ? null : value)),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Build the typed config from a raw record. Throws with every problem listed at once, so a fresh
 * clone does not become a one-typo-per-boot guessing game.
 */
export function buildConfig(raw: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => {
      const path = issue.path.join(".") || "<root>";
      return `  - ${path}: ${issue.message}`;
    });
    throw new Error(
      `Refusing to start: the environment is invalid (${String(parsed.error.issues.length)} problem(s)).\n${problems.join("\n")}`,
    );
  }
  const env = parsed.data;
  // Cross-field rules that are not expressible in a single Zod branch, kept here so there is one
  // place that decides "this configuration is deployable" (the same discipline the per-field schema
  // follows).
  assertStorageConfiguration(env);
  assertCustomerAppUrl(env);
  assertOtpDelivery(env);
  return {
    ...env,
    EMERGENCY_NUMBERS: env.EMERGENCY_NUMBERS,
  };
}

/** The variables the MinIO adapter needs, in the order a failure should list them. */
const S3_VARIABLES = [
  "S3_ENDPOINT",
  "S3_REGION",
  "S3_BUCKET",
  "S3_ACCESS_KEY",
  "S3_SECRET_KEY",
] as const;

/**
 * The document-storage configuration must be complete, and production must not default to memory.
 *
 * A selected adapter that is missing its variables is a deployment error, not a default to invent
 * (docs/ADR/0008); a production deployment that silently stored ID documents in RAM would lose them
 * on restart and then claim to have reviewed them (docs/LEGAL-CHECKLIST.md §3).
 */
function assertStorageConfiguration(env: Env): void {
  if (env.DOCUMENT_STORAGE === "minio") {
    const missing = S3_VARIABLES.filter((name) => env[name].trim().length === 0);
    if (missing.length > 0) {
      throw new Error(
        `Refusing to start: DOCUMENT_STORAGE=minio but ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not set. ` +
          "A configured-but-unreachable storage adapter must fail the boot, not fall back (AGENTS.md §2.2).",
      );
    }
  }
  if (env.NODE_ENV === "production" && env.DOCUMENT_STORAGE !== "minio") {
    throw new Error(
      "Refusing to start: NODE_ENV=production must set DOCUMENT_STORAGE=minio. " +
        "The in-memory storage loses every uploaded document on restart (docs/KNOWN-LIMITS.md KL-21).",
    );
  }
}

/** Console OTP delivery prints live login codes, so production must never boot with it. */
function assertOtpDelivery(env: Env): void {
  if (env.NODE_ENV === "production" && env.OTP_DELIVERER === "console") {
    throw new Error(
      "Refusing to start: NODE_ENV=production must not use OTP_DELIVERER=console. " +
        "A production deployment prints every live login code to its logs; configure SMS or email delivery.",
    );
  }
}

/** Parse only the emergency-number list, for a unit test that does not need a whole environment. */
export const parseEmergencyNumbersFrom = parseEmergencyNumbers;

/**
 * A production deployment must mint share links at its real, HTTPS origin.
 *
 * The failure this prevents is silent: a forgotten CUSTOMER_APP_URL defaults to loopback, the share
 * route happily mints `http://localhost:5173/trips/...`, and the customer sends their family a link
 * that resolves on nobody's phone. Loopback and plain HTTP are refused at boot instead; development
 * and test may use either.
 */
function assertCustomerAppUrl(env: Env): void {
  if (env.NODE_ENV !== "production") return;
  const url = new URL(env.CUSTOMER_APP_URL);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" || loopback) {
    throw new Error(
      `Refusing to start: CUSTOMER_APP_URL is "${env.CUSTOMER_APP_URL}" in production. ` +
        "Share links hand this origin to customers and the family members they forward them to; it must be the deployed app's HTTPS origin.",
    );
  }
}
