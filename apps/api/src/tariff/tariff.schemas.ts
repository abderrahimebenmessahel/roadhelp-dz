/**
 * The tariff module's boundary schemas (Zod).
 *
 * AGENTS.md §2.7 and docs/API-DESIGN.md §1: every boundary validates input with a Zod schema, and
 * unknown fields are REJECTED, not stripped. `.strict()` is that rule.
 *
 * Why Zod here and not `class-validator` at the parameter (which is what this route used to do): a
 * `ValidationPipe` passed to `@Query()` validates the fields the DTO declares but does not reject
 * unknown ones on a GET query, so a client could add `localHour` to the query and be ignored — which
 * is exactly the price-determining input ADR-0010 forbids. The unit test proved the contract; only
 * running the real route proved the gap. So the boundary is now explicit and testable.
 *
 * `localHour` is deliberately ABSENT. The night surcharge's hour is derived from the injected clock
 * on the server, because a price-determining input must not be under the caller's control: a client
 * that omits it at 02:00 is quoted 20% below the tariff, and that number is frozen into the immutable
 * snapshot at confirmation.
 */

import { z } from "zod";
import { ValidationError, VEHICLE_CLASSES } from "@roadhelp/shared";

/** Bounded so a single request cannot ask the engine for an absurd computation. */
export const MAX_DISTANCE_METERS = 1_000_000;

/**
 * An empty string is not a zero.
 *
 * `z.coerce.number()` turns `""` into `0`, which would make `?distanceMeters=` a valid query for a
 * zero-kilometre journey priced at the minimum fare — a silently wrong price for a malformed request.
 * The preprocess turns an empty (or whitespace-only) string into `undefined`, which the required check
 * then rejects.
 */
function rejectEmptyString(value: unknown): unknown {
  if (typeof value === "string" && value.trim().length === 0) return undefined;
  return value;
}

export const tariffQuoteQuerySchema = z
  .object({
    distanceMeters: z.preprocess(
      rejectEmptyString,
      z.coerce
        .number({ invalid_type_error: "distanceMeters must be a number" })
        .int("distanceMeters must be an integer")
        .min(0, "distanceMeters must be at least 0")
        .max(MAX_DISTANCE_METERS, `distanceMeters must not exceed ${String(MAX_DISTANCE_METERS)}`),
    ),
    vehicleClass: z.enum(VEHICLE_CLASSES, {
      errorMap: () => ({ message: `vehicleClass must be one of: ${VEHICLE_CLASSES.join(", ")}` }),
    }),
  })
  .strict();

/** The parsed query, with the coerced numbers the engine needs. */
export type TariffQuoteQuery = z.infer<typeof tariffQuoteQuerySchema>;

/**
 * Parse a query object, mapping Zod's issues to the repo's domain error so the global filter answers
 * with the documented `invalid_input` problem rather than a 500.
 */
export function parseTariffQuoteQuery(raw: unknown): TariffQuoteQuery {
  const result = tariffQuoteQuerySchema.safeParse(raw);
  if (result.success) return result.data;
  const detail = result.error.issues
    .map((issue) => `${issue.path.join(".") || "query"}: ${issue.message}`)
    .join("; ");
  throw new ValidationError(`the tariff quote query is invalid: ${detail}`);
}
