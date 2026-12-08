/**
 * The board's counts, from one SQL snapshot.
 *
 * No charts: the dashboard answers "is anything stuck?" with numbers an operator can compare, and the
 * time series lives in Prometheus where it belongs.
 */

import type { ReactElement } from "react";
import { metrics } from "../api/admin.js";
import type { Translator } from "../i18n/messages.js";
import { useAsync } from "../components/shared.js";

export function Metrics({ t }: { readonly t: Translator }): ReactElement {
  const state = useAsync(metrics, []);

  return (
    <section aria-labelledby="metrics-heading">
      <h2 id="metrics-heading">{t("metrics.title")}</h2>
      {state.loading && state.data === null ? <p>{t("common.loading")}</p> : null}
      {state.error !== null ? (
        <p className="error" role="alert">
          {t("common.error")}
        </p>
      ) : null}

      {state.data !== null ? (
        <>
          <ul className="cards">
            <Card label={t("metrics.online")} value={state.data.onlineProviders} />
            <Card label={t("metrics.openOffers")} value={state.data.openOffers} />
            <Card label={t("metrics.openDisputes")} value={state.data.openDisputes} />
            <Card label={t("metrics.reportedRatings")} value={state.data.reportedRatings} />
            <Card label={t("metrics.todayRequests")} value={state.data.today.requestsCreated} />
            <Card label={t("metrics.todayCompleted")} value={state.data.today.completed} />
          </ul>

          <div className="columns">
            <Counts t={t} title={t("metrics.requests")} counts={state.data.requests} />
            <Counts t={t} title={t("metrics.providers")} counts={state.data.providers} />
          </div>
        </>
      ) : null}
    </section>
  );
}

function Card({ label, value }: { readonly label: string; readonly value: number }): ReactElement {
  return (
    <li className="card">
      <span className="card__value">{value}</span>
      <span className="card__label">{label}</span>
    </li>
  );
}

function Counts(props: {
  readonly t: Translator;
  readonly title: string;
  readonly counts: Readonly<Record<string, number>>;
}): ReactElement {
  const entries = Object.entries(props.counts).sort(([a], [b]) => a.localeCompare(b));
  return (
    <section aria-label={props.title}>
      <h3>{props.title}</h3>
      <ul className="plain">
        {entries.map(([status, count]) => (
          <li key={status}>
            {props.t(`status.${status}`)}: <strong>{count}</strong>
          </li>
        ))}
      </ul>
    </section>
  );
}
