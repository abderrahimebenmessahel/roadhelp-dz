/**
 * The provider app: four tabs, one session, ONE power control.
 *
 * THE FLOW (docs/ROADMAP.md Phase 4, docs/DESIGN.md):
 *   sign in → verification (Account) → on duty (bottom bar) → offer sheet → job → trips/earnings
 *
 * The rules that shape this file:
 *
 *  1. **A provider is not dispatched until an administrator has reviewed their documents.** The PENDING
 *     state is a real answer (Account shows what is owed), and the raised power control stays disabled
 *     while it applies.
 *  2. **Position follows the job, not the screen.** `useTracking` owns the subscription, and this file
 *     only tells it whether a job is held — so fine tracking stops when the job does, whichever tab is
 *     on top (docs/SECURITY.md §5).
 *  3. **Every number on screen is the server's.** Earnings, prices and rates are the API's own; nothing
 *     here computes any of them (AGENTS.md §6, ADR-0010).
 *  4. **The chrome is the bar, not a header.** There is no app header: the status screen's map owns the
 *     top of the screen, and the raised centre button is the only online control in the app.
 *
 * SAFE AREAS: `react-native-safe-area-context` supplies the real insets on Android edge-to-edge and
 * iOS, and the bottom bar adds the gesture inset under its labels.
 */

import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import type { Locale, ProviderClass, RequestStatus } from "@roadhelp/shared";
import { DEFAULT_LOCALE } from "./i18n/messages";
import type { AcceptedOffer, ProviderOffer } from "@roadhelp/api-client";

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
import { selectedProposalJob, type RestoredJob } from "./api/proposals";
import { unloadOfferSound } from "./api/feedback";
import { useTracking } from "./tracking/useTracking";
import { AuthScreen } from "./screens/AuthScreen";
import { HomeScreen } from "./screens/HomeScreen";
import { ActiveJobScreen } from "./screens/ActiveJobScreen";
import { TripsScreen } from "./screens/TripsScreen";
import { MoneyScreen } from "./screens/MoneyScreen";
import { AccountScreen } from "./screens/AccountScreen";
import { DevDiagnosticsScreen } from "./screens/DevDiagnosticsScreen";
import { WaitingPointsScreen } from "./screens/WaitingPointsScreen";
import type { Tab } from "./tabs";
import { BottomBar } from "./components/BottomBar";
import { ScreenErrorBoundary } from "./components/ScreenErrorBoundary";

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
  const [tab, setTab] = useState<Tab>("status");
  const [locale] = useState<Locale>(DEFAULT_LOCALE);
  const t = useMemo(() => translatorFor(locale), [locale]);

  // The provider's own facts, read once per session: their class decides whether an arrival means a
  // LOADING step, and their verification state decides whether they may be online at all.
  const [providerClass, setProviderClass] = useState<ProviderClass | null>(null);
  const [verified, setVerified] = useState(false);
  const [online, setOnline] = useState(false);
  const [availabilityBusy, setAvailabilityBusy] = useState(false);
  const [availabilityFailed, setAvailabilityFailed] = useState(false);
  /** The job this provider holds, from the proposal the customer selected. Null between jobs. */
  const [held, setHeld] = useState<RestoredJob | null>(null);
  /** The request's own status, reported by the job screen, so tracking stops when the job does. */
  const [heldStatus, setHeldStatus] = useState<RequestStatus | null>(null);
  /** The waiting-points sub-screen, reached from Account. */
  const [waiting, setWaiting] = useState(false);
  /** A navigation hand-off from the waiting-points list that could not open anything. */
  const [navigationFailed, setNavigationFailed] = useState(false);
  /** The development diagnostics sub-screen (last calls + connection check). */
  const [diagnostics, setDiagnostics] = useState(false);

  useEffect(() => {
    applyDirection(locale);
    const unsubscribe = onSessionChange(setSession);
    void restoreSession();
    return unsubscribe;
  }, [locale]);

  /**
   * A job the provider already holds when the app starts.
   *
   * `/providers/me/proposals` reports a SELECTED proposal with the request's held status and its EXACT
   * pickup, so a provider who closed the app mid-job comes back to the map of their job instead of a
   * screen that offers them new work. One read per session, and a later accept wins over a slow one.
   */
  const restoredFor = useRef<string | null>(null);
  useEffect(() => {
    if (session === null || restoredFor.current === session.user.id) return;
    restoredFor.current = session.user.id;
    void apiRequest((api) => api.listProviderProposals())
      .then((read) => {
        const job = selectedProposalJob(read.proposals);
        if (job === null) return;
        // `??` keeps a job the provider accepted while this read was in flight.
        setHeld((previous) => previous ?? job);
        setHeldStatus((previous) => previous ?? job.status);
      })
      .catch(() => {
        // The status screen polls the same route; a failed restore must not block the app.
      });
  }, [session]);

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
    // A sign-in after this must restore that session's job, not trust the signed-out one's read.
    restoredFor.current = null;
    await signOut();
  }

  function finishJob(): void {
    setHeld(null);
    setHeldStatus(null);
    setTab("status");
  }

  async function openWaitingNavigation(lat: number, lng: number): Promise<void> {
    const outcome = await openNavigation({ lat, lng }, { openURL: (url) => Linking.openURL(url) });
    setNavigationFailed(outcome === "failed");
  }

  // The JOB SCREEN IS DRIVEN BY `held`, not by a status that has not loaded yet. After accept the
  // server's answer sets `heldStatus` in the same batch, but a slow read must never leave the
  // provider staring at the offer sheet for a job they already own.
  const inJob = held !== null;
  const providerPosition = tracking.lastFix;

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      {tracking.denied ? (
        <Text style={styles.warning} testID="tracking-denied">
          {t("job.locationOff")}
        </Text>
      ) : null}
      {navigationFailed ? (
        <Text style={styles.warning} accessibilityLiveRegion="polite" testID="navigation-failed">
          {t("job.navigateUnavailable")}
        </Text>
      ) : null}
      {availabilityFailed ? (
        <Text style={styles.warning} accessibilityLiveRegion="polite" testID="availability-failed">
          {t("status.availabilityFailed")}
        </Text>
      ) : null}

      <View style={styles.body}>
        {tab === "status" ? (
          inJob ? (
            <ScreenErrorBoundary t={t} scope="active-job">
              <ActiveJobScreen
                t={t}
                locale={locale}
                providerClass={providerClass}
                requestId={held.requestId}
                pickup={held.pickup}
                destination={held.destination}
                provider={providerPosition}
                onStatusChange={setHeldStatus}
                onFinished={finishJob}
              />
            </ScreenErrorBoundary>
          ) : (
            <ScreenErrorBoundary t={t} scope="status-map">
              <HomeScreen
                t={t}
                locale={locale}
                verified={verified}
                online={online}
                provider={providerPosition}
                onOpenAccount={() => setTab("account")}
                onAccepted={(offer: ProviderOffer, accepted: AcceptedOffer) => {
                  // The SELECTED proposal is the job: its status opens the job screen in the same
                  // render, and its exact points are the server's own (the offer's were coarsened).
                  setHeld({
                    requestId: accepted.requestId,
                    pickup: accepted.pickup ?? offer.pickup,
                    destination: accepted.destination ?? offer.destination,
                    status: accepted.status,
                  });
                  setHeldStatus(accepted.status);
                  setTab("status");
                }}
              />
            </ScreenErrorBoundary>
          )
        ) : null}

        {tab === "trips" ? <TripsScreen t={t} locale={locale} /> : null}

        {tab === "earnings" ? <MoneyScreen t={t} locale={locale} /> : null}

        {tab === "account" ? (
          diagnostics ? (
            <DevDiagnosticsScreen t={t} onBack={() => setDiagnostics(false)} />
          ) : waiting ? (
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
              onOpenDiagnostics={() => setDiagnostics(true)}
              onSignOut={() => void leave()}
            />
          )
        ) : null}
      </View>

      <BottomBar
        t={t}
        active={tab}
        online={online}
        powerBusy={availabilityBusy}
        powerDisabled={!verified}
        onTogglePower={(next) => void toggleAvailability(next)}
        bottomInset={insets.bottom}
        onSelect={(entry) => {
          setTab(entry);
          if (entry !== "account") {
            setWaiting(false);
            setDiagnostics(false);
          }
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#f6f5f1" },
  body: { flex: 1 },
  warning: {
    padding: 8,
    backgroundColor: "#fff3dc",
    color: "#8a5200",
    textAlign: "center",
    fontSize: 12,
  },
});
