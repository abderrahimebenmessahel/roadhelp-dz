/**
 * The account tab: verification, documents, waiting points, sign out.
 *
 * WHY DOCUMENTS LIVE HERE AND NOT IN A "STATUS" TAB: the provider's documents are an account matter,
 * not a daily screen. Three tabs (Home, Earnings, Account) is what a driver can use with a thumb; the
 * five-tab version made the two screens that matter — the map and the money — compete with a form.
 *
 * THE RULE (docs/API-DESIGN.md §2, docs/LEGAL-CHECKLIST.md §3): a requirement is `SATISFIED` only when
 * an ADMINISTRATOR reviewed and approved it. The screen never says a licence is valid, and the list is
 * the API's own (admin-configurable) rather than a hard-coded copy.
 *
 * THE UPLOAD goes through the storage adapter exactly as before: pre-signed URL, PUT the bytes, then
 * record the key. A failed PUT leaves the requirement missing and says the upload failed; it never
 * pretends the document arrived.
 */

import { useEffect, useState, type ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { Ionicons } from "@expo/vector-icons";
import type { Locale } from "@roadhelp/shared";
import type {
  ProviderVerificationStatus,
  RequirementState,
  RequirementVerification,
} from "@roadhelp/api-client";
import { apiRequest } from "../api/session";
import { Screen, align } from "../components/Screen";
import type { Translator } from "../i18n/messages";

export interface AccountScreenProps {
  readonly t: Translator;
  readonly locale: Locale;
  /** Open the waiting-points screen (a sub-screen of Account). */
  readonly onOpenWaiting: () => void;
  /** Open the development diagnostics (last calls + connection check). Dev bundles only. */
  readonly onOpenDiagnostics?: (() => void) | undefined;
  readonly onSignOut: () => void;
}

/** The message key a requirement's state becomes; the API's own seven states. */
function requirementKey(state: RequirementState): string {
  switch (state) {
    case "SATISFIED":
      return "docs.satisfied";
    case "AWAITING_REVIEW":
      return "docs.pending";
    case "REJECTED":
      return "docs.rejected";
    case "MISSING":
    case "NOT_SUBMITTED":
      return "docs.missing";
    case "EXPIRY_MISSING":
      return "docs.expiryMissing";
    case "EXPIRED":
      return "docs.expired";
  }
}

/** The visual tone of a requirement state: green approved, amber waiting, red missing. */
function requirementTone(state: RequirementState): "ok" | "wait" | "miss" {
  if (state === "SATISFIED") return "ok";
  if (state === "AWAITING_REVIEW") return "wait";
  return "miss";
}

function descriptionFor(
  requirement: RequirementVerification,
  locale: Locale,
  fallback: string,
): string {
  const own = locale === "ar" ? requirement.descriptionAr : requirement.descriptionFr;
  return own ?? fallback;
}

async function toBlobBody(uri: string): Promise<Blob> {
  const response = await fetch(uri);
  return response.blob();
}

export function AccountScreen({
  t,
  locale,
  onOpenWaiting,
  onOpenDiagnostics,
  onSignOut,
}: AccountScreenProps): ReactElement {
  const [verification, setVerification] = useState<ProviderVerificationStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const [uploadFailed, setUploadFailed] = useState(false);

  const load = async (): Promise<void> => {
    setFailed(false);
    try {
      setVerification(await apiRequest((api) => api.getProviderVerification()));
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

  async function upload(requirement: RequirementVerification): Promise<void> {
    const picked = await DocumentPicker.getDocumentAsync({
      type: "application/pdf",
      copyToCacheDirectory: true,
    });
    if (picked.canceled) return;
    const file = picked.assets[0];
    if (file === undefined) return;

    setUploading(requirement.requirementId);
    setUploadFailed(false);
    try {
      const target = await apiRequest((api) =>
        api.createDocumentUploadUrl({
          requirementId: requirement.requirementId,
          contentType: "application/pdf",
        }),
      );
      const put = await fetch(target.url, {
        method: "PUT",
        headers: { "content-type": "application/pdf" },
        body: await toBlobBody(file.uri),
      });
      if (!put.ok) throw new Error(`storage answered ${String(put.status)}`);
      await apiRequest((api) =>
        api.submitProviderDocument({
          requirementId: requirement.requirementId,
          storageKey: target.objectKey,
        }),
      );
      void load();
    } catch {
      setUploadFailed(true);
    } finally {
      setUploading(null);
    }
  }

  const verified = verification?.providerStatus === "VERIFIED";

  return (
    <Screen title={t("tab.account")} onRefresh={refresh} refreshing={refreshing}>
      {verification === null ? (
        <View style={styles.skeletonCard} testID="account-loading">
          <View style={[styles.skeleton, { width: "55%" }]} />
          <View style={[styles.skeleton, { width: "85%" }]} />
          <View style={[styles.skeleton, { width: "70%" }]} />
        </View>
      ) : (
        <>
          <View
            style={[styles.banner, verified ? styles.bannerOk : styles.bannerPending]}
            testID="verification-banner"
          >
            <Ionicons
              name={verified ? "shield-checkmark-outline" : "shield-outline"}
              size={22}
              color={verified ? "#075e4e" : "#8a5200"}
            />
            <View style={styles.bannerBody}>
              <Text style={styles.bannerTitle}>
                {verified ? t("status.verified") : t("status.pending")}
              </Text>
              <Text style={styles.bannerText} testID="docs-remaining">
                {verification.isComplete
                  ? t("status.pendingBody")
                  : `${t("docs.remainingCount", {
                      count: String(verification.missingDocumentTypes.length),
                    })} — ${t("status.pendingBody")}`}
              </Text>
            </View>
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle} accessibilityRole="header">
              {t("docs.title")}
            </Text>
            {verification.requirements.map((requirement) => {
              const tone = requirementTone(requirement.state);
              return (
                <View key={requirement.requirementId} style={styles.doc}>
                  <View style={styles.docIcon}>
                    <Ionicons name="document-text-outline" size={18} color="#3d4a45" />
                  </View>
                  <View style={styles.docBody}>
                    <Text style={styles.docName} testID={`doc-${requirement.documentType}`}>
                      {descriptionFor(requirement, locale, requirement.documentType)}
                    </Text>
                    {requirement.expiringWithin30Days ? (
                      <Text style={styles.expiry}>{t("docs.expiring")}</Text>
                    ) : (
                      <Text style={styles.docMeta}>{t("docs.reviewedByAdmin")}</Text>
                    )}
                  </View>
                  <Text
                    style={[
                      styles.state,
                      tone === "ok"
                        ? styles.stateOk
                        : tone === "wait"
                          ? styles.stateWait
                          : styles.stateMiss,
                    ]}
                  >
                    {t(requirementKey(requirement.state))}
                  </Text>
                  {requirement.state === "SATISFIED" ? null : (
                    <Text
                      accessibilityRole="button"
                      accessibilityLabel={t("docs.upload")}
                      accessibilityState={{ disabled: uploading !== null }}
                      testID={`upload-${requirement.documentType}`}
                      onPress={() => {
                        if (uploading === null) void upload(requirement);
                      }}
                      style={styles.upload}
                    >
                      {uploading === requirement.requirementId
                        ? t("docs.uploading")
                        : t("docs.upload")}
                    </Text>
                  )}
                </View>
              );
            })}
            {uploadFailed ? (
              <Text style={styles.failure} accessibilityLiveRegion="polite" testID="upload-failed">
                {t("docs.uploadFailed")}
              </Text>
            ) : null}
            <Text style={styles.note}>{t("docs.notValid")}</Text>
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle} accessibilityRole="header">
              {t("account.title")}
            </Text>
            <Text
              accessibilityRole="button"
              accessibilityLabel={t("waiting.title")}
              testID="open-waiting"
              onPress={onOpenWaiting}
              style={styles.row}
            >
              <View style={styles.rowLeft}>
                <Ionicons name="time-outline" size={20} color="#3d4a45" />
                <View>
                  <Text style={styles.rowTitle}>{t("waiting.title")}</Text>
                  <Text style={styles.rowSub}>{t("waiting.aggregate")}</Text>
                </View>
              </View>
              <Ionicons name="chevron-back" size={18} color="#5b6863" />
            </Text>
            {__DEV__ && onOpenDiagnostics !== undefined ? (
              <Text
                accessibilityRole="button"
                accessibilityLabel={t("dev.title")}
                testID="open-diagnostics"
                onPress={onOpenDiagnostics}
                style={styles.row}
              >
                <View style={styles.rowLeft}>
                  <Ionicons name="bug-outline" size={20} color="#3d4a45" />
                  <View>
                    <Text style={styles.rowTitle}>{t("dev.title")}</Text>
                    <Text style={styles.rowSub}>{t("dev.callsTitle")}</Text>
                  </View>
                </View>
                <Ionicons name="chevron-back" size={18} color="#5b6863" />
              </Text>
            ) : null}
            <Text
              accessibilityRole="button"
              accessibilityLabel={t("auth.signOut")}
              testID="sign-out"
              onPress={onSignOut}
              style={styles.signOut}
            >
              {t("auth.signOut")}
            </Text>
          </View>
        </>
      )}

      {failed ? (
        <Text style={styles.failure} accessibilityLiveRegion="polite">
          {t("common.offline")}
        </Text>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: "row",
    gap: 12,
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    alignItems: "flex-start",
  },
  bannerOk: { backgroundColor: "#e3f2ee", borderColor: "#b7dfd4" },
  bannerPending: { backgroundColor: "#fff3dc", borderColor: "#f0cf97" },
  bannerBody: { flex: 1, gap: 4 },
  bannerTitle: { fontSize: 15, fontWeight: "800", color: "#14201c", textAlign: align() },
  bannerText: { fontSize: 12, lineHeight: 18, color: "#3d4a45", textAlign: align() },
  card: {
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#dcd8ce",
    borderRadius: 16,
    padding: 14,
    gap: 10,
  },
  cardTitle: { fontSize: 15, fontWeight: "800", color: "#14201c", textAlign: align() },
  doc: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  docIcon: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: "#f6f5f1",
    alignItems: "center",
    justifyContent: "center",
  },
  docBody: { flex: 1, gap: 2 },
  docName: { fontSize: 14, fontWeight: "600", color: "#14201c", textAlign: align() },
  docMeta: { fontSize: 11, color: "#5b6863", textAlign: align() },
  expiry: { fontSize: 11, color: "#b3261e", textAlign: align() },
  state: {
    fontSize: 11,
    fontWeight: "800",
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  stateOk: { backgroundColor: "#e3f2ee", color: "#075e4e" },
  stateWait: { backgroundColor: "#fff3dc", color: "#8a5200" },
  stateMiss: { backgroundColor: "#fdeceb", color: "#b3261e" },
  upload: {
    minHeight: 44,
    minWidth: 88,
    borderRadius: 12,
    backgroundColor: "#0e7c66",
    color: "#ffffff",
    fontSize: 12,
    fontWeight: "800",
    textAlign: "center",
    textAlignVertical: "center",
    overflow: "hidden",
    paddingVertical: 12,
    paddingHorizontal: 10,
  },
  failure: { fontSize: 13, color: "#b3261e", textAlign: align() },
  note: { fontSize: 11, color: "#5b6863", textAlign: align(), lineHeight: 17 },
  row: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: "#dcd8ce",
    paddingTop: 10,
  },
  rowLeft: { flexDirection: "row", alignItems: "center", gap: 10, flexShrink: 1 },
  rowTitle: { fontSize: 14, fontWeight: "700", color: "#14201c", textAlign: align() },
  rowSub: { fontSize: 11, color: "#5b6863", textAlign: align() },
  signOut: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#dcd8ce",
    color: "#14201c",
    fontSize: 15,
    fontWeight: "700",
    textAlign: "center",
    textAlignVertical: "center",
    overflow: "hidden",
    paddingVertical: 13,
  },
  skeletonCard: {
    backgroundColor: "#ffffff",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#dcd8ce",
    padding: 16,
    gap: 10,
  },
  skeleton: { height: 14, borderRadius: 7, backgroundColor: "#ece8df" },
});
