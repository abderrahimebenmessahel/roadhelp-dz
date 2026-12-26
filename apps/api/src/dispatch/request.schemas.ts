/**
 * The dispatch HTTP surface's schemas.
 *
 * Zod at the boundary (AGENTS.md §2.7): a client cannot smuggle a price, a status, a tariff id or
 * another user's request id into any of these routes. The price is computed server-side from the
 * snapshot the tariff engine produces; `DispatchContext` never carries a client distance.
 */

import { z } from "zod";
import {
  ALGERIA_WILAYAS,
  PROBLEM_TYPES,
  ValidationError,
  VEHICLE_CLASSES,
  type ProblemType,
  type VehicleClass,
} from "@roadhelp/shared";

/** Algeria's extent, generous enough to catch a bad pin without trusting one. */
const ALGERIA_BOUNDS = {
  minLat: 18.9,
  maxLat: 37.2,
  minLng: -8.7,
  maxLng: 11.9,
} as const;

const Point = z.object({
  lat: z
    .number()
    .min(ALGERIA_BOUNDS.minLat, "the pickup latitude is outside Algeria")
    .max(ALGERIA_BOUNDS.maxLat, "the pickup latitude is outside Algeria"),
  lng: z
    .number()
    .min(ALGERIA_BOUNDS.minLng, "the pickup longitude is outside Algeria")
    .max(ALGERIA_BOUNDS.maxLng, "the pickup longitude is outside Algeria"),
});

export const CreateRequestSchema = z
  .object({
    problemType: z.enum([...PROBLEM_TYPES]),
    vehicleClass: z.enum([...VEHICLE_CLASSES]),
    pickup: Point,
    /** True when the driver placed the pin by hand: the server must not re-derive it (migration 006). */
    pickupManual: z.boolean().default(false),
    /** A tow needs a destination; every other problem is priced as a service call. */
    destination: Point.optional(),
  })
  // STRICT, like the tariff's query schema (docs/SECURITY.md §3-T): a field this schema does not name
  // is REJECTED, not silently stripped. `z.object` without `.strict()` discards unknown keys, which
  // reads as "the platform ignored it" while the documented contract says a client that smuggles one
  // is told no — and the difference matters the day somebody adds a `price` field: stripping it looks
  // like the platform tolerating the attempt.
  .strict();

export type CreateRequestInput = z.infer<typeof CreateRequestSchema>;

export const ConfirmRequestSchema = z.object({}).strict();

export const AcceptOfferSchema = z.object({}).strict();

/**
 * PROPOSE: any positive whole-dinar price (ADR-0018). The offer's snapshotted bounds — the
 * technical ceiling, plus optional admin-enabled limits — are enforced server-side.
 */
export const ProposalPriceSchema = z
  .object({
    priceDzd: z.number().int().positive().max(21_474_836),
  })
  .strict();

export const DeclineOfferSchema = z
  .object({
    reason: z.enum(["TOO_FAR", "BUSY", "OTHER"]),
  })
  .strict();

export const LocationSchema = z.object({
  lat: z
    .number()
    .min(ALGERIA_BOUNDS.minLat, "the position latitude is outside Algeria")
    .max(ALGERIA_BOUNDS.maxLat, "the position latitude is outside Algeria"),
  lng: z
    .number()
    .min(ALGERIA_BOUNDS.minLng, "the position longitude is outside Algeria")
    .max(ALGERIA_BOUNDS.maxLng, "the position longitude is outside Algeria"),
  accuracy: z.number().nonnegative().optional(),
  speedKph: z.number().nonnegative().max(200).optional(),
});

export type LocationInput = z.infer<typeof LocationSchema>;

export const AvailabilitySchema = z.object({
  isOnline: z.boolean(),
});

/**
 * The statuses a provider may drive a held job into.
 *
 * The vocabulary is the state machine's, not this file's: a provider walks a job they accepted
 * (packages/shared/src/request-state-machine.ts), and the only targets reachable forward from a held
 * status are listed here. A client that asks for any other status is rejected at the boundary rather
 * than being told "illegal transition" after the fact.
 *
 * CANCELLED is here because a provider who accepted and then cannot come releases the job back to
 * SEARCHING (`statusAfterProviderCancellation`, ADR-0015 re-dispatch) — the customer is never left
 * believing a provider who has in fact gone.
 */
export const PROVIDER_JOB_STATUSES = [
  "EN_ROUTE",
  "ARRIVED",
  // LOADING is here because the state machine has it (ARRIVED → LOADING → DONE, and migration 007's
  // `request_transitions` carries both rows) and because a tow truck needs a word for it: a truck
  // that has winched a car aboard is neither "arrived" nor "working on it". Its absence was found
  // building the provider app, which needs every step the machine allows — a vocabulary narrower than
  // the machine it claims to mirror is a client bug waiting to be written.
  "LOADING",
  "IN_PROGRESS",
  "DONE",
  "CANCELLED",
] as const;

export const ProviderJobStatusSchema = z.object({
  status: z.enum(PROVIDER_JOB_STATUSES),
  reason: z.string().max(500).optional(),
  /**
   * True only when the provider pressed the manual "I have arrived" button.
   *
   * The server applies a LARGER radius and writes an audit row: a manual arrival is a legitimate
   * poor-GPS path, and it is also the path someone could use to claim an arrival they did not make.
   */
  manual: z.boolean().optional(),
});

/** Parse the idempotency key the client minted on its device, from the header. */
export function idempotencyKeyFrom(headers: Record<string, unknown>): string {
  const raw = headers["idempotency-key"] ?? headers["Idempotency-Key"];
  if (typeof raw !== "string" || raw.trim().length === 0) {
    // A missing key is the CLIENT's error, not the server's: it is a 400 the client can act on,
    // not a 500 that reads as "the platform is broken" and fills the log with unhandled errors.
    throw new ValidationError(
      "an Idempotency-Key header is required: a request created without one can be duplicated by a " +
        "retry (docs/API-DESIGN.md §3, ROADMAP Phase 2)",
    );
  }
  const key = raw.trim();
  if (key.length > 200) {
    throw new Error("an Idempotency-Key may not exceed 200 characters");
  }
  return key;
}

/** The wilaya a point falls in, for the request's record and for regional reporting. */
export function wilayaFor(lat: number, lng: number): string | null {
  // The centres are approximate (region.ts), so this is a nearest-centre match and not a boundary
  // test: it labels a request for reporting, and dispatch never uses it.
  let best: { code: string; distance: number } | null = null;
  for (const wilaya of Object.values(ALGERIA_WILAYAS)) {
    const dLat = (wilaya.center.lat - lat) * 111.32;
    const dLng = (wilaya.center.lng - lng) * 111.32 * Math.cos((lat * Math.PI) / 180);
    const distance = Math.hypot(dLat, dLng);
    if (best === null || distance < best.distance) best = { code: wilaya.code, distance };
  }
  return best?.code ?? null;
}

export type { ProblemType, VehicleClass };

/**
 * Parse a create body, or throw a `ValidationError` listing every problem at once.
 *
 * The error type is `@roadhelp/shared`'s `ValidationError`, whose code the problem-details filter maps
 * to 400 `invalid_input` (docs/API-DESIGN.md §1): a boundary rejection is a client error with a stable
 * code, never a stack trace, and the message lists every issue so a client fixes them in one round
 * trip instead of one per request.
 */
function reject(error: z.ZodError): never {
  const issues = error.issues.map((issue) => ({
    path: issue.path.join(".") || "<root>",
    message: issue.message,
  }));
  throw new ValidationError(
    `the request was rejected: ${issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`,
    { issues },
  );
}

export function parseCreateRequest(raw: unknown): CreateRequestInput {
  const parsed = CreateRequestSchema.safeParse(raw);
  if (!parsed.success) reject(parsed.error);
  return parsed.data;
}

export function parseProposalPrice(raw: unknown): number {
  const parsed = ProposalPriceSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(`invalid proposal: ${parsed.error.issues[0]?.message ?? "invalid"}`, {
      issues: parsed.error.issues,
    });
  }
  return parsed.data.priceDzd;
}

export function parseDeclineOffer(raw: unknown): { reason: "TOO_FAR" | "BUSY" | "OTHER" } {
  const parsed = DeclineOfferSchema.safeParse(raw);
  if (!parsed.success) reject(parsed.error);
  return { reason: parsed.data.reason };
}

export function parseLocation(raw: unknown): LocationInput {
  const parsed = LocationSchema.safeParse(raw);
  if (!parsed.success) reject(parsed.error);
  return parsed.data;
}

export function parseAvailability(raw: unknown): { isOnline: boolean } {
  const parsed = AvailabilitySchema.safeParse(raw);
  if (!parsed.success) reject(parsed.error);
  return { isOnline: parsed.data.isOnline };
}

/** Parse the status a provider wants to move a held job into. */
export function parseProviderJobStatus(raw: unknown): {
  status: (typeof PROVIDER_JOB_STATUSES)[number];
  reason?: string | undefined;
  manual?: boolean | undefined;
} {
  const parsed = ProviderJobStatusSchema.safeParse(raw);
  if (!parsed.success) reject(parsed.error);
  return parsed.data;
}

/** A cancellation reason. The list is the contract's vocabulary, not a free-text field. */
export const CANCEL_REASONS = [
  "FOUND_OWN_SOLUTION",
  "NO_LONGER_NEEDED",
  "TOO_EXPENSIVE",
  "PROVIDER_TOO_FAR",
  "OTHER",
] as const;

export const CancelSchema = z.object({
  reason: z.enum(CANCEL_REASONS),
});

export function parseCancelReason(raw: unknown): string {
  const parsed = CancelSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(
      `the cancellation was rejected: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  return parsed.data.reason;
}

/**
 * A rating: one to five stars, and an optional written report.
 *
 * The report is capped rather than sanitised away: a customer describing what went wrong is the
 * evidence a dispute needs, and the column is text by design (docs/DATA-MODEL.md §7).
 */
export const RatingSchema = z
  .object({
    stars: z.number().int().min(1).max(5),
    report: z.string().max(2000).nullable().default(null),
  })
  .strict();

export function parseRating(raw: unknown): { stars: number; report: string | null } {
  const parsed = RatingSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(
      `the rating was rejected: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  return { stars: parsed.data.stars, report: parsed.data.report ?? null };
}

/**
 * A request id from a path, validated before it reaches SQL.
 *
 * `o.request_id = $2` is a uuid column: an unvalidated id makes PostgreSQL raise 22P02, which the
 * filter answers with a generic 500 and a logged stack — where a 400 belongs (AGENTS.md §2.7: every
 * boundary validates input). A client that cannot tell "this id is not a uuid" from "the platform
 * is broken" cannot debug its own call.
 */
const RequestIdSchema = z.string().uuid("a request id must be a uuid");

/** Parse a request id from a path parameter. Throws a ValidationError (400) on garbage. */
export function parseRequestId(raw: unknown): string {
  const parsed = RequestIdSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError("the request id in the path is not a uuid");
  }
  return parsed.data;
}
