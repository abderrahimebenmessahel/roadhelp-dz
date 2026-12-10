/**
 * The provider app: three tabs, one session, one duty switch.
 *
 * THE FLOW (docs/ROADMAP.md Phase 4, docs/DESIGN.md):
 *   sign in → verification (Account) → online (Home) → offer sheet → active job → earnings
 *
 * The rules that shape this file:
 *
 *  1. **A provider is not dispatched until an administrator has reviewed their documents.** The
 *     PENDING state is a real answer (Account shows what is owed), and the Home switch stays off
 *     while it applies.
 *  2. **Position follows the job, not the screen.** `useTracking` owns the subscription, and this file
 *     only tells it whether a job is held — so fine tracking stops when the job does, whichever tab
 *     is on top (docs/SECURITY.md §5).
 *  3. **Every number on screen is the server's.** Earnings and prices are the API's own; nothing here
 *     computes either (AGENTS.md §6, ADR-0010).
 *  4. **Three tabs, no navigation library.** Home/earnings/account is one stack's worth of choices; a
 *     routing dependency for a `useState` would be a dependency for nothing. Waiting points is a
 *     sub-screen of Account, reached by a row, not a fourth tab.
 *
 * SAFE AREAS: `react-native-safe-area-context` supplies the real insets on Android edge-to-edge and
 * iOS. The old app reserved `StatusBar.currentHeight`, which is Android-only and wrong on a notch.
 */

import { useEffect, useMemo, useState, type ReactElement } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import type { Locale, ProviderClass, RequestStatus } from "@roadhelp/shared";
import { DEFAULT_LOCALE } from "./i18n/messages";
import type { ProviderOffer } from "@roadhelp/api-client";

import { applyDirection } from "./components/Screen";
import { translatorFor } from "./i18n/messages";
import {
  apiRequest,
  currentSession,
  onSessionChange,
  restoreSession,
  signOut,
  type Session,
} from "./api/session";
import { openNavigation } from "./api/navigation";
import { isHeld } from "./api/job";
import { unloadOfferSound } from "./api/feedback";
import { useTracking } from "./tracking/useTracking";
import { AuthScreen } from "./screens/AuthScreen";
import { HomeScreen } from "./screens/HomeScreen";
import { ActiveJobScreen } from "./screens/ActiveJobScreen";
import { MoneyScreen } from "./screens/MoneyScreen";
import { AccountScreen } from "./screens/AccountScreen";
import { WaitingPointsScreen } from "./screens/WaitingPointsScreen";
import { TABS, type Tab } from "./tabs";

/** The root, with the provider that makes `useSafeAreaInsets` real. */
export function App(): ReactElement {
  return (
    <SafeAreaProvider>
      <AppShell />
    </SafeAreaProvider>
  );
}

function AppShell(): ReactElement {
  const insets = useSafeAreaInsets();
  const [session, setSession] = useState<Session | null>(currentSession);
  const [tab, setTab] = useState<Tab>("home");
  const [locale] = useState<Locale>(DEFAULT_LOCALE);
  const t = useMemo(() => translatorFor(locale), [locale]);

  // The provider's own facts, read once per session: their class decides whether an arrival means a
  // LOADING step, and their verification state decides whether they may be online at all.
  const [providerClass, setProviderClass] = useState<ProviderClass | null>(null);
  const [verified, setVerified] = useState(false);
  const [online, setOnline] = useState(false);
  const [availabilityBusy, setAvailabilityBusy] = useState(false);
  const [availabilityFailed, setAvailabilityFailed] = useState(false);
  /** The job this provider holds, from the offer they accepted. Null between jobs. */
  const [held, setHeld] = useState<ProviderOffer | null>(null);
  /** The request's own status, reported by the job screen, so tracking stops when the job does. */
  const [heldStatus, setHeldStatus] = useState<RequestStatus | null>(null);
  /** The waiting-points sub-screen, reached from Account. */
  const [waiting, setWaiting] = useState(false);
  /** A navigation hand-off from the waiting-points list that could not open anything. */
  const [navigationFailed, setNavigationFailed] = useState(false);

  useEffect(() => {
    applyDirection(locale);
    const unsubscribe = onSessionChange(setSession);
    void restoreSession();
    return unsubscribe;
  }, [locale]);

  useEffect(() => {
    if (session === null) return;
    void apiRequest((api) => api.getProviderVerification())
      .then((verification) => {
        setProviderClass(verification.providerClass);
        setVerified(verification.providerStatus === "VERIFIED");
        if (verification.providerStatus !== "VERIFIED") setOnline(false);
      })
      .catch(() => {
        setVerified(false);
      });
  }, [session]);

  // Fires when the app leaves this session; a sound player left open holds an audio session.
  useEffect(() => () => unloadOfferSound(), []);

  // The tracking the platform needs, decided by two facts and nothing else: on duty, and still
  // holding a job (not merely having once accepted one).
  const tracking = useTracking({
    online,
    holdingJob: held !== null && heldStatus !== null && isHeld(heldStatus),
  });

  if (session === null) {
    return (
      <View style={[styles.screen, { paddingTop: insets.top }]}>
        <AuthScreen
          t={t}
          onSignedIn={(next) => {
            setSession(next);
          }}
        />
      </View>
    );
  }

  async function toggleAvailability(next: boolean): Promise<void> {
    setAvailabilityBusy(true);
    setAvailabilityFailed(false);
    try {
      const stored = await apiRequest((api) => api.setProviderAvailability({ isOnline: next }));
      setOnline(stored.isOnline);
    } catch {
      setAvailabilityFailed(true);
    } finally {
      setAvailabilityBusy(false);
    }
  }

  async function leave(): Promise<void> {
    setHeld(null);
    setHeldStatus(null);
    setOnline(false);
    setProviderClass(null);
    setVerified(false);
    setWaiting(false);
    await signOut();
  }

  function finishJob(): void {
    setHeld(null);
    setHeldStatus(null);
    setTab("home");
  }

  async function openWaitingNavigation(lat: number, lng: number): Promise<void> {
    const outcome = await openNavigation({ lat, lng }, { openURL: (url) => Linking.openURL(url) });
    setNavigationFailed(outcome === "failed");
  }

  const inJob = held !== null && heldStatus !== null && isHeld(heldStatus);

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <View style={styles.brand}>
          <Ionicons name="shield-checkmark" size={22} color="#ffffff" />
          <Text style={styles.title} accessibilityRole="header">
            {t("app.title")}
          </Text>
        </View>
        <View
          style={[styles.pill, online ? styles.pillOn : styles.pillOff]}
          accessibilityLabel={online ? t("status.online") : t("status.offline")}
        >
          <View style={[styles.dot, online ? styles.dotOn : styles.dotOff]} />
          <Text style={styles.pillText}>{online ? t("status.online") : t("status.offline")}</Text>
        </View>
      </View>

      {tracking.denied ? <Text style={styles.warning}>{t("job.locationOff")}</Text> : null}
      {navigationFailed ? (
        <Text style={styles.warning} accessibilityLiveRegion="polite" testID="navigation-failed">
          {t("job.navigateUnavailable")}
        </Text>
      ) : null}

      <View style={styles.body}>
        {tab === "home" ? (
          inJob ? (
            <ActiveJobScreen
              t={t}
              locale={locale}
              providerClass={providerClass}
              requestId={held.requestId}
              pickup={held.pickup}
              onStatusChange={setHeldStatus}
              onFinished={finishJob}
            />
          ) : (
            <HomeScreen
              t={t}
              locale={locale}
              verified={verified}
              online={online}
              availabilityBusy={availabilityBusy}
              availabilityFailed={availabilityFailed}
              onToggleAvailability={(next) => void toggleAvailability(next)}
              onAccepted={(offer: ProviderOffer) => {
                setHeld(offer);
                setHeldStatus(null);
                setTab("home");
              }}
            />
          )
        ) : null}

        {tab === "earnings" ? <MoneyScreen t={t} locale={locale} /> : null}

        {tab === "account" ? (
          waiting ? (
            <WaitingPointsScreen
              t={t}
              onBack={() => setWaiting(false)}
              onNavigate={(lat, lng) => {
                void openWaitingNavigation(lat, lng);
              }}
            />
          ) : (
            <AccountScreen
              t={t}
              locale={locale}
              onOpenWaiting={() => setWaiting(true)}
              onSignOut={() => void leave()}
            />
          )
        ) : null}
      </View>

      <View style={[styles.tabs, { paddingBottom: Math.max(insets.bottom, 6) }]}>
        {TABS.map((entry) => (
          <Text
            key={entry}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === entry }}
            accessibilityLabel={t(`tab.${entry}`)}
            onPress={() => {
              setTab(entry);
              if (entry !== "account") setWaiting(false);
            }}
            testID={`tab-${entry}`}
            style={[styles.tab, tab === entry ? styles.tabActive : undefined]}
          >
            <Ionicons
              name={
                entry === "home"
                  ? tab === entry
                    ? "home"
                    : "home-outline"
                  : entry === "earnings"
                    ? tab === entry
                      ? "wallet"
                      : "wallet-outline"
                    : tab === entry
                      ? "person"
                      : "person-outline"
              }
              size={22}
              color={tab === entry ? "#075e4e" : "#5b6863"}
            />
            <Text style={[styles.tabLabel, tab === entry ? styles.tabLabelActive : undefined]}>
              {t(`tab.${entry}`)}
            </Text>
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#f6f5f1" },
  header: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: "#075e4e",
  },
  brand: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { fontSize: 18, fontWeight: "800", color: "#ffffff" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 30,
    paddingHorizontal: 10,
    borderRadius: 999,
  },
  pillOn: { backgroundColor: "rgba(255,255,255,0.16)" },
  pillOff: { backgroundColor: "rgba(0,0,0,0.20)" },
  dot: { width: 8, height: 8, borderRadius: 4 },
  dotOn: { backgroundColor: "#7fe3c8" },
  dotOff: { backgroundColor: "#ffb4a8" },
  pillText: { fontSize: 12, fontWeight: "700", color: "#ffffff" },
  warning: { padding: 10, backgroundColor: "#fff3dc", color: "#8a5200", textAlign: "center" },
  body: { flex: 1 },
  tabs: {
    flexDirection: "row",
    backgroundColor: "#ffffff",
    borderTopWidth: 1,
    borderTopColor: "#dcd8ce",
    paddingTop: 6,
  },
  tab: {
    flex: 1,
    minHeight: 54,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    borderRadius: 12,
  },
  tabActive: { backgroundColor: "#e3f2ee" },
  tabLabel: { fontSize: 11, fontWeight: "700", color: "#5b6863" },
  tabLabelActive: { color: "#075e4e" },
});
