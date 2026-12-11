/**
 * A high-frequency foreground fix for the navigation screen.
 *
 * WHY IT IS SEPARATE FROM `useTracking`: that hook owns the WRITES (one every five seconds, and a
 * background service while a job is held) and deliberately has no UI-grade callback. The map needs a
 * per-second position to keep the camera and the off-route check honest. This subscription stops with
 * the screen, so the battery cost is bounded to the minutes the driver is actually navigating.
 */

import { useEffect, useState } from "react";
import * as Location from "expo-location";
import type { GeoPoint } from "@roadhelp/api-client";

export interface LiveFix extends GeoPoint {
  /** Degrees clockwise from north, or null when the device reports none. */
  readonly heading: number | null;
  readonly speed: number | null;
  readonly accuracy: number | null;
  readonly at: number;
}

export function useLivePosition(enabled: boolean): LiveFix | null {
  const [fix, setFix] = useState<LiveFix | null>(null);

  useEffect(() => {
    if (!enabled) {
      setFix(null);
      return;
    }
    let cancelled = false;
    const isCancelled = (): boolean => cancelled;
    let subscription: { remove(): void } | null = null;

    void (async () => {
      try {
        let permission = await Location.getForegroundPermissionsAsync();
        if (!permission.granted) permission = await Location.requestForegroundPermissionsAsync();
        if (!permission.granted || isCancelled()) return;
        subscription = await Location.watchPositionAsync(
          {
            accuracy: Location.LocationAccuracy.High,
            timeInterval: 1_500,
            distanceInterval: 5,
          },
          (position) => {
            if (isCancelled()) return;
            setFix({
              lat: position.coords.latitude,
              lng: position.coords.longitude,
              heading: position.coords.heading ?? null,
              speed: position.coords.speed ?? null,
              accuracy: position.coords.accuracy ?? null,
              at: Date.now(),
            });
          },
        );
        if (isCancelled()) subscription.remove();
      } catch {
        // No permission or no location provider: the screen still shows the route and the job state.
      }
    })();

    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, [enabled]);

  return fix;
}
