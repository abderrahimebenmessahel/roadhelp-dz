/**
 * The entry contract: the module Metro evaluates on the phone must hand
 * `registerRootComponent` a real component.
 *
 * WHY THIS TEST EXISTS. The app shipped with `App.tsx` exporting `export function App` while
 * `index.js` imported a default. Metro bundled it, `expo export` succeeded, and the phone crashed on
 * first launch inside `withDevTools` reading `displayName` of `undefined`. A bundle that builds is
 * not an app that starts; this asserts the one value the entry passes to Expo.
 *
 * The native modules are mocked because this runs in Node; the component is the REAL App module, so
 * a removed/renamed export fails here too.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

// React Native and Expo read these globals at import time; Metro defines them, Node does not.
(globalThis as { __DEV__?: boolean }).__DEV__ = true;

const { registerRootComponent } = vi.hoisted(() => ({ registerRootComponent: vi.fn() }));

// expo-modules-core reads this global at import time and requires an EventEmitter class.
(globalThis as { expo?: unknown }).expo = {
  EventEmitter: class {
    addListener(): { remove: () => void } {
      return { remove: (): void => undefined };
    }
    removeAllListeners(): void {
      return undefined;
    }
  },
};

vi.mock("expo", () => ({ registerRootComponent }));
vi.mock("react-native", () => import("./test/react-native-mock"));
vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(() => Promise.resolve(null)),
  setItemAsync: vi.fn(() => Promise.resolve()),
  deleteItemAsync: vi.fn(() => Promise.resolve()),
}));
vi.mock("expo-location", () => ({
  LocationAccuracy: { High: 4, Balanced: 3 },
  requestForegroundPermissionsAsync: vi.fn(() => Promise.resolve({ granted: false })),
  requestBackgroundPermissionsAsync: vi.fn(() => Promise.resolve({ granted: false })),
  watchPositionAsync: vi.fn(() => Promise.resolve({ remove: (): void => undefined })),
  getLastKnownPositionAsync: vi.fn(() => Promise.resolve(null)),
  startLocationUpdatesAsync: vi.fn(() => Promise.resolve()),
  stopLocationUpdatesAsync: vi.fn(() => Promise.resolve()),
  hasStartedLocationUpdatesAsync: vi.fn(() => Promise.resolve(false)),
}));
vi.mock("expo-document-picker", () => ({
  getDocumentAsync: vi.fn(() => Promise.resolve({ canceled: true, assets: [] })),
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: { children?: unknown }) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("@maplibre/maplibre-react-native", () => ({
  default: {},
  MapView: () => null,
  Camera: () => null,
  ShapeSource: () => null,
  LineLayer: () => null,
  PointAnnotation: () => null,
}));
vi.mock("react-native-svg", () => ({ default: () => null, Circle: () => null }));
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("expo-keep-awake", () => ({ useKeepAwake: () => undefined }));
vi.mock("expo-haptics", () => ({
  notificationAsync: vi.fn(() => Promise.resolve()),
  NotificationFeedbackType: { Success: "success" },
}));
vi.mock("./api/feedback", () => ({
  loadOfferSound: vi.fn(),
  alertNewOffer: vi.fn(),
  unloadOfferSound: vi.fn(),
}));
vi.mock("expo-audio", () => ({
  createAudioPlayer: vi.fn(() => ({
    play: vi.fn(),
    seekTo: vi.fn(() => Promise.resolve()),
    remove: vi.fn(),
  })),
}));
vi.mock("@react-native-community/netinfo", () => ({
  useNetInfo: () => ({ isConnected: true }),
}));
// The task registration is native: it is imported for its side effect and mocked here.
vi.mock("./tracking/background", () => ({}));

describe("the app entry", () => {
  beforeEach(() => {
    registerRootComponent.mockClear();
  });

  it("passes registerRootComponent a defined component", async () => {
    await import("../index.js");

    expect(registerRootComponent).toHaveBeenCalledTimes(1);
    const component: unknown = registerRootComponent.mock.calls[0]?.[0];
    expect(component).toBeTypeOf("function");
  });
});
