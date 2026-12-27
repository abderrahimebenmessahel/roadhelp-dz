# Security Policy — RoadHelp DZ (نجدة الطريق)

## Supported versions

This repository is pre-launch and unreleased; `main` is the only supported line. No version has been
released or deployed, and no older branch is patched. A fix lands on `main`.

## Reporting a vulnerability

**Report privately through GitHub Private Vulnerability Reporting.**

1. Open this repository on GitHub.
2. Go to **Security → Report a vulnerability** (GitHub Private Vulnerability Reporting).
3. Include the affected commit or file, a minimal reproduction, the impact you believe it has, and
   any suggested fix. Do not include live credentials, real phone numbers, location data or other
   people's personal data; redact what is not needed.

Please do **not** open a public issue for a suspected vulnerability. Private reports are visible only
to the repository maintainers and invited collaborators. This project is maintained on a best-effort
basis and does not promise a guaranteed response time.

## Scope

In scope: the code in this repository, its HTTP/queue/webhook boundaries, authentication and
authorization rules, money and pricing rules, location privacy and retention controls, the local
Docker Compose development defaults, and the CI/secret/licence configuration.

Out of scope:

- Anything requiring a live production service (there is no production deployment in this
  repository) or another person's account or data.
- Testing that disrupts a service you do not own, social engineering, physical attacks, or
  automated high-volume scanning.
- Legal characterisation of the service (provider licensing, competition law, liability, personal
  data duties) — those are tracked as questions for counsel in
  [`docs/LEGAL-CHECKLIST.md`](docs/LEGAL-CHECKLIST.md), not as vulnerability reports.

## Security model and practices

- **[`docs/SECURITY.md`](docs/SECURITY.md)** — assets, trust boundaries, STRIDE analysis and the
  ASVS L2 control checklist.
- **[`docs/LEGAL-CHECKLIST.md`](docs/LEGAL-CHECKLIST.md)** — Law 18-07 duties and the open legal
  questions. A data-protection issue is both a security and a legal event.
- Secrets are environment-only. `.env.example` contains development placeholders only; `.env`,
  `.device-session.json`, keystores, APKs/AABs, OSM extracts, tiles, map artefacts and logs are
  git-ignored and excluded from public history.
- Every HTTP handler, queue job and webhook boundary validates with Zod and fails closed on
  ambiguous authorization.
- The development Compose stack is explicitly development-only (`NODE_ENV=development`), binds
  published ports to `127.0.0.1`, and refuses production mode with its default passwords or
  in-memory document storage. Console OTP delivery refuses to run when `NODE_ENV=production`.
- CI runs typecheck, lint, formatting, unit tests, integration tests, a secret scan and a dependency
  licence scan. `scripts/verify/license-scan.mjs` fails on GPL/AGPL/LGPL or unknown licences;
  `gitleaks` is used for history and working-tree secret scans.

## Disclosure

Once a fix is ready, the maintainer will coordinate disclosure with the reporter through the private
GitHub advisory. Please give a reasonable opportunity to ship a fix before publishing details.
