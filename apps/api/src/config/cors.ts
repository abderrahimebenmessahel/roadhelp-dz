/**
 * The CORS allowlist, one definition for HTTP and for the socket gateway.
 *
 * Both surfaces need the same answer — "may this origin talk to us?" — and two copies of that answer
 * drift: the REST API reflects an origin that the socket refuses, and a developer debugging one of
 * them concludes the other is broken. This module is the single place.
 *
 * The origins are configuration, never a hard-coded list: a deployment adds its own web origins by
 * setting `CORS_ORIGINS` (comma-separated), and the local dev apps are the default because
 * `docker compose up` serves them on those ports.
 */

/** The origins a local `docker compose up` deployment serves. */
const DEV_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "http://127.0.0.1:4173",
] as const;

/** The configured allowlist: the dev origins, plus whatever the deployment declares. */
export function allowedSocketOrigins(): readonly string[] {
  const configured = (process.env["CORS_ORIGINS"] ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  return [...DEV_ORIGINS, ...configured];
}

/** True when an origin may talk to this deployment. */
export function isAllowedOrigin(origin: string): boolean {
  return allowedSocketOrigins().includes(origin);
}
