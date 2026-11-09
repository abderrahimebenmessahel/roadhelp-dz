# Pull request

Check [`CONTRIBUTING.md`](../CONTRIBUTING.md) and [`AGENTS.md`](../AGENTS.md) before you open this.
No licence is granted yet (`../LICENSE`): contributions can be reviewed but cannot be merged until
the owner decides the terms.

## What

What this change does, in one or two sentences. What the repository looked like before.

## Why

The problem it solves, and the roadmap item or issue it belongs to
(`docs/ROADMAP.md` §3, B-01…B-23). If it changes behaviour a user can see, say what changed.

## Evidence (required)

Paste the commands and **their real output**. A summary of what the output would have shown is not
evidence. If a check could not run, paste the error and point at the
[`docs/KNOWN-LIMITS.md`](../docs/KNOWN-LIMITS.md) entry.

```bash
$ pnpm verify:quick
# paste output
```

```bash
$ pnpm verify:full      # if it ran
# paste output
```

## Phase and issue

- **Phase**: (0–8) — `docs/ROADMAP.md` §2
- **Backlog / issue**: B-\_\_ / #
- **Phase report**: `docs/PHASE-REPORTS/phase-N.md` updated with the output above? yes / no / n-a

## Checklist

- [ ] Tests added for the new behaviour; a new bug has a regression test that fails without the fix.
- [ ] `pnpm verify:quick` is green locally.
- [ ] New or changed behaviour is covered by the mandatory cases in
      [`docs/TEST-STRATEGY.md`](../docs/TEST-STRATEGY.md) §4 (M-01…M-12) where they apply.
- [ ] Documentation updated — ARCHITECTURE, DATA-MODEL, API-DESIGN, ROADMAP, ASSUMPTIONS,
      INTEGRATIONS — whichever this change invalidates.
- [ ] ADR considered: a decision that is expensive to reverse has a new `docs/ADR/NNNN-*.md`, and
      the ADR index has a new row.
- [ ] `security-auditor` run (required at the end of phases 1, 2, 5, 6, 7 and after any change to
      money, authorization, location handling or dispatch). Findings fixed or deferred with a dated
      `docs/KNOWN-LIMITS.md` entry naming who decided and why.
- [ ] `docs/KNOWN-LIMITS.md` updated if any check was skipped, including the command and its output.
- [ ] No `TODO` stubs, no fake success paths, no hard-coded secrets; an incomplete path fails loudly.
- [ ] Integration status in [`docs/INTEGRATIONS.md`](../docs/INTEGRATIONS.md) updated if a port or
      adapter changed.

## Reviewer notes

Anything you want the reviewer to look at hardest, and what you deliberately did not do.
