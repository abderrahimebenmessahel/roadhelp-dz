/**
 * Background location for the one case that needs it: a provider carrying a job.
 *
 * WHY A TASK AND NOT `watchPositionAsync`: on Android, `watchPositionAsync` stops delivering when the
 * app is backgrounded. A customer watching a truck arrive is the whole reason the platform collects a
 * fine position, and "the screen has to stay on" is not a product rule. `TaskManager.defineTask` plus
 * `Location.startLocationUpdatesAsync` with a foreground service is the supported way to keep
 * delivering while the phone is in a pocket; the OS shows its own persistent notification, which is
 * the honest trade for the permission.
 *
 * WHAT IS NOT AVAILABLE IN EXPO GO: Expo's documentation states that foreground and background
 * services are not available in Expo Go on Android, and that a development build is required. This
 * module is therefore only exercised by the development-build route in `docs/DEVICE-ACCEPTANCE.md`;
 * `startBackgroundTracking` returns false rather than throwing, so the app can say the truth on a
 * runtime that cannot run it.
 *
 * THE TASK IS DEFINED AT MODULE TOP LEVEL, as TaskManager requires. `index.js` imports this module
 * before `registerRootComponent`, so the definition exists even when the OS wakes the app headlessly.
 */

import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { ACTIVE_PRECISION, roundTo } from "../api/location";
import { apiRequest, currentSession, restoreSession } from "../api/session";
import { translate } from "../i18n/messages";

export const BACKGROUND_LOCATION_TASK = "roadhelp-provider-location";

/** The five-second cadence the active policy asks for (mirrors `ACTIVE_INTERVAL_SECONDS`). */
const ACTIVE_INTERVAL_MS = 5_000;

export interface BackgroundTrackingAdapter {
  startLocationUpdatesAsync(taskName: string, options: Location.LocationTaskOptions): Promise<void>;
  stopLocationUpdatesAsync(taskName: string): Promise<void>;
  hasStartedLocationUpdatesAsync(taskName: string): Promise<boolean>;
}

const device: BackgroundTrackingAdapter = {
  startLocationUpdatesAsync: (taskName, options) =>
    Location.startLocationUpdatesAsync(taskName, options),
  stopLocationUpdatesAsync: (taskName) => Location.stopLocationUpdatesAsync(taskName),
  hasStartedLocationUpdatesAsync: (taskName) => Location.hasStartedLocationUpdatesAsync(taskName),
};

/**
 * The task body: reduce each fix to the active precision and report it through the ONE session
 * wrapper, so a stale access token is refreshed before the write rather than dropped.
 *
 * A failed report is swallowed on purpose: the task is woken again in five seconds, and killing it on
 * a tunnel would stop the customer's map for the rest of the job. The task itself is not the place to
 * show an error, and the server's own five-second throttle is the authority on duplicates.
 */
TaskManager.defineTask(BACKGROUND_LOCATION_TASK, async ({ data, error }) => {
  if (error !== null) return;
  // A headless wake starts a fresh JS context: the in-memory access token is gone, and only the
  // keystore-held refresh token remains. Restore it before the first write, or every fix is a 401.
  if (currentSession() === null) await restoreSession();
  const payload = data as { locations?: readonly Location.LocationObject[] } | undefined;
  for (const location of payload?.locations ?? []) {
    const point = roundTo(
      { lat: location.coords.latitude, lng: location.coords.longitude },
      ACTIVE_PRECISION,
    );
    try {
      await apiRequest((api) =>
        api.updateProviderLocation({
          ...point,
          ...(location.coords.accuracy === null ? {} : { accuracy: location.coords.accuracy }),
        }),
      );
    } catch {
      // The next fix retries; a background task that throws is a task the OS may stop scheduling.
    }
  }
});

/** The options the foreground service runs with: Android requires a visible, honest notification. */
export function activeLocationOptions(): Location.LocationTaskOptions {
  return {
    accuracy: Location.LocationAccuracy.High,
    timeInterval: ACTIVE_INTERVAL_MS,
    distanceInterval: 10,
    pausesUpdatesAutomatically: false,
    foregroundService: {
      notificationTitle: translate("ar", "job.trackingNotificationTitle"),
      notificationBody: translate("ar", "job.trackingNotificationBody"),
      notificationColor: "#0f766e",
      killServiceOnDestroy: false,
    },
  };
}

/**
 * Start the background updates, or report that this runtime cannot.
 *
 * Returns false instead of throwing: the hook turns that into the same "tracking is off" warning a
 * refused permission gets, because to the provider both mean "the customer cannot see you".
 */
export async function startBackgroundTracking(
  adapter: BackgroundTrackingAdapter = device,
): Promise<boolean> {
  try {
    if (await adapter.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK)) return true;
    await adapter.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, activeLocationOptions());
    return true;
  } catch {
    return false;
  }
}

/** Stop the service if it is running; stopping a task that never started is not an error. */
export async function stopBackgroundTracking(
  adapter: BackgroundTrackingAdapter = device,
): Promise<void> {
  try {
    if (await adapter.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK)) {
      await adapter.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
    }
  } catch {
    // The runtime has no background service (Expo Go) or the task is already gone.
  }
}
