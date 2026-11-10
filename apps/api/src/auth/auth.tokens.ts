/**
 * The auth module's injection tokens.
 *
 * They live in their own file so the services and the module can share them without importing each
 * other: `auth.module.ts` provides these tokens, and `auth.service.ts` / `auth.guard.ts` consume
 * them. A direct import either way would be a cycle, which the repo's flat ESLint config rejects
 * (`import-x/no-cycle`).
 *
 * Every port behind a token has at least one deliberately-failing path:
 *  - no `DATABASE_URL` / `REDIS_URL` in the environment throws `IntegrationNotConfiguredError`
 *    from the module's factory, so the app that imports this module refuses to boot rather than
 *    serving an unauthenticated or unlimited-OTP path (AGENTS.md §2.2);
 *  - `OTP_DELIVERY` has no default at all — see `auth.module.ts`.
 */

/** The identity-table port (`auth.store.ts`). */
export const AUTH_STORE = "AUTH_STORE";

/** The OTP rate-limit port (`rate-limit.store.ts`). */
export const RATE_LIMIT_STORE = "RATE_LIMIT_STORE";

/** The delivery port for login codes (`OtpDeliveryPort` in auth.service.ts). */
export const OTP_DELIVERY = "OTP_DELIVERY";

/**
 * The injected clock (DATA-MODEL §1: "all application clocks come from an injected Clock port").
 *
 * The token is auth-specific on purpose: `app.module.ts` already exposes its own global `CLOCK`, and
 * two global providers registered under one token string would silently override each other — the
 * winner depending on module import order, which is exactly the kind of hidden coupling the port
 * pattern exists to prevent.
 */
export const CLOCK = "AUTH_CLOCK";
