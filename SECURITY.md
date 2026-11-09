# Security Policy — RoadHelp DZ (نجدة الطريق)

## Supported versions

This repository is **pre-launch and unreleased**. There is no release, no tag, and no deployed
instance to which a security fix could be back-ported.

| Version                        | Supported                               | Notes                                                                    |
| ------------------------------ | --------------------------------------- | ------------------------------------------------------------------------ |
| `main` (unreleased)            | Phase 0 only — see the exclusions below | The only branch that exists. No release history.                         |
| Any tagged or released version | **None**                                | No version has ever been released. Anything claiming otherwise is wrong. |

A fix lands on `main` and is released as part of the next phase. There is no patched older line.

## Reporting a vulnerability

**No security contact has been designated yet.** This is deliberately honest.

- There is **no** security email address, **no** intake form, and **no** PGP key published here,
  because none has been created. Inventing an address that nobody reads would be worse than saying
  so plainly.
- The repository is **pre-launch**: the API, the dispatch engine and the provider app are not built
  (see [`docs/KNOWN-LIMITS.md`](docs/KNOWN-LIMITS.md)), so a live customer exposes no data.
- **Until the owner configures an address, report directly to the repository owner**, through a
  private channel the owner controls. That is the only route that reaches a human.
- The placeholder in [`docs/SECURITY.md`](docs/SECURITY.md) §6 and this file will be replaced by
  the owner before any public release, and that replacement is itself a tracked item — see
  `docs/KNOWN-LIMITS.md`.

A report is welcome on anything in scope of the threat model below, most of all: a flaw in money
computation, in the request state machine, or in who is allowed to see a stranded person's location.

## What is intentionally NOT in scope for external reports

Because the platform has no running service, reports about the following cannot be acted on today
and are not expected:

- Anything requiring a live deployment (there is none): rate-limit effectiveness under real
  traffic, production TLS/HSTS headers, production CORS behaviour, real reverse-proxy behaviour.
- Logistics of a live incident: breach notification timing, on-call response, user notification —
  all Phase 7 deliverables, none of which exist yet.
- Third-party accounts (SMS, push, payment providers): no accounts exist, so nothing can be
  exercised against them.
- Legal characterisation of a reported issue (a "licence violation" in the sense of provider
  authorisation) — that is a question for counsel in
  [`docs/LEGAL-CHECKLIST.md`](docs/LEGAL-CHECKLIST.md), not a vulnerability class.

Report them anyway if you think we are wrong about that; the list above is a statement about our
current state, not a rule about your judgement.

## Threat model and legal obligations

- **[`docs/SECURITY.md`](docs/SECURITY.md)** — the real threat model: the assets (location history
  of stranded people, provider documents, phone numbers, price snapshots, audit log), the trust
  boundaries, the STRIDE analysis, and the ASVS L2 control checklist.
- **[`docs/LEGAL-CHECKLIST.md`](docs/LEGAL-CHECKLIST.md)** — Law 18-07 duties (consent,
  minimisation, retention, export, erasure, processor terms) and the emergency-number/SOS duties.
  A data-protection report is a legal event as well as a technical one.
- **Per-phase audit findings** belong in `docs/PHASE-REPORTS/phase-N.md`; `security-auditor` runs at
  the end of phases 1, 2, 5, 6 and 7.

## Practices this repository already enforces

Drawn from the control checklist in [`docs/SECURITY.md`](docs/SECURITY.md) §5. The unchecked items
there are not enforced yet; the ones below are either already enforced or are enforced in code as it
lands:

- **Secrets are env-only.** `.env.example` is the only committed environment file and it contains no
  working values; `.gitignore` excludes `.env`, `*.key`, `*.pem`, `*.p12` and
  `service-account*.json`. Dependency and secret scanning run in CI (see the security job in
  `.github/workflows/ci.yml`).
- **No secrets in client bundles or fixtures.** Integration adapters are selected by environment
  variables, and contract tests replay recorded HTTP fixtures with no credentials in them
  (ADR-0008).
- **Strict typing as a safety control.** `strict: true`, `noUncheckedIndexedAccess: true`, no `any`
  in application code without a written justification in the same file, enforced by ESLint.
- **Validation at every boundary.** Zod schemas at HTTP handlers, queue jobs, webhooks and webhook
  receivers; unknown fields are rejected rather than ignored. Money and state transitions live in
  exactly one module each.
- **Fail closed.** Ambiguous authorization denies; unhandled request errors return a generic 500
  with the detail logged server-side; stack traces, SQL and internal ids never reach a client
  (RFC 7807 with a stable `code`).
- **Server-side pricing only.** The client never sends a price; a `price` field in a request body
  is a validation error, and the price snapshot is immutable (ADR-0010).
- **Concurrency is enforced in the database.** Acceptance is a single conditional `UPDATE`, with a
  one-accepted-offer-per-request constraint as the final backstop, not application code alone
  (ADR-0015).
- **Public infrastructure is development-only.** The public OSM tile servers and the public OSRM
  demo server are never used outside a local test; production uses the Geofabrik extract and a
  self-hosted OSRM and Nominatim (ADR-0011).
- **Dependency and secret scanning in CI with a blocking severity threshold** is configured in
  `.github/workflows/ci.yml`; the secret-scan step is non-blocking while its script is absent and
  becomes blocking when it lands.

---

**Status**: Phase 0. No security contact designated, no security intake exists, no release exists.
This file is a policy placeholder on purpose, not a finished disclosure channel.
