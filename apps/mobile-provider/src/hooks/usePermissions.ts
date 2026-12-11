/**
 * The "action required" card's facts: foreground and background location permission.
 *
 * The card is not decoration. A provider whose background permission is refused stops being visible
 * to the customer when the phone goes into a pocket, and Android's battery optimisation can kill the
 * foreground service even when the permission is granted. The button asks for the permission; when
 * the OS refuses to show the dialog again, it opens the app settings instead of pretending.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Linking } from "react-native";
import * as Location from "expo-location";

export interface PermissionState {
  readonly foreground: boolean | null;
  readonly background: boolean | null;
}

export function usePermissions(): {
  readonly state: PermissionState;
  readonly refresh: () => Promise<void>;
  readonly request: () => Promise<void>;
} {
  const [state, setState] = useState<PermissionState>({ foreground: null, background: null });
  /** The OS answers asynchronously; a screen that unmounted meanwhile must not be written to. */
  const mounted = useRef(true);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const foreground = await Location.getForegroundPermissionsAsync();
      const background = await Location.getBackgroundPermissionsAsync();
      if (mounted.current) {
        setState({ foreground: foreground.granted, background: background.granted });
      }
    } catch {
      if (mounted.current) setState({ foreground: false, background: false });
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  const request = useCallback(async (): Promise<void> => {
    try {
      let foreground = await Location.getForegroundPermissionsAsync();
      if (!foreground.granted) {
        foreground = await Location.requestForegroundPermissionsAsync();
      }
      if (!foreground.granted) {
        await Linking.openSettings();
        await refresh();
        return;
      }
      let background = await Location.getBackgroundPermissionsAsync();
      if (!background.granted) {
        background = await Location.requestBackgroundPermissionsAsync();
      }
      await refresh();
      // Android 11+ answers "don't ask again" without a dialog; the app settings page is the only
      // place the provider can finish the job, so opening it is the honest next step.
      if (!background.granted) await Linking.openSettings();
    } catch {
      await refresh();
    }
  }, [refresh]);

  return { state, refresh, request };
}
