/**
 * The root component, mounted with its real providers.
 *
 * The entry test proves `registerRootComponent` receives a function; this proves the function is the
 * app: React Native's renderer mounts it, the session provider side effect runs (the keystore says
 * "no session"), and the sign-in screen is what the provider sees. The native modules are the only
 * mock — the components, screens, i18n and session state are the real ones.
 */

import { render, screen } from "@testing-library/react-native";

import { App } from "./App";

jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(() => Promise.resolve(null)),
  setItemAsync: jest.fn(() => Promise.resolve()),
  deleteItemAsync: jest.fn(() => Promise.resolve()),
}));

jest.mock("expo-location", () => ({
  LocationAccuracy: { High: 4, Balanced: 3 },
  requestForegroundPermissionsAsync: jest.fn(() => Promise.resolve({ granted: false })),
  requestBackgroundPermissionsAsync: jest.fn(() => Promise.resolve({ granted: false })),
  watchPositionAsync: jest.fn(() => Promise.resolve({ remove: (): void => undefined })),
  getLastKnownPositionAsync: jest.fn(() => Promise.resolve(null)),
  startLocationUpdatesAsync: jest.fn(() => Promise.resolve()),
  stopLocationUpdatesAsync: jest.fn(() => Promise.resolve()),
  hasStartedLocationUpdatesAsync: jest.fn(() => Promise.resolve(false)),
}));

jest.mock("expo-task-manager", () => ({
  defineTask: jest.fn(),
  isTaskDefined: jest.fn(() => true),
}));

jest.mock("expo-document-picker", () => ({
  getDocumentAsync: jest.fn(() => Promise.resolve({ canceled: true, assets: [] })),
}));

describe("the root component", () => {
  it("mounts with the real providers and reaches the sign-in screen", async () => {
    render(<App />);

    // The catalog's Arabic default: auth.title is "الدخول". Finding it means App rendered, the
    // session effect ran and the first screen is the operator sign-in, not a blank/red screen.
    expect(await screen.findByText("الدخول")).toBeTruthy();
    expect(screen.getByPlaceholderText("رقم الهاتف")).toBeTruthy();
  });
});
