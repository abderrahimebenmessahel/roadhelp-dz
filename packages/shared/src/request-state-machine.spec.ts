import { describe, expect, it } from "vitest";
import {
  ACTORS,
  REQUEST_STATUSES,
  TERMINAL_STATUSES,
  assertTransition,
  canTransition,
  customerCancellableStatuses,
  isCustomerCancellable,
  isRequestStatus,
  nextStatuses,
  statusAfterProviderCancellation,
  type RequestStatus,
} from "./request-state-machine.js";
import { InvalidStateTransitionError } from "./errors.js";

/** Every legal (from, to) pair. Mirrors docs/ARCHITECTURE.md §4 exactly. */
const LEGAL: ReadonlyArray<readonly [RequestStatus, RequestStatus]> = [
  ["DRAFT", "PENDING_PRICING"],
  ["DRAFT", "CANCELLED"],
  ["PENDING_PRICING", "AWAITING_CONFIRMATION"],
  ["PENDING_PRICING", "CANCELLED"],
  ["AWAITING_CONFIRMATION", "SEARCHING"],
  ["AWAITING_CONFIRMATION", "PENDING_PRICING"],
  ["AWAITING_CONFIRMATION", "CANCELLED"],
  ["SEARCHING", "OFFERED"],
  ["SEARCHING", "CANCELLED"],
  ["OFFERED", "SEARCHING"],
  ["OFFERED", "ACCEPTED"],
  ["OFFERED", "CANCELLED"],
  ["ACCEPTED", "EN_ROUTE"],
  ["ACCEPTED", "SEARCHING"],
  ["ACCEPTED", "CANCELLED"],
  ["EN_ROUTE", "ARRIVED"],
  ["EN_ROUTE", "SEARCHING"],
  ["EN_ROUTE", "CANCELLED"],
  ["ARRIVED", "LOADING"],
  ["ARRIVED", "IN_PROGRESS"],
  ["ARRIVED", "SEARCHING"],
  ["ARRIVED", "CANCELLED"],
  ["LOADING", "DONE"],
  ["LOADING", "SEARCHING"],
  ["LOADING", "CANCELLED"],
  ["IN_PROGRESS", "DONE"],
  ["IN_PROGRESS", "SEARCHING"],
  ["IN_PROGRESS", "CANCELLED"],
  ["DONE", "DISPUTED"],
  ["DISPUTED", "RESOLVED"],
];

describe("state table", () => {
  it("declares every status exactly once", () => {
    expect([...REQUEST_STATUSES].sort()).toEqual(
      [
        "ACCEPTED",
        "ARRIVED",
        "AWAITING_CONFIRMATION",
        "CANCELLED",
        "DISPUTED",
        "DONE",
        "DRAFT",
        "EN_ROUTE",
        "IN_PROGRESS",
        "LOADING",
        "OFFERED",
        "PENDING_PRICING",
        "RESOLVED",
        "SEARCHING",
      ].sort(),
    );
  });

  it("recognises and rejects status strings", () => {
    expect(isRequestStatus("SEARCHING")).toBe(true);
    expect(isRequestStatus("searching")).toBe(false);
    expect(isRequestStatus("")).toBe(false);
    expect(isRequestStatus(null)).toBe(false);
    expect(isRequestStatus(7)).toBe(false);
  });

  it("reports the legal targets of every status", () => {
    expect(nextStatuses("OFFERED")).toEqual(["SEARCHING", "ACCEPTED", "CANCELLED"]);
    expect(nextStatuses("RESOLVED")).toEqual([]);
    expect(nextStatuses("CANCELLED")).toEqual([]);
  });

  it("throws on an unknown status rather than reporting an empty list", () => {
    expect(() => nextStatuses("NOT_A_STATUS" as RequestStatus)).toThrow(
      InvalidStateTransitionError,
    );
  });

  it("marks CANCELLED and RESOLVED as terminal", () => {
    for (const status of TERMINAL_STATUSES) {
      for (const target of REQUEST_STATUSES) {
        expect(canTransition(status, target)).toBe(false);
      }
    }
  });
});

describe("canTransition", () => {
  it("allows every declared legal pair", () => {
    for (const [from, to] of LEGAL) {
      expect(canTransition(from, to), `${from} -> ${to} should be legal`).toBe(true);
    }
  });

  it("rejects every pair that is not declared legal", () => {
    const legalKeys = new Set(LEGAL.map(([from, to]) => `${from}->${to}`));
    for (const from of REQUEST_STATUSES) {
      for (const to of REQUEST_STATUSES) {
        if (from === to) continue;
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(legalKeys.has(`${from}->${to}`));
      }
    }
  });
});

describe("assertTransition", () => {
  it("permits every legal transition", () => {
    for (const [from, to] of LEGAL) {
      expect(() => assertTransition(from, to, "SYSTEM")).not.toThrow();
    }
  });

  it("throws on every illegal transition, naming the legal targets", () => {
    expect(() => assertTransition("DRAFT", "ACCEPTED", "PROVIDER")).toThrow(
      InvalidStateTransitionError,
    );
    expect(() => assertTransition("CANCELLED", "DONE", "SYSTEM")).toThrow(
      /Illegal request transition/,
    );
    try {
      assertTransition("ARRIVED", "DONE", "PROVIDER");
      throw new Error("expected a throw");
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidStateTransitionError);
      const err = error as InvalidStateTransitionError;
      expect(err.code).toBe("invalid_state_transition");
      expect(err.from).toBe("ARRIVED");
      expect(err.to).toBe("DONE");
      expect(err.details["legalTargets"]).toEqual([
        "LOADING",
        "IN_PROGRESS",
        "SEARCHING",
        "CANCELLED",
      ]);
    }
  });

  it("never allows a job to jump straight from searching to done", () => {
    for (const to of REQUEST_STATUSES) {
      if (to === "OFFERED" || to === "CANCELLED") continue;
      expect(() => assertTransition("SEARCHING", to, "SYSTEM")).toThrow();
    }
  });

  it("never allows a request to be un-accepted", () => {
    expect(canTransition("ACCEPTED", "OFFERED")).toBe(false);
    expect(canTransition("EN_ROUTE", "ACCEPTED")).toBe(false);
  });

  it("never allows a re-open of a cancelled request", () => {
    expect(canTransition("CANCELLED", "SEARCHING")).toBe(false);
    expect(canTransition("RESOLVED", "DISPUTED")).toBe(false);
  });

  it("rejects a no-op as not being a state change", () => {
    expect(() => assertTransition("SEARCHING", "SEARCHING", "SYSTEM")).toThrow(/no-op/);
  });
});

describe("provider cancellation and re-dispatch", () => {
  it("sends a held request back to searching", () => {
    for (const status of ["ACCEPTED", "EN_ROUTE", "ARRIVED", "LOADING", "IN_PROGRESS"] as const) {
      expect(statusAfterProviderCancellation(status)).toBe("SEARCHING");
      expect(canTransition(status, "SEARCHING"), `${status} must allow re-dispatch`).toBe(true);
    }
  });

  it("refuses to re-dispatch a request the provider does not hold", () => {
    expect(() => statusAfterProviderCancellation("SEARCHING")).toThrow(InvalidStateTransitionError);
    expect(() => statusAfterProviderCancellation("DONE")).toThrow(
      /only cancel a request they hold/,
    );
  });
});

describe("customer cancellation", () => {
  it("is allowed exactly where the rules permit it", () => {
    expect(customerCancellableStatuses()).toEqual([
      "PENDING_PRICING",
      "AWAITING_CONFIRMATION",
      "SEARCHING",
      "OFFERED",
      "ACCEPTED",
      "EN_ROUTE",
      "ARRIVED",
    ]);
  });

  it("never allows cancelling a terminal or finished request", () => {
    for (const status of ["CANCELLED", "DONE", "DISPUTED", "RESOLVED"] as const) {
      expect(isCustomerCancellable(status)).toBe(false);
    }
  });
});

describe("actors", () => {
  it("has exactly the actors the API accepts", () => {
    expect([...ACTORS]).toEqual(["CUSTOMER", "PROVIDER", "SYSTEM", "ADMIN"]);
  });
});
