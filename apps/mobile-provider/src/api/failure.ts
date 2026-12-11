/**
 * What a failed call MEANS, in words a provider can act on.
 *
 * WHY THIS EXISTS: the accept flow used one catch for everything. A dead network, an expired offer, a
 * server refusal and a lost race all produced the same silence or — worse — "another provider took
 * it" for a job the caller already held. A failure is never swallowed now: `classifyFailure` names the
 * category, the screen renders the matching message, and the caller logs a sanitized record.
 *
 * The categories are deliberately few. A provider on a roadside can act on five things: check the
 * network, let the offer go, sign in again, retry later, or report it. Everything else is "unknown".
 */

import { apiCode, apiStatus } from "./errors";

export type FailureKind = "network" | "expired" | "refused" | "unauthorized" | "server" | "unknown";

/**
 * Classify a thrown API failure.
 *
 * `undefined` status means the request never got an answer (DNS, timeout, refused socket): the one
 * category where retrying is the obvious next action. A 409 on an offer means the offer is gone or
 * another provider won — the API deliberately does not distinguish them for the caller.
 */
export function classifyFailure(cause: unknown): FailureKind {
  const status = apiStatus(cause);
  if (status === undefined) return "network";
  if (status === 401) return "unauthorized";
  if (status >= 500) return "server";
  const code = apiCode(cause);
  if (
    code === "offer_already_taken" ||
    code === "request_not_searchable" ||
    code === "request_vanished"
  ) {
    return "expired";
  }
  if (status >= 400) return "refused";
  return "unknown";
}

/** The i18n key for a failure category. The screen owns the wording, not this module. */
export function failureMessageKey(kind: FailureKind): string {
  return `failure.${kind}`;
}

/** A loggable record: the category and the API's own code, never a token, body or phone number. */
export interface FailureLog {
  readonly kind: FailureKind;
  readonly code: string | null;
  readonly status: number | null;
}

export function failureLog(cause: unknown): FailureLog {
  return {
    kind: classifyFailure(cause),
    code: apiCode(cause) ?? null,
    status: apiStatus(cause) ?? null,
  };
}
