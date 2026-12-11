import { describe, expect, it, vi } from "vitest";
import {
  FixedRouting,
  OsrmRouting,
  RoutingUnavailableError,
  StraightLineRouting,
  straightLine,
  type RouteResult,
} from "./routing.js";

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

  it("returns geometry and steps for the navigation screen", async () => {
    const { fetchImpl, urls } = recordingFetch({
      code: "Ok",
      routes: [
        {
          distance: 3040,
          duration: 420,
          geometry: {
            coordinates: [
              [5.41, 36.19],
              [5.42, 36.2],
              [5.43, 36.21],
            ],
          },
          legs: [
            {
              steps: [
                {
                  distance: 1200,
                  duration: 180,
                  name: "شارع 8 ماي 1945",
                  maneuver: { type: "depart", location: [5.41, 36.19] },
                },
                {
                  distance: 1840,
                  duration: 240,
                  name: "طريق العلمة",
                  maneuver: {
                    type: "turn",
                    modifier: "right",
                    location: [5.42, 36.2],
                  },
                },
              ],
            },
          ],
        },
      ],
    });

    const detail = await new OsrmRouting({ baseUrl: "http://osrm:5000", fetchImpl }).routeDetailed({
      from: SETIF,
      to: BBA,
    });

    expect(urls[0]).toContain("overview=full");
    expect(urls[0]).toContain("geometries=geojson");
    expect(urls[0]).toContain("steps=true");
    expect(detail.geometry).toHaveLength(3);
    expect(detail.steps).toHaveLength(2);
    expect(detail.steps[1]).toEqual({
      distanceMeters: 1840,
      durationSeconds: 240,
      name: "طريق العلمة",
      maneuver: {
        type: "turn",
        modifier: "right",
        location: { lat: 36.2, lng: 5.42 },
      },
    });
  });

  it("refuses a detailed route with a non-Ok code or no distance", async () => {
    const noRoute = recordingFetch({ code: "NoRoute", routes: [] });
    await expect(
      new OsrmRouting({ baseUrl: "http://osrm:5000", fetchImpl: noRoute.fetchImpl }).routeDetailed({
        from: SETIF,
        to: BBA,
      }),
    ).rejects.toThrow(/NoRoute/);

    const noDistance = recordingFetch({
      code: "Ok",
      routes: [
        {
          duration: 10,
          geometry: {
            coordinates: [
              [5.41, 36.19],
              [5.42, 36.2],
            ],
          },
        },
      ],
    });
    await expect(
      new OsrmRouting({
        baseUrl: "http://osrm:5000",
        fetchImpl: noDistance.fetchImpl,
      }).routeDetailed({ from: SETIF, to: BBA }),
    ).rejects.toThrow(/distance/);
  });

  it("drops a malformed step and defaults a missing name/modifier", async () => {
    const { fetchImpl } = recordingFetch({
      code: "Ok",
      routes: [
        {
          distance: 100,
          duration: 10,
          geometry: {
            coordinates: [
              [5.41, 36.19],
              [5.42, 36.2],
            ],
          },
          legs: [
            {
              steps: [
                { duration: 5, name: "بدون مسافة" },
                {
                  distance: 50,
                  duration: 5,
                  maneuver: { type: "continue", location: [5.41, 36.19] },
                },
              ],
            },
          ],
        },
      ],
    });

    const detail = await new OsrmRouting({ baseUrl: "http://osrm:5000", fetchImpl }).routeDetailed({
      from: SETIF,
      to: BBA,
    });

    expect(detail.steps).toHaveLength(1);
    expect(detail.steps[0]?.name).toBe("");
    expect(detail.steps[0]?.maneuver.modifier).toBeNull();
  });

  it("refuses a detailed route without a usable geometry", async () => {
    const { fetchImpl } = recordingFetch({
      code: "Ok",
      routes: [{ distance: 1, duration: 1 }],
    });

    await expect(
      new OsrmRouting({ baseUrl: "http://osrm:5000", fetchImpl }).routeDetailed({
        from: SETIF,
        to: BBA,
      }),
    ).rejects.toThrow(/geometry/);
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

describe("FixedRouting", () => {
  it("returns geometry between the requested points and no steps", async () => {
    const detail = await new FixedRouting({
      distanceMeters: 10,
      durationSeconds: 1,
      source: "osrm",
    }).routeDetailed({ from: SETIF, to: BBA });
    expect(detail.geometry).toEqual([
      [SETIF.lng, SETIF.lat],
      [BBA.lng, BBA.lat],
    ]);
    expect(detail.steps).toEqual([]);
  });
});

describe("StraightLineRouting", () => {
  it("returns a two-point geometry and a depart step, labelled degraded", async () => {
    const detail = await new StraightLineRouting().routeDetailed({ from: SETIF, to: BBA });
    expect(detail.source).toBe("straight-line");
    expect(detail.geometry).toEqual([
      [SETIF.lng, SETIF.lat],
      [BBA.lng, BBA.lat],
    ]);
    expect(detail.steps[0]?.maneuver.type).toBe("depart");
  });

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

describe("the route cache", () => {
  const payload = { code: "Ok", routes: [{ distance: 71475.6, duration: 3220.7 }] };

  it("answers a repeated coordinate pair from the cache, without calling OSRM twice", async () => {
    const { fetchImpl, count } = recordingFetch(payload);
    const routing = new OsrmRouting({
      baseUrl: "http://osrm:5000",
      fetchImpl,
      cacheTtlSeconds: 60,
    });

    const first = await routing.route({ from: SETIF, to: BBA });
    const second = await routing.route({ from: SETIF, to: BBA });

    expect(second).toEqual(first);
    expect(count()).toBe(1);
  });

  it("shares one entry between coordinates that differ by centimetres", async () => {
    const { fetchImpl, count } = recordingFetch(payload);
    const routing = new OsrmRouting({
      baseUrl: "http://osrm:5000",
      fetchImpl,
      cacheTtlSeconds: 60,
    });

    await routing.route({ from: SETIF, to: BBA });
    await routing.route({ from: { lat: 36.19000001, lng: 5.41000001 }, to: BBA });

    expect(count()).toBe(1);
  });

  it("does not share an entry between genuinely different destinations", async () => {
    const { fetchImpl, count } = recordingFetch(payload);
    const routing = new OsrmRouting({
      baseUrl: "http://osrm:5000",
      fetchImpl,
      cacheTtlSeconds: 60,
    });

    await routing.route({ from: SETIF, to: BBA });
    await routing.route({ from: SETIF, to: { lat: 36.75, lng: 3.06 } });

    expect(count()).toBe(2);
  });

  it("asks OSRM again once the entry has expired", async () => {
    const { fetchImpl, count } = recordingFetch(payload);
    // A zero TTL is what "expired" looks like from the outside, without waiting for a clock.
    const routing = new OsrmRouting({ baseUrl: "http://osrm:5000", fetchImpl, cacheTtlSeconds: 0 });

    await routing.route({ from: SETIF, to: BBA });
    await routing.route({ from: SETIF, to: BBA });

    expect(count()).toBe(2);
  });

  it("caches by default when no TTL is configured", async () => {
    const { fetchImpl, count } = recordingFetch(payload);
    // No cacheTtlSeconds: the constructor's own default applies, so dispatch still benefits from the
    // cache without having to configure it.
    const routing = new OsrmRouting({ baseUrl: "http://osrm:5000", fetchImpl });

    await routing.route({ from: SETIF, to: BBA });
    await routing.route({ from: SETIF, to: BBA });

    expect(count()).toBe(1);
  });

  it("uses the platform fetch when no implementation is injected", async () => {
    // Production never injects a fetch: the constructor's default is the real global one, and a
    // deployment where that default is broken must fail here rather than at the first dispatch.
    const { fetchImpl, count } = recordingFetch(payload);
    vi.stubGlobal("fetch", fetchImpl);
    try {
      const routing = new OsrmRouting({ baseUrl: "http://osrm:5000", cacheTtlSeconds: 60 });
      const result = await routing.route({ from: SETIF, to: BBA });
      expect(result.source).toBe("osrm");
      expect(count()).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("drops an entry that has expired since it was stored", async () => {
    const { fetchImpl, count } = recordingFetch(payload);
    const routing = new OsrmRouting({
      baseUrl: "http://osrm:5000",
      fetchImpl,
      cacheTtlSeconds: 60,
    });

    await routing.route({ from: SETIF, to: BBA });
    // A clock jump rather than a wait: the entry's TTL is compared against the wall clock, so moving
    // the clock past it is exactly what a slow process experiences.
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 61_000);
    try {
      await routing.route({ from: SETIF, to: BBA });
    } finally {
      vi.useRealTimers();
    }

    expect(count()).toBe(2);
  });

  it("evicts the oldest entry instead of growing without bound", async () => {
    const { fetchImpl, count } = recordingFetch(payload);
    const routing = new OsrmRouting({
      baseUrl: "http://osrm:5000",
      fetchImpl,
      cacheTtlSeconds: 60,
      cacheMaxEntries: 2,
    });

    await routing.route({ from: SETIF, to: BBA });
    await routing.route({ from: SETIF, to: { lat: 36.75, lng: 3.06 } });
    await routing.route({ from: SETIF, to: { lat: 35.7, lng: 4.54 } });
    // The first entry is gone, so asking for it again reaches OSRM.
    await routing.route({ from: SETIF, to: BBA });

    expect(count()).toBe(4);
  });
});
