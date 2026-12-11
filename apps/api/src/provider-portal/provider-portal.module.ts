/**
 * The provider's own reading surfaces: what they earned, and where to wait next.
 *
 * `AuthModule` is imported for ONE provider, `RATE_LIMIT_STORE`, so these routes read the
 * deployment's one rate-limit store rather than declaring their own — a second store is a second
 * budget, and a limit nobody can reason about. `PG_POOL` is already global (AppModule).
 *
 * The three routes here are reads, and they are grouped because they answer one question: "how am I
 * doing, and where should I be next". The two controllers share `providerIdFor`
 * (`dispatch/provider-scope.ts`) rather than each re-deriving who the caller is — a scope check that
 * drifts between controllers is an authorization bug.
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { RateLimitGuard } from "../dispatch/rate-limit.guard.js";
import { RoutingModule } from "../routing/routing.module.js";
import { DashboardController } from "./dashboard.controller.js";
import { EarningsController } from "./earnings.controller.js";
import { ProviderRoutesController } from "./routes.controller.js";
import { StagingController } from "./staging.controller.js";

@Module({
  imports: [AuthModule, RoutingModule],
  controllers: [
    DashboardController,
    EarningsController,
    ProviderRoutesController,
    StagingController,
  ],
  providers: [RateLimitGuard],
})
export class ProviderPortalModule {}
