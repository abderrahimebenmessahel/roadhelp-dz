/**
 * The CORS allowlist, one definition for HTTP and for the socket gateway.
 *
 * Both surfaces need the same answer — "may this origin talk to us?" — and two copies of that answer
 * drift: the REST API reflects an origin the socket refuses, and a developer debugging one of them
 * concludes the other is broken. This module is the single place.
 *
 * The origins are configuration, never a hard-coded list: a deployment adds its own web origins by
 * setting `CORS_ORIGINS` (comma-separated). The local dev apps are added ONLY outside production —
 * an allowlist that can never shrink is not an allowlist, and a production deployment that accepts
 * `http://localhost:5173` with credentials is one misconfigured bookmark away from an incident
 * (found by the Phase 2 security audit).
 */

/** The origins a local `docker compose up` deployment serves. */
const DEV_ORIGINS = [
  // The customer app: dev server and `vite preview` (what Playwright builds against).
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "http://127.0.0.1:4173",
  // The admin dashboard: compose serves 5174, Playwright's preview serves 4175. BOTH are needed, or
  // the dashboard's OTP login fails CORS in the e2e suite while working against compose.
  "http://localhost:5174",
  "http://127.0.0.1:5174",
  "http://localhost:4175",
  "http://127.0.0.1:4175",
] as const;

/** True in a production deployment, where the dev origins do not belong. */
export function isProduction(): boolean {
  return process.env["NODE_ENV"] === "production";
}

/** The configured allowlist: what the deployment declares, plus the dev apps outside production. */
export function allowedSocketOrigins(): readonly string[] {
  const configured = (process.env["CORS_ORIGINS"] ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  return isProduction() ? configured : [...DEV_ORIGINS, ...configured];
}

/** True when an origin may talk to this deployment. */
export function isAllowedOrigin(origin: string): boolean {
  return allowedSocketOrigins().includes(origin);
}
