import { Global, Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_PIPE } from "@nestjs/core";
import { ValidationPipe } from "@nestjs/common";
import pg from "pg";
import { systemClock } from "@roadhelp/shared";
import { buildConfig, type Env } from "./config/env.schema.js";
import { ENV_TOKEN, PG_POOL } from "./app.tokens.js";
import { createPool } from "./db/repository.js";
import { ProblemDetailsFilter } from "./common/problem-details.filter.js";
import { TariffModule } from "./tariff/tariff.module.js";
import { TARIFF_STORE_PROVIDER, CLOCK_PROVIDER } from "./tariff/tokens.js";
import type { TariffStore } from "./tariff/tariff.service.js";
import type { OtpDeliveryPort } from "./auth/auth.service.js";
import { PostgresTariffStore } from "./tariff/tariff-store.js";
import { EnvTariffStore } from "./tariff/env-tariff.store.js";
import { HealthModule } from "./health/health.module.js";
import { DiagnosticModule } from "./diagnostic/diagnostic.module.js";
import { AuthModule } from "./auth/auth.module.js";
import { DirectoryModule } from "./directory/directory.module.js";
import { ProvidersModule } from "./providers/providers.module.js";
import { DispatchModule } from "./dispatch/dispatch.module.js";
import { EmergencyModule } from "./emergency/emergency.module.js";
import { TripsModule } from "./trips/trips.module.js";
import { ProviderPortalModule } from "./provider-portal/provider-portal.module.js";
import { AdminModule } from "./admin/admin.module.js";
import { RealtimeModule } from "./realtime/realtime.module.js";
import { AuthGuard } from "./auth/auth.guard.js";
import { ConsoleOtpDelivery, NoDeliveryAdapter, OTP_DELIVERY } from "./auth/delivery.adapter.js";

/** The clock token: time is injected, never read from a global inside a domain rule. */
export const CLOCK = "CLOCK";

/** Selects which tariff store serves. `postgres` is the default; `env` is the seeded fallback. */
export const TARIFF_STORE = "TARIFF_STORE";

/**
 * The application module.
 *
 * Three things are deliberately global:
 *  - the typed configuration, so no module re-parses `process.env`;
 *  - the problem-details filter and the validation pipe, so no route can opt out of them;
 *  - the pool, the clock and the tariff store, so a feature module never constructs a connection or
 *    reads the wall clock itself.
 *  - the clock, so no domain rule reads a global.
 */
@Global()
@Module({
  // Auth, directory and providers are wired here. Auth's module deliberately does not default its
  // OTP delivery port (a fake delivery is a fake success path), so the adapter is supplied one level
  // up, which is also where the production guard lives.
  imports: [
    TariffModule,
    HealthModule,
    DiagnosticModule,
    AuthModule,
    DirectoryModule,
    ProvidersModule,
    DispatchModule,
    ProviderPortalModule,
    AdminModule,
    EmergencyModule,
    TripsModule,
    RealtimeModule,
  ],
  providers: [
    // Built once here and injected everywhere. A malformed environment fails the boot here, loudly.
    {
      provide: ENV_TOKEN,
      useFactory: (): Env => buildConfig(process.env as Record<string, unknown>),
    },
    {
      provide: PG_POOL,
      inject: [ENV_TOKEN],
      useFactory: (env: Env): pg.Pool => createPool(env.DATABASE_URL),
    },
    { provide: CLOCK_PROVIDER, useValue: systemClock },
    {
      provide: OTP_DELIVERY,
      inject: [ENV_TOKEN],
      useFactory: (env: Env): OtpDeliveryPort =>
        env.OTP_DELIVERER === "console" ? new ConsoleOtpDelivery(env) : new NoDeliveryAdapter(),
    },
    {
      provide: TARIFF_STORE_PROVIDER,
      inject: [PG_POOL, ENV_TOKEN],
      useFactory: (pool: pg.Pool, env: Env): TariffStore => {
        // The database store is the default: a price must be replayable from the row its snapshot
        // points at, which an environment variable cannot be after a redeploy (ADR-0010). The env
        // store is the fallback for a deployment with no reachable database, and it is selected by
        // configuration rather than by a hardcoded branch.
        // TARIFF_STORE is a configuration token, not an Env field: the store choice is a deployment
        // decision, and a test overrides the provider rather than the environment.
        const selected: string = process.env["TARIFF_STORE"] ?? "postgres";
        if (selected === "env") return new EnvTariffStore(env);
        return new PostgresTariffStore(pool);
      },
    },
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
    // The RBAC guard is GLOBAL, because a route that forgets `@UseGuards` is a route with no
    // authorization: the default must be "deny", not "whichever controller remembered". A route opts
    // out explicitly with `@Public()` (health, the OTP entry points themselves).
    { provide: APP_GUARD, useClass: AuthGuard },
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
  // TariffService is deliberately NOT re-exported here: TariffModule owns and exports it, and the
  // version that app.module provided was what kept the env store hardcoded. Listing it here made
  // Nest scan for a provider this module no longer declares.
  // Everything a feature module injects: the configuration, the pool, both injected clocks, and the
  // OTP delivery adapter. TariffService is deliberately NOT re-exported (TariffModule owns it).
  exports: [ENV_TOKEN, PG_POOL, CLOCK_PROVIDER, TARIFF_STORE_PROVIDER, OTP_DELIVERY],
})
export class AppModule {}

/**
 * The environment-backed store, kept for deployments without a database.
 *
 * It is constructed here rather than imported from `tariff.service.ts` because the service module
 * should not own the choice of adapter: `app.module.ts` decides what the store is, and a test decides
 * differently. Its behaviour is the Phase 0 behaviour — read the seed values from the environment.
 */
