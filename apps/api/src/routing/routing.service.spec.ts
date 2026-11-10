import { describe, expect, it } from "vitest";
import {
  FixedRouting,
  OsrmRouting,
  RoutingUnavailableError,
  StraightLineRouting,
  straightLine,
  type RouteResult,
} from "./routing.service.js";

const SETIF = { lat: 36.19, lng: 5.41 };
const BBA = { lat: 36.07, lng: 4.76 };

function okResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * A fetch stand-in that records the URLs it was asked for.
 *
 * It returns a real `typeof fetch` rather than a `vi.fn`, because a `vi.fn` typed as `typeof fetch`
 * loses the `.mock` accessor and any narrower signature fails to satisfy the port. Recording into an
 * array keeps the assertions about count and URL without fighting the types.
 */
function recordingFetch(payload: unknown): {
  fetchImpl: typeof fetch;
  urls: string[];
  count: () => number;
} {
  const urls: string[] = [];
  const fetchImpl = ((_input: string | URL) => {
    urls.push(String(_input));
    return Promise.resolve(okResponse(payload));
  }) as typeof fetch;
  return { fetchImpl, urls, count: () => urls.length };
}

/** A fetch that records and always fails, for the retry assertions. */
function failingFetch(error: Error): { fetchImpl: typeof fetch; count: () => number } {
  let count = 0;
  const fetchImpl = ((_input: string | URL) => {
    count += 1;
    return Promise.reject(error);
  }) as typeof fetch;
  return { fetchImpl, count: () => count };
}

/** A fetch that never settles until the signal aborts, for the timeout assertion. */
function hangingFetch(): typeof fetch {
  return ((_input: string | URL, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    })) as typeof fetch;
}

describe("OsrmRouting", () => {
  it("returns the OSRM distance and duration for a real route", async () => {
    const { fetchImpl, urls, count } = recordingFetch({
      code: "Ok",
      routes: [{ distance: 71475.6, duration: 3220.7 }],
    });
    const routing = new OsrmRouting({ baseUrl: "http://osrm:5000/", fetchImpl });

    const result = await routing.route({ from: SETIF, to: BBA });

    expect(result).toEqual({
      distanceMeters: 71475.6,
      durationSeconds: 3220.7,
      source: "osrm",
    });
    expect(count()).toBe(1);
    expect(urls[0]).toBe("http://osrm:5000/route/v1/driving/5.41,36.19;4.76,36.07?overview=false");
  });

  it("does not double the slash when the base url already has one", async () => {
    const { fetchImpl, urls } = recordingFetch({
      code: "Ok",
      routes: [{ distance: 1, duration: 1 }],
    });
    await new OsrmRouting({ baseUrl: "http://osrm:5000/", fetchImpl }).route({
      from: SETIF,
      to: BBA,
    });
    expect(urls[0]).not.toContain("5000//route");
  });

  it("retries the configured number of times and then throws, never silently degrading", async () => {
    const { fetchImpl, count } = failingFetch(new Error("ECONNREFUSED"));
    const routing = new OsrmRouting({
      baseUrl: "http://osrm:5000",
      fetchImpl,
      maxRetries: 3,
      timeoutMs: 100,
    });

    await expect(routing.route({ from: SETIF, to: BBA })).rejects.toThrow(RoutingUnavailableError);
    expect(count()).toBe(3);
  });

  it("throws when OSRM answers with a non-Ok code", async () => {
    const { fetchImpl } = recordingFetch({ code: "NoRoute", routes: [] });
    await expect(
      new OsrmRouting({ baseUrl: "http://osrm:5000", fetchImpl }).route({
        from: SETIF,
        to: BBA,
      }),
    ).rejects.toThrow(/NoRoute/);
  });

  it("throws when OSRM returns an HTTP error on every attempt", async () => {
    let count = 0;
    const fetchImpl = ((_input: string | URL) => {
      count += 1;
      return Promise.resolve(okResponse({}, 502));
    }) as typeof fetch;

    await expect(
      new OsrmRouting({ baseUrl: "http://osrm:5000", fetchImpl, maxRetries: 2 }).route({
        from: SETIF,
        to: BBA,
      }),
    ).rejects.toThrow(/unavailable/);
    expect(count).toBe(2);
  });

  it("throws when the route has no distance or duration", async () => {
    const { fetchImpl } = recordingFetch({ code: "Ok", routes: [{ duration: 100 }] });
    await expect(
      new OsrmRouting({ baseUrl: "http://osrm:5000", fetchImpl }).route({
        from: SETIF,
        to: BBA,
      }),
    ).rejects.toThrow();
  });

  it("honours the injected timeout rather than hanging", async () => {
    const started = Date.now();
    await expect(
      new OsrmRouting({
        baseUrl: "http://osrm:5000",
        fetchImpl: hangingFetch(),
        timeoutMs: 150,
        maxRetries: 1,
      }).route({ from: SETIF, to: BBA }),
    ).rejects.toThrow(/unavailable/);
    // It fails because of the timeout, not because a real request answered.
    expect(Date.now() - started).toBeLessThan(4000);
  });
});

describe("StraightLineRouting", () => {
  it("labels every result as degraded, so a quote from it is traceable", async () => {
    const result = await new StraightLineRouting().route({ from: SETIF, to: BBA });
    expect(result.source).toBe("straight-line");
    expect(result.distanceMeters).toBeCloseTo(straightLine(SETIF, BBA), 3);
  });

  it("is always shorter than the road route, which is why it must be labelled", async () => {
    const degraded = await new StraightLineRouting().route({ from: SETIF, to: BBA });
    expect(degraded.distanceMeters).toBeLessThan(71475.6);
  });
});

describe("straightLine", () => {
  it("is zero for the same point", () => {
    expect(straightLine(SETIF, SETIF)).toBe(0);
  });

  it("matches the known Algiers-to-Sétif distance within a few kilometres", () => {
    const algiers = { lat: 36.7538, lng: 3.0588 };
    const distance = straightLine(algiers, SETIF);
    expect(distance).toBeGreaterThan(190_000);
    expect(distance).toBeLessThan(230_000);
  });
});

describe("FixedRouting", () => {
  it("returns the same result on every call, for deterministic tests", async () => {
    const fixed: RouteResult = {
      distanceMeters: 1000,
      durationSeconds: 60,
      source: "osrm",
    };
    const routing = new FixedRouting(fixed);
    // A fixed route ignores its input on purpose, so two different inputs give the same answer.
    expect(await routing.route({ from: SETIF, to: BBA })).toEqual(fixed);
    expect(await routing.route({ from: BBA, to: SETIF })).toEqual(fixed);
  });
});
