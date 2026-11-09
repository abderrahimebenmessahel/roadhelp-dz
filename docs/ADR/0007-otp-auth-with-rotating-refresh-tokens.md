# ADR-0007: SMS/email OTP auth with rotating refresh tokens

- **Status**: Accepted
- **Date**: 2026-11-09
- **Phase**: 0

## Context

Users are stranded drivers and tow-truck operators on Algerian phone numbers. Passwords would be
forgotten, shared, and reused; and a password store would be a liability. Phone is the identity we
need anyway (providers must be callable).

## Decision

- **Identity is the phone number** in E.164 `+213` form. Normalisation happens server-side; local
  forms (`0X XX XX XX XX`) are accepted on input.
- **Login is a one-time code** sent by SMS; an email OTP is the fallback when SMS is unavailable
  (both behind the port in ADR-0008).
- Codes are 6 digits, single-use, expire after a short TTL, and are rate-limited per number and per IP.
- **Access tokens are short-lived JWTs** (minutes), signed with a key from env, carrying `sub`,
  `role`, and a token version.
- **Refresh tokens are opaque, rotating, and stored hashed** in Redis/Postgres. Each refresh issues a
  new refresh token and revokes the previous one; reuse of a revoked token revokes the whole family
  (reuse detection).
- **RBAC** via role guards: `CUSTOMER`, `PROVIDER`, `ADMIN`, `PARTNER` (plus `SUPER_ADMIN` for tariff
  and ban authority). Every route declares the roles it accepts.

## Consequences

- A leak of the access-token signing key is catastrophic, so it is env-only and rotatable via a
  `tokenVersion` counter (see `docs/SECURITY.md`).
- OTP depends on the SMS adapter; when SMS is down, login is down, and the failure must be loud and
  recorded rather than silently falling back to a permissive path.
- No password reset flow is needed, which removes a whole class of account-takeover bugs.
