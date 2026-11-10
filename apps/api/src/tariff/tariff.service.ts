/**
 * Tariff service.
 *
 * The rule it exists to protect: prices are computed server-side, by exactly one function
 * (ADR-0010). The formula lives in `@roadhelp/shared`, has 100% test coverage there, and is NOT
 * reimplemented here — this service only decides which tariff applies and validates the inputs.
 */

import { Inject, Injectable, Logger } from "@nestjs/common";
import { CLOCK_PROVIDER, TARIFF_STORE_PROVIDER } from "./tokens.js";
import {
  algeriaLocalSecondsSinceMidnight,
  computePrice,
  validateTariff,
  type Clock,
  type Money,
  type PriceInput,
  type PriceResult,
  type Tariff,
  type VehicleClass,
} from "@roadhelp/shared";

// Re-exported so a consumer of this module has one import site for the tariff vocabulary; the
// definitions stay in @roadhelp/shared, which is where they are tested.
export type { Money, Tariff };

/** The local Algerian hour (0-23) at an instant, derived from the injected clock. */
function localHourAt(atUnixSeconds: number): number {
  const { secondsSinceMidnight } = algeriaLocalSecondsSinceMidnight(atUnixSeconds);
  return Math.floor(secondsSinceMidnight / 3600);
}

/**
 * The port for reading tariffs.
 *
 * Physically this is an interface read by the module; the PostGIS-backed implementation lands in
 * Phase 1 with the migrations. The seam is deliberate and documented, not a hidden stub.
 */
/**
 * The port for reading tariffs.
 *
 * One method, deliberately. The Phase 0 version had an `activeSnapshot()` alongside it "for callers
 * that must not pay an await", and the review found where that led: the database store cannot honour
 * a synchronous price read without caching, a cached price is a price that can be wrong, and the sync
 * method was what kept the env store in place. Async is the honest shape for "read the row that
 * applies now".
 */
export interface TariffStore {
  /** The tariff in force `now()`, with its vehicle-class multipliers. */
  active(): Promise<Tariff>;
}

export interface QuoteInput {
  readonly distanceMeters: number;
  readonly vehicleClass: VehicleClass;
}

export interface ChargedQuote {
  readonly result: PriceResult;
  readonly total: Money;
}

@Injectable()
export class TariffService {
  private readonly logger = new Logger(TariffService.name);

  /**
   * The store is injected (ADR-0008), so the environment-backed store is a provider rather than a
   * hardcoded construction.
   *
   * The clock is injected too. Without it, `atUnixSeconds` came from `Date.now()` at the call site,
   * which is untestable and is how the night surcharge ended up being decided by the caller (see the
   * controller: `localHour` is no longer a client input, so the hour is derived here from the clock).
   */
  /**
   * Both dependencies carry an explicit `@Inject` token.
   *
   * This is not decoration: the dev server runs through esbuild, which emits no `design:paramtypes`
   * metadata, so a class-typed parameter resolves to `undefined` and the service dies with
   * "Cannot read properties of undefined". The tokens are what Nest has to go on.
   */
  constructor(
    @Inject(TARIFF_STORE_PROVIDER) private readonly store: TariffStore,
    @Inject(CLOCK_PROVIDER) private readonly clock: Clock,
  ) {}

  /** The tariff in force now, so an admin route can show what a quote would be. */
  async activeTariff(): Promise<Tariff> {
    return validateTariffAndSnapshot(await this.store.active());
  }

  /**
   * Compute a quote.
   *
   * This is a quote, never a commitment: the authoritative price is frozen into an immutable snapshot
   * when the customer confirms (docs/API-DESIGN.md §3, Phase 3).
   *
   * The night surcharge's local hour is derived from the injected clock, never from the request: a
   * price-determining input must not be under the caller's control (ADR-0010). A client that can
   * suppress the night surcharge can be quoted 20% below the tariff and have that number frozen into
   * the snapshot at confirmation.
   */
  async compute(input: QuoteInput): Promise<ChargedQuote> {
    this.assertInput(input);
    const tariff = validateTariffAndSnapshot(await this.store.active());
    return this.computeWith(tariff, input);
  }

  private computeWith(tariff: Tariff, input: QuoteInput): ChargedQuote {
    const atUnixSeconds = this.clock.unixSeconds();
    const priceInput: PriceInput = {
      distanceMeters: input.distanceMeters,
      vehicleClass: input.vehicleClass,
      atUnixSeconds,
      // The hour is derived from the clock, server-side, every time.
      localHour: localHourAt(atUnixSeconds),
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
