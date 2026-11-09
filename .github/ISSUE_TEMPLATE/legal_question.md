name: Legal question
description: An open question for counsel, recorded so engineering can proceed or stop honestly.
labels: [legal, needs-owner]
body:

- type: markdown
  attributes:
  value: |
  Read [`docs/LEGAL-CHECKLIST.md`](../../docs/LEGAL-CHECKLIST.md) before filling this in — it
  holds the same register (§14, L1–L13) and the rules for it. **This form is not legal
  advice and no answer here closes a legal question.** An engineer may draft the question, the
  owner and counsel answer it, and only counsel's dated answer closes an entry.
  [ADR-0014](../../docs/ADR/0014-deferred-licence-and-legal-form.md) records that the licence
  and the legal form are deliberately undecided.

- type: textarea
  id: question
  attributes:
  label: The question, stated for counsel
  description: One question. Written so a lawyer can answer it without reading our code.
  validations:
  required: true

- type: textarea
  id: instrument
  attributes:
  label: Which instrument and article (unverified)
  description: |
  Name the instrument by name and number only. Article numbers, dates of entry into force and
  penalties stay **unverified** — cite them as unverified or omit them. Do not paraphrase a
  text nobody has read; if it has not been checked in the Journal Officiel in Arabic and in
  French, say so.
  placeholder: |
  e.g. Loi n° 18-07 relative à la protection des personnes physiques...
  Article: unverified — to be confirmed against the Journal Officiel in both languages.
  validations:
  required: true

- type: textarea
  id: blocks
  attributes:
  label: What engineering work it blocks
  description: |
  The concrete work that cannot proceed: fields, migrations, endpoints, launch gates, copy,
  partner contract clauses. Name files or modules where you can.
  validations:
  required: true

- type: dropdown
  id: blocking
  attributes:
  label: Blocking?
  description: Does this stop a phase, the launch, or a partner contract?
  options: - "yes — blocks a phase" - "yes — blocks launch" - "yes — blocks a partner contract" - "yes — blocks distribution of this repository (licence)" - "no — proceed and record"
  validations:
  required: true

- type: input
  id: owner
  attributes:
  label: Who answers
  description: Counsel, the owner, a service, or a combination.
  placeholder: Counsel / Owner / Protection Civile
  validations:
  required: true

- type: input
  id: checklist-ref
  attributes:
  label: Checklist entry
  description: The existing L-number in docs/LEGAL-CHECKLIST.md §14, or "new".
  placeholder: L7
  validations:
  required: true

- type: textarea
  id: assumption
  attributes:
  label: What we do meanwhile
  description: |
  The assumption we build on while the question is open, and what would falsify it. This
  belongs in docs/ASSUMPTIONS.md if it is not there already.
  validations:
  required: true

- type: checkboxes
  id: checks
  attributes:
  label: Before submitting
  options: - label: Nothing in this question asserts a legal conclusion. - label: Every citation is marked verified or unverified. - label: The engineering work it blocks is named concretely. - label: If it changes what we build, a matching entry in docs/ASSUMPTIONS.md is proposed.
