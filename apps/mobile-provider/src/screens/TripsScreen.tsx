/**
 * The trips tab: the jobs this provider completed, month by month.
 *
 * SAME READ AS EARNINGS, DIFFERENT QUESTION. Earnings answers "what was the month worth"; trips answers
 * "which jobs did I do". Both come from `/providers/me/earnings?month=YYYY-MM` — the API's frozen-price
 * history — so the two tabs can never disagree, and neither invents a job the server does not have.
 *
 * WHAT IS NOT HERE: a map of past trips or a customer name. The platform keeps no route history for a
 * finished job, and a customer's name is not the driver's to browse after the job is done
 * (docs/SECURITY.md). The row shows when the job finished and what the customer's frozen price was.
 */

import { useEffect, useState, type ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Locale } from "@roadhelp/shared";
import type { ProviderEarnings } from "@roadhelp/api-client";
import { apiRequest } from "../api/session";
import {
  currentMonth,
  formatDayMonth,
  formatMinorUnits,
  isEmptyMonth,
  isLaterMonth,
  previousMonth,
} from "../api/history";
import { EmptyState, PrimaryButton, Screen, align } from "../components/Screen";
import type { Translator } from "../i18n/messages";

export interface TripsScreenProps {
  readonly t: Translator;
  readonly locale: Locale;
  /** The clock, injected so a test can prove the month arithmetic without travelling in time. */
  readonly now?: Date;
}

export function TripsScreen({ t, locale, now = new Date() }: TripsScreenProps): ReactElement {
  const [month, setMonth] = useState(() => currentMonth(now));
  const [earnings, setEarnings] = useState<ProviderEarnings | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    // Clear the previous month's list on a month change: a trip under the wrong month's heading is a
    // wrong record. Responses are guarded so a double tap cannot land the older answer last.
    let cancelled = false;
    setFailed(false);
    setEarnings(null);
    void apiRequest((api) => api.readProviderEarnings(month))
      .then((next) => {
        if (!cancelled) setEarnings(next);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [month]);

  async function refresh(): Promise<void> {
    setRefreshing(true);
    setFailed(false);
    try {
      setEarnings(await apiRequest((api) => api.readProviderEarnings(month)));
    } catch {
      setFailed(true);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <Screen title={t("trips.title")} onRefresh={refresh} refreshing={refreshing}>
      <View style={styles.monthRow}>
        <PrimaryButton
          label={t("money.previous")}
          onPress={() => setMonth(previousMonth(month))}
          testID="trips-previous"
        />
        <Text style={styles.month} testID="trips-month">
          {month}
        </Text>
        <PrimaryButton
          label={t("money.current")}
          onPress={() => setMonth(currentMonth(new Date()))}
          disabled={isLaterMonth(currentMonth(new Date()), month) === false}
          testID="trips-current"
        />
      </View>

      {failed ? (
        <EmptyState body={t("common.offline")} t={t} />
      ) : earnings === null ? (
        <EmptyState body={t("common.loading")} t={t} />
      ) : isEmptyMonth(earnings) ? (
        <>
          <EmptyState body={t("trips.empty")} t={t} />
          <Text style={styles.hint}>{t("trips.emptyHint")}</Text>
        </>
      ) : (
        <>
          <View style={styles.summary}>
            <View style={styles.summaryCard}>
              <Text style={styles.summaryLabel}>
                {t("trips.count", { count: String(earnings.jobCount) })}
              </Text>
              <Text style={styles.summaryValue}>{String(earnings.jobCount)}</Text>
            </View>
            <View style={styles.summaryCard}>
              <Text style={styles.summaryLabel}>{t("trips.total")}</Text>
              <Text style={styles.summaryValue}>
                {formatMinorUnits(earnings.totalMinor, earnings.currency, locale)}
              </Text>
            </View>
          </View>
          {earnings.items.map((item) => (
            <View key={item.requestId} style={styles.trip} testID="trip-row">
              <View style={styles.tripIcon}>
                <Text style={styles.tripIconText}>{formatDayMonth(item.completedAt)}</Text>
              </View>
              <Text style={styles.tripLabel}>{t("trips.job")}</Text>
              <Text style={styles.tripValue}>
                {formatMinorUnits(item.totalMinor, item.currency, locale)}
              </Text>
            </View>
          ))}
        </>
      )}

      <Text style={styles.note}>{t("money.informational")}</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  monthRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  month: { fontSize: 15, fontWeight: "800", color: "#0b4f4a" },
  summary: { flexDirection: "row", gap: 10 },
  summaryCard: {
    flex: 1,
    backgroundColor: "#ffffff",
    borderRadius: 14,
    padding: 12,
    gap: 4,
    alignItems: "center",
  },
  summaryLabel: { fontSize: 12, color: "#5c584f", textAlign: "center" },
  summaryValue: { fontSize: 20, fontWeight: "800", color: "#14201c" },
  trip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 56,
    backgroundColor: "#ffffff",
    borderRadius: 14,
    paddingHorizontal: 12,
  },
  tripIcon: {
    minWidth: 54,
    minHeight: 34,
    borderRadius: 10,
    backgroundColor: "#e3f2ee",
    alignItems: "center",
    justifyContent: "center",
  },
  tripIconText: { fontSize: 12, fontWeight: "800", color: "#0e7c66" },
  tripLabel: { flex: 1, fontSize: 14, color: "#14201c", textAlign: align() },
  tripValue: { fontSize: 15, fontWeight: "800", color: "#075e4e" },
  hint: { fontSize: 14, color: "#3d3a34", textAlign: align() },
  note: { fontSize: 13, color: "#5c584f", textAlign: align() },
});
