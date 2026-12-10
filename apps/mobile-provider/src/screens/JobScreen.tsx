/**
 * The job screen: the transitions a provider drives, and the two actions that go with them.
 *
 * Three things are on this screen, and each is there because of a rule in the constitution:
 *
 *  1. THE NEXT STEP, one button. The state machine lives in `@roadhelp/shared` and the database
 *     enforces it (migration 007's trigger refuses an illegal UPDATE), so this screen asks the machine
 *     what is next (`api/job.ts`) and never hard-codes a sequence.
 *  2. THE NAVIGATION HAND-OFF, a URL the OS opens. The platform does not become a maps app
 *     (ADR-0008), and the URL carries the pickup's coordinates and nothing else — no request id, no
 *     customer name — because it lands in another app's history (docs/SECURITY.md §3-I).
 *  3. THE RELEASE, which puts the job back into dispatch. It is the quieter of the buttons because it
 *     is the uncommon path, and a provider who releases is not punished for it (the customer is simply
 *     re-matched, and never told a provider went away without being told why).
 *
 * There is deliberately NO "call the customer" button: no route in this API returns a customer's phone
 * number to a provider, and adding one would be a privacy decision about a phone number that is not
 * this phase's to make. It is recorded as a candidate with the rule it would have to follow
 * (docs/ASSUMPTIONS.md: revealed only to a provider holding the job, audited, and never cached).
 *
 * The position subscription is deliberately NOT a component of this screen: `useTracking` owns it, so
 * the fine, five-decimal, job-only tracking starts and stops with the state rather than with the
 * screen being on top.
 */

import { useEffect, useState, type ReactElement } from "react";
import { Linking, StyleSheet, Text } from "react-native";
import type { ProviderClass, RequestStatus } from "@roadhelp/shared";
import type { GeoPoint, RequestDetail } from "@roadhelp/api-client";
import { apiRequest } from "../api/session";
import { isHeld, nextStatus, shouldOfferNavigation } from "../api/job";
import { coordinateLabel, openNavigation } from "../api/navigation";
import { EmptyState, FactRow, PrimaryButton, Screen, align } from "../components/Screen";
import type { Translator } from "../i18n/messages";

export interface JobScreenProps {
  readonly t: Translator;
  /**
   * The provider's own class, read from their row. It decides whether arrival means LOADING.
   *
   * Null until the profile has been read: guessing `TOW_TRUCK` would send a vulcanisateur through a
   * loading step they do not have, so the screen withholds the next-step button instead.
   */
  readonly providerClass: ProviderClass | null;
  /** The request being worked, or null when there is none. */
  readonly requestId: string | null;
  /** The pickup, from the offer that was accepted. Null until one arrives. */
  readonly pickup: GeoPoint | null;
  /** Reports the request's own status, so the app stops fine-tracking once the job is done. */
  readonly onStatusChange: (status: RequestStatus) => void;
}

export function JobScreen({
  t,
  providerClass,
  requestId,
  pickup,
  onStatusChange,
}: JobScreenProps): ReactElement {
  const [request, setRequest] = useState<RequestDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  /** True when neither the https link nor `geo:` could be opened, so the screen says so. */
  const [navigationFailed, setNavigationFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const load = async (id: string): Promise<void> => {
    setFailed(false);
    try {
      const detail = await apiRequest((api) => api.readRequest(id));
      setRequest(detail);
      onStatusChange(detail.status);
    } catch {
      setFailed(true);
    }
  };

  useEffect(() => {
    if (requestId === null) {
      setRequest(null);
      return;
    }
    void load(requestId);
  }, [requestId]);

  async function refresh(): Promise<void> {
    if (requestId === null) return;
    setRefreshing(true);
    try {
      await load(requestId);
    } finally {
      setRefreshing(false);
    }
  }

  if (requestId === null || request === null) {
    return (
      <Screen title={t("job.title")} onRefresh={refresh} refreshing={refreshing}>
        <EmptyState body={failed ? t("common.offline") : t("job.none")} t={t} />
      </Screen>
    );
  }

  const status = request.status;
  // No class, no next step: the class is what decides LOADING vs IN_PROGRESS, and a wrong guess is a
  // wrong button (see the prop comment).
  const next = providerClass === null ? null : nextStatus(status, { providerClass });
  // Captured after the null guard above: an async closure closes over the WIDENED type, and the
  // component can re-render between the tap and the send.
  const heldId = requestId;

  /** Move the job forward one legal step. */
  async function advance(): Promise<void> {
    if (next === null) return;
    setBusy(true);
    setFailed(false);
    try {
      await apiRequest((api) => api.updateProviderJobStatus(heldId, { status: next }));
      // The update answers with the MOVE, not with the request: the authoritative row is re-read.
      const detail = await apiRequest((api) => api.readRequest(heldId));
      setRequest(detail);
      onStatusChange(detail.status);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  /** Release the job back to the search. */
  async function release(): Promise<void> {
    setBusy(true);
    setFailed(false);
    try {
      await apiRequest((api) => api.updateProviderJobStatus(heldId, { status: "CANCELLED" }));
      const detail = await apiRequest((api) => api.readRequest(heldId));
      setRequest(detail);
      onStatusChange(detail.status);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  /**
   * Open the OS's navigation on the pickup's coordinates.
   *
   * The https directions link is tried first, and `geo:` second. `canOpenURL` is deliberately not
   * consulted: on Android 11+ package visibility makes it answer false for a scheme the manifest does
   * not declare, so the old check turned a working phone into a dead button. If neither URL opens, the
   * screen shows a message and the coordinates stay on screen to read aloud.
   */
  async function navigate(): Promise<void> {
    if (pickup === null) return;
    setNavigationFailed(false);
    const outcome = await openNavigation(pickup, {
      openURL: (url) => Linking.openURL(url),
    });
    if (outcome === "failed") setNavigationFailed(true);
  }

  return (
    <Screen title={t("job.title")} onRefresh={refresh} refreshing={refreshing}>
      <FactRow label={t("job.status")} value={t(`status.${status}`)} />

      {pickup === null ? null : <Text style={styles.coordinates}>{coordinateLabel(pickup)}</Text>}

      {shouldOfferNavigation(status) && pickup !== null ? (
        <PrimaryButton
          label={t("job.navigate")}
          onPress={() => void navigate()}
          testID="job-navigate"
        />
      ) : null}

      {navigationFailed ? (
        <Text style={styles.failure} accessibilityLiveRegion="polite" testID="job-navigate-failed">
          {t("job.navigateUnavailable")}
        </Text>
      ) : null}

      {isHeld(status) && next !== null ? (
        <PrimaryButton
          label={t(`job.next.${next}`)}
          onPress={() => void advance()}
          disabled={busy}
          testID="job-advance"
        />
      ) : null}

      {isHeld(status) ? (
        <PrimaryButton
          label={t("job.release")}
          onPress={() => void release()}
          disabled={busy}
          tone="danger"
          testID="job-release"
        />
      ) : null}

      <Text style={styles.hint}>{t("job.locationHint")}</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  coordinates: { fontSize: 15, color: "#3d3a34", textAlign: align() },
  hint: { fontSize: 14, color: "#5c584f", textAlign: align() },
  failure: { fontSize: 15, color: "#b42318", textAlign: align() },
});
