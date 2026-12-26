/**
 * The flow ADR-0017 changed: offer -> answer (waiting) -> customer selection -> job screen -> every
 * state -> completion.
 *
 * WHY A FLOW TEST AND NOT TWO SCREEN TESTS: the dangerous seam is the answer. It used to look like a
 * job; now it must show "waiting for the customer" and navigate only when a SELECTED proposal comes
 * back. Neither screen's own test can see a navigation that fires too early.
 */

import * as mockReact from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import type {
  AcceptedOffer,
  OfferProposalAnswer,
  ProviderOffer,
  ProviderProposal,
  RequestDetail,
} from "@roadhelp/api-client";

import { ActiveJobScreen } from "./ActiveJobScreen";
import { HomeScreen } from "./HomeScreen";
import { apiRequest } from "../api/session";
import { translatorFor } from "../i18n/messages";

jest.mock("@react-native-community/netinfo", () => ({
  useNetInfo: () => ({ isConnected: true }),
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
jest.mock("expo-keep-awake", () => ({ useKeepAwake: () => undefined }));
jest.mock("expo-location", () => ({
  getForegroundPermissionsAsync: jest.fn(() => Promise.resolve({ granted: true })),
  getBackgroundPermissionsAsync: jest.fn(() => Promise.resolve({ granted: true })),
  requestForegroundPermissionsAsync: jest.fn(() => Promise.resolve({ granted: true })),
  requestBackgroundPermissionsAsync: jest.fn(() => Promise.resolve({ granted: true })),
  watchPositionAsync: jest.fn(() => Promise.resolve({ remove: jest.fn() })),
  LocationAccuracy: { High: 3 },
}));
jest.mock("expo-speech", () => ({
  speak: jest.fn(),
  stop: jest.fn(() => Promise.resolve()),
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
jest.mock("react-native-svg", () => {
  const host = (): null => null;
  return { __esModule: true, default: host, Circle: host };
});

jest.setTimeout(30_000);

const t = translatorFor("ar");
const mockApiRequest = apiRequest as unknown as jest.Mock;

const OFFER: ProviderOffer = {
  offerId: "offer-1",
  requestId: "req-1",
  rank: 0,
  expiresAt: new Date(Date.now() + 20_000).toISOString(),
  distanceMeters: 3040,
  etaSeconds: 420,
  status: "OFFERED",
  problemType: "ACCIDENT",
  vehicleClass: "POIDS_LOURD",
  price: { totalMinor: 218430, currency: "DZD", distanceMeters: 2181, capApplied: false },
  referencePriceMinor: 218430,
  range: {
    minMinor: 100,
    maxMinor: 1000000000,
    minDzd: 1,
    maxDzd: 10000000,
    serviceType: "TOW_TO_DESTINATION",
    enforced: false,
  },
  unusualPriceAboveMinor: 655290,
  proposal: null,
  marketAverage: null,
  pickup: { lat: 36.20435, lng: 5.42778 },
  destination: null,
};

/** The answer: submitted, waiting for the customer — NOT a job. */
const ANSWER: OfferProposalAnswer = {
  offerId: "offer-1",
  requestId: "req-1",
  proposal: {
    proposalId: "proposal-1",
    priceMinor: 250_000,
    priceSource: "PROPOSAL",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  },
  waiting: true,
  selected: false,
  result: null,
};

/** The customer's selection: exact points and a held request. */
const SELECTED: ProviderProposal = {
  proposalId: "proposal-1",
  offerId: "offer-1",
  requestId: "req-1",
  priceMinor: 250_000,
  priceSource: "PROPOSAL",
  status: "SELECTED",
  createdAt: new Date().toISOString(),
  expiresAt: ANSWER.proposal.expiresAt,
  requestStatus: "ACCEPTED",
  pickup: { lat: 36.20435, lng: 5.42778 },
  destination: { lat: 36.19001, lng: 5.41002 },
};

const ACCEPTED: AcceptedOffer = {
  requestId: "req-1",
  status: "ACCEPTED",
  pickup: SELECTED.pickup,
  destination: SELECTED.destination,
};

const PROVIDER = { lat: 36.19, lng: 5.41 };

function detail(status: RequestDetail["status"]): RequestDetail {
  return {
    id: "req-1",
    status,
    price: OFFER.price,
    cancellation: {
      status,
      policy: "not_cancellable",
      feeMinor: 0,
      currency: "DZD",
      labelKey: "cancellation.notCancellable",
    },
  };
}

describe("offer -> propose -> customer selection -> job -> done", () => {
  it("waits after the answer, navigates on the selection, and walks every state to completion", async () => {
    // ---- offer: answer the reference price ----
    let acceptedByApp: { offer: ProviderOffer; accepted: AcceptedOffer } | null = null;
    let proposalReads = 0;
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve().then(() =>
        call({
          listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
          // The first read is the mount poll (no selection yet). The read after the answer is the
          // customer's choice, which is what opens the job screen.
          listProviderProposals: () => {
            proposalReads += 1;
            return Promise.resolve({
              proposals: proposalReads === 1 ? [] : [SELECTED],
            });
          },
          providerAcceptReference: () => Promise.resolve(ANSWER),
        }),
      ),
    );

    const home = render(
      <HomeScreen
        t={t}
        locale="ar"
        verified={true}
        online={true}
        onOpenAccount={() => undefined}
        provider={PROVIDER}
        onAccepted={(offer, accepted) => {
          acceptedByApp = { offer, accepted };
        }}
      />,
    );

    fireEvent.press(await screen.findByTestId("offer-accept-reference"));
    // The answer is not a job: the sheet becomes the waiting card first.
    expect(await screen.findByTestId("offer-waiting")).toBeTruthy();
    await waitFor(() => expect(acceptedByApp).not.toBeNull());
    expect(acceptedByApp).toMatchObject({
      accepted: ACCEPTED,
      offer: {
        requestId: "req-1",
        status: "ACCEPTED",
        // The agreed proposal price, not the reference snapshot.
        price: { totalMinor: 250_000, currency: "DZD" },
        pickup: SELECTED.pickup,
        destination: SELECTED.destination,
      },
    });
    home.unmount();

    // ---- job: the status is the selection's, then the server's re-reads ----
    let current: RequestDetail["status"] = ACCEPTED.status;
    const updateProviderJobStatus = jest.fn(
      (_id: string, body: { readonly status: RequestDetail["status"] }) => {
        current = body.status;
        return Promise.resolve({});
      },
    );
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve().then(() =>
        call({
          readRequest: () => Promise.resolve(detail(current)),
          updateProviderJobStatus,
        }),
      ),
    );

    const onFinished = jest.fn();
    render(
      <ActiveJobScreen
        t={t}
        locale="ar"
        providerClass="TOW_TRUCK"
        requestId="req-1"
        pickup={SELECTED.pickup}
        destination={SELECTED.destination}
        provider={PROVIDER}
        onStatusChange={() => undefined}
        onFinished={onFinished}
      />,
    );

    expect(await screen.findByTestId("job-status")).toBeTruthy();
    expect(
      within(screen.getByTestId("job-status")).getByText(t("job.status.ACCEPTED")),
    ).toBeTruthy();

    // ACCEPTED -> EN_ROUTE
    fireEvent.press(screen.getByTestId("job-advance"));
    await waitFor(() =>
      expect(updateProviderJobStatus).toHaveBeenCalledWith("req-1", { status: "EN_ROUTE" }),
    );
    await waitFor(() =>
      expect(
        within(screen.getByTestId("job-status")).getByText(t("job.status.EN_ROUTE")),
      ).toBeTruthy(),
    );

    // EN_ROUTE -> ARRIVED
    fireEvent.press(screen.getByTestId("job-advance"));
    await waitFor(() =>
      expect(updateProviderJobStatus).toHaveBeenCalledWith("req-1", { status: "ARRIVED" }),
    );
    await waitFor(() =>
      expect(
        within(screen.getByTestId("job-status")).getByText(t("job.status.ARRIVED")),
      ).toBeTruthy(),
    );

    // ARRIVED -> LOADING for a tow truck (the class decides this, not the problem type)
    fireEvent.press(screen.getByTestId("job-advance"));
    await waitFor(() =>
      expect(updateProviderJobStatus).toHaveBeenCalledWith("req-1", { status: "LOADING" }),
    );
    await waitFor(() =>
      expect(
        within(screen.getByTestId("job-status")).getByText(t("job.status.LOADING")),
      ).toBeTruthy(),
    );
    expect(within(screen.getByTestId("job-advance")).getByText(t("job.next.DONE"))).toBeTruthy();

    // LOADING -> DONE, and the job leaves the screen
    fireEvent.press(screen.getByTestId("job-advance"));
    await waitFor(() =>
      expect(updateProviderJobStatus).toHaveBeenCalledWith("req-1", { status: "DONE" }),
    );
    await waitFor(() => expect(onFinished).toHaveBeenCalled());
  });
});
