/**
 * The status screen: a live map, today's earnings, the two rates, notifications and the offer sheet.
 *
 * LAYOUT (the reference screenshot's information architecture, not its brand):
 *   top overlay   bell + today's earnings pill + menu
 *   action card   permissions required to receive requests, dismissible
 *   map           driver, pickup, destination and the two offer legs
 *   locate        one round button, recentres the camera
 *   bottom sheet  status dot + title, hint, orders row, acceptance/cancellation cards; expands to
 *                 the notification list
 *
 * THE POWER CONTROL IS NOT HERE: it is the raised centre button in the app's bottom bar, so the
 * provider has ONE online control instead of three labels saying "متصل".
 *
 * DATA IS REAL: `/providers/me/dashboard` supplies today's earnings and both rates (formulas in the
 * controller's doc and docs/GLOSSARY.ar.md), `/providers/me/offers` the live offer, and
 * `/providers/me/offers/{id}/route` the geometry drawn behind the sheet.
 */

import {
  Animated,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
  type PanResponderGestureState,
} from "react-native";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { useNetInfo } from "@react-native-community/netinfo";
import { Ionicons } from "@expo/vector-icons";
import type { Locale } from "@roadhelp/shared";
import type {
  AcceptedOffer,
  GeoPoint,
  OfferRoute,
  ProviderDashboard,
  ProviderNotification,
  ProviderOffer,
} from "@roadhelp/api-client";
import { apiRequest } from "../api/session";
import { acceptOfferIdempotently } from "../api/acceptance";
import { failureLog, type FailureKind } from "../api/failure";
import { firstAnswerable } from "../api/offers";
import { alertNewOffer, loadOfferSound } from "../api/feedback";
import { formatMoney, formatPercent } from "../api/format";
import { isPoint } from "../api/geo";
import { parseOfferRoute } from "../api/route";
import { DEFAULT_MAP_CENTER, MapCanvas, type MapLine } from "../map/MapCanvas";
import { OfferSheet } from "./OfferSheet";
import { usePermissions } from "../hooks/usePermissions";
import type { Translator } from "../i18n/messages";
import { align } from "../components/Screen";

/** Offers are polled while on duty; the route endpoint is budgeted at 120/minute. */
const OFFER_POLL_MS = 10_000;
/** The dashboard is a reading screen, not a ticker. */
const DASHBOARD_POLL_MS = 60_000;

export interface HomeScreenProps {
  readonly t: Translator;
  readonly locale: Locale;
  /** Only a VERIFIED provider may go on duty; App disables the power control until then. */
  readonly verified: boolean;
  readonly online: boolean;
  readonly onAccepted: (offer: ProviderOffer, accepted: AcceptedOffer) => void;
  readonly onOpenAccount: () => void;
  /** The provider's last fix, for the map and the offer fit. */
  readonly provider: GeoPoint | null;
}

export function HomeScreen({
  t,
  locale,
  verified,
  online,
  onAccepted,
  onOpenAccount,
  provider,
}: HomeScreenProps): ReactElement {
  const [offers, setOffers] = useState<readonly ProviderOffer[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [lost, setLost] = useState(false);
  /** The last failure, named. A failed accept never silently closes the sheet. */
  const [failure, setFailure] = useState<FailureKind | null>(null);
  const [dashboard, setDashboard] = useState<ProviderDashboard | null>(null);
  const [route, setRoute] = useState<OfferRoute | null>(null);
  const [routeFailed, setRouteFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [permissionsDismissed, setPermissionsDismissed] = useState(false);
  const [recenterKey, setRecenterKey] = useState(0);
  const net = useNetInfo();
  const permissions = usePermissions();
  const lastAlerted = useRef<string | null>(null);
  const { height: windowHeight } = useWindowDimensions();

  const COLLAPSED = 298;
  const EXPANDED = Math.round(windowHeight * 0.64);
  const offset = useRef(new Animated.Value(EXPANDED - COLLAPSED)).current;
  const gestureStart = useRef(0);

  // A tick a second: the offer countdown is the whole point of the sheet.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    loadOfferSound();
  }, []);

  /** The dashboard: today's informational total, the two rates, derived notifications. */
  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        const next = await apiRequest((api) => api.readProviderDashboard());
        if (!cancelled) setDashboard(next);
      } catch {
        // Keep the last reading; the "—" placeholder already says the number is unknown.
      }
    };
    void load();
    const timer = setInterval(() => void load(), DASHBOARD_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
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

  // The route preview: both legs, coarsened by the server until the offer is accepted.
  useEffect(() => {
    setRoute(null);
    setRouteFailed(false);
    if (current === null) return;
    const offerId = current.offer.offerId;
    const offer = current.offer;
    let cancelled = false;
    void apiRequest((api) => api.readOfferRoute(offerId))
      .then((next) => {
        if (cancelled) return;
        const parsed = parseOfferRoute(next, {
          offerId,
          pickup: isPoint(offer.pickup) ? offer.pickup : null,
          destination: isPoint(offer.destination) ? offer.destination : null,
          price: offer.price,
          expiresAt: offer.expiresAt,
        });
        if (parsed === null) setRouteFailed(true);
        else setRoute(parsed);
      })
      .catch((cause) => {
        if (!cancelled) {
          const log = failureLog(cause);
          console.warn("[offer] route preview failed", { kind: log.kind, code: log.code });
          setRouteFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [current?.offer.offerId]);

  // One alert per offer id: a re-render or a poll must not re-ring the same job.
  useEffect(() => {
    const id = current?.offer.offerId ?? null;
    if (id !== null && id !== lastAlerted.current) {
      lastAlerted.current = id;
      void alertNewOffer();
    }
  }, [current?.offer.offerId]);

  // The sheet's snap. The drag itself follows the finger (below); on release, the sheet lands on the
  // nearest stop. A plain setValue is used rather than a timed animation so the stop is exact and the
  // value cannot be left mid-flight by an interrupted gesture.
  const lastExpanded = useRef(expanded);
  useEffect(() => {
    if (lastExpanded.current === expanded) return;
    lastExpanded.current = expanded;
    offset.setValue(expanded ? 0 : EXPANDED - COLLAPSED);
  }, [expanded, offset, EXPANDED, COLLAPSED]);

  const sheetPan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (
          _event: GestureResponderEvent,
          gesture: PanResponderGestureState,
        ) => Math.abs(gesture.dy) > 6,
        onPanResponderGrant: () => {
          gestureStart.current = expanded ? 0 : EXPANDED - COLLAPSED;
        },
        onPanResponderMove: (_event, gesture) => {
          const next = Math.max(
            0,
            Math.min(EXPANDED - COLLAPSED, gestureStart.current + gesture.dy),
          );
          offset.setValue(next);
        },
        onPanResponderRelease: (_event, gesture) => {
          if (gesture.dy < -24) setExpanded(true);
          else if (gesture.dy > 24) setExpanded(false);
          else {
            offset.setValue(expanded ? 0 : EXPANDED - COLLAPSED);
          }
        },
      }),
    [expanded, offset, EXPANDED, COLLAPSED],
  );

  async function accept(offer: ProviderOffer): Promise<void> {
    setBusy(true);
    setFailure(null);
    const result = await acceptOfferIdempotently(offer, {
      accept: (offerId, key) => apiRequest((api) => api.acceptOffer(offerId, key)),
      readRequest: (requestId) => apiRequest((api) => api.readRequest(requestId)),
    });
    if (result.ok) {
      setOffers((previous) => previous.filter((entry) => entry.offerId !== offer.offerId));
      onAccepted(offer, result.accepted);
    } else {
      console.warn("[offer] accept failed", { kind: result.kind, code: result.code });
      setFailure(result.kind);
      if (result.kind === "expired") {
        setOffers((previous) => previous.filter((entry) => entry.offerId !== offer.offerId));
        setLost(true);
      }
    }
    setBusy(false);
  }

  async function decline(offer: ProviderOffer): Promise<void> {
    setBusy(true);
    setFailure(null);
    try {
      await apiRequest((api) => api.declineOffer(offer.offerId, { reason: "OTHER" }));
      setOffers((previous) => previous.filter((entry) => entry.offerId !== offer.offerId));
    } catch (cause) {
      const log = failureLog(cause);
      console.warn("[offer] decline failed", { kind: log.kind, code: log.code });
      if (log.kind === "expired") setLost(true);
      else setFailure(log.kind);
    } finally {
      setBusy(false);
    }
  }

  const center = isPoint(provider) ? provider : DEFAULT_MAP_CENTER;
  const pickup = route?.pickup ?? (isPoint(current?.offer.pickup) ? current.offer.pickup : null);
  const destination =
    route?.destination ?? (isPoint(current?.offer.destination) ? current.offer.destination : null);
  const lines: readonly MapLine[] = useMemo(() => {
    if (route === null) return [];
    const result: MapLine[] = [];
    if (route.legs.toPickup !== null) {
      result.push({
        id: "offer-approach",
        coordinates: route.legs.toPickup.geometry,
        color: "#0e7c66",
        width: 6,
      });
    }
    if (route.legs.toDestination !== null) {
      result.push({
        id: "offer-trip",
        coordinates: route.legs.toDestination.geometry,
        color: "#14201c",
        width: 6,
      });
    }
    return result;
  }, [route]);

  const fit = useMemo(() => {
    const points = [provider, pickup, destination].filter((point) => isPoint(point));
    return points.length === 0 ? null : points;
  }, [provider, pickup, destination]);

  const permissionMissing =
    permissions.state.foreground === false || permissions.state.background === false;
  const showPermissions = permissionMissing && !permissionsDismissed;
  const topNoticeVisible = showPermissions;

  return (
    <View style={styles.screen}>
      <MapCanvas
        center={center}
        pickup={pickup}
        destination={destination}
        lines={lines}
        fit={fit}
        recenterKey={recenterKey}
        unavailableLabel={t("map.unavailable")}
      />

      {/* ── top overlay: bell, today's earnings, menu ─────────────────────────────────────────── */}
      <View style={styles.topOverlay} pointerEvents="box-none">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("home.notifications")}
          testID="open-notifications"
          onPress={() => setExpanded(true)}
          style={styles.roundButton}
        >
          <Ionicons name="notifications-outline" size={22} color="#14201c" />
          {dashboard !== null && dashboard.notifications.length > 0 ? (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{String(dashboard.notifications.length)}</Text>
            </View>
          ) : null}
        </Pressable>

        <View style={styles.earningsPill} testID="today-earnings">
          <Text style={styles.earningsValue}>
            {dashboard === null
              ? t("common.dash")
              : formatMoney(dashboard.today.totalMinor, dashboard.today.currency, locale)}
          </Text>
          <Text style={styles.earningsLabel}>{t("home.todayEarnings")}</Text>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("home.menu")}
          testID="open-menu"
          onPress={onOpenAccount}
          style={styles.roundButton}
        >
          <Ionicons name="menu" size={22} color="#14201c" />
        </Pressable>
      </View>

      {net.isConnected === false ? (
        <View style={[styles.notice, styles.noticeWarn]} testID="offline-banner">
          <Ionicons name="cloud-offline-outline" size={16} color="#8a5200" />
          <Text style={styles.noticeText}>{t("status.offlineBanner")}</Text>
        </View>
      ) : null}

      {showPermissions ? (
        <View style={[styles.notice, styles.permissionCard]} testID="permissions-card">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("home.dismiss")}
            onPress={() => setPermissionsDismissed(true)}
            style={styles.cardClose}
          >
            <Ionicons name="close" size={18} color="#8a5200" />
          </Pressable>
          <Text style={styles.permissionTitle}>{t("home.actionRequired")}</Text>
          <Text style={styles.permissionBody}>{t("home.permissionsBody")}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("home.enablePermissions")}
            testID="enable-permissions"
            onPress={() => void permissions.request()}
            style={styles.permissionButton}
          >
            <Text style={styles.permissionButtonText}>{t("home.enablePermissions")}</Text>
          </Pressable>
        </View>
      ) : null}

      {!verified ? (
        <View
          style={[
            styles.notice,
            styles.noticeWarn,
            topNoticeVisible ? styles.noticeBelowCard : null,
          ]}
          testID="verification-notice"
        >
          <Ionicons name="shield-outline" size={16} color="#8a5200" />
          <Text style={styles.noticeText}>{t("status.notVerified")}</Text>
        </View>
      ) : null}

      {lost ? (
        <View style={[styles.notice, styles.noticeError]} testID="offer-lost">
          <Text style={styles.noticeText}>{t("offers.taken")}</Text>
        </View>
      ) : null}

      {/* ── locate me: one round button on the map ────────────────────────────────────────────── */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("home.locate")}
        testID="locate-me"
        onPress={() => setRecenterKey((value) => value + 1)}
        style={[styles.locate, { bottom: COLLAPSED + 16 }]}
      >
        <Ionicons name="locate" size={22} color="#14201c" />
      </Pressable>

      {/* ── the bottom sheet ─────────────────────────────────────────────────────────────────── */}
      <Animated.View
        style={[styles.sheet, { height: EXPANDED, transform: [{ translateY: offset }] }]}
        testID="home-sheet"
      >
        <View {...sheetPan.panHandlers} style={styles.sheetHandleArea}>
          <View style={styles.grabber} />
          <View style={styles.statusRow}>
            <View
              style={[styles.statusDot, online ? styles.statusDotOnline : styles.statusDotOffline]}
            />
            <Text style={styles.statusTitle} accessibilityRole="header">
              {online ? t("home.onDutyTitle") : t("home.offDutyTitle")}
            </Text>
          </View>
          <Text style={styles.sheetHint}>{t("home.sheetHint")}</Text>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("home.orders")}
          testID="orders-row"
          onPress={() => setExpanded(true)}
          style={styles.ordersRow}
        >
          <Ionicons name="chevron-back" size={18} color="#5b6863" />
          <View style={styles.ordersBody}>
            <Text style={styles.ordersTitle}>{t("home.orders")}</Text>
            <Text style={styles.ordersSub}>
              {dashboard === null
                ? t("common.loading")
                : t("home.basedOn", { count: String(dashboard.window) })}
            </Text>
          </View>
          <View style={styles.ordersIcon}>
            <Ionicons name="document-text-outline" size={20} color="#0e7c66" />
          </View>
        </Pressable>

        <View style={styles.stats}>
          <View style={[styles.statCard, styles.statGreen]}>
            <Text style={styles.statLabel}>{t("home.acceptanceRate")}</Text>
            <Text style={styles.statValue} testID="acceptance-rate">
              {dashboard === null
                ? t("common.dash")
                : formatPercent(dashboard.acceptance.rate, locale)}
            </Text>
          </View>
          <View style={[styles.statCard, styles.statRose]}>
            <Text style={styles.statLabel}>{t("home.cancellationRate")}</Text>
            <Text style={styles.statValue} testID="cancellation-rate">
              {dashboard === null
                ? t("common.dash")
                : formatPercent(dashboard.cancellation.rate, locale)}
            </Text>
          </View>
        </View>
        <Text style={styles.statsCaption}>
          {t("home.basedOn", { count: String(dashboard?.window ?? 100) })}
        </Text>

        {expanded ? (
          <View style={styles.notifications} testID="notifications-list">
            <Text style={styles.notificationsTitle}>{t("home.notifications")}</Text>
            {dashboard === null || dashboard.notifications.length === 0 ? (
              <Text style={styles.notificationsEmpty}>{t("home.notificationsEmpty")}</Text>
            ) : (
              dashboard.notifications.map((notification) => (
                <NotificationRow key={notification.id} notification={notification} t={t} />
              ))
            )}
          </View>
        ) : null}
      </Animated.View>

      {current === null ? null : (
        <OfferSheet
          offer={current}
          t={t}
          locale={locale}
          busy={busy}
          failure={failure}
          route={route}
          routeFailed={routeFailed}
          onAccept={(offer) => void accept(offer)}
          onDecline={(offer) => void decline(offer)}
        />
      )}
    </View>
  );
}

function NotificationRow({
  notification,
  t,
}: {
  readonly notification: ProviderNotification;
  readonly t: Translator;
}): ReactElement {
  const icons: Record<ProviderNotification["kind"], keyof typeof Ionicons.glyphMap> = {
    VERIFICATION_PENDING: "shield-outline",
    ACCOUNT_SUSPENDED: "alert-circle-outline",
    OPEN_OFFER: "document-text-outline",
    ACTIVE_JOB: "car-outline",
  };
  return (
    <View style={styles.notification}>
      <View style={styles.notificationIcon}>
        <Ionicons name={icons[notification.kind]} size={18} color="#0e7c66" />
      </View>
      <Text style={styles.notificationText}>{t(`notifications.${notification.kind}`)}</Text>
    </View>
  );
}

const shadow = {
  shadowColor: "#0b1412",
  shadowOpacity: 0.18,
  shadowRadius: 10,
  shadowOffset: { width: 0, height: 4 },
  elevation: 6,
} as const;

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#e6ece3" },
  topOverlay: {
    position: "absolute",
    left: 12,
    right: 12,
    top: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  roundButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
    ...shadow,
  },
  badge: {
    position: "absolute",
    top: 6,
    right: 6,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    backgroundColor: "#b3261e",
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { fontSize: 10, fontWeight: "800", color: "#ffffff" },
  earningsPill: {
    minWidth: 132,
    minHeight: 48,
    borderRadius: 999,
    backgroundColor: "#14201c",
    paddingHorizontal: 18,
    alignItems: "center",
    justifyContent: "center",
    ...shadow,
  },
  earningsValue: { fontSize: 16, fontWeight: "800", color: "#ffffff" },
  earningsLabel: { fontSize: 10, color: "#c9c4b8", fontWeight: "600" },
  notice: {
    marginHorizontal: 12,
    marginTop: 10,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  noticeWarn: { backgroundColor: "#fff3dc", borderWidth: 1, borderColor: "#f0cf97" },
  noticeError: { backgroundColor: "#fdeceb", borderWidth: 1, borderColor: "#f2b8b4" },
  noticeText: { flexShrink: 1, fontSize: 12, color: "#3d4a45", textAlign: align() },
  noticeBelowCard: { marginTop: 202 },
  permissionCard: {
    position: "absolute",
    left: 12,
    right: 12,
    top: 68,
    marginHorizontal: 0,
    marginTop: 0,
    backgroundColor: "#fdeceb",
    borderWidth: 1,
    borderColor: "#f2b8b4",
    flexDirection: "column",
    alignItems: "stretch",
    gap: 6,
    paddingTop: 14,
  },
  cardClose: { position: "absolute", top: 8, right: 8, padding: 6 },
  permissionTitle: { fontSize: 15, fontWeight: "800", color: "#7a1d18", textAlign: align() },
  permissionBody: { fontSize: 12, lineHeight: 18, color: "#5b2a26", textAlign: align() },
  permissionButton: {
    alignSelf: "flex-start",
    marginTop: 4,
    minHeight: 40,
    borderRadius: 999,
    backgroundColor: "#14201c",
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  permissionButtonText: { fontSize: 12, fontWeight: "800", color: "#ffffff" },
  locate: {
    position: "absolute",
    left: 16,
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
    ...shadow,
  },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 30,
    gap: 12,
    ...shadow,
  },
  sheetHandleArea: { alignItems: "center", gap: 4, paddingBottom: 2 },
  grabber: { width: 44, height: 5, borderRadius: 3, backgroundColor: "#c9c4b8" },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 4 },
  statusDot: { width: 9, height: 9, borderRadius: 5 },
  statusDotOnline: { backgroundColor: "#0e7c66" },
  statusDotOffline: { backgroundColor: "#b3261e" },
  statusTitle: { fontSize: 17, fontWeight: "800", color: "#14201c", textAlign: align() },
  sheetHint: { fontSize: 11, color: "#5b6863", textAlign: "center" },
  ordersRow: {
    minHeight: 58,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderColor: "#dcd8ce",
    borderRadius: 16,
    paddingHorizontal: 12,
  },
  ordersBody: { flex: 1, gap: 2 },
  ordersTitle: { fontSize: 15, fontWeight: "800", color: "#14201c", textAlign: align() },
  ordersSub: { fontSize: 11, color: "#5b6863", textAlign: align() },
  ordersIcon: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: "#e3f2ee",
    alignItems: "center",
    justifyContent: "center",
  },
  stats: { flexDirection: "row", gap: 10 },
  statCard: { flex: 1, borderRadius: 16, padding: 12, alignItems: "center", gap: 2 },
  statGreen: { backgroundColor: "#e3f2ee" },
  statRose: { backgroundColor: "#fdeceb" },
  statLabel: { fontSize: 11, color: "#3d4a45", textAlign: "center" },
  statValue: { fontSize: 26, fontWeight: "800", color: "#14201c" },
  statsCaption: { fontSize: 10, color: "#5b6863", textAlign: "center", marginTop: -6 },
  notifications: {
    flex: 1,
    borderTopWidth: 1,
    borderTopColor: "#eeeae2",
    paddingTop: 10,
    gap: 8,
  },
  notificationsTitle: { fontSize: 14, fontWeight: "800", color: "#14201c", textAlign: align() },
  notificationsEmpty: { fontSize: 12, color: "#5b6863", textAlign: align() },
  notification: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 },
  notificationIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: "#e3f2ee",
    alignItems: "center",
    justifyContent: "center",
  },
  notificationText: { flex: 1, fontSize: 12, color: "#14201c", textAlign: align() },
});
