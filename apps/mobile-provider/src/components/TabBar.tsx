/**
 * The three tabs: Home, Earnings, Account.
 *
 * WHY THIS IS ITS OWN COMPONENT: the phone screenshots showed the icon and the label on the same line,
 * because both were children of one `<Text>`. A tab bar is a column per tab, equal width, centred,
 * with the safe-area inset under it — and it is the one piece of chrome every screen shares, so it is
 * rendered and tested once rather than inlined in App.
 *
 * RTL: the row order follows the layout direction automatically (Yoga mirrors `flexDirection: row`);
 * the icon is a glyph of the tab, not a direction, so it is not mirrored.
 */

import type { ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { TABS, type Tab } from "../tabs";
import type { Translator } from "../i18n/messages";

const ICONS: Record<
  Tab,
  { readonly on: keyof typeof Ionicons.glyphMap; readonly off: keyof typeof Ionicons.glyphMap }
> = {
  home: { on: "home", off: "home-outline" },
  earnings: { on: "wallet", off: "wallet-outline" },
  account: { on: "person", off: "person-outline" },
};

export interface TabBarProps {
  readonly t: Translator;
  readonly active: Tab;
  readonly onSelect: (tab: Tab) => void;
  /** The device's bottom inset (gesture bar); the bar never sits under it. */
  readonly bottomInset: number;
}

export function TabBar({ t, active, onSelect, bottomInset }: TabBarProps): ReactElement {
  return (
    <View
      style={[styles.bar, { paddingBottom: Math.max(bottomInset, 6) }]}
      accessibilityRole="tablist"
    >
      {TABS.map((tab) => {
        const selected = tab === active;
        return (
          <Pressable
            key={tab}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={t(`tab.${tab}`)}
            testID={`tab-${tab}`}
            onPress={() => onSelect(tab)}
            style={[styles.tab, selected ? styles.tabActive : undefined]}
          >
            <Ionicons
              name={selected ? ICONS[tab].on : ICONS[tab].off}
              size={22}
              color={selected ? "#075e4e" : "#5b6863"}
            />
            <Text style={[styles.label, selected ? styles.labelActive : undefined]}>
              {t(`tab.${tab}`)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    backgroundColor: "#ffffff",
    borderTopWidth: 1,
    borderTopColor: "#dcd8ce",
    paddingTop: 6,
  },
  tab: {
    flex: 1,
    minWidth: 48,
    minHeight: 56,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    borderRadius: 12,
  },
  tabActive: { backgroundColor: "#e3f2ee" },
  label: { fontSize: 11, fontWeight: "700", color: "#5b6863", textAlign: "center" },
  labelActive: { color: "#075e4e" },
});
