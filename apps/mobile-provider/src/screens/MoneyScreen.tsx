/**
 * The earnings history.
 *
 * INFORMATIONAL, and the word is load-bearing (docs/API-DESIGN.md §4): the platform takes no
 * commission and moves no money, so this screen shows what the jobs a provider completed were worth —
 * computed from the SAME frozen price snapshot the customer paid — and never a balance, never a payout,
 * never a fee. A provider reading it is reconciling their own cash.
 *
 * The month is the only control, and it moves in whole months because that is the only form the API
 * accepts (`YYYY-MM`). A free-text date range would be a 400, so the screen does not offer one.
 */

import { useEffect, useState, type ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Locale } from "@roadhelp/shared";
import type { ProviderEarnings } from "@roadhelp/api-client";
import { apiRequest } from "../api/session";
import {
  currentMonth,
  formatMinorUnits,
  isLaterMonth,
  isEmptyMonth,
  previousMonth,
} from "../api/history";
import { EmptyState, FactRow, PrimaryButton, Screen, align } from "../components/Screen";
import type { Translator } from "../i18n/messages";

export interface MoneyScreenProps {
  readonly t: Translator;
  readonly locale: Locale;
  /** The clock, injected so a test can prove the month arithmetic without travelling in time. */
  readonly now?: Date;
}

export function MoneyScreen({ t, locale, now = new Date() }: MoneyScreenProps): ReactElement {
  const [month, setMonth] = useState(() => currentMonth(now));
  const [earnings, setEarnings] = useState<ProviderEarnings | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    // Clear the previous month's total the moment another month is asked for: a total left under a
    // new month's label is a wrong number, not a stale one. Responses are guarded so a fast double
    // tap cannot have the older answer land last and label itself with the newer month.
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

  /** Re-read the month shown, for pull-to-refresh. Same route, same month, no guessing. */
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
    <Screen title={t("money.title")} onRefresh={refresh} refreshing={refreshing}>
      <FactRow label={t("money.month")} value={month} />

      <View style={styles.row}>
        <PrimaryButton
          label={t("money.previous")}
          onPress={() => setMonth(previousMonth(month))}
          testID="money-previous"
        />
        <PrimaryButton
          label={t("money.current")}
          onPress={() => setMonth(currentMonth(new Date()))}
          // A month later than this one does not exist yet: the API would answer an empty month,
          // which reads as "nothing earned" rather than "nothing happened yet".
          disabled={isLaterMonth(currentMonth(new Date()), month) === false}
          testID="money-current"
        />
      </View>

      {failed ? (
        <EmptyState body={t("common.offline")} t={t} />
      ) : earnings === null ? (
        <EmptyState body={t("common.loading")} t={t} />
      ) : isEmptyMonth(earnings) ? (
        <>
          <EmptyState body={t("money.empty")} t={t} />
          {/* One line, because "empty" is correct and confusing: a new provider asks support whether
              their earnings were lost. The totals appear after the first COMPLETED job (the API sums
              the frozen price snapshots of DONE requests), not when the month starts. */}
          <Text style={styles.emptyHint} testID="money-empty-hint">
            {t("money.emptyHint")}
          </Text>
        </>
      ) : (
        <>
          <FactRow label={t("money.jobs")} value={String(earnings.jobCount)} />
          <FactRow
            label={t("money.total")}
            value={formatMinorUnits(earnings.totalMinor, earnings.currency, locale)}
          />
          {earnings.items.map((item) => (
            <FactRow
              key={item.requestId}
              label={t("money.item.request")}
              value={formatMinorUnits(item.totalMinor, item.currency, locale)}
            />
          ))}
        </>
      )}

      <Text style={styles.note}>{t("money.informational")}</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: 12, justifyContent: "space-between" },
  note: { fontSize: 13, color: "#5c584f", textAlign: align() },
  emptyHint: { fontSize: 14, color: "#3d3a34", textAlign: align() },
});
