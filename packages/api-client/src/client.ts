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
  type CreatedDirectoryEntry,
  type CreateDirectoryEntry,
  type CreateDirectoryReport,
  type DiagnosisResult,
  type DiagnosticQuestion,
  type DirectoryEntry,
  type DirectoryReport,
  type DirectorySearchQuery,
  type DocumentContentType,
  type DocumentUploadTarget,
  type HealthStatus,
  type OtpRequest,
  type OtpRequestResult,
  type OtpVerify,
  type ProblemDetails,
  type ProviderDocument,
  type ProviderVerificationStatus,
  type SubmitProviderDocument,
  type PriceResult,
  type RefreshRequest,
  type VehicleClass,
} from "./types.js";

export interface QuoteParams {
  /** Routing distance in metres. Straight-line distance is only the degraded fallback. */
  readonly distanceMeters: number;
  readonly vehicleClass: VehicleClass;
  /** Local Algerian hour (0-23) for the night surcharge window. Omit to neutralise the surcharge. */
  readonly localHour?: number | null;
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
    if (params.localHour !== undefined && params.localHour !== null) {
      search.set("localHour", String(params.localHour));
    }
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

  async request(path: string, init: RequestInit, requiresAuth: boolean): Promise<Response> {
    const token = this.options.accessToken;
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
    const headers: Record<string, string> = { ...JSON_HEADERS };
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
