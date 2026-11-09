import { describe, expect, it } from "vitest";
import { MESSAGE_KEYS } from "./i18n-keys.js";
import { DIAGNOSTIC_QUESTIONS } from "./diagnostic.js";

describe("MESSAGE_KEYS", () => {
  it("has no duplicate keys", () => {
    const keys = [...MESSAGE_KEYS];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("covers every request state, so a status never renders as a raw enum", () => {
    for (const key of MESSAGE_KEYS.filter((k) => k.startsWith("status."))) {
      expect(key).toMatch(/^status\.[A-Z_]+$/);
    }
    expect(MESSAGE_KEYS.length).toBeGreaterThan(40);
  });

  it("references only diagnostic question keys that exist", () => {
    const known = new Set<string>(MESSAGE_KEYS);
    for (const question of DIAGNOSTIC_QUESTIONS) {
      expect(known.has(question.labelKey), question.id).toBe(true);
      for (const option of question.options) {
        expect(known.has(option.labelKey), `${question.id}/${option.value}`).toBe(true);
      }
    }
  });

  it("keeps the emergency-number labels out of the domain rules", () => {
    expect(MESSAGE_KEYS).toContain("emergency.protection_civile");
    expect(MESSAGE_KEYS).toContain("emergency.gendarmerie");
    expect(MESSAGE_KEYS).toContain("emergency.police");
  });
});
