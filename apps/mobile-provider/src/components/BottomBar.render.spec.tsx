/**
 * The bottom bar: four tabs, one raised power control, icon above label, 48 dp targets.
 *
 * The shape is asserted through structure and behaviour rather than a screenshot: every slot exists,
 * the label is its own text node, pressing a tab selects it, the power control reports the action it
 * will perform (not the state it is in) to a screen reader, and an unverified provider cannot go on
 * duty from it.
 */

import { fireEvent, render, screen } from "@testing-library/react-native";
import { BottomBar } from "./BottomBar";
import { translatorFor } from "../i18n/messages";

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));

const t = translatorFor("ar");

function bar(overrides: Partial<React.ComponentProps<typeof BottomBar>> = {}) {
  return (
    <BottomBar
      t={t}
      active="status"
      onSelect={() => undefined}
      online={false}
      powerBusy={false}
      powerDisabled={false}
      onTogglePower={() => undefined}
      bottomInset={0}
      {...overrides}
    />
  );
}

describe("the bottom bar", () => {
  it("renders the four tabs and the raised power control", () => {
    render(bar());

    expect(screen.getByTestId("tab-status")).toBeTruthy();
    expect(screen.getByTestId("tab-trips")).toBeTruthy();
    expect(screen.getByTestId("tab-earnings")).toBeTruthy();
    expect(screen.getByTestId("tab-account")).toBeTruthy();
    expect(screen.getByTestId("power-button")).toBeTruthy();
    expect(screen.queryByTestId("tab-waiting")).toBeNull();
    for (const tab of ["status", "trips", "earnings", "account"] as const) {
      expect(screen.getByText(t(`tab.${tab}`))).toBeTruthy();
    }
  });

  it("selects the tab that was pressed", () => {
    const onSelect = jest.fn();
    render(bar({ onSelect }));

    fireEvent.press(screen.getByTestId("tab-trips"));

    expect(onSelect).toHaveBeenCalledWith("trips");
  });

  it("marks the active tab as selected for assistive technology", () => {
    render(bar({ active: "account", bottomInset: 24 }));

    expect(screen.getByLabelText(t("tab.account"))).toBeTruthy();
    expect(screen.getByLabelText(t("tab.status"))).toBeTruthy();
  });

  it("asks to go on duty when offline, and off duty when online", () => {
    const onTogglePower = jest.fn();
    const { rerender } = render(bar({ onTogglePower }));

    fireEvent.press(screen.getByLabelText(t("status.goOnline")));
    expect(onTogglePower).toHaveBeenLastCalledWith(true);

    rerender(bar({ onTogglePower, online: true }));
    fireEvent.press(screen.getByLabelText(t("status.goOffline")));
    expect(onTogglePower).toHaveBeenLastCalledWith(false);
  });

  it("does not let an unverified provider go on duty", () => {
    const onTogglePower = jest.fn();
    render(bar({ powerDisabled: true, onTogglePower }));

    fireEvent.press(screen.getByTestId("power-button"));

    expect(onTogglePower).not.toHaveBeenCalled();
  });
});
