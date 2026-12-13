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
import type {
  GeoPoint,
  ProviderJobStatus,
  RequestDetail,
  RouteGeometry,
} from "@roadhelp/api-client";
import { apiRequest } from "../api/session";
import { isHeld, loadsVehicle, nextStatus } from "../api/job";
import { openNavigation } from "../api/navigation";
import { callCustomer } from "../api/contact";
import { failureLog, failureMessageKey, type FailureKind } from "../api/failure";
import { apiCode, apiProblemReason } from "../api/errors";
import { formatDistance, formatEta } from "../api/format";
import {
  ARRIVAL_DWELL_MS,
  ARRIVAL_RADIUS_METERS,
  FINISH_RADIUS_METERS,
  isOffRoute,
  maneuverDirection,
  maneuverSentence,
  nextManeuver,
  OFF_ROUTE_DWELL_MS,
} from "../api/guidance";
import { distanceMeters, isPoint, polylineLength, projectOnPolyline } from "../api/geo";
import { parseJourneyRoute } from "../api/route";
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
  /**
   * The EXACT pickup from the accept answer, or null when an older API omitted it. The screen must
   * still render and expose its controls; it cannot navigate or auto-arrive without a target.
   */
  readonly pickup: GeoPoint | null;
  /** The EXACT destination, or null (also for services performed where the vehicle stands). */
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
  const [route, setRoute] = useState<RouteGeometry | null>(null);
  const [routeFailed, setRouteFailed] = useState(false);
  const [rerouting, setRerouting] = useState(false);
  const [voiceOn, setVoiceOn] = useState(true);
  const [overflow, setOverflow] = useState(false);
  const [callFailed, setCallFailed] = useState(false);
  const [promptDismissed, setPromptDismissed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const live = useLivePosition(true);
  const fix = live.fix;
  const pickupPoint = isPoint(pickup) ? pickup : null;
  const destinationPoint = isPoint(destination) ? destination : null;
  /** Live fix wins; the platform's last stored position is the fallback before the first satellite. */
  const position = isPoint(fix) ? fix : isPoint(provider) ? provider : null;
  const locationStatus = position === null ? live.status : "ready";
  const positionRef = useRef<GeoPoint | null>(position);
  positionRef.current = position;

  const lastRerouteAt = useRef(0);
  const lastSpoken = useRef<string | null>(null);
  const autoArrivalInFlight = useRef(false);
  const autoArrivalRefused = useRef(false);

  const status: RequestStatus = request?.status ?? "ACCEPTED";
  const leg = legFor(status, destinationPoint);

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
      // A re-route starts where the driver is; before the first fix it starts at the pickup, which is
      // the one point both the server and this screen agree on.
      const from = isPoint(positionRef.current) ? positionRef.current : pickupPoint;
      const raw = await apiRequest((api) =>
        api.readJobRoute(requestId, {
          leg,
          ...(from === null ? {} : { from: { lat: from.lat, lng: from.lng } }),
        }),
      );
      const parsed = parseJourneyRoute(raw);
      if (parsed === null) {
        setRoute(null);
        setRouteFailed(true);
        return;
      }
      setRoute(parsed);
      setRouteFailed(false);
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

  /**
   * The first real fix starts the route from the driver, not from the pickup.
   *
   * The initial fetch can run before the GPS subscription delivers anything, so it falls back to the
   * pickup and gets a zero-length route. The off-route dwell cannot repair that on a stationary phone:
   * Android's fused provider suppresses "too close" deliveries, so the effect never ticks again. The
   * first fix is therefore an explicit re-route trigger.
   */
  const fetchRouteRef = useRef(fetchRoute);
  fetchRouteRef.current = fetchRoute;
  const hadLiveFix = useRef(false);
  useEffect(() => {
    const hasFix = isPoint(live.fix);
    if (hasFix && !hadLiveFix.current) {
      hadLiveFix.current = true;
      void fetchRouteRef.current(true);
    }
    if (!hasFix) hadLiveFix.current = false;
  }, [live.fix?.lat, live.fix?.lng]);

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
   *
   * A TIMER, not "reached on the next GPS tick": a driver who stops after a wrong turn produces no
   * further fixes (Android suppresses "too close" deliveries), so the check would never fire. The
   * effect depends on the BOOLEAN, so a tick that stays off-route does not restart it.
   */
  const offRouteNow = route !== null && isPoint(position) && isOffRoute(route, position);
  useEffect(() => {
    if (!offRouteNow || rerouting) return;
    const wait = Math.max(
      OFF_ROUTE_DWELL_MS,
      REROUTE_THROTTLE_MS - (Date.now() - lastRerouteAt.current),
    );
    const timer = setTimeout(() => {
      void fetchRoute();
    }, wait);
    return () => clearTimeout(timer);
  }, [offRouteNow, rerouting, requestId, leg]);

  /**
   * Automatic arrival, only from EN_ROUTE (the state machine has no ACCEPTED → ARRIVED edge): inside
   * the radius continuously for the dwell. The server validates the distance again and may refuse.
   *
   * Also a TIMER on the boolean: a stationary driver inside 75 m sends no further fixes, so waiting
   * for another GPS tick would leave the job stuck in EN_ROUTE forever.
   */
  const insideArrival =
    status === "EN_ROUTE" &&
    isPoint(fix) &&
    pickupPoint !== null &&
    Number.isFinite(distanceMeters(fix, pickupPoint)) &&
    distanceMeters(fix, pickupPoint) <= ARRIVAL_RADIUS_METERS;
  useEffect(() => {
    if (!insideArrival) {
      // Back outside the radius: a later attempt is legitimate again.
      autoArrivalRefused.current = false;
      return;
    }
    if (autoArrivalRefused.current) return;
    const timer = setTimeout(() => {
      if (!busy && !autoArrivalInFlight.current && !autoArrivalRefused.current) {
        void autoArrive();
      }
    }, ARRIVAL_DWELL_MS);
    return () => clearTimeout(timer);
  }, [insideArrival, busy]);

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
      const reason = apiProblemReason(cause);
      if (code === "arrival_too_far" || reason === "arrival_too_far") {
        autoArrivalRefused.current = true;
        setFailureNote(t("nav.arrivalTooFar"));
      } else if (code === "position_unavailable" || reason === "position_unavailable") {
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
    const target =
      leg === "toDestination" && destinationPoint !== null ? destinationPoint : pickupPoint;
    if (target === null) {
      setFailureNote(t("nav.locationUnavailable"));
      return;
    }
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
    destinationPoint === null || position === null
      ? Number.NaN
      : distanceMeters(position, destinationPoint);
  const finishPrompt =
    !promptDismissed &&
    next === "DONE" &&
    Number.isFinite(destinationDistance) &&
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
  const fitPoints = [position, pickupPoint, destinationPoint].filter((point) => isPoint(point));

  return (
    <View style={styles.screen}>
      <MapCanvas
        center={position ?? pickupPoint ?? destinationPoint ?? DEFAULT_MAP_CENTER}
        pickup={pickupPoint}
        destination={destinationPoint}
        lines={routeLine}
        follow={route !== null && position !== null}
        heading={fix?.heading ?? 0}
        zoomLevel={17}
        fit={route === null && fitPoints.length > 0 ? fitPoints : null}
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

        {pickupPoint === null ? (
          <View style={styles.locationNotice} testID="job-pickup-unavailable">
            <Ionicons name="alert-circle-outline" size={16} color="#8a5200" />
            <Text style={styles.locationNoticeText}>{t("nav.pickupUnavailable")}</Text>
          </View>
        ) : null}

        {locationStatus !== "ready" ? (
          <View
            style={styles.locationNotice}
            testID={
              locationStatus === "waiting" ? "job-location-waiting" : "job-location-unavailable"
            }
          >
            <Ionicons
              name={locationStatus === "waiting" ? "locate-outline" : "location-outline"}
              size={16}
              color="#8a5200"
            />
            <Text style={styles.locationNoticeText}>
              {locationStatus === "waiting" ? t("nav.waitingGps") : t("nav.locationUnavailable")}
            </Text>
          </View>
        ) : null}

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
          {remaining === null || (leg === "toDestination" && destinationPoint === null) ? null : (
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
  locationNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FFF3DC",
    borderWidth: 1,
    borderColor: "#F0CF97",
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  locationNoticeText: { flex: 1, fontSize: 11, color: "#8a5200", textAlign: align() },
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
