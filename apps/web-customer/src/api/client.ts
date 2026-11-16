/**
 * The API client for the customer PWA.
 *
 * Everything this app knows about the network lives here: the base URL, the JSON shape, the error
 * shape, and — most importantly — the idempotency key every write carries. The key is minted on the
 * device and persisted with the request in the offline queue, so a retry after a dead connection
 * maps to the SAME request on the server (ROADMAP Phase 3, B-17).
 *
 * It never sends a price: the server computes it, and the client only reads it (AGENTS.md §6,
 * ADR-0010).
 */

import type {
  Locale,
  ProblemType,
  RequestStatus,
  ServiceType,
  VehicleClass,
} from "@roadhelp/shared";

/** Where the API lives. Same-origin by default, so the service worker can cache it. */
export const API_BASE_URL: string = import.meta.env.VITE_API_URL ?? "http://localhost:4000/v1";

/** A geographic point, in the API's shape. */
export interface GeoPoint {
  readonly lat: number;
  readonly lng: number;
}

/**
 * Format a minor-unit amount in the locale, with its currency.
 *
 * Locale-formatted per the constitution (§8): an Algerian driver reads prices in the digits and
 * separators their phone is set to, not in en-US because a developer wrote the formatter first.
 */
export function formatMoney(minor: number, currency: string, locale: Locale): string {
  const value = new Intl.NumberFormat(locale === "ar" ? "ar-DZ" : "fr-DZ").format(minor / 100);
  return `${value} ${currency}`;
}

/** What the server said a request costs. The client never computes this. */
export interface PriceSnapshot {
  readonly totalMinor: number;
  readonly currency: string;
  readonly distanceMeters: number;
  readonly capApplied: boolean;
}

/** A request as the server reports it. */
export interface RequestRecord {
  readonly id: string;
  readonly status: RequestStatus;
  readonly problemType?: ProblemType;
  readonly vehicleClass?: VehicleClass;
  readonly price?: PriceSnapshot;
  readonly replayed?: boolean;
  readonly createdAt?: string;
  /** The offers made for this request, when the caller may see them. */
  readonly offers?: readonly {
    readonly id: string;
    readonly rank: number | null;
    readonly status: string;
    readonly etaSeconds: number | null;
    readonly providerName: string | null;
  }[];
  readonly timeline?: readonly {
    readonly from: RequestStatus | null;
    readonly to: RequestStatus;
    readonly at: Date;
    readonly reason: string | null;
  }[];
  /**
   * What cancelling this request would cost, as the tariff computes it.
   *
   * The server decides this and the client only shows it: a fee the browser worked out for itself is
   * a fee the platform cannot stand behind (docs/API-DESIGN.md §3).
   */
  readonly cancellation?: Cancellation;
}

/** The cancellation rules, as the server reports them. */
export interface Cancellation {
  readonly policy: string;
  readonly feeMinor: number;
  readonly currency: string;
  readonly labelKey: string;
}

/** A provider's position, as the realtime stream reports it. */
export interface ProviderPosition {
  readonly requestId: string;
  readonly providerId: string;
  readonly lat: number;
  readonly lng: number;
  readonly at: string;
}

/** The error the API answers with: RFC 7807, never a stack trace. */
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

/** The token the PWA holds. Written by the Phase 4 auth flow; empty until then. */
export function accessToken(): string | null {
  try {
    return window.localStorage.getItem("roadhelp.accessToken");
  } catch {
    return null;
  }
}

function headers(extra: Record<string, string> = {}): Record<string, string> {
  const token = accessToken();
  return {
    "content-type": "application/json",
    ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    ...extra,
  };
}

async function parseError(response: Response): Promise<ApiError> {
  let code = "unknown";
  let detail = `the API answered ${String(response.status)}`;
  try {
    const body = (await response.json()) as { code?: unknown; detail?: unknown };
    if (typeof body.code === "string") code = body.code;
    if (typeof body.detail === "string") detail = body.detail;
  } catch {
    // A non-JSON body (a proxy error page) must still surface as an ApiError with the status.
  }
  return new ApiError(response.status, code, detail);
}

/** Mint the key the device persists with the request. */
export function mintIdempotencyKey(): string {
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return random;
}

/** Create a request. The price comes back from the server, never the other way round. */
export async function createRequest(
  body: {
    problemType: ProblemType;
    vehicleClass: VehicleClass;
    pickup: GeoPoint;
    pickupManual: boolean;
    destination?: GeoPoint | undefined;
  },
  idempotencyKey: string,
): Promise<RequestRecord> {
  const response = await fetch(`${API_BASE_URL}/requests`, {
    method: "POST",
    headers: headers({ "idempotency-key": idempotencyKey }),
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as RequestRecord;
}

/** Confirm a priced request, which starts the dispatch. */
export async function confirmRequest(id: string): Promise<RequestRecord> {
  const response = await fetch(`${API_BASE_URL}/requests/${encodeURIComponent(id)}/confirm`, {
    method: "POST",
    headers: headers(),
  });
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as RequestRecord;
}

/** The authoritative state of a request, which a reconnect re-syncs from. */
export async function readRequest(id: string): Promise<RequestRecord> {
  const response = await fetch(`${API_BASE_URL}/requests/${encodeURIComponent(id)}`, {
    headers: headers(),
  });
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as RequestRecord;
}

/** Cancel a request. The server owns the fee rules; the client only shows them. */
export async function cancelRequest(id: string, reason: string): Promise<RequestRecord> {
  const response = await fetch(`${API_BASE_URL}/requests/${encodeURIComponent(id)}/cancel`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ reason }),
  });
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as RequestRecord;
}

/** Rate a finished job. */
export async function rateRequest(
  id: string,
  stars: number,
  report: string | null,
): Promise<RequestRecord> {
  const response = await fetch(`${API_BASE_URL}/requests/${encodeURIComponent(id)}/rating`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ stars, report }),
  });
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as RequestRecord;
}

/**
 * A share link for the trip.
 *
 * The SERVER mints the token (16 random bytes, four-hour expiry), so the link is unguessable and it
 * expires: the recipient's page shows the provider's name, the vehicle class and a coarse position —
 * never a phone number or an exact address. A client-side link would be a guessable identifier.
 */
export async function shareLink(id: string): Promise<string | null> {
  const response = await fetch(`${API_BASE_URL}/requests/${encodeURIComponent(id)}/share`, {
    method: "POST",
    headers: headers(),
  });
  if (!response.ok) return null;
  const body = (await response.json()) as { url?: unknown };
  return typeof body.url === "string" ? body.url : null;
}

/** One emergency number as the deployment configured it (AGENTS.md §6). */
export interface EmergencyNumberEntry {
  readonly phone: string;
  readonly labelAr: string;
  readonly labelFr: string;
  readonly telUrl: string;
}

/**
 * The emergency numbers, from configuration (AGENTS.md §6: never hard-coded in the UI).
 *
 * The labels come back in BOTH languages, so the app resolves one by the active locale: a driver who
 * switches to French reads the French label for the configured number, and a service the platform
 * adds later needs no client release.
 */
export async function emergencyNumbers(): Promise<readonly EmergencyNumberEntry[]> {
  const response = await fetch(`${API_BASE_URL}/emergency-numbers`, { headers: headers() });
  if (!response.ok) throw await parseError(response);
  const body = (await response.json()) as {
    items?: readonly {
      label?: unknown;
      labelAr?: unknown;
      labelFr?: unknown;
      phone?: unknown;
      telUrl?: unknown;
    }[];
  };
  return (body.items ?? [])
    .filter((item) => typeof item.phone === "string")
    .map((item) => {
      const phone = String(item.phone);
      // `label` is the deployment's own default-language label. It is only read when the
      // language-specific field is missing, and it is only used when it is a STRING: a response
      // whose shape changed must not put "[object Object]" in front of a driver dialling 14.
      const fallback = typeof item.label === "string" ? item.label : phone;
      return {
        phone,
        labelAr: typeof item.labelAr === "string" ? item.labelAr : fallback,
        labelFr: typeof item.labelFr === "string" ? item.labelFr : fallback,
        telUrl: typeof item.telUrl === "string" ? item.telUrl : `tel:${phone}`,
      };
    });
}

/**
 * Where the launch region's tiles are read from: SAME ORIGIN, by default.
 *
 * A PMTiles read is a `fetch`, so it falls under CSP `connect-src`. Pointing this at a second origin
 * (the `tileserver` container's `127.0.0.1:8081`) would mean naming that origin in the policy in
 * every deployment, forever — the map would break in any environment whose address was not
 * anticipated. A relative URL keeps the request same-origin, so `'self'` is enough.
 *
 * In the compose stack the app's own nginx proxies `/tiles/` to the tileserver
 * (`apps/web-customer/nginx/default.conf`); in dev, Vite proxies it (`vite.config.ts`). Both keep the
 * bytes on the tileserver's bind mount, so rebuilding the tiles does not rebuild the app.
 *
 * `VITE_TILES_URL` remains the override for a deployment that serves the archive from elsewhere —
 * which then needs that origin in `connect-src`, recorded in the ADR when it happens.
 */
export const TILES_URL: string = import.meta.env.VITE_TILES_URL ?? "/tiles/region.pmtiles";

/** The map style: the archive's own metadata, not a hand-written copy of it. */
export const MAP_STYLE: string = `${TILES_URL.replace(/\.pmtiles$/, "")}/style.json`;

export type { ProblemType, RequestStatus, ServiceType, VehicleClass };
