/**
 * The emergency-numbers surface: configuration in, `tel:` links out (docs/API-DESIGN.md §5).
 *
 * `AuthModule` is imported for ONE provider: `RATE_LIMIT_STORE`, which `@UseGuards(RateLimitGuard)`
 * on the controller resolves from its own module's context. AuthModule is the owner of that store and
 * exports it, so this module reads the same store the dispatch routes use rather than declaring a
 * second one — two stores would be two budgets, and a public route with a private budget is a limit
 * nobody can reason about (the same reason DispatchModule imports it).
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { RateLimitGuard } from "../dispatch/rate-limit.guard.js";
import { EmergencyController } from "./emergency.controller.js";

@Module({
  imports: [AuthModule],
  controllers: [EmergencyController],
  providers: [RateLimitGuard],
})
export class EmergencyModule {}
