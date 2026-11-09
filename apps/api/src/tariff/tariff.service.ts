/**
 * Tariff service.
 *
 * The rule it exists to protect: prices are computed server-side, by exactly one function
 * (ADR-0010). The formula lives in `@roadhelp/shared`, has 100% test coverage there, and is NOT
 * reimplemented here — this service only decides which tariff applies and validates the inputs.
 */

import { Injectable, Logger } from "@nestjs/common";
import {
  computePrice,
  multiplierFor,
  validateTariff,
  type Money,
  type PriceInput,
  type PriceResult,
  type Tariff,
  type VehicleClass,
} from "@roadhelp/shared";
import type { Env } from "../config/env.schema.js";

/**
 * The port for reading tariffs.
 *
 * Physically this is an interface read by the module; the PostGIS-backed implementation lands in
 * Phase 1 with the migrations. The seam is deliberate and documented, not a hidden stub.
 */
export interface TariffStore {
  /**
   * The tariff in force now. Async because the Phase 1 database implementation reads a row; the
   * environment-backed Phase 0 implementation resolves immediately.
   */
  active(): Promise<Tariff>;
  /**
   * The same tariff without a promise, for the callers that must not pay an `await`.
   *
   * Both exist so that the Phase 1 swap replaces one class and changes nothing at the call sites.
   */
  activeSnapshot(): Tariff;
}

export interface QuoteInput {
  readonly distanceMeters: number;
  readonly vehicleClass: VehicleClass;
  /** Local Algerian hour (0-23) for the night window. Null neutralises the surcharge. */
  readonly localHour: number | null;
}

export interface ChargedQuote {
  readonly result: PriceResult;
  readonly total: Money;
}

@Injectable()
export class TariffService {
  private readonly logger = new Logger(TariffService.name);
  private readonly store: TariffStore;

  constructor(env: Env) {
    this.store = new EnvTariffStore(env);
  }

  /**
   * The seed snapshot, for the cases that must not pay an `await`.
   *
   * Kept separate from the async path so a caller that only wants the current numbers does not have
   * to construct a promise it immediately awaits.
   */
  activeTariff(): Tariff {
    return this.store.activeSnapshot();
  }

  /**
   * Compute a quote.
   *
   * This is a quote, never a commitment: the authoritative price is frozen into an immutable
   * snapshot when the customer confirms (docs/API-DESIGN.md §3, Phase 3).
   */
  compute(input: QuoteInput): ChargedQuote {
    this.assertInput(input);
    return this.computeWith(this.store.activeSnapshot(), input);
  }

  async computeAsync(input: QuoteInput): Promise<ChargedQuote> {
    this.assertInput(input);
    // The store is async today so that the Phase 1 database implementation is a drop-in replacement.
    const tariff = validateTariffAndSnapshot(await this.store.active());
    return this.computeWith(tariff, input);
  }

  private computeWith(tariff: Tariff, input: QuoteInput): ChargedQuote {
    const priceInput: PriceInput = {
      distanceMeters: input.distanceMeters,
      vehicleClass: input.vehicleClass,
      atUnixSeconds: Math.floor(Date.now() / 1000),
      localHour: input.localHour,
    };
    const result = computePrice(tariff, priceInput);

    // A capped quote is a signal, not a silent clamp (ADR-0010 §6). Log it so the metric can grow.
    if (result.capApplied) {
      this.logger.warn(
        `tariff ${tariff.id} hard cap applied to a ${String(input.distanceMeters)} m ${input.vehicleClass} quote`,
      );
    }
    return { result, total: result.total };
  }

  private assertInput(input: QuoteInput): void {
    if (!Number.isFinite(input.distanceMeters) || input.distanceMeters < 0) {
      throw new RangeError(
        `distanceMeters must be a non-negative finite number, received ${String(input.distanceMeters)}`,
      );
    }
    if (input.distanceMeters > 1_000_000) {
      throw new RangeError(
        "distanceMeters must not exceed 1 000 000 (1 000 km); check the routing call",
      );
    }
    if (
      input.localHour !== null &&
      (!Number.isInteger(input.localHour) || input.localHour < 0 || input.localHour > 23)
    ) {
      throw new RangeError(
        `localHour must be an integer 0-23 or null, received ${String(input.localHour)}`,
      );
    }
  }
}

function validateTariffAndSnapshot(tariff: Tariff): Tariff {
  validateTariff(tariff);
  return tariff;
}

/**
 * Reads the seed tariff from the environment.
 *
 * This is a Phase 0 stand-in. It is stated as such here, in `docs/ARCHITECTURE.md` and in
 * `docs/KNOWN-LIMITS.md` KL-03, so nobody mistakes it for the production tariff store.
 */
class EnvTariffStore implements TariffStore {
  constructor(private readonly env: Env) {}

  activeSnapshot(): Tariff {
    return this.build();
  }

  async active(): Promise<Tariff> {
    // Async because the Phase 1 implementation reads a row from a database. Returning a resolved
    // promise here is honest: the store's contract is async, and Phase 2 will await a real query.
    return Promise.resolve(this.build());
  }

  private build(): Tariff {
    const tariff: Tariff = {
      id: "seed-tariff",
      name: this.env.SEED_TARIFF_NAME,
      version: 1,
      currency: "DZD",
      baseFareMinor: this.env.SEED_BASE_FARE_MINOR,
      perKmFareMinor: this.env.SEED_PER_KM_MINOR,
      minFareMinor: this.env.SEED_MIN_FARE_MINOR,
      maxFareMinor: this.env.SEED_MAX_FARE_MINOR,
      cancelFeeMinor: this.env.SEED_CANCEL_FEE_MINOR,
      graceWindowSeconds: this.env.SEED_GRACE_WINDOW_SECONDS,
      nightSurchargeBp: this.env.SEED_NIGHT_SURCHARGE_BP,
      remoteSurchargeBp: this.env.SEED_REMOTE_SURCHARGE_BP,
      nightWindow: { startHour: 22, endHour: 6 },
      remoteThresholdKm: this.env.SEED_REMOTE_THRESHOLD_KM,
      vehicleClassMultipliersBp: {
        MOTORBIKE: 10000,
        CITADINE: 10000,
        BERLINE: 11500,
        SUV_4X4: 12500,
        UTILITAIRE: 13500,
        POIDS_LOURD: 18000,
      },
    };
    validateTariff(tariff);
    return tariff;
  }
}

export { multiplierFor };
