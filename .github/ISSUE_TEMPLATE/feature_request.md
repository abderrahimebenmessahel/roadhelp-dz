name: Feature request
description: Something that is not built yet, or not built the way it should be.
labels: [enhancement]
body:

- type: markdown
  attributes:
  value: |
  Read [`AGENTS.md`](../../AGENTS.md) §5 and [`docs/ROADMAP.md`](../../docs/ROADMAP.md) §3 first.
  Most requests here map to an existing backlog epic (B-01…B-23); if so, reference it. Nothing
  in this repository may be distributed (see [`LICENSE`](../../LICENSE)), so a request is not
  permission to build and publish.

- type: textarea
  id: problem
  attributes:
  label: The problem
  description: What cannot be done today, and who is blocked. Not the solution — the problem.
  validations:
  required: true

- type: textarea
  id: proposal
  attributes:
  label: Proposed change
  description: What you would add, and where it would live (module, package, app).
  validations:
  required: true

- type: input
  id: phase
  attributes:
  label: Backlog or phase reference
  description: e.g. B-13 (customer PWA flow) or "Phase 4 — provider app".
  placeholder: B-\_\_
  validations:
  required: true

- type: textarea
  id: money-safety
  attributes:
  label: Money, safety and privacy effect
  description: |
  AGENTS.md §6 overrides convenience. Does this touch pricing, a state transition,
  authorization, location storage or emergency flows? If yes, say exactly how.
  validations:
  required: true

- type: textarea
  id: acceptance
  attributes:
  label: Acceptance criteria
  description: How a reviewer proves it works, with a command whose output can be pasted.
  placeholder: | - `pnpm --filter @roadhelp/shared run test:unit` is green - a test named "..." exists and fails without the change
  validations:
  required: true

- type: textarea
  id: limits
  attributes:
  label: Known limits this creates or closes
  description: A new integration or a new check that cannot run becomes an entry in
  docs/KNOWN-LIMITS.md. Which entry does this add, or which does it close (with a date)?
  validations:
  required: false

- type: checkboxes
  id: checks
  attributes:
  label: Before submitting
  options: - label: I checked docs/ASSUMPTIONS.md — this is not already recorded as a deliberate non-assumption. - label: I checked docs/LEGAL-CHECKLIST.md — this is not blocked on an open legal question. - label: If it changes an architecture decision, I know an ADR is required.
