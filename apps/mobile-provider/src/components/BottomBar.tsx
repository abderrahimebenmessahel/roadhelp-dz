/**
 * The five-slot bottom bar: status, trips, the raised power control, earnings, account.
 *
 * WHY THE POWER IS THE CENTRE AND RAISED: going on duty is the one act this app exists for, and the
 * old app repeated it three times (a header pill, a switch on the map, a tab). Here it is one round
 * control a thumb reaches without looking — red when off duty, green when on — and the two labels
 * beside it only READ the state.
 *
 * ICON ABOVE LABEL, as its own text node. The phone screenshots that started this showed both inside
 * one `<Text>`, i.e. on one line. Column per slot, equal widths, 48 dp minimum, safe-area inset under
 * the bar.
 *
 * RTL: Yoga mirrors the row, so the first tab (الحالة) sits on the right without a special case; the
 * power glyph is not a direction and is never mirrored.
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
  status: { on: "radio", off: "radio-outline" },
  trips: { on: "receipt", off: "receipt-outline" },
  earnings: { on: "wallet", off: "wallet-outline" },
  account: { on: "person", off: "person-outline" },
};

/** The slots on each side of the power control. */
const BEFORE_POWER = TABS.slice(0, 2);
const AFTER_POWER = TABS.slice(2);

export interface BottomBarProps {
  readonly t: Translator;
  readonly active: Tab;
  readonly onSelect: (tab: Tab) => void;
  readonly online: boolean;
  readonly powerBusy: boolean;
  /** A provider may not go on duty before verification: the control says so and stays disabled. */
  readonly powerDisabled: boolean;
  readonly onTogglePower: (next: boolean) => void;
  /** The device's bottom inset (gesture bar); the bar never sits under it. */
  readonly bottomInset: number;
}

export function BottomBar({
  t,
  active,
  onSelect,
  online,
  powerBusy,
  powerDisabled,
  onTogglePower,
  bottomInset,
}: BottomBarProps): ReactElement {
  return (
    <View
      style={[styles.bar, { paddingBottom: Math.max(bottomInset, 6) }]}
      accessibilityRole="tablist"
    >
      {BEFORE_POWER.map((tab) => (
        <TabSlot key={tab} tab={tab} t={t} active={active} onSelect={onSelect} />
      ))}

      <View style={styles.powerSlot}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={online ? t("status.goOffline") : t("status.goOnline")}
          accessibilityState={{ disabled: powerDisabled, busy: powerBusy }}
          testID="power-button"
          disabled={powerDisabled || powerBusy}
          onPress={() => onTogglePower(!online)}
          style={[
            styles.power,
            online ? styles.powerOn : styles.powerOff,
            powerDisabled ? styles.powerDisabled : undefined,
          ]}
        >
          <Ionicons name="power" size={28} color="#ffffff" />
        </Pressable>
        <Text style={[styles.powerLabel, online ? styles.powerLabelOn : styles.powerLabelOff]}>
          {online ? t("status.online") : t("status.offline")}
        </Text>
      </View>

      {AFTER_POWER.map((tab) => (
        <TabSlot key={tab} tab={tab} t={t} active={active} onSelect={onSelect} />
      ))}
    </View>
  );
}

function TabSlot({
  tab,
  t,
  active,
  onSelect,
}: {
  readonly tab: Tab;
  readonly t: Translator;
  readonly active: Tab;
  readonly onSelect: (tab: Tab) => void;
}): ReactElement {
  const selected = tab === active;
  return (
    <Pressable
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
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "flex-end",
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
  powerSlot: { width: 78, alignItems: "center", gap: 2 },
  power: {
    width: 64,
    height: 64,
    borderRadius: 32,
    marginTop: -24,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 4,
    borderColor: "#ffffff",
    shadowColor: "#0b1412",
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  powerOn: { backgroundColor: "#0f766e" },
  powerOff: { backgroundColor: "#b42318" },
  powerDisabled: { backgroundColor: "#8b8b83" },
  powerLabel: { fontSize: 10, fontWeight: "800" },
  powerLabelOn: { color: "#0f766e" },
  powerLabelOff: { color: "#b42318" },
});
