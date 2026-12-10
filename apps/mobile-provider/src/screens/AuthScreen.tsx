/**
 * The sign-in screen.
 *
 * The phone number IS the identity (ADR-0007), so this screen is a phone field and a code field and
 * nothing else. No "create account" (the first successful code creates one), no password, and no hint
 * about whether a number is registered — the API answers the same thing either way, and the screen
 * matches.
 */

import { useState, type ReactElement } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
} from "react-native";
import { normalizeAlgerianPhone } from "@roadhelp/shared";
import { requestCode, verifyCode } from "../api/session";
import type { Session } from "../api/session";
import { PrimaryButton, align } from "../components/Screen";
import type { Translator } from "../i18n/messages";

export interface AuthScreenProps {
  /** Translate a key. Passed in so this screen stays free of the app's i18n module. */
  readonly t: Translator;
  readonly onSignedIn: (session: Session) => void;
}

/** What the screen is doing, which decides which field is on screen. */
type Phase = "phone" | "code";

export function AuthScreen({ t, onSignedIn }: AuthScreenProps): ReactElement {
  const [phase, setPhase] = useState<Phase>("phone");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /**
   * The number, normalised the way the API normalises it — or null while it is not a number yet.
   *
   * `normalizeAlgerianPhone` is the platform's own rule (`packages/shared`): an Algerian number is
   * `+213` plus nine digits, and a provider who types `0555…` or `+213 555 …` with stray spaces gets
   * the same E.164 the server stores. It returns null rather than guessing, so the button stays
   * disabled until there is something the server would accept.
   */
  const normalized = normalizeAlgerianPhone(phone);

  async function send(): Promise<void> {
    if (normalized === null) return;
    setBusy(true);
    setError(null);
    const accepted = await requestCode(normalized);
    setBusy(false);
    if (accepted) {
      setPhase("code");
      return;
    }
    // The same answer for "no network", "budget spent" and "no such account": the screen cannot tell
    // them apart because the API does not, and a caller who learns nothing cannot build a list of who
    // uses the platform.
    setError(t("auth.sendFailed"));
  }

  async function verify(): Promise<void> {
    if (normalized === null) return;
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await verifyCode(normalized, code));
    } catch {
      setError(t("auth.codeWrong"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      {/* The keyboard covered the verify button on a 360×640 phone; a scroll view plus the avoiding
          view keeps both fields and the button reachable while typing. */}
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        <Text style={styles.title} accessibilityRole="header">
          {t("auth.title")}
        </Text>
        <Text style={styles.body}>{t("auth.body")}</Text>

        {phase === "phone" ? (
          <TextInput
            value={phone}
            onChangeText={setPhone}
            placeholder={t("auth.phone")}
            accessibilityLabel={t("auth.phone")}
            keyboardType="phone-pad"
            autoComplete="tel"
            style={styles.input}
          />
        ) : (
          <TextInput
            value={code}
            onChangeText={setCode}
            placeholder={t("auth.code")}
            accessibilityLabel={t("auth.code")}
            keyboardType="number-pad"
            autoComplete="one-time-code"
            style={styles.input}
          />
        )}

        {phase === "phone" ? (
          <PrimaryButton
            label={t("auth.sendCode")}
            onPress={() => void send()}
            disabled={busy || normalized === null}
            testID="auth-send"
          />
        ) : (
          <PrimaryButton
            label={t("auth.verify")}
            onPress={() => void verify()}
            disabled={busy || code.trim().length === 0}
            testID="auth-verify"
          />
        )}

        {error === null ? null : (
          <Text style={styles.error} accessibilityLiveRegion="polite">
            {error}
          </Text>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#f7f4ef" },
  content: { padding: 16, gap: 16, paddingBottom: 40 },
  title: { fontSize: 22, fontWeight: "700", color: "#0b4f4a", textAlign: align() },
  body: { fontSize: 15, color: "#5c584f", textAlign: align() },
  input: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#d8d2c7",
    backgroundColor: "#ffffff",
    fontSize: 17,
    color: "#1c1b19",
    textAlign: align(),
  },
  error: { fontSize: 15, color: "#b42318", textAlign: align() },
});
