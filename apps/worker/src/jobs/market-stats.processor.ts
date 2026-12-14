/**
 * The price market statistic: "متوسط أسعار السائقين" (ADR-0017 §6).
 *
 * WHAT IS COUNTED: only prices a driver explicitly PROPOSED. An ACCEPT_REFERENCE is the platform's
 * own reference price, and counting it would make the "market" a mirror of the tariff. The selected
 * series is separate and contains only proposals a customer actually chose.
 *
 * WHAT IS PUBLISHED: a cell with fewer than five proposals from fewer than three distinct providers
 * is suppressed. The counts remain in the snapshot for administrators; the money fields become null,
 * so no client can render a number the rule hides. No individual proposal is ever in the snapshot.
 *
 * The worker owns this because it is aggregation, not a request: a customer screen must not scan the
 * proposal table, and the same cached snapshot serves customers, providers and admins.
 */

import { Logger } from "@nestjs/common";
import type pg from "pg";
import {
  MARKET_STATS_CACHE_KEY,
  MARKET_WINDOW_DAYS,
  MIN_MARKET_PROPOSALS,
  MIN_MARKET_PROVIDERS,
  publishableMarket,
  type MarketStatCell,
  type MarketStatsSnapshot,
  type VehicleClass,
  type DistanceBand,
} from "@roadhelp/shared";

/** How long the snapshot stays cached. The sweep runs every five minutes, so this is a safety net. */
const CACHE_TTL_SECONDS = 900;

/** Just the Redis write the processor needs, so a unit test can record the snapshot. */
export interface StatsCache {
  set(key: string, value: string, mode: "EX", ttl: number): Promise<unknown>;
}

interface AggregateRow {
  vehicle_class: string;
  band: string;
  region: string;
  series: "proposed" | "selected";
  proposal_count: number;
  provider_count: number;
  mean_total: number;
  median_total: number;
  mean_per_km: number | null;
  median_per_km: number | null;
}

/**
 * One query for both series.
 *
 * The distance band is computed from the CUSTOMER's trip distance, not the driver's approach: the
 * number answers "what does a 12 km recovery cost", which is the question a driver deciding whether
 * to bid is asking. A no-destination request is band 0-5 and has no price per km.
 */
const AGGREGATE_SQL = `
  WITH base AS (
    SELECT p.provider_id, p.price_minor, p.status, r.vehicle_class::text AS vehicle_class,
           CASE
             WHEN COALESCE(r.distance_m, 0) < 5000  THEN '0-5'
             WHEN COALESCE(r.distance_m, 0) < 10000 THEN '5-10'
             WHEN COALESCE(r.distance_m, 0) < 20000 THEN '10-20'
             WHEN COALESCE(r.distance_m, 0) < 40000 THEN '20-40'
             ELSE '40+'
           END AS band,
           COALESCE(r.wilaya, 'UNKNOWN') AS region,
           CASE WHEN r.distance_m IS NULL OR r.distance_m <= 0 THEN NULL
                ELSE (p.price_minor::numeric * 1000) / r.distance_m END AS per_km
      FROM offer_proposals p
      JOIN service_requests r ON r.id = p.request_id
     WHERE p.price_source = 'PROPOSAL'
       AND p.created_at >= now() - ($1::int || ' days')::interval
  ), seriesed AS (
    SELECT * , 'proposed'::text AS series FROM base
    UNION ALL
    SELECT *, 'selected'::text AS series FROM base WHERE status = 'SELECTED'
  )
  SELECT vehicle_class, band, region, series,
         count(*)::int AS proposal_count,
         count(DISTINCT provider_id)::int AS provider_count,
         round(avg(price_minor)::numeric, 0)::float8 AS mean_total,
         round(percentile_cont(0.5) WITHIN GROUP (ORDER BY price_minor)::numeric, 0)::float8
           AS median_total,
         round(avg(per_km)::numeric, 0)::float8 AS mean_per_km,
         round(percentile_cont(0.5) WITHIN GROUP (ORDER BY per_km)::numeric, 0)::float8
           AS median_per_km
    FROM seriesed
   GROUP BY vehicle_class, band, region, series
   ORDER BY vehicle_class, band, region, series
`;

export class MarketStatsProcessor {
  private readonly logger = new Logger(MarketStatsProcessor.name);

  constructor(
    private readonly pool: pg.Pool,
    private readonly cache: StatsCache,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Compute the snapshot without writing it. Exported so an oracle test can compare shapes. */
  async compute(): Promise<MarketStatsSnapshot> {
    const result = await this.pool.query<AggregateRow>(AGGREGATE_SQL, [MARKET_WINDOW_DAYS]);
    const cells: MarketStatCell[] = result.rows.map((row) => {
      const proposalCount = Number(row.proposal_count);
      const providerCount = Number(row.provider_count);
      const published = publishableMarket(proposalCount, providerCount);
      return {
        vehicleClass: row.vehicle_class as VehicleClass,
        distanceBand: row.band as DistanceBand,
        region: row.region,
        series: row.series,
        proposalCount,
        providerCount,
        published,
        meanTotalMinor: published ? Math.round(Number(row.mean_total)) : null,
        medianTotalMinor: published ? Math.round(Number(row.median_total)) : null,
        meanPerKmMinor:
          published && row.mean_per_km !== null ? Math.round(Number(row.mean_per_km)) : null,
        medianPerKmMinor:
          published && row.median_per_km !== null ? Math.round(Number(row.median_per_km)) : null,
      };
    });
    return {
      generatedAt: this.now().toISOString(),
      windowDays: MARKET_WINDOW_DAYS,
      cells,
    };
  }

  /** Recompute and cache. A failure is loud: an old snapshot must not be reported as fresh. */
  async process(_payload: unknown): Promise<{ cells: number; published: number }> {
    const snapshot = await this.compute();
    await this.cache.set(MARKET_STATS_CACHE_KEY, JSON.stringify(snapshot), "EX", CACHE_TTL_SECONDS);
    const published = snapshot.cells.filter((cell) => cell.published).length;
    this.logger.log(
      `market statistics published: ${String(snapshot.cells.length)} cell(s), ` +
        `${String(published)} above the ${String(MIN_MARKET_PROPOSALS)}/${String(MIN_MARKET_PROVIDERS)} floor`,
    );
    return { cells: snapshot.cells.length, published };
  }
}
