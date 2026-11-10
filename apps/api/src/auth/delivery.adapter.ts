/**
 * The OTP delivery adapters.
 *
 * `auth.service.ts` declares the port (`OtpDeliveryPort.deliver`); this file supplies the
 * implementations. The port lives with the service because the service owns the contract, and the
 * adapters live here because the app module chooses between them by env (ADR-0008).
 *
 * Why this file exists at all: `AuthModule` deliberately declares no default for the port, because a
 * fake delivery is a fake success path — a request that answers "sent" while delivering nothing. So
 * the app module supplies an implementation, and the only one it can honestly supply today prints the
 * code (development) or fails loudly (production). The SMS and email adapters arrive with the
 * notifications module in Phase 6.
 */

import { Injectable } from "@nestjs/common";
import { IntegrationNotConfiguredError } from "@roadhelp/shared";
import type { Env } from "../config/env.schema.js";
import type { OtpChannel, OtpDeliveryPort } from "./auth.service.js";
import { OTP_DELIVERY } from "./auth.tokens.js";

/** Write the code where a developer running the app locally can see it. */
function printCode(phoneE164: string, code: string, channel: OtpChannel): void {
  process.stdout.write(
    `[otp:console] code for ${phoneE164} via ${channel}: ${code}\n` +
      `  (development only; OTP_DELIVERER=console is refused in production)\n`,
  );
}

/**
 * Delivers by printing.
 *
 * Selected by `OTP_DELIVERER=console`, which `env.schema.ts` refuses in production: printing a login
 * code to a log is the right behaviour in development and a security hole in production, so the
 * difference is a boot check rather than a comment somebody skims past.
 */
@Injectable()
export class ConsoleOtpDelivery implements OtpDeliveryPort {
  readonly id = "console";

  constructor(private readonly env: Env) {}

  deliver(phoneE164: string, code: string, channel: OtpChannel): Promise<void> {
    // The schema already makes this unreachable in production. The throw is belt and braces: if the
    // schema is ever relaxed, the adapter still refuses rather than printing a live login code.
    if (this.env.NODE_ENV === "production") {
      return Promise.reject(
        new IntegrationNotConfiguredError("otp-delivery-console", ["OTP_DELIVERER"]),
      );
    }
    printCode(phoneE164, code, channel);
    return Promise.resolve();
  }
}

/**
 * The adapter for a deployment that selected no working delivery.
 *
 * It rejects rather than resolving, which is the difference between "we delivered nothing" and "we
 * told the customer we did" (AGENTS.md §2.2).
 */
@Injectable()
export class NoDeliveryAdapter implements OtpDeliveryPort {
  readonly id = "none";

  deliver(): Promise<void> {
    return Promise.reject(new IntegrationNotConfiguredError("otp-delivery", ["OTP_DELIVERER"]));
  }
}

export { OTP_DELIVERY };
