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
  /** Developer-authored machine details (`reason`, `distanceMeters`, `limitMeters`, …). */
  readonly details?: Readonly<Record<string, unknown>>;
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

/** What a provider does, which decides the tariff, the documents and the demand they wait for. */
export type ProviderClass = "TOW_TRUCK" | "MOBILE_MECHANIC" | "VULCANISATEUR" | "FUEL_DELIVERY";

/**
 * The provider lifecycle: `PENDING` until an administrator has reviewed the required documents,
 * `SUSPENDED` when the platform has paused them, `BANNED` when it will not use them again. A
 * `PENDING` or `SUSPENDED` provider cannot receive offers, so every provider route answers `403`.
 */
export type ProviderStatus = "PENDING" | "VERIFIED" | "SUSPENDED" | "BANNED";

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
  readonly providerClass: ProviderClass;
  readonly providerStatus: ProviderStatus;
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

/*
 * Phase 3 — the customer request surface (docs/API-DESIGN.md §3).
 *
 * The rule this whole block obeys: THE PRICE IS NEVER THE CLIENT'S. There is no `price` field on
 * any request body here, and none may be added (AGENTS.md §6, ADR-0010): the server computes it,
 * freezes it into a snapshot, and the client only reads `PriceSnapshot` back.
 */

/** The request state machine's own vocabulary (packages/shared/src/request-state-machine.ts). */
export type RequestStatus =
  | "DRAFT"
  | "PENDING_PRICING"
  | "AWAITING_CONFIRMATION"
  | "SEARCHING"
  | "OFFERED"
  | "ACCEPTED"
  | "EN_ROUTE"
  | "ARRIVED"
  | "LOADING"
  | "IN_PROGRESS"
  | "DONE"
  | "CANCELLED"
  | "DISPUTED"
  | "RESOLVED";

/**
 * What the server said a request costs.
 *
 * The client never computes one and never sends one; it only reads this. `capApplied` is surfaced
 * rather than silently clamped, so a price the tariff's hard cap limited can still be explained.
 */
export interface PriceSurcharge {
  readonly code: "NIGHT" | "REMOTE";
  readonly amountMinor: number;
  readonly rateBp: number;
  readonly labelKey: string;
}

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
  /** The CUSTOMER's trip distance (pickup → destination), never the driver's approach distance. */
  readonly distanceMeters: number;
  readonly capApplied: boolean;
  readonly breakdown?: PriceBreakdown;
}

/** How the cancellation rules resolved for one request, as the tariff computes them. */
export type CancellationPolicy =
  | "free_before_confirm"
  | "free_within_grace_window"
  | "fee_applies"
  | "not_cancellable";

/** What cancelling would cost. Decided by the server; shown by the client, never computed by it. */
export interface Cancellation {
  readonly status: RequestStatus;
  readonly policy: CancellationPolicy;
  readonly feeMinor: number;
  readonly currency: Currency;
  readonly labelKey: string;
}

/** An offer on a request, as the customer may see it. */
export interface OfferDetail {
  readonly id: string;
  /** The caller's own offer carries its rank; the competitors' ranks are not the customer's business. */
  readonly rank: number | null;
  readonly status: "OFFERED" | "ACCEPTED" | "DECLINED" | "EXPIRED" | "CANCELLED";
  readonly etaSeconds: number | null;
  /** Null unless the caller is the customer or an administrator. */
  readonly providerName: string | null;
}

/** One real transition of a request. A dispute is won with these, so they are never invented. */
export interface TimelineEntry {
  readonly from: RequestStatus | null;
  readonly to: RequestStatus;
  readonly at: string;
  readonly reason: string | null;
}

/** `POST /v1/requests` body. Note the absence of a price or a distance. */
export interface CreateRequest {
  readonly problemType: ProblemType;
  readonly vehicleClass: VehicleClass;
  readonly pickup: GeoPoint;
  readonly pickupManual?: boolean;
  readonly destination?: GeoPoint | undefined;
}

/** `POST /v1/requests` response. */
export interface CreatedRequest {
  readonly id: string;
  readonly status: RequestStatus;
  /** True when this idempotency key was already used, so the client can say so instead of lying. */
  readonly replayed: boolean;
  readonly price: PriceSnapshot;
}

/** `GET /v1/requests/{id}`: what a client re-syncs from after a socket reconnect. */
export interface RequestDetail {
  readonly id: string;
  readonly status: RequestStatus;
  readonly problemType?: ProblemType | undefined;
  readonly vehicleClass?: VehicleClass | undefined;
  readonly price?: PriceSnapshot | undefined;
  readonly createdAt?: string | undefined;
  readonly cancellation: Cancellation;
  readonly offers?: readonly OfferDetail[] | undefined;
  readonly timeline?: readonly TimelineEntry[] | undefined;
}

/** `POST /v1/requests/{id}/confirm` response. */
export interface ConfirmedRequest {
  readonly id: string;
  readonly status: RequestStatus;
  /** False when the request was already searching — a double confirm, answered, not an error. */
  readonly dispatchQueued: boolean;
}

/** Why a customer cancelled. A closed vocabulary, so a reason can be counted. */
export type CancelReason =
  | "FOUND_OWN_SOLUTION"
  | "NO_LONGER_NEEDED"
  | "TOO_EXPENSIVE"
  | "PROVIDER_TOO_FAR"
  | "OTHER";

/** `POST /v1/requests/{id}/cancel` body: the customer's reason, never a fee. */
export interface CancelRequest {
  readonly reason: CancelReason;
}

/** `POST /v1/requests/{id}/cancel` response, with the rules that actually applied. */
export interface CancelledRequest {
  readonly id: string;
  readonly status: RequestStatus;
  readonly cancellation: Cancellation;
}

/** `POST /v1/requests/{id}/rating` body. */
export interface RatingRequest {
  readonly stars: number;
  readonly report?: string | null;
}

/** `POST /v1/requests/{id}/rating` response. */
export interface RatedRequest {
  readonly id: string;
  readonly rated: boolean;
}

/** `POST /v1/requests/{id}/share` response: an unguessable, expiring link. */
export interface SharedRequest {
  readonly url: string;
}

/** Why a provider declined an offer. */
export type DeclineReason = "TOO_FAR" | "BUSY" | "OTHER";

/** `POST /v1/offers/{id}/decline` body. */
export interface DeclineOffer {
  readonly reason: DeclineReason;
}

/** `POST /v1/offers/{id}/decline` response. */
export interface DeclinedOffer {
  readonly offerId: string;
  readonly status: "DECLINED";
}

/**
 * The agreed job, as the provider app carries it to the job screen.
 *
 * ADR-0017 replaced "accept and drive" with "propose, then wait for the customer"; this shape is
 * still what the job screen reads (request, exact points, held status), so it stays.
 */
export interface AcceptedOffer {
  readonly requestId: string;
  readonly status: RequestStatus;
  readonly pickup: GeoPoint | null;
  /** The customer's destination, exact after acceptance (null for services without one). */
  readonly destination: GeoPoint | null;
}

/** How a provider answered an offer: the reference price, or an explicit proposal (ADR-0017). */
export type ProposalPriceSource = "REFERENCE" | "PROPOSAL";

/**
 * The whole-dinar bounds an offer was made under, snapshotted on the offer (ADR-0018).
 *
 * With the optional range off (the default), `enforced` is false and the only limits are the
 * technical sanity ceiling: 1 DZD .. the configured ceiling. When an administrator enabled a band,
 * `enforced` is true and `minDzd`/`maxDzd` are the configured percentage limits. When no whole
 * dinar exists inside an enforced band, `maxDzd < minDzd` and only the reference is possible.
 */
export interface ProviderProposalRange {
  /** The bounds in minor units: technical ceiling, plus configured limits when enforced. */
  readonly minMinor: number;
  readonly maxMinor: number;
  /** The whole-dinar limits the input must fall inside. */
  readonly minDzd: number;
  readonly maxDzd: number;
  readonly serviceType: ServiceType;
  /** True only when an administrator explicitly enabled the optional percentage band. */
  readonly enforced: boolean;
}

/** The provider's own proposal on one offer. */
export interface ProviderProposalSummary {
  readonly proposalId: string;
  readonly priceMinor: number;
  readonly priceSource: ProposalPriceSource;
  readonly expiresAt: string;
}

/**
 * The aggregated market guidance for a request's class and distance band (ADR-0017).
 *
 * An AGGREGATE of drivers' proposals, never another provider's individual price: below the sample
 * floor the server answers `null` rather than a number the data cannot support.
 */
export interface ProviderMarketAverage {
  readonly published: boolean;
  readonly meanTotalMinor: number | null;
  readonly medianTotalMinor: number | null;
  readonly meanPerKmMinor: number | null;
  readonly medianPerKmMinor: number | null;
}

/**
 * The status of an offer a provider holds.
 *
 * `OFFERED` needs an answer; `PROPOSED` means the answer was submitted and the customer is choosing;
 * `ACCEPTED` is what the app builds from a SELECTED proposal when it opens the job screen.
 */
export type ProviderOfferStatus = "OFFERED" | "PROPOSED" | "ACCEPTED";

/** One open offer for a provider. The reference price travels with it (ADR-0010). */
export interface ProviderOffer {
  readonly offerId: string;
  readonly requestId: string;
  readonly rank: number;
  /** The deadline that applies now: the offer's, or the active proposal's after answering. */
  readonly expiresAt: string;
  readonly distanceMeters: number | null;
  readonly etaSeconds: number | null;
  readonly status: ProviderOfferStatus;
  readonly problemType: ProblemType;
  readonly vehicleClass: VehicleClass;
  /** The customer's frozen reference price. Read, never sent back as a proposal (ADR-0017). */
  readonly price: PriceSnapshot;
  /** The same reference in minor units, so the proposal bounds can be checked without re-deriving it. */
  readonly referencePriceMinor: number;
  readonly range: ProviderProposalRange;
  /** Above this multiple of the reference the provider app asks for confirmation (ADR-0018). */
  readonly unusualPriceAboveMinor: number;
  /** Null until this provider answered; then the active proposal, including its own deadline. */
  readonly proposal: ProviderProposalSummary | null;
  /** Null when the market statistic is below its sample floor or not published yet. */
  readonly marketAverage: ProviderMarketAverage | null;
  /** COARSENED (~110 m) before selection; the exact point arrives with the selected proposal. */
  readonly pickup: GeoPoint;
  /** COARSENED before selection, null when the service has no destination. */
  readonly destination: GeoPoint | null;
}

/** `POST /v1/offers/{id}/accept-reference` and `/propose` response (ADR-0017). */
export interface OfferProposalAnswer {
  readonly offerId: string;
  readonly requestId: string;
  readonly proposal: ProviderProposalSummary;
  /** True when nobody has been selected yet: the app shows "waiting for the customer". */
  readonly waiting: boolean;
  /** True only when THIS proposal won immediately (a customer budget was already in place). */
  readonly selected: boolean;
  readonly result: "SELECTED" | "LOST" | null;
}

/** `POST /v1/offers/{id}/withdraw` response. */
export interface WithdrawnProposal {
  readonly offerId: string;
  readonly status: "WITHDRAWN";
}

/** The lifecycle of one proposal, as the provider's own list reports it. */
export type ProviderProposalStatus = "ACTIVE" | "SELECTED" | "WITHDRAWN" | "EXPIRED" | "CANCELLED";

/** One recent proposal of this provider (`GET /v1/providers/me/proposals`). */
export interface ProviderProposal {
  readonly proposalId: string;
  readonly offerId: string;
  readonly requestId: string;
  readonly priceMinor: number;
  readonly priceSource: ProposalPriceSource;
  readonly status: ProviderProposalStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  /** The request's own status, so a restored job knows whether it is still held. */
  readonly requestStatus: RequestStatus;
  /** EXACT only for a SELECTED proposal; coarsened while the customer is still choosing. */
  readonly pickup: GeoPoint;
  readonly destination: GeoPoint | null;
}

/** `GET /v1/providers/me/proposals` response: newest first, at most ten. */
export interface ProviderProposals {
  readonly proposals: readonly ProviderProposal[];
}

/** One manoeuvre from OSRM, as the navigation banner reads it. */
export interface RouteStep {
  readonly distanceMeters: number;
  readonly durationSeconds: number;
  readonly name: string;
  readonly maneuver: {
    readonly type: string;
    readonly modifier: string | null;
    readonly location: GeoPoint;
  };
}

/** A drawn and spoken route: geometry as [lng, lat] pairs, and its steps. */
export interface RouteGeometry {
  readonly distanceMeters: number;
  readonly durationSeconds: number;
  readonly geometry: readonly (readonly [number, number])[];
  readonly steps: readonly RouteStep[];
}

/** `GET /v1/providers/me/offers/{offerId}/route`: both legs of an incoming offer. */
export interface OfferRoute {
  readonly offerId: string;
  /** True when the points were coarsened because the offer is not accepted yet. */
  readonly coarsened: boolean;
  readonly pickup: GeoPoint;
  readonly destination: GeoPoint | null;
  readonly legs: {
    readonly toPickup: RouteGeometry | null;
    readonly toDestination: RouteGeometry | null;
  };
  readonly price: PriceSnapshot;
  readonly expiresAt: string;
}

/** `GET /v1/providers/me/jobs/{requestId}/route`: the leg the driver is currently on. */
export interface JobRoute extends RouteGeometry {
  readonly requestId: string;
  readonly leg: "toPickup" | "toDestination";
  readonly from: GeoPoint;
  readonly to: GeoPoint;
  readonly source: "osrm" | "straight-line";
}

/** A rate over the last 100 events; `rate` is null below the sample floor. */
export interface ProviderRate {
  readonly rate: number | null;
  readonly matched: number;
  readonly total: number;
}

export type ProviderNotificationKind =
  | "VERIFICATION_PENDING"
  | "ACCOUNT_SUSPENDED"
  | "OPEN_OFFER"
  | "ACTIVE_JOB";

export interface ProviderNotification {
  readonly id: string;
  readonly kind: ProviderNotificationKind;
  readonly createdAt: string;
  readonly params: Readonly<Record<string, string | number>>;
}

/** `GET /v1/providers/me/dashboard`: the home screen's real numbers. */
export interface ProviderDashboard {
  readonly today: {
    readonly totalMinor: number;
    readonly currency: Currency;
    readonly jobs: number;
  };
  readonly acceptance: ProviderRate;
  readonly cancellation: ProviderRate;
  readonly window: number;
  readonly minSample: number;
  readonly notifications: readonly ProviderNotification[];
}

/** `GET /v1/providers/me/offers` response: nearest first. */
export interface ProviderOffers {
  readonly offers: readonly ProviderOffer[];
}

/**
 * `GET /v1/providers/me/jobs/{requestId}/customer-contact`: the customer's number, revealed only to
 * the provider holding the job. Never cached by a client: the authorisation is checked per request.
 */
export interface JobCustomerContact {
  readonly phone: string;
}

/**
 * `PATCH /v1/providers/me/availability` body.
 *
 * The server answers with the state it STORED, so the app never shows an optimistic guess as if it
 * were the platform's truth.
 */
export interface ProviderAvailability {
  readonly isOnline: boolean;
}

/** The state the platform stored, not the state the client asked for. */
export interface StoredProviderAvailability {
  readonly providerId: string;
  readonly isOnline: boolean;
}

/** `POST /v1/providers/me/location` body. */
export interface ProviderLocation {
  readonly lat: number;
  readonly lng: number;
  readonly accuracy?: number | undefined;
  readonly speedKph?: number | undefined;
}

/**
 * What was actually stored, and at what precision.
 *
 * The precision is returned so a client cannot believe it is more precise than the platform stores:
 * five decimals while the provider holds a job, three (~110 m) between them (docs/SECURITY.md §5).
 */
export interface StoredProviderLocation {
  readonly stored: GeoPoint;
  readonly precisionDecimals: number;
  readonly broadcastingTo: string | null;
}

/**
 * The statuses a provider may drive a held job into: the state machine's own vocabulary.
 *
 * `LOADING` is a real step (ARRIVED → LOADING → DONE) and a tow truck needs a word for it: a truck
 * that has winched a car aboard is neither "arrived" nor "working on it".
 */
export type ProviderJobStatus =
  | "EN_ROUTE"
  | "ARRIVED"
  | "LOADING"
  | "IN_PROGRESS"
  | "DONE"
  | "CANCELLED";

/** `POST /v1/providers/me/jobs/{requestId}/status` body. */
export interface ProviderJobStatusUpdate {
  readonly status: ProviderJobStatus;
  readonly reason?: string | null;
  /**
   * Driver-confirmed arrival despite a poor GPS fix. The server validates the distance against the
   * larger manual limit and writes an audit entry; omit it for the automatic arrival.
   */
  readonly manual?: boolean;
}

/** `POST /v1/providers/me/jobs/{requestId}/status` response. */
export interface UpdatedProviderJobStatus {
  readonly requestId: string;
  readonly status: RequestStatus;
  readonly previousStatus: RequestStatus;
}

/** One emergency number as the deployment configured it (AGENTS.md §6). */
export interface EmergencyNumber {
  /** The label in the deployment's default language. */
  readonly label: string;
  readonly labelAr: string;
  readonly labelFr: string;
  readonly phone: string;
  /** The native dial link, e.g. `tel:14`. Works with no network. */
  readonly telUrl: string;
}

/** `GET /v1/emergency-numbers` response. */
export interface EmergencyNumbers {
  readonly items: readonly EmergencyNumber[];
}

/**
 * `GET /v1/trips/{shareToken}/live` — what a recipient with no account sees on a shared link
 * (docs/API-DESIGN.md §5).
 *
 * Both positions are COARSE by construction, not by omission: the same three decimals
 * `position.ingest.ts` keeps an idle provider's position at, so the recipient's page is never more
 * precise than the platform's own idle record. Deliberately absent from this shape, listed here so a
 * reviewer does not have to guess what is missing and why: the phone number, the customer's
 * identity, the price, the exact address, the request id, the provider id (docs/SECURITY.md §3-I).
 */
export interface TripLive {
  readonly status: RequestStatus;
  readonly providerName: string | null;
  readonly providerClass: ProviderClass | null;
  /** The pickup, coarsened. */
  readonly pickup: GeoPoint;
  /** Null until the first position arrives — never a pin at (0, 0) in the Gulf of Guinea. */
  readonly providerPosition: GeoPoint | null;
  /** Null until a position arrives: an ETA computed from a guess is a lie with a number attached. */
  readonly etaSeconds: number | null;
}

/** One completed job, as the provider's own history shows it. */
export interface EarningItem {
  /** The provider's own job, so a provider reconciling cash can name it. */
  readonly requestId: string;
  readonly completedAt: string;
  /** The request's own frozen price snapshot: the price the CUSTOMER paid (ADR-0010). */
  readonly totalMinor: number;
  readonly currency: string;
}

/**
 * `GET /v1/providers/me/earnings?month=YYYY-MM` — INFORMATIONAL, never a balance, a payout or a fee
 * (docs/API-DESIGN.md §4). The platform takes no commission and moves no money; a provider reading
 * this is reconciling their own cash.
 */
export interface ProviderEarnings {
  readonly month: string;
  /** One currency per month: a total across two currencies is a number nobody can act on. */
  readonly currency: string;
  readonly jobCount: number;
  readonly totalMinor: number;
  /** The month's jobs, newest first. Empty in a month with none. */
  readonly items: readonly EarningItem[];
}

/** One ~1.1 km cell of the coarse demand heatmap. */
export interface DemandCell {
  /** The cell's centre, rounded to the cell's own resolution — never a pickup's coordinates. */
  readonly center: GeoPoint;
  readonly requests: number;
}

/**
 * `GET /v1/providers/me/staging-suggestions` — the caller's own class, read from their own row
 * (docs/API-DESIGN.md §4). An AGGREGATE of DEMAND, never another provider's position
 * (docs/SECURITY.md §5).
 */
export interface StagingSuggestions {
  /** How much history counts as "recent demand". */
  readonly windowDays: number;
  /** The edge of a cell, so a client can draw it without knowing the server's maths. */
  readonly cellRadiusMeters: number;
  readonly providerClass: ProviderClass;
  readonly generatedAt: string;
  /** Ranked, highest first. An empty array is a real answer: no cell cleared the minimum. */
  readonly cells: readonly DemandCell[];
}
