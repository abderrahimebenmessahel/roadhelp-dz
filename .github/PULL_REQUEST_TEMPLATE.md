# Pull request

Check [`CONTRIBUTING.md`](../CONTRIBUTING.md) and [`AGENTS.md`](../AGENTS.md) before opening this.
Contributions are accepted under the Apache-2.0 licence with a DCO sign-off (`git commit -s`).

## What

What this change does, in one or two sentences. What the repository looked like before.

## Why

The problem it solves, and the roadmap item, issue or ADR it belongs to.

## Evidence (required)

Paste the commands and **their real output**. A summary of what the output would have shown is not
evidence. If a check could not run, paste the error and point at the
[`docs/KNOWN-LIMITS.md`](../docs/KNOWN-LIMITS.md) entry.

```bash
$ pnpm verify:quick
# paste output
```

```bash
$ pnpm verify:full      # required for API/dispatch/DB/browser changes
# paste output
```

```bash
$ pnpm license:scan     # if dependencies changed
# paste output
```

## Checklist

- [ ] Commits use Conventional Commits and carry a DCO `Signed-off-by:` line.
- [ ] Tests added for the new behaviour; a new bug has a regression test that fails without the fix.
- [ ] `pnpm verify:quick` is green locally, and `pnpm verify:full` for integration/browser changes.
- [ ] Documentation updated — PRD, ARCHITECTURE, DATA-MODEL, API-DESIGN, SECURITY, ASSUMPTIONS,
      KNOWN-LIMITS — whichever this change invalidates.
- [ ] ADR added and indexed if the decision is expensive to reverse.
- [ ] No secrets, tokens, `.env`, keystores, APKs/AABs, logs, map extracts/tiles or personal data.
- [ ] No `TODO` stubs or fake success paths; an incomplete path fails loudly.
- [ ] `pnpm license:scan` reports 0 incompatible / 0 unknown licences if dependencies changed.

## Reviewer notes

Anything you want the reviewer to look at hardest, and what you deliberately did not do.
