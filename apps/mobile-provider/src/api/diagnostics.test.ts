/**
 * The development call log.
 *
 * WHAT THESE GUARD is the report the owner needs from a phone: the path (never a query, body, header
 * or token), the status, the RFC 7807 code and the duration — and a bounded list, because a log that
 * grows on a phone is a leak.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearApiCalls,
  observedFetch,
  pathFor,
  recentApiCalls,
  runConnectionCheck,
} from "./diagnostics";

(globalThis as { __DEV__?: boolean }).__DEV__ = true;

const BASE = "http://10.0.2.2:4000/v1";

beforeEach(() => {
  clearApiCalls();
});

describe("pathFor", () => {
  it("keeps the path and drops the query", () => {
    expect(pathFor(`${BASE}/providers/me/earnings?month=2026-12`, BASE)).toBe(
      "/v1/providers/me/earnings",
    );
  });
});

describe("observedFetch", () => {
  it("records method, path, status, code and duration", async () => {
    const inner = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ code: "offer_already_taken" }), {
          status: 409,
          headers: { "content-type": "application/problem+json" },
        }),
      ),
    );

    const response = await observedFetch(BASE, inner as unknown as typeof fetch)(
      `${BASE}/offers/offer-1/accept?debug=1`,
      { method: "POST", body: JSON.stringify({ secret: "not recorded" }) },
    );

    expect(response.status).toBe(409);
    const [record] = recentApiCalls();
    expect(record).toMatchObject({
      method: "POST",
      path: "/v1/offers/offer-1/accept",
      status: 409,
      code: "offer_already_taken",
    });
    expect(record?.durationMs).toBeGreaterThanOrEqual(0);
    // The body never reaches the record.
    expect(JSON.stringify(record)).not.toContain("secret");
  });

  it("records a transport failure as a network call and rethrows it", async () => {
    const inner = vi.fn(() => Promise.reject(new Error("no route to host")));

    await expect(
      observedFetch(BASE, inner as unknown as typeof fetch)(`${BASE}/providers/me/offers`),
    ).rejects.toThrow("no route to host");

    expect(recentApiCalls()[0]).toMatchObject({
      method: "GET",
      path: "/v1/providers/me/offers",
      status: null,
      code: "network_error",
    });
  });

  it("keeps only the last 30 calls, newest first", async () => {
    const inner = vi.fn(() => Promise.resolve(new Response("{}", { status: 200 })));
    const fetchImpl = observedFetch(BASE, inner as unknown as typeof fetch);
    for (let index = 0; index < 35; index += 1) {
      await fetchImpl(`${BASE}/health/live?i=${String(index)}`);
    }

    expect(recentApiCalls()).toHaveLength(30);
    expect(recentApiCalls()[0]?.path).toBe("/v1/health/live");
  });
});

describe("runConnectionCheck", () => {
  it("checks API, tiles and glyphs, and reports a missing endpoint honestly", async () => {
    const inner = vi.fn(() =>
      Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200 })),
    );

    const results = await runConnectionCheck(
      { api: BASE, tiles: "http://10.0.2.2:8083/region", glyphs: null },
      inner as unknown as typeof fetch,
    );

    expect(results.map((result) => [result.name, result.ok])).toEqual([
      ["api", true],
      ["tiles", true],
      ["glyphs", false],
    ]);
    expect(results[2]?.detail).toBe("not configured");
  });

  it("marks a refused tile request as a failure", async () => {
    const inner = vi.fn(() => Promise.resolve(new Response("", { status: 404 })));

    const results = await runConnectionCheck(
      { api: BASE, tiles: "http://10.0.2.2:8083/region", glyphs: null },
      inner as unknown as typeof fetch,
    );

    expect(results[1]?.ok).toBe(false);
  });
});
