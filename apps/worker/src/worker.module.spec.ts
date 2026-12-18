import { describe, expect, it } from "vitest";
import { createDispatchEngine } from "./worker.module.js";

const BASE_ENV = {
  DATABASE_URL: "postgresql://roadhelp:unused@localhost:5432/unused",
  OSRM_BASE_URL: "http://localhost:5000",
};

describe("createDispatchEngine", () => {
  it("reads the offer and proposal TTLs from the worker's environment", () => {
    const engine = createDispatchEngine({
      ...BASE_ENV,
      OFFER_TIMEOUT_SECONDS: "90",
      PROPOSAL_TTL_SECONDS: "180",
      MAX_DISPATCH_ROUNDS: "7",
    });
    expect(engine.policy.offerTimeoutSeconds).toBe(90);
    expect(engine.policy.maxRounds).toBe(7);
    expect(engine.proposals.ttlSeconds).toBe(180);
    void engine.close();
  });

  it("uses 60-second defaults when the variables are unset", () => {
    const engine = createDispatchEngine(BASE_ENV);
    expect(engine.policy.offerTimeoutSeconds).toBe(60);
    expect(engine.proposals.ttlSeconds).toBe(60);
    void engine.close();
  });
});
