/**
 * The rate-limit port (ADR-0008: integrations and infrastructure sit behind ports).
 *
 * Why a port and not an `if (redis)` branch: docs/SECURITY.md §3 (Denial of service) requires that
 * a rate-limited path fails LOUDLY when its store is unavailable — "Redis as a single point of
 * failure → fail loudly (503 + alert) rather than silently allowing unlimited access". A port makes
 * that a property of the wiring instead of a developer's memory: the module selects the Redis
 * implementation from the environment and throws `IntegrationNotConfiguredError` without it
 * (AGENTS.md §2.2), so the OTP endpoints can never quietly run with no limit at all.
 */

/** One fixed-window decision, in a shape an HTTP handler can turn into headers. */
export interface RateLimitDecision {
  readonly allowed: boolean;
  /** The configured maximum for the window. */
  readonly limit: number;
  /** Requests still permitted in the current window. */
  readonly remaining: number;
  /** Seconds until the window resets and the bucket frees. */
  readonly resetSeconds: number;
  /** Seconds to wait before retrying; 0 while the request is allowed. */
  readonly retryAfterSeconds: number;
}

export interface RateLimitStore {
  /**
   * Consume one unit of budget for `key`, over a fixed window of `windowSeconds`.
   *
   * A rejected call still consumes. That is deliberate: an attacker probing a limited endpoint
   * must not be able to push the window forward by hammering it, so the counter only ever grows
   * toward the limit inside a window.
   */
  consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitDecision>;
}

/**
 * An in-memory fixed-window counter. **For unit tests only.**
 *
 * It is deliberately NOT selectable from the environment: a per-process counter in a multi-instance
 * deployment divides the budget by the instance count, and an attacker who spreads requests across
 * instances gets a fresh bucket per instance. Production selects {@link RedisRateLimitStore}
 * (see `auth.module.ts`) and refuses to boot without Redis; unit tests construct this directly so
 * the OTP limits can be exercised without a Redis container.
 */
export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly windows = new Map<string, { count: number; resetAtMs: number }>();

  // Not `async`: the counter is a synchronous map read, and the repo's lint config forbids an
  // `async` function with no `await`. The Promise return is the port's contract, nothing more.
  consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitDecision> {
    const now = Date.now();
    const existing = this.windows.get(key);
    if (existing === undefined || existing.resetAtMs <= now) {
      this.windows.set(key, { count: 1, resetAtMs: now + windowSeconds * 1000 });
      return Promise.resolve({
        allowed: true,
        limit,
        remaining: Math.max(0, limit - 1),
        resetSeconds: windowSeconds,
        retryAfterSeconds: 0,
      });
    }
    existing.count += 1;
    const resetSeconds = Math.max(1, Math.ceil((existing.resetAtMs - now) / 1000));
    if (existing.count > limit) {
      return Promise.resolve({
        allowed: false,
        limit,
        remaining: 0,
        resetSeconds,
        retryAfterSeconds: resetSeconds,
      });
    }
    return Promise.resolve({
      allowed: true,
      limit,
      remaining: Math.max(0, limit - existing.count),
      resetSeconds,
      retryAfterSeconds: 0,
    });
  }

  /** Forget every window, so a test that shares one store starts from a clean slate. */
  reset(): void {
    this.windows.clear();
  }
}
