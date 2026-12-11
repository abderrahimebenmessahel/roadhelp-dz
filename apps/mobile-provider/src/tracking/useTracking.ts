/**
 * The provider's own position, reported while it matters.
 *
 * WHAT THIS HOOK OWNS: the whole life of a position update — the permission, the subscription, the
 * precision, and the cadence. It exists so the screens never decide any of that themselves, because a
 * provider's location is the most sensitive thing this platform holds and the rules for it belong in
 * one place (docs/SECURITY.md §5):
 *
 *  - A job IS held → fine location, five decimals, the server's five-second throttle. The customer is
 *    watching a truck arrive, and they are entitled to the corner it is on.
 *  - Online but idle → coarse location, three decimals, once every two minutes. The position matters
 *    for the next dispatch (which is a distance query) and nothing else, and a battery that dies is a
 *    provider who cannot be dispatched at all.
 *  - Offline, or no job and not online → nothing. The subscription is torn down, because an app that
 *    keeps a location subscription alive while the provider is not working is collecting a trail.
 *
 * WHAT IS NOT VERIFIED HERE: whether `expo-location` delivers at the requested accuracy, whether the
 * OS grants the background permission, or whether the app survives being backgrounded. This
 * environment has no phone or emulator (docs/KNOWN-LIMITS.md), so the tests exercise the decisions —
 * which mode, which precision, when the subscription is dropped — through an injected adapter.
 */

import { useEffect, useRef, useState } from "react";
import * as Location from "expo-location";
import type { GeoPoint, ProviderLocation, StoredProviderLocation } from "@roadhelp/api-client";
import { apiRequest } from "../api/session";
import { mayAttempt, policyFor, roundTo, trackingMode, type TrackingMode } from "../api/location";
import { startBackgroundTracking, stopBackgroundTracking } from "./background";

/**
 * The location API, injected so the tests can drive it without a device.
 *
 * `expo-location`'s own surface is what this mirrors: a permission, a coarse/fine request, and a
 * subscription. The cast at the seam is the same one every other app makes, and it is why the app's
 * own logic is testable at all.
 */
export interface LocationAdapter {
  requestForegroundPermissionsAsync(): Promise<{ granted: boolean }>;
  requestBackgroundPermissionsAsync(): Promise<{ granted: boolean }>;
  watchPositionAsync(
    options: {
      accuracy: Location.LocationAccuracy;
      timeInterval: number;
      distanceInterval: number;
    },
    callback: (position: {
      coords: { latitude: number; longitude: number; accuracy: number | null };
    }) => void,
  ): Promise<{ remove(): void }>;
  getLastKnownPositionAsync(): Promise<{
    coords: { latitude: number; longitude: number; accuracy: number | null };
  } | null>;
  /** Start the foreground service; false when this runtime has no background location. */
  startBackgroundTracking(): Promise<boolean>;
  /** Stop the service; a no-op when it is not running. */
  stopBackgroundTracking(): Promise<void>;
}

const device: LocationAdapter = {
  requestForegroundPermissionsAsync: () => Location.requestForegroundPermissionsAsync(),
  requestBackgroundPermissionsAsync: () => Location.requestBackgroundPermissionsAsync(),
  watchPositionAsync: (options, callback) =>
    Location.watchPositionAsync(
      { ...options },
      callback as unknown as Location.LocationCallback,
    ) as unknown as Promise<{ remove(): void }>,
  getLastKnownPositionAsync: () =>
    Location.getLastKnownPositionAsync() as unknown as ReturnType<
      LocationAdapter["getLastKnownPositionAsync"]
    >,
  startBackgroundTracking: () => startBackgroundTracking(),
  stopBackgroundTracking: () => stopBackgroundTracking(),
};

export interface UseTrackingOptions {
  /** True when the provider is online and available to be dispatched. */
  readonly online: boolean;
  /** True when the state machine says this provider holds a job. */
  readonly holdingJob: boolean;
  /** The adapter, injected in tests. */
  readonly adapter?: LocationAdapter;
}

export interface TrackingState {
  /** Which mode the hook is in, which the status screen shows. */
  readonly mode: TrackingMode;
  /** The last position the platform ACCEPTED, or null before the first one. */
  readonly last: StoredProviderLocation | null;
  /**
   * The last raw fix, before the API answered. The map uses this so a driver does not wait two
   * minutes (the idle cadence) for a blue dot; it never leaves the device.
   */
  readonly lastFix: GeoPoint | null;
  /** True when the permission has been refused, so the screen can say so plainly. */
  readonly denied: boolean;
}

export function useTracking(options: UseTrackingOptions): TrackingState {
  const [mode, setMode] = useState<TrackingMode>(trackingMode(options.online, options.holdingJob));
  const [last, setLast] = useState<StoredProviderLocation | null>(null);
  const [lastFix, setLastFix] = useState<GeoPoint | null>(null);
  const [denied, setDenied] = useState(false);
  const lastAttempt = useRef<number | null>(null);
  const adapter = options.adapter ?? device;

  useEffect(() => {
    const next = trackingMode(options.online, options.holdingJob);
    setMode((current) => (current === next ? current : next));
    // A new policy run re-asks. Clearing the warning here is what lets a provider who granted the
    // permission in the OS settings stop seeing "tracking is off" without restarting the app; a
    // refusal below sets it again.
    setDenied(false);

    // The policy is null when the provider should not be tracked at all, and that is the one case
    // where the subscription must not exist — not "exist and be ignored". The service is stopped too:
    // a provider who went offline must not leave the OS notification (and the collection) behind.
    const policy = policyFor(next);
    if (policy === null) {
      void adapter.stopBackgroundTracking();
      return;
    }

    let subscription: { remove(): void } | null = null;
    // Read through a function rather than a bare `let`: the compiler narrows a `let` initialised to
    // `false` to that literal everywhere the cleanup has not been seen to run, so the guards below
    // read as dead code — right about the TYPE, wrong about the RUNTIME. A call returning `boolean`
    // is not narrowed.
    let cancelled = false;
    const isCancelled = (): boolean => cancelled;

    void (async () => {
      const granted = (await adapter.requestForegroundPermissionsAsync()).granted;
      if (!granted || isCancelled()) {
        setDenied(!granted);
        return;
      }

      // The BACKGROUND permission is asked for only while a job is held: a customer watching a truck
      // arrive is the one case where the platform needs to keep hearing about it, and asking for a
      // background trail from an idle provider is a permission nobody would grant if it were explained.
      let backgroundRunning = false;
      if (next === "active") {
        const background = await adapter.requestBackgroundPermissionsAsync();
        if (!background.granted) setDenied(true);
        else if (!isCancelled()) backgroundRunning = await adapter.startBackgroundTracking();
        // False means this runtime has no background service (Expo Go) or the OS refused to start
        // it. To the provider that is the same fact as a refused permission: the customer cannot see
        // them once the phone is in a pocket, so the warning must show rather than be swallowed.
        if (!backgroundRunning) setDenied(true);
        // The mode can change while the permission sheet is open. The cleanup already ran and
        // stopped nothing (the service did not exist yet); a start that lands after that would leave
        // the service collecting location for a provider who is no longer on the job.
        if (isCancelled()) {
          if (backgroundRunning) await adapter.stopBackgroundTracking();
          return;
        }
      }

      // With the foreground service running, its task is the reporter: a second `watchPositionAsync`
      // would double every write for no extra information. Without it, the coarse/fine foreground
      // subscription is still the best available answer.
      if (next === "active" && backgroundRunning) return;

      subscription = await adapter.watchPositionAsync(
        {
          accuracy:
            policy.accuracy === "fine"
              ? Location.LocationAccuracy.High
              : Location.LocationAccuracy.Balanced,
          timeInterval: policy.intervalSeconds * 1000,
          distanceInterval: policy.accuracy === "fine" ? 10 : 200,
        },
        (position) => {
          setLastFix({
            lat: position.coords.latitude,
            lng: position.coords.longitude,
          });
          void report(position, policy.precision, policy.intervalSeconds);
        },
      );
      if (isCancelled()) subscription.remove();
    })();

    return () => {
      cancelled = true;
      subscription?.remove();
      void adapter.stopBackgroundTracking();
    };
    // The dependencies are the two facts the policy is a function of; `adapter` is stable in the app
    // and re-binding it on every render would tear the subscription down for nothing.
  }, [options.online, options.holdingJob, adapter]);

  /** Send one position, rounded to the policy's precision and gated by the cadence. */
  async function report(
    position: { coords: { latitude: number; longitude: number; accuracy: number | null } },
    precision: number,
    intervalSeconds: number,
  ): Promise<void> {
    const now = Date.now();
    if (!mayAttempt(now, lastAttempt.current, intervalSeconds)) return;
    lastAttempt.current = now;

    const body: ProviderLocation = {
      ...roundTo({ lat: position.coords.latitude, lng: position.coords.longitude }, precision),
      ...(position.coords.accuracy === null ? {} : { accuracy: position.coords.accuracy }),
    };
    try {
      setLast(await apiRequest((api) => api.updateProviderLocation(body)));
    } catch {
      // A failed send keeps the last accepted position on screen: the subscription is still live, so
      // the next fix will carry a fresher one.
    }
  }

  return { mode, last, lastFix, denied };
}

/** A position, for the screen's own display. */
export function toPoint(position: { lat: number; lng: number }): GeoPoint {
  return { lat: position.lat, lng: position.lng };
}
