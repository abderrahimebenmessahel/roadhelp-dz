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

  it("sends the local hour when it is provided", async () => {
    const calls: string[] = [];
    const client = clientWith((url) => {
      calls.push(url);
      return jsonResponse(PRICE);
    });

    await client.quoteTariff({ distanceMeters: 5000, vehicleClass: "SUV_4X4", localHour: 23 });

    expect(calls[0]).toContain("localHour=23");
  });

  it("omits the local hour entirely when it is null", async () => {
    const calls: string[] = [];
    const client = clientWith((url) => {
      calls.push(url);
      return jsonResponse(PRICE);
    });

    await client.quoteTariff({ distanceMeters: 5000, vehicleClass: "SUV_4X4", localHour: null });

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
        return jsonResponse({ status: "live" });
      }) as unknown as typeof fetch,
    });
    await client.healthLive();
    expect(seen["Authorization"]).toBe("Bearer tok");
  });

  it("uses the injected fetch implementation rather than the global one", async () => {
    const spy = vi.fn(() => jsonResponse({ status: "live" }));
    const client = clientWith(spy as unknown as (url: string) => Response);
    await client.healthLive();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
