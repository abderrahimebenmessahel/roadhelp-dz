/**
 * Which step is next.
 *
 * WHAT THESE GUARD is the decision the screen makes about a provider's OWN class: a tow truck's
 * arrival means a vehicle is about to be loaded, a vulcanisateur's does not. Deriving that from the
 * customer's problem type would send a tyre provider through a loading step they do not have.
 */

import { describe, expect, it } from "vitest";
import type { ProviderClass } from "@roadhelp/shared";
import { canMove, isHeld, loadsVehicle, nextStatus, shouldOfferNavigation } from "./job";

describe("the next step of a held job", () => {
  it("walks a tow truck through its loading step", () => {
    const tow = { providerClass: "TOW_TRUCK" as ProviderClass };

    expect(loadsVehicle("TOW_TRUCK")).toBe(true);
    expect(nextStatus("ACCEPTED", tow)).toBe("EN_ROUTE");
    expect(nextStatus("EN_ROUTE", tow)).toBe("ARRIVED");
    expect(nextStatus("ARRIVED", tow)).toBe("LOADING");
    expect(nextStatus("LOADING", tow)).toBe("DONE");
    expect(nextStatus("DONE", tow)).toBeNull();
  });

  it("walks every other class straight from arrival to the work itself", () => {
    // A vulcanisateur changing a tyre at the roadside has no loading step: loading the vehicle onto
    // a truck is a fact about the truck, not about the customer's problem.
    const vulcanisateur = { providerClass: "VULCANISATEUR" as ProviderClass };

    expect(loadsVehicle("VULCANISATEUR")).toBe(false);
    expect(nextStatus("ARRIVED", vulcanisateur)).toBe("IN_PROGRESS");
    expect(nextStatus("IN_PROGRESS", vulcanisateur)).toBe("DONE");
  });

  it("has no next step for a request this provider does not hold", () => {
    // SEARCHING is a request nobody holds yet: a provider must not be offered a button that would
    // try to move it.
    const anyClass = { providerClass: "MOBILE_MECHANIC" as ProviderClass };

    expect(nextStatus("SEARCHING", anyClass)).toBeNull();
    expect(nextStatus("CANCELLED", anyClass)).toBeNull();
    expect(isHeld("SEARCHING")).toBe(false);
    expect(isHeld("ACCEPTED")).toBe(true);
    expect(isHeld("LOADING")).toBe(true);
    expect(isHeld("DONE")).toBe(false);
  });

  it("asks the shared machine whether a move is legal, rather than re-deciding", () => {
    expect(canMove("ACCEPTED", "EN_ROUTE")).toBe(true);
    // The jump the machine refuses: ACCEPTED straight to IN_PROGRESS is not a legal step, and the
    // database's own trigger refuses it too (migration 007).
    expect(canMove("ACCEPTED", "IN_PROGRESS")).toBe(false);
    expect(canMove("DONE", "DISPUTED")).toBe(true);
    expect(canMove("CANCELLED", "EN_ROUTE")).toBe(false);
  });

  it("offers directions until the provider has arrived", () => {
    expect(shouldOfferNavigation("ACCEPTED")).toBe(true);
    expect(shouldOfferNavigation("EN_ROUTE")).toBe(true);
    expect(shouldOfferNavigation("ARRIVED")).toBe(false);
    expect(shouldOfferNavigation("DONE")).toBe(false);
  });
});
