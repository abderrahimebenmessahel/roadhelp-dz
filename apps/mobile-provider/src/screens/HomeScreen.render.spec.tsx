/**
 * The status screen: the map, the sheet, the real numbers, and the one power control's surroundings.
 *
 * WHAT THESE GUARD:
 *
 *  - today's earnings and BOTH rates come from `/providers/me/dashboard`; a rate below the sample floor
 *    is "—", never a made-up zero;
 *  - notifications are derived by the server and listed from that same answer, with a badge count;
 *  - the offer sheet shows the APPROACH and the TRIP separately, each with its own distance, the
 *    reference price and its breakdown, the allowed proposal band and the market guidance;
 *  - an answer (reference or proposal) reaches the WAITING card and never navigates; only a SELECTED
 *    proposal opens the job, with the proposal list's exact points;
 *  - a proposal that becomes CANCELLED/EXPIRED/WITHDRAWN says so and its waiting card is removed;
 *  - a price outside the band or with decimals is blocked before any request;
 *  - a 409 whose offer is gone clears the sheet, and a network failure keeps it open;
 *  - the permissions card appears only when a location permission is actually missing, and its button
 *    asks the OS;
 *  - the offline banner comes from NetInfo, not from a failed request.
 */

import * as mockReact from "react";
import { I18nManager } from "react-native";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import type {
  OfferProposalAnswer,
  OfferRoute,
  ProviderDashboard,
  ProviderOffer,
  ProviderProposal,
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

const ACCEPTED_AT = (): string => new Date(Date.now() + 60_000).toISOString();

/** What both answer routes return: submitted, waiting for the customer. */
const ANSWER: OfferProposalAnswer = {
  offerId: "offer-1",
  requestId: "req-1",
  proposal: {
    proposalId: "proposal-1",
    priceMinor: 250_000,
    priceSource: "PROPOSAL",
    expiresAt: ACCEPTED_AT(),
  },
  waiting: true,
  selected: false,
  result: null,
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
  referencePriceMinor: 218_430,
  range: {
    minMinor: 100,
    maxMinor: 1_000_000_000,
    minDzd: 1,
    maxDzd: 10_000_000,
    serviceType: "TYRE_CHANGE",
    enforced: false,
  },
  unusualPriceAboveMinor: 655_290,
  proposal: null,
  marketAverage: {
    published: true,
    meanTotalMinor: 240_000,
    medianTotalMinor: 235_000,
    meanPerKmMinor: 10_000,
    medianPerKmMinor: 9_500,
  },
  pickup: { lat: 36.20435, lng: 5.42778 },
  destination: { lat: 36.19, lng: 5.41 },
};

/** The proposal the provider answered, as `/providers/me/proposals` reports it before selection. */
const ACTIVE_PROPOSAL: ProviderProposal = {
  proposalId: "proposal-1",
  offerId: "offer-1",
  requestId: "req-1",
  priceMinor: 250_000,
  priceSource: "PROPOSAL",
  status: "ACTIVE",
  createdAt: new Date().toISOString(),
  expiresAt: ACCEPTED_AT(),
  requestStatus: "OFFERED",
  pickup: OFFER.pickup,
  destination: OFFER.destination,
};

/** The same proposal once the customer chose it: exact points and a held request. */
const SELECTED_PROPOSAL: ProviderProposal = {
  ...ACTIVE_PROPOSAL,
  status: "SELECTED",
  requestStatus: "ACCEPTED",
  pickup: { lat: 36.20435, lng: 5.42778 },
  destination: { lat: 36.19001, lng: 5.41002 },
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
        listProviderProposals: () => Promise.resolve({ proposals: [] }),
        readOfferRoute: () => Promise.resolve(ROUTE),
        providerAcceptReference: () => Promise.resolve(ANSWER),
        providerProposePrice: () => Promise.resolve(ANSWER),
        providerWithdrawProposal: () =>
          Promise.resolve({ offerId: "offer-1", status: "WITHDRAWN" }),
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
  it("shows the reference price, free-pricing guidance, the breakdown and the market guidance", async () => {
    mockApi({ listProviderOffers: () => Promise.resolve({ offers: [OFFER] }) });

    render(home());

    expect(await screen.findByTestId("offer-sheet")).toBeTruthy();
    // The two distances, each at the right scale: 3,1 km to the customer, 3,0 km of trip.
    expect(within(screen.getByTestId("offer-approach-leg")).getByText(/3,1/)).toBeTruthy();
    expect(within(screen.getByTestId("offer-trip-leg")).getByText(/3,0/)).toBeTruthy();
    // The platform's reference price, and the default open range with its guidance.
    expect(within(screen.getByTestId("offer-reference-price")).getByText(/2 184/)).toBeTruthy();
    expect(within(screen.getByTestId("offer-breakdown")).getByText(/300/)).toBeTruthy();
    expect(screen.getByTestId("offer-free-pricing")).toBeTruthy();
    expect(screen.queryByTestId("offer-range")).toBeNull();
    // The aggregate guidance, labelled as such — never another provider's individual price.
    expect(screen.getByText(t("offers.marketAverage"))).toBeTruthy();
    expect(within(screen.getByTestId("offer-market")).getByText(/2 400/)).toBeTruthy();
    expect(screen.getByTestId("offer-market-per-km")).toBeTruthy();
    expect(screen.getByTestId("offer-countdown")).toBeTruthy();
    // The input starts at the reference, as whole dinars.
    expect(screen.getByDisplayValue("2184")).toBeTruthy();
  });

  it("shows the configured band when an administrator explicitly enabled it", async () => {
    const banded: ProviderOffer = {
      ...OFFER,
      range: {
        ...OFFER.range,
        enforced: true,
        minDzd: 1748,
        maxDzd: 3276,
      },
    };
    mockApi({ listProviderOffers: () => Promise.resolve({ offers: [banded] }) });

    render(home());

    expect(await screen.findByTestId("offer-sheet")).toBeTruthy();
    expect(within(screen.getByTestId("offer-range")).getByText(/1 748/)).toBeTruthy();
    expect(within(screen.getByTestId("offer-range")).getByText(/3 276/)).toBeTruthy();
    expect(screen.queryByTestId("offer-free-pricing")).toBeNull();
  });

  it("says the market average is unavailable rather than inventing one", async () => {
    const noMarket: ProviderOffer = { ...OFFER, marketAverage: null };
    mockApi({ listProviderOffers: () => Promise.resolve({ offers: [noMarket] }) });

    render(home());

    expect(await screen.findByTestId("offer-market")).toBeTruthy();
    expect(within(screen.getByTestId("offer-market")).getByText("—")).toBeTruthy();
  });

  it("accepts the reference price and becomes the waiting card without navigating", async () => {
    const providerAcceptReference = jest.fn(() => Promise.resolve(ANSWER));
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
      providerAcceptReference,
    });
    const onAccepted = jest.fn();

    render(home({ onAccepted }));

    fireEvent.press(await screen.findByTestId("offer-accept-reference"));

    expect(providerAcceptReference).toHaveBeenCalledWith("offer-1");
    expect(await screen.findByTestId("offer-waiting")).toBeTruthy();
    expect(screen.getByText(t("offers.waitingTitle"))).toBeTruthy();
    expect(within(screen.getByTestId("offer-proposed-price")).getByText(/2 500/)).toBeTruthy();
    expect(screen.getByTestId("offer-withdraw")).toBeTruthy();
    // An answer is not a job: no navigation until the customer selects this proposal.
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it("sends the exact whole dinars the provider typed", async () => {
    const providerProposePrice = jest.fn(() => Promise.resolve(ANSWER));
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
      providerProposePrice,
    });

    render(home());

    expect(await screen.findByTestId("offer-sheet")).toBeTruthy();
    fireEvent.changeText(screen.getByTestId("offer-price-input"), "2500");
    fireEvent.press(screen.getByTestId("offer-propose"));

    await waitFor(() => expect(providerProposePrice).toHaveBeenCalledWith("offer-1", 2500));
    expect(await screen.findByTestId("offer-waiting")).toBeTruthy();
  });

  it("allows free price entry and shows the free-pricing note", async () => {
    mockApi({ listProviderOffers: () => Promise.resolve({ offers: [OFFER] }) });

    render(home());

    expect(await screen.findByTestId("offer-free-pricing")).toBeTruthy();
    expect(screen.queryByTestId("offer-range")).toBeNull();
    expect(screen.getByText(t("offers.freePriceNote"))).toBeTruthy();
  });

  it("blocks a price above the technical ceiling before any request", async () => {
    const providerProposePrice = jest.fn(() => Promise.resolve(ANSWER));
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
      providerProposePrice,
    });

    render(home());

    expect(await screen.findByTestId("offer-sheet")).toBeTruthy();
    fireEvent.changeText(screen.getByTestId("offer-price-input"), "10000001");

    expect(await screen.findByTestId("offer-price-error")).toBeTruthy();
    expect(screen.getByText(t("offers.priceAboveRange"))).toBeTruthy();
    fireEvent.press(screen.getByTestId("offer-propose"));
    expect(providerProposePrice).not.toHaveBeenCalled();
    expect(screen.queryByTestId("offer-waiting")).toBeNull();
  });

  it("asks for confirmation above the unusual threshold, and sends only on the second tap", async () => {
    const providerProposePrice = jest.fn(() => Promise.resolve(ANSWER));
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
      providerProposePrice,
    });

    render(home());

    expect(await screen.findByTestId("offer-sheet")).toBeTruthy();
    fireEvent.changeText(screen.getByTestId("offer-price-input"), "7000");

    expect(await screen.findByTestId("offer-unusual-warning")).toBeTruthy();
    expect(screen.getByText(t("offers.unusualPriceWarning"))).toBeTruthy();
    fireEvent.press(screen.getByTestId("offer-propose"));
    expect(providerProposePrice).not.toHaveBeenCalled();

    expect(screen.getByText(t("offers.confirmUnusual"))).toBeTruthy();
    fireEvent.press(screen.getByTestId("offer-propose"));
    await waitFor(() => expect(providerProposePrice).toHaveBeenCalledWith("offer-1", 7000));
  });

  it("rejects a decimal price instead of truncating it", async () => {
    const providerProposePrice = jest.fn(() => Promise.resolve(ANSWER));
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
      providerProposePrice,
    });

    render(home());

    fireEvent.changeText(await screen.findByTestId("offer-price-input"), "2500.5");

    expect(await screen.findByTestId("offer-price-error")).toBeTruthy();
    expect(screen.getByText(t("offers.priceInvalid"))).toBeTruthy();
    fireEvent.press(screen.getByTestId("offer-propose"));
    expect(providerProposePrice).not.toHaveBeenCalled();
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

  it("says an offer taken in another tab is gone, and clears the sheet", async () => {
    const providerAcceptReference = jest.fn(() =>
      Promise.reject(apiFailure(409, "offer_already_taken")),
    );
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
      providerAcceptReference,
    });

    render(home());
    fireEvent.press(await screen.findByTestId("offer-accept-reference"));

    await waitFor(() => expect(screen.queryByTestId("offer-sheet")).toBeNull());
    expect(await screen.findByTestId("offer-lost")).toBeTruthy();
    expect(screen.getByText(t("offers.taken"))).toBeTruthy();
  });

  it("keeps the sheet open and names a network failure", async () => {
    const providerAcceptReference = jest.fn(() => Promise.reject(new Error("fetch failed")));
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
      providerAcceptReference,
    });

    render(home());
    fireEvent.press(await screen.findByTestId("offer-accept-reference"));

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
    expect(screen.getByTestId("offer-accept-reference")).toBeTruthy();
    expect(screen.getByTestId("offer-propose")).toBeTruthy();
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
    expect(screen.getByTestId("offer-accept-reference")).toBeTruthy();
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
    expect(screen.getByTestId("offer-reference-price")).toBeTruthy();
  });

  it("keeps both answers available when the route preview fails", async () => {
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
      readOfferRoute: () => Promise.reject(new Error("routing down")),
    });

    render(home());

    expect(await screen.findByTestId("offer-route-unavailable")).toBeTruthy();
    expect(screen.getByTestId("offer-accept-reference")).toBeTruthy();
    expect(screen.getByTestId("offer-propose")).toBeTruthy();
    expect(screen.getByTestId("offer-decline")).toBeTruthy();
  });
});

describe("the customer's choice", () => {
  it("opens the job when the customer selects this proposal", async () => {
    const proposed: ProviderOffer = {
      ...OFFER,
      status: "PROPOSED",
      expiresAt: ANSWER.proposal.expiresAt,
      proposal: ANSWER.proposal,
    };
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [proposed] }),
      listProviderProposals: () => Promise.resolve({ proposals: [SELECTED_PROPOSAL] }),
    });
    const onAccepted = jest.fn();

    render(home({ onAccepted }));

    // The proposal list's EXACT pickup, not the coarsened one the offer carried.
    await waitFor(() =>
      expect(onAccepted).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "ACCEPTED",
          price: {
            totalMinor: 250_000,
            currency: "DZD",
            distanceMeters: OFFER.price.distanceMeters,
            capApplied: OFFER.price.capApplied,
          },
          pickup: { lat: 36.20435, lng: 5.42778 },
          destination: { lat: 36.19001, lng: 5.41002 },
        }),
        {
          requestId: "req-1",
          status: "ACCEPTED",
          pickup: { lat: 36.20435, lng: 5.42778 },
          destination: { lat: 36.19001, lng: 5.41002 },
        },
      ),
    );
  });

  it("shows a proposal loaded as waiting, and withdraws it on request", async () => {
    const proposed: ProviderOffer = {
      ...OFFER,
      status: "PROPOSED",
      expiresAt: ANSWER.proposal.expiresAt,
      proposal: ANSWER.proposal,
    };
    const providerWithdrawProposal = jest.fn(() =>
      Promise.resolve({ offerId: "offer-1", status: "WITHDRAWN" }),
    );
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [proposed] }),
      providerWithdrawProposal,
    });

    render(home());

    expect(await screen.findByTestId("offer-waiting")).toBeTruthy();
    fireEvent.press(screen.getByTestId("offer-withdraw"));

    await waitFor(() => expect(providerWithdrawProposal).toHaveBeenCalledWith("offer-1"));
    await waitFor(() => expect(screen.queryByTestId("offer-sheet")).toBeNull());
    expect(screen.getByText(t("offers.result.withdrawn"))).toBeTruthy();
  });

  it("says the customer chose another driver, and removes the waiting card", async () => {
    let reads = 0;
    const listProviderProposals = jest.fn(() => {
      reads += 1;
      return Promise.resolve({
        proposals:
          reads === 1 ? [ACTIVE_PROPOSAL] : [{ ...ACTIVE_PROPOSAL, status: "CANCELLED" as const }],
      });
    });
    mockApi({
      listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
      listProviderProposals,
    });

    render(home());

    fireEvent.press(await screen.findByTestId("offer-accept-reference"));

    expect(await screen.findByTestId("proposal-result")).toBeTruthy();
    expect(screen.getByText(t("offers.result.cancelled"))).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId("offer-sheet")).toBeNull());
    expect(listProviderProposals).toHaveBeenCalledTimes(2);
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
