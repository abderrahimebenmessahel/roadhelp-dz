import { Module } from "@nestjs/common";
import { OsrmRouting, OsrmOptions, RoutingPort } from "./routing.service.js";
import { ROUTING_PORT } from "./tokens.js";
import type { Env } from "../config/env.schema.js";

/**
 * Wiring for the routing adapter (ADR-0008: env-selected, and a missing configuration fails the boot).
 *
 * `OSRM_BASE_URL` is required, because a platform that silently answers 0 km when OSRM is absent is
 * worse than one that refuses to start.
 */
@Module({
  providers: [
    {
      provide: ROUTING_PORT,
      inject: ["ENV"],
      useFactory: (env: Env): RoutingPort => {
        const options: OsrmOptions = {
          baseUrl: env.OSRM_BASE_URL,
          timeoutMs: env.OSRM_TIMEOUT_MS,
          maxRetries: env.OSRM_MAX_RETRIES,
        };
        return new OsrmRouting(options);
      },
    },
  ],
  exports: [ROUTING_PORT],
})
export class RoutingModule {}
