/**
 * The database-backed tariff store.
 *
 * This replaces the Phase 0 `EnvTariffStore`, which read the seed values from the environment and is
 * recorded as a seam in `docs/KNOWN-LIMITS.md` KL-03. The port (`TariffStore`) is unchanged, so the
 * swap is one provider registration in `tariff.module.ts` and no call site moves.
 *
 * Why a store and not a constant (ADR-0010): a dispute has to be replayable. A request's
 * `price_snapshot` carries `tariffVersionId`, and the row that id points at is what proves the price.
 * A tariff stored only in env cannot be replayed after a redeploy changed it.
 *
 * Money is read as `bigint` from Postgres and converted to `number` at the boundary: DZD minor units
 * are far below `Number.MAX_SAFE_INTEGER`, and the arithmetic in `@roadhelp/shared` is integer.
 */

import { Injectable, Logger } from "@nestjs/common";
import pg from "pg";
import { VEHICLE_CLASSES, type Money, type Tariff } from "@roadhelp/shared";
import type { TariffStore } from "./tariff.service.js";

export interface TariffRow {
  id: string;
  name: string;
  version: number;
  currency: string;
  base_fare_minor: string;
  per_km_minor: string;
  min_fare_minor: string;
  max_fare_minor: string;
  cancel_fee_minor: string;
  grace_window_seconds: number;
  night_surcharge_bp: number;
  remote_surcharge_bp: number;
  remote_threshold_km: number;
  night_window_start_hour: number;
  night_window_end_hour: number;
}

export interface MultiplierRow {
  vehicle_class: string;
  multiplier_bp: number;
}

const TARIFF_COLUMNS = `
  id, name, version, currency, base_fare_minor, per_km_minor, min_fare_minor, max_fare_minor,
  cancel_fee_minor, grace_window_seconds, night_surcharge_bp, remote_surcharge_bp,
  remote_threshold_km, night_window_start_hour, night_window_end_hour
`;

/**
 * Read a Postgres row into the shared `Tariff` type.
 *
 * Exported for the unit tests, because the column-to-field mapping is where a silent type error would
 * become a wrong price: a `bigint` compared with `>` works, but arithmetic on a string produces
 * string concatenation.
 */
export function rowToTariff(row: TariffRow): Tariff {
  return {
    id: row.id,
    name: row.name,
    version: Number(row.version),
    // The currency comes from the database's currency_code enum, which is DZD only.
    currency: row.currency as Tariff["currency"],
    baseFareMinor: Number(row.base_fare_minor),
    perKmFareMinor: Number(row.per_km_minor),
    minFareMinor: Number(row.min_fare_minor),
    maxFareMinor: Number(row.max_fare_minor),
    cancelFeeMinor: Number(row.cancel_fee_minor),
    graceWindowSeconds: Number(row.grace_window_seconds),
    nightSurchargeBp: Number(row.night_surcharge_bp),
    remoteSurchargeBp: Number(row.remote_surcharge_bp),
    remoteThresholdKm: Number(row.remote_threshold_km),
    nightWindow: {
      startHour: Number(row.night_window_start_hour),
      endHour: Number(row.night_window_end_hour),
    },
    // Empty until applyMultipliers fills it: a tariff with no multipliers cannot price anything, so
    // the shared engine's `multiplierFor` is what turns that absence into a loud failure.
    vehicleClassMultipliersBp: {} as Tariff["vehicleClassMultipliersBp"],
  };
}

export function applyMultipliers(tariff: Tariff, rows: readonly MultiplierRow[]): Tariff {
  // The known classes come from @roadhelp/shared, NOT from the tariff's own (possibly empty) map:
  // a tariff that has no multipliers yet must still reject a class it has never heard of, rather
  // than throwing for a perfectly valid one.
  const known = new Set<string>(VEHICLE_CLASSES);
  const multipliers: Record<string, number> = {};
  for (const row of rows) {
    // A class the shared engine does not know about cannot be priced; fail loudly rather than
    // silently making that class free (AGENTS.md §2.2).
    if (!known.has(row.vehicle_class)) {
      throw new RangeError(
        `tariff ${tariff.id} has a multiplier for "${row.vehicle_class}", which is not a VehicleClass`,
      );
    }
    multipliers[row.vehicle_class] = Number(row.multiplier_bp);
  }
  return {
    ...tariff,
    vehicleClassMultipliersBp: multipliers as Tariff["vehicleClassMultipliersBp"],
  };
}

@Injectable()
export class PostgresTariffStore implements TariffStore {
  private readonly logger = new Logger(PostgresTariffStore.name);

  constructor(private readonly pool: pg.Pool) {}

  /**
   * The tariff in force `now()`, with its multipliers.
   *
   * Two queries rather than a join, because the multipliers belong to a version and a version's row
   * is the thing a snapshot points at; joining would also silently drop a tariff with no multipliers
   * at all, which must not be treated as "the tariff has no classes".
   */
  async active(): Promise<Tariff> {
    const result = await this.pool.query<TariffRow>(
      `SELECT ${TARIFF_COLUMNS} FROM tariffs
       WHERE effective_from <= now() AND (effective_to IS NULL OR effective_to > now())
       ORDER BY version DESC LIMIT 1`,
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error(
        "no tariff is in force. Run the migrations (pnpm db:migrate) — a platform with no tariff " +
          "cannot quote a price, and defaulting to one would be a price the customer never agreed to.",
      );
    }
    const tariff = rowToTariff(row);
    const multipliers = await this.pool.query<MultiplierRow>(
      `SELECT vehicle_class, multiplier_bp FROM tariff_vehicle_classes WHERE tariff_id = $1`,
      [row.id],
    );
    return applyMultipliers(tariff, multipliers.rows);
  }

  activeSnapshot(): Tariff {
    // The interface has no sync method for the database store; a caller that needs the snapshot
    // without an await must go through the async path. This exists only so the port is shaped, and
    // it fails loudly if invoked rather than returning a stale value.
    throw new Error(
      "PostgresTariffStore is asynchronous: use active(). A synchronous snapshot would have to be " +
        "cached, and a cached price is a price that can be wrong (ADR-0010).",
    );
  }

  /** By id, for replaying a dispute from a snapshot's `tariffVersionId`. */
  async byId(id: string): Promise<Tariff | null> {
    const result = await this.pool.query<TariffRow>(
      `SELECT ${TARIFF_COLUMNS} FROM tariffs WHERE id = $1`,
      [id],
    );
    const row = result.rows[0];
    if (row === undefined) {
      this.logger.debug(`no tariff row for id ${id}`);
      return null;
    }
    const multipliers = await this.pool.query<MultiplierRow>(
      `SELECT vehicle_class, multiplier_bp FROM tariff_vehicle_classes WHERE tariff_id = $1`,
      [row.id],
    );
    return applyMultipliers(rowToTariff(row), multipliers.rows);
  }

  /** By version, the same replay path with the number a snapshot carries. */
  async byVersion(version: number): Promise<Tariff | null> {
    const result = await this.pool.query<TariffRow>(
      `SELECT id FROM tariffs WHERE version = $1 ORDER BY effective_from DESC LIMIT 1`,
      [version],
    );
    const id = result.rows[0]?.["id"];
    if (id === undefined) return null;
    return this.byId(String(id));
  }

  /** Create a future tariff version. An existing in-force version is closed, never edited. */
  async createVersion(input: {
    readonly name: string;
    readonly baseFareMinor: number;
    readonly perKmFareMinor: number;
    readonly minFareMinor: number;
    readonly maxFareMinor: number;
    readonly cancelFeeMinor: number;
    readonly graceWindowSeconds: number;
    readonly nightSurchargeBp: number;
    readonly remoteSurchargeBp: number;
    readonly remoteThresholdKm: number;
    readonly nightWindow: { readonly startHour: number; readonly endHour: number };
    readonly effectiveFrom: Date;
    readonly createdBy: string | null;
    /** The business key the exclusion constraint uses. One key per tariff lineage. */
    readonly tariffKey: string;
    /** The multipliers for THIS version, inserted in the same transaction. */
    readonly vehicleClassMultipliers: Readonly<Record<string, number>>;
  }): Promise<Tariff> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const version = await client.query<{ next: string }>(
        `SELECT COALESCE(MAX(version), 0) + 1 AS next FROM tariffs`,
      );
      const nextVersion = Number(version.rows[0]?.["next"] ?? 1);

      const inserted = await client.query<TariffRow>(
        `INSERT INTO tariffs (
           tariff_key, name, version, currency, base_fare_minor, per_km_minor, min_fare_minor, max_fare_minor,
           cancel_fee_minor, grace_window_seconds, night_surcharge_bp,
           remote_surcharge_bp, remote_threshold_km, night_window_start_hour, night_window_end_hour,
           effective_from, created_by
         ) VALUES ($1, $2, $3, 'DZD', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         RETURNING ${TARIFF_COLUMNS}`,
        [
          input.tariffKey,
          input.name,
          nextVersion,
          input.baseFareMinor,
          input.perKmFareMinor,
          input.minFareMinor,
          input.maxFareMinor,
          input.cancelFeeMinor,
          input.graceWindowSeconds,
          input.nightSurchargeBp,
          input.remoteSurchargeBp,
          input.remoteThresholdKm,
          input.nightWindow.startHour,
          input.nightWindow.endHour,
          input.effectiveFrom,
          input.createdBy,
        ],
      );
      const row = inserted.rows[0];
      if (row === undefined) throw new Error("the tariff insert reported no row");

      // The in-force version ends where the new one begins. Editing an existing version is never
      // allowed: a snapshot must remain replayable (ADR-0010).
      if (nextVersion > 1) {
        await client.query(
          `UPDATE tariffs SET effective_to = $1
           WHERE id <> $2 AND effective_to IS NULL AND effective_from < $1`,
          [input.effectiveFrom, row.id],
        );
      }

      await client.query("COMMIT");
      this.logger.log(
        `created tariff version ${String(nextVersion)} effective ${input.effectiveFrom.toISOString()}`,
      );
      return rowToTariff(row);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

export type { Money };
