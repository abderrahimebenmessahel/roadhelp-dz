/**
 * The screens' shared chrome.
 *
 * The tap target is the same 44 the customer PWA uses (`styles.css`, the constitution's note that
 * every control a driver taps is at least 44px square): a provider is on a roadside, one-handed, in
 * gloves, and the offer's accept button is the one control in this app that cannot be missed.
 *
 * RTL is a first-class layout, not a translation: `I18nManager` is flipped when the app's locale is
 * Arabic, and `textAlign` is set per locale rather than per component.
 */

import { I18nManager, Pressable, StyleSheet, Text, View } from "react-native";
import type { ReactElement, ReactNode } from "react";
import type { Locale } from "@roadhelp/shared";
import type { Translator } from "../i18n/messages";

/** Which way the layout reads, for the active locale. */
export function directionFor(locale: Locale): "rtl" | "ltr" {
  return locale === "ar" ? "rtl" : "ltr";
}

/**
 * Flip the app's layout to match the locale.
 *
 * Called once when the app starts with a remembered locale. `forceRTL` is a restart-level setting on
 * a device (it rewrites every `left`/`right` in the tree), so it belongs at the app's root rather
 * than in a screen's render — and it is exactly why every component here uses `textAlign` with an
 * explicit value rather than inheriting one the platform may or may not have flipped.
 */
export function applyDirection(locale: Locale): void {
  const rtl = locale === "ar";
  if (I18nManager.isRTL !== rtl) I18nManager.forceRTL(rtl);
}

/**
 * Which side text sits on, for the active direction.
 *
 * React Native 0.76's `textAlign` has no `start`/`end` (they arrived later), and `left`/`right` are
 * NOT flipped by `I18nManager` — so the choice is the app's, made from the direction it set. A
 * stylesheet computed once at module load would freeze the choice before `applyDirection` had run,
 * so this is a function the components call at render time.
 */
export function align(): "left" | "right" {
  return I18nManager.isRTL ? "right" : "left";
}

export interface ScreenProps {
  readonly title: string;
  /** Whatever the screen renders: one element, several, or nothing while it loads. */
  readonly children: ReactNode;
}

/** A titled screen. Nothing else: this app has no navigation library, and four tabs do not need one. */
export function Screen({ title, children }: ScreenProps): ReactElement {
  return (
    <View style={styles.screen}>
      <Text style={styles.title} accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

/** A row with a label and a value, which is every fact both reading screens show. */
export function FactRow({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}): ReactElement {
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <Text style={styles.factValue}>{value}</Text>
    </View>
  );
}

/** The empty state: an answer, not a loading state. */
export function EmptyState({
  body,
  t,
}: {
  readonly body: string;
  readonly t: Translator;
}): ReactElement {
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyBody}>{body}</Text>
      <Text style={styles.emptyHint}>{t("common.retry")}</Text>
    </View>
  );
}

/** The primary action. One per screen, and always reachable with a thumb. */
export function PrimaryButton({
  label,
  onPress,
  disabled = false,
  tone = "primary",
  testID,
}: {
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly tone?: "primary" | "danger";
  readonly testID?: string;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.button,
        tone === "danger" ? styles.buttonDanger : styles.buttonPrimary,
        disabled ? styles.buttonDisabled : undefined,
      ]}
    >
      <Text style={styles.buttonLabel}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    padding: 16,
    gap: 16,
    backgroundColor: "#f7f4ef",
  },
  title: {
    fontSize: 22,
    fontWeight: "700",
    color: "#0b4f4a",
    textAlign: align(),
  },
  fact: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    minHeight: 44,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#d8d2c7",
  },
  factLabel: {
    fontSize: 15,
    color: "#5c584f",
  },
  factValue: {
    fontSize: 17,
    fontWeight: "600",
    color: "#1c1b19",
  },
  empty: {
    padding: 16,
    gap: 8,
    backgroundColor: "#ffffff",
    borderRadius: 14,
  },
  emptyBody: {
    fontSize: 16,
    color: "#3d3a34",
    textAlign: "center",
  },
  emptyHint: {
    fontSize: 14,
    color: "#5c584f",
    textAlign: "center",
  },
  button: {
    minHeight: 44,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  buttonLabel: {
    fontSize: 17,
    fontWeight: "700",
  },
  buttonPrimary: {
    backgroundColor: "#0f766e",
    color: "#ffffff",
  },
  buttonDanger: {
    backgroundColor: "#b42318",
    color: "#ffffff",
  },
  buttonDisabled: {
    backgroundColor: "#d8d2c7",
    color: "#5c584f",
  },
});
