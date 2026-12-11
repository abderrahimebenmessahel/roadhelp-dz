/**
 * The active job: the map, the route to the pickup, and ONE big action per state.
 *
 * THE ONE-ACTION RULE: a provider at the roadside must not choose between four buttons. The state
 * machine (`@roadhelp/shared`, enforced by the database) decides what the next legal step is, and the
 * screen shows exactly that step as the primary button. Release is secondary and quieter; call and
 * navigation are round icons in a row.
 *
 * THE SCREEN KEEPS THE PHONE AWAKE (`expo-keep-awake`): a tow driver watching the map between two
 * traffic lights should not have to unlock the phone to press "arrived". Keep-awake ends with the
 * component, which ends with the job.
 *
 * THE CALL BUTTON reads the customer's number from the API at press time. The route authorises the
 * read with the SAME proof this screen's status updates use (an ACCEPTED offer held on a live job),
 * and the number is never stored in state or shown.
 */

import { useEffect, useState, type ReactElement } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { useKeepAwake } from "expo-keep-awake";
import { Ionicons } from "@expo/vector-icons";
import type { ProviderClass, RequestStatus } from "@roadhelp/shared";
import type { GeoPoint, RequestDetail } from "@roadhelp/api-client";
import { apiRequest } from "../api/session";
import { isHeld, nextStatus, shouldOfferNavigation } from "../api/job";
import { coordinateLabel, openNavigation } from "../api/navigation";
import { callCustomer } from "../api/contact";
import { DEFAULT_MAP_CENTER, MapCanvas } from "../map/MapCanvas";
import { FactRow, EmptyState, Screen, align } from "../components/Screen";
import type { Translator } from "../i18n/messages";
import type { Locale } from "@roadhelp/shared";
import { formatMinorUnits } from "../api/history";
import { failureLog, failureMessageKey, type FailureKind } from "../api/failure";

export interface ActiveJobScreenProps {
  readonly t: Translator;
  readonly locale: Locale;
  /** The provider's own class, read from their row. It decides whether arrival means LOADING. */
  readonly providerClass: ProviderClass | null;
  /** The request being worked, or null when there is none. */
  readonly requestId: string | null;
  /** The pickup, from the offer that was accepted. Null until one arrives. */
  readonly pickup: GeoPoint | null;
  /** The provider's last accepted position, so the map can frame driver and pickup together. */
  readonly provider: GeoPoint | null;
  /** Reports the request's own status, so the app stops fine-tracking once the job is done. */
  readonly onStatusChange: (status: RequestStatus) => void;
  /** Called once the job is no longer held (DONE or released), so the app returns to the map. */
  readonly onFinished: () => void;
}

/** The statuses the progress bar names, in order. LOADING and IN_PROGRESS share a slot. */
const STEPS: readonly RequestStatus[] = ["ACCEPTED", "EN_ROUTE", "ARRIVED", "LOADING", "DONE"];

function stepIndex(status: RequestStatus): number {
  if (status === "IN_PROGRESS") return 3;
  const index = STEPS.indexOf(status);
  return index === -1 ? 0 : index;
}

export function ActiveJobScreen({
  t,
  locale,
  providerClass,
  requestId,
  pickup,
  provider,
  onStatusChange,
  onFinished,
}: ActiveJobScreenProps): ReactElement {
  // The screen exists only while a job is held; waking the phone is the point.
  useKeepAwake();

  const [request, setRequest] = useState<RequestDetail | null>(null);
  const [failure, setFailure] = useState<FailureKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [navigationFailed, setNavigationFailed] = useState(false);
  const [callFailed, setCallFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const load = async (id: string): Promise<void> => {
    try {
      const detail = await apiRequest((api) => api.readRequest(id));
      onStatusChange(detail.status);
      if (!isHeld(detail.status)) {
        // A job that ended while the phone was away belongs on the map, not on a dead job screen.
        onFinished();
        return;
      }
      setRequest(detail);
    } catch (cause) {
      const log = failureLog(cause);
      console.warn("[job] load failed", { kind: log.kind, code: log.code });
      setFailure(log.kind);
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
        <EmptyState body={failure === null ? t("job.none") : t(failureMessageKey(failure))} t={t} />
      </Screen>
    );
  }

  const status = request.status;
  const next = providerClass === null ? null : nextStatus(status, { providerClass });
  const heldId = requestId;
  const step = stepIndex(status);

  async function advance(): Promise<void> {
    if (next === null) return;
    setBusy(true);
    setFailure(null);
    try {
      await apiRequest((api) => api.updateProviderJobStatus(heldId, { status: next }));
      const detail = await apiRequest((api) => api.readRequest(heldId));
      onStatusChange(detail.status);
      if (!isHeld(detail.status)) {
        onFinished();
        return;
      }
      setRequest(detail);
    } catch (cause) {
      const log = failureLog(cause);
      console.warn("[job] status update failed", { kind: log.kind, code: log.code });
      setFailure(log.kind);
    } finally {
      setBusy(false);
    }
  }

  async function release(): Promise<void> {
    setBusy(true);
    setFailure(null);
    try {
      await apiRequest((api) => api.updateProviderJobStatus(heldId, { status: "CANCELLED" }));
      onFinished();
    } catch (cause) {
      const log = failureLog(cause);
      console.warn("[job] release failed", { kind: log.kind, code: log.code });
      setFailure(log.kind);
    } finally {
      setBusy(false);
    }
  }

  async function navigate(): Promise<void> {
    if (pickup === null) return;
    setNavigationFailed(false);
    const outcome = await openNavigation(pickup, { openURL: (url) => Linking.openURL(url) });
    if (outcome === "failed") setNavigationFailed(true);
  }

  async function call(): Promise<void> {
    setCallFailed(false);
    const outcome = await callCustomer(heldId, { openURL: (url) => Linking.openURL(url) });
    if (outcome === "failed") setCallFailed(true);
  }

  return (
    <View style={styles.screen}>
      <MapCanvas
        center={provider ?? DEFAULT_MAP_CENTER}
        pickup={pickup}
        connector={pickup}
        fit={pickup === null ? null : provider === null ? [pickup] : [provider, pickup]}
        unavailableLabel={t("map.unavailable")}
        testID="job-map"
      />

      <View style={styles.top} pointerEvents="box-none">
        <View style={styles.card}>
          <View style={styles.headline}>
            <Text style={styles.stepLabel} testID="job-status" accessibilityRole="header">
              {t(`job.status.${status}`)}
            </Text>
            {pickup === null ? null : (
              <Text style={styles.coordinates}>{coordinateLabel(pickup)}</Text>
            )}
          </View>
          <View style={styles.progress} testID="job-progress">
            {STEPS.map((entry, index) => (
              <View
                key={entry}
                style={[
                  styles.segment,
                  index < step
                    ? styles.segmentDone
                    : index === step
                      ? styles.segmentNow
                      : undefined,
                ]}
              />
            ))}
          </View>
          <View style={styles.steps}>
            <Text style={styles.stepName}>{t("job.stepShort.accepted")}</Text>
            <Text style={styles.stepName}>{t("job.stepShort.enRoute")}</Text>
            <Text style={styles.stepName}>{t("job.stepShort.arrived")}</Text>
            <Text style={styles.stepName}>{t("job.stepShort.working")}</Text>
            <Text style={styles.stepName}>{t("job.stepShort.done")}</Text>
          </View>
        </View>

        {request.price === undefined ? null : (
          <View style={styles.card}>
            <FactRow
              label={t("offers.price")}
              value={formatMinorUnits(request.price.totalMinor, request.price.currency, locale)}
            />
          </View>
        )}
      </View>

      <View style={styles.bottom} pointerEvents="box-none">
        <View style={styles.card}>
          {isHeld(status) && next !== null ? (
            <Text
              accessibilityRole="button"
              accessibilityLabel={t(`job.next.${next}`)}
              accessibilityState={{ disabled: busy }}
              testID="job-advance"
              onPress={() => {
                if (!busy) void advance();
              }}
              style={[styles.primary, busy ? styles.primaryDisabled : undefined]}
            >
              {t(`job.next.${next}`)}
              <Ionicons name="arrow-forward" size={20} color="#ffffff" />
            </Text>
          ) : null}

          <View style={styles.actions}>
            <Action
              label={t("job.customerPhone")}
              icon="call-outline"
              onPress={() => void call()}
              testID="job-call"
            />
            {shouldOfferNavigation(status) && pickup !== null ? (
              <Action
                label={t("job.navigate")}
                icon="navigate-outline"
                onPress={() => void navigate()}
                testID="job-navigate"
              />
            ) : null}
            <Action
              label={t("job.release")}
              icon="close-outline"
              onPress={() => void release()}
              testID="job-release"
              danger
            />
          </View>

          {navigationFailed ? (
            <Text
              style={styles.failure}
              accessibilityLiveRegion="polite"
              testID="job-navigate-failed"
            >
              {t("job.navigateUnavailable")}
            </Text>
          ) : null}
          {callFailed ? (
            <Text style={styles.failure} accessibilityLiveRegion="polite" testID="job-call-failed">
              {t("job.callUnavailable")}
            </Text>
          ) : null}
          {failure === null ? null : (
            <Text style={styles.failure} accessibilityLiveRegion="polite" testID="job-failure">
              {t(failureMessageKey(failure))}
            </Text>
          )}
          <Text style={styles.note}>{t("job.connectorNote")}</Text>
          <Text style={styles.note}>{t("job.locationHint")}</Text>
        </View>
      </View>
    </View>
  );
}

function Action({
  label,
  icon,
  onPress,
  testID,
  danger = false,
}: {
  readonly label: string;
  readonly icon: keyof typeof Ionicons.glyphMap;
  readonly onPress: () => void;
  readonly testID?: string;
  readonly danger?: boolean;
}): ReactElement {
  return (
    <View style={styles.action}>
      <Text
        accessibilityRole="button"
        accessibilityLabel={label}
        testID={testID}
        onPress={onPress}
        style={styles.actionButton}
      >
        <Ionicons name={icon} size={22} color={danger ? "#b3261e" : "#14201c"} />
      </Text>
      <Text style={styles.actionLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#e6ece3" },
  top: { position: "absolute", left: 12, right: 12, top: 12, gap: 8 },
  bottom: { position: "absolute", left: 12, right: 12, bottom: 12 },
  card: {
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#dcd8ce",
    borderRadius: 20,
    padding: 14,
    gap: 10,
  },
  headline: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  stepLabel: {
    flexShrink: 1,
    fontSize: 16,
    fontWeight: "800",
    color: "#14201c",
    textAlign: align(),
  },
  coordinates: { fontSize: 12, color: "#5b6863" },
  progress: { flexDirection: "row", gap: 4 },
  segment: { flex: 1, height: 6, borderRadius: 3, backgroundColor: "#e4e0d6" },
  segmentDone: { backgroundColor: "#0e7c66" },
  segmentNow: { backgroundColor: "#0e7c66", opacity: 0.55 },
  steps: { flexDirection: "row", justifyContent: "space-between" },
  stepName: { fontSize: 10, color: "#5b6863" },
  primary: {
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
  primaryDisabled: { backgroundColor: "#d8d2c7", color: "#5c584f" },
  actions: { flexDirection: "row", gap: 10 },
  action: { flex: 1, alignItems: "center", gap: 4 },
  actionButton: {
    width: "100%",
    minHeight: 48,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#dcd8ce",
    backgroundColor: "#f6f5f1",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    paddingVertical: 12,
  },
  actionLabel: { fontSize: 11, color: "#5b6863", textAlign: "center" },
  failure: { fontSize: 13, color: "#b3261e", textAlign: align() },
  note: { fontSize: 11, color: "#5b6863", textAlign: align() },
});
