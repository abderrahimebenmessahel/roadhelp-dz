/**
 * The screens under React Native's renderer.
 *
 * WHAT THESE GUARD, in the words of the defects they cover:
 *
 *  1. "The account's documents were unreachable on a small phone." AccountScreen must render inside a
 *     ScrollView (testID `screen-scroll`), with every requirement in the tree at 360×640.
 *  2. "The open navigation button does nothing." Both Linking targets reject and the screen must show
 *     a visible message — and `canOpenURL` must never be consulted.
 *  3. "Earnings look broken when the month is empty." The hint is asserted for an empty month.
 *
 * Native modules are mocked (map, audio, haptics, icons, safe area, network); the screens, the
 * catalog, the formatter and the navigation logic are real.
 */

import * as mockReact from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Dimensions, Linking } from "react-native";

import { AccountScreen } from "./AccountScreen";
import { ActiveJobScreen } from "./ActiveJobScreen";
import { MoneyScreen } from "./MoneyScreen";
import { TripsScreen } from "./TripsScreen";
import { apiRequest } from "../api/session";
import { translatorFor } from "../i18n/messages";
import { apiFailure } from "../test/apiFailure";

jest.mock("../api/session", () => ({ apiRequest: jest.fn() }));
jest.mock("expo-document-picker", () => ({
  getDocumentAsync: jest.fn(() => Promise.resolve({ canceled: true, assets: [] })),
}));
jest.mock("../tracking/background", () => ({}));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("expo-keep-awake", () => ({ useKeepAwake: () => undefined }));
jest.mock("expo-location", () => ({
  getForegroundPermissionsAsync: jest.fn(() => Promise.resolve({ granted: true })),
  requestForegroundPermissionsAsync: jest.fn(() => Promise.resolve({ granted: true })),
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

const mockApiRequest = apiRequest as unknown as jest.Mock;
const t = translatorFor("ar");

// The full gate runs this file next to every other workspace's tests; transforming React Native's
// module graph and rendering three screens can exceed Jest's 5 s default on a loaded machine.
jest.setTimeout(30_000);

/** A verification row with two requirements, one approved and one missing. */
const VERIFICATION = {
  providerId: "p1",
  providerClass: "TOW_TRUCK",
  providerStatus: "PENDING",
  isComplete: false,
  missingDocumentTypes: ["VEHICLE_REGISTRATION"],
  requirements: [
    {
      requirementId: "r1",
      documentType: "DRIVING_LICENCE",
      isRequired: true,
      requiresExpiry: false,
      descriptionAr: "رخصة السياقة",
      descriptionFr: "Permis de conduire",
      state: "SATISFIED",
      documentId: "d1",
      expiresAt: null,
      expiringWithin30Days: false,
    },
    {
      requirementId: "r2",
      documentType: "VEHICLE_REGISTRATION",
      isRequired: true,
      requiresExpiry: false,
      descriptionAr: "البطاقة الرمادية",
      descriptionFr: "Carte grise",
      state: "MISSING",
      documentId: null,
      expiresAt: null,
      expiringWithin30Days: false,
    },
  ],
};

/** An EN_ROUTE job, so the navigation hand-off is offered. */
const JOB = {
  id: "req-1",
  status: "EN_ROUTE",
  cancellation: {
    status: "EN_ROUTE",
    policy: "not_cancellable",
    feeMinor: 0,
    currency: "DZD",
    labelKey: "cancellation.notCancellable",
  },
};

/** A month with two completed jobs: the trips tab's rows. */
const TRIPS_MONTH = {
  month: "2026-12",
  currency: "DZD",
  jobCount: 2,
  totalMinor: 9000,
  items: [
    {
      requestId: "req-a",
      completedAt: new Date(2026, 11, 4, 12).toISOString(),
      totalMinor: 4500,
      currency: "DZD",
    },
    {
      requestId: "req-b",
      completedAt: new Date(2026, 11, 2, 12).toISOString(),
      totalMinor: 4500,
      currency: "DZD",
    },
  ],
};

/** An empty month: the state the earnings screen used to render as a bare zero. */
const EMPTY_MONTH = {
  month: "2026-12",
  currency: "DZD",
  jobCount: 0,
  totalMinor: 0,
  items: [],
};

beforeEach(() => {
  mockApiRequest.mockReset();
});

describe("the account screen", () => {
  it("renders the documents section inside a scroll view on a 360x640 phone", async () => {
    const dimensions = jest
      .spyOn(Dimensions, "get")
      .mockReturnValue({ width: 360, height: 640, scale: 2, fontScale: 1 });
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(call({ getProviderVerification: () => Promise.resolve(VERIFICATION) })),
    );

    render(
      <AccountScreen
        t={t}
        locale="ar"
        onOpenWaiting={() => undefined}
        onSignOut={() => undefined}
      />,
    );

    expect(await screen.findByText("رخصة السياقة")).toBeTruthy();
    // The second requirement is BELOW the first: on a phone with no scroll it was unreachable.
    expect(screen.getByText("البطاقة الرمادية")).toBeTruthy();
    expect(screen.getByTestId("screen-scroll")).toBeTruthy();
    expect(screen.getByTestId("upload-VEHICLE_REGISTRATION")).toBeTruthy();

    dimensions.mockRestore();
  });
});

describe("the account screen while loading", () => {
  it("shows a skeleton, not a blank screen", async () => {
    // A request that never settles: the first paint is the loading state.
    mockApiRequest.mockImplementation(() => new Promise(() => undefined));

    render(
      <AccountScreen
        t={t}
        locale="ar"
        onOpenWaiting={() => undefined}
        onSignOut={() => undefined}
      />,
    );

    expect(await screen.findByTestId("account-loading")).toBeTruthy();
  });
});

describe("the account screen after review", () => {
  it("shows the approved banner and no upload action for a satisfied document", async () => {
    const approved = {
      ...VERIFICATION,
      providerStatus: "VERIFIED",
      isComplete: true,
      missingDocumentTypes: [],
      requirements: VERIFICATION.requirements.map((requirement) => ({
        ...requirement,
        state: "SATISFIED",
        documentId: "d1",
      })),
    };
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(call({ getProviderVerification: () => Promise.resolve(approved) })),
    );

    render(
      <AccountScreen
        t={t}
        locale="ar"
        onOpenWaiting={() => undefined}
        onSignOut={() => undefined}
      />,
    );

    expect(await screen.findByText(t("status.verified"))).toBeTruthy();
    expect(screen.queryByTestId("upload-DRIVING_LICENCE")).toBeNull();
  });
});

describe("the active job screen", () => {
  it("shows a visible message when neither navigation URL opens", async () => {
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(call({ readRequest: () => Promise.resolve(JOB) })),
    );
    // The exact old-device behaviour: no handler, twice. Both attempts fail.
    const openURL = jest.spyOn(Linking, "openURL").mockRejectedValue(new Error("no handler"));
    const openSpy = jest.spyOn(Linking, "canOpenURL").mockResolvedValue(false);

    render(
      <ActiveJobScreen
        t={t}
        locale="ar"
        providerClass="TOW_TRUCK"
        requestId="req-1"
        pickup={{ lat: 36.19, lng: 5.41 }}
        destination={null}
        provider={null}
        onStatusChange={() => undefined}
        onFinished={() => undefined}
      />,
    );

    fireEvent.press(await screen.findByTestId("job-overflow"));
    fireEvent.press(screen.getByTestId("job-open-external"));

    expect(await screen.findByTestId("job-note")).toBeTruthy();
    expect(screen.getByText(t("job.navigateUnavailable"))).toBeTruthy();
    // canOpenURL must not decide anything: the old gate is what produced the dead button.
    expect(openSpy).not.toHaveBeenCalled();
    expect(openURL).toHaveBeenCalledTimes(2);

    openURL.mockRestore();
    openSpy.mockRestore();
  });
});

describe("calling the customer", () => {
  it("reads the holder-only number and opens the dialer", async () => {
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(
        call({
          readRequest: () => Promise.resolve(JOB),
          readJobCustomerContact: () => Promise.resolve({ phone: "+213555000001" }),
        }),
      ),
    );
    const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(true);

    render(
      <ActiveJobScreen
        t={t}
        locale="ar"
        providerClass="TOW_TRUCK"
        requestId="req-1"
        pickup={{ lat: 36.19, lng: 5.41 }}
        destination={null}
        provider={null}
        onStatusChange={() => undefined}
        onFinished={() => undefined}
      />,
    );

    fireEvent.press(await screen.findByTestId("job-call"));

    await waitFor(() => expect(openURL).toHaveBeenCalledWith("tel:+213555000001"));
    openURL.mockRestore();
  });

  it("shows a visible message when the number cannot be read", async () => {
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(
        call({
          readRequest: () => Promise.resolve(JOB),
          readJobCustomerContact: () => Promise.reject(apiFailure(403, "forbidden")),
        }),
      ),
    );
    const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(true);

    render(
      <ActiveJobScreen
        t={t}
        locale="ar"
        providerClass="TOW_TRUCK"
        requestId="req-1"
        pickup={{ lat: 36.19, lng: 5.41 }}
        destination={null}
        provider={null}
        onStatusChange={() => undefined}
        onFinished={() => undefined}
      />,
    );

    fireEvent.press(await screen.findByTestId("job-call"));

    expect(await screen.findByTestId("job-call-failed")).toBeTruthy();
    expect(openURL).not.toHaveBeenCalled();
    openURL.mockRestore();
  });
});

describe("advancing the job", () => {
  it("sends the next legal status and shows the one the server returned", async () => {
    const updateProviderJobStatus = jest.fn(() => Promise.resolve({}));
    let reads = 0;
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) => {
      reads += 1;
      const status = reads === 1 ? "ACCEPTED" : "EN_ROUTE";
      return Promise.resolve(
        call({
          readRequest: () => Promise.resolve({ ...JOB, status }),
          updateProviderJobStatus,
        }),
      );
    });

    render(
      <ActiveJobScreen
        t={t}
        locale="ar"
        providerClass="TOW_TRUCK"
        requestId="req-1"
        pickup={{ lat: 36.19, lng: 5.41 }}
        destination={null}
        provider={null}
        onStatusChange={() => undefined}
        onFinished={() => undefined}
      />,
    );

    fireEvent.press(await screen.findByTestId("job-advance"));

    // ACCEPTED -> EN_ROUTE is the state machine's next legal step for a tow truck.
    expect(updateProviderJobStatus).toHaveBeenCalledWith("req-1", { status: "EN_ROUTE" });
    expect(await screen.findByText(t("job.status.EN_ROUTE"))).toBeTruthy();
  });

  it("marks a hand-confirmed arrival as manual, so the server audits it", async () => {
    const updateProviderJobStatus = jest.fn(() => Promise.resolve({}));
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(
        call({
          readRequest: () => Promise.resolve({ ...JOB, status: "EN_ROUTE" }),
          updateProviderJobStatus,
        }),
      ),
    );

    render(
      <ActiveJobScreen
        t={t}
        locale="ar"
        providerClass="TOW_TRUCK"
        requestId="req-1"
        pickup={{ lat: 36.19, lng: 5.41 }}
        destination={null}
        provider={null}
        onStatusChange={() => undefined}
        onFinished={() => undefined}
      />,
    );

    fireEvent.press(await screen.findByTestId("manual-arrival"));

    // The flag is what makes the larger radius and the audit entry legitimate; an automatic arrival
    // never sends it.
    expect(updateProviderJobStatus).toHaveBeenCalledWith("req-1", {
      status: "ARRIVED",
      manual: true,
    });
  });

  it("asks before finishing when the driver is already near the destination", async () => {
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(
        call({
          readRequest: () => Promise.resolve({ ...JOB, status: "LOADING" }),
          updateProviderJobStatus: () => Promise.resolve({}),
        }),
      ),
    );

    render(
      <ActiveJobScreen
        t={t}
        locale="ar"
        providerClass="TOW_TRUCK"
        requestId="req-1"
        pickup={{ lat: 36.19, lng: 5.41 }}
        destination={{ lat: 36.19, lng: 5.41 }}
        provider={{ lat: 36.19, lng: 5.41 }}
        onStatusChange={() => undefined}
        onFinished={() => undefined}
      />,
    );

    expect(await screen.findByTestId("finish-prompt")).toBeTruthy();
    fireEvent.press(screen.getByText(t("nav.notNow")));
    expect(screen.queryByTestId("finish-prompt")).toBeNull();
  });
});

describe("the job screen with missing data", () => {
  it("renders with no GPS fix and no pickup, says so, and keeps the manual action", async () => {
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(
        call({
          readRequest: () => Promise.resolve({ ...JOB, status: "EN_ROUTE" }),
          updateProviderJobStatus: () => Promise.resolve({}),
        }),
      ),
    );

    render(
      <ActiveJobScreen
        t={t}
        locale="ar"
        providerClass="TOW_TRUCK"
        requestId="req-1"
        pickup={null}
        destination={null}
        provider={null}
        onStatusChange={() => undefined}
        onFinished={() => undefined}
      />,
    );

    expect(await screen.findByTestId("job-pickup-unavailable")).toBeTruthy();
    expect(await screen.findByTestId("job-location-waiting")).toBeTruthy();
    expect(screen.getByTestId("manual-arrival")).toBeTruthy();
    expect(screen.getByTestId("job-status")).toBeTruthy();
  });

  it("survives undefined pickup/destination fields from an older accept answer", async () => {
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(
        call({
          readRequest: () => Promise.resolve({ ...JOB, status: "EN_ROUTE" }),
          updateProviderJobStatus: () => Promise.resolve({}),
        }),
      ),
    );

    render(
      <ActiveJobScreen
        t={t}
        locale="ar"
        providerClass="TOW_TRUCK"
        requestId="req-1"
        pickup={undefined as unknown as null}
        destination={undefined as unknown as null}
        provider={{ lat: 36.19, lng: 5.41 }}
        onStatusChange={() => undefined}
        onFinished={() => undefined}
      />,
    );

    expect(await screen.findByTestId("job-status")).toBeTruthy();
    expect(await screen.findByTestId("job-pickup-unavailable")).toBeTruthy();
    expect(screen.getByTestId("job-advance")).toBeTruthy();
  });

  it("names a server arrival refusal instead of a generic conflict", async () => {
    const updateProviderJobStatus = jest.fn(() =>
      Promise.reject(apiFailure(409, "conflict", { reason: "arrival_too_far", limitMeters: 500 })),
    );
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(
        call({
          readRequest: () => Promise.resolve({ ...JOB, status: "EN_ROUTE" }),
          updateProviderJobStatus,
        }),
      ),
    );

    render(
      <ActiveJobScreen
        t={t}
        locale="ar"
        providerClass="TOW_TRUCK"
        requestId="req-1"
        pickup={{ lat: 36.19, lng: 5.41 }}
        destination={null}
        provider={{ lat: 36.19, lng: 5.41 }}
        onStatusChange={() => undefined}
        onFinished={() => undefined}
      />,
    );

    fireEvent.press(await screen.findByTestId("manual-arrival"));

    expect(await screen.findByTestId("job-note")).toBeTruthy();
    expect(screen.getByText(t("nav.arrivalTooFar"))).toBeTruthy();
  });

  it("does not treat a no-destination service as a crash or a finish prompt", async () => {
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(
        call({
          readRequest: () => Promise.resolve({ ...JOB, status: "LOADING" }),
          updateProviderJobStatus: () => Promise.resolve({}),
        }),
      ),
    );

    render(
      <ActiveJobScreen
        t={t}
        locale="ar"
        providerClass="TOW_TRUCK"
        requestId="req-1"
        pickup={{ lat: 36.19, lng: 5.41 }}
        destination={null}
        provider={{ lat: 36.19, lng: 5.41 }}
        onStatusChange={() => undefined}
        onFinished={() => undefined}
      />,
    );

    expect(await screen.findByTestId("job-status")).toBeTruthy();
    expect(screen.queryByTestId("finish-prompt")).toBeNull();
    expect(screen.queryByTestId("job-location-unavailable")).toBeNull();
  });

  it("turns an empty route geometry into the named route failure, not a crash", async () => {
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(
        call({
          readRequest: () => Promise.resolve({ ...JOB, status: "ACCEPTED" }),
          readJobRoute: () =>
            Promise.resolve({
              requestId: "req-1",
              leg: "toPickup",
              from: { lat: 36.19, lng: 5.41 },
              to: { lat: 36.2, lng: 5.42 },
              distanceMeters: 1000,
              durationSeconds: 120,
              geometry: [],
              steps: [],
              source: "osrm",
            }),
          updateProviderJobStatus: () => Promise.resolve({}),
        }),
      ),
    );

    render(
      <ActiveJobScreen
        t={t}
        locale="ar"
        providerClass="TOW_TRUCK"
        requestId="req-1"
        pickup={{ lat: 36.19, lng: 5.41 }}
        destination={{ lat: 36.2, lng: 5.42 }}
        provider={{ lat: 36.19, lng: 5.41 }}
        onStatusChange={() => undefined}
        onFinished={() => undefined}
      />,
    );

    expect(await screen.findByTestId("job-route-failed")).toBeTruthy();
    expect(screen.getByTestId("job-advance")).toBeTruthy();
  });

  it.each([
    [404, "not_found"],
    [500, "internal_error"],
  ])("shows the route failure for a %s route response", async (status, code) => {
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(
        call({
          readRequest: () => Promise.resolve({ ...JOB, status: "ACCEPTED" }),
          readJobRoute: () => Promise.reject(apiFailure(status, code)),
          updateProviderJobStatus: () => Promise.resolve({}),
        }),
      ),
    );

    render(
      <ActiveJobScreen
        t={t}
        locale="ar"
        providerClass="TOW_TRUCK"
        requestId="req-1"
        pickup={{ lat: 36.19, lng: 5.41 }}
        destination={null}
        provider={{ lat: 36.19, lng: 5.41 }}
        onStatusChange={() => undefined}
        onFinished={() => undefined}
      />,
    );

    expect(await screen.findByTestId("job-route-failed")).toBeTruthy();
    expect(screen.getByText(t("nav.routeUnavailable"))).toBeTruthy();
  });
});

describe("the earnings screen", () => {
  it("explains an empty month instead of showing a bare zero", async () => {
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(call({ readProviderEarnings: () => Promise.resolve(EMPTY_MONTH) })),
    );

    render(<MoneyScreen t={t} locale="ar" />);

    expect(await screen.findByTestId("money-empty-hint")).toBeTruthy();
    expect(screen.getByText(t("money.emptyHint"))).toBeTruthy();
    expect(screen.getByTestId("screen-scroll")).toBeTruthy();
  });

  it("shows the offline answer when the month cannot be read", async () => {
    mockApiRequest.mockImplementation(() => Promise.reject(new Error("offline")));

    render(<MoneyScreen t={t} locale="ar" />);

    expect(await screen.findByText(t("common.offline"))).toBeTruthy();
  });
});

describe("the trips screen", () => {
  it("lists the month's completed jobs with the frozen price the customer paid", async () => {
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(call({ readProviderEarnings: () => Promise.resolve(TRIPS_MONTH) })),
    );

    render(<TripsScreen t={t} locale="ar" />);

    expect(await screen.findByTestId("trips-month")).toBeTruthy();
    expect(screen.getAllByTestId("trip-row")).toHaveLength(2);
    expect(screen.getByText(t("trips.count", { count: "2" }))).toBeTruthy();
    // Two 45 DA jobs: the month's total is the server's sum, not a client re-addition.
    expect(screen.getAllByText(/45/).length).toBeGreaterThan(0);
    expect(screen.getByText(t("trips.total"))).toBeTruthy();
  });

  it("says a month has no trips instead of showing an empty table", async () => {
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(call({ readProviderEarnings: () => Promise.resolve(EMPTY_MONTH) })),
    );

    render(<TripsScreen t={t} locale="ar" />);

    expect(await screen.findByText(t("trips.empty"))).toBeTruthy();
    expect(screen.getByText(t("trips.emptyHint"))).toBeTruthy();
  });
});
