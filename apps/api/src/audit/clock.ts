/**
 * The application clock, as a provider.
 *
 * docs/DATA-MODEL.md §1: "All application clocks come from an injected `Clock` port; tests use a fake
 * clock." The port itself is `@roadhelp/shared`'s `Clock`; this module is only the Nest token and the
 * default wiring for it, because the directory and providers modules both need one and a module that
 * calls `new Date()` directly cannot be tested for "expiring within 30 days".
 */

import { systemClock, type Clock } from "@roadhelp/shared";

export const CLOCK = Symbol("CLOCK");

/** The default provider: the real system clock. Tests replace it with `fixedClock`. */
export const systemClockProvider = {
  provide: CLOCK,
  useValue: systemClock satisfies Clock,
};
