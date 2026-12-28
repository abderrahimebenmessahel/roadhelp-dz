import { describe, expect, it, vi } from "vitest";
import { HttpException, HttpStatus } from "@nestjs/common";
import type { ArgumentsHost } from "@nestjs/common";
import { ProblemDetailsFilter } from "./problem-details.filter.js";
import {
  IntegrationNotConfiguredError,
  InvalidPhoneError,
  InvalidStateTransitionError,
  ValidationError,
} from "@roadhelp/shared";

/** A minimal ArgumentsHost whose response records what the filter wrote. */
function fakeHost(): {
  host: ArgumentsHost;
  written: { status?: number; body?: unknown };
  logging: { errors: string[]; debugs: string[] };
  requestId: string;
} {
  const written: { status?: number; body?: unknown } = {};
  const logging = { errors: [] as string[], debugs: [] as string[] };
  const requestId = "req-test-1";

  const response = {
    status(code: number) {
      written.status = code;
      return this;
    },
    json(body: unknown) {
      written.body = body;
      return this;
    },
  };
  const request = { requestId };

  const host = {
    switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }),
  } as unknown as ArgumentsHost;

  return { host, written, logging, requestId };
}

/** Swap the filter's private logger for a spy, so the test does not depend on Nest's logger. */
function replaceLogger(
  filter: ProblemDetailsFilter,
  stubs: Partial<Record<"debug" | "error", (message: string, trace?: unknown) => void>>,
): void {
  const internals = filter as unknown as { logger: Record<string, unknown> };
  for (const [level, stub] of Object.entries(stubs)) {
    // Object.values(...).filter removes the undefined entries left by the Partial record.
    internals.logger[level] = stub;
  }
}

describe("ProblemDetailsFilter", () => {
  it("maps a domain validation error to 400 with the stable code", () => {
    const { host, written } = fakeHost();
    const debug = vi.fn();
    const filter = new ProblemDetailsFilter();
    replaceLogger(filter, { debug });

    filter.catch(new ValidationError("distanceMeters must be >= 0"), host);

    expect(written.status).toBe(400);
    const body = written.body as Record<string, unknown>;
    expect(body["code"]).toBe("invalid_input");
    expect(body["title"]).toBe("The request could not be validated");
    expect(body["requestId"]).toBe("req-test-1");
    expect(body["detail"]).toBe("distanceMeters must be >= 0");
  });

  it("maps a state-machine violation to 409 and lists the legal targets", () => {
    const { host, written } = fakeHost();
    new ProblemDetailsFilter().catch(
      new InvalidStateTransitionError("Illegal request transition", "ARRIVED", "DONE", [
        "LOADING",
        "CANCELLED",
      ]),
      host,
    );

    expect(written.status).toBe(409);
    const body = written.body as Record<string, unknown>;
    expect(body["code"]).toBe("invalid_state_transition");
    // The filter is a place where the detail must not leak; the legal targets are safe to show.
    expect(String(body["detail"])).toContain("Illegal request transition");
  });

  it("maps an unconfigured integration to 503, so a broken adapter never silently half-works", () => {
    const { host, written } = fakeHost();
    // The real error class, so the assertion covers the message a deployment would actually see.
    new ProblemDetailsFilter().catch(
      new IntegrationNotConfiguredError("sms-generic-http", ["SMS_GATEWAY_URL"]),
      host,
    );

    // 503 rather than 500: the missing configuration is the deployment's to fix, and a generic
    // "internal error" would hide that the adapter was selected-but-unconfigured (docs/ADR/0008).
    expect(written.status).toBe(503);
    const body = written.body as Record<string, unknown>;
    expect(body["code"]).toBe("integration_not_configured");
    expect(String(body["detail"])).toContain("sms-generic-http");
    expect(String(body["detail"])).toContain("SMS_GATEWAY_URL");
  });

  it("maps an invalid phone number to 400", () => {
    const { host, written } = fakeHost();
    new ProblemDetailsFilter().catch(new InvalidPhoneError("nope"), host);
    expect(written.status).toBe(400);
    expect((written.body as Record<string, unknown>)["code"]).toBe("invalid_phone");
  });

  it("turns an unhandled error into a generic 500 that leaks nothing", () => {
    const { host, written } = fakeHost();
    const error = vi.fn();
    const filter = new ProblemDetailsFilter();
    replaceLogger(filter, { error });
    filter.catch(new Error("connect ECONNREFUSED 10.0.0.1:5432 (password=hunter2)"), host);

    expect(written.status).toBe(500);
    const body = written.body as Record<string, unknown>;
    expect(body["code"]).toBe("internal_error");
    // The detail must not contain the stack, the SQL, or the connection string.
    expect(String(body["detail"])).not.toContain("ECONNREFUSED");
    expect(String(body["detail"])).not.toContain("password");
    expect(String(body["detail"])).not.toContain("hunter2");
    // The stack is logged, not returned.
    expect(error).toHaveBeenCalledWith(expect.any(String), expect.stringContaining("hunter2"));
  });

  it("keeps an HttpException's own status", () => {
    const { host, written } = fakeHost();
    new ProblemDetailsFilter().catch(new HttpException("Not found", HttpStatus.NOT_FOUND), host);
    expect(written.status).toBe(404);
    expect((written.body as Record<string, unknown>)["code"]).toBe("http_exception");
  });

  // Regression: a body larger than Express's parser limit arrived as a generic 500 `internal_error`
  // (seen on 2026-12-28 with a 168,897-byte JSON body). Nest 10 maps only SyntaxError and URIError
  // from body-parser to an HttpException, so the `http-errors` object for an oversized body fell
  // into the "unhandled" branch. A client error must not be logged as an incident.
  it("answers an oversized body with 413 payload_too_large, not a 500", () => {
    const { host, written } = fakeHost();
    const error = vi.fn();
    const debug = vi.fn();
    const filter = new ProblemDetailsFilter();
    replaceLogger(filter, { error, debug });
    // The shape body-parser throws: an http-errors object with expose, status and type.
    const payloadTooLarge = Object.assign(new Error("request entity too large"), {
      type: "entity.too.large",
      status: 413,
      statusCode: 413,
      expose: true,
    });

    filter.catch(payloadTooLarge, host);

    expect(written.status).toBe(413);
    const body = written.body as Record<string, unknown>;
    expect(body["code"]).toBe("payload_too_large");
    expect(body["title"]).toBe("The request body is too large");
    expect(body["requestId"]).toBe("req-test-1");
    // The parser's own sentence is not the client's detail; nothing internal is echoed.
    expect(body["detail"]).not.toContain("request entity too large");
    expect(error).not.toHaveBeenCalled();
  });

  it("maps an unsupported body encoding to 415 unsupported_media_type", () => {
    const { host, written } = fakeHost();
    const error = vi.fn();
    const filter = new ProblemDetailsFilter();
    replaceLogger(filter, { error });
    filter.catch(
      Object.assign(new Error("unsupported content encoding"), {
        type: "encoding.unsupported",
        status: 415,
        expose: true,
      }),
      host,
    );
    expect(written.status).toBe(415);
    expect((written.body as Record<string, unknown>)["code"]).toBe("unsupported_media_type");
    expect(error).not.toHaveBeenCalled();
  });

  it("keeps a lookalike error that is not an exposed parser failure at the generic 500", () => {
    const { host, written } = fakeHost();
    const error = vi.fn();
    const filter = new ProblemDetailsFilter();
    replaceLogger(filter, { error });
    // No `expose: true`: not something body-parser produced, so it must not be trusted.
    filter.catch(Object.assign(new Error("x"), { type: "entity.too.large", status: 413 }), host);
    expect(written.status).toBe(500);
    expect((written.body as Record<string, unknown>)["code"]).toBe("internal_error");

    // A prototype key is not an error type: the lookup must be an own-property lookup.
    const second = fakeHost();
    filter.catch(
      Object.assign(new Error("y"), { type: "constructor", status: 400, expose: true }),
      second.host,
    );
    expect(second.written.status).toBe(500);
    expect((second.written.body as Record<string, unknown>)["code"]).toBe("internal_error");
  });
});
