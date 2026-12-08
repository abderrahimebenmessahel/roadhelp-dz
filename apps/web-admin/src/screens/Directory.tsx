/**
 * Mechanic-directory moderation.
 *
 * The queue is PENDING entries (a community submission, a provider's own listing, or an import); the
 * two decisions mirror the API: approve (the entry becomes searchable) and reject (with a reason that
 * is audited). The phone number is the one field staff may need to verify an entry, which is why the
 * queue route is staff-only.
 */

import { useState, type ReactElement } from "react";
import { directoryDecision, directoryQueue } from "../api/admin.js";
import type { Translator } from "../i18n/messages.js";
import { useAsync } from "../components/shared.js";

export function Directory({ t }: { readonly t: Translator }): ReactElement {
  const state = useAsync(directoryQueue, []);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState(false);

  async function decide(
    entryId: string,
    decision: "approve" | "reject",
    reason: string,
  ): Promise<void> {
    setMessage(null);
    setFailure(false);
    try {
      await directoryDecision(entryId, decision, reason);
      setMessage(decision === "approve" ? t("directory.approved") : t("directory.rejected"));
      state.reload();
    } catch {
      setFailure(true);
    }
  }

  return (
    <section aria-labelledby="directory-heading">
      <h2 id="directory-heading">{t("directory.title")}</h2>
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
      {state.loading && state.data === null ? <p>{t("common.loading")}</p> : null}
      {state.error !== null ? (
        <p className="error" role="alert">
          {t("common.error")}
        </p>
      ) : null}
      {state.data !== null && state.data.length === 0 ? <p>{t("directory.empty")}</p> : null}

      {state.data !== null && state.data.length > 0 ? (
        <table className="table">
          <caption className="visually-hidden">{t("directory.title")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("directory.entry")}</th>
              <th scope="col">{t("directory.type")}</th>
              <th scope="col">{t("directory.wilaya")}</th>
              <th scope="col">{t("common.reason")}</th>
              <th scope="col">{t("common.none")}</th>
            </tr>
          </thead>
          <tbody>
            {state.data.map((entry) => {
              const reason = reasons[entry.id] ?? "";
              return (
                <tr key={entry.id}>
                  <th scope="row">
                    {entry.name}
                    <br />
                    <span dir="ltr">
                      {entry.phoneE164 ?? entry.phoneMasked ?? t("common.unknown")}
                    </span>
                  </th>
                  <td>{t(`directoryType.${entry.type}`)}</td>
                  <td>{entry.wilaya}</td>
                  <td>
                    <label className="visually-hidden" htmlFor={`entry-reason-${entry.id}`}>
                      {t("common.reason")}
                    </label>
                    <input
                      id={`entry-reason-${entry.id}`}
                      value={reason}
                      placeholder={t("common.reason")}
                      onChange={(event) => {
                        setReasons({ ...reasons, [entry.id]: event.target.value });
                      }}
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      onClick={() => {
                        void decide(entry.id, "approve", reason);
                      }}
                    >
                      {t("directory.approve")}
                    </button>
                    <button
                      type="button"
                      disabled={reason.trim().length < 3}
                      onClick={() => {
                        void decide(entry.id, "reject", reason);
                      }}
                    >
                      {t("directory.reject")}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}
