/**
 * The incoming offer, as a bottom sheet.
 *
 * WHY A SHEET AND NOT A CARD IN A LIST: an offer has a twenty-second window and it interrupts whatever
 * the provider is looking at. The sheet covers the map's lower half, keeps the pickup visible above it,
 * and puts the two answers at thumb height. Accept is green and full width; Decline is an outline, not
 * a red button — refusing a job is normal, not dangerous.
 *
 * The countdown is the server's `expiresAt` (api/offers.ts), so a sheet opened late shows the truth.
 * When it reaches zero the sheet closes itself and the list says another provider took it.
 */

import type { ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Locale } from "@roadhelp/shared";
import type { ProviderOffer } from "@roadhelp/api-client";
import { countdownLabel, type OpenOffer } from "../api/offers";
import { failureMessageKey, type FailureKind } from "../api/failure";
import { formatDistance, formatEta } from "../api/format";
import { formatMinorUnits } from "../api/history";
import { CountdownRing } from "../components/CountdownRing";
import type { Translator } from "../i18n/messages";
import { align } from "../components/Screen";

export interface OfferSheetProps {
  readonly offer: OpenOffer;
  readonly t: Translator;
  readonly locale: Locale;
  readonly busy: boolean;
  /** The named failure, so the sheet says network vs expired vs refused, not a generic silence. */
  readonly failure: FailureKind | null;
  readonly onAccept: (offer: ProviderOffer) => void;
  readonly onDecline: (offer: ProviderOffer) => void;
  /** The window the ring starts full at. The API's own offers expire in 20 s. */
  readonly windowMs?: number;
}

export function OfferSheet({
  offer,
  t,
  locale,
  busy,
  failure,
  onAccept,
  onDecline,
  windowMs = 20_000,
}: OfferSheetProps): ReactElement {
  const item = offer.offer;
  return (
    <View style={styles.sheet} testID="offer-sheet" accessibilityViewIsModal>
      <View style={styles.grabber} />
      <View style={styles.head}>
        <View style={styles.headText}>
          <Text style={styles.title} accessibilityRole="header">
            {t("offers.incoming")}
          </Text>
          <Text style={styles.problem} testID="offer-problem">
            {t(`problem.${item.problemType}`)} · {t(`vehicle.${item.vehicleClass}`)}
          </Text>
        </View>
        <CountdownRing
          remainingMs={offer.remainingMs}
          totalMs={windowMs}
          testID="offer-countdown"
        />
      </View>

      <View style={styles.facts}>
        <Fact
          label={t("offers.distance")}
          value={
            item.distanceMeters === null
              ? t("common.unknown")
              : formatDistance(item.distanceMeters, locale)
          }
          testID="offer-distance"
        />
        <Fact
          label={t("offers.eta")}
          value={
            item.etaSeconds === null ? t("common.unknown") : formatEta(item.etaSeconds, locale)
          }
          testID="offer-eta"
        />
        <Fact
          label={t("offers.price")}
          value={formatMinorUnits(item.price.totalMinor, item.price.currency, locale)}
          testID="offer-price"
          strong
        />
      </View>

      <Text style={styles.countdownText} accessibilityLiveRegion="polite">
        {t("offers.expiresIn")} {countdownLabel(offer.remainingMs)}
      </Text>

      {failure === null ? null : (
        <Text style={styles.failure} accessibilityLiveRegion="polite" testID="offer-failed">
          {t(failureMessageKey(failure))}
        </Text>
      )}

      <View style={styles.actions}>
        <Text
          accessibilityRole="button"
          accessibilityLabel={t("offers.accept")}
          accessibilityState={{ disabled: busy || offer.expired }}
          testID="offer-accept"
          onPress={() => {
            if (!busy && !offer.expired) onAccept(item);
          }}
          style={[styles.accept, busy || offer.expired ? styles.disabled : undefined]}
        >
          {busy ? t("offers.accepting") : t("offers.accept")}
        </Text>
        <Text
          accessibilityRole="button"
          accessibilityLabel={t("offers.decline")}
          accessibilityState={{ disabled: busy }}
          testID="offer-decline"
          onPress={() => {
            if (!busy) onDecline(item);
          }}
          style={styles.decline}
        >
          {t("offers.decline")}
        </Text>
      </View>
      <Text style={styles.fixed}>{t("offers.fixedPrice")}</Text>
    </View>
  );
}

function Fact({
  label,
  value,
  testID,
  strong = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly testID?: string;
  readonly strong?: boolean;
}): ReactElement {
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <Text style={[styles.factValue, strong ? styles.factStrong : undefined]} testID={testID}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "#f6f5f1",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: 22,
    gap: 14,
    shadowColor: "#0b1412",
    shadowOpacity: 0.28,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: -8 },
    elevation: 16,
  },
  grabber: {
    width: 44,
    height: 5,
    borderRadius: 3,
    backgroundColor: "#c9c4b8",
    alignSelf: "center",
  },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  headText: { flexShrink: 1, gap: 4 },
  title: { fontSize: 19, fontWeight: "800", color: "#14201c", textAlign: align() },
  problem: { fontSize: 13, color: "#5b6863", textAlign: align() },
  facts: { flexDirection: "row", gap: 8 },
  fact: {
    flex: 1,
    backgroundColor: "#f0eee7",
    borderRadius: 12,
    padding: 10,
    alignItems: "center",
  },
  factLabel: { fontSize: 11, color: "#5b6863", textAlign: "center" },
  factValue: {
    fontSize: 16,
    fontWeight: "800",
    color: "#14201c",
    marginTop: 2,
    textAlign: "center",
  },
  factStrong: { color: "#075e4e" },
  countdownText: { fontSize: 12, color: "#5b6863", textAlign: "center" },
  failure: { fontSize: 14, color: "#b3261e", textAlign: "center" },
  actions: { gap: 10 },
  accept: {
    minHeight: 60,
    borderRadius: 18,
    backgroundColor: "#0e7c66",
    color: "#ffffff",
    fontSize: 18,
    fontWeight: "800",
    textAlign: "center",
    textAlignVertical: "center",
    overflow: "hidden",
    paddingVertical: 18,
  },
  decline: {
    minHeight: 48,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#dcd8ce",
    backgroundColor: "#ffffff",
    color: "#14201c",
    fontSize: 16,
    fontWeight: "700",
    textAlign: "center",
    textAlignVertical: "center",
    overflow: "hidden",
    paddingVertical: 13,
  },
  disabled: { backgroundColor: "#d8d2c7", color: "#5c584f" },
  fixed: { fontSize: 12, color: "#5b6863", textAlign: "center" },
});
