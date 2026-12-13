/**
 * A development-only record of the last API calls, and a connection check.
 *
 * WHY: the owner's phone showed a failure with no way to report it except a screenshot of a toast. A
 * bounded, sanitized ring of the last 30 calls (method, path, status, problem code, duration) is enough
 * to tell a network failure from a 409 without exposing anything: no headers, no tokens, no request
 * bodies, no query string (the OTP phone number travels in a body; keeping only the path keeps it out
 * of this log by construction).
 *
 * The recording is compiled out of production behaviour by the `__DEV__` guard. The fetch wrapper is
 * installed by `session.ts` when it builds the API client, so EVERY authenticated call is covered —
 * not just the ones a screen remembered to instrument.
 */

export interface ApiCallRecord {
  readonly at: number;
  readonly method: string;
  /** Path only, e.g. `/offers/abc/accept`. Never a query, body, header or token. */
  readonly path: string;
  readonly status: number | null;
  /** The RFC 7807 `code` when the body carried one (`offer_already_taken`, …). */
  readonly code: string | null;
  readonly durationMs: number;
}

/**
 * A render error caught by a screen boundary.
 *
 * The message is the crash text the owner had to screenshot (`Cannot read property 'lat' of
 * undefined`), bounded and stripped of line breaks; the component stack is the first few frames. No
 * props, API bodies or personal data are captured.
 */
export interface RuntimeErrorRecord {
  readonly at: number;
  readonly scope: string;
  readonly message: string;
  readonly componentStack: string | null;
}

const MAX_RECORDS = 30;
const MAX_ERRORS = 10;

let records: readonly ApiCallRecord[] = [];
let errors: readonly RuntimeErrorRecord[] = [];
const listeners = new Set<() => void>();

/** True in a development bundle. Guarded because a production build must not collect this. */
function isDevelopment(): boolean {
  return typeof __DEV__ !== "undefined" && __DEV__;
}

export function recentApiCalls(): readonly ApiCallRecord[] {
  return records;
}

export function clearApiCalls(): void {
  records = [];
  for (const listener of listeners) listener();
}

export function recentRuntimeErrors(): readonly RuntimeErrorRecord[] {
  return errors;
}

export function clearRuntimeErrors(): void {
  errors = [];
  for (const listener of listeners) listener();
}

/**
 * Record a caught render error for the development diagnostics screen.
 *
 * Bounded and dev-only, like the call log. The message is normalised to one line so a stack embedded
 * in an error message cannot turn the diagnostics card into a wall of text.
 */
export function recordRuntimeError(
  error: unknown,
  componentStack: string | null = null,
  scope = "screen",
): void {
  if (!isDevelopment()) return;
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "unknown render error";
  const message = raw.replace(/\s+/g, " ").trim().slice(0, 300);
  const stack = componentStack === null ? null : componentStack.trim().slice(0, 500);
  errors = [{ at: Date.now(), scope, message, componentStack: stack }, ...errors].slice(
    0,
    MAX_ERRORS,
  );
  for (const listener of listeners) listener();
}

export function subscribeApiCalls(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function record(entry: ApiCallRecord): void {
  if (!isDevelopment()) return;
  // Newest first and bounded: a log that grows without limit on a phone is a leak.
  records = [entry, ...records].slice(0, MAX_RECORDS);
  for (const listener of listeners) listener();
}

/** Strip the base URL and the query: the path is the part that identifies the endpoint. */
export function pathFor(url: string, baseUrl: string): string {
  try {
    const parsed = new URL(url);
    return parsed.pathname;
  } catch {
    // A relative URL has no base to parse against; strip the configured prefix if present.
    const withoutBase = url.startsWith(baseUrl) ? url.slice(baseUrl.length) : url;
    const query = withoutBase.indexOf("?");
    return query === -1 ? withoutBase : withoutBase.slice(0, query);
  }
}

function methodOf(input: RequestInfo | URL, init: RequestInit | undefined): string {
  if (init?.method !== undefined) return init.method.toUpperCase();
  if (typeof input === "object" && "method" in input) {
    return String(input.method).toUpperCase();
  }
  return "GET";
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

/**
 * Wrap fetch so each call is timed and recorded.
 *
 * The response body is read from a `clone()`, never the original: a logging layer that consumes the
 * body it is logging breaks the call it is observing.
 */
export function observedFetch(
  baseUrl: string,
  inner: typeof fetch = globalThis.fetch,
): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const started = Date.now();
    const method = methodOf(input, init);
    const url = urlOf(input);
    try {
      const response = await inner(input, init);
      let code: string | null = null;
      if (!response.ok) {
        try {
          const contentType = response.headers.get("content-type") ?? "";
          if (contentType.includes("json")) {
            const body = (await response.clone().json()) as { code?: unknown };
            if (typeof body.code === "string") code = body.code;
          }
        } catch {
          // A non-JSON problem body is still a status; the code stays null.
        }
      }
      record({
        at: Date.now(),
        method,
        path: pathFor(url, baseUrl),
        status: response.status,
        code,
        durationMs: Date.now() - started,
      });
      return response;
    } catch (error) {
      record({
        at: Date.now(),
        method,
        path: pathFor(url, baseUrl),
        status: null,
        code: "network_error",
        durationMs: Date.now() - started,
      });
      throw error;
    }
  };
}

export interface CheckResult {
  readonly name: "api" | "tiles" | "glyphs";
  readonly ok: boolean;
  readonly detail: string;
  readonly durationMs: number;
}

export interface CheckEndpoints {
  readonly api: string;
  readonly tiles: string | null;
  readonly glyphs: string | null;
}

/**
 * The development connection check: the three self-hosted services the app depends on.
 *
 * The tile coordinates are one real Sétif tile (z13), not a health endpoint: the failure that cost an
 * evening was a firewall port, and a health URL that answers on 127.0.0.1 says nothing about whether
 * the PHONE can reach the tiles.
 */
export async function runConnectionCheck(
  endpoints: CheckEndpoints,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<readonly CheckResult[]> {
  const checks: { name: CheckResult["name"]; url: string | null }[] = [
    { name: "api", url: `${endpoints.api}/health/live` },
    { name: "tiles", url: endpoints.tiles === null ? null : `${endpoints.tiles}/13/4219/3210.mvt` },
    {
      name: "glyphs",
      url: endpoints.glyphs === null ? null : `${endpoints.glyphs}/NotoNaskhArabic/0-255.pbf`,
    },
  ];

  const results: CheckResult[] = [];
  for (const check of checks) {
    if (check.url === null) {
      results.push({
        name: check.name,
        ok: false,
        detail: "not configured",
        durationMs: 0,
      });
      continue;
    }
    const started = Date.now();
    try {
      const response = await fetchImpl(check.url, { method: "GET" });
      const body = await response.arrayBuffer();
      results.push({
        name: check.name,
        ok: response.ok && body.byteLength > 0,
        detail: `${String(response.status)} · ${String(body.byteLength)} B`,
        durationMs: Date.now() - started,
      });
    } catch (error) {
      results.push({
        name: check.name,
        ok: false,
        detail: error instanceof Error ? error.message : "network error",
        durationMs: Date.now() - started,
      });
    }
  }
  return results;
}
