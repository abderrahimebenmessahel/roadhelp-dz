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
  RequestStateMachine,
  buildPolicy,
  type DispatchQueuePort,
  type RoutingPort,
} from "@roadhelp/dispatch";
import { ENV_TOKEN, PG_POOL } from "../app.module.js";
import { ROUTING_PORT } from "../routing/tokens.js";
import { RoutingModule } from "../routing/routing.module.js";
import {
  ACCEPTANCE_SERVICE,
  DISPATCH_QUEUE,
  DISPATCH_SERVICE,
  IDEMPOTENCY_SERVICE,
  REQUEST_STATE_MACHINE,
} from "./tokens.js";
import { OffersController } from "./offers.controller.js";
import { ProviderJobsController } from "./provider-jobs.controller.js";
import { RequestsController } from "./requests.controller.js";
import { BullMqDispatchQueue } from "./queue.adapter.js";

@Module({
  imports: [RoutingModule],
  controllers: [RequestsController, OffersController, ProviderJobsController],
  providers: [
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
      ): DispatchService => new DispatchService(pool, routing, state, dispatchPolicyFrom(env)),
    },
    {
      provide: ACCEPTANCE_SERVICE,
      inject: [PG_POOL, REQUEST_STATE_MACHINE],
      useFactory: (pool: pg.Pool, state: RequestStateMachine): AcceptanceService =>
        new AcceptanceService(pool, state),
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
    DISPATCH_SERVICE,
    ACCEPTANCE_SERVICE,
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
  readonly MAX_DISPATCH_ROUNDS: number;
}): DispatchPolicy {
  return buildPolicy({
    offerTimeoutSeconds: env.OFFER_TIMEOUT_SECONDS,
    maxRounds: env.MAX_DISPATCH_ROUNDS,
  });
}
