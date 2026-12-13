/**
 * The status screen: the map, the sheet, the real numbers, and the one power control's surroundings.
 *
 * WHAT THESE GUARD:
 *
 *  - today's earnings and BOTH rates come from `/providers/me/dashboard`; a rate below the sample floor
 *    is "—", never a made-up zero;
 *  - notifications are derived by the server and listed from that same answer, with a badge count;
 *  - the offer sheet shows the APPROACH and the TRIP separately, each with its own distance, and the
 *    frozen price with its breakdown — the price-audit finding made visible;
 *  - Accept calls the API once with an idempotency key and hands the offer over exactly once;
 *  - a 409 whose request is readable is the job this provider already holds, never "another took it";
 *  - the permissions card appears only when a location permission is actually missing, and its button
 *    asks the OS;
 *  - the offline banner comes from NetInfo, not from a failed request.
 */

import * as mockReact from "react";
import { I18nManager } from "react-native";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import type {
  AcceptedOffer,
  OfferRoute,
  ProviderDashboard,
  ProviderOffer,
} from "@roadhelp/api-client";

import { HomeScreen } from "./HomeScreen";
import { applyDirection, directionFor } from "../components/Screen";
import { apiRequest } from "../api/session";
import { translatorFor } from "../i18n/messages";
import { apiFailure } from "../test/apiFailure";

/** Mutable so one test can pretend the phone is offline or a permission was refused. */
const mockNet = { isConnected: true as boolean | null };
const mockPermissions = { foreground: true, background: true };

jest.mock("@react-native-community/netinfo", () => ({
  useNetInfo: () => ({ isConnected: mockNet.isConnected }),
}));
jest.mock("expo-location", () => ({
  getForegroundPermissionsAsync: jest.fn(() =>
    Promise.resolve({ granted: mockPermissions.foreground }),
  ),
  getBackgroundPermissionsAsync: jest.fn(() =>
    Promise.resolve({ granted: mockPermissions.background }),
  ),
  requestForegroundPermissionsAsync: jest.fn(() =>
    Promise.resolve({ granted: mockPermissions.foreground }),
  ),
  requestBackgroundPermissionsAsync: jest.fn(() =>
    Promise.resolve({ granted: mockPermissions.background }),
  ),
  watchPositionAsync: jest.fn(() => Promise.resolve({ remove: jest.fn() })),
  LocationAccuracy: { High: 3 },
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
const location: { requestForegroundPermissionsAsync: jest.Mock } =
  jest.requireMock("expo-location");

const ACCEPTED: AcceptedOffer = {
  requestId: "req-1",
  status: "ACCEPTED",
  pickup: { lat: 36.20435, lng: 5.42778 },
  destination: null,
};

const OFFER: ProviderOffer = {
  offerId: "offer-1",
  requestId: "req-1",
  rank: 0,
  expiresAt: new Date(Date.now() + 20_000).toISOString(),
  distanceMeters: 3102,
  etaSeconds: 480,
  status: "OFFERED",
  problemType: "FLAT_TYRE",
  vehicleClass: "POIDS_LOURD",
  price: {
    totalMinor: 218_430,
    currency: "DZD",
    distanceMeters: 3040,
    capApplied: false,
    breakdown: {
      baseFareMinor: 30_000,
      distanceFareMinor: 188_430,
      billableKm: 3,
      vehicleMultiplierBp: 10_000,
      subtotalMinor: 218_430,
      surcharges: [],
      minFareApplied: false,
      tariffVersion: 2,
    },
  },
  pickup: { lat: 36.20435, lng: 5.42778 },
  destination: { lat: 36.19, lng: 5.41 },
};

const ROUTE: OfferRoute = {
  offerId: "offer-1",
  coarsened: true,
  pickup: OFFER.pickup,
  destination: OFFER.destination,
  legs: {
    toPickup: {
      distanceMeters: 3102,
      durationSeconds: 480,
      geometry: [
        [5.42778, 36.20435],
        [5.42, 36.2],
      ],
      steps: [],
    },
    toDestination: {
      distanceMeters: 2902,
      durationSeconds: 600,
      geometry: [
        [5.42778, 36.20435],
        [5.41, 36.19],
      ],
      steps: [],
    },
  },
  price: OFFER.price,
  expiresAt: OFFER.expiresAt,
};

const DASHBOARD: ProviderDashboard = {
  today: { totalMinor: 1_234_500, currency: "DZD", jobs: 3 },
  acceptance: { rate: 0.8, matched: 8, total: 10 },
  cancellation: { rate: null, matched: 0, total: 2 },
  window: 100,
  minSample: 5,
  notifications: [
    {
      id: "offer:offer-9",
      kind: "OPEN_OFFER",
      createdAt: new Date().toISOString(),
      params: { offerId: "offer-9" },
    },
  ],
};

/** Every call Home can make, with the dashboard/offers defaults each test overrides. */
function mockApi(overrides: Record<string, unknown> = {}): void {
  mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
    Promise.resolve(
      call({
        readProviderDashboard: () => Promise.resolve(DASHBOARD),
        listProviderOffers: () => Promise.resolve({ offers: [] }),
        readOfferRoute: () => Promise.resolve(ROUTE),
        ...overrides,
      }),
    ),
  );
}

beforeEach(() => {
  mockApiRequest.mockReset();
  mockNet.isConnected = true;
  mockPermissions.foreground = true;
  mockPermissions.background = true;
});

function home(overrides: Partial<Parameters<typeof HomeScreen>[0]> = {}) {
  return (
    <HomeScreen
      t={t}
      locale="ar"
      verified={true}
      online={true}
      onAccepted={() => undefined}
      onOpenAccount={() => undefined}
      provider={null}
      {...overrides}
    />
  );
}

describe("the status screen's real numbers", () => {
  it("shows today's earnings, both rates, and the server's notification count", async () => {
    mockApi();

    render(home());

    expect(await screen.findByText(/12 345/)).toBeTruthy();
    expect(await screen.findByText(/80/)).toBeTruthy();
    // Below the sample floor the API returns null and the card says so; it never prints 0 %.
    expect(within(screen.getByTestId("cancellation-rate")).getByText("—")).toBeTruthy();

    fireEvent.press(screen.getByTestId("open-notifications"));
    expect(await screen.findByTestId("notifications-list")).toBeTruthy();
    expect(screen.getByText(t("notifications.OPEN_OFFER"))).toBeTruthy();
  });

  it("renders the rates as unavailable while the dashboard is loading", () => {
    mockApiRequest.mockImplementation(() => new Promise(() => undefined));

    render(home());

    expect(within(screen.getByTestId("acceptance-rate")).getByText("—")).toBeTruthy();
    expect(within(screen.getByTestId("today-earnings")).getByText("—")).toBeTruthy();
  });
});

describe("an incoming offer", () => {
  it("shows the approach and the trip separately, the frozen breakdown, and accepts once", async () => {
    const acceptOffer = jest.fn(() => Promise.resolve(ACCEPTED));
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
      acceptOffer,
    });
    const onAccepted = jest.fn();

    render(home({ onAccepted }));

    expect(await screen.findByTestId("offer-sheet")).toBeTruthy();
    // The two distances, each at the right scale: 3,1 km to the customer, 3,0 km of trip.
    expect(within(screen.getByTestId("offer-approach-leg")).getByText(/3,1/)).toBeTruthy();
    expect(within(screen.getByTestId("offer-trip-leg")).getByText(/3,0/)).toBeTruthy();
    expect(within(screen.getByTestId("offer-price")).getByText(/2 184/)).toBeTruthy();
    expect(within(screen.getByTestId("offer-breakdown")).getByText(/300/)).toBeTruthy();
    expect(screen.getByTestId("offer-countdown")).toBeTruthy();

    fireEvent.press(screen.getByTestId("offer-accept"));

    expect(acceptOffer).toHaveBeenCalledWith("offer-1", expect.any(String));
    await waitFor(() => expect(onAccepted).toHaveBeenCalledWith(OFFER, ACCEPTED));
  });

  it("explains the vehicle multiplier when it changes the total", async () => {
    const tow: ProviderOffer = {
      ...OFFER,
      price: {
        ...OFFER.price,
        breakdown: {
          ...OFFER.price.breakdown!,
          vehicleMultiplierBp: 18_000,
          subtotalMinor: 218_430,
        },
      },
    };
    mockApi({ listProviderOffers: () => Promise.resolve({ offers: [tow] }) });

    render(home());

    expect(await screen.findByTestId("offer-breakdown")).toBeTruthy();
    expect(screen.getByText(/1,8/)).toBeTruthy();
  });

  it("declines an offer with the API and removes it from the sheet", async () => {
    const declineOffer = jest.fn(() => Promise.resolve({}));
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
      declineOffer,
    });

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
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
      acceptOffer,
      readRequest,
    });
    const onAccepted = jest.fn();

    render(home({ onAccepted }));
    fireEvent.press(await screen.findByTestId("offer-accept"));

    await waitFor(() =>
      expect(onAccepted).toHaveBeenCalledWith(OFFER, {
        requestId: "req-1",
        status: "ACCEPTED",
        pickup: OFFER.pickup,
        destination: OFFER.destination,
      }),
    );
    expect(readRequest).toHaveBeenCalledWith("req-1");
  });

  it("keeps the sheet open and names a network failure", async () => {
    const acceptOffer = jest.fn(() => Promise.reject(new Error("fetch failed")));
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
      acceptOffer,
    });

    render(home());
    fireEvent.press(await screen.findByTestId("offer-accept"));

    expect(await screen.findByTestId("offer-failed")).toBeTruthy();
    expect(screen.getByText(t("failure.network"))).toBeTruthy();
    // The offer is still there: a network failure is retryable, unlike an expired one.
    expect(screen.getByTestId("offer-sheet")).toBeTruthy();
  });

  it("keeps the sheet and the offer's own distances when the route body has no legs", async () => {
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
      readOfferRoute: () =>
        Promise.resolve({
          offerId: "offer-1",
          // An older API: no legs, no geometry, no coarsened flag.
          pickup: OFFER.pickup,
          destination: OFFER.destination,
        }),
    });

    render(home());

    expect(await screen.findByTestId("offer-sheet")).toBeTruthy();
    expect(within(screen.getByTestId("offer-approach-leg")).getByText(/3,1/)).toBeTruthy();
    expect(within(screen.getByTestId("offer-trip-leg")).getByText(/3,0/)).toBeTruthy();
    // No route lines, but both answers must remain.
    expect(screen.getByTestId("offer-accept")).toBeTruthy();
    expect(screen.queryByTestId("offer-route-unavailable")).toBeNull();
  });

  it("names a 404 route endpoint instead of crashing the offer card", async () => {
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
      readOfferRoute: () => Promise.reject(apiFailure(404, "not_found")),
    });

    render(home());

    expect(await screen.findByTestId("offer-route-unavailable")).toBeTruthy();
    expect(screen.getByText(t("offers.routeUnavailable"))).toBeTruthy();
    expect(screen.getByTestId("offer-accept")).toBeTruthy();
  });

  it("says the breakdown is unavailable when the frozen price has none", async () => {
    const withoutBreakdown: ProviderOffer = {
      ...OFFER,
      price: { totalMinor: 261_100, currency: "DZD", distanceMeters: 1800, capApplied: false },
    };
    mockApi({ listProviderOffers: () => Promise.resolve({ offers: [withoutBreakdown] }) });

    render(home());

    expect(await screen.findByTestId("offer-breakdown")).toBeTruthy();
    expect(screen.getByText(t("offers.breakdownUnavailable"))).toBeTruthy();
    expect(screen.getByTestId("offer-price")).toBeTruthy();
  });

  it("keeps both answers available when the route preview fails", async () => {
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
      readOfferRoute: () => Promise.reject(new Error("routing down")),
    });

    render(home());

    expect(await screen.findByTestId("offer-route-unavailable")).toBeTruthy();
    expect(screen.getByTestId("offer-accept")).toBeTruthy();
    expect(screen.getByTestId("offer-decline")).toBeTruthy();
  });
});

describe("the permissions card", () => {
  it("appears only when a location permission is missing, and asks the OS", async () => {
    mockPermissions.foreground = false;
    mockApi();

    render(home());

    expect(await screen.findByTestId("permissions-card")).toBeTruthy();
    fireEvent.press(screen.getByTestId("enable-permissions"));
    await waitFor(() => expect(location.requestForegroundPermissionsAsync).toHaveBeenCalled());
  });

  it("is absent when both permissions are granted", async () => {
    mockApi();

    render(home());

    await waitFor(() => expect(screen.queryByTestId("permissions-card")).toBeNull());
  });
});

describe("the status screen's notices", () => {
  it("says a pending provider may not work, and does not pretend otherwise", async () => {
    mockApi();

    render(home({ verified: false, online: false }));

    expect(await screen.findByTestId("verification-notice")).toBeTruthy();
  });

  it("shows the offline banner from the network state", async () => {
    mockNet.isConnected = false;
    mockApi();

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
