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

/**
 * The body-parser failures that reach this filter without being an `HttpException`.
 *
 * Nest 10 maps only `SyntaxError` and `URIError` from the body parser to a `BadRequestException`
 * (`mapExternalException`); the `http-errors` objects body-parser throws for an oversized body or an
 * unsupported encoding pass straight through to the exception filter. Without this table an
 * oversized request answered `500 internal_error` — a client error recorded and logged as an
 * incident (observed 2026-12-28: a 168,897-byte JSON body). Only these documented `type` values,
 * with `expose: true`, are mapped; every other object stays a generic 500 (fail closed).
 */
const PARSER_ERROR_TO_HTTP: Readonly<
  Record<string, { readonly status: number; readonly code: string; readonly detail: string }>
> = {
  "entity.too.large": {
    status: 413,
    code: "payload_too_large",
    detail: "The request body exceeds the size limit.",
  },
  "request.size.invalid": {
    status: 400,
    code: "invalid_input",
    detail: "The request declared an invalid body size.",
  },
  "encoding.unsupported": {
    status: 415,
    code: "unsupported_media_type",
    detail: "The request body encoding is not supported.",
  },
  "charset.unsupported": {
    status: 415,
    code: "unsupported_media_type",
    detail: "The request body charset is not supported.",
  },
};

/**
 * The problem-details view of a body-parser error, or null when the exception is not one.
 *
 * `expose: true` is part of the match because `http-errors` sets it only on 4xx errors it created;
 * an arbitrary thrown object that merely carries a `type` or `status` property must not be able to
 * choose the response. `Object.hasOwn` keeps a prototype key (`type: "constructor"`) out.
 */
function parserFailure(exception: unknown): {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
} | null {
  if (typeof exception !== "object" || exception === null) return null;
  const candidate = exception as { type?: unknown; expose?: unknown };
  if (candidate.expose !== true || typeof candidate.type !== "string") return null;
  if (!Object.hasOwn(PARSER_ERROR_TO_HTTP, candidate.type)) return null;
  return PARSER_ERROR_TO_HTTP[candidate.type] ?? null;
}

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    // The request id is set by `requestIdLogger` in main.ts for every request, and honoured from
    // `x-request-id` when a proxy or partner already traces the call.
    const request = host.switchToHttp().getRequest<{ requestId?: string }>();
    const requestId = request.requestId ?? "unset";

    const parser = parserFailure(exception);
    if (parser !== null) {
      this.logger.debug(`request ${requestId}: body-parser error -> ${String(parser.status)}`);
      response.status(parser.status).json({
        type: PROBLEM_TYPE(parser.status),
        title: titleFor(parser.status),
        status: parser.status,
        detail: parser.detail,
        code: parser.code,
        requestId,
      });
      return;
    }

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
        // Developer-authored machine details only (`reason`, `distanceMeters`, `limitMeters`, …).
        // The filter's rule is that a message not safe to show must not reach it; the same applies
        // to these, and no route puts a stack, SQL or credential in them.
        ...(Object.keys(exception.details).length === 0 ? {} : { details: exception.details }),
      });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      // A route that throws with a STRUCTURED body is naming its own stable code: the rate-limit
      // guard answers 429 with `{ code: "rate_limited", detail: "…", retryAfterSeconds }`, and
      // rewriting that to the generic `http_exception` threw away the one field
      // docs/API-DESIGN.md §1 promises a client can switch on — so a 429 arrived with
      // `"detail": "Http Exception"` and a code nobody documents. A structured body now passes
      // through its own `message`, then its own `detail`, and only then the exception's; the title
      // and the type stay ours.
      const structured = structuredBody(body);
      const chosen =
        typeof body === "string" ? body : (structured?.["message"] ?? structured?.["detail"]);
      const detail = messageOf(chosen) ?? exception.message;
      const declaredCode = structured?.["code"];
      const code = typeof declaredCode === "string" ? declaredCode : "http_exception";
      const retryAfter = structured?.["retryAfterSeconds"];
      response.status(status).json({
        type: PROBLEM_TYPE(status),
        title: titleFor(status),
        status,
        detail,
        code,
        ...(typeof retryAfter === "number" ? { retryAfterSeconds: retryAfter } : {}),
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

/**
 * A message a route chose for the client, or null when it chose nothing showable.
 *
 * A string passes through; a number or a boolean renders as itself; an ARRAY or an OBJECT never
 * does — stringifying one produces "[object Object]", which is worse than no detail at all, and the
 * caller falls back to the exception's own sentence instead (the lint rule `no-base-to-string` is
 * what caught this: `String(unknown)` on a structured body is a `[object Object]` bug waiting for
 * a route that throws `{ message: {...} }`).
 */
function messageOf(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

/**
 * The structured body a route threw with, or null when it threw a bare string.
 *
 * `getResponse()` returns `string | object`, and `unknown` is the parameter type on purpose: the
 * runtime guard has to hold for every caller, including the ones a future Nest version widens the
 * declared type for. Null is handled here too, because `typeof null === "object"` — a route that
 * throws `new HttpException(null, 400)` must not produce a crash inside the error filter.
 */
function structuredBody(body: unknown): Record<string, unknown> | null {
  if (typeof body !== "object" || body === null) return null;
  return body as Record<string, unknown>;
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
    case status === 413:
      return "The request body is too large";
    case status === 415:
      return "The request format is not supported";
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
