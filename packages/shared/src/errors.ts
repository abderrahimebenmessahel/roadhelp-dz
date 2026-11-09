/**
 * Domain errors.
 *
 * AGENTS.md §2.2: "If something is incomplete, it must fail loudly."
 * Every error type here carries a stable machine-readable `code` so the API layer can map it to an
 * RFC 7807 problem response without string matching on the message.
 */

import type { ErrorCode } from "./types.js";

export type DomainErrorCode =
  | ErrorCode
  | "invalid_transition"
  | "invalid_phone"
  | "currency_mismatch"
  | "negative_amount"
  | "integration_not_configured"
  | "feature_disabled";

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(code: DomainErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.details = details;
    // Keep `instanceof` working when compiled to ES5-ish targets.
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ValidationError extends DomainError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super("invalid_input", message, details);
  }
}

export class InvalidStateTransitionError extends DomainError {
  constructor(
    message: string,
    readonly from: string,
    readonly to: string,
    legalTargets: readonly string[],
  ) {
    super("invalid_state_transition", message, { from, to, legalTargets: [...legalTargets] });
  }
}

export class OutOfRangeError extends DomainError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super("invalid_input", message, details);
  }
}

/** Thrown for a string that is not a valid Algerian phone number. */
export class InvalidPhoneError extends DomainError {
  constructor(raw: string) {
    super(
      "invalid_phone",
      `"${raw}" is not a valid Algerian phone number. Expected +213XXXXXXXXX or 0XXXXXXXXX.`,
      { raw },
    );
  }
}

/** Thrown when an integration adapter is selected by env but is not configured. Fail loudly. */
export class IntegrationNotConfiguredError extends DomainError {
  constructor(adapterName: string, missingVariables: readonly string[]) {
    super(
      "integration_not_configured",
      `Integration "${adapterName}" is selected by configuration but is missing required variables: ${missingVariables.join(", ")}. Refusing to start with a silently broken integration.`,
      { adapterName, missingVariables: [...missingVariables] },
    );
  }
}

/** Thrown when a disabled feature flag's code path is reached. */
export class FeatureDisabledError extends DomainError {
  constructor(featureName: string, reason: string) {
    super("feature_disabled", `${featureName} is disabled: ${reason}`, { featureName, reason });
  }
}
