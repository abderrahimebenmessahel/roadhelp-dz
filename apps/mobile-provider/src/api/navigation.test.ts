/**
 * The navigation hand-off's URLs.
 *
 * WHAT THESE GUARD is the privacy of the hand-off: the URL a provider's phone sends to another app
 * carries the pickup's coordinates and NOTHING else — no request id, no customer name, no price. A
 * transit log in another app's history is a record the platform does not control.
 */

import { describe, expect, it } from "vitest";
import { androidNavigationUrl, coordinateLabel, geoUrl } from "./navigation";

const PICKUP = { lat: 36.753291234, lng: 3.058741234 };

describe("the navigation hand-off", () => {
  it("carries the coordinates at the precision the platform stores", () => {
    // Five decimals is ~1 m — the same precision the platform keeps a holding provider's position at.
    // Six would be false precision from a phone GPS; four would send a provider to the wrong side of
    // a roundabout.
    expect(androidNavigationUrl(PICKUP)).toBe("google.navigation:q=36.75329,3.05874");
    expect(geoUrl(PICKUP)).toBe("geo:36.75329,3.05874?q=36.75329,3.05874");
  });

  it("carries no request id, no customer name and no price", () => {
    // The URL is a record in ANOTHER app's history, which the platform does not control and cannot
    // purge (docs/SECURITY.md §3-I).
    for (const url of [androidNavigationUrl(PICKUP), geoUrl(PICKUP)]) {
      expect(url).not.toContain("request");
      expect(url).not.toContain("customer");
      expect(url).not.toContain("DZD");
      expect(url).not.toMatch(/\d{6}/);
    }
  });

  it("shows the coordinates as text, for a provider to read aloud", () => {
    expect(coordinateLabel(PICKUP)).toBe("36.75329, 3.05874");
  });
});
