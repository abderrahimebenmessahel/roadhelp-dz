/**
 * The active job: in-app navigation, ONE big action per state, and the automatic arrivals.
 *
 * NO GOOGLE MAPS IN THE PRIMARY PATH. The screen draws the OSRM route it fetched for this job, follows
 * the driver heading-up, names the next manoeuvre in Arabic from OSRM's own steps, and detects when the
 * driver has left the route. The external map is an overflow fallback for when routing is unavailable,
 * not the navigation.
 *
 * THE AUTOMATIC ARRIVAL: inside 75 m of the pickup, continuously for 10 s, the app sends ARRIVED. The
 * SERVER checks the distance again (configurable limits) — a phone cannot claim an arrival it did not
 * make. The manual button exists for a bad GPS fix; it is marked `manual: true`, takes the larger
 * server limit, and writes an audit entry.
 *
 * THE ONE-ACTION RULE: a provider at the roadside must not choose between four buttons. The state
 * machine (`@roadhelp/shared`, enforced by the database) decides the next legal step, and this screen
 * shows exactly that step. The driver alone presses "تم تحميل المركبة"; nothing here advances LOADING.
 *
 * VOICE: `expo-speech` speaks each manoeuvre once (keyed by step), and the toggle silences it. The
 * phone stays awake (`expo-keep-awake`) for as long as the job does.
 */

import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useKeepAwake } from "expo-keep-awake";
import { Ionicons } from "@expo/vector-icons";
import type { Locale, ProviderClass, RequestStatus } from "@roadhelp/shared";
import type { GeoPoint, JobRoute, ProviderJobStatus, RequestDetail } from "@roadhelp/api-client";
import { apiRequest } from "../api/session";
import { isHeld, loadsVehicle, nextStatus } from "../api/job";
import { openNavigation } from "../api/navigation";
import { callCustomer } from "../api/contact";
import { failureLog, failureMessageKey, type FailureKind } from "../api/failure";
import { apiCode } from "../api/errors";
import { formatDistance, formatEta } from "../api/format";
import {
  ARRIVAL_DWELL_MS,
  ARRIVAL_RADIUS_METERS,
  FINISH_RADIUS_METERS,
  dwell,
  isOffRoute,
  maneuverDirection,
  maneuverSentence,
  nextManeuver,
  OFF_ROUTE_DWELL_MS,
  type DwellState,
} from "../api/guidance";
import { distanceMeters, polylineLength, projectOnPolyline } from "../api/geo";
import { useLivePosition } from "../hooks/useLivePosition";
import { speak, stopSpeaking } from "../api/voice";
import { DEFAULT_MAP_CENTER, MapCanvas, type MapLine } from "../map/MapCanvas";
import { EmptyState, Screen, align } from "../components/Screen";
import type { Translator } from "../i18n/messages";

export interface ActiveJobScreenProps {
  readonly t: Translator;
  readonly locale: Locale;
  /** The provider's own class. It decides whether arrival means LOADING. */
  readonly providerClass: ProviderClass | null;
  readonly requestId: string;
  /** The EXACT pickup, from the accept answer. */
  readonly pickup: GeoPoint;
  /** The EXACT destination, or null for a service performed where the vehicle stands. */
  readonly destination: GeoPoint | null;
  /** The last position the platform stored, used before the first live fix. */
  readonly provider: GeoPoint | null;
  /** Reports the request's own status, so the app stops fine-tracking once the job is done. */
  readonly onStatusChange: (status: RequestStatus) => void;
  /** Called once the job is no longer held (DONE or released), so the app returns to the map. */
  readonly onFinished: () => void;
}

/** One re-route per 15 s, however far the driver wanders: the endpoint is rate-limited to 60/min. */
const REROUTE_THROTTLE_MS = 15_000;

/** The statuses the progress bar names, in order. LOADING and IN_PROGRESS share a slot. */
const STEPS: readonly RequestStatus[] = ["ACCEPTED", "EN_ROUTE", "ARRIVED", "LOADING", "DONE"];

function stepIndex(status: RequestStatus): number {
  if (status === "IN_PROGRESS") return 3;
  const index = STEPS.indexOf(status);
  return index === -1 ? 0 : index;
}

function legFor(status: RequestStatus, destination: GeoPoint | null): "toPickup" | "toDestination" {
  if (destination === null) return "toPickup";
  return status === "LOADING" || status === "IN_PROGRESS" ? "toDestination" : "toPickup";
}

const MANEUVER_ICONS: Record<
  ReturnType<typeof maneuverDirection>,
  keyof typeof Ionicons.glyphMap
> = {
  left: "arrow-back",
  right: "arrow-forward",
  straight: "arrow-up",
  roundabout: "sync",
  "u-turn": "return-down-back",
  merge: "git-merge-outline",
  arrive: "flag",
};

export function ActiveJobScreen({
  t,
  locale,
  providerClass,
  requestId,
  pickup,
  destination,
  provider,
  onStatusChange,
  onFinished,
}: ActiveJobScreenProps): ReactElement {
  // The screen exists only while a job is held; waking the phone is the point.
  useKeepAwake();

  const [request, setRequest] = useState<RequestDetail | null>(null);
  const [failure, setFailure] = useState<FailureKind | null>(null);
  const [failureNote, setFailureNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [route, setRoute] = useState<JobRoute | null>(null);
  const [routeFailed, setRouteFailed] = useState(false);
  const [rerouting, setRerouting] = useState(false);
  const [voiceOn, setVoiceOn] = useState(true);
  const [overflow, setOverflow] = useState(false);
  const [callFailed, setCallFailed] = useState(false);
  const [promptDismissed, setPromptDismissed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const fix = useLivePosition(true);
  const position = fix ?? provider;
  const positionRef = useRef<GeoPoint | null>(position);
  positionRef.current = position;

  const arrivalDwell = useRef<DwellState>({ since: null });
  const offRouteDwell = useRef<DwellState>({ since: null });
  const lastRerouteAt = useRef(0);
  const lastSpoken = useRef<string | null>(null);
  const autoArrivalInFlight = useRef(false);
  const autoArrivalRefused = useRef(false);

  const status: RequestStatus = request?.status ?? "ACCEPTED";
  const leg = legFor(status, destination);

  const load = async (id: string): Promise<void> => {
    try {
      const detail = await apiRequest((api) => api.readRequest(id));
      onStatusChange(detail.status);
      if (!isHeld(detail.status)) {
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
    void load(requestId);
  }, [requestId]);

  /** Fetch the leg the driver is on, optionally from the live position (a re-route). */
  const fetchRoute = async (steady = false): Promise<void> => {
    if (!steady) setRerouting(true);
    try {
      const from = positionRef.current;
      const next = await apiRequest((api) =>
        api.readJobRoute(requestId, {
          leg,
          ...(from === null ? {} : { from: { lat: from.lat, lng: from.lng } }),
        }),
      );
      setRoute(next);
      setRouteFailed(false);
      offRouteDwell.current = { since: null };
      lastRerouteAt.current = Date.now();
    } catch (cause) {
      const log = failureLog(cause);
      console.warn("[job] route failed", { kind: log.kind, code: log.code });
      setRouteFailed(true);
    } finally {
      setRerouting(false);
    }
  };

  // Initial route and a new one when the leg changes (arrival → loading switches to the destination).
  useEffect(() => {
    setRoute(null);
    setRouteFailed(false);
    void fetchRoute(true);
    // Only the leg and the job identity: a GPS tick must not spend a route request.
  }, [requestId, leg]);

  async function refresh(): Promise<void> {
    setRefreshing(true);
    try {
      await load(requestId);
    } finally {
      setRefreshing(false);
    }
  }

  /**
   * Off-route: more than 50 m from the polyline for 5 s → one re-route, at most every 15 s.
   * A GPS wander on a parallel street is exactly what this is for; a tunnel is not (no fix, no check).
   */
  useEffect(() => {
    if (route === null || position === null) {
      offRouteDwell.current = { since: null };
      return;
    }
    const check = dwell(
      offRouteDwell.current,
      isOffRoute(route, position),
      Date.now(),
      OFF_ROUTE_DWELL_MS,
    );
    offRouteDwell.current = check.state;
    if (check.reached && !rerouting && Date.now() - lastRerouteAt.current >= REROUTE_THROTTLE_MS) {
      void fetchRoute();
    }
  }, [position?.lat, position?.lng, route?.geometry.length, rerouting]);

  /**
   * Automatic arrival, only from EN_ROUTE (the state machine has no ACCEPTED → ARRIVED edge): inside
   * the radius continuously for the dwell. The server validates the distance again and may refuse.
   */
  useEffect(() => {
    if (status !== "EN_ROUTE" || position === null) {
      arrivalDwell.current = { since: null };
      return;
    }
    const check = dwell(
      arrivalDwell.current,
      distanceMeters(position, pickup) <= ARRIVAL_RADIUS_METERS,
      Date.now(),
      ARRIVAL_DWELL_MS,
    );
    arrivalDwell.current = check.state;
    if (check.reached && !busy && !autoArrivalInFlight.current && !autoArrivalRefused.current) {
      void autoArrive();
    }
  }, [position?.lat, position?.lng, status, busy]);

  async function autoArrive(): Promise<void> {
    autoArrivalInFlight.current = true;
    try {
      await advance("ARRIVED");
    } finally {
      autoArrivalInFlight.current = false;
    }
  }

  async function advance(to: ProviderJobStatus, manual = false): Promise<void> {
    setBusy(true);
    setFailure(null);
    setFailureNote(null);
    try {
      await apiRequest((api) =>
        api.updateProviderJobStatus(
          requestId,
          manual ? { status: to, manual: true } : { status: to },
        ),
      );
      const detail = await apiRequest((api) => api.readRequest(requestId));
      onStatusChange(detail.status);
      if (!isHeld(detail.status)) {
        onFinished();
        return;
      }
      setRequest(detail);
      setPromptDismissed(false);
    } catch (cause) {
      const log = failureLog(cause);
      console.warn("[job] status update failed", { kind: log.kind, code: log.code });
      const code = apiCode(cause);
      if (code === "arrival_too_far") {
        autoArrivalRefused.current = true;
        setFailureNote(t("nav.arrivalTooFar"));
      } else if (code === "position_unavailable") {
        autoArrivalRefused.current = true;
        setFailureNote(t("nav.arrivalNoPosition"));
      } else {
        setFailure(log.kind);
      }
    } finally {
      setBusy(false);
    }
  }

  async function release(): Promise<void> {
    setBusy(true);
    setFailure(null);
    try {
      await apiRequest((api) => api.updateProviderJobStatus(requestId, { status: "CANCELLED" }));
      onFinished();
    } catch (cause) {
      const log = failureLog(cause);
      console.warn("[job] release failed", { kind: log.kind, code: log.code });
      setFailure(log.kind);
    } finally {
      setBusy(false);
    }
  }

  async function call(): Promise<void> {
    setCallFailed(false);
    const outcome = await callCustomer(requestId, { openURL: (url) => Linking.openURL(url) });
    if (outcome === "failed") setCallFailed(true);
  }

  async function openExternal(): Promise<void> {
    setOverflow(false);
    const target = leg === "toDestination" && destination !== null ? destination : pickup;
    const outcome = await openNavigation(target, { openURL: (url) => Linking.openURL(url) });
    if (outcome === "failed") setFailureNote(t("job.navigateUnavailable"));
  }

  // ── derived navigation data ───────────────────────────────────────────────────────────────────
  const maneuver = useMemo(
    () => (route === null || position === null ? null : nextManeuver(route, position)),
    [route, position?.lat, position?.lng],
  );

  const remaining = useMemo(() => {
    if (route === null || position === null) return null;
    const along = projectOnPolyline(position, route.geometry).alongMeters;
    const meters = Math.max(0, polylineLength(route.geometry) - along);
    const ratio = route.distanceMeters === 0 ? 0 : Math.min(1, meters / route.distanceMeters);
    return { meters, etaSeconds: Math.round(route.durationSeconds * ratio) };
  }, [route, position?.lat, position?.lng]);

  // Voice: one sentence per manoeuvre key. A GPS tick on the same step says nothing.
  useEffect(() => {
    if (!voiceOn || maneuver === null) return;
    if (lastSpoken.current === maneuver.key) return;
    lastSpoken.current = maneuver.key;
    speak(
      maneuverSentence(maneuver.step, formatDistance(maneuver.distanceMeters, locale), t),
      locale,
    );
  }, [maneuver?.key, voiceOn]);

  useEffect(() => () => stopSpeaking(), []);

  if (request === null) {
    return (
      <Screen title={t("job.title")} onRefresh={refresh} refreshing={refreshing}>
        <EmptyState body={failure === null ? t("job.none") : t(failureMessageKey(failure))} t={t} />
      </Screen>
    );
  }

  const next = providerClass === null ? null : nextStatus(status, { providerClass });
  const step = stepIndex(status);
  const destinationDistance =
    destination === null || position === null ? null : distanceMeters(position, destination);
  const finishPrompt =
    !promptDismissed &&
    next === "DONE" &&
    destination !== null &&
    destinationDistance !== null &&
    destinationDistance <= FINISH_RADIUS_METERS;
  const routeLine: readonly MapLine[] =
    route === null
      ? []
      : [
          {
            id: "job-route",
            coordinates: route.geometry,
            color: leg === "toPickup" ? "#0e7c66" : "#14201c",
            width: 7,
          },
        ];

  return (
    <View style={styles.screen}>
      <MapCanvas
        center={position ?? DEFAULT_MAP_CENTER}
        pickup={pickup}
        destination={destination}
        lines={routeLine}
        follow={route !== null && position !== null}
        heading={fix?.heading ?? 0}
        zoomLevel={17}
        fit={route === null ? (position === null ? [pickup] : [position, pickup]) : null}
        unavailableLabel={t("map.unavailable")}
        testID="job-map"
      />

      {/* ── top: status and progress, then the manoeuvre banner ─────────────────────────────── */}
      <View style={styles.top} pointerEvents="box-none">
        <View style={styles.card}>
          <View style={styles.headline}>
            <Text style={styles.stepLabel} testID="job-status" accessibilityRole="header">
              {t(`job.status.${status}`)}
            </Text>
            <View style={styles.legPill}>
              <Text style={styles.legPillText}>
                {leg === "toDestination" ? t("nav.destination") : t("nav.pickup")}
              </Text>
            </View>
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
        </View>

        {maneuver === null ? null : (
          <View style={styles.maneuver} testID="maneuver-banner">
            <View style={styles.maneuverIcon}>
              <Ionicons
                name={MANEUVER_ICONS[maneuverDirection(maneuver.step)]}
                size={26}
                color="#ffffff"
              />
            </View>
            <View style={styles.maneuverBody}>
              <Text style={styles.maneuverDistance}>
                {formatDistance(maneuver.distanceMeters, locale)}
              </Text>
              <Text style={styles.maneuverStreet} numberOfLines={2}>
                {maneuverSentence(
                  maneuver.step,
                  formatDistance(maneuver.distanceMeters, locale),
                  t,
                )}
              </Text>
            </View>
          </View>
        )}

        {rerouting ? (
          <Text style={styles.note} testID="job-rerouting">
            {t("nav.rerouting")}
          </Text>
        ) : null}
      </View>

      {/* ── bottom: remaining, finish prompt, one action ────────────────────────────────────── */}
      <View style={styles.bottom} pointerEvents="box-none">
        <View style={styles.card}>
          {remaining === null || (leg === "toDestination" && destination === null) ? null : (
            <View style={styles.remaining} testID="job-remaining">
              <Text style={styles.remainingLabel}>{t("nav.remaining")}</Text>
              <Text style={styles.remainingValue}>{formatDistance(remaining.meters, locale)}</Text>
              <Text style={styles.remainingEta}>{formatEta(remaining.etaSeconds, locale)}</Text>
            </View>
          )}

          {finishPrompt ? (
            <View style={styles.prompt} testID="finish-prompt">
              <Text style={styles.promptText}>{t("nav.finishPrompt")}</Text>
              <View style={styles.promptActions}>
                <Text
                  accessibilityRole="button"
                  accessibilityLabel={t("nav.notNow")}
                  onPress={() => setPromptDismissed(true)}
                  style={styles.promptLater}
                >
                  {t("nav.notNow")}
                </Text>
                <Text
                  accessibilityRole="button"
                  accessibilityLabel={t("nav.finish")}
                  onPress={() => {
                    if (!busy) void advance("DONE");
                  }}
                  style={styles.promptFinish}
                >
                  {t("nav.finish")}
                </Text>
              </View>
            </View>
          ) : null}

          {next === null ? null : (
            <Text
              accessibilityRole="button"
              accessibilityLabel={t(`job.next.${next}`)}
              accessibilityState={{ disabled: busy }}
              testID="job-advance"
              onPress={() => {
                if (!busy) void advance(next);
              }}
              style={[styles.primary, busy ? styles.primaryDisabled : undefined]}
            >
              {t(`job.next.${next}`)}
              <Ionicons
                name={next === "ARRIVED" || next === "LOADING" ? "checkmark" : "arrow-forward"}
                size={20}
                color="#ffffff"
              />
            </Text>
          )}

          {status === "EN_ROUTE" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("nav.arrivalManual")}
              testID="manual-arrival"
              disabled={busy}
              onPress={() => void advance("ARRIVED", true)}
            >
              <Text style={styles.manual}>{t("nav.arrivalManual")}</Text>
              <Text style={styles.manualHint}>{t("nav.arrivalManualHint")}</Text>
            </Pressable>
          ) : null}

          <View style={styles.actions}>
            <Action
              label={t("job.customerPhone")}
              icon="call-outline"
              onPress={() => void call()}
              testID="job-call"
            />
            <Action
              label={voiceOn ? t("nav.voiceOn") : t("nav.voiceOff")}
              icon={voiceOn ? "volume-high-outline" : "volume-mute-outline"}
              onPress={() => {
                setVoiceOn((value) => !value);
                if (voiceOn) stopSpeaking();
              }}
              testID="job-voice"
            />
            <Action
              label={t("nav.overflow")}
              icon="ellipsis-horizontal"
              onPress={() => setOverflow((value) => !value)}
              testID="job-overflow"
            />
            <Action
              label={t("job.release")}
              icon="close-outline"
              onPress={() => void release()}
              testID="job-release"
              danger
            />
          </View>

          {overflow ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("nav.openExternal")}
              testID="job-open-external"
              onPress={() => void openExternal()}
              style={styles.overflowRow}
            >
              <Ionicons name="map-outline" size={18} color="#14201c" />
              <Text style={styles.overflowText}>{t("nav.openExternal")}</Text>
            </Pressable>
          ) : null}

          {routeFailed ? (
            <Text style={styles.failure} testID="job-route-failed">
              {t("nav.routeUnavailable")}
            </Text>
          ) : null}
          {callFailed ? (
            <Text style={styles.failure} accessibilityLiveRegion="polite" testID="job-call-failed">
              {t("job.callUnavailable")}
            </Text>
          ) : null}
          {failureNote === null ? null : (
            <Text style={styles.failure} accessibilityLiveRegion="polite" testID="job-note">
              {failureNote}
            </Text>
          )}
          {failure === null ? null : (
            <Text style={styles.failure} accessibilityLiveRegion="polite" testID="job-failure">
              {t(failureMessageKey(failure))}
            </Text>
          )}
          {loadsVehicle(providerClass ?? "TOW_TRUCK") && next === "LOADING" ? (
            <Text style={styles.note}>{t("job.connectorNote")}</Text>
          ) : null}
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
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        testID={testID}
        onPress={onPress}
        style={styles.actionButton}
      >
        <Ionicons name={icon} size={21} color={danger ? "#b3261e" : "#14201c"} />
      </Pressable>
      <Text style={styles.actionLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#e6ece3" },
  top: { position: "absolute", left: 12, right: 12, top: 10, gap: 8 },
  bottom: { position: "absolute", left: 12, right: 12, bottom: 10 },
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
  legPill: {
    borderRadius: 999,
    backgroundColor: "#e3f2ee",
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  legPillText: { fontSize: 10, fontWeight: "800", color: "#075e4e" },
  progress: { flexDirection: "row", gap: 4 },
  segment: { flex: 1, height: 6, borderRadius: 3, backgroundColor: "#e4e0d6" },
  segmentDone: { backgroundColor: "#0e7c66" },
  segmentNow: { backgroundColor: "#0e7c66", opacity: 0.55 },
  maneuver: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: "#14201c",
    borderRadius: 18,
    padding: 12,
    shadowColor: "#0b1412",
    shadowOpacity: 0.2,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  maneuverIcon: {
    width: 46,
    height: 46,
    borderRadius: 14,
    backgroundColor: "#0e7c66",
    alignItems: "center",
    justifyContent: "center",
  },
  maneuverBody: { flex: 1, gap: 2 },
  maneuverDistance: { fontSize: 20, fontWeight: "800", color: "#ffffff", textAlign: align() },
  maneuverStreet: { fontSize: 13, color: "#e8e4da", textAlign: align() },
  remaining: { flexDirection: "row", alignItems: "center", gap: 8 },
  remainingLabel: { fontSize: 13, color: "#5b6863", textAlign: align() },
  remainingValue: { flex: 1, fontSize: 20, fontWeight: "800", color: "#14201c" },
  remainingEta: { fontSize: 14, fontWeight: "700", color: "#075e4e" },
  prompt: {
    backgroundColor: "#e3f2ee",
    borderWidth: 1,
    borderColor: "#b9ded4",
    borderRadius: 14,
    padding: 12,
    gap: 8,
  },
  promptText: { fontSize: 14, fontWeight: "700", color: "#14201c", textAlign: align() },
  promptActions: { flexDirection: "row", gap: 10, justifyContent: "space-between" },
  promptLater: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#b9ded4",
    color: "#075e4e",
    fontSize: 14,
    fontWeight: "700",
    textAlign: "center",
    textAlignVertical: "center",
    overflow: "hidden",
  },
  promptFinish: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    backgroundColor: "#0e7c66",
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "800",
    textAlign: "center",
    textAlignVertical: "center",
    overflow: "hidden",
  },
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
  manual: { fontSize: 13, fontWeight: "800", color: "#075e4e", textAlign: "center" },
  manualHint: { fontSize: 10, color: "#5b6863", textAlign: "center" },
  actions: { flexDirection: "row", gap: 8 },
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
  },
  actionLabel: { fontSize: 10, color: "#5b6863", textAlign: "center" },
  failure: { fontSize: 13, color: "#b3261e", textAlign: align() },
  overflowRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    borderRadius: 12,
    backgroundColor: "#e3f2ee",
    paddingHorizontal: 12,
  },
  overflowText: { fontSize: 13, fontWeight: "700", color: "#14201c", textAlign: align() },
  note: { fontSize: 11, color: "#5b6863", textAlign: align() },
});
