/**
 * RoadHelp DZ — foundational domain types.
 *
 * RULES enforced here (see AGENTS.md §6 and docs/ADR/0010):
 *  - Money is always an integer minor-unit amount plus an explicit currency. Never a float.
 *  - Coordinates are WGS84 degrees; the database stores them as PostGIS geography(Point,4326).
 *  - Every enum here has a Postgres counterpart in docs/DATA-MODEL.md and CI asserts the lists match.
 */

import { OutOfRangeError } from "./errors.js";

/** ISO 4217 currency code. Algeria: `DZD`. */
export type Currency = "DZD" | (string & { readonly __brand?: never });

/** An amount of money. `amountMinor` must be an integer in minor units (centimes for DZD). */
export interface Money {
  readonly amountMinor: number;
  readonly currency: Currency;
}

/**
 * The price the server computed, FROZEN with the request (ADR-0010).
 *
 * A client never sends one of these — it sends coordinates and a vehicle class, and the server
 * stores what it computed (AGENTS.md §6). This is the shape the customer sees, the shape the
 * provider's earnings history adds up, and the shape the dispatch round never recomputes, so the
 * three readings of one price agree.
 *
 * `capApplied` is surfaced rather than silently clamped: a price the tariff's hard limit bounded has
 * an explanation, and a driver who cannot see it will assume they were overcharged.
 */
export interface PriceSurcharge {
  readonly code: "NIGHT" | "REMOTE";
  readonly amountMinor: number;
  readonly rateBp: number;
  readonly labelKey: string;
}

/**
 * The components of the frozen price, stored WITH it so a provider can see why it is what it is.
 *
 * This is not a second computation and not a pricing-model change: it is the breakdown the tariff
 * engine already produced (`PriceResult`) persisted beside the total it produced. A price audit can
 * then answer "base + km × trip km + surcharges, capped at X" without re-running a tariff that may
 * have since changed version.
 */
export interface PriceBreakdown {
  readonly baseFareMinor: number;
  readonly distanceFareMinor: number;
  readonly billableKm: number;
  readonly vehicleMultiplierBp: number;
  readonly subtotalMinor: number;
  readonly surcharges: readonly PriceSurcharge[];
  readonly minFareApplied: boolean;
  readonly tariffVersion: number;
}

export interface PriceSnapshot {
  readonly totalMinor: number;
  readonly currency: Currency;
  /** The CUSTOMER's trip distance (pickup → destination), not the driver's approach distance. */
  readonly distanceMeters: number;
  readonly capApplied: boolean;
  /** Present on snapshots written after 2026-12-11; absent on older rows. */
  readonly breakdown?: PriceBreakdown;
}

/** WGS84 coordinates in degrees. */
export interface GeoPoint {
  readonly lat: number;
  readonly lng: number;
}

/**
 * The problem the customer reports. `UNKNOWN` is routed through the rule-based diagnostic
 * (docs/API-DESIGN.md §3) rather than guessed.
 */
export const PROBLEM_TYPES = [
  "FLAT_TYRE",
  "BATTERY_DEAD",
  "OUT_OF_FUEL",
  "ACCIDENT",
  "ENGINE",
  "LOCKED_OUT",
  "UNKNOWN",
  "OTHER",
] as const;
export type ProblemType = (typeof PROBLEM_TYPES)[number];

/** Vehicle classes drive the tariff multiplier. */
export const VEHICLE_CLASSES = [
  "MOTORBIKE",
  "CITADINE",
  "BERLINE",
  "SUV_4X4",
  "UTILITAIRE",
  "POIDS_LOURD",
] as const;
export type VehicleClass = (typeof VEHICLE_CLASSES)[number];

/** What kind of provider can help with which problem. */
export const PROVIDER_CLASSES = [
  "TOW_TRUCK",
  "MOBILE_MECHANIC",
  "VULCANISATEUR",
  "FUEL_DELIVERY",
] as const;
export type ProviderClass = (typeof PROVIDER_CLASSES)[number];

export const PROVIDER_STATUSES = ["PENDING", "VERIFIED", "SUSPENDED", "BANNED"] as const;
export type ProviderStatus = (typeof PROVIDER_STATUSES)[number];

export const SERVICE_TYPES = [
  "TOW_TO_DESTINATION",
  "JUMP_START",
  "TYRE_CHANGE",
  "FUEL_DELIVERY",
  "MOBILE_MECHANIC_ON_SITE",
] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];

/**
 * Which provider classes can serve which problem. Used by dispatch to filter candidates.
 * A flat tyre is served by a vulcanisateur or a tow truck, never "the nearest provider".
 */
export const PROBLEM_TO_SERVICE: Readonly<Record<ProblemType, readonly ServiceType[]>> = {
  FLAT_TYRE: ["TYRE_CHANGE", "TOW_TO_DESTINATION"],
  BATTERY_DEAD: ["JUMP_START", "TOW_TO_DESTINATION"],
  OUT_OF_FUEL: ["FUEL_DELIVERY", "TOW_TO_DESTINATION"],
  ACCIDENT: ["TOW_TO_DESTINATION"],
  ENGINE: ["MOBILE_MECHANIC_ON_SITE", "TOW_TO_DESTINATION"],
  LOCKED_OUT: ["MOBILE_MECHANIC_ON_SITE"],
  UNKNOWN: ["MOBILE_MECHANIC_ON_SITE", "TOW_TO_DESTINATION"],
  OTHER: ["MOBILE_MECHANIC_ON_SITE", "TOW_TO_DESTINATION"],
};

/** On-spot services need no destination. */
export const DESTINATION_OPTIONAL_SERVICES: ReadonlySet<ServiceType> = new Set<ServiceType>([
  "JUMP_START",
  "TYRE_CHANGE",
  "FUEL_DELIVERY",
  "MOBILE_MECHANIC_ON_SITE",
  "TOW_TO_DESTINATION",
]);

/**
 * Roles that can sign in. `MODERATOR` is staff with a narrower mandate than `ADMIN`: it moderates the
 * community directory, reviews submitted documents, and resolves disputes, but cannot verify or
 * suspend a provider or change the tariff (docs/SECURITY.md §3, Phase 5's RBAC matrix).
 */
export const USER_ROLES = [
  "CUSTOMER",
  "PROVIDER",
  "ADMIN",
  "MODERATOR",
  "PARTNER",
  "SUPER_ADMIN",
] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const DIRECTORY_ENTRY_TYPES = [
  "MECHANIC",
  "VULCANISATEUR",
  "FUEL_STATION",
  "TOW_PRO",
] as const;
export type DirectoryEntryType = (typeof DIRECTORY_ENTRY_TYPES)[number];

export const DOCUMENT_TYPES = [
  "ID_CARD",
  "DRIVING_LICENCE",
  "TOWING_LICENCE",
  "VEHICLE_REGISTRATION",
  "INSURANCE",
  "TRUCK_PHOTO",
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const PARTNER_SCOPES = [
  "requests:read",
  "requests:write",
  "directory:read",
  "disputes:read",
] as const;
export type PartnerScope = (typeof PARTNER_SCOPES)[number];

/** Supported locales. Arabic is the primary language and RTL. */
export const LOCALES = ["ar", "fr"] as const;
export type Locale = (typeof LOCALES)[number];

/** Arabic and French are both RTL-neutral on Latin-script digits; only `ar` is RTL. */
export const RTL_LOCALES: ReadonlySet<Locale> = new Set<Locale>(["ar"]);

export function isRtl(locale: Locale): boolean {
  return RTL_LOCALES.has(locale);
}

/** Money helpers — integer arithmetic only, no floating point. */
export function money(amountMinor: number, currency: Currency): Money {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new OutOfRangeError(
      `Money amount must be a safe integer in minor units, received ${String(amountMinor)}`,
    );
  }
  if (amountMinor < 0) {
    throw new OutOfRangeError(`Money amount must not be negative, received ${amountMinor}`);
  }
  return { amountMinor, currency };
}

export function addMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amountMinor + b.amountMinor, a.currency);
}

export function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new Error(
      `Currency mismatch: ${String(a.currency)} cannot be added to ${String(b.currency)}`,
    );
  }
}

/** Multiply by a basis-point rate and round half up. `10000` = ×1.0 (no change). */
export function applyBasisPoints(amountMinor: number, rateBp: number): number {
  assertBasisPoints(rateBp);
  return Math.round((amountMinor * rateBp) / 10000);
}

export function assertBasisPoints(rateBp: number): void {
  if (!Number.isSafeInteger(rateBp) || rateBp < 0) {
    throw new OutOfRangeError(
      `Basis points must be a non-negative integer, received ${String(rateBp)}`,
    );
  }
}

/** Locale-independent, machine-readable error codes (docs/API-DESIGN.md §1). */
export const ERROR_CODES = [
  "invalid_input",
  "unauthenticated",
  "forbidden",
  "not_found",
  "conflict",
  "rate_limited",
  "invalid_state_transition",
  "price_cap_applied",
  "offer_expired",
  "offer_already_taken",
  // docs/API-DESIGN.md §2: a provider who has not been verified may not come online, and the client
  // is told that specifically rather than a generic "forbidden" it cannot act on.
  "provider_not_verified",
  "integration_unavailable",
  "feature_disabled",
  "legal_consent_missing",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
