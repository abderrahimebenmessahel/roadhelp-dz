/**
 * The rule-based diagnostic.
 *
 * A stranded driver often does not know what they need: "the car won't start" can be a flat tyre, a
 * dead battery, or an empty tank. A wrong dispatch is a wasted trip, so this tree maps symptoms to
 * the right service type *before* a request is created.
 *
 * This is deliberately NOT an LLM and NOT a paid service (docs/PRD.md §6.7). The interface is shaped
 * so a future vision/LLM module can implement `DiagnosisProvider` and be enabled by configuration,
 * disabled by default. Nothing here calls a network.
 */

import { PROBLEM_TO_SERVICE, type ProblemType, type ServiceType } from "./types.js";
import { OutOfRangeError } from "./errors.js";

/** A rule engine can be replaced by an LLM later without touching the callers. */
export interface DiagnosisProvider {
  /** Stable id of the provider, e.g. `rule-tree` or `llm-vision`. */
  readonly id: string;
  /** True only for the engine that is enabled by configuration. */
  readonly enabled: boolean;
  diagnose(answers: DiagnosisAnswers): DiagnosisResult;
}

export interface DiagnosisAnswers {
  /** Which of the visible symptoms the driver reported. */
  readonly symptoms: readonly string[];
}

export interface DiagnosisResult {
  readonly problemType: ProblemType;
  readonly serviceType: ServiceType;
  /** 0..1 confidence of the rule that matched. */
  readonly confidence: number;
  /** The rule id, so a wrong recommendation can be traced and corrected. */
  readonly ruleId: string;
  /** The next question to ask when the symptom is still ambiguous. */
  readonly followUpQuestionId: string | null;
}

interface Rule {
  readonly id: string;
  readonly symptoms: readonly string[];
  readonly problemType: ProblemType;
  readonly serviceType: ServiceType;
  readonly confidence: number;
  /** Asked when only some of the symptoms are present. */
  readonly followUpQuestionId: string | null;
}

/**
 * The rules, in priority order. The first rule whose whole symptom set is present wins; a rule whose
 * symptoms are only partially present is remembered and becomes the fallback.
 */
const RULES: readonly Rule[] = [
  {
    id: "flat_tyre",
    symptoms: ["tyre_flat_or_shredded", "visible_hole_or_nail"],
    problemType: "FLAT_TYRE",
    serviceType: "TYRE_CHANGE",
    confidence: 0.95,
    followUpQuestionId: "q_tyre_location",
  },
  {
    id: "no_start_clicking",
    symptoms: ["engine_wont_start", "lights_dim_or_clicking"],
    problemType: "BATTERY_DEAD",
    serviceType: "JUMP_START",
    confidence: 0.9,
    followUpQuestionId: "q_fuel_level",
  },
  {
    id: "no_fuel",
    symptoms: ["engine_wont_start", "fuel_gauge_empty", "ran_out_miles_ago"],
    problemType: "OUT_OF_FUEL",
    serviceType: "FUEL_DELIVERY",
    confidence: 0.95,
    followUpQuestionId: "q_fuel_type",
  },
  {
    id: "accident_visible_damage",
    symptoms: ["collision", "vehicle_not_drivable", "injury_suspected"],
    problemType: "ACCIDENT",
    serviceType: "TOW_TO_DESTINATION",
    confidence: 0.98,
    followUpQuestionId: null,
  },
  {
    id: "engine_smoke_or_overheat",
    symptoms: ["engine_wont_start", "smoke_visible", "coolant_or_oil_warning"],
    problemType: "ENGINE",
    serviceType: "MOBILE_MECHANIC_ON_SITE",
    confidence: 0.7,
    followUpQuestionId: "q_engine_where",
  },
  {
    id: "locked_out",
    symptoms: ["keys_locked_inside", "vehicle_locked"],
    problemType: "LOCKED_OUT",
    serviceType: "MOBILE_MECHANIC_ON_SITE",
    confidence: 0.92,
    followUpQuestionId: null,
  },
  {
    id: "vehicle_not_drivable_unclear",
    symptoms: ["vehicle_not_drivable", "smoke_visible"],
    problemType: "ENGINE",
    serviceType: "MOBILE_MECHANIC_ON_SITE",
    confidence: 0.6,
    followUpQuestionId: "q_warning_lights",
  },
];

/** The questions, in the order the UI asks them. */
export const DIAGNOSTIC_QUESTIONS: readonly {
  readonly id: string;
  readonly labelKey: string;
  readonly options: readonly { readonly value: string; readonly labelKey: string }[];
}[] = [
  {
    id: "q_engine_start",
    labelKey: "diagnostic.q_engine_start",
    options: [
      { value: "engine_wont_start", labelKey: "diagnostic.opt_wont_start" },
      { value: "engine_starts_but_wont_move", labelKey: "diagnostic.opt_starts_no_move" },
      { value: "engine_runs_fine", labelKey: "diagnostic.opt_runs_fine" },
    ],
  },
  {
    id: "q_lights",
    labelKey: "diagnostic.q_lights",
    options: [
      { value: "lights_dim_or_clicking", labelKey: "diagnostic.opt_lights_dim" },
      { value: "lights_normal", labelKey: "diagnostic.opt_lights_normal" },
    ],
  },
  {
    id: "q_fuel_level",
    labelKey: "diagnostic.q_fuel_level",
    options: [
      { value: "fuel_gauge_empty", labelKey: "diagnostic.opt_gauge_empty" },
      { value: "fuel_gauge_normal", labelKey: "diagnostic.opt_gauge_normal" },
      { value: "ran_out_miles_ago", labelKey: "diagnostic.opt_ran_out" },
    ],
  },
  {
    id: "q_collision",
    labelKey: "diagnostic.q_collision",
    options: [
      { value: "collision", labelKey: "diagnostic.opt_collision" },
      { value: "no_collision", labelKey: "diagnostic.opt_no_collision" },
      { value: "injury_suspected", labelKey: "diagnostic.opt_injury" },
    ],
  },
  {
    id: "q_tyre",
    labelKey: "diagnostic.q_tyre",
    options: [
      { value: "tyre_flat_or_shredded", labelKey: "diagnostic.opt_tyre_flat" },
      { value: "visible_hole_or_nail", labelKey: "diagnostic.opt_hole_or_nail" },
      { value: "tyre_fine", labelKey: "diagnostic.opt_tyre_fine" },
    ],
  },
  {
    id: "q_keys",
    labelKey: "diagnostic.q_keys",
    options: [
      { value: "keys_locked_inside", labelKey: "diagnostic.opt_keys_inside" },
      { value: "vehicle_locked", labelKey: "diagnostic.opt_vehicle_locked" },
      { value: "keys_in_hand", labelKey: "diagnostic.opt_keys_in_hand" },
    ],
  },
  {
    id: "q_smoke",
    labelKey: "diagnostic.q_smoke",
    options: [
      { value: "smoke_visible", labelKey: "diagnostic.opt_smoke" },
      { value: "coolant_or_oil_warning", labelKey: "diagnostic.opt_warning_light" },
      { value: "no_smoke", labelKey: "diagnostic.opt_no_smoke" },
    ],
  },
  {
    id: "q_vehicle_not_drivable",
    labelKey: "diagnostic.q_vehicle_not_drivable",
    options: [
      { value: "vehicle_not_drivable", labelKey: "diagnostic.opt_not_drivable" },
      { value: "vehicle_drivable", labelKey: "diagnostic.opt_drivable" },
    ],
  },
  {
    id: "q_tyre_location",
    labelKey: "diagnostic.q_tyre_location",
    options: [
      { value: "spare_available", labelKey: "diagnostic.opt_spare_available" },
      { value: "no_spare", labelKey: "diagnostic.opt_no_spare" },
    ],
  },
  {
    id: "q_fuel_type",
    labelKey: "diagnostic.q_fuel_type",
    options: [
      { value: "fuel_essence", labelKey: "diagnostic.opt_fuel_essence" },
      { value: "fuel_gasoil", labelKey: "diagnostic.opt_fuel_gasoil" },
    ],
  },
  {
    id: "q_engine_where",
    labelKey: "diagnostic.q_engine_where",
    options: [
      { value: "roadside_open", labelKey: "diagnostic.opt_roadside_open" },
      { value: "roadside_no_space", labelKey: "diagnostic.opt_roadside_no_space" },
    ],
  },
  {
    id: "q_warning_lights",
    labelKey: "diagnostic.q_warning_lights",
    options: [
      { value: "coolant_or_oil_warning", labelKey: "diagnostic.opt_warning_light" },
      { value: "no_warning_light", labelKey: "diagnostic.opt_no_warning_light" },
    ],
  },
];

/** The fallback when the rules cannot decide. The customer still confirms the request. */
const FALLBACK: DiagnosisResult = {
  problemType: "UNKNOWN",
  serviceType: "TOW_TO_DESTINATION",
  confidence: 0,
  ruleId: "fallback_unclassified",
  followUpQuestionId: null,
};

/**
 * The default (and only enabled) provider. Pure, synchronous, no network, no cost.
 */
export const ruleTreeDiagnosisProvider: DiagnosisProvider = {
  id: "rule-tree",
  enabled: true,
  diagnose(answers) {
    const present = new Set(answers.symptoms);

    // An exact match wins first, so a precise report is never overridden by a vague rule.
    for (const rule of RULES) {
      if (rule.symptoms.every((s) => present.has(s))) {
        return {
          problemType: rule.problemType,
          serviceType: rule.serviceType,
          confidence: rule.confidence,
          ruleId: rule.id,
          followUpQuestionId: rule.followUpQuestionId,
        };
      }
    }

    // Otherwise take the best partially matching rule, and ask a follow-up question.
    let best: { rule: Rule; score: number } | null = null;
    for (const rule of RULES) {
      const score = rule.symptoms.filter((s) => present.has(s)).length / rule.symptoms.length;
      if (score > 0 && (best === null || score > best.score)) {
        best = { rule, score };
      }
    }
    if (best !== null) {
      return {
        problemType: best.rule.problemType,
        serviceType: best.rule.serviceType,
        confidence: Math.round(best.rule.confidence * best.score * 100) / 100,
        ruleId: best.rule.id,
        followUpQuestionId: best.rule.followUpQuestionId,
      };
    }

    return {
      ...FALLBACK,
      // Start at the top of the tree; the first question separates fuel from mechanical faults.
      followUpQuestionId: "q_engine_start",
    };
  },
};

/**
 * A registered-but-not-enabled provider.
 *
 * This exists to prove the extension point rather than to be used: a diagnosis module that needs a
 * model, a network call or a per-request cost must be switched on deliberately, with its own
 * evaluation. Until then, calling it must fail loudly instead of guessing (AGENTS.md §2.2).
 */
export const futureDiagnosisProvider: DiagnosisProvider = {
  id: "vision-llm",
  enabled: false,
  diagnose(): DiagnosisResult {
    throw new OutOfRangeError(
      'Diagnosis provider "vision-llm" is registered but not enabled. Enable it only after it has been evaluated for accuracy, cost and privacy.',
    );
  },
};

/** The service types a diagnosed problem actually requires, for dispatch filtering. */
export function servicesForProblem(problemType: ProblemType): readonly ServiceType[] {
  return PROBLEM_TO_SERVICE[problemType];
}

/**
 * The registry. A future LLM provider would be added here and enabled by configuration; the default
 * stays `rule-tree` and any other entry is `enabled: false` until it is proven safe and affordable.
 */
export const DIAGNOSIS_PROVIDERS: readonly DiagnosisProvider[] = [
  ruleTreeDiagnosisProvider,
  futureDiagnosisProvider,
];

export function resolveDiagnosisProvider(providerId: string): DiagnosisProvider {
  const provider = DIAGNOSIS_PROVIDERS.find((p) => p.id === providerId);
  if (provider === undefined) {
    throw new OutOfRangeError(
      `Unknown diagnosis provider "${providerId}". Available: ${DIAGNOSIS_PROVIDERS.map((p) => p.id).join(", ")}`,
    );
  }
  if (!provider.enabled) {
    throw new OutOfRangeError(`Diagnosis provider "${providerId}" is registered but not enabled`);
  }
  return provider;
}
