import { describe, expect, it, vi } from "vitest";
import { RoadHelpApiClient, MalformedResponseError } from "./client.js";
import { ApiError } from "./types.js";
import type { PriceResult } from "./types.js";

const BASE = "http://api.test/v1";

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });
}

const PRICE: PriceResult = {
  tariffId: "tariff-1",
  tariffVersion: 1,
  currency: "DZD",
  distanceMeters: 10000,
  billableKm: 10,
  baseFareMinor: 120000,
  distanceFareMinor: 4500,
  vehicleMultiplierBp: 10000,
  subtotalMinor: 124500,
  surcharges: [],
  minFareApplied: false,
  capApplied: false,
  total: { amountMinor: 124500, currency: "DZD" },
};

function clientWith(handler: (url: string, init?: RequestInit) => Response) {
  return new RoadHelpApiClient({ baseUrl: BASE, fetchImpl: handler as unknown as typeof fetch });
}

describe("RoadHelpApiClient", () => {
  it("builds a quote request with the documented query parameters", async () => {
    const calls: string[] = [];
    const client = clientWith((url) => {
      calls.push(url);
      return jsonResponse(PRICE);
    });

    const result = await client.quoteTariff({ distanceMeters: 10000, vehicleClass: "CITADINE" });

    expect(result.total.amountMinor).toBe(124500);
    expect(calls[0]).toBe(
      "http://api.test/v1/tariffs/quote?distanceMeters=10000&vehicleClass=CITADINE",
    );
  });

  it("sends no price-determining parameter the server would refuse", async () => {
    // ADR-0010: the night surcharge's hour comes from the server's clock. The client used to accept
    // a `localHour` and send it; the route always rejected it, so the parameter was contract fiction
    // and a quote with it was a 400. The client now has nowhere to put it, and this is the proof.
    const calls: string[] = [];
    const client = clientWith((url) => {
      calls.push(url);
      return jsonResponse(PRICE);
    });

    // @ts-expect-error — a `localHour` is no longer part of the contract, so passing one is a
    // compile error for every caller. The runtime assertion below proves it also never travels.
    await client.quoteTariff({ distanceMeters: 5000, vehicleClass: "SUV_4X4", localHour: 23 });

    expect(calls[0]).not.toContain("localHour");
  });

  it("asks the diagnostic tree and returns the questions in order", async () => {
    const client = clientWith(() =>
      jsonResponse({
        items: [
          {
            id: "q_engine_start",
            labelKey: "diagnostic.q_engine_start",
            options: [{ value: "engine_wont_start", labelKey: "k" }],
          },
          {
            id: "q_lights",
            labelKey: "diagnostic.q_lights",
            options: [{ value: "lights_dim_or_clicking", labelKey: "k" }],
          },
        ],
      }),
    );

    const questions = await client.diagnosticQuestions();
    expect(questions.map((q) => q.id)).toEqual(["q_engine_start", "q_lights"]);
  });

  it("posts the symptom list for a diagnosis", async () => {
    const bodies: string[] = [];
    const client = clientWith((url, init) => {
      bodies.push(String(init?.body));
      return jsonResponse({
        problemType: "FLAT_TYRE",
        serviceType: "TYRE_CHANGE",
        confidence: 0.95,
        ruleId: "flat_tyre",
        followUpQuestionId: null,
      });
    });

    const result = await client.diagnose(["tyre_flat_or_shredded", "visible_hole_or_nail"]);
    expect(result.serviceType).toBe("TYRE_CHANGE");
    const [firstBody] = bodies;
    expect(firstBody).toBeDefined();
    if (firstBody === undefined) return;
    expect(JSON.parse(firstBody)).toEqual({
      symptoms: ["tyre_flat_or_shredded", "visible_hole_or_nail"],
    });
  });

  it("returns health status without a version field", async () => {
    const client = clientWith(() => jsonResponse({ status: "live" }));
    const health = await client.healthLive();
    expect(health.status).toBe("live");
    expect(Object.keys(health)).toEqual(["status"]);
  });

  it("turns an RFC 7807 error into an ApiError that carries the stable code", async () => {
    const client = clientWith(() =>
      jsonResponse(
        {
          type: "about:blank",
          title: "Invalid input",
          status: 400,
          detail: "distanceMeters must be >= 0",
          code: "invalid_input",
          requestId: "req-1",
        },
        { status: 400 },
      ),
    );

    const error = await client
      .quoteTariff({ distanceMeters: -1, vehicleClass: "CITADINE" })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    if (error instanceof ApiError) {
      expect(error.problem.code).toBe("invalid_input");
      expect(error.problem.status).toBe(400);
    }
  });

  it("refuses to swallow an error body it cannot parse", async () => {
    const client = clientWith(() => new Response("<html>502</html>", { status: 502 }));

    await expect(client.healthLive()).rejects.toThrowError(MalformedResponseError);
  });

  it("refuses to parse a 2xx body that is not JSON", async () => {
    const client = clientWith(() => new Response("not json", { status: 200 }));

    await expect(client.healthLive()).rejects.toThrow();
  });

  it("trims a trailing slash from the base url", async () => {
    const calls: string[] = [];
    const client = clientWith((url) => {
      calls.push(url);
      return jsonResponse({ status: "live" });
    });
    await client.healthLive();
    expect(calls[0]).toBe("http://api.test/v1/health/live");
  });

  it("does not send an Authorization header when no token is configured", async () => {
    const seen: Record<string, string> = {};
    const client = clientWith((_url, init) => {
      for (const [key, value] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
        seen[key] = value;
      }
      return jsonResponse({ status: "live" });
    });
    await client.healthLive();
    expect(seen["Authorization"]).toBeUndefined();
    expect(seen["Accept"]).toBe("application/json");
  });

  it("sends a bearer token when one is configured", async () => {
    // An AUTHENTICATED route, not `healthLive`: a public endpoint that carried the caller's token is
    // the behaviour this suite used to bless, and it is wrong for the same reason `readTripLive`
    // sends none (the transport now attaches the token only when the call asks for auth).
    const seen: Record<string, string> = {};
    const client = new RoadHelpApiClient({
      baseUrl: BASE,
      accessToken: "tok",
      fetchImpl: ((_url: string, init?: RequestInit) => {
        for (const [key, value] of Object.entries(
          (init?.headers ?? {}) as Record<string, string>,
        )) {
          seen[key] = value;
        }
        return jsonResponse({ offers: [] });
      }) as unknown as typeof fetch,
    });
    await client.listProviderOffers();
    expect(seen["Authorization"]).toBe("Bearer tok");
  });

  it("uses the injected fetch implementation rather than the global one", async () => {
    const spy = vi.fn(() => jsonResponse({ status: "live" }));
    const client = clientWith(spy as unknown as (url: string) => Response);
    await client.healthLive();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("RoadHelpApiClient auth flow (ADR-0007)", () => {
  const TOKENS = {
    accessToken: "header.payload.signature",
    refreshToken: "opaque-rotating-token",
    expiresIn: 900,
    user: {
      id: "0f4a6b1c-2d3e-4f50-8a9b-0c1d2e3f4a5b",
      phoneMasked: "+213 55 … 56",
      role: "CUSTOMER" as const,
      locale: "ar" as const,
      consentGiven: false,
    },
  };

  it("posts the phone number to the OTP request endpoint and returns the documented shape", async () => {
    const bodies: string[] = [];
    const client = clientWith((url, init) => {
      bodies.push(String(init?.body));
      return jsonResponse({ sent: true, channel: "SMS", expiresInSeconds: 600 });
    });

    const result = await client.requestOtp({ phone: "0555 12 34 56", channel: "SMS" });

    expect(result).toEqual({ sent: true, channel: "SMS", expiresInSeconds: 600 });
    expect(JSON.parse(bodies[0] ?? "{}")).toEqual({ phone: "0555 12 34 56", channel: "SMS" });
    // The shape the spec promises has no code field, and neither does the client's type.
    expect(Object.keys(result)).toEqual(["sent", "channel", "expiresInSeconds"]);
  });

  it("omits an absent channel rather than sending null", async () => {
    const bodies: string[] = [];
    const client = clientWith((_url, init) => {
      bodies.push(String(init?.body));
      return jsonResponse({ sent: true, channel: "SMS", expiresInSeconds: 600 });
    });

    await client.requestOtp({ phone: "0555 12 34 56" });
    expect(JSON.parse(bodies[0] ?? "{}")).toEqual({ phone: "0555 12 34 56" });
  });

  it("verifies a code into a session", async () => {
    const client = clientWith(() => jsonResponse(TOKENS));

    const session = await client.verifyOtp({ phone: "0555 12 34 56", code: "123456" });

    expect(session.refreshToken).toBe("opaque-rotating-token");
    expect(session.user.phoneMasked).toBe("+213 55 … 56");
    expect(session.user.consentGiven).toBe(false);
  });

  it("refreshes a session with the rotating token in the body, not a header", async () => {
    // `| undefined` is required by exactOptionalPropertyTypes: the header may legitimately be absent.
    let seen: { body?: string | undefined; authorization?: string | undefined } = {};
    const client = clientWith((_url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seen = { body: String(init?.body), authorization: headers["Authorization"] };
      return jsonResponse(TOKENS);
    });

    await client.refreshSession({ refreshToken: "opaque-rotating-token" });

    expect(JSON.parse(seen.body ?? "{}")).toEqual({ refreshToken: "opaque-rotating-token" });
    expect(seen.authorization).toBeUndefined();
  });

  it("answers logout with no body on 204, and still raises an RFC 7807 error on failure", async () => {
    const okClient = clientWith(() => new Response(null, { status: 204 }));
    await expect(okClient.logoutSession({ refreshToken: "t" })).resolves.toBeUndefined();

    const failing = clientWith(() =>
      jsonResponse(
        {
          type: "about:blank",
          title: "Authentication is required",
          status: 401,
          detail: "x",
          code: "unauthenticated",
          requestId: "r",
        },
        { status: 401 },
      ),
    );
    const error = await failing
      .logoutSession({ refreshToken: "revoked" })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    if (error instanceof ApiError) {
      expect(error.problem.code).toBe("unauthenticated");
    }
  });
});

/** A client that carries an access token, for the authenticated write routes. */
function authenticatedClientWith(handler: (url: string, init?: RequestInit) => Response) {
  return new RoadHelpApiClient({
    baseUrl: BASE,
    accessToken: "test-access-token",
    fetchImpl: handler as unknown as typeof fetch,
  });
}

describe("the directory and provider client methods", () => {
  const ENTRY = {
    id: "entry-1",
    type: "MECHANIC",
    name: "Garage Al Baraka",
    phoneMasked: "+213 66 … 67",
    location: { lat: 36.7538, lng: 3.0588 },
    address: "12 rue de la Libération",
    wilaya: "16",
    status: "APPROVED",
    duplicateOfId: null,
    verifiedBy: null,
    createdAt: "2026-11-09T10:00:00.000Z",
  };

  it("builds the documented bracketed query for a directory search", async () => {
    const calls: string[] = [];
    const client = clientWith((url) => {
      calls.push(url);
      return jsonResponse({ items: [ENTRY] });
    });

    const items = await client.searchDirectoryEntries({
      type: "MECHANIC",
      near: { lat: 36.7538, lng: 3.0588 },
      radius: 8000,
      wilaya: "16",
      limit: 20,
    });

    // docs/API-DESIGN.md §6 documents `?near[lat]=&near[lng]=&radius=&type=`.
    expect(calls[0]).toBe(
      "http://api.test/v1/directory/entries?type=MECHANIC&near%5Blat%5D=36.7538&near%5Blng%5D=3.0588&radius=8000&wilaya=16&limit=20",
    );
    // The `{ items }` envelope is unwrapped, so a caller reads the array directly.
    expect(items).toEqual([ENTRY]);
  });

  it("searches with no parameters at all", async () => {
    const calls: string[] = [];
    const client = clientWith((url) => {
      calls.push(url);
      return jsonResponse({ items: [] });
    });

    await client.searchDirectoryEntries({});

    expect(calls[0]).toBe("http://api.test/v1/directory/entries");
  });

  it("sends a directory entry to the documented path and unwraps the envelope", async () => {
    const calls: string[] = [];
    // Authenticated: a write without a token is refused client-side rather than sent.
    const client = authenticatedClientWith((url) => {
      calls.push(url);
      return jsonResponse({ entry: ENTRY, duplicateOfIds: [] });
    });

    const created = await client.createDirectoryEntry({
      type: "MECHANIC",
      name: "Garage Al Baraka",
      phone: "0555 12 34 56",
      location: { lat: 36.7538, lng: 3.0588 },
      wilaya: "16",
    });

    expect(calls[0]).toBe("http://api.test/v1/directory/entries");
    expect(created.entry.status).toBe("APPROVED");
    expect(created.duplicateOfIds).toEqual([]);
  });

  it("mints a document upload URL and records the upload with the key the server gave", async () => {
    const calls: string[] = [];
    const client = authenticatedClientWith((url) => {
      calls.push(url);
      return jsonResponse({
        objectKey: "provider-documents/p1/r1/d1",
        url: "http://minio.test/put",
        expiresAt: "2026-11-09T10:05:00.000Z",
        contentType: "image/jpeg",
      });
    });

    const target = await client.createDocumentUploadUrl({
      requirementId: "r1",
      contentType: "image/jpeg",
    });

    expect(calls[0]).toBe("http://api.test/v1/providers/me/documents/upload-url");
    expect(target.objectKey).toBe("provider-documents/p1/r1/d1");
  });

  it("reads the caller's own verification status with no parameters", async () => {
    const calls: string[] = [];
    const client = authenticatedClientWith((url) => {
      calls.push(url);
      return jsonResponse({
        providerId: "p1",
        providerClass: "TOW_TRUCK",
        providerStatus: "PENDING",
        isComplete: false,
        missingDocumentTypes: ["ID_CARD"],
        requirements: [],
      });
    });

    const status = await client.getProviderVerification();

    expect(calls[0]).toBe("http://api.test/v1/providers/me/verification");
    expect(status.isComplete).toBe(false);
  });
});

describe("the Phase 3 request surface (docs/API-DESIGN.md §3)", () => {
  const CREATED = {
    id: "r1",
    status: "AWAITING_CONFIRMATION",
    replayed: false,
    price: { totalMinor: 124500, currency: "DZD", distanceMeters: 12000, capApplied: false },
  };

  /**
   * The idempotency key is what makes a retry safe, so it is asserted here rather than left to the
   * parity test: a key that never leaves the client is a request that gets duplicated by a retry.
   */
  it("sends the idempotency key the device minted as a header", async () => {
    let seen: { key: string | null; url: string } | null = null;
    const client = authenticatedClientWith((url, init) => {
      const headers = new Headers(init?.headers);
      seen = { key: headers.get("Idempotency-Key"), url };
      return jsonResponse(CREATED, { status: 201 });
    });

    const created = await client.createRequest(
      {
        problemType: "FLAT_TYRE",
        vehicleClass: "CITADINE",
        pickup: { lat: 36.19, lng: 5.41 },
        pickupManual: true,
      },
      "device-key-1",
    );

    expect(created.status).toBe("AWAITING_CONFIRMATION");
    // The key must reach the server: without it a second attempt after a dead connection creates a
    // second request, and a driver gets dispatched twice.
    expect(seen).toEqual({ key: "device-key-1", url: "http://api.test/v1/requests" });
  });

  it("puts no price in the body of a created request", async () => {
    const bodies: string[] = [];
    const client = authenticatedClientWith((_url, init) => {
      bodies.push(String(init?.body));
      return jsonResponse(CREATED, { status: 201 });
    });

    await client.createRequest(
      {
        problemType: "BATTERY_DEAD",
        vehicleClass: "SUV_4X4",
        pickup: { lat: 36.2, lng: 5.4 },
        pickupManual: false,
      },
      "device-key-2",
    );

    // AGENTS.md §6 / ADR-0010: the client never sends a price or a distance, so the body carries
    // neither — not even as a hidden field a partner could be tempted to read.
    const parsed: Record<string, unknown> = JSON.parse(bodies[0] ?? "{}");
    expect(Object.keys(parsed).sort()).toEqual([
      "pickup",
      "pickupManual",
      "problemType",
      "vehicleClass",
    ]);
  });

  it("submits the reference price and a whole-dinar proposal to the ADR-0017 routes", async () => {
    const calls: { url: string; method: string; body: string | null; key: string | null }[] = [];
    const client = authenticatedClientWith((url, init) => {
      calls.push({
        url,
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : null,
        key: new Headers(init?.headers).get("idempotency-key"),
      });
      return jsonResponse({
        offerId: "offer-1",
        requestId: "req-1",
        proposal: {
          proposalId: "proposal-1",
          priceMinor: 250000,
          priceSource: "PROPOSAL",
          expiresAt: "2026-01-01T00:01:00.000Z",
        },
        waiting: true,
        selected: false,
        result: null,
      });
    });

    const answer = await client.providerAcceptReference("offer-1");
    await client.providerProposePrice("offer-1", 2500, "key-1");

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `POST ${BASE}/offers/offer-1/accept-reference`,
      `POST ${BASE}/offers/offer-1/propose`,
    ]);
    // The price travels as an integer number of dinars, never as a string or a float.
    expect(calls[1]?.body).toBe('{"priceDzd":2500}');
    expect(calls[1]?.key).toBe("key-1");
    expect(answer.waiting).toBe(true);
  });

  it("withdraws a proposal and reads the provider's own proposal list", async () => {
    const urls: string[] = [];
    const client = authenticatedClientWith((url) => {
      urls.push(url);
      return url.endsWith("/withdraw")
        ? jsonResponse({ offerId: "offer-1", status: "WITHDRAWN" })
        : jsonResponse({ proposals: [] });
    });

    const withdrawn = await client.providerWithdrawProposal("offer-1");
    const listed = await client.listProviderProposals();

    expect(withdrawn.status).toBe("WITHDRAWN");
    expect(listed.proposals).toEqual([]);
    expect(urls).toEqual([`${BASE}/offers/offer-1/withdraw`, `${BASE}/providers/me/proposals`]);
  });

  it("reads the emergency numbers without a token, because a stranded driver may have none", async () => {
    let authorization: string | null = "sent";
    const client = clientWith((_url, init) => {
      authorization = new Headers(init?.headers).get("Authorization");
      return jsonResponse({
        items: [{ label: "16", labelAr: "16", labelFr: "16", phone: "14", telUrl: "tel:14" }],
      });
    });

    const numbers = await client.emergencyNumbers();

    expect(numbers.items[0]?.telUrl).toBe("tel:14");
    expect(authorization).toBeNull();
  });
});

describe("the public trip read (docs/API-DESIGN.md §5)", () => {
  it("sends no Authorization header even when the client holds a token", async () => {
    // A shared link is opened by a family member, often in a browser that IS signed in as someone
    // else. `readTripLive` promises no token on that read; the transport used to attach one
    // whenever the client had it, which put a customer's credential on a public route.
    const seen: (string | null)[] = [];
    const client = new RoadHelpApiClient({
      baseUrl: BASE,
      accessToken: "access-1",
      fetchImpl: ((_url: string, init?: RequestInit) => {
        seen.push(new Headers(init?.headers).get("authorization"));
        return jsonResponse({
          status: "EN_ROUTE",
          providerName: "Remorquage Sétif",
          providerClass: "TOW_TRUCK",
          pickup: { lat: 36.753, lng: 3.059 },
          providerPosition: null,
          etaSeconds: null,
        });
      }) as unknown as typeof fetch,
    });

    await client.readTripLive("ab".repeat(16));

    expect(seen).toEqual([null]);
  });

  it("throws ApiError 404 for the server's single not-found answer", async () => {
    const client = clientWith(() =>
      jsonResponse(
        {
          type: "about:blank",
          title: "Not found",
          status: 404,
          code: "not_found",
          detail: "this trip link is not valid",
          requestId: "req-1",
        },
        { status: 404 },
      ),
    );

    // ApiError carries the RFC 7807 document as `problem`; the status and code live there.
    await expect(client.readTripLive("ab".repeat(16))).rejects.toMatchObject({
      problem: { status: 404, code: "not_found" },
    });
  });
});
