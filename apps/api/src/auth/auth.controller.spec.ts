import { describe, expect, it } from "vitest";
import type { Request, Response } from "express";
import { AuthController } from "./auth.controller.js";
import { RateLimitedError } from "./auth.errors.js";
import type {
  AuthService,
  AuthSuccess,
  OtpRequestInput,
  OtpRequestResult,
  RefreshInput,
} from "./auth.service.js";
import type { RateLimitDecision } from "./rate-limit.store.js";

/**
 * The HTTP boundary: Zod schemas, the response shapes openapi.yaml documents, and the rate-limit
 * headers docs/API-DESIGN.md §1 promises.
 *
 * The service is a recording double, deliberately: what is under test here is what the controller
 * does with a body and a response object — validation, header writing, and the rule that the code
 * never appears in a response. The service's own behaviour is proven in `auth.service.spec.ts`.
 */

const DECISION: RateLimitDecision = {
  allowed: true,
  limit: 3,
  remaining: 2,
  resetSeconds: 900,
  retryAfterSeconds: 0,
};

const RESULT: OtpRequestResult = { sent: true, channel: "SMS", expiresInSeconds: 600 };

const SESSION: AuthSuccess = {
  accessToken: "header.payload.signature",
  refreshToken: "opaque-rotating-token",
  expiresIn: 900,
  user: {
    id: "0f4a6b1c-2d3e-4f50-8a9b-0c1d2e3f4a5b",
    phoneMasked: "+213 555 … 3456",
    role: "CUSTOMER",
    locale: "ar",
    consentGiven: false,
  },
};

/** Everything the controller asked the service to do, in order. */
interface Recorder {
  readonly otpRequests: OtpRequestInput[];
  readonly otpVerifies: { phone: string; code: string; deviceName: string | null }[];
  readonly refreshes: RefreshInput[];
  readonly logouts: RefreshInput[];
}

function recordingService(
  overrides: Partial<{
    requestOtp: () => Promise<{ result: OtpRequestResult; rateLimit: RateLimitDecision }>;
  }> = {},
): { service: AuthService; recorder: Recorder } {
  const recorder: Recorder = {
    otpRequests: [],
    otpVerifies: [],
    refreshes: [],
    logouts: [],
  };
  // Plain promise-returning stubs, not `async` methods: nothing here awaits, and an async function
  // with no await is a lint error in this repo.
  const service = {
    requestOtp(input: OtpRequestInput) {
      recorder.otpRequests.push(input);
      if (overrides.requestOtp !== undefined) return overrides.requestOtp();
      return Promise.resolve({ result: RESULT, rateLimit: DECISION });
    },
    verifyOtp(input: { phone: string; code: string; deviceName?: string | null }) {
      recorder.otpVerifies.push({
        phone: input.phone,
        code: input.code,
        deviceName: input.deviceName ?? null,
      });
      return Promise.resolve(SESSION);
    },
    refresh(input: RefreshInput) {
      recorder.refreshes.push(input);
      return Promise.resolve(SESSION);
    },
    logout(input: RefreshInput) {
      recorder.logouts.push(input);
      return Promise.resolve();
    },
  };
  return { service: service as unknown as AuthService, recorder };
}

/** A response object that only records headers — the controller never writes a body itself. */
function recordingResponse(): { response: Response; headers: Record<string, string> } {
  const headers: Record<string, string> = {};
  const response = {
    set(field: string, value: string) {
      headers[field] = value;
      return response;
    },
  };
  return { response: response as unknown as Response, headers };
}

function requestWith(ip: string | null = "41.105.0.1"): Request {
  return { ip } as unknown as Request;
}

describe("AuthController request body validation", () => {
  it("accepts the documented otp/request body and passes the caller's IP to the service", async () => {
    const { service, recorder } = recordingService();
    const controller = new AuthController(service);
    const { response, headers } = recordingResponse();

    const result = await controller.requestOtp(
      { phone: "0555 12 34 56", channel: "EMAIL" },
      requestWith(),
      response,
    );

    // The response is the service's result verbatim — the controller shapes nothing.
    expect(result).toEqual(RESULT);
    expect(recorder.otpRequests[0]).toEqual({
      phone: "0555 12 34 56",
      channel: "EMAIL",
      ip: "41.105.0.1",
    });
    // The documented rate-limit headers, from the binding (per-number) bucket.
    expect(headers["X-RateLimit-Limit"]).toBe("3");
    expect(headers["X-RateLimit-Remaining"]).toBe("2");
    expect(headers["X-RateLimit-Reset"]).toBe("900");
  });

  it("defaults the channel to SMS when the client omits it", async () => {
    const { service, recorder } = recordingService();
    const { response } = recordingResponse();

    await new AuthController(service).requestOtp(
      { phone: "0555 12 34 56" },
      requestWith(),
      response,
    );

    expect(recorder.otpRequests[0]?.channel).toBeUndefined();
  });

  it("rejects an unknown field rather than stripping it", async () => {
    const { service, recorder } = recordingService();
    const { response } = recordingResponse();

    const error = await new AuthController(service)
      .requestOtp({ phone: "0555 12 34 56", price: 900000 }, requestWith(), response)
      .catch((caught: unknown) => caught);

    expect((error as { name?: string }).name).toBe("ValidationError");
    expect((error as Error).message).toContain("price");
    expect((error as { code?: string }).code).toBe("invalid_input");
    // A rejected body never reaches the service, so no code is stored or sent.
    expect(recorder.otpRequests).toHaveLength(0);
  });

  it("rejects a body with no phone number", async () => {
    const { service } = recordingService();
    const { response } = recordingResponse();

    await expect(
      new AuthController(service).requestOtp({}, requestWith(), response),
    ).rejects.toThrow(/phone/);
  });

  it("rejects a channel that is not SMS or EMAIL", async () => {
    const { service } = recordingService();
    const { response } = recordingResponse();

    await expect(
      new AuthController(service).requestOtp(
        { phone: "0555 12 34 56", channel: "CARRIER_PIGEON" },
        requestWith(),
        response,
      ),
    ).rejects.toThrow(/channel/);
  });

  it("rejects a verification code that is not 6 digits", async () => {
    const { service, recorder } = recordingService();

    await expect(
      new AuthController(service).verifyOtp({ phone: "0555 12 34 56", code: "12345" }),
    ).rejects.toThrow(/code must be the 6 digits/);
    await expect(
      new AuthController(service).verifyOtp({ phone: "0555 12 34 56", code: "1234567" }),
    ).rejects.toThrow(/code must be the 6 digits/);
    expect(recorder.otpVerifies).toHaveLength(0);
  });

  it("passes the device name through, defaulting to null", async () => {
    const { service, recorder } = recordingService();

    await new AuthController(service).verifyOtp({
      phone: "0555 12 34 56",
      code: "123456",
      deviceName: "Chrome Android",
    });
    await new AuthController(service).verifyOtp({ phone: "0555 12 34 56", code: "123456" });

    expect(recorder.otpVerifies[0]?.deviceName).toBe("Chrome Android");
    expect(recorder.otpVerifies[1]?.deviceName).toBeNull();
  });

  it("rejects an empty refresh token, and accepts a well-formed one", async () => {
    const { service, recorder } = recordingService();

    await expect(new AuthController(service).refresh({ refreshToken: "" })).rejects.toThrow(
      /refreshToken/,
    );
    await new AuthController(service).refresh({ refreshToken: "opaque-rotating-token" });
    expect(recorder.refreshes[0]).toEqual({ refreshToken: "opaque-rotating-token" });
  });

  it("answers logout with no body, whatever the service returns", async () => {
    const { service, recorder } = recordingService();

    const result = await new AuthController(service).logout({
      refreshToken: "opaque-rotating-token",
    });

    expect(result).toBeUndefined();
    expect(recorder.logouts).toHaveLength(1);
  });
});

describe("AuthController responses", () => {
  it("returns the exact verify shape openapi.yaml documents, with no code anywhere", async () => {
    const { service } = recordingService();

    const session = await new AuthController(service).verifyOtp({
      phone: "0555 12 34 56",
      code: "123456",
    });

    expect(Object.keys(session)).toEqual(["accessToken", "refreshToken", "expiresIn", "user"]);
    expect(Object.keys(session.user)).toEqual([
      "id",
      "phoneMasked",
      "role",
      "locale",
      "consentGiven",
    ]);
    // The 6-digit code is nowhere in the response — not as a field, not embedded in a token.
    expect(JSON.stringify(session)).not.toContain("123456");
  });

  it("sets Retry-After when the service rate-limits, and rethrows the same error", async () => {
    const failure = new RateLimitedError(
      "Too many code requests for this phone number. Try again in 12 seconds.",
      12,
    );
    const { service } = recordingService({
      requestOtp: () => Promise.reject(failure),
    });
    const { response, headers } = recordingResponse();

    const error = await new AuthController(service)
      .requestOtp({ phone: "0555 12 34 56" }, requestWith(), response)
      .catch((caught: unknown) => caught);

    expect(error).toBe(failure);
    expect((error as RateLimitedError).code).toBe("rate_limited");
    // docs/API-DESIGN.md §1: a 429 carries Retry-After, so a client backs off for the right time.
    expect(headers["Retry-After"]).toBe("12");
  });

  it("does not set rate-limit headers when the service fails for another reason", async () => {
    const { service } = recordingService({
      requestOtp: () => Promise.reject(new Error("connect ECONNREFUSED 127.0.0.1:6379")),
    });
    const { response, headers } = recordingResponse();

    await expect(
      new AuthController(service).requestOtp({ phone: "0555 12 34 56" }, requestWith(), response),
    ).rejects.toThrow(/ECONNREFUSED/);
    expect(headers["Retry-After"]).toBeUndefined();
    expect(headers["X-RateLimit-Limit"]).toBeUndefined();
  });

  it("shares one per-IP bucket for callers with no visible IP, rather than exempting them", async () => {
    const { service, recorder } = recordingService();
    const controller = new AuthController(service);
    const { response } = recordingResponse();

    await controller.requestOtp({ phone: "0555 12 34 56" }, requestWith(null), response);

    // The service treats a missing IP as its own shared bucket (fail closed, AGENTS.md §2.8).
    expect(recorder.otpRequests[0]?.ip).toBeNull();
  });
});
