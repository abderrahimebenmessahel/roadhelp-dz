/**
 * The screen boundary: a crash becomes a recoverable Arabic card, and the error is visible in dev.
 *
 * The real phone showed RN's red Render Error after accept; the driver's only option was to restart.
 * This test proves the replacement: the message is the app's own, "إعادة المحاولة" remounts the
 * subtree, and the diagnostics recorder received the crash text.
 */

import { fireEvent, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import type { ReactElement } from "react";
import { ScreenErrorBoundary } from "./ScreenErrorBoundary";
import { clearRuntimeErrors, recentRuntimeErrors } from "../api/diagnostics";
import { translatorFor } from "../i18n/messages";

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));

const t = translatorFor("ar");

let throwOnce = true;

function SometimesBoom(): ReactElement {
  if (throwOnce) {
    throwOnce = false;
    throw new Error("Cannot read property 'lat' of undefined");
  }
  return <Text>recovered-job</Text>;
}

beforeEach(() => {
  throwOnce = true;
  clearRuntimeErrors();
});

describe("the screen error boundary", () => {
  it("shows the Arabic recovery card instead of the render error", () => {
    render(
      <ScreenErrorBoundary t={t} scope="active-job">
        <SometimesBoom />
      </ScreenErrorBoundary>,
    );

    expect(screen.getByTestId("screen-error")).toBeTruthy();
    expect(screen.getByText(t("error.title"))).toBeTruthy();
    expect(screen.getByText(t("error.body"))).toBeTruthy();
    expect(screen.queryByText("recovered-job")).toBeNull();
  });

  it("records the crash for the development diagnostics screen", () => {
    render(
      <ScreenErrorBoundary t={t} scope="active-job">
        <SometimesBoom />
      </ScreenErrorBoundary>,
    );

    const recorded = recentRuntimeErrors();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.scope).toBe("active-job");
    expect(recorded[0]?.message).toContain("Cannot read property 'lat' of undefined");
  });

  it("remounts the child on retry, so the job can recover without restarting the app", () => {
    render(
      <ScreenErrorBoundary t={t} scope="active-job">
        <SometimesBoom />
      </ScreenErrorBoundary>,
    );

    fireEvent.press(screen.getByTestId("screen-error-retry"));

    expect(screen.getByText("recovered-job")).toBeTruthy();
    expect(screen.queryByTestId("screen-error")).toBeNull();
  });
});
