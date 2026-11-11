import { Module } from "@nestjs/common";
import { OsrmRouting, type OsrmOptions, type RoutingPort } from "@roadhelp/dispatch";
import { ROUTING_PORT } from "./tokens.js";
import type { Env } from "../config/env.schema.js";

/**
 * Wiring for the routing adapter (ADR-0008: env-selected, and a missing configuration fails the boot).
 *
 * The adapter itself lives in `@roadhelp/dispatch`, because the worker's dispatch round needs the
 * same one: two OSRM clients would drift (one caching, one not; one retrying, one not). This module
 * only decides what it is constructed with.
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
          // Routes are cached per coordinate pair for this long: dispatch asks about the same
          // provider positions on every round of every nearby request (docs/API-DESIGN.md §4).
          cacheTtlSeconds: env.OSRM_CACHE_TTL_SECONDS,
        };
        return new OsrmRouting(options);
      },
    },
  ],
  exports: [ROUTING_PORT],
})
export class RoutingModule {}
