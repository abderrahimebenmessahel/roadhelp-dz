/**
 * Where to wait next.
 *
 * THE RULE THIS SCREEN EXISTS TO KEEP (docs/SECURITY.md §5): the suggestion is an AGGREGATE of DEMAND,
 * never another provider's position. A cell says "twelve drivers needed help here", not "Kamel is
 * parked there" — so this screen shows the request count and the cell's centre at the cell's own
 * resolution, and never a provider's location, and the copy says so.
 *
 * The client's own class filter is the server's: a tyre provider waiting where tow jobs happen is a
 * suggestion that costs them a trip, so the app does not let a provider ask for another class's map.
 * There is no control for it on this screen, which is the point.
 */

import { useEffect, useState, type ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { StagingSuggestions } from "@roadhelp/api-client";
import { apiRequest } from "../api/session";
import { rankedCells } from "../api/history";
import { EmptyState, PrimaryButton, Screen, align } from "../components/Screen";
import type { Translator } from "../i18n/messages";

export interface WaitingPointsScreenProps {
  readonly t: Translator;
  /** Back to the Account tab. */
  readonly onBack: () => void;
  /** Open the OS's navigation on a cell's centre. */
  readonly onNavigate: (lat: number, lng: number) => void;
}

export function WaitingPointsScreen({
  t,
  onBack,
  onNavigate,
}: WaitingPointsScreenProps): ReactElement {
  const [suggestions, setSuggestions] = useState<StagingSuggestions | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const load = async (): Promise<void> => {
    setFailed(false);
    try {
      setSuggestions(await apiRequest((api) => api.readStagingSuggestions()));
    } catch {
      setFailed(true);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  async function refresh(): Promise<void> {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }

  if (failed) {
    return (
      <Screen title={t("waiting.title")} onRefresh={refresh} refreshing={refreshing}>
        <Back t={t} onBack={onBack} />
        <EmptyState body={t("common.offline")} t={t} />
      </Screen>
    );
  }

  if (suggestions === null) {
    return (
      <Screen title={t("waiting.title")} onRefresh={refresh} refreshing={refreshing}>
        <Back t={t} onBack={onBack} />
        <EmptyState body={t("common.loading")} t={t} />
      </Screen>
    );
  }

  const cells = rankedCells(suggestions);

  return (
    <Screen title={t("waiting.title")} onRefresh={refresh} refreshing={refreshing}>
      <Back t={t} onBack={onBack} />
      {cells.length === 0 ? <EmptyState body={t("waiting.empty")} t={t} /> : null}

      {cells.map((cell) => (
        <View key={`${String(cell.center.lat)}-${String(cell.center.lng)}`} style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.count} testID="waiting-count">
              {String(cell.requests)}
            </Text>
            <Text style={styles.requests}>{t("waiting.requests")}</Text>
          </View>
          <Text style={styles.center}>
            {cell.center.lat.toFixed(2)}, {cell.center.lng.toFixed(2)}
          </Text>
          <PrimaryButton
            label={t("waiting.navigate")}
            onPress={() => onNavigate(cell.center.lat, cell.center.lng)}
            testID="waiting-navigate"
          />
        </View>
      ))}

      <Text style={styles.note}>{t("waiting.hint")}</Text>
    </Screen>
  );
}

/** The way back to Account: a row, not a title-bar arrow the platform may draw differently. */
function Back({
  t,
  onBack,
}: {
  readonly t: Translator;
  readonly onBack: () => void;
}): ReactElement {
  return (
    <Text
      accessibilityRole="button"
      accessibilityLabel={t("common.back")}
      testID="waiting-back"
      onPress={onBack}
      style={styles.back}
    >
      {t("common.back")}
    </Text>
  );
}

const styles = StyleSheet.create({
  back: { fontSize: 15, fontWeight: "700", color: "#075e4e", paddingVertical: 8 },
  card: {
    padding: 14,
    gap: 8,
    backgroundColor: "#ffffff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#d8d2c7",
  },
  row: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  count: { fontSize: 28, fontWeight: "700", color: "#0b4f4a" },
  requests: { fontSize: 15, color: "#5c584f" },
  center: { fontSize: 15, color: "#3d3a34", textAlign: align() },
  note: { fontSize: 13, color: "#5c584f", textAlign: align() },
});
