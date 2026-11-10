import { Module } from "@nestjs/common";
import type { Clock } from "@roadhelp/shared";
import { TARIFF_STORE_PROVIDER, CLOCK_PROVIDER, TARIFF_SERVICE } from "./tokens.js";
import { TariffController } from "./tariff.controller.js";
import { TariffService } from "./tariff.service.js";
import type { TariffStore } from "./tariff.service.js";

@Module({
  controllers: [TariffController],
  providers: [
    // The store is a provider, not a construction inside the service (ADR-0008): the database store
    // and the env-backed one are interchangeable, and a test can inject either.
    // The env fallback exists so a deployment without a reachable database still prices a quote from
    // the seed configuration — but TARIFF_STORE selects it, so the switch is a configuration change.
    {
      provide: TARIFF_SERVICE,
      inject: [TARIFF_STORE_PROVIDER, CLOCK_PROVIDER],
      useFactory: (store: TariffStore, clock: Clock): TariffService =>
        new TariffService(store, clock),
    },
  ],
  exports: [TARIFF_SERVICE],
})
export class TariffModule {}
