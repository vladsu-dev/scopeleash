<p align="center">
  <img src="icon.svg" width="92" alt="ScopeLeash icon: lime leash loops on a dark tile">
</p>

<h1 align="center">ScopeLeash</h1>

<p align="center"><strong>Prompts ask an agent to stay in scope.<br>ScopeLeash makes the diff show whether it did.</strong></p>

<p align="center">
  <img alt="status: v0.1.1 preview" src="https://img.shields.io/badge/status-v0.1.1_preview-D7FF4F?style=flat-square&labelColor=151A13">
  <img alt="Node.js 22+" src="https://img.shields.io/badge/node-%E2%89%A522-5FA04E?style=flat-square&labelColor=151A13">
  <img alt="zero runtime dependencies" src="https://img.shields.io/badge/runtime_deps-0-D7FF4F?style=flat-square&labelColor=151A13">
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square&labelColor=151A13">
</p>

<p align="center"><a href="README.ru.md">Русский</a> · <a href="#quick-start">Quick start</a> · <a href="#deepseek-harness-plugin">DSH plugin</a> · <a href="docs/SECURITY-MODEL.md">Security model</a></p>

![ScopeLeash terminal demo: a check catches an out-of-scope file, a recorded widening lets the next check pass, and closing stores a receipt](assets/demo.svg)

You ask an agent to fix one typo. It edits four files, adds a helper, wraps an
error "while it was there", and touches a config file you did not expect. The
change is not malicious — it is helpfulness without a boundary.

**ScopeLeash turns the boundary into a contract and the result into a receipt.**
Before the agent starts, a person writes a permit: the intent, allowed and
forbidden paths, and budgets. ScopeLeash snapshots the worktree with Git. When
the work is done, `scopeleash check` compares the real diff with the permit and
returns **PASS** or **FAIL**. No LLM judges the verdict.

The rules are small enough to hold in your head:

1. **Agree before editing.** `scopeleash start "<intent>" --allow <path> ...`
2. **Let any agent work.** Claude Code, Codex, Cursor, DeepSeek Harness — the
   tool does not care which agent edits the files.
3. **Check the diff, not the story.** A new file outside the contract is a
   scope leak even if the agent says it was necessary.
4. **Widen on the record.** A human can add permissions or raise budgets only
   with a written reason. Removing a forbid rule or lowering a budget is
   impossible through `widen`.
5. **Close with evidence.** A passing permit is archived with its amendments in
   `.scopeleash/ledger.jsonl`. A failing permit cannot be closed without an
   explicit `--abandon --note`.

## Quick start

Requirements: **Node.js 22+**, **Git 2.40+**, and a Git repository. There are
no runtime dependencies. The package is not yet in the npm registry; source and
releases are public at [vladsu-dev/scopeleash](https://github.com/vladsu-dev/scopeleash).
Install from a checkout:

```sh
npm install --global .

cd /path/to/your/repository
scopeleash start "Fix discount rounding" \
  --allow src/discount.js --allow 'test/**' --max-added 30

# ...let your coding agent make the change...

scopeleash check
```

Suppose the agent also created `src/currency.js` "because the formatter was
needed". The check refuses it:

```text
SCOPE LEAKS (1)
  ✗ src/currency.js — no --allow rule covers this path

Verdict: FAIL — 1 scope leak.
```

Either revert the extra file, or make the expanded scope a conscious decision:

```sh
scopeleash widen --allow src/currency.js \
  --reason "Receipts need the shared USD formatter"

scopeleash check    # PASS, with the amendment on record
scopeleash close    # archives the final receipt
```

Want to see it first? `npm run demo` runs the whole story in a temporary
repository. A permit ID looks like `sl-20261218230438-537113`: a UTC timestamp
plus a random suffix.

> **Where to run it.** ScopeLeash operates on the Git repository that contains
> the current directory. Run it in the same checkout where the agent works.
> The baseline is the worktree at `start`, including any uncommitted changes
> you already had; those earlier changes are not part of the permit's diff.

## What gets checked

| Area | Behaviour |
| --- | --- |
| **Paths** | Every changed path must match an `--allow` rule and must not match any `--forbid` rule. Forbid always wins. Both sides of a rename are checked. |
| **Syntax** | Repository-relative globs: `*`, `**`, `?`, `[abc]`, `[!abc]`. `*` does not cross `/`; `**/` also matches zero directories. A trailing `/` or an existing directory at start means `dir/**`. |
| **Size budgets** | Changed files, added diff lines, deleted diff lines, newly added files, and new direct dependencies. All five are checked. |
| **Changes counted** | Tracked modifications, additions, deletions, renames, mode changes and untracked non-ignored files. Binary files (detected from their bytes) count toward file totals but have no line counts. Git index flags (`assume-unchanged`, materialized `skip-worktree`) and diff attributes (`.gitattributes`, `.git/info/attributes`, global/system) do not hide worktree edits or text line counts from verification. `.scopeleash/` is never counted. |
| **Dependencies** | Direct named dependencies in touched `package.json` and `requirements*.txt` / `requirements/*.txt` files. Updating the specifier of an existing dependency is not a new dependency. |
| **Uncertainty** | A corrupt permit, Git failure, or unparseable touched manifest never auto-corrects and never passes silently. State/Git problems exit `2` with no verdict; an unverifiable manifest makes the verdict `FAIL`. |

Default budgets: **6 changed files**, **+200 / −120 diff lines**, **2 new
files**, **0 new dependencies**. Override them at `start` or raise them with
`widen`; see `scopeleash --help`.

### Commands

| Command | Purpose |
| --- | --- |
| `scopeleash start "<intent>" --allow <glob> ...` | Open a permit and snapshot the worktree as its baseline. `--allow` is repeatable. |
| `scopeleash check [--json]` | Verify the worktree against the active permit and print a receipt. |
| `scopeleash widen --reason "<why>" [--allow <glob>] [--max-... <n>]` | Add permissions or raise budgets; writes an amendment to the ledger. |
| `scopeleash close [--note "<text>"] [--abandon]` | Run the final check and archive the permit. `--abandon` needs a note and keeps the failure on record. |
| `scopeleash status [--json]` | Show the active contract, baseline, budgets and every amendment. |

`--intent <text>` is an alternative to the positional intent. JSON output is
for scripts and CI; human errors go to stderr. Exit codes are `0` for success
or PASS, `1` for FAIL (scope, budget, or unverifiable manifest), and `2` for
usage, Git, environment or state errors where no verdict can be given.

Try `node bin/scopeleash.js --help` without installing anything.

## DeepSeek Harness plugin

The same package is a host-only **DeepSeek Harness** bundle. It registers one
tool, `scopeleash`, with two actions:

- `status` — read the active contract and amendment history;
- `check` — run the same local Git verification as the CLI and get the receipt.

There is deliberately **no tool action to start, widen, abandon, or close** a
permit. An agent can see its leash and check whether it is still on it; changing
the contract stays a person's action in the terminal. In practice, tell your
agent: *"Call `scopeleash` with `status` before editing and `check` before
claiming completion. On FAIL, fix what is inside the contract or report the
problem to me."*

In DeepSeek Harness open **Plugins → Add plugin** and choose this repository
folder (or install it with `plugin_manager` `install_bundle`). Then open a permit in the repository where the agent works. No network, account or
API key is used. The bundle ships English, Russian and Chinese descriptions
and an original icon. See [the plugin detail page](detail/DETAIL.md) for the
walkthrough and [the security model](docs/SECURITY-MODEL.md) for exact side
effects.

## Why this design

- **Agent-agnostic.** The source of truth is Git's view of the worktree, not
  hooks in one agent, self-reported files, or an LLM's opinion.
- **Deterministic.** Same permit + same worktree + same Git → same verdict.
  There is no judge model in the loop that could be talked into approval.
- **Explicitly asymmetric.** `widen` is additive and records a reason;
  `close` will not quietly accept a FAIL; corrupt state is reported, not
  repaired into a PASS.
- **Zero-dependency and local.** Plain Node.js ESM, Node's built-in test
  runner, and the Git you already have. Nothing is uploaded anywhere.
- **Narrow on purpose.** The product checks scope. It does not pretend to prove
  that a change is correct or that an agent is trustworthy.

### How it relates to existing tools

ScopeLeash sits between three things developers already use, but is none of
them:

| Approach | What it does | Where ScopeLeash differs |
| --- | --- | --- |
| Agent instructions and skills such as Ponytail or scope-guard | Influence what the model generates (for example, encourage less code or ask it to respect a scope). | ScopeLeash does not advise the model. It checks the finished working tree against a written permit and returns a mechanical verdict. They can be combined. |
| Diff-budget linters | Measure a diff against rules, scores or size limits, often in CI. | ScopeLeash centres the human-authored permit created **before** edits, with allow/forbid paths, a baseline that excludes earlier work, audited widening, and a closeout receipt. |
| Sandboxes and permission prompts | Prevent or interrupt an action before it happens. | ScopeLeash is after-the-fact evidence, not prevention. Use a sandbox for containment; use ScopeLeash to make "what did we approve?" reviewable. |

The [market notes](docs/MARKET.ru.md) record the December 2026 review of all
five original ideas and the competitors checked before choosing this wedge.
Our positioning is deliberately narrow: **not "lint your diff", but "was this
diff inside the permission we wrote down?"**

## Limits, stated up front

ScopeLeash is a **cooperative audit guardrail**, not a security boundary.

- A PASS does not mean the code is correct, tests pass, or the agent followed
  the spirit of the intent. Review the diff.
- It does not block writes or sandbox the agent. That is the job of your
  platform's permissions.
- The ledger is plain local JSONL, not signed or tamper-proof. The CLI does
  not verify *who* ran `widen` or `close --abandon`. The DSH tool offers only
  `status` and `check`, but a shell-capable agent could still call the CLI if
  your environment allows it.
- Untracked ignored files are outside Git's diff, and someone who deliberately
  edits `.git` or `.scopeleash/` can distort evidence. Run this as a guardrail
  in a process where the agent is not actively attacking the audit trail.
- Submodule worktrees (and untracked nested Git repositories captured as
  gitlinks) are not recursively snapshotted. A clean pointer is checked as a
  normal changed path, but uncommitted or untracked files inside are not
  attributed to its allow rules. `start` refuses a dirty nested worktree and
  `check` returns `NO VERDICT` while one is dirty; commit inside it or keep
  that work outside the permit.
- Dependency checks are intentionally limited: direct named dependencies in
  touched `package.json` and `requirements*.txt` only. Lockfiles, transitive
  dependencies, `-r`/`-e`/VCS/URL requirements, Cargo, Go, Poetry and others
  are not covered. A malformed inspected manifest fails closed; a new
  dependency added by an unsupported route may not be seen.
- No secret scanning, linting, licence checks, or network features.

Read the full [security model and threat boundaries](docs/SECURITY-MODEL.md)
before relying on the receipt. If a claim here sounds bigger than the
behaviour, treat it as a bug in the documentation — please open an issue.

## Development

```sh
npm test          # node:test suite: core, glob matching, DSH plugin
npm run demo      # end-to-end leak → widen → pass → close in a temp repo
npm run check     # package, docs, locales, entry points
```

The implementation is deliberately small:

| Path | Responsibility |
| --- | --- |
| `src/lease.js` | Permit lifecycle, snapshots, verdict assembly, ledger |
| `src/git.js` | Git tree snapshots, diff parsing, repository discovery |
| `src/deps.js` | Direct dependency detection for the two manifest families |
| `src/glob.js` | Small repository-relative glob matcher with no dependencies |
| `src/report.js` | Human receipt and status formatting |
| `src/cli.js`, `bin/scopeleash.js` | Argument parsing, exit codes, command dispatch |
| `index.js`, `cordis.patch.yml`, `locale/` | DeepSeek Harness host bundle |

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). The
[CHANGELOG.md](CHANGELOG.md) tracks releases. CI runs the suite on Node 22 and
24 on Linux and macOS.

## Roadmap

Near-term, in order: publish the first npm release; add a GitHub Action that
attaches the receipt to a pull request; add more dependency ecosystems only
with explicit fail-closed semantics. A few things are deliberately **not** on
the roadmap: an LLM in the verdict path, silently editing permits, or claims
of sandbox-grade enforcement.

## License

[MIT](LICENSE) © ScopeLeash contributors.
