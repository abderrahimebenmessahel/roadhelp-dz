import { describe, expect, it } from "vitest";
import type pg from "pg";
import { MARKET_STATS_CACHE_KEY } from "@roadhelp/shared";
import { MarketStatsProcessor, type StatsCache } from "./market-stats.processor.js";

interface Recorded {
  readonly statements: string[];
  readonly values: unknown[];
  readonly sets: { key: string; value: string; ttl: number }[];
}

function processor(
  rows: readonly Record<string, unknown>[],
  recorded: Recorded,
): MarketStatsProcessor {
  const pool = {
    query: (text: string, values: unknown[]) => {
      recorded.statements.push(text);
      recorded.values.push(values);
      return Promise.resolve({ rows, rowCount: rows.length } as unknown as pg.QueryResult);
    },
  } as unknown as pg.Pool;
  const cache: StatsCache = {
    set: (key, value, _mode, ttl) => {
      recorded.sets.push({ key, value, ttl });
      return Promise.resolve("OK");
    },
  };
  return new MarketStatsProcessor(pool, cache, () => new Date("2026-12-14T12:00:00.000Z"));
}

function cell(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    vehicle_class: "CITADINE",
    band: "5-10",
    region: "19",
    series: "proposed",
    proposal_count: 6,
    provider_count: 3,
    mean_total: 520_000,
    median_total: 500_000,
    mean_per_km: 65_000,
    median_per_km: 64_000,
    ...overrides,
  };
}

describe("MarketStatsProcessor", () => {
  it("counts only explicit PROPOSE prices and publishes a sufficient cell", async () => {
    const recorded: Recorded = { statements: [], values: [], sets: [] };
    const stats = processor([cell()], recorded);
    const snapshot = await stats.compute();

    expect(recorded.statements[0]).toContain("price_source = 'PROPOSAL'");
    expect(recorded.values[0]).toEqual([30]);
    expect(snapshot.windowDays).toBe(30);
    expect(snapshot.generatedAt).toBe("2026-12-14T12:00:00.000Z");
    expect(snapshot.cells).toEqual([
      {
        vehicleClass: "CITADINE",
        distanceBand: "5-10",
        region: "19",
        series: "proposed",
        proposalCount: 6,
        providerCount: 3,
        published: true,
        meanTotalMinor: 520_000,
        medianTotalMinor: 500_000,
        meanPerKmMinor: 65_000,
        medianPerKmMinor: 64_000,
      },
    ]);
  });

  it("suppresses a cell with too few proposals but keeps its counts", async () => {
    const recorded: Recorded = { statements: [], values: [], sets: [] };
    const stats = processor([cell({ proposal_count: 4, provider_count: 4 })], recorded);
    const snapshot = await stats.compute();
    expect(snapshot.cells[0]).toMatchObject({
      proposalCount: 4,
      providerCount: 4,
      published: false,
      meanTotalMinor: null,
      medianTotalMinor: null,
      meanPerKmMinor: null,
      medianPerKmMinor: null,
    });
  });

  it("suppresses a cell with too few distinct providers", async () => {
    const recorded: Recorded = { statements: [], values: [], sets: [] };
    const stats = processor([cell({ proposal_count: 9, provider_count: 2 })], recorded);
    expect((await stats.compute()).cells[0]?.published).toBe(false);
  });

  it("publishes the snapshot under the shared key with a TTL", async () => {
    const recorded: Recorded = { statements: [], values: [], sets: [] };
    const stats = processor([cell()], recorded);
    const result = await stats.process({});
    expect(result).toEqual({ cells: 1, published: 1 });
    expect(recorded.sets[0]?.key).toBe(MARKET_STATS_CACHE_KEY);
    expect(recorded.sets[0]?.ttl).toBe(900);
    expect(JSON.parse(recorded.sets[0]?.value ?? "{}")).toMatchObject({ windowDays: 30 });
  });
});
