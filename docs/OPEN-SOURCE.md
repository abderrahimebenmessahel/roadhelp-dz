# Open-source readiness — what is and is not production-ready

This document states the status plainly. The repository is licensed under **Apache-2.0** and is
publicly readable, but it is **not a production service** and must not be presented to real
customers as one.

## What is implemented and verified

- **Monorepo** (pnpm workspaces, strict TypeScript): `apps/api` (NestJS), `apps/worker` (BullMQ),
  `apps/web-customer` (React PWA, Arabic RTL + French), `apps/web-admin` (React dashboard),
  `apps/mobile-provider` (Expo React Native).
- **Shared domain rules** (`packages/shared`, 100 % unit coverage): integer money and tariff
  arithmetic, the request state machine with legal-transitions-only, proposal bounds/warnings,
  Algerian phone normalisation, launch-region geometry, diagnostics and i18n keys.
- **Dispatch engine** (`packages/dispatch`): PostGIS nearest-eligible candidates, self-hosted OSRM
  routing, fairness, batched offers, offer/proposal expiry, and concurrency enforced by database
  locks + partial unique indexes (no double acceptance/selection).
- **Pricing & proposals (ADR-0017 / ADR-0018):** server-computed frozen reference price; drivers may
  propose any positive whole-dinar price up to a configurable technical ceiling; the optional
  percentage band is OFF by default and editable by an admin (audited); customer sees reference and
  published market average beside every proposal, a high-price warning, a one-proposal notice, and
  can decline all to wait or widen the search; provider app asks to confirm unusual prices; the
  market statistic comes only from explicit proposals and is suppressed below 5 proposals / 3
  providers.
- **Accounts and trust:** OTP auth with rotating refresh tokens, RBAC (customer/provider/moderator/
  admin/super-admin), provider onboarding + document review, community directory moderation,
  disputes, ratings, audit log, Trip share links and live tracking.
- **Local stack and map pipeline:** one-command `pnpm quickstart`; Compose services for PostGIS,
  Redis, API, worker, web apps, Prometheus/Grafana and optional self-hosted OSRM/tiles; scripts to
  fetch the Geofabrik Algeria extract, build the OSRM graph, PMTiles and glyphs locally. **No map
  data, tiles, OSM extract, secrets, logs, APKs or keystores are committed.**
- **Tests:** `pnpm verify:full` was green on 2026-12-27 (typecheck, lint, format, unit, integration
  against real PostGIS/Redis Testcontainers, 500-request simulator with 0 double selections and SQL
  statistics oracle, compose smoke, Playwright customer/admin e2e).
- **Open-source hygiene (2026-12-27):** Apache-2.0 `LICENSE`, `NOTICE`,
  `THIRD-PARTY-LICENSES.md`; `pnpm license:scan` reports **0 incompatible / 0 unknown** licences
  (527 installed packages); gitleaks reports **no leaks** on the working tree and full history with
  the documented test-fixture allowlist; no `.env`, `.device-session.json`, keystore, APK/AAB, tile,
  OSM extract or log is tracked or present in history. EAS project ids and machine-specific Windows
  paths were removed from the current tree/history; development credentials are local-only.
- **CI:** GitHub Actions runs lint, typecheck, format, unit tests, integration tests with real
  PostGIS/Redis containers, project and gitleaks secret scans, and the licence scan. An optional
  GHCR image workflow exists but is **disabled**; no container images are published.

## What is NOT production-ready

Do not launch this as a real paid or public emergency service without closing these items (tracked
in [`KNOWN-LIMITS.md`](KNOWN-LIMITS.md) and [`LEGAL-CHECKLIST.md`](LEGAL-CHECKLIST.md)):

1. **No production deployment or operations.** There is no production environment, TLS/reverse
   proxy configuration, backups/restore drill, on-call/incident runbook, monitoring integration, or
   release process. Phase 7 (operations, security review, launch readiness) is not complete.
2. **Legal questions remain open.** Provider licensing/authorisation, insurance, entity form,
   consumer/competition-law review (Annex P), data-protection filings and terms are not answered.
   The source licence being Apache-2.0 is **not** legal clearance for operating the service.
   Counsel's answer may require enabling/configuring the optional proposal band (ADR-0018).
3. **External integrations are not verified live.** SMS/email OTP adapters are contract-level only;
   in development OTP prints to the API log (refused in production). Push notifications, payment
   (cash-only behind a flag), partner API keys/webhooks and geocoding are incomplete or untested
   against live providers. Phase 6 (partner API/webhooks, retention purge, operations features) has
   not started. The retention-purge worker path deliberately fails loudly instead of pretending to
   delete data.
4. **Provider mobile app field validation is partial.** Emulator flows and Jest render tests pass;
   physical-device GPS/background-location, Arabic TTS, haptics and an EAS cloud build are not
   proven (see `docs/EMULATOR-RUN.md` §4). Keystore/APK release signing is not configured in the
   repository (by design).
5. **Map data freshness and coverage.** The launch region is Sétif + Bordj Bou Arreridj and the A1
   corridor by configuration; tiles/extracts are built on demand, not scheduled. Map data is ODbL
   and requires attribution; check `THIRD-PARTY-LICENSES.md` before redistributing derived data.
6. **Development defaults are not production settings.** `.env.example` and
   `compose/docker-compose.yml` are local-development-only (placeholder passwords, `127.0.0.1`
   ports, console OTP, in-memory storage option). Production must supply generated secrets, real
   OTP delivery, MinIO-backed document storage, HTTPS origins and `NODE_ENV=production`.
7. **No warranty or SLA.** Apache-2.0 provides the software "AS IS"; the project is maintained on a
   best-effort basis. Security reports use GitHub Private Vulnerability Reporting; there is no
   guaranteed response time or bug bounty.

## Reproduce the checks

```bash
pnpm install --frozen-lockfile
pnpm verify:quick
pnpm license:scan
# secret scan (requires Docker):
docker run --rm -v "$PWD:/repo" ghcr.io/gitleaks/gitleaks:latest git /repo \
  --config /repo/.gitleaks.toml --no-banner --redact --no-color --exit-code 1
# full suite (maps required for routing/e2e):
pnpm maps:download && pnpm maps:osrm && pnpm maps:tiles && pnpm maps:glyphs
pnpm quickstart
pnpm verify:full
```

The honest register of every skipped or unproven check is
[`KNOWN-LIMITS.md`](KNOWN-LIMITS.md). If this document and that register disagree, the register is
more specific; update both in the same change.
