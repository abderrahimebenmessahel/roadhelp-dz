# ADR-0014: Licence and legal form are deferred; a placeholder only

- **Status**: Superseded by ADR-0019 (Apache-2.0 licence, 2026-12-27)
- **Date**: 2026-11-09
- **Phase**: 0

## Context

The owner has explicitly instructed: decide the licence before the first commit, and note that a
free/open-source licence weakens the negotiating position with a corporate partner (e.g. Yassir). In
Phase 0 the owner chose to **defer** the decision until after the Phase 0 artifacts are approved.

Meanwhile a repository is expected to be complete: `LICENSE`, `SECURITY.md`, `CONTRIBUTING.md`.
Leaving `LICENSE` absent entirely would break tooling and signal an unfinished repository.

## Decision

- `LICENSE` contains a **placeholder** header stating that no licence is granted yet, that
  distribution is not permitted, and that the terms are to be decided by the owner before the first
  public commit or push.
- `.github/`, `docs/` and CI treat the absence of a real licence as expected, not as an error.
- `docs/LEGAL-CHECKLIST.md` records the open question and the commercial trade-off, without
  recommending a licence.
- The entity/legal form (association, startup, other) is equally unresolved and is a blocking item in
  `docs/LEGAL-CHECKLIST.md`.

## Consequences

- Anyone cloning the repo before the decision knows exactly where it stands.
- The first real public commit must replace this ADR and the placeholder in the same change.
