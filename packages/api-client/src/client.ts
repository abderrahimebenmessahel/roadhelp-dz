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
  type DiagnosisResult,
  type DiagnosticQuestion,
  type HealthStatus,
  type ProblemDetails,
  type PriceResult,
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
