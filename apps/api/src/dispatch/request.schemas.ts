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

export const CreateRequestSchema = z.object({
  problemType: z.enum([...PROBLEM_TYPES]),
  vehicleClass: z.enum([...VEHICLE_CLASSES]),
  pickup: Point,
  /** True when the driver placed the pin by hand: the server must not re-derive it (migration 006). */
  pickupManual: z.boolean().default(false),
  /** A tow needs a destination; every other problem is priced as a service call. */
  destination: Point.optional(),
});

export type CreateRequestInput = z.infer<typeof CreateRequestSchema>;

export const ConfirmRequestSchema = z.object({}).strip();

export const AcceptOfferSchema = z.object({}).strip();

export const DeclineOfferSchema = z.object({
  reason: z.enum(["TOO_FAR", "BUSY", "OTHER"]),
});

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

/** Parse the idempotency key the client minted on its device, from the header. */
export function idempotencyKeyFrom(headers: Record<string, unknown>): string {
  const raw = headers["idempotency-key"] ?? headers["Idempotency-Key"];
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error(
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
