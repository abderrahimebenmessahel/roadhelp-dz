import { describe, expect, it } from "vitest";
import {
  DomainError,
  FeatureDisabledError,
  IntegrationNotConfiguredError,
  InvalidPhoneError,
  InvalidStateTransitionError,
  OutOfRangeError,
  ValidationError,
} from "./errors.js";

describe("DomainError", () => {
  it("carries a stable code and keeps the subclass name", () => {
    const error = new ValidationError("bad input", { field: "phone" });
    expect(error).toBeInstanceOf(DomainError);
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.name).toBe("ValidationError");
    expect(error.code).toBe("invalid_input");
    expect(error.details).toEqual({ field: "phone" });
    expect(error.message).toBe("bad input");
  });

  it("defaults details to an empty object", () => {
    expect(new ValidationError("x").details).toEqual({});
  });
});

describe("InvalidStateTransitionError", () => {
  it("names both endpoints and the legal targets", () => {
    const error = new InvalidStateTransitionError("illegal", "ARRIVED", "DONE", [
      "LOADING",
      "CANCELLED",
    ]);
    expect(error.code).toBe("invalid_state_transition");
    expect(error.from).toBe("ARRIVED");
    expect(error.to).toBe("DONE");
    expect(error.details["legalTargets"]).toEqual(["LOADING", "CANCELLED"]);
  });
});

describe("OutOfRangeError", () => {
  it("is a validation error with an invalid_input code", () => {
    expect(new OutOfRangeError("bad").code).toBe("invalid_input");
  });
});

describe("InvalidPhoneError", () => {
  it("names the offending value", () => {
    const error = new InvalidPhoneError("nope");
    expect(error.code).toBe("invalid_phone");
    expect(error.message).toContain("nope");
  });
});

describe("IntegrationNotConfiguredError", () => {
  it("names the adapter and every missing variable so nobody silently ships a broken integration", () => {
    const error = new IntegrationNotConfiguredError("sms-generic-http", ["SMS_GATEWAY_URL"]);
    expect(error.code).toBe("integration_not_configured");
    expect(error.message).toContain("SMS_GATEWAY_URL");
    expect(error.details["adapterName"]).toBe("sms-generic-http");
  });
});

describe("FeatureDisabledError", () => {
  it("explains which feature is disabled and why", () => {
    const error = new FeatureDisabledError("card-payments", "provider not verified live");
    expect(error.code).toBe("feature_disabled");
    expect(error.message).toContain("card-payments");
    expect(error.message).toContain("provider not verified live");
  });
});
