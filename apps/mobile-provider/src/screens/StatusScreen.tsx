/**
 * The provider's own status: who they are to the platform, and what they still owe it.
 *
 * THE RULE (docs/API-DESIGN.md §2): a provider is `PENDING` until an administrator has reviewed the
 * required documents, and `SATISFIED` means "reviewed and approved by an administrator" — never
 * "valid" (docs/LEGAL-CHECKLIST.md §3). This screen therefore never tells a provider their licence is
 * valid, only that an administrator looked at it, and it never invents a requirement: the list comes
 * from the API, because the list is admin-configurable data and a hard-coded copy would be wrong the
 * day an administrator adds a document type.
 *
 * The upload goes through the storage adapter (AGENTS.md: no file is written from an app directly):
 * the API mints a short-lived pre-signed URL, the app PUTs the bytes to it, and then records the
 * object key. The PUT is the only step that touches MinIO, so in a deployment without storage the
 * failure is the PUT's — with the key recorded nowhere and the requirement still missing. That is the
 * honest outcome, which is why the copy says the upload will fail in such a deployment rather than
 * pretending otherwise (docs/KNOWN-LIMITS.md).
 */

import { useEffect, useState, type ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import type { Locale } from "@roadhelp/shared";
import {
  type ProviderVerificationStatus,
  type RequirementState,
  type RequirementVerification,
} from "@roadhelp/api-client";
import { apiRequest } from "../api/session";
import { EmptyState, PrimaryButton, Screen, align } from "../components/Screen";
import type { Translator } from "../i18n/messages";

export interface StatusScreenProps {
  readonly t: Translator;
  readonly locale: Locale;
}

/**
 * The message key a requirement's state becomes.
 *
 * The API's own vocabulary, all seven of it (`providers.service.ts`'s `stateFor`): the most it can
 * report is that an administrator reviewed a document and approved it, and an expiry gap is reported
 * as a gap rather than papered over (docs/LEGAL-CHECKLIST.md §3).
 */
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

/** The message key the provider's own status becomes. */
function statusKey(providerStatus: ProviderVerificationStatus["providerStatus"]): string {
  switch (providerStatus) {
    case "VERIFIED":
      return "status.verified";
    case "SUSPENDED":
    case "BANNED":
      return "status.suspended";
    default:
      return "status.pending";
  }
}

/** The requirement's own description, in the active language. The API supplies both. */
function descriptionFor(
  requirement: RequirementVerification,
  locale: Locale,
  fallback: string,
): string {
  const own = locale === "ar" ? requirement.descriptionAr : requirement.descriptionFr;
  return own ?? fallback;
}

export function StatusScreen({ t, locale }: StatusScreenProps): ReactElement {
  const [verification, setVerification] = useState<ProviderVerificationStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  /** A failed upload is a fact about the DOCUMENT, not about the account: the screen stays usable. */
  const [uploadFailed, setUploadFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  /** Read the provider's own verification state. */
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

  if (failed) {
    return (
      <Screen title={t("tab.status")} onRefresh={refresh} refreshing={refreshing}>
        <EmptyState body={t("common.offline")} t={t} />
      </Screen>
    );
  }

  if (verification === null) {
    return (
      <Screen title={t("tab.status")} onRefresh={refresh} refreshing={refreshing}>
        <EmptyState body={t("common.loading")} t={t} />
      </Screen>
    );
  }

  /**
   * Upload one document, through the storage adapter.
   *
   * The sequence is the part that must not be got wrong: a document uploaded but NOT recorded is a
   * document the platform cannot see, and a document recorded but NOT stored is a row pointing at
   * nothing. The picker's own cancellation is not a failure — the provider changed their mind, and
   * the screen stays exactly as it was.
   */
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
      // The bytes go to the URL the server minted, which is short-lived and points at the object.
      const put = await fetch(target.url, {
        method: "PUT",
        headers: { "content-type": "application/pdf" },
        body: await toBlobBody(file.uri),
      });
      if (!put.ok) throw new Error(`storage answered ${String(put.status)}`);
      // Only after the bytes are stored does the row exist.
      await apiRequest((api) =>
        api.submitProviderDocument({
          requirementId: requirement.requirementId,
          storageKey: target.objectKey,
        }),
      );
      // Fire-and-forget on purpose: the upload succeeded, and a failed REFRESH must not be reported
      // as a failed upload.
      void load();
    } catch {
      // The docs survive a failed upload: a provider whose connection dropped should not also lose
      // the list of what they still owe, and the message names the upload rather than the account.
      setUploadFailed(true);
    } finally {
      setUploading(null);
    }
  }

  return (
    <Screen title={t("tab.status")} onRefresh={refresh} refreshing={refreshing}>
      <Text style={styles.status}>{t(statusKey(verification.providerStatus))}</Text>
      {verification.isComplete ? null : (
        <>
          <Text style={styles.body}>{t("status.pendingBody")}</Text>
          <Text style={styles.body} testID="docs-remaining">
            {t("docs.remainingCount", { count: String(verification.missingDocumentTypes.length) })}
          </Text>
        </>
      )}

      <Text style={styles.heading}>{t("docs.title")}</Text>
      {verification.requirements.map((requirement) => (
        <View key={requirement.requirementId} style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.type}>
              {descriptionFor(requirement, locale, requirement.documentType)}
            </Text>
            <Text style={styles.state}>{t(requirementKey(requirement.state))}</Text>
          </View>
          {requirement.expiringWithin30Days ? (
            <Text style={styles.expiry}>{t("docs.expiring")}</Text>
          ) : null}
          {requirement.state === "SATISFIED" ? null : (
            <PrimaryButton
              label={
                uploading === requirement.requirementId ? t("docs.uploading") : t("docs.upload")
              }
              onPress={() => void upload(requirement)}
              disabled={uploading !== null}
              testID={`upload-${requirement.documentType}`}
            />
          )}
        </View>
      ))}

      <Text style={styles.note}>{t("docs.notValid")}</Text>
      {uploadFailed ? <Text style={styles.failure}>{t("docs.uploadFailed")}</Text> : null}
    </Screen>
  );
}

/**
 * Read a picked file into a body `fetch` can send.
 *
 * React Native's `fetch` accepts a Blob, and a file URI from the document picker is a path on the
 * device's cache — so the bytes are read here rather than passed as a string. This is the only place
 * the app touches a file's contents, and it is gated on the server having already authorised this
 * object's key.
 */
async function toBlobBody(uri: string): Promise<Blob> {
  const response = await fetch(uri);
  return response.blob();
}

const styles = StyleSheet.create({
  status: { fontSize: 20, fontWeight: "700", color: "#0b4f4a", textAlign: align() },
  body: { fontSize: 15, color: "#3d3a34", textAlign: align() },
  heading: { fontSize: 18, fontWeight: "700", color: "#0b4f4a", textAlign: align() },
  card: {
    padding: 12,
    gap: 8,
    backgroundColor: "#ffffff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#d8d2c7",
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    minHeight: 44,
  },
  type: { flexShrink: 1, fontSize: 16, fontWeight: "600", color: "#1c1b19", textAlign: align() },
  state: { fontSize: 15, color: "#5c584f" },
  expiry: { fontSize: 14, color: "#b42318" },
  note: { fontSize: 13, color: "#5c584f", textAlign: align() },
  failure: { fontSize: 14, color: "#b42318", textAlign: align() },
});
