/**
 * The home screen: the map, the online control, and the one thing that interrupts both — an offer.
 *
 * WHY THE MAP IS THE BACKGROUND AND NOT A CARD: a provider decides whether to accept by where the job
 * is. The old app asked them to read coordinates in a list. The map is also the screen's answer to
 * "am I working?": when the provider is online the map is live, when offline the control turns heavy
 * and dark and the offers stop.
 *
 * THE OFFER IS A SHEET OVER THE MAP (OfferSheet.tsx). It arrives with a haptic and a short two-tone
 * sound; the countdown is the server's deadline. Accepting hands the offer to the app, which switches
 * to the active job; declining removes it locally and the next poll brings whatever remains.
 */

import { useEffect, useRef, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useNetInfo } from "@react-native-community/netinfo";
import { Ionicons } from "@expo/vector-icons";
import type { Locale } from "@roadhelp/shared";
import type { ProviderOffer } from "@roadhelp/api-client";
import { apiRequest } from "../api/session";
import { firstAnswerable, isLostRace } from "../api/offers";
import { alertNewOffer, loadOfferSound } from "../api/feedback";
import { MapCanvas } from "../map/MapCanvas";
import { OfferSheet } from "./OfferSheet";
import type { Translator } from "../i18n/messages";
import { align } from "../components/Screen";

/** The poll cadence while on duty. The route is budgeted at 120/minute (KL-29). */
const OFFER_POLL_MS = 10_000;

export interface HomeScreenProps {
  readonly t: Translator;
  readonly locale: Locale;
  /** Only a VERIFIED provider may go on duty; the switch is disabled until then. */
  readonly verified: boolean;
  readonly online: boolean;
  readonly availabilityBusy: boolean;
  readonly availabilityFailed: boolean;
  readonly onToggleAvailability: (next: boolean) => void;
  readonly onAccepted: (offer: ProviderOffer) => void;
}

export function HomeScreen({
  t,
  locale,
  verified,
  online,
  availabilityBusy,
  availabilityFailed,
  onToggleAvailability,
  onAccepted,
}: HomeScreenProps): ReactElement {
  const [offers, setOffers] = useState<readonly ProviderOffer[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [lost, setLost] = useState(false);
  const [failed, setFailed] = useState(false);
  const net = useNetInfo();
  const lastAlerted = useRef<string | null>(null);

  // A tick a second: the countdown is the whole point of the sheet. Cleared on unmount.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    loadOfferSound();
  }, []);

  /** Poll the offers while on duty. Offline keeps the last list: the server decides what is real. */
  useEffect(() => {
    if (!online) {
      setOffers([]);
      return;
    }
    let cancelled = false;
    const poll = async (): Promise<void> => {
      try {
        const read = await apiRequest((api) => api.listProviderOffers());
        if (!cancelled) {
          setOffers(read.offers);
          setLost(false);
        }
      } catch {
        // Keep the last list; a network blip must not hide a live offer.
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), OFFER_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [online]);

  const current = firstAnswerable(offers, now);

  // One alert per offer id: a re-render or a poll must not re-ring the same job.
  useEffect(() => {
    const id = current?.offer.offerId ?? null;
    if (id !== null && id !== lastAlerted.current) {
      lastAlerted.current = id;
      void alertNewOffer();
    }
  }, [current?.offer.offerId]);

  async function accept(offer: ProviderOffer): Promise<void> {
    setBusy(true);
    setFailed(false);
    try {
      await apiRequest((api) => api.acceptOffer(offer.offerId));
      onAccepted(offer);
    } catch (cause) {
      if (isLostRace(cause)) {
        setOffers((previous) => previous.filter((entry) => entry.offerId !== offer.offerId));
        setLost(true);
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
      setOffers((previous) => previous.filter((entry) => entry.offerId !== offer.offerId));
    } catch (cause) {
      if (isLostRace(cause)) setLost(true);
      else setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.screen}>
      <MapCanvas
        pickup={current?.offer.pickup ?? null}
        connector={current?.offer.pickup ?? null}
        unavailableLabel={t("map.unavailable")}
      />

      <View style={styles.overlayTop} pointerEvents="box-none">
        {net.isConnected === false ? (
          <View style={styles.notice} testID="offline-banner" accessibilityLiveRegion="polite">
            <Ionicons name="cloud-offline-outline" size={16} color="#8a5200" />
            <Text style={styles.noticeText}>{t("status.offlineBanner")}</Text>
          </View>
        ) : null}
        {!verified ? (
          <View style={[styles.notice, styles.noticeWarn]} testID="verification-notice">
            <Ionicons name="shield-outline" size={16} color="#8a5200" />
            <Text style={styles.noticeText}>{t("status.notVerified")}</Text>
          </View>
        ) : null}
        {lost ? (
          <View style={[styles.notice, styles.noticeError]} accessibilityLiveRegion="polite">
            <Text style={styles.noticeText}>{t("offers.taken")}</Text>
          </View>
        ) : null}
      </View>

      <View style={styles.overlayBottom} pointerEvents="box-none">
        <View style={styles.dutyCard}>
          <Text style={styles.dutyTitle} accessibilityRole="header">
            {online ? t("home.onDutyTitle") : t("home.offDutyTitle")}
          </Text>
          <Text style={styles.dutyHint}>{t("home.dutyHint")}</Text>
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel={online ? t("status.goOffline") : t("status.goOnline")}
            accessibilityState={{
              checked: online,
              disabled: !verified || availabilityBusy,
            }}
            testID="online-toggle"
            onPress={() => {
              if (verified && !availabilityBusy) onToggleAvailability(!online);
            }}
            style={[styles.dutyButton, online ? styles.dutyOn : styles.dutyOff]}
          >
            <View style={styles.dutyState}>
              <Ionicons
                name={online ? "radio-outline" : "power-outline"}
                size={24}
                color="#ffffff"
              />
              <Text style={styles.dutyLabel}>
                {online ? t("status.online") : t("status.offline")}
              </Text>
            </View>
            <View style={styles.switch} accessibilityElementsHidden>
              <View style={[styles.switchKnob, online ? styles.switchKnobOn : undefined]} />
            </View>
          </Pressable>
          {availabilityFailed ? (
            <Text style={styles.failure} accessibilityLiveRegion="polite">
              {t("status.availabilityFailed")}
            </Text>
          ) : null}
          {!verified ? <Text style={styles.note}>{t("status.verifiedOnly")}</Text> : null}
        </View>
      </View>

      {current === null ? null : (
        <OfferSheet
          offer={current}
          t={t}
          locale={locale}
          busy={busy}
          failed={failed}
          onAccept={(offer) => void accept(offer)}
          onDecline={(offer) => void decline(offer)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#e6ece3" },
  overlayTop: { position: "absolute", left: 12, right: 12, top: 12, gap: 8 },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#dcd8ce",
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  noticeWarn: { backgroundColor: "#fff3dc", borderColor: "#f0cf97" },
  noticeError: { backgroundColor: "#fdeceb", borderColor: "#f2b8b4" },
  noticeText: { flexShrink: 1, fontSize: 12, color: "#3d4a45", textAlign: align() },
  overlayBottom: { position: "absolute", left: 12, right: 12, bottom: 12 },
  dutyCard: {
    backgroundColor: "#ffffff",
    borderRadius: 24,
    borderWidth: 1,
    borderColor: "#dcd8ce",
    padding: 14,
    gap: 10,
  },
  dutyTitle: { fontSize: 17, fontWeight: "800", color: "#14201c", textAlign: align() },
  dutyHint: { fontSize: 12, color: "#5b6863", lineHeight: 18, textAlign: align() },
  dutyButton: {
    minHeight: 64,
    borderRadius: 20,
    paddingHorizontal: 20,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  dutyOn: { backgroundColor: "#0e7c66" },
  dutyOff: { backgroundColor: "#2a3330" },
  dutyState: { flexDirection: "row", alignItems: "center", gap: 10 },
  dutyLabel: { fontSize: 18, fontWeight: "800", color: "#ffffff" },
  switch: {
    width: 52,
    height: 30,
    borderRadius: 15,
    backgroundColor: "rgba(255,255,255,0.28)",
    padding: 3,
    justifyContent: "center",
  },
  switchKnob: { width: 24, height: 24, borderRadius: 12, backgroundColor: "#ffffff" },
  switchKnobOn: { alignSelf: "flex-end" },
  failure: { fontSize: 13, color: "#b3261e", textAlign: align() },
  note: { fontSize: 12, color: "#5b6863", textAlign: align() },
});
