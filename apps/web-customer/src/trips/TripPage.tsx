/**
 * The public trip page: what a recipient with no account sees on a shared link (KL-40).
 *
 * THE RULE THIS PAGE EXISTS TO KEEP: the recipient is a family member waiting at home, not a
 * customer. So this page shows the trip's status, the provider's name and vehicle class, the pickup
 * and a coarse position, and it NEVER asks for a login, never mints a session, and never offers to
 * navigate — the last of those is what would turn a shared link into an account-creation funnel.
 *
 * Every value on screen comes from the API's own response. Nothing is computed here: no ETA is
 * derived from a distance, no status is guessed from a position, and a field the API stops sending
 * simply stops appearing. A page that filled the gaps itself would be showing a recipient a trip the
 * platform is not reporting.
 *
 * The expired case is deliberate: unknown, expired and malformed tokens answer IDENTICALLY from the
 * server, so this screen cannot tell them apart either, and says the same sentence for all three.
 */

import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import type { Locale } from "@roadhelp/shared";
import { readTripLive, type TripLive } from "../api/client.js";

/**
 * The same map the customer's flow uses, loaded on demand for the same reason (App.tsx): ~1 MB of
 * maplibre and the PMTiles reader must not stand between a waiting family member and a status line.
 */
const MapView = lazy(() =>
  import("../map/MapView.js").then((module) => ({ default: module.MapView })),
);

export interface TripPageProps {
  /** The share token, read from the URL's own path — never from a query string, never from storage. */
  readonly token: string;
  readonly locale: Locale;
  readonly t: (key: string, params?: Record<string, string>) => string;
}

/** What the page is doing, which decides whether a refresh button is offered. */
type Phase = "loading" | "live" | "expired";

export function TripPage({ token, locale, t }: TripPageProps): ReactElement {
  const [phase, setPhase] = useState<Phase>("loading");
  const [trip, setTrip] = useState<TripLive | null>(null);

  /**
   * A counter for the latest load, so a slow response from an earlier token cannot overwrite a newer
   * one. A recipient who opens two links in one tab (or the browser restores one) would otherwise
   * see the first trip's provider on the second trip's page.
   */
  const latest = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    const mine = (latest.current += 1);
    setPhase("loading");
    try {
      const next = await readTripLive(token);
      if (mine !== latest.current) return;
      setTrip(next);
      setPhase("live");
    } catch {
      if (mine !== latest.current) return;
      // Unknown, expired and malformed are the SAME case here, exactly as the server answers them: a
      // page that said "this link expired" for one and "no such link" for the other would be telling
      // a token-walker which of their guesses landed.
      setTrip(null);
      setPhase("expired");
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="trip" dir={locale === "ar" ? "rtl" : "ltr"}>
      <header className="trip__header">
        <h1>{t("trip.title")}</h1>
      </header>

      {phase === "loading" ? <p className="trip__loading">{t("common.loading")}</p> : null}

      {phase === "expired" ? (
        <section className="trip__expired" role="alert">
          <p>{t("trip.expired")}</p>
          <p>{t("trip.expiredBody")}</p>
        </section>
      ) : null}

      {phase === "live" && trip !== null ? (
        <section className="trip__live">
          <p className="trip__status" aria-live="polite" data-testid="trip-status">
            {t(`status.${trip.status}`)}
          </p>
          <dl className="trip__facts">
            <dt>{t("trip.provider")}</dt>
            <dd>{trip.providerName ?? t("trip.providerUnknown")}</dd>
            <dt>{t("trip.vehicle")}</dt>
            <dd>{trip.providerClass === null ? "—" : t(`providerClass.${trip.providerClass}`)}</dd>
            <dt>{t("trip.eta")}</dt>
            <dd>
              {trip.etaSeconds === null
                ? t("trip.etaUnknown")
                : t("trip.etaMinutes", {
                    minutes: String(Math.max(1, Math.round(trip.etaSeconds / 60))),
                  })}
            </dd>
          </dl>

          {/*
            The map is rendered only when a position exists: a map centred on nothing is a grey box,
            which is the failure this app already spent a phase on. When it has not arrived yet the
            recipient is told so in words, which is the same answer the API gives (`null`, never a
            pin at (0, 0) in the Gulf of Guinea).
          */}
          {trip.providerPosition === null ? (
            <p className="trip__noPosition">{t("trip.noPosition")}</p>
          ) : (
            <Suspense fallback={<div className="trip__map trip__map--pending" />}>
              <MapView pickup={trip.pickup} provider={trip.providerPosition} height={220} t={t} />
            </Suspense>
          )}

          {/* A refresh, not a poll: the page is read by a person, so it updates when asked. */}
          <button type="button" className="trip__refresh" onClick={() => void load()}>
            {t("trip.refresh")}
          </button>
          <p className="trip__privacy">{t("trip.privacy")}</p>
        </section>
      ) : null}
    </div>
  );
}
