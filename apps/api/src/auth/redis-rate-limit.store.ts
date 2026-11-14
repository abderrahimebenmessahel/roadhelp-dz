/**
 * The Redis-backed fixed-window rate limiter.
 *
 * Three commands, one transaction (MULTI/EXEC), so the increment and the expiry are decided
 * together: an `INCR` without a matching `EXPIRE` is a bucket that never resets, which is a
 * permanent lockout of the very phone number an attacker wanted to flood. `EXPIRE … NX` arms the
 * TTL only on the first write of a window, so a re-count inside the window cannot extend it.
 *
 * The `TTL` read-back exists to repair the one state the transaction cannot prevent on its own: a
 * process killed between `INCR` and `EXPIRE` (or an operator's `FLUSHALL` racing the window) would
 * leave a key with no TTL, and the bucket would then never free. A non-positive TTL re-arms it.
 *
 * When Redis is unreachable, every method throws — the alternative would be letting requests
 * through unlimited, which docs/SECURITY.md §3 (Denial of service) explicitly forbids.
 */

import type { Redis } from "ioredis";
import { DomainError } from "@roadhelp/shared";
import type { RateLimitDecision, RateLimitStore } from "./rate-limit.store.js";

/** A Redis reply that is not the integer a counter command promised. */
const UNREADABLE_COUNTER =
  "The rate limiter's counter could not be read from Redis. Refusing to guess a count and allow " +
  "an unlimited request (docs/SECURITY.md §3, Denial of service).";

export class RedisRateLimitStore implements RateLimitStore {
  constructor(private readonly redis: Redis) {}

  async consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitDecision> {
    const results = await this.redis
      .multi()
      .incr(key)
      .expire(key, windowSeconds, "NX")
      .ttl(key)
      .exec();

    if (results === null) {
      // MULTI with no commands, or a discarded transaction: neither can happen here, so the honest
      // answer is that the store is misbehaving rather than to assume a count.
      throw new DomainError("integration_unavailable", UNREADABLE_COUNTER);
    }

    const count = readInteger(results[0]);
    const timeToLive = readInteger(results[2]);
    // A key that lost its TTL would lock the bucket forever, so repair it before returning.
    const ttl = timeToLive > 0 ? timeToLive : await this.rearmExpiry(key, windowSeconds);
    const resetSeconds = Math.max(1, ttl);

    if (count > limit) {
      return { allowed: false, limit, remaining: 0, resetSeconds, retryAfterSeconds: resetSeconds };
    }
    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - count),
      resetSeconds,
      retryAfterSeconds: 0,
    };
  }

  /** Shut the client down with the module (Nest calls this on application shutdown). */
  onModuleDestroy(): Promise<void> {
    this.redis.disconnect();
    return Promise.resolve();
  }

  /**
   * Resolve once the client's socket is up, or reject if it never gets there.
   *
   * Why this exists: the very first request after a boot can arrive while the connection is still
   * being established, and `enableOfflineQueue: false` (fail fast rather than park a command) means
   * that request gets "unavailable" instead of an answer — the truthful one, but a caller that can
   * wait for readiness tells the difference between "no budget" and "not connected yet".
   */
  whenReady(timeoutMs = 10_000): Promise<void> {
    if (this.redis.status === "ready") return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `the rate limiter's Redis connection was not ready after ${String(timeoutMs)} ms`,
          ),
        );
      }, timeoutMs);
      const settle = (error?: Error): void => {
        clearTimeout(timer);
        this.redis.off("ready", onReady);
        this.redis.off("end", onEnd);
        this.redis.off("error", onError);
        if (error === undefined) resolve();
        else reject(error);
      };
      const onReady = (): void => settle();
      const onEnd = (): void => settle(new Error("the rate limiter's Redis connection closed"));
      const onError = (error: Error): void => settle(error);
      this.redis.once("ready", onReady);
      this.redis.once("end", onEnd);
      this.redis.once("error", onError);
    });
  }

  private async rearmExpiry(key: string, windowSeconds: number): Promise<number> {
    await this.redis.expire(key, windowSeconds);
    return windowSeconds;
  }
}

/** Unwrap one MULTI reply entry, failing closed on a Redis-level error. */
function readInteger(entry: readonly [Error | null, unknown] | undefined): number {
  if (entry === undefined) {
    throw new DomainError("integration_unavailable", UNREADABLE_COUNTER);
  }
  const [error, value] = entry;
  if (error !== null) {
    throw new DomainError("integration_unavailable", `${UNREADABLE_COUNTER} (${error.message})`);
  }
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new DomainError("integration_unavailable", UNREADABLE_COUNTER);
  }
  return value;
}
