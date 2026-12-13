/**
 * Reading a failure from the API client, which throws TWO shapes.
 *
 * `@roadhelp/api-client` throws an `ApiError` for a well-formed RFC 7807 document — the status and
 * the problem code live under `problem` — and a `MalformedResponseError` when a non-2xx body was not
 * a problem document, with the status at the top level. Both are legitimate refusals, and code that
 * reads only one of them silently treats the other as a transport error.
 *
 * That is not hypothetical: the session's "a refused refresh signs out" check and the offers screen's
 * "another provider took it" check each read `cause.code`, which an `ApiError` does not have. The
 * tests passed because their fixtures were spread objects rather than the class the client really
 * throws. This module exists so both call sites agree, and are tested against the real class.
 */

import { ApiError } from "@roadhelp/api-client";

/** The HTTP status an API failure carries, whichever of the two shapes it is. */
export function apiStatus(cause: unknown): number | undefined {
  if (cause instanceof ApiError) return cause.problem.status;
  if (typeof cause === "object" && cause !== null) {
    const status = (cause as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return undefined;
}

/** A machine `reason` inside the problem's details (`arrival_too_far`, `position_unavailable`, …). */
export function apiProblemReason(cause: unknown): string | undefined {
  if (cause instanceof ApiError) {
    const reason = cause.problem.details?.["reason"];
    return typeof reason === "string" ? reason : undefined;
  }
  if (typeof cause === "object" && cause !== null) {
    const details = (cause as { details?: unknown }).details;
    if (typeof details === "object" && details !== null) {
      const reason = (details as { reason?: unknown }).reason;
      if (typeof reason === "string") return reason;
    }
  }
  return undefined;
}

/** The RFC 7807 code (`invalid_refresh`, `offer_already_taken`, …), when the client managed to read one. */
export function apiCode(cause: unknown): string | undefined {
  if (cause instanceof ApiError) return cause.problem.code;
  if (typeof cause === "object" && cause !== null) {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return undefined;
}
