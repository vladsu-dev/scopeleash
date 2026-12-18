# ScopeLeash

**A scope receipt for coding agents.** Agree on the blast radius before the
first edit, then check the real Git diff against that contract.

Prompts and skills can ask an agent to stay in scope. ScopeLeash records what
"in scope" meant and turns the working tree into a deterministic PASS or FAIL.
It works with any agent or editor because it checks Git, not the agent's claims.

## The workflow

In a terminal at the repository root, the user opens a permit:

```sh
scopeleash start "Fix discount rounding" \
  --allow src/discount.js --allow 'test/**' --max-added 30
```

The current worktree becomes the baseline. Existing uncommitted work is not
part of the permit's diff. The agent then works normally.

After editing, the agent (or the user) checks the actual changes:

```sh
scopeleash check
```

An example receipt after the agent also touched an unapproved file:

```text
ScopeLeash  sl-20261218230438-537113  FAIL
Intent: Fix discount rounding

  ✗ added           +1 -0  src/currency.js
  ✓ modified        +1 -0  src/discount.js

SCOPE LEAKS (1)
  ✗ src/currency.js — no --allow rule covers this path

Verdict: FAIL — 1 scope leak.
```

If the extra change is genuinely needed, the user widens the contract and
records why:

```sh
scopeleash widen --allow src/currency.js \
  --reason "Receipts need the shared USD formatter"
```

Only additions are possible: `widen` cannot remove a forbid rule or lower a
budget. The next `check` can pass, and `scopeleash close` stores the final
receipt and amendment history in `.scopeleash/ledger.jsonl`.

## What the plugin adds

The host-only DeepSeek Harness bundle registers **one tool** named
`scopeleash` with two actions:

| Action | What it does |
| --- | --- |
| `status` | Shows the active permit: intent, allowed and forbidden paths, budgets, baseline and amendments. |
| `check` | Runs the same Git-backed verification as the CLI and returns the receipt. |

The tool is for the agent to understand its contract and check its own work.
It deliberately has no action to create, widen, abandon, or close a permit.
When a change needs a new contract, the agent should report the findings and
ask the user to run `scopeleash widen` or `scopeleash close` in the repository.

A typical agent instruction is simply:

> Before editing, call `scopeleash` with `status`. Before claiming completion,
> call it with `check`. If the result is FAIL, fix what is inside the current
> contract or report the findings; never try to bypass the permit.

## Install

The bundle is published in the npm package `scopeleash`; source and releases
are at [vladsu-dev/scopeleash](https://github.com/vladsu-dev/scopeleash). In
DeepSeek Harness, install a local checkout by opening **Plugins → Add plugin**
and choosing its folder (or install it with `plugin_manager` `install_bundle`).
The package declares its host bundle patch in `package.json`, its icon, and
English, Russian and Chinese descriptions in `locale/`.

The CLI needs Node.js 22+ and Git 2.40+. There are no third-party runtime
dependencies. Install it from npm:

```sh
npm install --global scopeleash
```

From a checkout, use `npm install --global .` instead.

## Permissions, data and limits

- Runs locally in the host process and uses the repository's local Git
  executable. No network calls, accounts, API keys, or telemetry.
- `status` reads the permit. `check` may create a temporary index file under
  `.scopeleash/`, refresh `.scopeleash/.gitignore`, and write loose snapshot and
  empty-tree objects to the repository's Git object database, like the CLI. It
  never edits the active permit and never changes your real Git index or HEAD.
- `.scopeleash/` is self-ignored and excluded from the diff.
- Works on the repository associated with the agent session, including when
  the session is in a nested directory.

ScopeLeash is a cooperative audit guardrail, not a sandbox or tamper-proof
authorisation system. It does not judge code quality, run tests, or stop
writes. Dependency checks cover direct named dependencies in touched
`package.json` and `requirements*.txt` files only. See
[the security model](../docs/SECURITY-MODEL.md) and the
[README](../README.md) for the full list of limits.

Submodule worktrees (and untracked nested Git repositories captured as
gitlinks) are not recursively snapshotted: a clean pointer is checked as a
changed path, but uncommitted changes inside make the result `NO VERDICT`
rather than a silent PASS. Git attributes and index flags cannot hide
materialized text edits or line counts; byte-detected binary files count toward
file totals but have no line counts.

## License

MIT © ScopeLeash contributors.
