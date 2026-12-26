/**
 * The optional proposal-band matrix and the cached market statistic (ADR-0017, ADR-0018).
 *
 * The range is OFF by default: drivers may propose any positive whole-dinar price up to the
 * technical ceiling. An administrator can explicitly enable a configured percentage band for a
 * service × vehicle class if a later legal answer requires it; every save is audited server-side.
 * The reference itself remains the tariff engine's output.
 */

import { useState, type FormEvent, type ReactElement } from "react";
import {
  marketStats,
  proposalRanges,
  updateProposalRange,
  type MarketStatRow,
  type ProposalRange,
} from "../api/admin.js";
import { useAsync } from "../components/shared.js";
import type { Locale } from "@roadhelp/shared";
import type { Translator } from "../i18n/messages.js";

export interface PricingProps {
  readonly t: Translator;
  readonly locale: Locale;
  readonly isAdmin: boolean;
}

export function Pricing({ t, locale, isAdmin }: PricingProps): ReactElement {
  const ranges = useAsync(proposalRanges, []);
  const stats = useAsync(marketStats, []);

  return (
    <section aria-labelledby="pricing-heading">
      <h2 id="pricing-heading">{t("pricing.title")}</h2>
      <p className="plain">{t("pricing.intro")}</p>

      {ranges.loading ? <p>{t("common.loading")}</p> : null}
      {ranges.error !== null ? (
        <p className="error" role="alert">
          {t("common.error")}
        </p>
      ) : null}
      {ranges.data !== null ? (
        <table className="table">
          <caption className="visually-hidden">{t("pricing.title")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("pricing.service")}</th>
              <th scope="col">{t("pricing.vehicle")}</th>
              <th scope="col">{t("pricing.enabled")}</th>
              <th scope="col">{t("pricing.min")}</th>
              <th scope="col">{t("pricing.max")}</th>
              <th scope="col">{t("common.none")}</th>
            </tr>
          </thead>
          <tbody>
            {ranges.data.map((range) => (
              <RangeRow
                key={`${range.serviceType}:${range.vehicleClass}`}
                range={range}
                t={t}
                isAdmin={isAdmin}
                onSaved={ranges.reload}
              />
            ))}
          </tbody>
        </table>
      ) : null}
      {!isAdmin ? <p className="plain">{t("pricing.readonly")}</p> : null}

      <h3>{t("pricing.marketTitle")}</h3>
      <p className="plain">{t("pricing.marketHint")}</p>
      {stats.loading ? <p>{t("common.loading")}</p> : null}
      {stats.error !== null ? (
        <p className="error" role="alert">
          {t("common.error")}
        </p>
      ) : null}
      {stats.data !== null ? (
        stats.data.available ? (
          <>
            <p className="plain">
              {t("pricing.generated", {
                date:
                  stats.data.generatedAt === null
                    ? "—"
                    : new Date(stats.data.generatedAt).toLocaleString(),
              })}
            </p>
            {stats.data.cells.length === 0 ? <p>{t("pricing.noStats")}</p> : null}
            {stats.data.cells.length > 0 ? (
              <table className="table">
                <caption className="visually-hidden">{t("pricing.marketTitle")}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t("pricing.class")}</th>
                    <th scope="col">{t("pricing.band")}</th>
                    <th scope="col">{t("pricing.region")}</th>
                    <th scope="col">{t("pricing.series")}</th>
                    <th scope="col">{t("pricing.count")}</th>
                    <th scope="col">{t("pricing.providers")}</th>
                    <th scope="col">{t("pricing.meanTotal")}</th>
                    <th scope="col">{t("pricing.medianTotal")}</th>
                    <th scope="col">{t("pricing.meanKm")}</th>
                    <th scope="col">{t("pricing.medianKm")}</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.data.cells.map((cell) => (
                    <MarketRow
                      key={`${cell.vehicleClass}:${cell.distanceBand}:${cell.region}:${cell.series}`}
                      cell={cell}
                      t={t}
                      locale={locale}
                    />
                  ))}
                </tbody>
              </table>
            ) : null}
          </>
        ) : (
          <p className="plain">{t("pricing.unavailable")}</p>
        )
      ) : null}
    </section>
  );
}

function RangeRow({
  range,
  t,
  isAdmin,
  onSaved,
}: {
  readonly range: ProposalRange;
  readonly t: Translator;
  readonly isAdmin: boolean;
  readonly onSaved: () => void;
}): ReactElement {
  const [enabled, setEnabled] = useState(range.enabled);
  const [minPct, setMinPct] = useState(String(range.minBp / 100));
  const [maxPct, setMaxPct] = useState(String(range.maxBp / 100));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState(false);

  const min = Number(minPct);
  const max = Number(maxPct);
  const valid = Number.isFinite(min) && Number.isFinite(max) && min > 0 && max >= min && max <= 200;

  async function save(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!valid) {
      setFailure(true);
      setMessage(t("pricing.invalid"));
      return;
    }
    setBusy(true);
    setFailure(false);
    setMessage(null);
    try {
      await updateProposalRange(
        range.serviceType,
        range.vehicleClass,
        enabled,
        Math.round(min * 100),
        Math.round(max * 100),
      );
      setMessage(t("pricing.saved"));
      onSaved();
    } catch {
      setFailure(true);
      setMessage(t("common.error"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <tr>
      <td>{t(`serviceType.${range.serviceType}`)}</td>
      <td>{t(`vehicleClass.${range.vehicleClass}`)}</td>
      <td>
        <label className="field__check">
          <input
            type="checkbox"
            checked={enabled}
            aria-label={`${t("pricing.enabled")} — ${t(`serviceType.${range.serviceType}`)} ${t(
              `vehicleClass.${range.vehicleClass}`,
            )}`}
            disabled={!isAdmin || busy}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          {enabled ? t("pricing.on") : t("pricing.off")}
        </label>
      </td>
      <td>
        <input
          className="field__input"
          type="number"
          min="1"
          max="200"
          step="0.5"
          value={minPct}
          aria-label={`${t("pricing.min")} — ${t(`serviceType.${range.serviceType}`)} ${t(
            `vehicleClass.${range.vehicleClass}`,
          )}`}
          disabled={!isAdmin || busy}
          onChange={(event) => setMinPct(event.target.value)}
        />
      </td>
      <td>
        <input
          className="field__input"
          type="number"
          min="1"
          max="200"
          step="0.5"
          value={maxPct}
          aria-label={`${t("pricing.max")} — ${t(`serviceType.${range.serviceType}`)} ${t(
            `vehicleClass.${range.vehicleClass}`,
          )}`}
          disabled={!isAdmin || busy}
          onChange={(event) => setMaxPct(event.target.value)}
        />
      </td>
      <td>
        {isAdmin ? (
          <form
            onSubmit={(event) => {
              void save(event);
            }}
          >
            <button type="submit" disabled={busy || !valid}>
              {t("pricing.save")}
            </button>
            {message === null ? null : (
              <span className={failure ? "error" : "notice"} role={failure ? "alert" : "status"}>
                {message}
              </span>
            )}
          </form>
        ) : null}
      </td>
    </tr>
  );
}

function MarketRow({
  cell,
  t,
  locale,
}: {
  readonly cell: MarketStatRow;
  readonly t: Translator;
  readonly locale: Locale;
}): ReactElement {
  const money = (minor: number | null): string =>
    minor === null
      ? t("pricing.suppressed")
      : new Intl.NumberFormat(locale === "ar" ? "ar-DZ" : "fr-DZ", {
          style: "currency",
          currency: "DZD",
          maximumFractionDigits: 0,
        }).format(Math.round(minor / 100));
  return (
    <tr>
      <td>{t(`vehicleClass.${cell.vehicleClass}`)}</td>
      <td dir="ltr">{cell.distanceBand}</td>
      <td dir="ltr">{cell.region}</td>
      <td>{cell.series === "selected" ? t("pricing.selected") : t("pricing.proposed")}</td>
      <td>{cell.proposalCount}</td>
      <td>{cell.providerCount}</td>
      <td>{money(cell.meanTotalMinor)}</td>
      <td>{money(cell.medianTotalMinor)}</td>
      <td>{money(cell.meanPerKmMinor)}</td>
      <td>{money(cell.medianPerKmMinor)}</td>
    </tr>
  );
}
