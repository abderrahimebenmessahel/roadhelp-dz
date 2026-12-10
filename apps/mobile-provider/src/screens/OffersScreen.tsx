/**
 * The offers screen: the one screen with a deadline.
 *
 * THE CONCURRENCY RULE (ADR-0015): exactly one provider wins an offer, and the winner is decided by
 * one transactional guarded UPDATE in the DATABASE — not by application code, and not by this screen.
 * Two providers who both press accept in the same second produce one 200 and one 409
 * (`offer_already_taken`), and the loser's screen must say "another provider took it" rather than
 * "something went wrong", because that is what actually happened.
 *
 * So this screen's accept is optimistic and its failure is specific: it sends, and it says what the
 * server said. It never re-sends on a failure, because a retry after a lost race is a request to take
 * a job that was never available.
 *
 * The countdown is the server's own `expiresAt` (see `api/offers.ts`), so an offer the provider is too
 * late for shows as expired instead of as a button that will be refused.
 */

import { useEffect, useState, type ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Locale } from "@roadhelp/shared";
import type { ProviderOffer } from "@roadhelp/api-client";
import { apiRequest } from "../api/session";
import { countdownLabel, firstAnswerable, isLostRace, openOffer } from "../api/offers";
import { EmptyState, FactRow, PrimaryButton, Screen, align } from "../components/Screen";
import { formatMinorUnits } from "../api/history";
import { formatDistance, formatEta } from "../api/format";
import type { Translator } from "../i18n/messages";

export interface OffersScreenProps {
  readonly t: Translator;
  readonly locale: Locale;
  /**
   * Called with the accepted offer, so the app can hold it as the job: the offer carries the request
   * id the job screen moves forward and the pickup the navigation hand-off opens.
   */
  readonly onAccepted: (offer: ProviderOffer) => void;
  /** Called when the offer was lost, so the app can explain it. */
  readonly onLost: () => void;
}

export function OffersScreen({ t, locale, onAccepted, onLost }: OffersScreenProps): ReactElement {
  const [offers, setOffers] = useState<readonly ProviderOffer[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [lost, setLost] = useState(false);
  /** A failure that is NOT a lost race (no network, a 5xx): the offer may still be answerable. */
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // A tick a second, because a countdown is the whole point of this screen. Stopped on unmount: a
  // timer left running is a battery leak, and this app is on a phone.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  /**
   * Poll the offers. The route is budgeted (KL-29), and the app polls it once on entry.
   *
   * An offline poll keeps the last list: the accept button is still there, and the driver can try it —
   * the server's own answer decides what happens.
   */
  async function load(): Promise<void> {
    try {
      const read = await apiRequest((api) => api.listProviderOffers());
      setOffers(read.offers);
    } catch {
      // Keep the last list; see above.
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function refresh(): Promise<void> {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }

  const current = firstAnswerable(offers, now);

  async function accept(offer: ProviderOffer): Promise<void> {
    setBusy(true);
    setFailed(false);
    try {
      await apiRequest((api) => api.acceptOffer(offer.offerId));
      onAccepted(offer);
    } catch (cause) {
      // A 409 here is the guarded UPDATE refusing: another provider accepted first. It is NOT a
      // generic failure, and the screen says so (ADR-0015) - and a lost race is not something to
      // retry, because the job was never available to this provider. Any OTHER failure (no network,
      // a 5xx) may still have reached the server, so it is reported as such and the offer is kept:
      // tapping again either wins or learns the race was lost, which is the truth either way.
      if (isLostRace(cause)) {
        setLost(true);
        onLost();
      } else {
        setFailed(true);
      }
    } finally {
      setBusy(false);
    }
  }

  async function decline(offer: ProviderOffer): Promise<void> {
    setBusy(true);
    setFailed(false);
    try {
      await apiRequest((api) => api.declineOffer(offer.offerId, { reason: "OTHER" }));
      setOffers(offers.filter((entry) => entry.offerId !== offer.offerId));
    } catch (cause) {
      // The offer is gone either way, but WHY matters to the provider deciding whether to drive:
      // another provider took it (a lost race) is not a connection problem.
      if (isLostRace(cause)) setLost(true);
      else setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen title={t("offers.title")} onRefresh={refresh} refreshing={refreshing}>
      {lost ? (
        <EmptyState body={`${t("offers.taken")} — ${t("offers.takenBody")}`} t={t} />
      ) : failed ? (
        <EmptyState body={t("common.offline")} t={t} />
      ) : current === null ? (
        <EmptyState body={t("offers.empty")} t={t} />
      ) : (
        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.problem}>{t(`problem.${current.offer.problemType}`)}</Text>
            <Text style={styles.countdown} testID="offer-countdown">
              {countdownLabel(current.remainingMs)}
            </Text>
          </View>
          <FactRow
            label={t("offers.price")}
            value={formatMinorUnits(
              current.offer.price.totalMinor,
              current.offer.price.currency,
              locale,
            )}
          />
          <FactRow
            label={t("offers.distance")}
            value={
              current.offer.distanceMeters === null
                ? t("common.unknown")
                : formatDistance(current.offer.distanceMeters, locale)
            }
          />
          <FactRow
            label={t("offers.eta")}
            value={
              current.offer.etaSeconds === null
                ? t("common.unknown")
                : formatEta(current.offer.etaSeconds, locale)
            }
          />
          <PrimaryButton
            label={t("offers.accept")}
            onPress={() => void accept(current.offer)}
            disabled={busy || current.expired}
            testID="offer-accept"
          />
          <PrimaryButton
            label={t("offers.decline")}
            onPress={() => void decline(current.offer)}
            disabled={busy}
            tone="danger"
            testID="offer-decline"
          />
        </View>
      )}
      {offers.length > 1 ? (
        <Text style={styles.more}>
          {t("offers.expiresIn")}: {String(offers.length)}
        </Text>
      ) : null}
    </Screen>
  );
}

/** The OTHER offers, listed below the primary one, so a provider can see what else is waiting. */
export function OtherOffers({
  offers,
  now,
  t,
}: {
  readonly offers: readonly ProviderOffer[];
  readonly now: number;
  readonly t: Translator;
}): ReactElement {
  return (
    <View>
      {offers.slice(1).map((offer) => {
        const entry = openOffer(offer, now);
        return (
          <View key={offer.offerId} style={styles.card}>
            <Text style={styles.problem}>{t(`problem.${offer.problemType}`)}</Text>
            <Text style={styles.countdown}>{countdownLabel(entry.remainingMs)}</Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 14,
    gap: 10,
    backgroundColor: "#ffffff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#d8d2c7",
  },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  problem: { fontSize: 17, fontWeight: "700", color: "#1c1b19", textAlign: align() },
  countdown: { fontSize: 20, fontWeight: "700", color: "#b42318" },
  more: { fontSize: 14, color: "#5c584f", textAlign: align() },
});
