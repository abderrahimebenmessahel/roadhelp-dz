import { Controller, Get, Logger } from "@nestjs/common";
import { Public } from "../auth/auth.guard.js";

/** One dependency probe. Phase 0 has none beyond the process itself. */
export interface ReadinessCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail?: string;
}

/**
 * Health endpoints.
 *
 * `@Public()` because the RBAC guard is registered globally (app.module.ts): without the decorator the
 * guard denies these routes, the container healthcheck fails, and a running stack reports itself dead.
 * That is exactly what the Phase 2 security audit caught — the guard worked perfectly and shut the
 * front door.
 *
 * They are the only routes a caller can reach without an access token, because neither exposes data.
 */
@Controller("health")
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  /**
   * Liveness.
   *
   * Deliberately carries no version, commit, or uptime information: a health endpoint that
   * fingerprints the deployment is free reconnaissance (docs/SECURITY.md §3 and §5).
   */
  @Public()
  @Get("live")
  live(): { status: string } {
    return { status: "live" };
  }

  /**
   * Readiness.
   *
   * Phase 0 truth: this checks nothing external, because there is no database, no Redis, no OSRM and
   * no MinIO to check yet. Phase 1-2 adds each dependency probe and this endpoint then starts
   * reporting them. Returning "ready" without those probes is recorded as KL-03 in
   * docs/KNOWN-LIMITS.md — an honest answer, not a green light for production.
   */
  @Public()
  @Get("ready")
  ready(): { status: string; checks: readonly ReadinessCheck[] } {
    const checks: readonly ReadinessCheck[] = [
      { name: "process", ok: true },
      { name: "configuration", ok: true },
    ];
    this.logger.debug(
      `readiness: ${String(checks.filter((c) => c.ok).length)}/${String(checks.length)} checks green ` +
        "(external probes are Phase 1-2, KL-03)",
    );
    return { status: "ready", checks };
  }
}
