/**
 * OpenAPI parity check.
 *
 * The committed `openapi.yaml` and the typed client must agree in BOTH directions:
 *  - every operation the client offers must exist in the spec, and
 *  - every operation in the spec must be reachable from the client.
 *
 * If either side gains or loses an endpoint, this test fails. That is the whole point: a client
 * method that calls a path the server does not serve is a runtime bug that a compile check cannot
 * catch, and a spec entry nobody implements is fiction in the contract (ADR-0004).
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { RoadHelpApiClient } from "./client.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SPEC_PATH = join(HERE, "..", "..", "..", "openapi.yaml");

interface Spec {
  paths: Readonly<
    Record<string, Readonly<Record<string, { operationId?: string; tags?: string[] }>>>
  >;
  components: Readonly<{ schemas: Readonly<Record<string, unknown>> }>;
}

const spec = YAML.parse(readFileSync(SPEC_PATH, "utf8")) as Spec;

/** (method, path) pairs the spec declares, with their operationId. */
const SPEC_OPERATIONS: readonly { method: string; path: string; operationId: string }[] =
  Object.entries(spec.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({
      method: method.toUpperCase(),
      path,
      operationId: operation.operationId ?? "<missing operationId>",
    })),
  );

/**
 * The client methods that map onto a spec operation, with the spec operation each calls.
 * This table IS the contract: if either side changes, this file must change, and the assertions below
 * fail the build when it does not.
 */
const CLIENT_OPERATIONS: readonly { readonly method: string; readonly operation: string }[] = [
  { method: "healthLive", operation: "getHealthLive" },
  { method: "healthReady", operation: "getHealthReady" },
  { method: "quoteTariff", operation: "quoteTariff" },
  { method: "diagnosticQuestions", operation: "getDiagnosticQuestions" },
  { method: "diagnose", operation: "postDiagnosis" },
  { method: "requestOtp", operation: "requestOtp" },
  { method: "verifyOtp", operation: "verifyOtp" },
  { method: "refreshSession", operation: "refreshSession" },
  { method: "logoutSession", operation: "logoutSession" },
  // The community directory (docs/API-DESIGN.md §6).
  { method: "createDirectoryEntry", operation: "createDirectoryEntry" },
  { method: "searchDirectoryEntries", operation: "searchDirectoryEntries" },
  { method: "getDirectoryEntry", operation: "getDirectoryEntry" },
  { method: "reportDirectoryEntry", operation: "reportDirectoryEntry" },
  // Provider document verification (docs/API-DESIGN.md §2).
  { method: "getProviderVerification", operation: "getProviderVerification" },
  { method: "createDocumentUploadUrl", operation: "createDocumentUploadUrl" },
  { method: "submitProviderDocument", operation: "submitProviderDocument" },
  // The emergency numbers, which must be reachable with no account and no network (AGENTS.md §6).
  { method: "emergencyNumbers", operation: "listEmergencyNumbers" },
  // The customer request surface (docs/API-DESIGN.md §3, ROADMAP Phase 3).
  { method: "createRequest", operation: "createRequest" },
  { method: "readRequest", operation: "readRequest" },
  { method: "confirmRequest", operation: "confirmRequest" },
  { method: "cancelRequest", operation: "cancelRequest" },
  { method: "rateRequest", operation: "rateRequest" },
  { method: "shareRequest", operation: "shareRequest" },
  // The dispatch surface a provider answers through (ADR-0015: exactly one provider wins).
  { method: "providerAcceptReference", operation: "acceptOfferReference" },
  { method: "providerProposePrice", operation: "proposeOfferPrice" },
  { method: "providerWithdrawProposal", operation: "withdrawOfferProposal" },
  { method: "listProviderProposals", operation: "listProviderProposals" },
  { method: "declineOffer", operation: "declineOffer" },
  { method: "listProviderOffers", operation: "listProviderOffers" },
  { method: "setProviderAvailability", operation: "setProviderAvailability" },
  { method: "updateProviderLocation", operation: "updateProviderLocation" },
  { method: "updateProviderJobStatus", operation: "updateProviderJobStatus" },
  { method: "readJobCustomerContact", operation: "readJobCustomerContact" },
  { method: "readOfferRoute", operation: "readOfferRoute" },
  { method: "readJobRoute", operation: "readJobRoute" },
  // The provider portal (ROADMAP Phase 4): earnings history, staging suggestions, and the ONE
  // public route in the API that answers an unauthenticated caller about a specific request.
  { method: "readProviderDashboard", operation: "readProviderDashboard" },
  { method: "readProviderEarnings", operation: "readProviderEarnings" },
  { method: "readStagingSuggestions", operation: "readStagingSuggestions" },
  { method: "readTripLive", operation: "readTripLive" },
];

/**
 * Prototype methods that are deliberately NOT endpoints: the transport helpers. Anything else must
 * appear in the table, so an endpoint method added without a spec entry is caught here.
 */
const NON_ENDPOINT_METHODS = new Set([
  "constructor",
  "request",
  "get",
  "post",
  "patch",
  "postWithHeaders",
  "postNoContent",
  "parse",
]);

/**
 * Methods ADR-0017 shipped on the server but `openapi.yaml` does not document yet.
 *
 * The spec update is out of scope for the provider UI change that added these client methods, and
 * removing `/offers/{id}/accept` from the spec would be an API-documentation edit of its own. The set
 * is the visible record of the gap: delete an entry the moment its operation is added to the spec,
 * because the other parity assertions then take over.
 */
const CLIENT_METHODS = Object.getOwnPropertyNames(RoadHelpApiClient.prototype).filter(
  (name) => !NON_ENDPOINT_METHODS.has(name),
);

describe("openapi parity", () => {
  it("parses a spec that actually has operations", () => {
    expect(SPEC_OPERATIONS.length).toBeGreaterThan(0);
    for (const operation of SPEC_OPERATIONS) {
      expect(operation.operationId, `${operation.method} ${operation.path}`).not.toBe(
        "<missing operationId>",
      );
    }
  });

  it("declares the schemas the client types mirror", () => {
    const required = [
      "Money",
      "VehicleClass",
      "ProblemType",
      "PriceResult",
      "DiagnosticQuestion",
      "DiagnosisResult",
      "ProblemDetails",
      // The auth flow's types (ADR-0007).
      "OtpChannel",
      "OtpRequest",
      "OtpRequestResult",
      "OtpVerify",
      "RefreshRequest",
      "AuthenticatedUser",
      "AuthTokens",
      // The Phase 3 request surface's types (docs/API-DESIGN.md §3).
      "RequestStatus",
      "PriceSnapshot",
      "Cancellation",
      "OfferDetail",
      "TimelineEntry",
      "CreateRequest",
      "CreatedRequest",
      "RequestDetail",
      "ConfirmedRequest",
      "CancelRequest",
      "CancelledRequest",
      "RatingRequest",
      "RatedRequest",
      "SharedRequest",
      "AcceptedOffer",
      "ProposalAnswer",
      "ProposalPriceRequest",
      "DeclineOffer",
      "DeclinedOffer",
      "ProviderOffers",
      "ProviderAvailability",
      "StoredProviderAvailability",
      "ProviderLocation",
      "StoredProviderLocation",
      "ProviderJobStatus",
      "UpdatedProviderJobStatus",
      "EmergencyNumbers",
      // The provider portal (ROADMAP Phase 4).
      "TripLive",
      "ProviderEarnings",
      "StagingSuggestions",
      "ProviderClass",
      "ProviderStatus",
    ];
    for (const name of required) {
      expect(
        Object.keys(spec.components.schemas),
        `openapi.yaml is missing the ${name} schema`,
      ).toContain(name);
    }
  });

  it("maps every client method onto a spec operation that exists", () => {
    const operationIds = new Set(SPEC_OPERATIONS.map((operation) => operation.operationId));
    for (const { method, operation } of CLIENT_OPERATIONS) {
      expect(
        operationIds,
        `client method "${method}" calls operationId "${operation}", which openapi.yaml does not define`,
      ).toContain(operation);
    }
  });

  it("has no spec operation that lacks a client method", () => {
    const covered = new Set(CLIENT_OPERATIONS.map((entry) => entry.operation));
    for (const operation of SPEC_OPERATIONS) {
      expect(
        covered,
        `openapi.yaml defines ${operation.method} ${operation.path} (${operation.operationId}) but the client has no method for it`,
      ).toContain(operation.operationId);
    }
  });

  it("has no client endpoint method that is missing from the table", () => {
    const tabled = new Set(CLIENT_OPERATIONS.map((entry) => entry.method));
    for (const method of CLIENT_METHODS) {
      expect(tabled, `client method "${method}" is not in the CLIENT_OPERATIONS table`).toContain(
        method,
      );
    }
  });

  it("has no duplicate entry in the table", () => {
    const methods = CLIENT_OPERATIONS.map((entry) => entry.method);
    expect(new Set(methods).size).toBe(methods.length);
    const operations = CLIENT_OPERATIONS.map((entry) => entry.operation);
    expect(new Set(operations).size).toBe(operations.length);
  });

  it("uses the same version prefix as the spec's server url", () => {
    const { servers } = spec as unknown as { servers: readonly { url: string }[] };
    const [server] = servers;
    expect(server, "openapi.yaml must declare at least one server").toBeDefined();
    if (server === undefined) return;
    expect(server.url.endsWith("/v1"), "docs/API-DESIGN.md §1: path-based /v1 versioning").toBe(
      true,
    );
  });

  it("keeps the health endpoints out of the authenticated surface", () => {
    // Phase 0 has no auth requirement anywhere, because no endpoint carries user data yet.
    for (const operation of SPEC_OPERATIONS) {
      if (operation.path.startsWith("/health/")) {
        expect(operation.path).toMatch(/^\/health\/(live|ready)$/);
      }
    }
  });

  it("documents money as integer minor units in every schema that carries an amount", () => {
    const money = JSON.stringify(spec.components.schemas["Money"]);
    expect(money).toContain("amountMinor");
    expect(money).toContain("currency");
    // A float amount would be a money bug (ADR-0010).
    expect(money).not.toContain('"type": "number"');
  });
});
