/**
 * The navigation decisions: next manoeuvre, off-route and arrival dwell.
 *
 * The tests build a three-step route along a known line; the driver's position moves along it, and
 * every assertion is about what the banner would say or what the state machine would do.
 */

import { describe, expect, it } from "vitest";
import type { RouteGeometry, RouteStep } from "@roadhelp/api-client";
import {
  ARRIVAL_DWELL_MS,
  OFF_ROUTE_DWELL_MS,
  dwell,
  isOffRoute,
  maneuverDirection,
  maneuverSentence,
  nextManeuver,
} from "./guidance";

const GEOMETRY: readonly (readonly [number, number])[] = [
  [5.41, 36.19],
  [5.41, 36.191],
  [5.4118, 36.191],
  [5.4118, 36.192],
];

function step(
  type: string,
  modifier: string | null,
  lng: number,
  lat: number,
  name = "طريق العلمة",
): RouteStep {
  return {
    distanceMeters: 100,
    durationSeconds: 20,
    name,
    maneuver: { type, modifier, location: { lat, lng } },
  };
}

const ROUTE: RouteGeometry = {
  distanceMeters: 350,
  durationSeconds: 60,
  geometry: GEOMETRY,
  steps: [
    step("depart", null, 5.41, 36.19),
    step("turn", "left", 5.4118, 36.191),
    step("arrive", null, 5.4118, 36.192),
  ],
};

const t = (key: string, values: Readonly<Record<string, string>> = {}): string =>
  `${key}${
    Object.keys(values).length
      ? `(${Object.entries(values)
          .map(([name, value]) => `${name}=${value}`)
          .join(",")})`
      : ""
  }`;

describe("nextManeuver", () => {
  it("announces the turn ahead, not the depart step behind", () => {
    const ahead = nextManeuver(ROUTE, { lat: 36.1904, lng: 5.41 });
    expect(ahead?.step.maneuver.type).toBe("turn");
    expect(ahead?.distanceMeters).toBeGreaterThan(80);
    expect(ahead?.key).toContain("turn");
  });

  it("returns the final step with the remaining distance once past the last turn", () => {
    const ahead = nextManeuver(ROUTE, { lat: 36.1912, lng: 5.4118 });
    expect(ahead?.step.maneuver.type).toBe("arrive");
    expect(ahead?.distanceMeters).toBeGreaterThan(70);
  });

  it("has nothing to announce without steps", () => {
    expect(nextManeuver({ ...ROUTE, steps: [] }, { lat: 36.1904, lng: 5.41 })).toBeNull();
  });
});

describe("isOffRoute", () => {
  it("is true once the driver is more than 50 m from the line", () => {
    expect(isOffRoute(ROUTE, { lat: 36.1904, lng: 5.41 })).toBe(false);
    expect(isOffRoute(ROUTE, { lat: 36.1904, lng: 5.4112 })).toBe(true);
  });
});

describe("dwell", () => {
  it("needs the condition continuously for the whole window", () => {
    const first = dwell({ since: null }, true, 1_000, OFF_ROUTE_DWELL_MS);
    expect(first.reached).toBe(false);
    const later = dwell(first.state, true, 6_000, OFF_ROUTE_DWELL_MS);
    expect(later.reached).toBe(true);
  });

  it("resets when the condition breaks", () => {
    const first = dwell({ since: null }, true, 1_000, ARRIVAL_DWELL_MS);
    const broken = dwell(first.state, false, 5_000, ARRIVAL_DWELL_MS);
    expect(broken.state.since).toBeNull();
    const again = dwell(broken.state, true, 6_000, ARRIVAL_DWELL_MS);
    expect(again.reached).toBe(false);
    expect(again.state.since).toBe(6_000);
  });
});

describe("maneuverDirection", () => {
  it("maps OSRM modifiers to the banner's vocabulary", () => {
    expect(maneuverDirection(step("turn", "left", 0, 0))).toBe("left");
    expect(maneuverDirection(step("turn", "slight right", 0, 0))).toBe("right");
    expect(maneuverDirection(step("turn", "uturn", 0, 0))).toBe("u-turn");
    expect(maneuverDirection(step("roundabout", null, 0, 0))).toBe("roundabout");
    expect(maneuverDirection(step("arrive", null, 0, 0))).toBe("arrive");
    expect(maneuverDirection(step("new name", null, 0, 0))).toBe("straight");
  });
});

describe("maneuverSentence", () => {
  it("says the distance and the street for a turn", () => {
    expect(maneuverSentence(ROUTE.steps[1], "200 م", t)).toBe(
      "guidance.leftStreet(distance=200 م,street=طريق العلمة)",
    );
  });

  it("omits an empty street rather than announcing one", () => {
    expect(maneuverSentence(step("turn", "right", 0, 0, ""), "80 م", t)).toBe(
      "guidance.right(distance=80 م)",
    );
  });

  it("announces arrival with no distance", () => {
    expect(maneuverSentence(step("arrive", null, 0, 0), "", t)).toBe("guidance.arrive");
  });
});

describe("total over missing route data", () => {
  it("has no next manoeuvre without a route, geometry, steps or position", () => {
    expect(nextManeuver(null, { lat: 36.19, lng: 5.41 })).toBeNull();
    expect(nextManeuver(undefined, { lat: 36.19, lng: 5.41 })).toBeNull();
    expect(
      nextManeuver({ ...ROUTE, geometry: [], steps: ROUTE.steps }, { lat: 36.19, lng: 5.41 }),
    ).toBeNull();
    expect(nextManeuver({ ...ROUTE, steps: [] }, { lat: 36.19, lng: 5.41 })).toBeNull();
    expect(nextManeuver(ROUTE, undefined)).toBeNull();
  });

  it("never calls a malformed geometry 'off route'", () => {
    expect(isOffRoute(null, { lat: 36.19, lng: 5.41 })).toBe(false);
    expect(isOffRoute(ROUTE, null)).toBe(false);
    expect(isOffRoute({ ...ROUTE, geometry: [] }, { lat: 36.19, lng: 5.41 })).toBe(false);
    expect(isOffRoute(ROUTE, { lat: 36.19, lng: 5.41 }, Number.NaN)).toBe(false);
  });

  it("does not throw when a step is missing fields or the whole step is absent", () => {
    const broken = {
      ...ROUTE,
      steps: [
        {
          distanceMeters: 10,
          durationSeconds: 2,
          name: "",
          maneuver: { type: "turn", modifier: null },
        },
      ],
    } as unknown as RouteGeometry;
    expect(() => nextManeuver(broken, { lat: 36.19, lng: 5.41 })).not.toThrow();
    expect(maneuverDirection(undefined)).toBe("straight");
    expect(maneuverDirection(null)).toBe("straight");
    expect(maneuverSentence(undefined, "10 م", t)).toBe("guidance.straight(distance=10 م)");
  });
});
