/**
 * Dispatch wiring: the engine from `@roadhelp/dispatch`, the HTTP surface, and the queue port.
 *
 * The engine is framework-free and shared with the worker, so this module only decides what it is
 * constructed with: the global pool, the routing port, and the deployment's dispatch policy read from
 * the environment (one source of truth: `DEFAULT_DISPATCH_POLICY` in `@roadhelp/shared`, overridden
 * by `OFFER_TIMEOUT_SECONDS` and `MAX_DISPATCH_ROUNDS`).
 */

import { Module } from "@nestjs/common";
import pg from "pg";
import type { DispatchPolicy } from "@roadhelp/shared";
import type { Env } from "../config/env.schema.js";
import {
  AcceptanceService,
  DispatchService,
  IdempotencyService,
  ProposalService,
  RequestStateMachine,
  buildPolicy,
  type DispatchQueuePort,
  type RoutingPort,
} from "@roadhelp/dispatch";
import { ENV_TOKEN, PG_POOL } from "../app.tokens.js";
import { ROUTING_PORT } from "../routing/tokens.js";
import { AuthModule } from "../auth/auth.module.js";
import { RoutingModule } from "../routing/routing.module.js";
import { TariffModule } from "../tariff/tariff.module.js";
import { RealtimeModule } from "../realtime/realtime.module.js";
import {
  ACCEPTANCE_SERVICE,
  DISPATCH_QUEUE,
  DISPATCH_SERVICE,
  IDEMPOTENCY_SERVICE,
  PROPOSAL_SERVICE,
  REQUEST_STATE_MACHINE,
} from "./tokens.js";
import { RateLimitGuard } from "./rate-limit.guard.js";
import { OffersController } from "./offers.controller.js";
import { ProposalsController } from "./proposals.controller.js";
import { ProviderJobsController } from "./provider-jobs.controller.js";
import { RequestsController } from "./requests.controller.js";
import { MarketModule } from "../market/market.module.js";
import { BullMqDispatchQueue } from "./queue.adapter.js";

@Module({
  // AuthModule supplies the rate-limit store the dispatch routes are limited through; RoutingModule
  // the OSRM adapter the dispatch engine ranks with; and TariffModule the engine that computes the
  // fixed price a request is created at (ADR-0010: a price is never client-supplied).
  imports: [RoutingModule, AuthModule, TariffModule, RealtimeModule, MarketModule],
  // The rate-limit store is exported by AuthModule, which app.module imports: the dispatch module does
  // not re-declare it, because two stores would be two budgets.
  controllers: [RequestsController, OffersController, ProposalsController, ProviderJobsController],
  providers: [
    RateLimitGuard,
    {
      provide: REQUEST_STATE_MACHINE,
      inject: [PG_POOL],
      useFactory: (pool: pg.Pool): RequestStateMachine => new RequestStateMachine(pool),
    },
    {
      provide: DISPATCH_SERVICE,
      inject: [PG_POOL, ROUTING_PORT, REQUEST_STATE_MACHINE, ENV_TOKEN],
      useFactory: (
        pool: pg.Pool,
        routing: RoutingPort,
        state: RequestStateMachine,
        env: Env,
      ): DispatchService =>
        new DispatchService(pool, routing, state, dispatchPolicyFrom(env), env.PROPOSAL_MAX_DZD),
    },
    {
      provide: ACCEPTANCE_SERVICE,
      inject: [PG_POOL, REQUEST_STATE_MACHINE],
      useFactory: (pool: pg.Pool, state: RequestStateMachine): AcceptanceService =>
        new AcceptanceService(pool, state),
    },
    {
      provide: PROPOSAL_SERVICE,
      inject: [PG_POOL, REQUEST_STATE_MACHINE, ENV_TOKEN],
      useFactory: (pool: pg.Pool, state: RequestStateMachine, env: Env): ProposalService =>
        new ProposalService(pool, state, env.PROPOSAL_TTL_SECONDS),
    },
    {
      provide: IDEMPOTENCY_SERVICE,
      inject: [PG_POOL],
      useFactory: (pool: pg.Pool): IdempotencyService => new IdempotencyService(pool),
    },
    {
      provide: DISPATCH_QUEUE,
      inject: [ENV_TOKEN],
      useFactory: (env: Env): DispatchQueuePort => new BullMqDispatchQueue({ url: env.REDIS_URL }),
    },
  ],
  exports: [
    RateLimitGuard,
    DISPATCH_SERVICE,
    ACCEPTANCE_SERVICE,
    PROPOSAL_SERVICE,
    IDEMPOTENCY_SERVICE,
    REQUEST_STATE_MACHINE,
    DISPATCH_QUEUE,
  ],
})
export class DispatchModule {}

/**
 * The dispatch policy actually in force: the shared defaults, overridden by the environment.
 *
 * `OFFER_TIMEOUT_SECONDS` and `MAX_DISPATCH_ROUNDS` are not decoration here — they are the only
 * knobs a deployment has, and reading them is what makes them real rather than dead configuration.
 */
export function dispatchPolicyFrom(env: {
  readonly OFFER_TIMEOUT_SECONDS: number;
  readonly OFFER_BATCH_SIZE: number;
  readonly MAX_DISPATCH_ROUNDS: number;
}): DispatchPolicy {
  return buildPolicy({
    offerTimeoutSeconds: env.OFFER_TIMEOUT_SECONDS,
    batchSize: env.OFFER_BATCH_SIZE,
    maxRounds: env.MAX_DISPATCH_ROUNDS,
  });
}
