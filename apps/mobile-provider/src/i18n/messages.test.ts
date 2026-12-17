/**
 * The message catalog's completeness, in both locales.
 *
 * WHY THIS TEST EXISTS (AGENTS.md §8): a key that exists in Arabic and is missing in French renders
 * a THROWN error in French — which is the correct behaviour (`translate` throws) but is a blank
 * screen for a French provider. So the two catalogs are asserted to hold the SAME keys, and the keys
 * the screens actually ask for are asserted to exist in both.
 *
 * It is deliberately an open list: the catalog grows one key at a time with the screens that use it,
 * and a fixed list would have to be edited every time a screen got a sentence.
 */

import { describe, expect, it } from "vitest";
import {
  PROBLEM_TYPES,
  PROVIDER_CLASSES,
  REQUEST_STATUSES,
  VEHICLE_CLASSES,
} from "@roadhelp/shared";
import { MESSAGES, DEFAULT_LOCALE, translate } from "./messages";
import { nextStatus } from "../api/job";
import { TABS } from "../tabs";

const LOCALES = ["ar", "fr"] as const;

describe("the provider app's catalog", () => {
  it("holds the same keys in Arabic and in French", () => {
    const arabic = Object.keys(MESSAGES.ar).sort();
    const french = Object.keys(MESSAGES.fr).sort();

    // A key missing on either side is a provider reading a thrown error, so the diff is reported.
    expect(
      french.filter((key) => !arabic.includes(key)),
      "keys French has and Arabic does not",
    ).toEqual([]);
    expect(
      arabic.filter((key) => !french.includes(key)),
      "keys Arabic has and French does not",
    ).toEqual([]);
  });

  it("translates the keys the screens ask for, in both languages", () => {
    const used = [
      "auth.title",
      "auth.body",
      "auth.phone",
      "auth.sendCode",
      "auth.code",
      "auth.verify",
      "auth.codeWrong",
      "auth.sendFailed",
      "auth.signOut",
      "status.pending",
      "status.verified",
      "status.suspended",
      "status.ACCEPTED",
      "status.EN_ROUTE",
      "status.ARRIVED",
      "status.IN_PROGRESS",
      "status.DONE",
      "docs.satisfied",
      "docs.pending",
      "docs.rejected",
      "docs.missing",
      "docs.expiryMissing",
      "docs.expired",
      "docs.expiring",
      "docs.upload",
      "offers.acceptReference",
      "offers.decline",
      "offers.submitProposal",
      "offers.referencePrice",
      "offers.allowedRange",
      "offers.priceInputLabel",
      "offers.priceInvalid",
      "offers.priceBelowRange",
      "offers.priceAboveRange",
      "offers.proposalUnavailable",
      "offers.marketAverage",
      "offers.marketMean",
      "offers.marketMedian",
      "offers.marketMeanPerKm",
      "offers.marketMedianPerKm",
      "offers.waitingTitle",
      "offers.waitingBody",
      "offers.yourProposal",
      "offers.withdraw",
      "offers.pricingRule",
      "offers.waitingRule",
      "offers.result.cancelled",
      "offers.result.expired",
      "offers.result.withdrawn",
      "job.next.EN_ROUTE",
      "job.next.ARRIVED",
      "job.next.IN_PROGRESS",
      "job.next.DONE",
      "job.release",
      "job.navigate",
      "money.previous",
      "money.current",
      "waiting.navigate",
      "providerClass.TOW_TRUCK",
      "problem.FLAT_TYRE",
      "vehicle.CITADINE",
    ];

    for (const locale of LOCALES) {
      for (const key of used) {
        expect(MESSAGES[locale][key], `${key} is missing in ${locale}`).toBeTypeOf("string");
        expect(MESSAGES[locale][key]?.length ?? 0).toBeGreaterThan(0);
      }
    }
  });

  it("translates every label a loop over the domain vocabulary can produce", () => {
    // These keys are not typed: they are built at runtime as `tab.${entry}`, `status.${status}`,
    // `job.next.${next}` and so on. A missing one is a throw inside render, so the lists they are
    // built FROM are walked here — a screen that adds a step cannot ship without its word.
    const derived = [
      ...TABS.map((tab) => `tab.${tab}`),
      ...REQUEST_STATUSES.map((status) => `status.${status}`),
      ...PROVIDER_CLASSES.map((providerClass) => `providerClass.${providerClass}`),
      ...PROBLEM_TYPES.map((problem) => `problem.${problem}`),
      ...VEHICLE_CLASSES.map((vehicle) => `vehicle.${vehicle}`),
      // Every "next step" button the job screen can show, for every provider class.
      ...PROVIDER_CLASSES.flatMap((providerClass) =>
        REQUEST_STATUSES.map((status) => nextStatus(status, { providerClass })).flatMap((next) =>
          next === null ? [] : [`job.next.${next}`],
        ),
      ),
    ];

    for (const locale of LOCALES) {
      for (const key of derived) {
        expect(MESSAGES[locale][key], `${key} is missing in ${locale}`).toBeTypeOf("string");
      }
    }
  });

  it("defaults to Arabic, the primary language", () => {
    expect(DEFAULT_LOCALE).toBe("ar");
  });

  it("substitutes the placeholders it is given, and leaves the ones it is not", () => {
    expect(translate("ar", "docs.remainingCount", { count: "3" })).toContain("3");
    // An unknown placeholder stays as itself, so a missing value is visible rather than silent.
    expect(translate("ar", "docs.remainingCount", { other: "x" })).toContain("{count}");
  });

  it("throws on a missing key, so a typo is a red test and not a blank screen", () => {
    expect(() => translate("ar", "no.such.key")).toThrow(/missing message/);
  });
});
