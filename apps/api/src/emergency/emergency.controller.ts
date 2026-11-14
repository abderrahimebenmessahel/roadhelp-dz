/**
 * The emergency numbers, from configuration (docs/API-DESIGN.md §5, AGENTS.md §6).
 *
 * Two rules this file enforces:
 *
 *  1. **The numbers are deployment configuration** (`EMERGENCY_NUMBERS` in the environment), never
 *     hard-coded in a UI string. A wrong 14 in an emergency flow is the worst bug in the product, so
 *     the digits come from the same place an operator changes them.
 *  2. **The route is public and cacheable.** A stranded driver with no account, and possibly no
 *     network, must still be able to read the list: the response carries the `tel:` URL the SOS
 *     button dials, so the client's offline copy is exactly this payload.
 *
 * The numbers returned are the ones parsed — never invented: if the configuration is malformed the
 * application refuses to start (env.schema.ts), not this route.
 */

import { Controller, Get, Inject, UseGuards } from "@nestjs/common";
import { Public } from "../auth/auth.guard.js";
import type { Env } from "../config/env.schema.js";
import { ENV_TOKEN } from "../app.tokens.js";
import { RateLimit, RateLimitGuard } from "../dispatch/rate-limit.guard.js";

interface EmergencyNumberResponse {
  /** The localized label, in the language the deployment was configured for. */
  readonly label: string;
  readonly labelAr: string;
  readonly labelFr: string;
  /** The digits, exactly as configured. */
  readonly phone: string;
  /** The native dial link, which works with no network. */
  readonly telUrl: string;
}

@Controller("emergency-numbers")
// Budgeted like every other public route (docs/SECURITY.md §5: "rate limiting on every public
// endpoint"). It is a cheap configuration read, so the budget is generous; it is a PUBLIC route, so
// it has one at all — an unauthenticated loop must not be able to spend the process on it.
@UseGuards(RateLimitGuard)
export class EmergencyController {
  constructor(@Inject(ENV_TOKEN) private readonly env: Env) {}

  // Public, like the health routes: a driver with no account, and possibly no network, must still be
  // able to read the emergency numbers (AGENTS.md §6). The global RBAC guard denies everything else,
  // so `@Public()` is the explicit, reviewed exemption.
  @Public()
  @Get()
  // One read every two seconds per caller: a driver opening the app makes one, and a client that
  // needs more than that is not a driver.
  @RateLimit(30, 60)
  list(): { items: readonly EmergencyNumberResponse[] } {
    const locale = this.env.DEFAULT_LOCALE;
    return {
      items: this.env.EMERGENCY_NUMBERS.map((entry) => ({
        label: locale === "ar" ? entry.labelAr : entry.labelFr,
        labelAr: entry.labelAr,
        labelFr: entry.labelFr,
        phone: entry.phone,
        telUrl: `tel:${entry.phone}`,
      })),
    };
  }
}
