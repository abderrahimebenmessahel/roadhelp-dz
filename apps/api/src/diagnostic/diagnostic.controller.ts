import { Body, Controller, Get, Logger, Post } from "@nestjs/common";
import { Public } from "../auth/auth.guard.js";
import {
  DIAGNOSTIC_QUESTIONS,
  DomainError,
  ruleTreeDiagnosisProvider,
  servicesForProblem,
  type DiagnosisResult,
  type ProblemType,
  type ServiceType,
} from "@roadhelp/shared";

interface DiagnoseBody {
  symptoms?: string[];
}

export interface DiagnosisResponse extends DiagnosisResult {
  /** The services dispatch must filter on for this problem (docs/PRD.md §6.7). */
  readonly services: readonly ServiceType[];
}

/**
 * The rule-based diagnostic.
 *
 * A stranded driver often does not know what they need: "the car will not start" can be a flat tyre,
 * a dead battery, or an empty tank. Answering that question before a request exists is the whole
 * point — a wrong dispatch is a wasted trip for a driver already stranded.
 *
 * No network call, no model, no per-request cost. The interface is shaped so a vision/LLM module can
 * implement the same provider contract and be enabled deliberately, disabled by default
 * (`@roadhelp/shared` exports `futureDiagnosisProvider`, which throws until it is enabled).
 */
@Controller("diagnostic")
export class DiagnosticController {
  private readonly logger = new Logger(DiagnosticController.name);

  @Public()
  @Get("questions")
  questions(): { items: readonly unknown[] } {
    return { items: DIAGNOSTIC_QUESTIONS };
  }

  @Public()
  @Post()
  diagnose(@Body() body: DiagnoseBody): DiagnosisResponse {
    const symptoms = Array.isArray(body.symptoms) ? body.symptoms : [];
    if (symptoms.length > 20) {
      throw new DomainError(
        "invalid_input",
        "A diagnosis request must carry at most 20 symptoms; the question tree needs far fewer.",
      );
    }
    if (symptoms.some((symptom) => typeof symptom !== "string" || symptom.length > 64)) {
      throw new DomainError(
        "invalid_input",
        "Every symptom must be a string of at most 64 characters (a symptom id from the question tree).",
      );
    }

    const result = ruleTreeDiagnosisProvider.diagnose({ symptoms });
    this.logger.debug(
      `diagnosed ${result.ruleId} -> ${result.problemType} (confidence ${String(result.confidence)})`,
    );
    return { ...result, services: servicesForProblem(result.problemType) };
  }
}

export type { ProblemType };
