/**
 * Injection tokens for the tariff module's dependencies.
 *
 * They are string tokens rather than class references because the app module provides them with
 * `useFactory` over configuration, and a class token would make the provider and the injected type
 * the same symbol — which is how a store that cannot be swapped in gets written.
 */
export const TARIFF_STORE_PROVIDER = "TARIFF_STORE";
export const CLOCK_PROVIDER = "CLOCK";
/** The tariff service token, so a controller does not depend on decorator metadata. */
export const TARIFF_SERVICE = "TARIFF_SERVICE";
