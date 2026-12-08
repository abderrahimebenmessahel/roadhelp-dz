/**
 * The live board: active requests and online providers on the self-hosted map.
 *
 * The map component is the admin's own (same archive, same CSP build), because the customer's map
 * component is built around one driver's flow; what is reused is the tile pipeline and the style's
 * road/water/place schema. The positions arrive already coarsened to three decimals from the API.
 */

import { useEffect, useState, type ReactElement } from "react";
import type { LiveProvider, LiveRequest } from "../api/admin.js";
import { live } from "../api/admin.js";
import type { Translator } from "../i18n/messages.js";
import { useAsync } from "../components/shared.js";
import { AdminMap } from "../map/AdminMap.js";

export function Live({ t }: { readonly t: Translator }): ReactElement {
  const state = useAsync(live, []);
  const [refreshedAt, setRefreshedAt] = useState<string | null>(null);

  // The board is a snapshot, not a stream: a 15-second poll is enough for an operator, and the API's
  // live route is budgeted. The interval is cleared on unmount.
  useEffect(() => {
    const timer = setInterval(() => {
      state.reload();
    }, 15_000);
    return () => {
      clearInterval(timer);
    };
  }, [state.reload]);

  useEffect(() => {
    if (state.data !== null) setRefreshedAt(state.data.generatedAt);
  }, [state.data]);

  return (
    <section aria-labelledby="live-heading">
      <h2 id="live-heading">{t("live.title")}</h2>
      {state.loading && state.data === null ? <p>{t("common.loading")}</p> : null}
      {state.error !== null ? (
        <p className="error" role="alert">
          {t("common.error")}
        </p>
      ) : null}
      {refreshedAt !== null ? (
        <p className="meta">
          {t("live.generated", { time: new Date(refreshedAt).toLocaleTimeString() })}
        </p>
      ) : null}

      {state.data !== null ? (
        <>
          <AdminMap
            t={t}
            requests={state.data.requests}
            providers={state.data.providers}
            height={420}
          />
          <div className="columns">
            <LiveRequests t={t} requests={state.data.requests} />
            <LiveProviders t={t} providers={state.data.providers} />
          </div>
        </>
      ) : null}
    </section>
  );
}

function LiveRequests(props: {
  readonly t: Translator;
  readonly requests: readonly LiveRequest[];
}): ReactElement {
  const { t, requests } = props;
  return (
    <section aria-labelledby="live-requests-heading">
      <h3 id="live-requests-heading">{t("live.requests")}</h3>
      {requests.length === 0 ? <p>{t("live.empty")}</p> : null}
      {requests.length > 0 ? (
        <table className="table">
          <caption className="visually-hidden">{t("live.requests")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("disputes.request")}</th>
              <th scope="col">{t("disputes.status")}</th>
              <th scope="col">{t("queue.provider")}</th>
              <th scope="col">{t("live.providers")}</th>
            </tr>
          </thead>
          <tbody>
            {requests.map((request) => (
              <tr key={request.requestId}>
                <th scope="row" dir="ltr">
                  {request.requestId.slice(0, 8)}
                </th>
                <td>{t(`status.${request.status}`)}</td>
                <td>{request.providerName ?? t("common.none")}</td>
                <td dir="ltr">
                  {request.providerPosition === null
                    ? t("live.noPosition")
                    : `${String(request.providerPosition.lat)}, ${String(request.providerPosition.lng)}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}

function LiveProviders(props: {
  readonly t: Translator;
  readonly providers: readonly LiveProvider[];
}): ReactElement {
  const { t, providers } = props;
  return (
    <section aria-labelledby="live-providers-heading">
      <h3 id="live-providers-heading">{t("live.providers")}</h3>
      <ul className="plain">
        {providers.map((provider) => (
          <li key={provider.providerId}>
            {provider.legalName} — {t(`providerClass.${provider.providerClass}`)} —{" "}
            <span dir="ltr">
              {provider.position === null
                ? t("live.noPosition")
                : `${String(provider.position.lat)}, ${String(provider.position.lng)}`}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
