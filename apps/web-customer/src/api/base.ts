/**
 * The transport primitives every call in this app goes through.
 *
 * Kept separate from `client.ts` (the domain calls) and `session.ts` (the token store) so neither
 * imports the other: a fetch that both owns the base URL and knows about the session is a file with
 * a cycle in it, and the cycle is always discovered by whichever one loads second.
 *
 * It never sends a price: the server computes it, and the client only reads it (AGENTS.md §6,
 * ADR-0010).
 */

/** Where the API lives. Same-origin by default, so the service worker can cache it. */
export const API_BASE_URL: string = import.meta.env.VITE_API_URL ?? "http://localhost:4000/v1";

/** The error the API answers with: RFC 7807, never a stack trace (docs/API-DESIGN.md §1). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Read a problem document into an `ApiError`.
 *
 * A non-JSON body (a proxy error page, a captive portal) must still surface with its status: a
 * caller that got a 502 from a wrong URL deserves to see "502", not a JSON parse failure that hides
 * what actually happened.
 */
export async function parseError(response: Response): Promise<ApiError> {
  let code = "unknown";
  let detail = `the API answered ${String(response.status)}`;
  try {
    const body = (await response.json()) as { code?: unknown; detail?: unknown };
    if (typeof body.code === "string") code = body.code;
    if (typeof body.detail === "string") detail = body.detail;
  } catch {
    /* the status is the detail */
  }
  return new ApiError(response.status, code, detail);
}

/** A JSON request, with the caller's own headers merged over the defaults. */
export async function request(
  path: string,
  init: RequestInit = {},
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("accept", "application/json");
  // The caller's headers: the idempotency key on a write, the bearer token on an authenticated read.
  // They are applied BEFORE the content-type default, so a body that declares its own type (there is
  // none yet, but a multipart upload is the obvious next one) is not overwritten by "application/json".
  for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value);
  if (init.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return fetch(`${API_BASE_URL}${path}`, { ...init, headers });
}
