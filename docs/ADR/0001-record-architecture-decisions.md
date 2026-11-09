# ADR-0001: Record architecture decisions

- **Status**: Accepted
- **Date**: 2026-11-09
- **Phase**: 0

## Context

This project is built to be handed to a large partner company and to investors. Decisions that were
made implicitly — and later re-litigated by whoever inherits the code — cost far more than the
decision itself.

## Decision

We record every architecturally significant decision as an ADR in `docs/ADR/`, one file per decision,
numbered and immutable once accepted. A change requires a new ADR that supersedes the old one.

## Consequences

- The repository explains _why_, not just _what_.
- A reviewer (or a partner's engineering team) can audit our reasoning without an interview.
- Writing an ADR has a small cost; we accept it.
