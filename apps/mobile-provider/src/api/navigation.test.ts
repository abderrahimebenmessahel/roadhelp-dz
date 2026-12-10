/**
 * The navigation hand-off's URLs and its failure path.
 *
 * WHAT THESE GUARD:
 *
 *  1. `canOpenURL` is NOT consulted. On Android 11+ it answers false for a scheme the manifest does
 *     not declare, which is why the old "open navigation" button did nothing. The mock below has
 *     `canOpenURL: () => false` AND a working `openURL`; the test asserts the https URL opens anyway.
 *  2. The https Google Maps link is tried first, with the destination and driving mode.
 *  3. `geo:` is the fallback when the first call rejects.
 *  4. Both failing returns "failed", so the screen can show a visible message instead of a dead tap.
 *  5. The URLs carry coordinates and NOTHING else — no request id, no customer name, no price
 *     (docs/SECURITY.md §3-I).
 */

import { describe, expect, it, vi } from "vitest";
import { coordinateLabel, geoUrl, googleMapsDirectionsUrl, openNavigation } from "./navigation";

const PICKUP = { lat: 36.753291234, lng: 3.058741234 };

describe("the navigation URLs", () => {
  it("uses the documented https directions link with driving mode", () => {
    expect(googleMapsDirectionsUrl(PICKUP)).toBe(
      "https://www.google.com/maps/dir/?api=1&destination=36.75329,3.05874&travelmode=driving",
    );
  });

  it("falls back to a geo URI at the same precision", () => {
    expect(geoUrl(PICKUP)).toBe("geo:36.75329,3.05874?q=36.75329,3.05874");
  });

  it("carries no request id, no customer name and no price", () => {
    for (const url of [googleMapsDirectionsUrl(PICKUP), geoUrl(PICKUP)]) {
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

describe("openNavigation", () => {
  it("opens the https URL even when canOpenURL says false (the Android 11 defect)", async () => {
    // The exact shape that made the old button dead: package visibility hides `google.navigation:`,
    // so canOpenURL answers false. It must not decide anything.
    const canOpenURL = vi.fn(() => Promise.resolve(false));
    const openURL = vi.fn(() => Promise.resolve(true));
    const opener = { canOpenURL, openURL };

    const outcome = await openNavigation(PICKUP, opener);

    expect(outcome).toBe("opened");
    expect(canOpenURL).not.toHaveBeenCalled();
    expect(openURL).toHaveBeenCalledTimes(1);
    expect(openURL).toHaveBeenCalledWith(googleMapsDirectionsUrl(PICKUP));
  });

  it("falls back to geo: when the https URL rejects", async () => {
    const openURL = vi
      .fn<(url: string) => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("no handler"))
      .mockResolvedValueOnce(true);

    const outcome = await openNavigation(PICKUP, { openURL });

    expect(outcome).toBe("opened");
    expect(openURL).toHaveBeenNthCalledWith(1, googleMapsDirectionsUrl(PICKUP));
    expect(openURL).toHaveBeenNthCalledWith(2, geoUrl(PICKUP));
  });

  it("reports failure when neither URL can be opened", async () => {
    const openURL = vi.fn(() => Promise.reject(new Error("no maps app")));

    await expect(openNavigation(PICKUP, { openURL })).resolves.toBe("failed");
    expect(openURL).toHaveBeenCalledTimes(2);
  });
});
