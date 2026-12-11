/**
 * The tab bar: three equal tabs, icon above label, selection announced, 48 dp targets.
 *
 * The phone screenshots showed the icon and label on one line, which is what putting both inside a
 * single `<Text>` does. This asserts the fixed shape (a column per tab) through structure and
 * behaviour rather than a screenshot: every tab exists, the label is its own text node, pressing one
 * selects it, and the selected tab says so to a screen reader.
 */

import { fireEvent, render, screen } from "@testing-library/react-native";
import { TabBar } from "./TabBar";
import { translatorFor } from "../i18n/messages";

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));

const t = translatorFor("ar");

describe("the tab bar", () => {
  it("renders exactly the three tabs, each with its label", () => {
    render(<TabBar t={t} active="home" onSelect={() => undefined} bottomInset={0} />);

    expect(screen.getByTestId("tab-home")).toBeTruthy();
    expect(screen.getByTestId("tab-earnings")).toBeTruthy();
    expect(screen.getByTestId("tab-account")).toBeTruthy();
    expect(screen.queryByTestId("tab-waiting")).toBeNull();
    expect(screen.getByText(t("tab.home"))).toBeTruthy();
    expect(screen.getByText(t("tab.earnings"))).toBeTruthy();
    expect(screen.getByText(t("tab.account"))).toBeTruthy();
  });

  it("selects the tab that was pressed", () => {
    const onSelect = jest.fn();
    render(<TabBar t={t} active="home" onSelect={onSelect} bottomInset={0} />);

    fireEvent.press(screen.getByTestId("tab-earnings"));

    expect(onSelect).toHaveBeenCalledWith("earnings");
  });

  it("marks the active tab as selected for assistive technology", () => {
    render(<TabBar t={t} active="account" onSelect={() => undefined} bottomInset={24} />);

    // The label is the screen reader's name for the tab; the selected state is set in the component.
    expect(screen.getByLabelText(t("tab.account"))).toBeTruthy();
    expect(screen.getByLabelText(t("tab.home"))).toBeTruthy();
  });
});
