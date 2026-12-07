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
import { androidNavigationUrl, coordinateLabel, geoUrl } from "../api/navigation";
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

  useEffect(() => {
    if (requestId === null) {
      setRequest(null);
      return;
    }
    setFailed(false);
    void apiRequest((api) => api.readRequest(requestId))
      .then((detail) => {
        setRequest(detail);
        onStatusChange(detail.status);
      })
      .catch(() => setFailed(true));
  }, [requestId]);

  if (requestId === null || request === null) {
    return (
      <Screen title={t("job.title")}>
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
   * The native scheme is tried first because it starts turn-by-turn with no prompt; the `geo:` URI is
   * the fallback, because a device with no Google Maps installed will still have SOME maps app
   * registered for it. When neither resolves, the coordinates are on screen to read aloud instead —
   * a dead button is worse than a number.
   */
  async function navigate(): Promise<void> {
    if (pickup === null) return;
    if (await Linking.canOpenURL(androidNavigationUrl(pickup))) {
      await Linking.openURL(androidNavigationUrl(pickup));
      return;
    }
    if (await Linking.canOpenURL(geoUrl(pickup))) {
      await Linking.openURL(geoUrl(pickup));
      return;
    }
    setFailed(true);
  }

  return (
    <Screen title={t("job.title")}>
      <FactRow label={t("job.status")} value={t(`status.${status}`)} />

      {pickup === null ? null : <Text style={styles.coordinates}>{coordinateLabel(pickup)}</Text>}

      {shouldOfferNavigation(status) && pickup !== null ? (
        <PrimaryButton
          label={t("job.navigate")}
          onPress={() => void navigate()}
          testID="job-navigate"
        />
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
});
