/**
 * Disputes: the customer's reports and the requests an operator has put in dispute.
 *
 * The two actions are the shared state machine's DONE -> DISPUTED and DISPUTED -> RESOLVED, with a
 * mandatory reason that lands in the request history and the audit log. Moderators and admins may
 * both decide a dispute (Phase 5's RBAC matrix); the API enforces it.
 */

import { useState, type ReactElement } from "react";
import type { DisputeItem } from "../api/admin.js";
import { disputes, transitionDispute } from "../api/admin.js";
import type { Translator } from "../i18n/messages.js";
import { useAsync } from "../components/shared.js";

export function Disputes({ t }: { readonly t: Translator }): ReactElement {
  const state = useAsync(disputes, []);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState(false);

  async function act(item: DisputeItem, action: "open" | "resolve"): Promise<void> {
    const reason = reasons[item.requestId] ?? "";
    if (reason.trim().length < 3) return;
    setMessage(null);
    setFailure(false);
    try {
      await transitionDispute(item.requestId, action, reason);
      setMessage(action === "open" ? t("disputes.opened") : t("disputes.resolved"));
      setReasons({ ...reasons, [item.requestId]: "" });
      state.reload();
    } catch {
      setFailure(true);
    }
  }

  return (
    <section aria-labelledby="disputes-heading">
      <h2 id="disputes-heading">{t("disputes.title")}</h2>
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
      {state.data !== null && state.data.length === 0 ? <p>{t("disputes.empty")}</p> : null}

      {state.data !== null && state.data.length > 0 ? (
        <table className="table">
          <caption className="visually-hidden">{t("disputes.title")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("disputes.request")}</th>
              <th scope="col">{t("disputes.status")}</th>
              <th scope="col">{t("disputes.stars")}</th>
              <th scope="col">{t("disputes.report")}</th>
              <th scope="col">{t("common.reason")}</th>
              <th scope="col">{t("common.none")}</th>
            </tr>
          </thead>
          <tbody>
            {state.data.map((item) => {
              const reason = reasons[item.requestId] ?? "";
              return (
                <tr key={item.requestId}>
                  <th scope="row" dir="ltr">
                    {item.requestId.slice(0, 8)}
                  </th>
                  <td>{t(`status.${item.status}`)}</td>
                  <td>{item.stars === null ? t("common.none") : String(item.stars)}</td>
                  <td>{item.report ?? t("common.none")}</td>
                  <td>
                    <label className="visually-hidden" htmlFor={`reason-${item.requestId}`}>
                      {t("common.reason")}
                    </label>
                    <input
                      id={`reason-${item.requestId}`}
                      value={reason}
                      placeholder={t("common.reason")}
                      onChange={(event) => {
                        setReasons({ ...reasons, [item.requestId]: event.target.value });
                      }}
                    />
                  </td>
                  <td>
                    {item.status === "DONE" ? (
                      <button
                        type="button"
                        disabled={reason.trim().length < 3}
                        onClick={() => {
                          void act(item, "open");
                        }}
                      >
                        {t("disputes.open")}
                      </button>
                    ) : null}
                    {item.status === "DISPUTED" ? (
                      <button
                        type="button"
                        disabled={reason.trim().length < 3}
                        onClick={() => {
                          void act(item, "resolve");
                        }}
                      >
                        {t("disputes.resolve")}
                      </button>
                    ) : null}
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
