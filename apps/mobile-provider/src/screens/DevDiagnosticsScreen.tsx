/**
 * Development only: the last 30 API calls, and a check of the three self-hosted services.
 *
 * The owner reported failures by screenshot; this screen is the report. It shows method, path, status,
 * problem code and duration — never a token, header, body or phone number — and can re-run the
 * connection check against the API, the tile server and the glyph server.
 *
 * Reached from Account, and only in a development bundle (`__DEV__`); the row does not exist in a
 * production build and the recorder is compiled out of it (`api/diagnostics.ts`).
 */

import { useEffect, useState, type ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Screen, align } from "../components/Screen";
import {
  clearApiCalls,
  clearRuntimeErrors,
  recentApiCalls,
  recentRuntimeErrors,
  runConnectionCheck,
  subscribeApiCalls,
  type ApiCallRecord,
  type CheckResult,
  type RuntimeErrorRecord,
} from "../api/diagnostics";
import { readMapEndpoints } from "../map/style";
import { API_BASE_URL } from "../api/session";
import type { Translator } from "../i18n/messages";

export interface DevDiagnosticsScreenProps {
  readonly t: Translator;
  readonly onBack: () => void;
}

function timeOf(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function DevDiagnosticsScreen({ t, onBack }: DevDiagnosticsScreenProps): ReactElement {
  const [calls, setCalls] = useState<readonly ApiCallRecord[]>(recentApiCalls());
  const [runtimeErrors, setRuntimeErrors] =
    useState<readonly RuntimeErrorRecord[]>(recentRuntimeErrors());
  const [checks, setChecks] = useState<readonly CheckResult[] | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(
    () =>
      subscribeApiCalls(() => {
        setCalls(recentApiCalls());
        setRuntimeErrors(recentRuntimeErrors());
      }),
    [],
  );

  async function check(): Promise<void> {
    setChecking(true);
    const endpoints = readMapEndpoints();
    try {
      setChecks(
        await runConnectionCheck({
          api: API_BASE_URL.replace(/\/+$/, ""),
          tiles: endpoints?.tilesUrl ?? null,
          glyphs: endpoints?.glyphsUrl ?? null,
        }),
      );
    } finally {
      setChecking(false);
    }
  }

  return (
    <Screen title={t("dev.title")}>
      <Text
        accessibilityRole="button"
        accessibilityLabel={t("common.back")}
        testID="dev-back"
        onPress={onBack}
        style={styles.back}
      >
        {t("common.back")}
      </Text>

      <View style={styles.card}>
        <Text style={styles.cardTitle} accessibilityRole="header">
          {t("dev.checkTitle")}
        </Text>
        <Text style={styles.note}>{t("dev.checkBody")}</Text>
        <Text
          accessibilityRole="button"
          accessibilityLabel={t("dev.runCheck")}
          accessibilityState={{ disabled: checking }}
          testID="dev-run-check"
          onPress={() => {
            if (!checking) void check();
          }}
          style={[styles.primary, checking ? styles.disabled : undefined]}
        >
          {checking ? t("dev.checking") : t("dev.runCheck")}
        </Text>
        {checks === null
          ? null
          : checks.map((result) => (
              <View key={result.name} style={styles.line} testID={`check-${result.name}`}>
                <Text style={[styles.state, result.ok ? styles.ok : styles.bad]}>
                  {result.ok ? "PASS" : "FAIL"}
                </Text>
                <Text style={styles.lineName}>{t(`dev.service.${result.name}`)}</Text>
                <Text style={styles.lineDetail} numberOfLines={1}>
                  {result.detail} · {String(result.durationMs)} ms
                </Text>
              </View>
            ))}
        {checks === null ? null : <Text style={styles.note}>{t("dev.ipHint")}</Text>}
      </View>

      <View style={styles.card}>
        <View style={styles.headRow}>
          <Text style={styles.cardTitle} accessibilityRole="header">
            {t("dev.callsTitle")}
          </Text>
          <Text
            accessibilityRole="button"
            accessibilityLabel={t("dev.clear")}
            testID="dev-clear"
            onPress={() => {
              clearApiCalls();
              clearRuntimeErrors();
              setCalls([]);
              setRuntimeErrors([]);
            }}
            style={styles.clear}
          >
            {t("dev.clear")}
          </Text>
        </View>
        {calls.length === 0 ? <Text style={styles.note}>{t("dev.callsEmpty")}</Text> : null}
        {calls.map((call) => (
          <View key={`${String(call.at)}-${call.path}`} style={styles.call} testID="dev-call">
            <Text style={styles.callTop}>
              <Text style={styles.method}>{call.method}</Text> {call.path}
            </Text>
            <Text style={styles.callMeta}>
              {call.status === null ? t("dev.network") : String(call.status)}
              {call.code === null ? "" : ` · ${call.code}`}
              {` · ${String(call.durationMs)} ms · ${timeOf(call.at)}`}
            </Text>
          </View>
        ))}
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle} accessibilityRole="header">
          {t("dev.errorsTitle")}
        </Text>
        {runtimeErrors.length === 0 ? (
          <Text style={styles.note}>{t("dev.errorsEmpty")}</Text>
        ) : (
          runtimeErrors.map((error) => (
            <View key={`${String(error.at)}-${error.scope}`} style={styles.call} testID="dev-error">
              <Text style={styles.callTop}>
                <Text style={styles.method}>{error.scope}</Text> {error.message}
              </Text>
              <Text style={styles.callMeta}>{timeOf(error.at)}</Text>
            </View>
          ))
        )}
        <Text style={styles.note}>{t("dev.errorsHint")}</Text>
      </View>
      <Text style={styles.note}>{t("dev.privacy")}</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  back: { fontSize: 15, fontWeight: "700", color: "#075e4e", paddingVertical: 8 },
  card: {
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#dcd8ce",
    borderRadius: 16,
    padding: 14,
    gap: 10,
  },
  cardTitle: { fontSize: 15, fontWeight: "800", color: "#14201c", textAlign: align() },
  headRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  note: { fontSize: 11, color: "#5b6863", lineHeight: 17, textAlign: align() },
  primary: {
    minHeight: 48,
    borderRadius: 12,
    backgroundColor: "#0e7c66",
    color: "#ffffff",
    fontSize: 15,
    fontWeight: "800",
    textAlign: "center",
    textAlignVertical: "center",
    overflow: "hidden",
    paddingVertical: 13,
  },
  disabled: { backgroundColor: "#d8d2c7", color: "#5c584f" },
  line: { flexDirection: "row", alignItems: "center", gap: 8 },
  state: { fontSize: 11, fontWeight: "800", width: 40 },
  ok: { color: "#075e4e" },
  bad: { color: "#b3261e" },
  lineName: { fontSize: 13, fontWeight: "700", color: "#14201c" },
  lineDetail: { flexShrink: 1, fontSize: 11, color: "#5b6863" },
  clear: { fontSize: 12, fontWeight: "800", color: "#b3261e", padding: 6 },
  call: { borderTopWidth: 1, borderTopColor: "#eeeae2", paddingTop: 8, gap: 2 },
  callTop: { fontSize: 12, color: "#14201c", textAlign: align() },
  method: { fontWeight: "800", color: "#075e4e" },
  callMeta: { fontSize: 11, color: "#5b6863", textAlign: align() },
});
