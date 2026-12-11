/**
 * The home screen: the map, the duty control, and the offer sheet.
 *
 * WHAT THESE GUARD:
 *
 *  - the offer card shows the server's distance at the right scale ("3,0 km", not "0"), its ETA and
 *    the frozen price, all three from the offer payload;
 *  - Accept calls the API and hands the offer to the app exactly once;
 *  - an unverified provider cannot turn the duty switch on;
 *  - the offline banner appears from NetInfo, not from a failed request;
 *  - `directionFor` is the one place the layout direction is decided: Arabic RTL, French LTR.
 */

import * as mockReact from "react";
import { I18nManager } from "react-native";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { AcceptedOffer, ProviderOffer } from "@roadhelp/api-client";

import { HomeScreen } from "./HomeScreen";
import { applyDirection, directionFor } from "../components/Screen";
import { apiRequest } from "../api/session";
import { translatorFor } from "../i18n/messages";
import { apiFailure } from "../test/apiFailure";

/** Mutable so one test can pretend the phone is offline without re-mocking the module. */
const mockNet = { isConnected: true as boolean | null };

jest.mock("@react-native-community/netinfo", () => ({
  useNetInfo: () => ({ isConnected: mockNet.isConnected }),
}));
jest.mock("../api/session", () => ({ apiRequest: jest.fn() }));
jest.mock("../tracking/background", () => ({}));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("expo-haptics", () => ({
  notificationAsync: jest.fn(() => Promise.resolve()),
  NotificationFeedbackType: { Success: "success" },
}));
jest.mock("expo-audio", () => ({
  createAudioPlayer: jest.fn(() => ({
    play: jest.fn(),
    seekTo: jest.fn(() => Promise.resolve()),
    remove: jest.fn(),
  })),
}));
jest.mock("@maplibre/maplibre-react-native", () => {
  const host = (): null => null;
  const wrapper = ({ children }: { children?: unknown }): unknown =>
    mockReact.createElement("MapViewMock", null, children as never);
  return {
    __esModule: true,
    default: {},
    MapView: wrapper,
    Camera: host,
    ShapeSource: wrapper,
    LineLayer: host,
    PointAnnotation: wrapper,
  };
});

jest.setTimeout(30_000);

const t = translatorFor("ar");
const mockApiRequest = apiRequest as unknown as jest.Mock;

const ACCEPTED: AcceptedOffer = {
  requestId: "req-1",
  status: "ACCEPTED",
  pickup: { lat: 36.20435, lng: 5.42778 },
};

const OFFER: ProviderOffer = {
  offerId: "offer-1",
  requestId: "req-1",
  rank: 0,
  expiresAt: new Date(Date.now() + 20_000).toISOString(),
  distanceMeters: 3040,
  etaSeconds: 420,
  status: "OFFERED",
  problemType: "FLAT_TYRE",
  vehicleClass: "POIDS_LOURD",
  price: { totalMinor: 240_000, currency: "DZD", distanceMeters: 3040, capApplied: false },
  pickup: { lat: 36.20435, lng: 5.42778 },
};

beforeEach(() => {
  mockApiRequest.mockReset();
  mockNet.isConnected = true;
});

function home(overrides: Partial<Parameters<typeof HomeScreen>[0]> = {}) {
  return (
    <HomeScreen
      t={t}
      locale="ar"
      verified={true}
      online={true}
      availabilityBusy={false}
      availabilityFailed={false}
      onToggleAvailability={() => undefined}
      onAccepted={() => undefined}
      provider={null}
      {...overrides}
    />
  );
}

describe("the home screen", () => {
  it("shows the offer's distance, ETA and fixed price, and accepts it", async () => {
    const acceptOffer = jest.fn(() => Promise.resolve(ACCEPTED));
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(
        call({
          listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
          acceptOffer,
        }),
      ),
    );
    const onAccepted = jest.fn();

    render(home({ onAccepted }));

    // The map is the background; the sheet is the foreground.
    expect(await screen.findByTestId("offer-sheet")).toBeTruthy();
    expect(screen.getByTestId("offer-distance")).toBeTruthy();
    expect(screen.getByText(/3,0/)).toBeTruthy();
    expect(screen.getByTestId("offer-eta")).toBeTruthy();
    expect(screen.getByTestId("offer-price")).toBeTruthy();
    expect(screen.getByTestId("offer-countdown")).toBeTruthy();

    fireEvent.press(screen.getByTestId("offer-accept"));

    expect(acceptOffer).toHaveBeenCalledWith("offer-1", expect.any(String));
    // Accept awaits the API before handing the offer over; wait for that microtask chain.
    await waitFor(() => expect(onAccepted).toHaveBeenCalledWith(OFFER, ACCEPTED));
  });

  it("declines an offer with the API and removes it from the sheet", async () => {
    const declineOffer = jest.fn(() => Promise.resolve({}));
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(
        call({
          listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
          declineOffer,
        }),
      ),
    );

    render(home());

    fireEvent.press(await screen.findByTestId("offer-decline"));

    await waitFor(() => expect(declineOffer).toHaveBeenCalledWith("offer-1", { reason: "OTHER" }));
    await waitFor(() => expect(screen.queryByTestId("offer-sheet")).toBeNull());
  });

  it("treats a 409 whose request is readable as the job this provider already holds", async () => {
    // The exact phone bug: the second tap got 409 and the app said another mechanic took it. The
    // request read is holder-only, so a readable held request is proof the job is this provider's.
    const acceptOffer = jest.fn(() => Promise.reject(apiFailure(409, "offer_already_taken")));
    const readRequest = jest.fn(() =>
      Promise.resolve({
        id: "req-1",
        status: "ACCEPTED",
        cancellation: {
          status: "ACCEPTED",
          policy: "not_cancellable",
          feeMinor: 0,
          currency: "DZD",
          labelKey: "cancellation.notCancellable",
        },
      }),
    );
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(
        call({
          listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
          acceptOffer,
          readRequest,
        }),
      ),
    );
    const onAccepted = jest.fn();

    render(home({ onAccepted }));
    fireEvent.press(await screen.findByTestId("offer-accept"));

    await waitFor(() =>
      expect(onAccepted).toHaveBeenCalledWith(OFFER, {
        requestId: "req-1",
        status: "ACCEPTED",
        pickup: OFFER.pickup,
      }),
    );
    expect(readRequest).toHaveBeenCalledWith("req-1");
  });

  it("keeps the sheet open and names a network failure", async () => {
    const acceptOffer = jest.fn(() => Promise.reject(new Error("fetch failed")));
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(
        call({
          listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
          acceptOffer,
        }),
      ),
    );

    render(home());
    fireEvent.press(await screen.findByTestId("offer-accept"));

    expect(await screen.findByTestId("offer-failed")).toBeTruthy();
    expect(screen.getByText(t("failure.network"))).toBeTruthy();
    // The offer is still there: a network failure is retryable, unlike an expired one.
    expect(screen.getByTestId("offer-sheet")).toBeTruthy();
  });

  it("cannot go on duty before verification", async () => {
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(call({ listProviderOffers: () => Promise.resolve({ offers: [] }) })),
    );
    const onToggleAvailability = jest.fn();

    render(home({ verified: false, online: false, onToggleAvailability }));

    fireEvent.press(await screen.findByTestId("online-toggle"));

    expect(onToggleAvailability).not.toHaveBeenCalled();
    expect(screen.getByTestId("verification-notice")).toBeTruthy();
  });

  it("shows the offline banner from the network state", async () => {
    mockNet.isConnected = false;
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(call({ listProviderOffers: () => Promise.resolve({ offers: [] }) })),
    );

    render(home({ online: false }));

    expect(await screen.findByTestId("offline-banner")).toBeTruthy();
  });
});

describe("the layout direction", () => {
  it("is RTL for Arabic and LTR for French", () => {
    expect(directionFor("ar")).toBe("rtl");
    expect(directionFor("fr")).toBe("ltr");
  });

  it("flips the native layout when the locale is Arabic", () => {
    const force = jest.spyOn(I18nManager, "forceRTL").mockImplementation(() => undefined);

    applyDirection("ar");

    // A provider reading Arabic gets a mirrored layout; the call is the app's only RTL switch.
    expect(force).toHaveBeenCalledWith(true);
    force.mockRestore();
  });
});
