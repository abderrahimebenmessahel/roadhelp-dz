/**
 * The environment-backed tariff store, for a deployment with no reachable database.
 *
 * It is a separate provider rather than a branch inside the service (ADR-0008): the service does not
 * know which store it has, so a test can inject this one and `app.module.ts` selects it by
 * configuration. The Phase 0 version of this class lived inside `tariff.service.ts` and was
 * hardcoded in the constructor, which the code review found meant the database store could never be
 * swapped in.
 *
 * Prices read from the environment are NOT replayable: a dispute needs the row a snapshot's
 * `tariffVersionId` points at, and an env value can change with a redeploy (ADR-0010). So
 * `TARIFF_STORE=env` is a documented fallback, not the default — the default is `postgres`.
 */

import type { Tariff } from "@roadhelp/shared";
import type { Env } from "../config/env.schema.js";
import type { TariffStore } from "./tariff.service.js";

export class EnvTariffStore implements TariffStore {
  constructor(private readonly env: Env) {}

  active(): Promise<Tariff> {
    // Synchronous data behind an async port, so a caller cannot accidentally treat this store as
    // cacheable: it is re-read on every quote, exactly like the database one.
    return Promise.resolve({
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
      remoteThresholdKm: this.env.SEED_REMOTE_THRESHOLD_KM,
      nightWindow: { startHour: 22, endHour: 6 },
      vehicleClassMultipliersBp: {
        MOTORBIKE: 10000,
        CITADINE: 10000,
        BERLINE: 11500,
        SUV_4X4: 12500,
        UTILITAIRE: 13500,
        POIDS_LOURD: 18000,
      },
    });
  }
}
