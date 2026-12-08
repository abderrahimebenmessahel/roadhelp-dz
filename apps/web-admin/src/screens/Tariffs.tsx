/**
 * Tariff management, with the HARD cap on screen.
 *
 * A tariff change is a new VERSION, never an edit (ADR-0010): a request's price is frozen into a
 * snapshot that points at the version it was priced with, so changing the row would change the past.
 * The form shows `maxFareMinor` as the cap it is, and the API/database refuse a cap below the floor.
 */

import { useEffect, useState, type ReactElement } from "react";
import type { Tariff, TariffDraft } from "../api/admin.js";
import { createTariff, tariffs } from "../api/admin.js";
import type { Translator } from "../i18n/messages.js";
import { NumberField, TextField, useAsync } from "../components/shared.js";

export interface TariffsProps {
  readonly t: Translator;
  readonly locale: "ar" | "fr";
  readonly isAdmin: boolean;
}

/** The form's starting point before a version is loaded; the effect below replaces it with the live one. */
const EMPTY_DRAFT: TariffDraft = {
  name: "",
  baseFareMinor: 0,
  perKmMinor: 0,
  minFareMinor: 0,
  maxFareMinor: 0,
  cancelFeeMinor: 0,
  graceWindowSeconds: 120,
  nightSurchargeBp: 0,
  remoteSurchargeBp: 0,
  remoteThresholdKm: 40,
  nightWindowStartHour: 22,
  nightWindowEndHour: 6,
};

function draftFrom(current: Tariff): TariffDraft {
  return {
    name: "",
    baseFareMinor: current.baseFareMinor,
    perKmMinor: current.perKmMinor,
    minFareMinor: current.minFareMinor,
    maxFareMinor: current.maxFareMinor,
    cancelFeeMinor: current.cancelFeeMinor,
    graceWindowSeconds: current.graceWindowSeconds,
    nightSurchargeBp: current.nightSurchargeBp,
    remoteSurchargeBp: current.remoteSurchargeBp,
    remoteThresholdKm: current.remoteThresholdKm,
    nightWindowStartHour: current.nightWindowStartHour,
    nightWindowEndHour: current.nightWindowEndHour,
  };
}

export function Tariffs({ t, locale, isAdmin }: TariffsProps): ReactElement {
  const state = useAsync(tariffs, []);
  const [draft, setDraft] = useState<TariffDraft>(EMPTY_DRAFT);
  const [loadedVersion, setLoadedVersion] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState(false);

  // Re-sync the form whenever the VERSION changes — including after a successful create, when the
  // reload brings a new current version. The old code only filled the draft once, so the next submit
  // carried the previous version's numbers (Phase 5 review).
  useEffect(() => {
    const current = state.data?.current ?? null;
    if (current === null) return;
    if (loadedVersion === current.version) return;
    setDraft(draftFrom(current));
    setLoadedVersion(current.version);
  }, [state.data, loadedVersion]);

  async function submit(): Promise<void> {
    setMessage(null);
    setFailure(false);
    try {
      const created = await createTariff(draft);
      setMessage(t("tariffs.created", { version: String(created.version) }));
      state.reload();
    } catch {
      setFailure(true);
    }
  }

  const current = state.data?.current ?? null;
  const versions = state.data?.versions ?? [];

  return (
    <section aria-labelledby="tariffs-heading">
      <h2 id="tariffs-heading">{t("tariffs.title")}</h2>
      {state.loading && current === null ? <p>{t("common.loading")}</p> : null}
      {state.error !== null ? (
        <p className="error" role="alert">
          {t("common.error")}
        </p>
      ) : null}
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

      {current !== null ? (
        <section aria-labelledby="tariff-current-heading">
          <h3 id="tariff-current-heading">
            {t("tariffs.current")} — {t("tariffs.version", { version: String(current.version) })}
          </h3>
          <dl className="facts">
            <Fact
              label={t("tariffs.cap")}
              value={money(current.maxFareMinor, locale, current.currency)}
              strong
            />
            <Fact
              label={t("tariffs.base")}
              value={money(current.baseFareMinor, locale, current.currency)}
            />
            <Fact
              label={t("tariffs.perKm")}
              value={money(current.perKmMinor, locale, current.currency)}
            />
            <Fact
              label={t("tariffs.min")}
              value={money(current.minFareMinor, locale, current.currency)}
            />
            <Fact
              label={t("tariffs.cancelFee")}
              value={money(current.cancelFeeMinor, locale, current.currency)}
            />
            <Fact label={t("tariffs.grace")} value={String(current.graceWindowSeconds)} />
          </dl>
        </section>
      ) : null}

      {isAdmin ? (
        <form
          className="panel"
          aria-labelledby="tariff-form-heading"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <h3 id="tariff-form-heading">{t("tariffs.create")}</h3>
          <p className="meta">{t("tariffs.moneyHint")}</p>
          <TextField
            id="tariff-name"
            label={t("tariffs.name")}
            value={draft.name ?? ""}
            onChange={(value) => {
              setDraft({ ...draft, name: value });
            }}
          />
          <NumberField
            id="tariff-cap"
            label={t("tariffs.cap")}
            value={draft.maxFareMinor}
            onChange={(value) => {
              setDraft({ ...draft, maxFareMinor: value });
            }}
          />
          <NumberField
            id="tariff-base"
            label={t("tariffs.base")}
            value={draft.baseFareMinor}
            onChange={(value) => {
              setDraft({ ...draft, baseFareMinor: value });
            }}
          />
          <NumberField
            id="tariff-per-km"
            label={t("tariffs.perKm")}
            value={draft.perKmMinor}
            onChange={(value) => {
              setDraft({ ...draft, perKmMinor: value });
            }}
          />
          <NumberField
            id="tariff-min"
            label={t("tariffs.min")}
            value={draft.minFareMinor}
            onChange={(value) => {
              setDraft({ ...draft, minFareMinor: value });
            }}
          />
          <NumberField
            id="tariff-cancel-fee"
            label={t("tariffs.cancelFee")}
            value={draft.cancelFeeMinor}
            onChange={(value) => {
              setDraft({ ...draft, cancelFeeMinor: value });
            }}
          />
          <NumberField
            id="tariff-grace"
            label={t("tariffs.grace")}
            value={draft.graceWindowSeconds}
            min={1}
            onChange={(value) => {
              setDraft({ ...draft, graceWindowSeconds: value });
            }}
          />
          <NumberField
            id="tariff-night-bp"
            label={t("tariffs.nightBp")}
            value={draft.nightSurchargeBp}
            onChange={(value) => {
              setDraft({ ...draft, nightSurchargeBp: value });
            }}
          />
          <NumberField
            id="tariff-remote-bp"
            label={t("tariffs.remoteBp")}
            value={draft.remoteSurchargeBp}
            onChange={(value) => {
              setDraft({ ...draft, remoteSurchargeBp: value });
            }}
          />
          <NumberField
            id="tariff-threshold"
            label={t("tariffs.threshold")}
            value={draft.remoteThresholdKm}
            onChange={(value) => {
              setDraft({ ...draft, remoteThresholdKm: value });
            }}
          />
          {draft.maxFareMinor < draft.minFareMinor ? (
            <p className="error" role="alert">
              {t("tariffs.capError")}
            </p>
          ) : null}
          <button type="submit" disabled={draft.maxFareMinor < draft.minFareMinor}>
            {t("tariffs.create")}
          </button>
        </form>
      ) : null}

      {versions.length > 0 ? (
        <section aria-labelledby="tariff-history-heading">
          <h3 id="tariff-history-heading">{t("tariffs.history")}</h3>
          <table className="table">
            <caption className="visually-hidden">{t("tariffs.title")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("tariffs.version", { version: "#" })}</th>
                <th scope="col">{t("tariffs.cap")}</th>
                <th scope="col">{t("audit.when")}</th>
              </tr>
            </thead>
            <tbody>
              {versions.map((version: Tariff) => (
                <tr key={version.id}>
                  <th scope="row">
                    {version.version} — {version.name}
                  </th>
                  <td>{money(version.maxFareMinor, locale, version.currency)}</td>
                  <td dir="ltr">{new Date(version.effectiveFrom).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
    </section>
  );
}

function Fact(props: {
  readonly label: string;
  readonly value: string;
  readonly strong?: boolean;
}): ReactElement {
  return (
    <>
      <dt>{props.label}</dt>
      <dd className={props.strong === true ? "strong" : undefined}>{props.value}</dd>
    </>
  );
}

/**
 * Locale-formatted money from integer minor units (AGENTS.md §8: no hard-coded formatting). The
 * currency comes from the row, not from this file.
 */
function money(minor: number, locale: "ar" | "fr", currency: string): string {
  return new Intl.NumberFormat(locale === "ar" ? "ar-DZ" : "fr-DZ", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
  }).format(minor / 100);
}
