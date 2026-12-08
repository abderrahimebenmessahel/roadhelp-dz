/**
 * The audit trail: append-only in the database, paged here.
 *
 * The only filter the dashboard offers is the action name, because that is the question an operator
 * actually asks ("who changed provider statuses?"). Pages grow with "load more"; the API's offset is
 * one page at a time, and re-reading the first page is how a reviewer sees a decision made a minute
 * ago without a separate refresh control.
 */

import { useState, type ReactElement } from "react";
import { audit } from "../api/admin.js";
import type { Translator } from "../i18n/messages.js";
import { useAsync } from "../components/shared.js";

export function Audit({ t }: { readonly t: Translator }): ReactElement {
  const [action, setAction] = useState("");
  const [limit, setLimit] = useState(50);
  const state = useAsync(() => audit({ action: action.trim(), limit }), [action, limit]);

  return (
    <section aria-labelledby="audit-heading">
      <h2 id="audit-heading">{t("audit.title")}</h2>
      <p className="filters">
        <label htmlFor="audit-action">{t("audit.filterAction")}</label>
        <input
          id="audit-action"
          value={action}
          placeholder={t("audit.actionExample")}
          onChange={(event) => {
            setAction(event.target.value);
            setLimit(50);
          }}
        />
        <button type="button" onClick={() => state.reload()}>
          {t("common.reload")}
        </button>
      </p>

      {state.loading && state.data === null ? <p>{t("common.loading")}</p> : null}
      {state.error !== null ? (
        <p className="error" role="alert">
          {t("common.error")}
        </p>
      ) : null}
      {state.data !== null && state.data.items.length === 0 ? <p>{t("audit.empty")}</p> : null}

      {state.data !== null && state.data.items.length > 0 ? (
        <>
          <table className="table">
            <caption className="visually-hidden">{t("audit.title")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("audit.when")}</th>
                <th scope="col">{t("audit.actor")}</th>
                <th scope="col">{t("audit.action")}</th>
                <th scope="col">{t("audit.entity")}</th>
              </tr>
            </thead>
            <tbody>
              {state.data.items.map((entry) => (
                <tr key={entry.id}>
                  <td dir="ltr">{new Date(entry.createdAt).toLocaleString()}</td>
                  <td>
                    {entry.actorRole ?? t("common.unknown")}
                    {entry.actorId === null ? "" : ` · ${entry.actorId.slice(0, 8)}`}
                  </td>
                  <th scope="row" dir="ltr">
                    {entry.action}
                  </th>
                  <td>
                    {entry.entityType} · <span dir="ltr">{entry.entityId.slice(0, 8)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {state.data.nextOffset !== null && limit < 200 ? (
            <button
              type="button"
              onClick={() => {
                setLimit((current) => Math.min(200, current + 50));
              }}
            >
              {t("audit.more")}
            </button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
