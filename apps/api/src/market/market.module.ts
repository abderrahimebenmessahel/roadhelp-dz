/**
 * Market-statistics wiring.
 *
 * Its own Redis connection, like the rate limiter's: the auth module's client is private, and two
 * consumers sharing one connection would let a slow read delay an OTP check. `REDIS_URL` is optional
 * in the schema, so an unset value yields a null client and "—" rather than a boot failure: the
 * average is guidance, not an authorization decision.
 */

import { Module } from "@nestjs/common";
import { Redis } from "ioredis";
import type { Env } from "../config/env.schema.js";
import { ENV_TOKEN } from "../app.tokens.js";
import { MarketStatsService } from "./market.service.js";
import { MARKET_REDIS, MARKET_STATS } from "./tokens.js";

@Module({
  providers: [
    {
      provide: MARKET_REDIS,
      inject: [ENV_TOKEN],
      useFactory: (env: Env): Redis | null => {
        if (env.REDIS_URL === null || env.REDIS_URL.length === 0) return null;
        return new Redis(env.REDIS_URL, {
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
          connectionName: "roadhelp-market-stats-reader",
        });
      },
    },
    {
      provide: MARKET_STATS,
      inject: [MARKET_REDIS],
      useFactory: (redis: Redis | null): MarketStatsService => new MarketStatsService(redis),
    },
  ],
  exports: [MARKET_STATS],
})
export class MarketModule {}
