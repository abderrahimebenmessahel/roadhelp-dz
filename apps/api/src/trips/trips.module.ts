/**
 * The public trip page's surface (docs/API-DESIGN.md §5).
 *
 * Two modules are imported, each for ONE provider, so the trip route reads the same instances
 * everything else uses rather than declaring its own:
 *
 *  - `AuthModule`, for `RATE_LIMIT_STORE`: a public route must share the deployment's one store,
 *    because a second store is a second budget and a limit nobody can reason about.
 *  - `RoutingModule`, for `ROUTING_PORT`: the ETA on a shared link is the same OSRM call the
 *    customer's map makes, so a recipient is never told a number computed by a different engine.
 *
 * `PG_POOL` is already global (AppModule), so it is not imported here.
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { RoutingModule } from "../routing/routing.module.js";
import { RateLimitGuard } from "../dispatch/rate-limit.guard.js";
import { TripsController } from "./trips.controller.js";

@Module({
  imports: [AuthModule, RoutingModule],
  controllers: [TripsController],
  providers: [RateLimitGuard],
})
export class TripsModule {}
