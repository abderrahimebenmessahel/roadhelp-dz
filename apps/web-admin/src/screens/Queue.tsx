/**
 * The provider verification queue and its decisions.
 *
 * What an operator sees: the PENDING accounts (or any other status via the filter), the documents the
 * ADMIN configured as requirements with their state, and the three decisions the API supports —
 * accept/reject a document, verify the provider, suspend or ban them. Every button calls a real
 * route; there is no disabled placeholder anywhere (AGENTS.md §2).
 *
 * RBAC: a MODERATOR reviews documents, a full ADMIN verifies/suspends/bans. The buttons that need
 * the higher role are not rendered for a moderator — the API refuses them anyway, and a control that
 * only produces a 403 is noise.
 */

import { useState, type ReactElement } from "react";
import type { ProviderVerification, QueueItem } from "../api/admin.js";
import {
  documentDownloadUrl,
  providerVerification,
  queue as loadQueue,
  reviewDocument,
  setProviderStatus,
} from "../api/admin.js";
import type { Translator } from "../i18n/messages.js";
import { useAsync } from "../components/shared.js";

export interface QueueProps {
  readonly t: Translator;
  readonly isAdmin: boolean;
}

type Status = "PENDING" | "VERIFIED" | "SUSPENDED" | "BANNED";

export function Queue({ t, isAdmin }: QueueProps): ReactElement {
  const [status, setStatus] = useState<Status>("PENDING");
  const [selected, setSelected] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState(false);
  const [reason, setReason] = useState("");
  const [docReason, setDocReason] = useState("");

  const list = useAsync(() => loadQueue(status), [status, tick]);
  const detail = useAsync(
    () => (selected === null ? Promise.resolve(null) : providerVerification(selected)),
    [selected, tick],
  );

  const reload = (): void => {
    setTick((current) => current + 1);
  };

  async function decideDocument(
    documentId: string,
    decision: "APPROVED" | "REJECTED",
  ): Promise<void> {
    setMessage(null);
    setFailure(false);
    try {
      await reviewDocument(documentId, decision, decision === "REJECTED" ? docReason : "");
      setMessage(decision === "APPROVED" ? t("queue.docApproved") : t("queue.docRejected"));
      setDocReason("");
      reload();
    } catch {
      setFailure(true);
    }
  }

  async function decideProvider(next: "VERIFIED" | "SUSPENDED" | "BANNED"): Promise<void> {
    if (selected === null) return;
    setMessage(null);
    setFailure(false);
    try {
      const result = await setProviderStatus(
        selected,
        next,
        next === "VERIFIED" ? undefined : reason,
      );
      setMessage(
        next === "VERIFIED"
          ? t("queue.approved")
          : next === "SUSPENDED"
            ? t("queue.suspended", { count: String(result.offersCancelled) })
            : t("queue.banned", { count: String(result.offersCancelled) }),
      );
      setReason("");
      setSelected(null);
      reload();
    } catch {
      setFailure(true);
    }
  }

  /** Open the document the operator is about to decide. A review without the bytes is not a review. */
  async function viewDocument(documentId: string): Promise<void> {
    setMessage(null);
    setFailure(false);
    try {
      const target = await documentDownloadUrl(documentId);
      // Open only an HTTP(S) target. The URL is minted by our API, but a `javascript:` or `data:`
      // scheme reaching window.open would execute in a new document of this origin's context; the
      // scheme check is one line and removes the question (Phase 5 security review).
      const url = new URL(target.url);
      if (url.protocol !== "https:" && url.protocol !== "http:") {
        setMessage(t("queue.docMissing"));
        return;
      }
      window.open(url.toString(), "_blank", "noopener,noreferrer");
    } catch {
      setMessage(t("queue.docMissing"));
    }
  }

  return (
    <section aria-labelledby="queue-heading">
      <h2 id="queue-heading">{t("queue.title")}</h2>

      <p className="filters">
        <label htmlFor="queue-status">{t("queue.status")}</label>
        <select
          id="queue-status"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value as Status);
            setSelected(null);
          }}
        >
          <option value="PENDING">{t("status.PENDING")}</option>
          <option value="VERIFIED">{t("status.VERIFIED")}</option>
          <option value="SUSPENDED">{t("status.SUSPENDED")}</option>
          <option value="BANNED">{t("status.BANNED")}</option>
        </select>
      </p>

      {message !== null ? (
        <p className="notice" role="status">
          {message}
        </p>
      ) : null}
      {failure ? (
        <p className="error" role="alert">
          {t("common.error")}
        </p>
      ) : null}

      {list.loading ? <p>{t("common.loading")}</p> : null}
      {list.error !== null ? (
        <p className="error" role="alert">
          {t("common.error")}
        </p>
      ) : null}
      {list.data !== null && list.data.length === 0 ? <p>{t("queue.empty")}</p> : null}

      {list.data !== null && list.data.length > 0 ? (
        <table className="table">
          <caption className="visually-hidden">{t("queue.title")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("queue.provider")}</th>
              <th scope="col">{t("queue.class")}</th>
              <th scope="col">{t("queue.phone")}</th>
              <th scope="col">{t("queue.documents")}</th>
              <th scope="col">{t("queue.status")}</th>
              <th scope="col">{t("common.none")}</th>
            </tr>
          </thead>
          <tbody>
            {list.data.map((item) => (
              <QueueRow
                key={item.providerId}
                item={item}
                t={t}
                onOpen={() => setSelected(item.providerId)}
              />
            ))}
          </tbody>
        </table>
      ) : null}

      {selected !== null && detail.data !== null ? (
        <ProviderPanel
          t={t}
          isAdmin={isAdmin}
          detail={detail.data}
          reason={reason}
          docReason={docReason}
          onReason={setReason}
          onDocReason={setDocReason}
          onViewDocument={(documentId) => void viewDocument(documentId)}
          onDecideDocument={(documentId, decision) => void decideDocument(documentId, decision)}
          onDecideProvider={(next) => void decideProvider(next)}
        />
      ) : null}
    </section>
  );
}

function QueueRow(props: {
  readonly item: QueueItem;
  readonly t: Translator;
  readonly onOpen: () => void;
}): ReactElement {
  const { item, t } = props;
  return (
    <tr>
      <th scope="row">{item.legalName}</th>
      <td>{t(`providerClass.${item.providerClass}`)}</td>
      <td dir="ltr">{item.phoneMasked}</td>
      <td>
        {item.documents.pending} / {item.documents.approved} / {item.documents.rejected}
      </td>
      <td>{t(`status.${item.status}`)}</td>
      <td>
        <button type="button" onClick={props.onOpen}>
          {t("queue.open")}
        </button>
      </td>
    </tr>
  );
}

function ProviderPanel(props: {
  readonly t: Translator;
  readonly isAdmin: boolean;
  readonly detail: ProviderVerification;
  readonly reason: string;
  readonly docReason: string;
  readonly onReason: (value: string) => void;
  readonly onDocReason: (value: string) => void;
  readonly onDecideDocument: (documentId: string, decision: "APPROVED" | "REJECTED") => void;
  readonly onDecideProvider: (next: "VERIFIED" | "SUSPENDED" | "BANNED") => void;
  readonly onViewDocument: (documentId: string) => void;
}): ReactElement {
  const { t, detail, isAdmin } = props;
  return (
    <section className="panel" aria-labelledby="provider-panel-heading">
      <h3 id="provider-panel-heading">{t("queue.detail", { name: detail.providerId })}</h3>
      <p>
        {t("queue.status")}: <strong>{t(`status.${detail.providerStatus}`)}</strong>
      </p>

      <table className="table">
        <caption className="visually-hidden">{t("queue.requirement")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("queue.requirement")}</th>
            <th scope="col">{t("queue.requirementState")}</th>
            <th scope="col">{t("common.none")}</th>
          </tr>
        </thead>
        <tbody>
          {detail.requirements.map((requirement) => (
            <tr key={requirement.requirementId}>
              <th scope="row">
                {requirement.descriptionFr ?? requirement.descriptionAr ?? requirement.documentType}
              </th>
              <td>{t(`state.${requirement.state}`)}</td>
              <td>
                {requirement.documentId !== null && requirement.state === "AWAITING_REVIEW" ? (
                  <>
                    <label
                      className="visually-hidden"
                      htmlFor={`doc-reason-${requirement.requirementId}`}
                    >
                      {t("common.reason")}
                    </label>
                    <input
                      id={`doc-reason-${requirement.requirementId}`}
                      value={props.docReason}
                      placeholder={t("common.reason")}
                      onChange={(event) => {
                        props.onDocReason(event.target.value);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        props.onDecideDocument(requirement.documentId ?? "", "APPROVED");
                      }}
                    >
                      {t("queue.approveDoc")}
                    </button>
                    <button
                      type="button"
                      disabled={props.docReason.trim().length < 3}
                      onClick={() => {
                        props.onDecideDocument(requirement.documentId ?? "", "REJECTED");
                      }}
                    >
                      {t("queue.rejectDoc")}
                    </button>
                  </>
                ) : (
                  t("common.none")
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {isAdmin ? (
        <div className="panel__actions">
          <p>
            <label htmlFor="provider-reason">{t("common.reason")}</label>
            <input
              id="provider-reason"
              value={props.reason}
              onChange={(event) => {
                props.onReason(event.target.value);
              }}
            />
          </p>
          {!detail.isComplete ? (
            <p className="error" role="note">
              {t("queue.notComplete", { count: String(detail.missingDocumentTypes.length) })}
            </p>
          ) : null}
          <button
            type="button"
            disabled={!detail.isComplete || detail.providerStatus === "VERIFIED"}
            onClick={() => {
              props.onDecideProvider("VERIFIED");
            }}
          >
            {t("queue.verify")}
          </button>
          <button
            type="button"
            disabled={detail.providerStatus === "SUSPENDED" || props.reason.trim().length < 3}
            onClick={() => {
              props.onDecideProvider("SUSPENDED");
            }}
          >
            {t("queue.suspend")}
          </button>
          <button
            type="button"
            disabled={detail.providerStatus === "BANNED" || props.reason.trim().length < 3}
            onClick={() => {
              props.onDecideProvider("BANNED");
            }}
          >
            {t("queue.ban")}
          </button>
        </div>
      ) : null}
    </section>
  );
}
