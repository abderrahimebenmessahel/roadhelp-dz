/**
 * The RFC 7807 problem-details filter (docs/API-DESIGN.md §1).
 *
 * The rule it exists to enforce: a client never sees a stack trace, a SQL fragment, an internal id or
 * a vendor's raw error (docs/SECURITY.md §3, Information disclosure). Domain errors map to their
 * stable machine `code`; everything else becomes a generic 500 whose detail carries nothing.
 */

import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import { Response } from "express";
import { DomainError, type ErrorCode } from "@roadhelp/shared";

/** The stable codes a client may switch on; anything else is reported as `invalid_input` or 500. */
const DOMAIN_TO_HTTP: Readonly<Record<DomainError["code"], number>> = {
  invalid_input: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  invalid_state_transition: 409,
  price_cap_applied: 200,
  offer_expired: 410,
  // A provider who has not been verified may not come online: 403, because the platform knows who is
  // calling and the answer is no (docs/API-DESIGN.md §2).
  provider_not_verified: 403,
  offer_already_taken: 409,
  integration_unavailable: 503,
  feature_disabled: 501,
  legal_consent_missing: 403,
  invalid_transition: 409,
  invalid_phone: 400,
  currency_mismatch: 400,
  negative_amount: 400,
  // 503, not 500: an adapter the environment selects but does not configure is a dependency the
  // deployment must fix, and a 5xx that says "internal error" hides that (docs/ADR-0008:
  // "Refusing to start with a silently broken integration" is the in-process form; this is the
  // in-request form for the paths that reach an adapter per request).
  integration_not_configured: 503,
};

const PROBLEM_TYPE = (status: number): string =>
  status >= 500
    ? "https://docs.roadhelp.dz/problems/internal-error"
    : "https://docs.roadhelp.dz/problems/invalid-request";

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    // The request id is always set by the request-id middleware; an unknown value would only mask a
    // middleware wiring bug, so a plain required field is the honest type here.
    const request = host.switchToHttp().getRequest<{ requestId: string }>();
    const requestId = request.requestId;

    if (exception instanceof DomainError) {
      // Every code in the map is a known DomainErrorCode, so an unmapped entry cannot occur; the map
      // itself is total and CI asserts it equals the shared ERROR_CODES list.
      const status = DOMAIN_TO_HTTP[exception.code];
      const safeStatus = status === 200 ? 409 : status;
      this.logger.debug(`request ${requestId}: ${exception.code} -> ${String(safeStatus)}`);
      response.status(safeStatus).json({
        type: PROBLEM_TYPE(safeStatus),
        title: titleFor(safeStatus),
        status: safeStatus,
        // `detail` is deliberately the exception message: domain messages are written to be safe to
        // show. A message that must not be shown must not reach this filter.
        detail: exception.message,
        code: exception.code,
        requestId,
      });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const detail =
        typeof body === "string"
          ? body
          : ((body as { message?: string }).message ?? exception.message);
      response.status(status).json({
        type: PROBLEM_TYPE(status),
        title: titleFor(status),
        status,
        detail: typeof detail === "string" ? detail : String(detail),
        code: "http_exception",
        requestId,
      });
      return;
    }

    // Unknown: log it fully server-side, tell the client nothing.
    this.logger.error(
      `request ${requestId}: unhandled error`,
      exception instanceof Error ? exception.stack : String(exception),
    );
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      type: PROBLEM_TYPE(500),
      title: titleFor(500),
      status: 500,
      detail: "An internal error occurred. This incident was logged with a request id.",
      code: "internal_error",
      requestId,
    });
  }
}

function titleFor(status: number): string {
  switch (true) {
    case status === 400:
      return "The request could not be validated";
    case status === 401:
      return "Authentication is required";
    case status === 403:
      return "You may not perform this action";
    case status === 404:
      return "The resource does not exist";
    case status === 409:
      return "The request conflicts with the current state";
    case status === 410:
      return "The offer has expired";
    case status === 429:
      return "Too many requests";
    case status === 501:
      return "This feature is disabled";
    case status === 503:
      return "A dependency is unavailable";
    case status >= 500:
      return "An internal error occurred";
    default:
      return "The request could not be processed";
  }
}

export const ERROR_CODES_MAPPED: readonly ErrorCode[] = Object.keys(DOMAIN_TO_HTTP) as ErrorCode[];
