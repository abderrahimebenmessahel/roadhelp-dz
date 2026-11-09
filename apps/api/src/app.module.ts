import { Global, Module } from "@nestjs/common";
import { APP_FILTER, APP_PIPE } from "@nestjs/core";
import { ValidationPipe } from "@nestjs/common";
import { buildConfig, type Env } from "./config/env.schema.js";
import { ProblemDetailsFilter } from "./common/problem-details.filter.js";
import { TariffModule } from "./tariff/tariff.module.js";
import { TariffService } from "./tariff/tariff.service.js";
import { HealthModule } from "./health/health.module.js";
import { DiagnosticModule } from "./diagnostic/diagnostic.module.js";

/** The token the tariff factory injects. Exported so tests can supply a config. */
export const ENV_TOKEN = "ENV";

/**
 * The application module.
 *
 * Two things are deliberately global:
 *  - the typed configuration, so no module re-parses `process.env`, and
 *  - the problem-details filter and the validation pipe, so no route can opt out of them.
 */
@Global()
@Module({
  imports: [TariffModule, HealthModule, DiagnosticModule],
  providers: [
    // Built once here and injected everywhere. A malformed environment fails the boot here, loudly.
    {
      provide: ENV_TOKEN,
      useFactory: (): Env => buildConfig(process.env as Record<string, unknown>),
    },
    {
      provide: TariffService,
      inject: [ENV_TOKEN],
      useFactory: (env: Env): TariffService => new TariffService(env),
    },
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
    // `forbidNonWhitelisted` is the security property: a client cannot smuggle an extra field
    // (a price, a role, another user's id) into a request and have it silently ignored.
    {
      provide: APP_PIPE,
      useValue: new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    },
  ],
  exports: [ENV_TOKEN, TariffService],
})
export class AppModule {}
