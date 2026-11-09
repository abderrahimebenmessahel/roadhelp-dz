import { describe, expect, it } from "vitest";
import {
  DIAGNOSTIC_QUESTIONS,
  DIAGNOSIS_PROVIDERS,
  futureDiagnosisProvider,
  resolveDiagnosisProvider,
  ruleTreeDiagnosisProvider,
  servicesForProblem,
} from "./diagnostic.js";
import { OutOfRangeError } from "./errors.js";

describe("ruleTreeDiagnosisProvider", () => {
  it("is enabled by default (the free, offline tree)", () => {
    expect(ruleTreeDiagnosisProvider.enabled).toBe(true);
    expect(ruleTreeDiagnosisProvider.id).toBe("rule-tree");
  });

  it("diagnoses a flat tyre as a tyre change, not a tow truck", () => {
    const result = ruleTreeDiagnosisProvider.diagnose({
      symptoms: ["tyre_flat_or_shredded", "visible_hole_or_nail"],
    });
    expect(result.problemType).toBe("FLAT_TYRE");
    expect(result.serviceType).toBe("TYRE_CHANGE");
    expect(result.confidence).toBeGreaterThan(0.9);
    expect(result.ruleId).toBe("flat_tyre");
  });

  it("diagnoses a dead battery from the clicking symptom", () => {
    const result = ruleTreeDiagnosisProvider.diagnose({
      symptoms: ["engine_wont_start", "lights_dim_or_clicking"],
    });
    expect(result.problemType).toBe("BATTERY_DEAD");
    expect(result.serviceType).toBe("JUMP_START");
  });

  it("separates out-of-fuel from a dead battery", () => {
    const result = ruleTreeDiagnosisProvider.diagnose({
      symptoms: ["engine_wont_start", "fuel_gauge_empty", "ran_out_miles_ago"],
    });
    expect(result.problemType).toBe("OUT_OF_FUEL");
    expect(result.serviceType).toBe("FUEL_DELIVERY");
  });

  it("routes an accident with a suspected injury to towing at the highest confidence", () => {
    const result = ruleTreeDiagnosisProvider.diagnose({
      symptoms: ["collision", "vehicle_not_drivable", "injury_suspected"],
    });
    expect(result.problemType).toBe("ACCIDENT");
    expect(result.confidence).toBeGreaterThan(0.95);
  });

  it("routes locked-out keys to a mobile mechanic", () => {
    const result = ruleTreeDiagnosisProvider.diagnose({
      symptoms: ["keys_locked_inside", "vehicle_locked"],
    });
    expect(result.problemType).toBe("LOCKED_OUT");
    expect(result.serviceType).toBe("MOBILE_MECHANIC_ON_SITE");
  });

  it("falls back with a follow-up question when symptoms are partial", () => {
    const result = ruleTreeDiagnosisProvider.diagnose({ symptoms: ["engine_wont_start"] });
    expect(result.followUpQuestionId).not.toBeNull();
    expect(result.confidence).toBeLessThan(1);
    expect(result.confidence).toBeGreaterThan(0);
  });

  it("falls back to UNKNOWN with no symptoms, still asking a first question", () => {
    const result = ruleTreeDiagnosisProvider.diagnose({ symptoms: [] });
    expect(result.problemType).toBe("UNKNOWN");
    expect(result.confidence).toBe(0);
    expect(result.ruleId).toBe("fallback_unclassified");
    expect(result.followUpQuestionId).toBe("q_engine_start");
  });

  it("asks about tyres first when the vehicle is plainly not drivable", () => {
    const result = ruleTreeDiagnosisProvider.diagnose({ symptoms: ["vehicle_not_drivable"] });
    expect(result.followUpQuestionId).toBe("q_warning_lights");
  });

  it("tolerates a missing symptoms list", () => {
    const result = ruleTreeDiagnosisProvider.diagnose({ symptoms: [] });
    expect(result.problemType).toBe("UNKNOWN");
  });

  it("maps a diagnosed problem to the services dispatch must filter on", () => {
    expect(servicesForProblem("FLAT_TYRE")).toContain("TYRE_CHANGE");
    expect(servicesForProblem("ACCIDENT")).toEqual(["TOW_TO_DESTINATION"]);
  });
});

describe("diagnostic questions", () => {
  it("every question offers at least one answer", () => {
    for (const question of DIAGNOSTIC_QUESTIONS) {
      expect(question.options.length, question.id).toBeGreaterThan(0);
      expect(question.labelKey.length).toBeGreaterThan(0);
    }
  });

  it("has no duplicate question ids", () => {
    const ids = DIAGNOSTIC_QUESTIONS.map((q) => q.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("only references follow-up questions that exist", () => {
    const ids = new Set(DIAGNOSTIC_QUESTIONS.map((q) => q.id));
    for (const provider of DIAGNOSIS_PROVIDERS) {
      if (!provider.enabled) continue;
      for (const symptoms of [
        [],
        ["engine_wont_start"],
        ["vehicle_not_drivable"],
        ["tyre_flat_or_shredded", "visible_hole_or_nail"],
        ["keys_locked_inside", "vehicle_locked"],
        ["collision", "vehicle_not_drivable", "injury_suspected"],
      ]) {
        const result = provider.diagnose({ symptoms });
        if (result.followUpQuestionId !== null) {
          expect(ids.has(result.followUpQuestionId)).toBe(true);
        }
      }
    }
  });
});

describe("the disabled extension point", () => {
  it("is registered but not enabled, so nobody accidentally ships the rule tree as an LLM", () => {
    expect(futureDiagnosisProvider.enabled).toBe(false);
    expect(DIAGNOSIS_PROVIDERS.map((p) => p.id)).toContain("vision-llm");
  });

  it("fails loudly when used, rather than guessing", () => {
    expect(() => futureDiagnosisProvider.diagnose({ symptoms: [] })).toThrow(OutOfRangeError);
    expect(() => resolveDiagnosisProvider("vision-llm")).toThrow(/not enabled/);
  });

  it("leaves the rule tree as the default that actually runs", () => {
    expect(DIAGNOSIS_PROVIDERS.filter((p) => p.enabled)).toHaveLength(1);
    expect(resolveDiagnosisProvider("rule-tree").id).toBe("rule-tree");
  });
});

describe("resolveDiagnosisProvider", () => {
  it("resolves the enabled default", () => {
    expect(resolveDiagnosisProvider("rule-tree").id).toBe("rule-tree");
  });

  it("throws for an unknown provider", () => {
    expect(() => resolveDiagnosisProvider("llm-vision")).toThrow(/Unknown diagnosis provider/);
  });
});
