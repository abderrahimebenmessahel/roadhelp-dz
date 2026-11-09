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
  EMERGENCY_NUMBERS: z.string().min(1),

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
  OFFER_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(45),
  MAX_DISPATCH_ROUNDS: z.coerce.number().int().positive().default(5),

  RATE_LIMIT_GLOBAL_RPM: z.coerce.number().int().positive().default(600),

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
  return {
    ...env,
    EMERGENCY_NUMBERS: env.EMERGENCY_NUMBERS,
  };
}

/** Parse only the emergency-number list, for a unit test that does not need a whole environment. */
export const parseEmergencyNumbersFrom = parseEmergencyNumbers;
