/**
 * The admin module: the routes, the service, the audit trail and the state machine.
 *
 * `ProvidersModule` exports `AuditLogService`, so an admin decision writes to the same append-only
 * trail as a document review. `@roadhelp/dispatch`'s `RequestStateMachine` is constructed here from
 * the shared pool — the CLASS is the one implementation of the legal transitions; the `DispatchModule`
 * is deliberately not imported because its BullMQ queue and routing adapter are not needed on a
 * dashboard screen.
 */
import { Module } from "@nestjs/common";
import pg from "pg";
import { RequestStateMachine } from "@roadhelp/dispatch";
import { PG_POOL } from "../app.tokens.js";
import { REQUEST_STATE_MACHINE } from "../dispatch/tokens.js";
import { ProvidersModule } from "../providers/providers.module.js";
import { RealtimeModule } from "../realtime/realtime.module.js";
import { MarketModule } from "../market/market.module.js";
import { AdminController } from "./admin.controller.js";
import { AdminService } from "./admin.service.js";

/**
 * The admin module: the routes, the service, the audit trail and the state machine.
 *
 * `ProvidersModule` exports `AuditLogService`, so an admin decision writes to the same append-only
 * trail as a document review. The state machine is constructed HERE, from the shared pool, instead of
 * importing `DispatchModule`: a dispute is one request transition, and importing the dispatch module
 * would also open its BullMQ queue and its routing adapter for a screen that needs neither. The CLASS
 * is still `@roadhelp/dispatch`'s — there is one implementation of the legal transitions.
 */
@Module({
  imports: [ProvidersModule, RealtimeModule, MarketModule],
  controllers: [AdminController],
  providers: [
    AdminService,
    {
      provide: REQUEST_STATE_MACHINE,
      inject: [PG_POOL],
      useFactory: (pool: pg.Pool): RequestStateMachine => new RequestStateMachine(pool),
    },
  ],
})
export class AdminModule {}
