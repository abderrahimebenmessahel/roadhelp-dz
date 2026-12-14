/**
 * The read side of "متوسط أسعار السائقين" (ADR-0017).
 *
 * The worker computes and caches one JSON snapshot; this service only reads it. It never queries
 * proposals itself: a customer screen must not be able to make the platform aggregate every bid on
 * demand, and the cached snapshot is the same number admins and providers see.
 *
 * No individual price is exposed. A cell carries aggregates only, and a suppressed cell (`published:
 * false`) has its money fields nulled by the worker, so a bug here cannot leak what the rule hides.
 */

import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Redis } from "ioredis";
import {
  MARKET_STATS_CACHE_KEY,
  distanceBand,
  type MarketStatCell,
  type MarketStatsSnapshot,
  type VehicleClass,
} from "@roadhelp/shared";
import { MARKET_REDIS } from "./tokens.js";

export interface MarketCellView {
  readonly published: boolean;
  readonly meanTotalMinor: number | null;
  readonly medianTotalMinor: number | null;
  readonly meanPerKmMinor: number | null;
  readonly medianPerKmMinor: number | null;
}

export interface MarketCellWithCounts extends MarketCellView {
  readonly vehicleClass: VehicleClass;
  readonly distanceBand: string;
  readonly region: string;
  readonly proposalCount: number;
  readonly providerCount: number;
  readonly generatedAt: string;
}

@Injectable()
export class MarketStatsService {
  private readonly logger = new Logger(MarketStatsService.name);

  constructor(@Inject(MARKET_REDIS) private readonly redis: Redis | null) {}

  /** The cached snapshot, or null when the worker has not published one yet. */
  async snapshot(): Promise<MarketStatsSnapshot | null> {
    if (this.redis === null) return null;
    try {
      const raw = await this.redis.get(MARKET_STATS_CACHE_KEY);
      if (raw === null) return null;
      return JSON.parse(raw) as MarketStatsSnapshot;
    } catch (error) {
      // Guidance is an optimisation, not an authorization decision: a stale or missing average is
      // shown as "—", never allowed to fail the request the driver is trying to make.
      this.logger.warn(`market statistics unavailable: ${(error as Error).message}`);
      return null;
    }
  }

  /** The published cell for one request's class, trip distance and region. */
  async cellFor(
    vehicleClass: VehicleClass,
    distanceMeters: number,
    region: string | null,
  ): Promise<MarketCellView | null> {
    if (region === null) return null;
    const snapshot = await this.snapshot();
    if (snapshot === null) return null;
    const band = distanceBand(distanceMeters);
    const cell = snapshot.cells.find(
      (candidate) =>
        candidate.vehicleClass === vehicleClass &&
        candidate.distanceBand === band &&
        candidate.region === region &&
        candidate.series === "proposed",
    );
    if (cell === undefined || !cell.published) return null;
    return {
      published: true,
      meanTotalMinor: cell.meanTotalMinor,
      medianTotalMinor: cell.medianTotalMinor,
      meanPerKmMinor: cell.meanPerKmMinor,
      medianPerKmMinor: cell.medianPerKmMinor,
    };
  }

  /** Admin view: every cell, including the counts behind a suppressed one. */
  async adminSnapshot(): Promise<{
    readonly generatedAt: string;
    readonly windowDays: number;
    readonly cells: readonly MarketCellWithCounts[];
  } | null> {
    const snapshot = await this.snapshot();
    if (snapshot === null) return null;
    return {
      generatedAt: snapshot.generatedAt,
      windowDays: snapshot.windowDays,
      cells: snapshot.cells.map((cell: MarketStatCell) => ({
        vehicleClass: cell.vehicleClass,
        distanceBand: cell.distanceBand,
        region: cell.region,
        series: cell.series,
        proposalCount: cell.proposalCount,
        providerCount: cell.providerCount,
        published: cell.published,
        meanTotalMinor: cell.meanTotalMinor,
        medianTotalMinor: cell.medianTotalMinor,
        meanPerKmMinor: cell.meanPerKmMinor,
        medianPerKmMinor: cell.medianPerKmMinor,
        generatedAt: snapshot.generatedAt,
      })),
    };
  }
}
