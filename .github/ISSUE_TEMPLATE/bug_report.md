name: Bug report
description: Something that is built does not behave as documented.
labels: [bug]
body:

- type: markdown
  attributes:
  value: |
  Before filing, read the working rules in
  [`AGENTS.md`](../../AGENTS.md): an incomplete feature must **fail loudly** and be listed in
  [`docs/KNOWN-LIMITS.md`](../../docs/KNOWN-LIMITS.md). If what you hit is on that list, it is
  not a bug — it is a recorded limit; react with the extra information instead.

- type: textarea
  id: summary
  attributes:
  label: What happened
  description: One sentence, concrete. No "it doesn't work".
  validations:
  required: true

- type: textarea
  id: expected
  attributes:
  label: What should have happened
  description: The documented behaviour, with the file and section that states it.
  validations:
  required: true

- type: textarea
  id: repro
  attributes:
  label: How to reproduce
  description: The exact commands or steps. Include the seed or input data.
  placeholder: | 1. pnpm install 2. pnpm verify:quick 3. ...
  validations:
  required: true

- type: textarea
  id: output
  attributes:
  label: Command output
  description: Paste the real output, including the error and the trace. Never paraphrase it.
  render: bash
  validations:
  required: true

- type: dropdown
  id: layer
  attributes:
  label: Layer
  description: Where it fails.
  options: - packages/shared (domain rules) - packages/ui - apps/web-customer - apps/web-admin - apps/api - apps/worker - apps/mobile-provider - compose / infrastructure - scripts / CI - documentation
  validations:
  required: true

- type: input
  id: environment
  attributes:
  label: Environment
  description: Node version, pnpm version, OS, Docker present or absent.
  placeholder: Node v22.23.2, pnpm 12.18.0, Windows 11, Docker absent
  validations:
  required: true

- type: textarea
  id: limits
  attributes:
  label: Known-limits impact
  description: If this is really a recorded limit, which entry, and does the entry need updating?
  placeholder: Related entry in docs/KNOWN-LIMITS.md, or "unknown"
  validations:
  required: false

- type: checkboxes
  id: checks
  attributes:
  label: Before submitting
  options: - label: I read AGENTS.md and checked that this is not an intentional "fail loudly" placeholder. - label: I pasted real command output, not a description of it. - label: I checked docs/KNOWN-LIMITS.md for an existing entry.
