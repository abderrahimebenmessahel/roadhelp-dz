/**
 * A screen-level error boundary with a recoverable Arabic message.
 *
 * WHY: a real phone showed React Native's red Render Error after accepting an offer — "Cannot read
 * property 'lat' of undefined" — and the driver had no action except restarting the app. The geometry
 * functions are total now, but a render error from any future data shape must still leave a route
 * back: the job/status subtree is replaced by a card that says what happened, and "إعادة المحاولة"
 * remounts the subtree so it re-reads its data.
 *
 * The error is recorded in the development diagnostics screen (message + first component frames,
 * never props, bodies or personal data). Production compiles the recorder out; the visible fallback
 * remains, because hiding a crash is worse than showing it.
 */

import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { recordRuntimeError } from "../api/diagnostics";
import type { Translator } from "../i18n/messages";
import { align } from "./Screen";

export interface ScreenErrorBoundaryProps {
  readonly t: Translator;
  /** Short label for diagnostics: "status", "active-job". */
  readonly scope: string;
  readonly children: ReactNode;
}

interface ScreenErrorBoundaryState {
  readonly failed: boolean;
  /** Remount counter: incrementing the fragment key re-creates the child subtree on retry. */
  readonly attempt: number;
}

export class ScreenErrorBoundary extends Component<
  ScreenErrorBoundaryProps,
  ScreenErrorBoundaryState
> {
  override state: ScreenErrorBoundaryState = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): Partial<ScreenErrorBoundaryState> {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    recordRuntimeError(error, info.componentStack ?? null, this.props.scope);
  }

  private readonly retry = (): void => {
    this.setState((previous) => ({ failed: false, attempt: previous.attempt + 1 }));
  };

  override render(): ReactNode {
    if (!this.state.failed) {
      return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
    }
    return (
      <View style={styles.screen} testID="screen-error">
        <View style={styles.card} accessibilityRole="alert">
          <View style={styles.icon}>
            <Ionicons name="warning-outline" size={28} color="#b3261e" />
          </View>
          <Text style={styles.title} accessibilityRole="header">
            {this.props.t("error.title")}
          </Text>
          <Text style={styles.body}>{this.props.t("error.body")}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={this.props.t("error.retry")}
            testID="screen-error-retry"
            onPress={this.retry}
            style={styles.button}
          >
            <Text style={styles.buttonText}>{this.props.t("error.retry")}</Text>
          </Pressable>
          <Text style={styles.hint}>{this.props.t("error.diagnosticsHint")}</Text>
        </View>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#F6F5F1",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  card: {
    width: "100%",
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#F2B8B4",
    borderRadius: 20,
    padding: 18,
    gap: 10,
    alignItems: "center",
  },
  icon: {
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: "#FDECEB",
    alignItems: "center",
    justifyContent: "center",
  },
  title: { fontSize: 18, fontWeight: "800", color: "#7A1D18", textAlign: "center" },
  body: { fontSize: 14, lineHeight: 21, color: "#3D4A45", textAlign: align() },
  button: {
    alignSelf: "stretch",
    minHeight: 52,
    borderRadius: 14,
    backgroundColor: "#14201C",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  buttonText: { fontSize: 16, fontWeight: "800", color: "#FFFFFF" },
  hint: { fontSize: 11, color: "#5B6863", textAlign: "center" },
});
