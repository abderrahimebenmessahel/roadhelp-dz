/**
 * The admin app's transport primitives.
 *
 * One place for the base URL and the error shape, so `session.ts` and `admin.ts` do not import each
 * other. `fetch` is injectable for the unit tests; nothing here reads a price or decides a rule, it
 * only carries bytes and turns a problem document into a typed error.
 */

/** Where the API lives. The compose stack serves it at 4000; a deployment sets VITE_API_BASE_URL. */
export const API_BASE_URL: string = import.meta.env.VITE_API_BASE_URL ?? "http://127.0.0.1:4000/v1";

/** A refusal from the API, as the RFC 7807 document describes it. */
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

/** Read a response body as a problem document, or a generic error when it is not one. */
export async function parseError(response: Response): Promise<ApiError> {
  try {
    const body = (await response.json()) as { code?: unknown; detail?: unknown; title?: unknown };
    return new ApiError(
      response.status,
      typeof body.code === "string" ? body.code : "unknown",
      typeof body.detail === "string"
        ? body.detail
        : typeof body.title === "string"
          ? body.title
          : `HTTP ${String(response.status)}`,
    );
  } catch {
    return new ApiError(response.status, "unknown", `HTTP ${String(response.status)}`);
  }
}

/** One request, with optional headers, against the API base. */
export async function request(
  path: string,
  init: RequestInit = {},
  extraHeaders: Readonly<Record<string, string>> = {},
): Promise<Response> {
  return fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      Accept: "application/json",
      ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...extraHeaders,
    },
  });
}
