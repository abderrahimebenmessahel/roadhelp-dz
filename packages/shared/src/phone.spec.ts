import { describe, expect, it } from "vitest";
import {
  formatAlgerianPhone,
  isMobileNumber,
  maskPhoneNumber,
  normalizeAlgerianPhone,
  parseAlgerianPhone,
  toTelHref,
} from "./phone.js";
import { InvalidPhoneError } from "./errors.js";

describe("normalizeAlgerianPhone", () => {
  it("accepts the national forms people actually type", () => {
    for (const input of [
      "0555123456",
      "05 55 12 34 56",
      "0555 12 34 56",
      "(055) 512-3456",
      "+213555123456",
      "+213 555 12 34 56",
      "00213555123456",
      "213555123456",
    ]) {
      expect(normalizeAlgerianPhone(input), input).toBe("+213555123456");
    }
  });

  it("accepts every current mobile operator prefix", () => {
    for (const prefix of ["5", "6", "7"]) {
      expect(normalizeAlgerianPhone(`0${prefix}55512345`)).toBe(`+213${prefix}55512345`);
    }
  });

  it("accepts landline area codes", () => {
    expect(normalizeAlgerianPhone("021234567")).toBe("+21321234567"); // Algiers
    expect(normalizeAlgerianPhone("031987654")).toBe("+21331987654"); // Constantine
    expect(normalizeAlgerianPhone("041123456")).toBe("+21341123456"); // Oran
  });

  it("rejects anything it cannot prove", () => {
    for (const input of [
      "",
      "   ",
      "+33612345678", // France
      "+1 555 123 4567", // US
      "0123", // too short
      "099999999999999", // too long
      "065551234567890", // too long
      "abcdefghij",
      "+",
      "08 55 12 34 56", // 08 is not an allocated mobile prefix
    ]) {
      expect(normalizeAlgerianPhone(input), input).toBeNull();
    }
  });

  it("rejects a non-string instead of throwing", () => {
    expect(normalizeAlgeriaPhoneUntyped()).toBeNull();
    expect(normalizeAlgerianPhone("0555123456")).toBe("+213555123456");
  });

  it("is idempotent on its own output", () => {
    const input = "05 55 12 34 56";
    const once = normalizeAlgerianPhone(input);
    if (once === null) throw new Error("expected a normalised number");
    expect(normalizeAlgerianPhone(once)).toBe(once);
  });
});

/** Feed the function a non-string through an untyped boundary, as an HTTP body could. */
function normalizeAlgeriaPhoneUntyped(): string | null {
  return normalizeAlgerianPhone(undefined as unknown as string);
}

describe("parseAlgerianPhone", () => {
  it("returns the normalised number", () => {
    expect(parseAlgerianPhone("05 55 12 34 56")).toBe("+213555123456");
  });

  it("throws a typed domain error for an invalid number", () => {
    expect(() => parseAlgerianPhone("nope")).toThrow(InvalidPhoneError);
    expect(() => parseAlgerianPhone("nope")).toThrow(/not a valid Algerian phone number/);
  });
});

describe("isMobileNumber", () => {
  it("recognises mobile lines and rejects landlines", () => {
    expect(isMobileNumber("+213555123456")).toBe(true);
    expect(isMobileNumber("+213661234567")).toBe(true);
    expect(isMobileNumber("+213771234567")).toBe(true);
    expect(isMobileNumber("+21321234567")).toBe(false);
  });

  it("rejects a malformed number rather than guessing", () => {
    expect(isMobileNumber("0555123456")).toBe(false);
    expect(isMobileNumber("")).toBe(false);
  });
});

describe("formatAlgerianPhone", () => {
  it("groups a mobile number into pairs", () => {
    expect(formatAlgerianPhone("+213555123456")).toBe("+213 555 12 34 56");
  });

  it("groups a landline number from its area code", () => {
    expect(formatAlgerianPhone("+21321234567")).toBe("+213 21 23 45 67");
  });

  it("returns an unparseable value unchanged", () => {
    expect(formatAlgerianPhone("not-a-number")).toBe("not-a-number");
  });
});

describe("maskPhoneNumber", () => {
  it("keeps five of the nine national digits hidden", () => {
    const masked = maskPhoneNumber("+213555123456");
    expect(masked).toBe("+213 55 … 56");
    expect(masked).not.toContain("51234");
    expect(masked).not.toContain("5551");
  });

  it("hides a landline", () => {
    expect(maskPhoneNumber("+21321234567")).toBe("+213 21 … 67");
  });

  it("hides a malformed number completely", () => {
    expect(maskPhoneNumber("0555123456")).toBe("+213 …");
  });
});

describe("toTelHref", () => {
  it("builds a native dial link", () => {
    expect(toTelHref("+213555123456")).toBe("tel:+213555123456");
  });
});
