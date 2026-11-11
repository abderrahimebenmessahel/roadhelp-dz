import { describe, expect, it } from "vitest";
import { SIMULATION_AREA, isPlanConsistent, planSimulation } from "./simulator.js";
import { isValidPoint, PROBLEM_TYPES, PROVIDER_CLASSES, VEHICLE_CLASSES } from "@roadhelp/shared";

describe("planSimulation", () => {
  it("produces exactly the Phase 2 acceptance profile from one seed", () => {
    const plan = planSimulation({ providers: 200, requests: 500, seed: 42 });
    expect(plan.providers).toHaveLength(200);
    expect(plan.requests).toHaveLength(500);
    expect(plan.stats.providerCount).toBe(200);
    expect(plan.stats.requestCount).toBe(500);
  });

  it("is deterministic: the same seed gives a bit-identical plan", () => {
    const first = planSimulation({ providers: 50, requests: 120, seed: 7 });
    const second = planSimulation({ providers: 50, requests: 120, seed: 7 });
    expect(second).toEqual(first);
  });

  it("gives a different plan for a different seed", () => {
    const first = planSimulation({ providers: 50, requests: 120, seed: 7 });
    const second = planSimulation({ providers: 50, requests: 120, seed: 8 });
    // The ids are index-based on purpose, so a stable id is not a sign of a stable plan.
    expect(second.requests[0]?.id).toBe(first.requests[0]?.id);
    expect(second.requests[0]?.pickup).not.toEqual(first.requests[0]?.pickup);
    expect(second.providers[0]?.coarsePosition).not.toEqual(first.providers[0]?.coarsePosition);
  });

  it("generates only valid points inside the simulation area", () => {
    const plan = planSimulation({ providers: 60, requests: 60, seed: 3 });
    for (const provider of plan.providers) {
      expect(isValidPoint(provider.coarsePosition)).toBe(true);
      expect(provider.coarsePosition.lat).toBeGreaterThanOrEqual(SIMULATION_AREA.minLat);
      expect(provider.coarsePosition.lat).toBeLessThanOrEqual(SIMULATION_AREA.maxLat);
    }
    for (const request of plan.requests) {
      expect(isValidPoint(request.pickup)).toBe(true);
      expect(isValidPoint(request.destination)).toBe(true);
    }
  });

  it("respects the coarse-position storage rule for idle providers", () => {
    const plan = planSimulation({ providers: 40, requests: 10, seed: 11 });
    for (const provider of plan.providers) {
      // The precision the platform actually stores for an idle provider: IDLE_PRECISION in
      // apps/api/src/realtime/position.ingest.ts, roughly 110 m. The simulator mirrors the platform
      // rather than a decimal count of its own — it used to assert two decimals against a comment
      // citing a rule docs/DATA-MODEL.md does not state, while the API stored three.
      expect(provider.coarsePosition.lat).toBe(
        Math.round(provider.coarsePosition.lat * 1000) / 1000,
      );
      expect(provider.coarsePosition.lng).toBe(
        Math.round(provider.coarsePosition.lng * 1000) / 1000,
      );
    }
  });

  it("gives every provider a service consistent with its class", () => {
    const plan = planSimulation({ providers: 80, requests: 1, seed: 5 });
    for (const provider of plan.providers) {
      expect(PROVIDER_CLASSES).toContain(provider.providerClass);
      expect(provider.services.length).toBeGreaterThan(0);
      if (provider.providerClass === "VULCANISATEUR") {
        expect(provider.services).toEqual(["TYRE_CHANGE"]);
      }
      if (provider.providerClass === "TOW_TRUCK") {
        expect(provider.services).toEqual(["TOW_TO_DESTINATION"]);
        expect(provider.vehicleClass).toBe("POIDS_LOURD");
      }
    }
  });

  it("gives every request a problem type and a vehicle class from the shared enums", () => {
    const plan = planSimulation({ providers: 5, requests: 90, seed: 13 });
    for (const request of plan.requests) {
      expect(PROBLEM_TYPES).toContain(request.problemType);
      expect(VEHICLE_CLASSES).toContain(request.vehicleClass);
      expect(request.status).toBe("SEARCHING");
    }
  });

  it("leaves an online provider pool that is neither empty nor everyone", () => {
    const plan = planSimulation({ providers: 400, requests: 1, seed: 21 });
    const ratio = plan.stats.onlineProviders / plan.stats.providerCount;
    expect(plan.stats.onlineProviders).toBeGreaterThan(0);
    expect(ratio).toBeGreaterThan(0.5);
    expect(ratio).toBeLessThan(0.9);
  });

  it("reports a straight-line mean that is plausible for the area", () => {
    const plan = planSimulation({ providers: 5, requests: 200, seed: 17 });
    expect(plan.stats.straightLineMeanMeters).toBeGreaterThan(1000);
    expect(plan.stats.straightLineMeanMeters).toBeLessThan(200_000);
    expect(plan.stats.area).toBe(SIMULATION_AREA.name);
  });

  it("handles an empty simulation rather than dividing by zero", () => {
    const plan = planSimulation({ providers: 0, requests: 0, seed: 1 });
    expect(plan.providers).toEqual([]);
    expect(plan.requests).toEqual([]);
    expect(plan.stats.straightLineMeanMeters).toBe(0);
    expect(plan.stats.onlineProviders).toBe(0);
    expect(isPlanConsistent(plan)).toBe(true);
  });

  it("passes the consistency invariant on a full-size plan", () => {
    expect(isPlanConsistent(planSimulation({ seed: 42 }))).toBe(true);
  });

  it("rejects nonsense options rather than clamping them silently", () => {
    expect(() => planSimulation({ providers: -1 })).toThrow(RangeError);
    expect(() => planSimulation({ requests: 1.5 })).toThrow(RangeError);
    expect(() => planSimulation({ seed: "x" as unknown as number })).toThrow(RangeError);
  });

  it("defaults to the acceptance profile when called with no arguments", () => {
    const plan = planSimulation();
    expect(plan.providers).toHaveLength(200);
    expect(plan.requests).toHaveLength(500);
    expect(plan.seed).toBe(42);
  });
});
