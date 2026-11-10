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

/** How a login code is delivered (ADR-0007). */
export type OtpChannel = "SMS" | "EMAIL";

/** The account's role, from `@roadhelp/shared`'s USER_ROLES. Never settable from a request body. */
export type UserRole = "CUSTOMER" | "PROVIDER" | "ADMIN" | "PARTNER" | "SUPER_ADMIN";

/** `POST /v1/auth/otp/request` body. */
export interface OtpRequest {
  readonly phone: string;
  readonly channel?: OtpChannel;
}

/** `POST /v1/auth/otp/verify` body. */
export interface OtpVerify {
  readonly phone: string;
  readonly code: string;
  readonly deviceName?: string;
}

/** `POST /v1/auth/refresh` and `POST /v1/auth/logout` body. */
export interface RefreshRequest {
  readonly refreshToken: string;
}

/** `POST /v1/auth/otp/request` response. Note there is no code field — ever. */
export interface OtpRequestResult {
  readonly sent: true;
  readonly channel: OtpChannel;
  readonly expiresInSeconds: number;
}

/** The authenticated account. The phone number is masked, never dialable (docs/SECURITY.md §3-I). */
export interface AuthenticatedUser {
  readonly id: string;
  readonly phoneMasked: string;
  readonly role: UserRole;
  readonly locale: "ar" | "fr";
  readonly consentGiven: boolean;
}

/** A minted session: a short-lived access JWT plus the next refresh token in the family. */
export interface AuthTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
  readonly user: AuthenticatedUser;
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

/** WGS84 degrees. Stored server-side as a PostGIS geography(Point,4326). */
export interface GeoPoint {
  readonly lat: number;
  readonly lng: number;
}

/** The kinds of place the community directory carries. */
export type DirectoryEntryType = "MECHANIC" | "VULCANISATEUR" | "FUEL_STATION" | "TOW_PRO";

/** Why an entry was reported. `OTHER` must carry a description. */
export type DirectoryReportReason = "WRONG_DATA" | "CLOSED" | "PRICE" | "OTHER";

/** PENDING | APPROVED | REJECTED | DUPLICATE. */
export type DirectoryEntryStatus = "PENDING" | "APPROVED" | "REJECTED" | "DUPLICATE";

export interface CreateDirectoryEntry {
  readonly type: DirectoryEntryType;
  readonly name: string;
  /** An Algerian number in any common form; the server stores it normalised to E.164. */
  readonly phone: string;
  readonly location: GeoPoint;
  readonly address?: string | null;
  readonly wilaya: string;
}

export interface DirectoryEntry {
  readonly id: string;
  readonly type: DirectoryEntryType;
  readonly name: string;
  /** Present only for an administrator or the entry's author. */
  readonly phoneE164?: string | null;
  /** Present for everybody else, and only on an approved entry. */
  readonly phoneMasked?: string | null;
  readonly location: GeoPoint;
  readonly address: string | null;
  readonly wilaya: string;
  readonly status: DirectoryEntryStatus;
  readonly distanceMeters?: number | null;
  readonly duplicateOfId: string | null;
  readonly verifiedBy: string | null;
  readonly createdAt: string;
}

export interface CreatedDirectoryEntry {
  readonly entry: DirectoryEntry;
  /** The entries a moderator should compare against. Never merged automatically. */
  readonly duplicateOfIds: readonly string[];
}

export interface CreateDirectoryReport {
  readonly reason: DirectoryReportReason;
  readonly description?: string | null;
}

export interface DirectoryReport {
  readonly id: string;
  readonly entryId: string;
  readonly reason: DirectoryReportReason;
  readonly description: string | null;
  readonly status: "OPEN" | "ACTIONED" | "DISMISSED";
  readonly createdAt: string;
}

export interface DirectorySearchQuery {
  readonly type?: DirectoryEntryType;
  readonly near?: GeoPoint;
  /** Radius in metres, at most 50000. Only together with `near`. */
  readonly radius?: number;
  readonly wilaya?: string;
  readonly limit?: number;
}

export type ProviderClassName = "TOW_TRUCK" | "MOBILE_MECHANIC" | "VULCANISATEUR" | "FUEL_DELIVERY";
export type ProviderStatusName = "PENDING" | "VERIFIED" | "SUSPENDED" | "BANNED";

/**
 * What the platform says about one requirement for one provider.
 *
 * `SATISFIED` means "reviewed and approved by an administrator" — never "valid"
 * (docs/LEGAL-CHECKLIST.md §3).
 */
export type RequirementState =
  | "SATISFIED"
  | "AWAITING_REVIEW"
  | "REJECTED"
  | "MISSING"
  | "NOT_SUBMITTED"
  | "EXPIRY_MISSING"
  | "EXPIRED";

export interface RequirementVerification {
  readonly requirementId: string;
  readonly documentType: string;
  readonly isRequired: boolean;
  readonly requiresExpiry: boolean;
  readonly descriptionAr: string | null;
  readonly descriptionFr: string | null;
  readonly state: RequirementState;
  readonly documentId: string | null;
  readonly expiresAt: string | null;
  readonly expiringWithin30Days: boolean;
}

export interface ProviderVerificationStatus {
  readonly providerId: string;
  readonly providerClass: ProviderClassName;
  readonly providerStatus: ProviderStatusName;
  readonly isComplete: boolean;
  readonly missingDocumentTypes: readonly string[];
  readonly requirements: readonly RequirementVerification[];
}

export type DocumentContentType =
  | "application/pdf"
  | "image/jpeg"
  | "image/png"
  | "image/heic"
  | "image/webp";

export interface DocumentUploadTarget {
  /** Minted by the server; record it with `submitProviderDocument`. */
  readonly objectKey: string;
  readonly url: string;
  readonly expiresAt: string;
  readonly contentType: DocumentContentType;
}

export interface SubmitProviderDocument {
  readonly requirementId: string;
  readonly storageKey: string;
  readonly expiresAt?: string;
}

export interface ProviderDocument {
  readonly id: string;
  readonly requirementId: string;
  readonly storageKey: string;
  readonly status: "PENDING" | "APPROVED" | "REJECTED";
  readonly rejectionReason: string | null;
  readonly expiresAt: string | null;
  readonly createdAt: string;
  readonly reviewedAt: string | null;
}
