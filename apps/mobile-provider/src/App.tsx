/**
 * The provider app: five tabs, one session, one availability toggle.
 *
 * THE FLOW (docs/ROADMAP.md Phase 4, backlog B-15):
 *   sign in → verification (documents) → online → offers → job → money
 *
 * The three rules that shape this file:
 *
 *  1. **A provider is not dispatched until an administrator has reviewed their documents.** The PENDING
 *     state is not a loading spinner and not an error: it is a real answer the app shows with the list
 *     of what is still owed (docs/API-DESIGN.md §2), and the availability toggle stays off while it
 *     applies.
 *  2. **Position follows the job, not the screen.** `useTracking` owns the subscription, and this file
 *     only tells it whether a job is held — so the fine tracking stops when the job does, whichever
 *     tab the provider is looking at (docs/SECURITY.md §5).
 *  3. **Every number on screen is the server's.** Earnings come from the API's own total; the price on
 *     an offer is the frozen snapshot; nothing here computes either (AGENTS.md §6, ADR-0010).
 *
 * Four tabs and no navigation library: this app has one stack, and a routing library would be a
 * dependency for a `useState`.
 */

import { useEffect, useMemo, useState, type ReactElement } from "react";
import { Linking, Platform, StatusBar, StyleSheet, Switch, Text, View } from "react-native";
import type { Locale, ProviderClass, RequestStatus } from "@roadhelp/shared";
import { DEFAULT_LOCALE } from "./i18n/messages";
import type { GeoPoint, ProviderOffer } from "@roadhelp/api-client";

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
import { useTracking } from "./tracking/useTracking";
import { AuthScreen } from "./screens/AuthScreen";
import { JobScreen } from "./screens/JobScreen";
import { MoneyScreen } from "./screens/MoneyScreen";
import { OffersScreen } from "./screens/OffersScreen";
import { StatusScreen } from "./screens/StatusScreen";
import { WaitingPointsScreen } from "./screens/WaitingPointsScreen";
import { TABS, type Tab } from "./tabs";

export function App(): ReactElement {
  const [session, setSession] = useState<Session | null>(currentSession);
  const [tab, setTab] = useState<Tab>("offers");
  const [locale] = useState<Locale>(DEFAULT_LOCALE);
  const t = useMemo(() => translatorFor(locale), [locale]);

  // The provider's own facts, read once per session: their class decides whether an arrival means a
  // LOADING step, and their verification state decides whether they may be online at all.
  const [providerClass, setProviderClass] = useState<ProviderClass | null>(null);
  const [verified, setVerified] = useState(false);
  const [online, setOnline] = useState(false);
  /** True while the availability request is in flight: the switch must not accept a second guess. */
  const [availabilityBusy, setAvailabilityBusy] = useState(false);
  /** True when the last availability change failed, so the screen says so instead of lying. */
  const [availabilityFailed, setAvailabilityFailed] = useState(false);
  /** True when the last navigation hand-off could not open anything, so the screen says so. */
  const [navigationFailed, setNavigationFailed] = useState(false);
  /** The job this provider holds, from the offer they accepted. Null between jobs. */
  const [held, setHeld] = useState<ProviderOffer | null>(null);
  /**
   * The request's own status, reported by the job screen.
   *
   * `held` alone cannot say whether the job is still being worked: it is set when the offer is
   * accepted and only cleared on release, so after DONE the app would keep fine-tracking a provider
   * who is already free. The state machine answers instead (docs/SECURITY.md §5).
   */
  const [heldStatus, setHeldStatus] = useState<RequestStatus | null>(null);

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
        // A PENDING or SUSPENDED provider is never dispatched, so the app does not let them turn the
        // toggle on (the server's own eligibility rule enforces it again on every dispatch round).
        if (verification.providerStatus !== "VERIFIED") setOnline(false);
      })
      .catch(() => {
        setVerified(false);
      });
  }, [session]);

  // The tracking the platform needs, decided by two facts and nothing else: the provider is on duty,
  // and the state machine says they are still holding a job (not merely that they once accepted one).
  const tracking = useTracking({
    online,
    holdingJob: held !== null && heldStatus !== null && isHeld(heldStatus),
  });

  if (session === null) {
    return (
      <View style={styles.screen}>
        <AuthScreen
          t={t}
          onSignedIn={(next) => {
            setSession(next);
          }}
        />
      </View>
    );
  }

  const pickup: GeoPoint | null = held?.pickup ?? null;

  /**
   * Hand the point to the OS, https first and `geo:` second.
   *
   * No `canOpenURL`: on Android 11+ it answers false for a scheme the manifest does not declare, which
   * is exactly why the button used to do nothing. If BOTH URLs fail the screen shows the message — a
   * tap that produces no visible answer is the bug this replaces.
   */
  async function openNavigationTo(lat: number, lng: number): Promise<void> {
    const outcome = await openNavigation({ lat, lng }, { openURL: (url) => Linking.openURL(url) });
    setNavigationFailed(outcome === "failed");
  }

  /**
   * Ask the server to put this provider on or off duty, and show what it ANSWERED.
   *
   * Never an optimistic flip: only a VERIFIED provider is dispatchable, and the server re-checks that
   * on every round. If the request fails, the switch stays where it was and the screen says so — a
   * toggle that reports "online" while the platform still considers you offline is a lie with a
   * customer on the other end of it.
   */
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
    // Local state first: the signed-out screen must not inherit the previous provider's job, status
    // or duty state while the server call is in flight.
    setHeld(null);
    setHeldStatus(null);
    setOnline(false);
    setProviderClass(null);
    setVerified(false);
    await signOut();
  }

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <Text style={styles.title} accessibilityRole="header">
          {t("app.title")}
        </Text>
        <View style={styles.online}>
          <Text style={styles.onlineLabel}>
            {online ? t("status.online") : t("status.offline")}
          </Text>
          <Switch
            value={online}
            // Disabled until the provider is VERIFIED: a provider whose documents have not been
            // reviewed is not someone the platform can dispatch to, and a toggle that said otherwise
            // would be a lie the app tells about its own rules. Also disabled mid-flight so a second
            // tap cannot race the first.
            disabled={!verified || availabilityBusy}
            onValueChange={(next) => void toggleAvailability(next)}
            accessibilityLabel={online ? t("status.goOffline") : t("status.goOnline")}
            testID="online-toggle"
          />
        </View>
      </View>

      {availabilityFailed ? (
        <Text style={styles.warning}>{t("status.availabilityFailed")}</Text>
      ) : null}

      {tracking.denied ? <Text style={styles.warning}>{t("job.locationOff")}</Text> : null}

      {navigationFailed ? (
        <Text style={styles.warning} accessibilityLiveRegion="polite" testID="navigation-failed">
          {t("job.navigateUnavailable")}
        </Text>
      ) : null}

      <View style={styles.body}>
        {tab === "status" ? <StatusScreen t={t} locale={locale} /> : null}
        {tab === "offers" ? (
          <OffersScreen
            t={t}
            locale={locale}
            onAccepted={(offer) => {
              // The offer the server accepted is the job: it carries the request id the job screen
              // moves forward and the pickup the navigation hand-off opens.
              setHeld(offer);
              setHeldStatus(null);
              setTab("job");
            }}
            onLost={() => {
              setHeld(null);
              setHeldStatus(null);
            }}
          />
        ) : null}
        {tab === "job" ? (
          <JobScreen
            t={t}
            providerClass={providerClass}
            requestId={held?.requestId ?? null}
            pickup={pickup}
            onStatusChange={setHeldStatus}
          />
        ) : null}
        {tab === "money" ? <MoneyScreen t={t} locale={locale} /> : null}
        {tab === "waiting" ? (
          <WaitingPointsScreen
            t={t}
            onNavigate={(lat, lng) => {
              void openNavigationTo(lat, lng);
            }}
          />
        ) : null}
      </View>

      <View style={styles.tabs}>
        {TABS.map((entry) => (
          <Text
            key={entry}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === entry }}
            onPress={() => setTab(entry)}
            style={[styles.tab, tab === entry ? styles.tabActive : undefined]}
          >
            {t(`tab.${entry}`)}
          </Text>
        ))}
        <Text
          accessibilityRole="button"
          onPress={() => void leave()}
          style={styles.signOut}
          testID="sign-out"
        >
          {t("auth.signOut")}
        </Text>
      </View>
    </View>
  );
}

// Android draws the app under the status bar (edge-to-edge on API 35), so the root reserves the inset
// here, once. The screens' own SafeAreaView covers iOS; this keeps the header readable on Android.
const androidStatusBarInset = Platform.OS === "android" ? (StatusBar.currentHeight ?? 24) : 0;

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#f7f4ef", paddingTop: androidStatusBarInset },
  header: {
    padding: 16,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: "#0b4f4a",
  },
  title: { fontSize: 20, fontWeight: "700", color: "#ffffff" },
  online: { flexDirection: "row", alignItems: "center", gap: 8 },
  onlineLabel: { fontSize: 15, color: "#d9efec" },
  warning: { padding: 12, backgroundColor: "#fdeceb", color: "#b42318", textAlign: "center" },
  body: { flex: 1 },
  tabs: {
    flexDirection: "row",
    borderTopWidth: 1,
    borderTopColor: "#d8d2c7",
    backgroundColor: "#ffffff",
  },
  tab: {
    flex: 1,
    minHeight: 56,
    paddingVertical: 16,
    textAlign: "center",
    fontSize: 15,
    color: "#5c584f",
  },
  tabActive: { color: "#0b4f4a", fontWeight: "700" },
  signOut: {
    paddingHorizontal: 16,
    minHeight: 56,
    paddingVertical: 18,
    fontSize: 14,
    color: "#5c584f",
  },
});
