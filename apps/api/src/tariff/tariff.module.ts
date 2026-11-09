import { Module } from "@nestjs/common";
import { TariffController } from "./tariff.controller.js";
import { TariffService } from "./tariff.service.js";
import type { Env } from "../config/env.schema.js";

@Module({
  controllers: [TariffController],
  providers: [
    {
      provide: TariffService,
      // The typed config is a global provider (app.module.ts) so every module can inject it; this
      // factory is where a bad tariff fails the boot instead of serving a wrong price.
      inject: ["ENV"],
      useFactory: (env: Env): TariffService => new TariffService(env),
    },
  ],
  exports: [TariffService],
})
export class TariffModule {}
