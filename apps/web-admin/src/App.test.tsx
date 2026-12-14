/**
 * The admin shell, its catalog, and the sign-in gate.
 *
 * WHAT is asserted here, and why each one is worth a test:
 *
 *  1. the two catalogs hold the SAME keys — a key that exists only in French is an Arabic operator
 *     reading a thrown error, and `translate` throwing is correct but invisible until render;
 *  2. every status / provider class / document state the screens interpolate has a label in both
 *     languages, because the screens build those keys at runtime;
 *  3. the app opens signed-out, in French LTR, on the operator sign-in — not on a dashboard that
 *     every request would 403;
 *  4. switching to Arabic flips the whole document (RTL), the same rule as the customer app.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  PROVIDER_CLASSES,
  PROVIDER_STATUSES,
  REQUEST_STATUSES,
  SERVICE_TYPES,
  VEHICLE_CLASSES,
} from "@roadhelp/shared";

import { App } from "./App.js";
import { DEFAULT_LOCALE, MESSAGES, useMessages } from "./i18n/messages.js";

const LOCALES = ["fr", "ar"] as const;

afterEach(() => {
  cleanup();
});

describe("the admin catalog", () => {
  it("holds the same keys in French and in Arabic", () => {
    const french = Object.keys(MESSAGES.fr).sort();
    const arabic = Object.keys(MESSAGES.ar).sort();
    expect(arabic.filter((key) => !french.includes(key))).toEqual([]);
    expect(french.filter((key) => !arabic.includes(key))).toEqual([]);
  });

  it("labels every runtime-built vocabulary key in both languages", () => {
    const derived = [
      ...REQUEST_STATUSES.map((status) => `status.${status}`),
      ...PROVIDER_STATUSES.map((status) => `status.${status}`),
      ...PROVIDER_CLASSES.map((providerClass) => `providerClass.${providerClass}`),
      ...VEHICLE_CLASSES.map((vehicleClass) => `vehicleClass.${vehicleClass}`),
      ...SERVICE_TYPES.map((serviceType) => `serviceType.${serviceType}`),
      ...[
        "MISSING",
        "NOT_SUBMITTED",
        "AWAITING_REVIEW",
        "REJECTED",
        "EXPIRY_MISSING",
        "EXPIRED",
        "SATISFIED",
      ].map((state) => `state.${state}`),
    ];
    for (const locale of LOCALES) {
      for (const key of derived) {
        expect(MESSAGES[locale][key], `${key} is missing in ${locale}`).toBeTypeOf("string");
      }
    }
  });

  it("throws on a missing key rather than rendering it", () => {
    expect(() => useMessages("fr")("no.such.key")).toThrow(/Unknown message key/);
  });
});

describe("the admin shell", () => {
  it("opens signed-out, in French LTR, on the operator sign-in", () => {
    render(<App />);

    expect(DEFAULT_LOCALE).toBe("fr");
    expect(document.documentElement.lang).toBe("fr");
    expect(document.documentElement.dir).toBe("ltr");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      useMessages("fr")("admin.title"),
    );
    // The sign-in form, not a dashboard: no tab is reachable before a staff session exists.
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      useMessages("fr")("login.title"),
    );
    expect(screen.getByLabelText(useMessages("fr")("login.phone"))).toBeTruthy();
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("flips the whole document to RTL when the operator switches to Arabic", () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "العربية" }));

    expect(document.documentElement.lang).toBe("ar");
    expect(document.documentElement.dir).toBe("rtl");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      useMessages("ar")("login.title"),
    );
  });
});
