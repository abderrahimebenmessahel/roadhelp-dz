import { describe, expect, it } from "vitest";
import { DomainError } from "@roadhelp/shared";
import {
  DispatchProcessor,
  OfferExpiryProcessor,
  RetentionPurgeProcessor,
  type UnusedContext,
} from "./processors.js";
import { JOBS, RoadHelpQueue, jobPhase } from "./job-names.js";

const silent: UnusedContext = { log: () => undefined };

/**
 * Run a synchronous throwing call and return what it threw, or null if it did not throw.
 *
 * The return type is `unknown` (not `unknown | null`): the rule against redundant type constituents
 * correctly points out that `unknown` already contains every other type.
 */
function callAndCatch(run: () => never): unknown {
  try {
    run();
    return null;
  } catch (caught) {
    return caught;
  }
}

describe("job-names", () => {
  it("declares exactly the queues the architecture needs", () => {
    expect(Object.keys(JOBS)).toEqual([
      "offer-expiry",
      "dispatch-request",
      "retention-purge",
      "webhook-delivery",
      "demand-heatmap",
    ]);
  });

  it("records the phase that implements each queue, so nothing looks done that is not", () => {
    expect(jobPhase(RoadHelpQueue.EXPIRY)).toBe(2);
    expect(jobPhase(RoadHelpQueue.DISPATCH)).toBe(2);
    expect(jobPhase(RoadHelpQueue.RETENTION)).toBe(6);
    expect(jobPhase(RoadHelpQueue.WEBHOOK)).toBe(6);
    expect(jobPhase(RoadHelpQueue.HEATMAP)).toBe(5);
  });

  it("explains every job in words a reviewer can check", () => {
    for (const [name, descriptor] of Object.entries(JOBS)) {
      expect(descriptor.purpose.length, name).toBeGreaterThan(40);
      expect(descriptor.queue, name).toBe(name);
    }
  });
});

describe("unimplemented processors", () => {
  it("OfferExpiryProcessor fails loudly instead of reporting a timeout it did not perform", () => {
    const processor = new OfferExpiryProcessor();
    const error = callAndCatch(() => processor.process("offer-1", silent));
    expect(error).toBeInstanceOf(DomainError);
    if (error instanceof DomainError) {
      expect(error.code).toBe("feature_disabled");
      expect(error.message).toContain("Offer expiry");
      expect(error.message).toContain("Refusing to return success");
    }
  });

  it("DispatchProcessor fails loudly, so nothing offers a job it cannot fill", () => {
    const processor = new DispatchProcessor();
    const error = callAndCatch(() => processor.process("request-1", silent));
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("feature_disabled");
  });

  it("RetentionPurgeProcessor fails loudly, so an unrun purge is never recorded as a clean one", () => {
    const processor = new RetentionPurgeProcessor();
    const error = callAndCatch(() => processor.process(silent));
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).message).toContain("Phase 6");
  });

  it("logs the queue it serves on module init without throwing", () => {
    for (const processor of [
      new OfferExpiryProcessor(),
      new DispatchProcessor(),
      new RetentionPurgeProcessor(),
    ]) {
      expect(() => processor.onModuleInit()).not.toThrow();
    }
  });
});
