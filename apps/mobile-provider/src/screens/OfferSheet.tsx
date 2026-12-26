/**
 * The incoming offer, as a bottom sheet — and, after it is answered, the waiting card.
 *
 * WHY A SHEET AND NOT A CARD IN A LIST: an offer has a twenty-second window and it interrupts whatever
 * the provider is looking at. The sheet covers the map's lower half, keeps the route visible above it,
 * and puts the answers at thumb height.
 *
 * THE PRICING RULE (ADR-0017): the customer's reference price is the platform's; a provider may take
 * it, or ask for a whole-dinar price inside the band snapshotted on the offer. The input starts at the
 * reference, the client checks the band before sending, and the server checks it again. A price the
 * band refuses is refused here first, with the range on screen.
 *
 * AFTER AN ANSWER THE SHEET DOES NOT NAVIGATE. It becomes "waiting for the customer": the proposal's
 * price, its own deadline, and one withdraw button. Only a SELECTED proposal becomes a job.
 *
 * TWO LEGS, TWO COLOURS — the same colours the map draws: green to the customer, ink to the
 * destination. Each leg shows its own distance and ETA, so "3 km" can never again be mistaken for the
 * trip when it was the approach (the price audit's finding, docs/PRICE-AUDIT.md).
 */

import { useEffect, useState, type ReactElement } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import type { Locale } from "@roadhelp/shared";
import type { OfferRoute, PriceSnapshot, ProviderOffer } from "@roadhelp/api-client";
import { countdownLabel, type OpenOffer } from "../api/offers";
import { failureMessageKey, type FailureKind } from "../api/failure";
import { formatDistance, formatEta, formatMoney } from "../api/format";
import { isPoint } from "../api/geo";
import {
  checkProposalPrice,
  initialProposalDzd,
  isUnusualProposal,
  priceProblemMessageKey,
  waitingPriceMinor,
} from "../api/proposals";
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
  readonly onAcceptReference: (offer: ProviderOffer) => void;
  readonly onPropose: (offer: ProviderOffer, priceDzd: number) => void;
  readonly onWithdraw: (offer: ProviderOffer) => void;
  readonly onDecline: (offer: ProviderOffer) => void;
  /** The window the ring starts full at. The API's own offers expire in 20 s. */
  readonly windowMs?: number;
}

/** Which action is in flight, so each button says "working" rather than all of them. */
type PendingAction = "reference" | "proposal" | "withdraw";

export function OfferSheet({
  offer,
  t,
  locale,
  busy,
  failure,
  route,
  routeFailed,
  onAcceptReference,
  onPropose,
  onWithdraw,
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
  const currency = price?.currency ?? "DZD";

  const [priceText, setPriceText] = useState(() => String(initialProposalDzd(item)));
  const [pending, setPending] = useState<PendingAction | null>(null);
  // A second tap is required for an unusual price; changing the price resets that confirmation.
  const [confirmUnusual, setConfirmUnusual] = useState(false);
  // The parent owns `busy`; when it comes back false the action that set `pending` has finished.
  useEffect(() => {
    if (!busy) setPending(null);
  }, [busy]);
  useEffect(() => {
    setConfirmUnusual(false);
  }, [priceText, item.offerId]);

  const waiting = item.status === "PROPOSED";
  const check = checkProposalPrice(priceText, item.range);
  const unusual = check.ok && isUnusualProposal(check.priceDzd, item);
  const expired = offer.expired;
  const disabled = busy || expired;

  const money = (minor: number | undefined): string =>
    price === undefined || minor === undefined || !Number.isFinite(minor)
      ? t("common.unknown")
      : formatMoney(minor, currency, locale);
  const marketMoney = (minor: number | null): string =>
    minor === null || !Number.isFinite(minor)
      ? t("common.dash")
      : formatMoney(minor, currency, locale);
  const knownDistance = (meters: number | null | undefined): string =>
    typeof meters === "number" && Number.isFinite(meters)
      ? formatDistance(meters, locale)
      : t("common.unknown");
  const knownEta = (seconds: number | null | undefined): string =>
    typeof seconds === "number" && Number.isFinite(seconds)
      ? formatEta(seconds, locale)
      : t("common.unknown");
  const rangeAvailable = item.range.maxDzd >= item.range.minDzd;

  return (
    <View style={styles.sheet} testID="offer-sheet" accessibilityViewIsModal>
      <View style={styles.grabber} />
      <View style={styles.head}>
        <View style={styles.headText}>
          <Text style={styles.title} accessibilityRole="header">
            {waiting ? t("offers.waitingTitle") : t("offers.incoming")}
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

      {waiting ? (
        <View style={styles.waiting} testID="offer-waiting">
          <View style={styles.priceRow}>
            <Text style={styles.priceLabel}>{t("offers.yourProposal")}</Text>
            <Text style={styles.priceValue} testID="offer-proposed-price">
              {money(waitingPriceMinor(item))}
            </Text>
          </View>
          <Text style={styles.waitingBody}>{t("offers.waitingBody")}</Text>
          <View style={styles.referenceRow}>
            <Text style={styles.referenceLabel}>{t("offers.referencePrice")}</Text>
            <Text style={styles.referenceValue} testID="offer-reference-price">
              {money(item.referencePriceMinor)}
            </Text>
          </View>
        </View>
      ) : (
        <>
          <View style={styles.priceRow}>
            <Text style={styles.priceLabel}>{t("offers.referencePrice")}</Text>
            <Text style={styles.priceValue} testID="offer-reference-price">
              {money(item.referencePriceMinor)}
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

          <View style={styles.market} testID="offer-market">
            <Text style={styles.marketLabel}>{t("offers.marketAverage")}</Text>
            {item.marketAverage === null ? (
              <Text style={styles.marketValue} testID="offer-market-value">
                {t("common.dash")}
              </Text>
            ) : (
              <View style={styles.marketRows}>
                <View style={styles.marketRow}>
                  <Text style={styles.marketKey}>{t("offers.marketMean")}</Text>
                  <Text style={styles.marketValue} testID="offer-market-value">
                    {marketMoney(item.marketAverage.meanTotalMinor)}
                  </Text>
                </View>
                <View style={styles.marketRow}>
                  <Text style={styles.marketKey}>{t("offers.marketMedian")}</Text>
                  <Text style={styles.marketValue}>
                    {marketMoney(item.marketAverage.medianTotalMinor)}
                  </Text>
                </View>
                {item.marketAverage.meanPerKmMinor !== null ? (
                  <View style={styles.marketRow}>
                    <Text style={styles.marketKey}>{t("offers.marketMeanPerKm")}</Text>
                    <Text style={styles.marketValue} testID="offer-market-per-km">
                      {marketMoney(item.marketAverage.meanPerKmMinor)}
                    </Text>
                  </View>
                ) : null}
                {item.marketAverage.medianPerKmMinor !== null ? (
                  <View style={styles.marketRow}>
                    <Text style={styles.marketKey}>{t("offers.marketMedianPerKm")}</Text>
                    <Text style={styles.marketValue}>
                      {marketMoney(item.marketAverage.medianPerKmMinor)}
                    </Text>
                  </View>
                ) : null}
              </View>
            )}
          </View>

          {item.range.enforced ? (
            rangeAvailable ? (
              <Text style={styles.range} testID="offer-range">
                {t("offers.allowedRange", {
                  min: formatMoney(item.range.minDzd * 100, currency, locale),
                  max: formatMoney(item.range.maxDzd * 100, currency, locale),
                })}
              </Text>
            ) : (
              <Text style={styles.range} testID="offer-range">
                {t("offers.proposalUnavailable")}
              </Text>
            )
          ) : (
            <Text style={styles.range} testID="offer-free-pricing">
              {t("offers.freePriceNote")}
            </Text>
          )}

          <View style={styles.inputRow}>
            <Text style={styles.inputLabel}>{t("offers.priceInputLabel")}</Text>
            <TextInput
              testID="offer-price-input"
              accessibilityLabel={t("offers.priceInputLabel")}
              value={priceText}
              onChangeText={setPriceText}
              editable={!disabled}
              keyboardType="number-pad"
              inputMode="numeric"
              style={[styles.input, disabled ? styles.inputDisabled : undefined]}
            />
          </View>

          {check.ok ? null : (
            <Text
              style={styles.validation}
              testID="offer-price-error"
              accessibilityLiveRegion="polite"
            >
              {t(priceProblemMessageKey(check.problem))}
            </Text>
          )}

          {unusual ? (
            <Text
              style={styles.unusual}
              testID="offer-unusual-warning"
              accessibilityLiveRegion="polite"
            >
              {t("offers.unusualPriceWarning")}
            </Text>
          ) : null}
        </>
      )}

      <Text style={styles.countdownText} accessibilityLiveRegion="polite">
        {waiting ? t("offers.proposalExpiresIn") : t("offers.expiresIn")}{" "}
        {countdownLabel(offer.remainingMs)}
      </Text>

      {failure === null ? null : (
        <Text style={styles.failure} accessibilityLiveRegion="polite" testID="offer-failed">
          {t(failureMessageKey(failure))}
        </Text>
      )}

      {waiting ? (
        <View style={styles.actions}>
          <Text
            accessibilityRole="button"
            accessibilityLabel={t("offers.withdraw")}
            accessibilityState={{ disabled }}
            testID="offer-withdraw"
            onPress={() => {
              if (disabled) return;
              setPending("withdraw");
              onWithdraw(item);
            }}
            style={[styles.withdraw, disabled ? styles.disabled : undefined]}
          >
            {pending === "withdraw" && busy ? t("offers.withdrawing") : t("offers.withdraw")}
          </Text>
        </View>
      ) : (
        <View style={styles.actions}>
          <Text
            accessibilityRole="button"
            accessibilityLabel={t("offers.acceptReference")}
            accessibilityState={{ disabled }}
            testID="offer-accept-reference"
            onPress={() => {
              if (disabled) return;
              setPending("reference");
              onAcceptReference(item);
            }}
            style={[styles.accept, disabled ? styles.disabled : undefined]}
          >
            {pending === "reference" && busy ? t("offers.accepting") : t("offers.acceptReference")}
          </Text>
          <Text
            accessibilityRole="button"
            accessibilityLabel={t("offers.submitProposal")}
            accessibilityState={{ disabled: disabled || !check.ok }}
            testID="offer-propose"
            onPress={() => {
              if (disabled || !check.ok) return;
              if (unusual && !confirmUnusual) {
                setConfirmUnusual(true);
                return;
              }
              setPending("proposal");
              onPropose(item, check.priceDzd);
            }}
            style={[styles.propose, disabled || !check.ok ? styles.disabled : undefined]}
          >
            {pending === "proposal" && busy
              ? t("offers.submitting")
              : unusual && confirmUnusual
                ? t("offers.confirmUnusual")
                : t("offers.submitProposal")}
          </Text>
          <Text
            accessibilityRole="button"
            accessibilityLabel={t("offers.decline")}
            accessibilityState={{ disabled }}
            testID="offer-decline"
            onPress={() => {
              if (disabled) return;
              onDecline(item);
            }}
            style={styles.decline}
          >
            {t("offers.decline")}
          </Text>
        </View>
      )}
      <Text style={styles.fixed}>
        {waiting ? t("offers.waitingRule") : t("offers.pricingRule")}
      </Text>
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
  market: {
    backgroundColor: "#eceae4",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 4,
  },
  marketLabel: { fontSize: 12, fontWeight: "800", color: "#3d4a45", textAlign: align() },
  marketRows: { flexDirection: "row", gap: 14 },
  marketRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  marketKey: { fontSize: 11, color: "#5b6863" },
  marketValue: { fontSize: 12, fontWeight: "700", color: "#14201c" },
  range: { fontSize: 12, color: "#3d4a45", textAlign: align() },
  unusual: { fontSize: 12, color: "#8a3b12", textAlign: align(), fontWeight: "600" },
  inputRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  inputLabel: { flexShrink: 1, fontSize: 13, color: "#3d4a45", textAlign: align() },
  input: {
    minWidth: 120,
    flexGrow: 1,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#c9c4b8",
    backgroundColor: "#ffffff",
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 18,
    fontWeight: "800",
    color: "#14201c",
    textAlign: "center",
  },
  inputDisabled: { backgroundColor: "#eceae4", color: "#5c584f" },
  validation: { fontSize: 12, color: "#b3261e", textAlign: align() },
  waiting: {
    backgroundColor: "#ffffff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#b9ded4",
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
  },
  waitingBody: { fontSize: 12, lineHeight: 18, color: "#3d4a45", textAlign: align() },
  referenceRow: { flexDirection: "row", justifyContent: "space-between", gap: 10 },
  referenceLabel: { fontSize: 12, color: "#5b6863", textAlign: align() },
  referenceValue: { fontSize: 12, fontWeight: "700", color: "#14201c" },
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
  propose: {
    minHeight: 52,
    borderRadius: 16,
    backgroundColor: "#14201c",
    color: "#ffffff",
    fontSize: 16,
    fontWeight: "800",
    textAlign: "center",
    textAlignVertical: "center",
    overflow: "hidden",
    paddingVertical: 15,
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
  withdraw: {
    minHeight: 52,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#f2b8b4",
    backgroundColor: "#fdeceb",
    color: "#7a1d18",
    fontSize: 16,
    fontWeight: "800",
    textAlign: "center",
    textAlignVertical: "center",
    overflow: "hidden",
    paddingVertical: 15,
  },
  disabled: { backgroundColor: "#d8d2c7", color: "#5c584f" },
  fixed: { fontSize: 12, color: "#5b6863", textAlign: "center" },
});
