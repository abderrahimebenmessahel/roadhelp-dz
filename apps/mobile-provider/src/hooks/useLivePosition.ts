/**
 * A high-frequency foreground fix for the navigation screen.
 *
 * WHY IT IS SEPARATE FROM `useTracking`: that hook owns the WRITES (one every five seconds, and a
 * background service while a job is held) and deliberately has no UI-grade callback. The map needs a
 * per-second position to keep the camera and the off-route check honest. This subscription stops with
 * the screen, so the battery cost is bounded to the minutes the driver is actually navigating.
 *
 * THE STATUS IS PART OF THE RESULT. A null fix is ambiguous: permission may be refused, the provider
 * may still be waiting for its first satellite, or the screen may just have mounted. The job screen
 * must say "waiting for GPS" or "location unavailable" and keep working, so the hook reports which.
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

export type LiveLocationStatus = "waiting" | "ready" | "unavailable";

export interface LivePositionState {
  readonly fix: LiveFix | null;
  readonly status: LiveLocationStatus;
}

export function useLivePosition(enabled: boolean): LivePositionState {
  const [fix, setFix] = useState<LiveFix | null>(null);
  const [status, setStatus] = useState<LiveLocationStatus>("waiting");

  useEffect(() => {
    if (!enabled) {
      setFix(null);
      setStatus("waiting");
      return;
    }
    let cancelled = false;
    const isCancelled = (): boolean => cancelled;
    let subscription: { remove(): void } | null = null;
    setStatus("waiting");

    void (async () => {
      try {
        let permission = await Location.getForegroundPermissionsAsync();
        if (!permission.granted) permission = await Location.requestForegroundPermissionsAsync();
        if (isCancelled()) return;
        if (!permission.granted) {
          setStatus("unavailable");
          return;
        }
        subscription = await Location.watchPositionAsync(
          {
            accuracy: Location.LocationAccuracy.High,
            timeInterval: 1_500,
            distanceInterval: 5,
          },
          (position) => {
            if (isCancelled()) return;
            const heading = position.coords.heading;
            const speed = position.coords.speed;
            const accuracy = position.coords.accuracy;
            const next: LiveFix = {
              lat: position.coords.latitude,
              lng: position.coords.longitude,
              heading: typeof heading === "number" && Number.isFinite(heading) ? heading : null,
              speed: typeof speed === "number" && Number.isFinite(speed) ? speed : null,
              accuracy: typeof accuracy === "number" && Number.isFinite(accuracy) ? accuracy : null,
              at: Date.now(),
            };
            setFix(next);
            setStatus("ready");
          },
        );
        if (isCancelled()) subscription.remove();
      } catch {
        // No permission, no location provider, or the subscription failed: the screen shows
        // "location unavailable" and keeps the job controls usable.
        if (!isCancelled()) setStatus("unavailable");
      }
    })();

    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, [enabled]);

  return { fix, status };
}
