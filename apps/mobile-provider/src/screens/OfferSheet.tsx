/**
 * The incoming offer, as a bottom sheet.
 *
 * WHY A SHEET AND NOT A CARD IN A LIST: an offer has a twenty-second window and it interrupts whatever
 * the provider is looking at. The sheet covers the map's lower half, keeps the route visible above it,
 * and puts the two answers at thumb height. Accept is green and full width; Decline is an outline, not
 * a red button — refusing a job is normal, not dangerous.
 *
 * TWO LEGS, TWO COLOURS — the same colours the map draws: green to the customer, ink to the
 * destination. Each leg shows its own distance and ETA, so "3 km" can never again be mistaken for the
 * trip when it was the approach (the price audit's finding, docs/PRICE-AUDIT.md).
 *
 * THE PRICE IS THE SERVER'S FROZEN QUOTE, with its own breakdown when the snapshot carries one. The
 * sheet does not multiply anything.
 *
 * The countdown is the server's `expiresAt` (api/offers.ts), so a sheet opened late shows the truth.
 * When it reaches zero the sheet closes itself and the list says another provider took it.
 */

import type { ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Locale } from "@roadhelp/shared";
import type { OfferRoute, PriceSnapshot, ProviderOffer } from "@roadhelp/api-client";
import { countdownLabel, type OpenOffer } from "../api/offers";
import { failureMessageKey, type FailureKind } from "../api/failure";
import { formatDistance, formatEta, formatMoney } from "../api/format";
import { isPoint } from "../api/geo";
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
  /** Both legs, when the preview loaded. Null while loading or when a leg is not routable. */
  readonly route: OfferRoute | null;
  /** The preview failed: say so, and keep both answers available. */
  readonly routeFailed: boolean;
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
  route,
  routeFailed,
  onAccept,
  onDecline,
  windowMs = 20_000,
}: OfferSheetProps): ReactElement {
  const item = offer.offer;
  // The wire may omit legs/price from an older server; the types describe the current one.
  const legs = (route as { readonly legs?: OfferRoute["legs"] } | null)?.legs;
  const approach = legs?.toPickup ?? null;
  const trip = legs?.toDestination ?? null;
  const hasDestination = isPoint(route?.destination ?? item.destination);
  const price = (item as { readonly price?: PriceSnapshot }).price;
  const breakdown = price?.breakdown;
  const approachMeters = approach?.distanceMeters ?? item.distanceMeters;
  const approachEta = approach?.durationSeconds ?? item.etaSeconds;
  const tripMeters = price?.distanceMeters;
  const money = (minor: number | undefined): string =>
    price === undefined || minor === undefined || !Number.isFinite(minor)
      ? t("common.unknown")
      : formatMoney(minor, price.currency, locale);
  const knownDistance = (meters: number | null | undefined): string =>
    typeof meters === "number" && Number.isFinite(meters)
      ? formatDistance(meters, locale)
      : t("common.unknown");
  const knownEta = (seconds: number | null | undefined): string =>
    typeof seconds === "number" && Number.isFinite(seconds)
      ? formatEta(seconds, locale)
      : t("common.unknown");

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

      <View style={styles.legs}>
        <View style={[styles.leg, styles.legApproach]} testID="offer-approach-leg">
          <View style={styles.legHead}>
            <View style={[styles.legDot, styles.legDotApproach]} />
            <Text style={styles.legLabel}>{t("offers.approachDistance")}</Text>
          </View>
          <Text style={styles.legValue}>{knownDistance(approachMeters)}</Text>
          <Text style={styles.legEta}>
            {t("offers.eta")} {knownEta(approachEta)}
          </Text>
        </View>

        <View style={[styles.leg, styles.legTrip]} testID="offer-trip-leg">
          <View style={styles.legHead}>
            <View style={[styles.legDot, styles.legDotTrip]} />
            <Text style={styles.legLabel}>{t("offers.tripDistance")}</Text>
          </View>
          <Text style={styles.legValue}>
            {!hasDestination ? t("offers.noDestination") : knownDistance(tripMeters)}
          </Text>
          {hasDestination ? (
            <Text style={styles.legEta}>
              {t("offers.eta")} {knownEta(trip?.durationSeconds)}
            </Text>
          ) : null}
        </View>
      </View>

      {routeFailed ? (
        <Text style={styles.routeNote} testID="offer-route-unavailable">
          {t("offers.routeUnavailable")}
        </Text>
      ) : null}

      <View style={styles.priceRow}>
        <Text style={styles.priceLabel}>{t("offers.price")}</Text>
        <Text style={styles.priceValue} testID="offer-price">
          {money(price?.totalMinor)}
        </Text>
      </View>

      <View style={styles.breakdown} testID="offer-breakdown">
        {breakdown === undefined || price === undefined ? (
          <Text style={styles.breakdownNote}>{t("offers.breakdownUnavailable")}</Text>
        ) : (
          <>
            <BreakdownRow label={t("offers.baseFare")} value={money(breakdown.baseFareMinor)} />
            <BreakdownRow
              label={t("offers.distanceFare", { km: String(breakdown.billableKm) })}
              value={money(breakdown.distanceFareMinor)}
            />
            {breakdown.vehicleMultiplierBp === 10_000 ? null : (
              <BreakdownRow
                label={t("offers.vehicleMultiplier", {
                  factor: String(breakdown.vehicleMultiplierBp / 10_000).replace(".", ","),
                })}
                value=""
              />
            )}
            {breakdown.surcharges.map((surcharge) => (
              <BreakdownRow
                key={surcharge.code}
                label={
                  surcharge.code === "NIGHT"
                    ? t("offers.surchargeNight")
                    : t("offers.surchargeRemote")
                }
                value={money(surcharge.amountMinor)}
              />
            ))}
            {breakdown.minFareApplied ? (
              <BreakdownRow label={t("offers.minFare")} value="" />
            ) : null}
            {item.price.capApplied ? <BreakdownRow label={t("offers.cap")} value="" /> : null}
            <View style={styles.totalRow}>
              <Text style={styles.totalLabel}>{t("offers.total")}</Text>
              <Text style={styles.totalValue}>{money(price.totalMinor)}</Text>
            </View>
          </>
        )}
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

function BreakdownRow({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}): ReactElement {
  return (
    <View style={styles.breakdownRow}>
      <Text style={styles.breakdownLabel}>{label}</Text>
      {value.length === 0 ? null : <Text style={styles.breakdownValue}>{value}</Text>}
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
    gap: 10,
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
  legs: { flexDirection: "row", gap: 8 },
  leg: { flex: 1, borderRadius: 14, padding: 10, gap: 2 },
  legApproach: { backgroundColor: "#e3f2ee", borderWidth: 1, borderColor: "#b9ded4" },
  legTrip: { backgroundColor: "#eceae4", borderWidth: 1, borderColor: "#d8d3c8" },
  legHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  legDot: { width: 8, height: 8, borderRadius: 4 },
  legDotApproach: { backgroundColor: "#0e7c66" },
  legDotTrip: { backgroundColor: "#14201c" },
  legLabel: { flexShrink: 1, fontSize: 11, color: "#3d4a45", textAlign: align() },
  legValue: { fontSize: 17, fontWeight: "800", color: "#14201c", textAlign: align() },
  legEta: { fontSize: 11, color: "#5b6863", textAlign: align() },
  routeNote: { fontSize: 11, color: "#8a5200", textAlign: align() },
  priceRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  priceLabel: { fontSize: 14, color: "#3d4a45", textAlign: align() },
  priceValue: { fontSize: 26, fontWeight: "800", color: "#075e4e" },
  breakdown: {
    backgroundColor: "#ffffff",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#e3dfd5",
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 4,
  },
  breakdownRow: { flexDirection: "row", justifyContent: "space-between", gap: 10 },
  breakdownLabel: { flexShrink: 1, fontSize: 12, color: "#5b6863", textAlign: align() },
  breakdownValue: { fontSize: 12, fontWeight: "700", color: "#14201c" },
  breakdownNote: { fontSize: 12, color: "#5b6863", textAlign: align() },
  totalRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: "#e3dfd5",
    paddingTop: 6,
    marginTop: 2,
  },
  totalLabel: { fontSize: 13, fontWeight: "800", color: "#14201c", textAlign: align() },
  totalValue: { fontSize: 13, fontWeight: "800", color: "#075e4e" },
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
