/**
 * The flow the owner's phone broke: offer -> accept -> job screen -> every state -> completion.
 *
 * WHY A FLOW TEST AND NOT TWO SCREEN TESTS: the defect was in the SEAM. HomeScreen accepted, the app
 * set a job without a status, and ActiveJobScreen never mounted. Neither screen's own test could see
 * that. This test renders Home, accepts, takes the answer the app would navigate with, then renders
 * the job screen and walks the state machine's four steps to DONE.
 */

import * as mockReact from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import type { AcceptedOffer, ProviderOffer, RequestDetail } from "@roadhelp/api-client";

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
  pickup: { lat: 36.20435, lng: 5.42778 },
  destination: null,
};

const ACCEPTED: AcceptedOffer = {
  requestId: "req-1",
  status: "ACCEPTED",
  pickup: OFFER.pickup,
  destination: null,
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

describe("offer -> accept -> job -> done", () => {
  it("navigates with the accept answer and walks every state button to completion", async () => {
    // ---- offer ----
    let acceptedByApp: { offer: ProviderOffer; accepted: AcceptedOffer } | null = null;
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve().then(() =>
        call({
          listProviderOffers: () => Promise.resolve({ offers: [OFFER] }),
          acceptOffer: () => Promise.resolve(ACCEPTED),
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

    fireEvent.press(await screen.findByTestId("offer-accept"));
    await waitFor(() => expect(acceptedByApp).not.toBeNull());
    expect(acceptedByApp).toMatchObject({ accepted: ACCEPTED, offer: { requestId: "req-1" } });
    home.unmount();

    // ---- job: the status is the accept answer's, then the server's re-reads ----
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
        pickup={OFFER.pickup}
        destination={null}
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
    expect(screen.getByText(t("job.next.DONE"))).toBeTruthy();

    // LOADING -> DONE, and the job leaves the screen
    fireEvent.press(screen.getByTestId("job-advance"));
    await waitFor(() =>
      expect(updateProviderJobStatus).toHaveBeenCalledWith("req-1", { status: "DONE" }),
    );
    await waitFor(() => expect(onFinished).toHaveBeenCalled());
  });
});
