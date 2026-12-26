/**
 * The admin API, typed at the boundary the dashboard uses.
 *
 * These routes are deliberately NOT in the published OpenAPI contract (`/v1/admin/*` is internal), so
 * the types live beside the screens that consume them rather than in `@roadhelp/api-client`. Each
 * method goes through `apiRequest`, which is what makes a 15-minute access token invisible to the
 * operator instead of a screen full of 401s.
 */

import { apiRequest } from "./session.js";
import { parseError } from "./base.js";

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as T;
}

export interface QueueItem {
  readonly providerId: string;
  readonly legalName: string;
  readonly phoneMasked: string;
  readonly providerClass: string;
  readonly status: string;
  readonly isOnline: boolean;
  readonly createdAt: string;
  readonly documents: {
    readonly pending: number;
    readonly approved: number;
    readonly rejected: number;
  };
}

export interface RequirementState {
  readonly requirementId: string;
  readonly documentType: string;
  readonly isRequired: boolean;
  readonly descriptionAr: string | null;
  readonly descriptionFr: string | null;
  readonly state:
    | "MISSING"
    | "NOT_SUBMITTED"
    | "AWAITING_REVIEW"
    | "REJECTED"
    | "EXPIRY_MISSING"
    | "EXPIRED"
    | "SATISFIED";
  readonly documentId: string | null;
  readonly expiresAt: string | null;
}

export interface ProviderVerification {
  readonly providerId: string;
  readonly providerStatus: string;
  readonly isComplete: boolean;
  readonly missingDocumentTypes: readonly string[];
  readonly requirements: readonly RequirementState[];
}

export interface AuditEntry {
  readonly id: string;
  readonly actorId: string | null;
  readonly actorRole: string | null;
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly before: unknown;
  readonly after: unknown;
  readonly createdAt: string;
}

export interface Metrics {
  readonly requests: Record<string, number>;
  readonly providers: Record<string, number>;
  readonly onlineProviders: number;
  readonly openOffers: number;
  readonly openDisputes: number;
  readonly reportedRatings: number;
  readonly today: { readonly requestsCreated: number; readonly completed: number };
}

export interface LiveRequest {
  readonly requestId: string;
  readonly status: string;
  readonly pickup: { readonly lat: number; readonly lng: number } | null;
  readonly providerName: string | null;
  readonly providerClass: string | null;
  readonly providerPosition: { readonly lat: number; readonly lng: number } | null;
}

export interface LiveProvider {
  readonly providerId: string;
  readonly legalName: string;
  readonly providerClass: string;
  readonly position: { readonly lat: number; readonly lng: number } | null;
}

export interface Tariff {
  readonly id: string;
  readonly name: string;
  readonly version: number;
  readonly currency: string;
  readonly baseFareMinor: number;
  readonly perKmMinor: number;
  readonly minFareMinor: number;
  readonly maxFareMinor: number;
  readonly cancelFeeMinor: number;
  readonly graceWindowSeconds: number;
  readonly nightSurchargeBp: number;
  readonly remoteSurchargeBp: number;
  readonly remoteThresholdKm: number;
  readonly nightWindowStartHour: number;
  readonly nightWindowEndHour: number;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
}

export type TariffDraft = Omit<
  Tariff,
  "id" | "currency" | "version" | "effectiveFrom" | "effectiveTo" | "name"
> & { readonly name?: string };

export interface DisputeItem {
  readonly requestId: string;
  readonly status: string;
  readonly stars: number | null;
  readonly report: string | null;
  readonly reportedAt: string | null;
  readonly priceTotalMinor: number | null;
  readonly currency: string | null;
  readonly providerName: string | null;
}

export interface DirectoryEntry {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  /** Full number for ADMIN+, masked for MODERATOR; absent on a non-staff view. */
  readonly phoneE164?: string;
  readonly phoneMasked?: string;
  readonly address: string | null;
  readonly wilaya: string;
  readonly status: string;
  readonly createdAt: string;
}

export async function queue(status = "PENDING"): Promise<readonly QueueItem[]> {
  const response = await apiRequest(`/admin/queue?status=${encodeURIComponent(status)}`);
  const body = await readJson<{ items: readonly QueueItem[] }>(response);
  return body.items;
}

export async function providerVerification(providerId: string): Promise<ProviderVerification> {
  return readJson<ProviderVerification>(
    await apiRequest(`/admin/providers/${encodeURIComponent(providerId)}/verification`),
  );
}

/** A short-lived read of one stored document; the caller opens the URL (MinIO or the dev adapter). */
export async function documentDownloadUrl(
  documentId: string,
): Promise<{ readonly url: string; readonly expiresAt: string }> {
  return readJson(
    await apiRequest(`/admin/documents/${encodeURIComponent(documentId)}/download-url`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  );
}

export async function reviewDocument(
  documentId: string,
  decision: "APPROVED" | "REJECTED",
  reason: string,
): Promise<unknown> {
  // `reason` is REQUIRED for a rejection and optional for an approval; sending an empty string for
  // an approval would trip the schema's minimum length, so the field is omitted when there is none.
  const body = reason.length === 0 ? { decision } : { decision, reason };
  return readJson(
    await apiRequest(`/admin/documents/${encodeURIComponent(documentId)}/review`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );
}

export async function setProviderStatus(
  providerId: string,
  status: "VERIFIED" | "SUSPENDED" | "BANNED",
  reason?: string,
): Promise<{ providerId: string; status: string; offersCancelled: number }> {
  return readJson(
    await apiRequest(`/admin/providers/${encodeURIComponent(providerId)}/status`, {
      method: "POST",
      body: JSON.stringify(reason === undefined ? { status } : { status, reason }),
    }),
  );
}

export async function audit(
  filters: {
    readonly entityType?: string;
    readonly entityId?: string;
    readonly action?: string;
    readonly offset?: number;
    readonly limit?: number;
  } = {},
): Promise<{ items: readonly AuditEntry[]; nextOffset: number | null }> {
  const params = new URLSearchParams();
  for (const key of ["entityType", "entityId", "action"] as const) {
    const value = filters[key];
    if (typeof value === "string" && value.length > 0) params.set(key, value);
  }
  if (filters.offset !== undefined) params.set("offset", String(filters.offset));
  params.set("limit", String(filters.limit ?? 50));
  return readJson(await apiRequest(`/admin/audit?${params.toString()}`));
}

export async function metrics(): Promise<Metrics> {
  return readJson<Metrics>(await apiRequest("/admin/metrics"));
}

export async function live(): Promise<{
  readonly generatedAt: string;
  readonly requests: readonly LiveRequest[];
  readonly providers: readonly LiveProvider[];
}> {
  return readJson(await apiRequest("/admin/live"));
}

export async function tariffs(): Promise<{ current: Tariff | null; versions: readonly Tariff[] }> {
  return readJson(await apiRequest("/admin/tariffs"));
}

export async function createTariff(draft: TariffDraft): Promise<Tariff> {
  // An EMPTY name is absent, not a three-character minimum failure: the API names the version when
  // the operator did not, and `name: ""` would be refused by the schema's min length.
  const body =
    draft.name === undefined || draft.name.trim().length === 0
      ? { ...draft, name: undefined }
      : draft;
  return readJson<Tariff>(
    await apiRequest("/admin/tariffs", { method: "POST", body: JSON.stringify(body) }),
  );
}

export async function disputes(): Promise<readonly DisputeItem[]> {
  const body = await readJson<{ items: readonly DisputeItem[] }>(
    await apiRequest("/admin/disputes"),
  );
  return body.items;
}

export async function transitionDispute(
  requestId: string,
  action: "open" | "resolve",
  reason: string,
): Promise<{ requestId: string; status: string }> {
  // The ROUTE is `/dispute` for "open"; `/open` does not exist. The UI's word and the API's path
  // are two different vocabularies, and this is the one place they are translated.
  const path = action === "open" ? "dispute" : "resolve";
  return readJson(
    await apiRequest(`/admin/requests/${encodeURIComponent(requestId)}/${path}`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),
  );
}

/** The moderation queue: PENDING entries, with the phone numbers the route returns to staff. */
export async function directoryQueue(): Promise<readonly DirectoryEntry[]> {
  const body = await readJson<{ items: readonly DirectoryEntry[] }>(
    await apiRequest("/admin/directory/entries?limit=50"),
  );
  return body.items;
}

export async function directoryDecision(
  entryId: string,
  decision: "approve" | "reject" | "duplicate",
  reason?: string,
  duplicateOfId?: string,
): Promise<DirectoryEntry> {
  const body =
    decision === "reject"
      ? { reason: reason ?? "" }
      : decision === "duplicate"
        ? { duplicateOfId: duplicateOfId ?? "" }
        : {};
  return readJson<DirectoryEntry>(
    await apiRequest(`/admin/directory/entries/${encodeURIComponent(entryId)}/${decision}`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );
}

// ── proposal bands and the market statistic (ADR-0017) ─────────────────────────────────────────

export interface ProposalRange {
  readonly serviceType: string;
  readonly vehicleClass: string;
  /** ADR-0018: optional band, OFF by default; turning it on enforces minBp..maxBp. */
  readonly enabled: boolean;
  readonly minBp: number;
  readonly maxBp: number;
  readonly updatedAt: string;
}

export interface MarketStatRow {
  readonly vehicleClass: string;
  readonly distanceBand: string;
  readonly region: string;
  readonly series: "proposed" | "selected";
  readonly proposalCount: number;
  readonly providerCount: number;
  readonly published: boolean;
  readonly meanTotalMinor: number | null;
  readonly medianTotalMinor: number | null;
  readonly meanPerKmMinor: number | null;
  readonly medianPerKmMinor: number | null;
  readonly generatedAt: string;
}

export async function proposalRanges(): Promise<readonly ProposalRange[]> {
  const body = await readJson<{ ranges: readonly ProposalRange[] }>(
    await apiRequest("/admin/proposal-ranges"),
  );
  return body.ranges;
}

export async function updateProposalRange(
  serviceType: string,
  vehicleClass: string,
  enabled: boolean,
  minBp: number,
  maxBp: number,
): Promise<ProposalRange> {
  return readJson<ProposalRange>(
    await apiRequest(
      `/admin/proposal-ranges/${encodeURIComponent(serviceType)}/${encodeURIComponent(vehicleClass)}`,
      { method: "PUT", body: JSON.stringify({ enabled, minBp, maxBp }) },
    ),
  );
}

export async function marketStats(): Promise<{
  readonly available: boolean;
  readonly generatedAt: string | null;
  readonly windowDays: number;
  readonly cells: readonly MarketStatRow[];
}> {
  return readJson(await apiRequest("/admin/market-stats"));
}
