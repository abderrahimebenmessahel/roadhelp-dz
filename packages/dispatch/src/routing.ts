/**
 * The routing port and its OSRM adapter (ADR-0011).
 *
 * Self-hosted OSRM only: the public OSRM demo server is rate-limited to a handful of requests and
 * must never be used in production. When OSRM is unreachable this adapter does NOT fall back
 * silently — `StraightLineRouting` is a separate, explicitly-named adapter a caller must construct.
 * A silent straight-line distance is how a quote becomes a lie.
 */

export interface RouteRequest {
  readonly from: { readonly lat: number; readonly lng: number };
  readonly to: { readonly lat: number; readonly lng: number };
}

export interface RouteResult {
  readonly distanceMeters: number;
  readonly durationSeconds: number;
  /** `osrm` = real roads, `straight-line` = the degraded fallback (must be traceable). */
  readonly source: "osrm" | "straight-line";
}

export interface RoutingPort {
  route(request: RouteRequest): Promise<RouteResult>;
  readonly id: string;
}

export interface OsrmOptions {
  readonly baseUrl: string;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
  readonly fetchImpl?: typeof fetch;
  /**
   * How long a computed route may be reused, in seconds. 0 disables the cache.
   *
   * The cache exists because dispatch asks OSRM about the same handful of provider positions on
   * every round of every nearby request: without it, twenty candidates mean twenty HTTP calls per
   * round, and the same call is paid again seconds later by the next request. Coordinates are keyed
   * to ~1 m so a slightly different ping still hits.
   */
  readonly cacheTtlSeconds?: number;
  /** Entries kept before the oldest is evicted, so a long-lived process cannot grow without bound. */
  readonly cacheMaxEntries?: number;
}

interface OsrmRouteResponse {
  code?: string;
  routes?: { distance?: number; duration?: number }[];
}

export const DEGRADED = "straight-line";
export const EARTH_RADIUS_METERS = 6371008.8;

/** Great-circle distance, used only by the degraded adapter. */
export function straightLine(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const radians = (degrees: number): number => (degrees * Math.PI) / 180;
  const dLat = radians(b.lat - a.lat);
  const dLng = radians(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The cache key: both endpoints rounded to 5 decimals (~1.1 m at Algeria's latitudes), so two pings
 * that differ by centimetres share one entry and a genuinely different location does not.
 */
function cacheKey(request: RouteRequest): string {
  return (
    `${request.from.lat.toFixed(5)},${request.from.lng.toFixed(5)}` +
    `>${request.to.lat.toFixed(5)},${request.to.lng.toFixed(5)}`
  );
}

/** Thrown when OSRM cannot be reached, so the caller must degrade explicitly. */
export class RoutingUnavailableError extends Error {
  /**
   * `reason`, not `cause`: `cause` is a reserved Error option and naming a field that would make the
   * compiler demand an `override` modifier.
   */
  constructor(
    readonly url: string,
    readonly reason: unknown,
  ) {
    super(
      `routing is unavailable at ${url}: ${reason instanceof Error ? reason.message : String(reason)}`,
    );
    this.name = "RoutingUnavailableError";
  }
}

export class OsrmRouting implements RoutingPort {
  readonly id = "osrm";
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly cacheTtlMs: number;
  private readonly cacheMaxEntries: number;
  private readonly cache = new Map<
    string,
    { readonly expiresAt: number; readonly result: RouteResult }
  >();

  constructor(private readonly options: OsrmOptions) {
    this.timeoutMs = options.timeoutMs ?? 2_500;
    this.maxRetries = options.maxRetries ?? 2;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.cacheTtlMs = (options.cacheTtlSeconds ?? 86_400) * 1_000;
    this.cacheMaxEntries = options.cacheMaxEntries ?? 5_000;
  }

  async route(request: RouteRequest): Promise<RouteResult> {
    const base = this.options.baseUrl.replace(/\/+$/, "");
    const url =
      `${base}/route/v1/driving/` +
      `${request.from.lng},${request.from.lat};${request.to.lng},${request.to.lat}?overview=false`;

    const key = cacheKey(request);
    const cached = this.cached(key);
    if (cached !== null) return cached;

    let lastError: unknown = null;
    for (let attempt = 1; attempt <= this.maxRetries; attempt += 1) {
      try {
        const response = await this.fetchWithTimeout(url);
        if (!response.ok) throw new Error(`OSRM returned HTTP ${String(response.status)}`);
        const payload = (await response.json()) as OsrmRouteResponse;
        const route = payload.routes?.[0];
        if (payload.code !== "Ok" || route === undefined) {
          throw new Error(`OSRM answered with code "${String(payload.code)}"`);
        }
        const { distance, duration } = route;
        if (typeof distance !== "number" || typeof duration !== "number") {
          throw new Error("OSRM returned a route without a numeric distance and duration");
        }
        const result: RouteResult = {
          distanceMeters: distance,
          durationSeconds: duration,
          source: "osrm",
        };
        this.remember(key, result);
        return result;
      } catch (error) {
        lastError = error;
      }
    }
    throw new RoutingUnavailableError(url, lastError);
  }

  /** A cached route, or null when there is no live entry. Expired entries are dropped on read. */
  private cached(key: string): RouteResult | null {
    if (this.cacheTtlMs <= 0) return null;
    const entry = this.cache.get(key);
    if (entry === undefined) return null;
    if (entry.expiresAt <= Date.now()) {
      this.cache.delete(key);
      return null;
    }
    return entry.result;
  }

  private remember(key: string, result: RouteResult): void {
    if (this.cacheTtlMs <= 0) return;
    // Re-inserting moves an entry to the newest position, so the first key is always the oldest.
    this.cache.delete(key);
    this.cache.set(key, { expiresAt: Date.now() + this.cacheTtlMs, result });
    // The one cast in this file: `Map.keys().next().value` is typed `string | undefined` even though
    // the loop condition guarantees an entry exists. Asserting it here keeps eviction branch-free, so
    // a "defensive" undefined case cannot quietly become dead code that hides an unbounded cache.
    while (this.cache.size > this.cacheMaxEntries) {
      this.cache.delete(this.cache.keys().next().value as string);
    }
  }

  private async fetchWithTimeout(url: string): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(url, { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * The degraded adapter. Every result is marked so a quote computed from it is traceable.
 *
 * The method is not `async` because there is nothing to await; it returns a resolved promise so the
 * port stays honest.
 */
export class StraightLineRouting implements RoutingPort {
  readonly id = DEGRADED;

  route(request: RouteRequest): Promise<RouteResult> {
    const distanceMeters = straightLine(request.from, request.to);
    // 60 km/h on the straight line — a guess, and labelled as one by `source`.
    const durationSeconds = (distanceMeters / 1000) * 60;
    return Promise.resolve({ distanceMeters, durationSeconds, source: DEGRADED });
  }
}

/** A constant route, for tests that must not depend on OSRM. */
export class FixedRouting implements RoutingPort {
  readonly id: string;

  constructor(
    private readonly fixed: RouteResult,
    id = "fixed",
  ) {
    this.id = id;
  }

  // The parameter is accepted and ignored on purpose: a fixed route must satisfy the port.
  route(_request: RouteRequest): Promise<RouteResult> {
    return Promise.resolve(this.fixed);
  }
}
