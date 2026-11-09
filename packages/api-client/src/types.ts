/**
 * Types for the RoadHelp DZ API client.
 *
 * These mirror `openapi.yaml` exactly, and `openapi-parity.spec.ts` fails if they drift. In Phase 1
 * the spec becomes generated from the NestJS decorators, so this file becomes generated too; until
 * then the parity test is what keeps the two in step.
 *
 * Money is always minor units with an explicit currency. Never a float (ADR-0010).
 */

export type Currency = "DZD";

export type VehicleClass =
  | "MOTORBIKE"
  | "CITADINE"
  | "BERLINE"
  | "SUV_4X4"
  | "UTILITAIRE"
  | "POIDS_LOURD";

export type ProblemType =
  | "FLAT_TYRE"
  | "BATTERY_DEAD"
  | "OUT_OF_FUEL"
  | "ACCIDENT"
  | "ENGINE"
  | "LOCKED_OUT"
  | "UNKNOWN"
  | "OTHER";

export type ServiceType =
  | "TOW_TO_DESTINATION"
  | "JUMP_START"
  | "TYRE_CHANGE"
  | "FUEL_DELIVERY"
  | "MOBILE_MECHANIC_ON_SITE";

export interface Money {
  readonly amountMinor: number;
  readonly currency: Currency;
}

export interface Surcharge {
  readonly code: "NIGHT" | "REMOTE";
  readonly basisMinor: number;
  readonly rateBp: number;
  readonly amountMinor: number;
  readonly labelKey: string;
}

export interface PriceResult {
  readonly tariffId: string;
  readonly tariffVersion: number;
  readonly currency: Currency;
  readonly distanceMeters: number;
  readonly billableKm: number;
  readonly baseFareMinor: number;
  readonly distanceFareMinor: number;
  readonly vehicleMultiplierBp: number;
  readonly subtotalMinor: number;
  readonly surcharges: readonly Surcharge[];
  readonly minFareApplied: boolean;
  /** True when the hard cap limited the total. Surfaced, never silently clamped. */
  readonly capApplied: boolean;
  readonly total: Money;
}

export interface DiagnosticQuestion {
  readonly id: string;
  readonly labelKey: string;
  readonly options: readonly { readonly value: string; readonly labelKey: string }[];
}

export interface DiagnosisResult {
  readonly problemType: ProblemType;
  readonly serviceType: ServiceType;
  readonly confidence: number;
  readonly ruleId: string;
  readonly followUpQuestionId: string | null;
}

export interface HealthStatus {
  readonly status: string;
  readonly checks?: readonly {
    readonly name: string;
    readonly ok: boolean;
    readonly detail?: string;
  }[];
}

/** RFC 7807 problem details (docs/API-DESIGN.md §1). */
export interface ProblemDetails {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly detail?: string;
  /** A stable machine code from `@roadhelp/shared`'s ERROR_CODES. Switch on this, never on `detail`. */
  readonly code: string;
  readonly requestId: string;
}

export class ApiError extends Error {
  constructor(
    readonly problem: ProblemDetails,
    message?: string,
  ) {
    super(message ?? `${problem.code}: ${problem.title}`);
    this.name = "ApiError";
  }
}
