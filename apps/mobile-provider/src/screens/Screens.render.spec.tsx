/**
 * The screens under React Native's renderer.
 *
 * WHAT THESE GUARD, in the words of the bugs they replace:
 *
 *  1. "The status tab does not scroll, so the documents section is unreachable." The screen must render
 *     inside a ScrollView (testID `screen-scroll`), and every requirement must be in the tree even on a
 *     360×640 phone. The first assertion runs with Dimensions mocked to that size, and with TWO
 *     requirements so the list is longer than a small screen's first viewport.
 *  2. "The open navigation button does nothing." The screen-level test makes BOTH Linking targets
 *     reject and asserts the visible message appears — not a silent no-op — and that `canOpenURL` was
 *     never consulted.
 *  3. "Earnings look broken when the month is empty." The hint is asserted for an empty month.
 *
 * Only native modules and the API are mocked; the screens, the catalog and the components are real.
 */

import { fireEvent, render, screen } from "@testing-library/react-native";
import { Dimensions, Linking } from "react-native";

import { JobScreen } from "./JobScreen";
import { MoneyScreen } from "./MoneyScreen";
import { StatusScreen } from "./StatusScreen";
import { apiRequest } from "../api/session";
import { translatorFor } from "../i18n/messages";

jest.mock("../api/session", () => ({ apiRequest: jest.fn() }));
jest.mock("expo-document-picker", () => ({
  getDocumentAsync: jest.fn(() => Promise.resolve({ canceled: true, assets: [] })),
}));
jest.mock("../tracking/background", () => ({}));

const mockApiRequest = apiRequest as unknown as jest.Mock;
const t = translatorFor("ar");

// The full gate runs this file next to every other workspace's tests; transforming React Native's
// module graph and rendering three screens can exceed Jest's 5 s default on a loaded machine. The
// assertion is about the tree, not about speed, so the budget is the test file's, not a race.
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

describe("the status screen", () => {
  it("renders the documents section inside a scroll view on a 360x640 phone", async () => {
    // Small screen: the size the bug was reported at. Dimensions is read by React Native's own
    // components, so the mock applies to the whole tree.
    const dimensions = jest
      .spyOn(Dimensions, "get")
      .mockReturnValue({ width: 360, height: 640, scale: 2, fontScale: 1 });
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(call({ getProviderVerification: () => Promise.resolve(VERIFICATION) })),
    );

    render(<StatusScreen t={t} locale="ar" />);

    expect(await screen.findByText("رخصة السياقة")).toBeTruthy();
    // The second requirement is BELOW the first: on a phone with no scroll it was unreachable.
    expect(screen.getByText("البطاقة الرمادية")).toBeTruthy();
    // The container the documents live in: a ScrollView, not a fixed View (the bug). Its presence plus
    // both requirements in the tree is what "reachable by scrolling" means to a renderer with no layout.
    expect(screen.getByTestId("screen-scroll")).toBeTruthy();
    // The missing document still offers its upload action.
    expect(screen.getByTestId("upload-VEHICLE_REGISTRATION")).toBeTruthy();

    dimensions.mockRestore();
  });
});

describe("the job screen", () => {
  it("shows a visible message when neither navigation URL opens", async () => {
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(call({ readRequest: () => Promise.resolve(JOB) })),
    );
    // The exact old-device behaviour: no handler, twice. Both attempts fail.
    const openURL = jest.spyOn(Linking, "openURL").mockRejectedValue(new Error("no handler"));
    const openSpy = jest.spyOn(Linking, "canOpenURL").mockResolvedValue(false);

    render(
      <JobScreen
        t={t}
        providerClass="TOW_TRUCK"
        requestId="req-1"
        pickup={{ lat: 36.19, lng: 5.41 }}
        onStatusChange={() => undefined}
      />,
    );

    fireEvent.press(await screen.findByTestId("job-navigate"));

    expect(await screen.findByTestId("job-navigate-failed")).toBeTruthy();
    expect(screen.getByText(t("job.navigateUnavailable"))).toBeTruthy();
    // canOpenURL must not decide anything: the old gate is what produced the dead button.
    expect(openSpy).not.toHaveBeenCalled();
    expect(openURL).toHaveBeenCalledTimes(2);

    openURL.mockRestore();
    openSpy.mockRestore();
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
});
