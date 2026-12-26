/**
 * The typed API client.
 *
 * Why this package exists: a hand-written `fetch("/v1/requestes")` in a component is a typo that
 * compiles, deploys, and fails at 2 a.m. Importing this package instead turns a wrong path or a
 * renamed field into a compile error (ADR-0004).
 *
 * Phase 0 scope only. `packages/api-client` grows one method per shipped endpoint, and
 * `openapi-parity.spec.ts` fails when the client and the spec disagree in either direction.
 */

import {
  ApiError,
  type AuthTokens,
  type CancelRequest,
  type CancelledRequest,
  type ConfirmedRequest,
  type CreatedDirectoryEntry,
  type CreatedRequest,
  type CreateDirectoryEntry,
  type CreateDirectoryReport,
  type CreateRequest,
  type DeclineOffer,
  type DeclinedOffer,
  type DiagnosisResult,
  type DiagnosticQuestion,
  type DirectoryEntry,
  type DirectoryReport,
  type DirectorySearchQuery,
  type DocumentContentType,
  type DocumentUploadTarget,
  type EmergencyNumbers,
  type HealthStatus,
  type OfferProposalAnswer,
  type OtpRequest,
  type JobCustomerContact,
  type JobRoute,
  type OfferRoute,
  type OtpRequestResult,
  type OtpVerify,
  type ProblemDetails,
  type ProviderAvailability,
  type ProviderDashboard,
  type ProviderDocument,
  type ProviderEarnings,
  type ProviderJobStatusUpdate,
  type ProviderLocation,
  type ProviderOffers,
  type ProviderProposals,
  type ProviderVerificationStatus,
  type RatingRequest,
  type RatedRequest,
  type RequestDetail,
  type SharedRequest,
  type StagingSuggestions,
  type StoredProviderAvailability,
  type StoredProviderLocation,
  type SubmitProviderDocument,
  type TripLive,
  type PriceResult,
  type RefreshRequest,
  type UpdatedProviderJobStatus,
  type VehicleClass,
  type WithdrawnProposal,
} from "./types.js";

export interface QuoteParams {
  /** Routing distance in metres. Straight-line distance is only the degraded fallback. */
  readonly distanceMeters: number;
  readonly vehicleClass: VehicleClass;
  /**
   * There is deliberately NO `localHour`: the night surcharge's hour comes from the server's clock,
   * because a price-determining input must not be under the caller's control (ADR-0010). The typed
   * client used to accept it; the route always refused it, so the parameter was contract fiction and
   * a client sending it got a 400.
   */
}

export interface ApiClientOptions {
  readonly baseUrl: string;
  /** Access token from the OTP login. Absent for the public Phase 0 endpoints. */
  readonly accessToken?: string | null;
  /** userId for the "requests access token" header Phase 3 will add; a placeholder is worse than absent. */
  readonly fetchImpl?: typeof fetch;
}

/** A request that a problem-details body could not be parsed from. */
export class MalformedResponseError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown) {
    super(
      `The server returned ${String(status)} with a body that is not an RFC 7807 problem document`,
    );
    this.name = "MalformedResponseError";
    this.status = status;
    this.body = body;
  }
}

const JSON_HEADERS = { Accept: "application/json" } as const;

export class RoadHelpApiClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: ApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  /** Liveness. Carries no version information by design (docs/SECURITY.md §5). */
  async healthLive(): Promise<HealthStatus> {
    return this.get<HealthStatus>("/health/live", false);
  }

  /** Readiness. In Phase 0 it only reports what is actually checked. */
  async healthReady(): Promise<HealthStatus> {
    return this.get<HealthStatus>("/health/ready", false);
  }

  /**
   * A price quote. This is a **quote**, not a commitment: the authoritative price is frozen into an
   * immutable snapshot at confirmation (ADR-0010).
   */
  async quoteTariff(params: QuoteParams): Promise<PriceResult> {
    const search = new URLSearchParams({
      distanceMeters: String(params.distanceMeters),
      vehicleClass: params.vehicleClass,
    });
    // No `localHour` is sent, ever: the night surcharge is derived from the server's clock
    // (ADR-0010), and the strict boundary refuses a query that carries one.
    return this.get<PriceResult>(`/tariffs/quote?${search.toString()}`, false);
  }

  /** The ordered symptom questions. */
  async diagnosticQuestions(): Promise<readonly DiagnosticQuestion[]> {
    const response = await this.get<{ items: readonly DiagnosticQuestion[] }>(
      "/diagnostic/questions",
      false,
    );
    return response.items;
  }

  /** Map a set of symptoms to the service the driver actually needs. */
  async diagnose(symptoms: readonly string[]): Promise<DiagnosisResult> {
    return this.post<DiagnosisResult>("/diagnostic", { symptoms }, false);
  }

  /**
   * Add an entry to the community directory.
   *
   * The entry starts `PENDING` (or `DUPLICATE`), so it is invisible until an administrator approves
   * it — the response tells the caller which case it is.
   */
  async createDirectoryEntry(entry: CreateDirectoryEntry): Promise<CreatedDirectoryEntry> {
    return this.post<CreatedDirectoryEntry>("/directory/entries", entry, true);
  }

  /**
   * Search the APPROVED directory.
   *
   * Public (no token needed), and the server masks the phone number of every approved entry for a
   * caller who is not an administrator and not the author.
   */
  async searchDirectoryEntries(query: DirectorySearchQuery): Promise<readonly DirectoryEntry[]> {
    const search = new URLSearchParams();
    if (query.type !== undefined) search.set("type", query.type);
    if (query.near !== undefined) {
      search.set("near[lat]", String(query.near.lat));
      search.set("near[lng]", String(query.near.lng));
    }
    if (query.radius !== undefined) search.set("radius", String(query.radius));
    if (query.wilaya !== undefined) search.set("wilaya", query.wilaya);
    if (query.limit !== undefined) search.set("limit", String(query.limit));
    const queryString = search.toString();
    const path =
      queryString.length === 0 ? "/directory/entries" : `/directory/entries?${queryString}`;
    const response = await this.get<{ items: readonly DirectoryEntry[] }>(path, false);
    return response.items;
  }

  /**
   * One directory entry.
   *
   * A pending entry is `not_found` for anybody but its author and an administrator: an unapproved
   * submission is not public knowledge.
   */
  async getDirectoryEntry(entryId: string): Promise<DirectoryEntry> {
    return this.get<DirectoryEntry>(`/directory/entries/${entryId}`, false);
  }

  /** Report wrong data about an entry. Any signed-in user, including the entry's author. */
  async reportDirectoryEntry(
    entryId: string,
    report: CreateDirectoryReport,
  ): Promise<DirectoryReport> {
    return this.post<DirectoryReport>(`/directory/entries/${entryId}/reports`, report, true);
  }

  /**
   * The caller's own provider verification status.
   *
   * The requirements are admin-configured data, so this list changes without a client change when an
   * administrator adds a document type. `SATISFIED` never means "valid" (docs/LEGAL-CHECKLIST.md §3).
   */
  async getProviderVerification(): Promise<ProviderVerificationStatus> {
    return this.get<ProviderVerificationStatus>("/providers/me/verification", true);
  }

  /**
   * A pre-signed upload URL for one document.
   *
   * PUT the bytes to `url`, then call {@link submitProviderDocument} with the returned `objectKey`.
   * The URL is short-lived and the object itself is private.
   */
  async createDocumentUploadUrl(params: {
    requirementId: string;
    contentType: DocumentContentType;
  }): Promise<DocumentUploadTarget> {
    return this.post<DocumentUploadTarget>("/providers/me/documents/upload-url", params, true);
  }

  /** Record that a document was uploaded. The row starts `PENDING`; nothing is approved here. */
  async submitProviderDocument(document: SubmitProviderDocument): Promise<ProviderDocument> {
    return this.post<ProviderDocument>("/providers/me/documents", document, true);
  }

  /**
   * Request a login code (ADR-0007).
   *
   * The response carries no code — delivery is a server-side adapter, so a code never appears in an
   * HTTP body. `OtpChannel` defaults to SMS server-side; passing it here only selects the fallback.
   */
  async requestOtp(input: OtpRequest): Promise<OtpRequestResult> {
    return this.post<OtpRequestResult>("/auth/otp/request", input, false);
  }

  /** Exchange a code for a session: an access token, a refresh token, and the user view. */
  async verifyOtp(input: OtpVerify): Promise<AuthTokens> {
    return this.post<AuthTokens>("/auth/otp/verify", input, false);
  }

  /** Rotate the refresh token: the presented one dies, a new pair comes back (ADR-0007). */
  async refreshSession(input: RefreshRequest): Promise<AuthTokens> {
    return this.post<AuthTokens>("/auth/refresh", input, false);
  }

  /**
   * Revoke the session family.
   *
   * A separate path from `post` because the documented success is `204` with no body, and the
   * generic parser would try to read JSON from it.
   */
  async logoutSession(input: RefreshRequest): Promise<void> {
    await this.postNoContent("/auth/logout", input);
  }

  /**
   * The emergency numbers, from configuration.
   *
   * PUBLIC: a stranded driver with no account, and possibly no network, must still be able to read
   * them (AGENTS.md §6). The SOS button dials the returned `tel:` link, so the digits the app shows
   * are the digits the deployment configured — never a number a developer typed into a UI string.
   */
  async emergencyNumbers(): Promise<EmergencyNumbers> {
    return this.get<EmergencyNumbers>("/emergency-numbers", false);
  }

  /**
   * Create a request at a fixed, server-computed price.
   *
   * The body carries NO price and NO distance (AGENTS.md §6, ADR-0010): the tariff engine computes
   * the price from the coordinates and the vehicle class, and the snapshot comes back frozen.
   *
   * The `Idempotency-Key` is REQUIRED — see {@link RoadHelpApiClient.postWithHeaders}. A replay
   * answers with the row's CURRENT status and `replayed: true`, not with what the first attempt did:
   * telling a customer "awaiting confirmation" for a request they have since confirmed is a lie they
   * would act on.
   */
  async createRequest(body: CreateRequest, idempotencyKey: string): Promise<CreatedRequest> {
    return this.postWithHeaders<CreatedRequest>("/requests", body, {
      "Idempotency-Key": idempotencyKey,
    });
  }

  /** The authoritative state of one request: what a client re-syncs from after a reconnect. */
  async readRequest(requestId: string): Promise<RequestDetail> {
    return this.get<RequestDetail>(`/requests/${encodeURIComponent(requestId)}`, true);
  }

  /**
   * Confirm the fixed price, which starts dispatch.
   *
   * A double confirm is a no-op rather than a second dispatch round: the guarded UPDATE matches the
   * `AWAITING_CONFIRMATION` row only, and the response says `dispatchQueued: false`.
   */
  async confirmRequest(requestId: string): Promise<ConfirmedRequest> {
    return this.post<ConfirmedRequest>(
      `/requests/${encodeURIComponent(requestId)}/confirm`,
      {},
      true,
    );
  }

  /**
   * Cancel a request. The response carries the rules that applied, so the number shown BEFORE the
   * tap is the number the platform would charge.
   */
  async cancelRequest(requestId: string, body: CancelRequest): Promise<CancelledRequest> {
    return this.post<CancelledRequest>(
      `/requests/${encodeURIComponent(requestId)}/cancel`,
      body,
      true,
    );
  }

  /**
   * Rate a finished job.
   *
   * Refused (409) for a request that is not DONE or DISPUTED: a rating is a statement about a job
   * that happened, and one stored for a request still searching would put an opinion about a service
   * never delivered into the trust pipeline that reads it.
   */
  async rateRequest(requestId: string, body: RatingRequest): Promise<RatedRequest> {
    return this.post<RatedRequest>(`/requests/${encodeURIComponent(requestId)}/rating`, body, true);
  }

  /**
   * A shareable trip link.
   *
   * The token is minted SERVER-side (16 random bytes, four-hour expiry), so it is unguessable and it
   * expires. A client-side link would be a guessable identifier into somebody's live trip.
   */
  async shareRequest(requestId: string): Promise<SharedRequest> {
    return this.post<SharedRequest>(`/requests/${encodeURIComponent(requestId)}/share`, {}, true);
  }

  /**
   * Accept an offer at the reference price (ADR-0017).
   *
   * This does NOT create a job: it submits the provider's answer and the customer chooses. The
   * answer says `waiting` when nobody is selected yet and `selected` only when this proposal won
   * immediately (a budget already in place). The app therefore shows "waiting for the customer" and
   * never navigates to a job from this call.
   */
  async providerAcceptReference(offerId: string): Promise<OfferProposalAnswer> {
    return this.post<OfferProposalAnswer>(
      `/offers/${encodeURIComponent(offerId)}/accept-reference`,
      {},
      true,
    );
  }

  /**
   * Submit any positive whole-dinar price up to the offer's technical ceiling (ADR-0018).
   *
   * When an administrator explicitly enabled an optional band, those limits are enforced too. The
   * server validates against the offer's snapshot again; the app checks client-side first. The
   * optional idempotency key lets a retried tap map to the same proposal instead of a second one.
   */
  async providerProposePrice(
    offerId: string,
    priceDzd: number,
    idempotencyKey?: string,
  ): Promise<OfferProposalAnswer> {
    return this.postWithHeaders<OfferProposalAnswer>(
      `/offers/${encodeURIComponent(offerId)}/propose`,
      { priceDzd },
      idempotencyKey === undefined ? {} : { "Idempotency-Key": idempotencyKey },
    );
  }

  /** Withdraw the active proposal, until the customer has selected it. */
  async providerWithdrawProposal(offerId: string): Promise<WithdrawnProposal> {
    return this.post<WithdrawnProposal>(
      `/offers/${encodeURIComponent(offerId)}/withdraw`,
      {},
      true,
    );
  }

  /**
   * This provider's recent proposals, for the waiting screen and the restart restore.
   *
   * `SELECTED` entries carry the EXACT pickup: the provider holds that job. Every other status is a
   * result — the customer chose somebody else, or the proposal expired.
   */
  async listProviderProposals(): Promise<ProviderProposals> {
    return this.get<ProviderProposals>("/providers/me/proposals", true);
  }

  /** Decline an offer; the provider is free for the next request immediately. */
  async declineOffer(offerId: string, body: DeclineOffer): Promise<DeclinedOffer> {
    return this.post<DeclinedOffer>(`/offers/${encodeURIComponent(offerId)}/decline`, body, true);
  }

  /** Today's earnings, the two rates and the derived notifications, in one read. */
  async readProviderDashboard(): Promise<ProviderDashboard> {
    return this.get<ProviderDashboard>("/providers/me/dashboard", true);
  }

  /** The open offers this provider must answer, nearest first, each with its fixed price. */
  async listProviderOffers(): Promise<ProviderOffers> {
    return this.get<ProviderOffers>("/providers/me/offers", true);
  }

  /**
   * Go on duty, or off it.
   *
   * Offline removes the provider from every candidate search immediately. Only a VERIFIED provider
   * may come online; the answer carries the state the server stored, so the app shows that rather
   * than its own optimistic guess.
   */
  async setProviderAvailability(body: ProviderAvailability): Promise<StoredProviderAvailability> {
    return this.patch<StoredProviderAvailability>("/providers/me/availability", body, true);
  }

  /**
   * A position update.
   *
   * Throttled to one per provider per five seconds, on top of the per-minute budget: a phone that
   * reports every second does not have a better position. The response reports the precision the
   * platform actually applied.
   */
  async updateProviderLocation(body: ProviderLocation): Promise<StoredProviderLocation> {
    return this.post<StoredProviderLocation>("/providers/me/location", body, true);
  }

  /**
   * Move a held job forward, or release it.
   *
   * `CANCELLED` releases the job back to SEARCHING and queues a FRESH dispatch round — the customer
   * is never left believing a provider who has in fact gone. Every other target is a transition in
   * the state machine's own table, reachable from nothing else.
   */
  async updateProviderJobStatus(
    requestId: string,
    body: ProviderJobStatusUpdate,
  ): Promise<UpdatedProviderJobStatus> {
    return this.post<UpdatedProviderJobStatus>(
      `/providers/me/jobs/${encodeURIComponent(requestId)}/status`,
      body,
      true,
    );
  }

  /**
   * Both legs of an incoming offer: driver → pickup, pickup → destination.
   *
   * Coarsened to ~110 m until the offer is accepted; after acceptance the same call is exact.
   */
  async readOfferRoute(offerId: string): Promise<OfferRoute> {
    return this.get<OfferRoute>(`/providers/me/offers/${encodeURIComponent(offerId)}/route`, true);
  }

  /**
   * The leg the driver is on now. `from` is the live position when the app has one, so a re-route
   * starts where the driver actually is rather than at the last stored fix.
   */
  async readJobRoute(
    requestId: string,
    options: {
      readonly from?: { readonly lat: number; readonly lng: number } | undefined;
      readonly leg?: "toPickup" | "toDestination" | undefined;
    } = {},
  ): Promise<JobRoute> {
    const params = new URLSearchParams();
    if (options.from !== undefined) {
      params.set("fromLat", String(options.from.lat));
      params.set("fromLng", String(options.from.lng));
    }
    if (options.leg !== undefined) params.set("leg", options.leg);
    const query = params.size === 0 ? "" : `?${params.toString()}`;
    return this.get<JobRoute>(
      `/providers/me/jobs/${encodeURIComponent(requestId)}/route${query}`,
      true,
    );
  }

  /**
   * The customer's phone number for a job this provider HOLDS.
   *
   * Read when the call button is pressed, not cached: the route checks the holding offer per request,
   * and a number kept in memory after the job ends is a number the platform promised to stop showing.
   */
  async readJobCustomerContact(requestId: string): Promise<JobCustomerContact> {
    return this.get<JobCustomerContact>(
      `/providers/me/jobs/${encodeURIComponent(requestId)}/customer-contact`,
      true,
    );
  }

  /**
   * What one provider's own completed jobs were worth in one month — INFORMATIONAL, never a balance,
   * a payout or a fee (docs/API-DESIGN.md §4). The month is `YYYY-MM`; a free-text date range is
   * refused by the server, so this client does not accept one.
   */
  async readProviderEarnings(month: string): Promise<ProviderEarnings> {
    const search = new URLSearchParams({ month });
    return this.get<ProviderEarnings>(`/providers/me/earnings?${search.toString()}`, true);
  }

  /**
   * The coarse demand heatmap for the caller's own provider class (docs/API-DESIGN.md §4). An
   * AGGREGATE of DEMAND, never another provider's position: the server reads `service_requests` and
   * never a provider's `last_position`, and the class comes from the caller's own row.
   */
  async readStagingSuggestions(): Promise<StagingSuggestions> {
    return this.get<StagingSuggestions>("/providers/me/staging-suggestions", true);
  }

  /**
   * The live state of one trip, for a recipient with NO account (docs/API-DESIGN.md §5).
   *
   * The one method here that sends no access token even when the caller has one: a shared link is
   * meant to work in a browser that has never logged in, and a token in the URL's traffic is a
   * credential the recipient's own network sees. An unknown token and an expired one answer the same
   * `404`, so this method throws `ApiError` with status 404 and the caller must not try to tell the
   * two cases apart.
   */
  async readTripLive(shareToken: string): Promise<TripLive> {
    return this.get<TripLive>(`/trips/${encodeURIComponent(shareToken)}/live`, false);
  }

  async request(
    path: string,
    init: RequestInit,
    requiresAuth: boolean,
    extraHeaders: Readonly<Record<string, string>> = {},
  ): Promise<Response> {
    // The token is read ONLY for an authenticated call. `readTripLive` runs in a browser that may be
    // signed in, and its doc promises no token on a shared link: attaching one "because it exists"
    // would put the customer's credential on a recipient's link read.
    const token = requiresAuth ? this.options.accessToken : undefined;
    if (requiresAuth && (token === undefined || token === null || token.length === 0)) {
      throw new ApiError({
        type: "about:blank",
        title: "Unauthenticated",
        status: 401,
        code: "unauthenticated",
        detail: "This endpoint requires an access token from the OTP login (Phase 1, ADR-0007).",
        requestId: "not-sent",
      });
    }
    const headers: Record<string, string> = { ...JSON_HEADERS, ...extraHeaders };
    const hasBody = init.body !== undefined;
    if (hasBody) headers["Content-Type"] = "application/json";
    if (token !== undefined && token !== null && token.length > 0) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    return this.fetchImpl(`${this.baseUrl}${path}`, { ...init, headers });
  }

  private async get<T>(path: string, requiresAuth: boolean): Promise<T> {
    const response = await this.request(path, { method: "GET" }, requiresAuth);
    return this.parse<T>(response);
  }

  private async post<T>(path: string, body: unknown, requiresAuth: boolean): Promise<T> {
    const response = await this.request(
      path,
      { method: "POST", body: JSON.stringify(body) },
      requiresAuth,
    );
    return this.parse<T>(response);
  }

  private async patch<T>(path: string, body: unknown, requiresAuth: boolean): Promise<T> {
    const response = await this.request(
      path,
      { method: "PATCH", body: JSON.stringify(body) },
      requiresAuth,
    );
    return this.parse<T>(response);
  }

  /**
   * POST carrying the caller's own headers, which only the request-creation key needs.
   *
   * The key is minted on the DEVICE and persisted with the queued request, so a retry after a dead
   * connection maps to the SAME request on the server rather than creating a second one. That is why
   * it is a parameter of this call and not an option of the client: the key belongs to the write, not
   * to the connection.
   */
  private async postWithHeaders<T>(
    path: string,
    body: unknown,
    headers: Readonly<Record<string, string>>,
  ): Promise<T> {
    const response = await this.request(
      path,
      { method: "POST", body: JSON.stringify(body) },
      true,
      headers,
    );
    return this.parse<T>(response);
  }

  /** POST for a `204` endpoint: an empty body is the success, anything else is an error. */
  private async postNoContent(path: string, body: unknown): Promise<void> {
    const response = await this.request(
      path,
      { method: "POST", body: JSON.stringify(body) },
      false,
    );
    if (response.status === 204) return;
    // A 2xx that is not the documented 204 is not a successful logout; `parse` raises the RFC 7807
    // error for every non-2xx, and a bodyless 200 fails JSON parsing rather than passing silently.
    await this.parse<void>(response);
  }

  /**
   * Read a response body. A non-2xx becomes an `ApiError` built from the RFC 7807 document; a non-2xx
   * with an unparseable body becomes a `MalformedResponseError` so the failure is never swallowed.
   */
  private async parse<T>(response: Response): Promise<T> {
    if (response.ok) {
      return (await response.json()) as T;
    }
    let problem: ProblemDetails | null = null;
    try {
      problem = (await response.json()) as ProblemDetails;
    } catch {
      problem = null;
    }
    if (problem === null) {
      throw new MalformedResponseError(response.status, await safeText(response));
    }
    if (typeof problem.code !== "string" || typeof problem.title !== "string") {
      throw new MalformedResponseError(response.status, problem);
    }
    throw new ApiError(problem);
  }
}

async function safeText(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, 500);
  } catch {
    return "";
  }
}
