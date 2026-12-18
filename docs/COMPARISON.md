# ScopeLeash in the existing landscape

Snapshot date: **2026-12-19**. This is a product-positioning note, not a
benchmark or a security audit of the other projects. Star counts move; the
links are the primary sources to re-check.

## The gap we are aiming at

Tooling for coding agents mostly helps in one of three places:

1. **Before or during generation** — instructions, skills, hooks that ask the
   model to write less or stay on task.
2. **After generation, as a quality signal** — linters, diff-size scores,
   review agents, tests.
3. **Before an action executes** — sandboxes, permission prompts, approval
   modes.

ScopeLeash is a fourth, narrower thing: a **written, human-authored scope
contract created before work**, checked against the real Git diff afterwards,
with audited changes to the contract and a closeout receipt. It does not try to
be smarter than those three categories; it makes the question "was the final
diff inside what we approved?" answerable without a model in the verdict.

We did not find, in the sources reviewed on this date, a tool that combines all
of: pre-edit allow/forbid/budget permit, whole-worktree Git baseline, additive
reasoned widening with an amendment ledger, and a check-only coding-agent
integration. That is a statement about our search, not a claim that nothing
similar exists.

## Closest neighbours

| Project / group | What it does well | How ScopeLeash differs |
| --- | --- | --- |
| [scope-guard](https://github.com/atoolz/scope-guard) (atoolz) | Hooks around coding agents that capture the user's prompt and check work against the requested scope before completion. Early-stage (about 6 stars when checked), AGPL-3.0. | ScopeLeash has no agent hooks: a person writes an explicit machine-readable permit, and verification works with any editor that produces a Git worktree. It records forbid rules, budgets and a baseline that excludes earlier work. |
| [Stop That Shit](https://github.com/lennney/stop-that-shit) (~4.3k stars) | A popular, opinionated skill/hook for coding agents that pushes back on over-engineered, defensive code. The readable framing is memorable. | It shapes what the agent writes. ScopeLeash checks the resulting diff mechanically and knows nothing about "good tactics" or style. Use both: one for taste, one for a receipt. |
| [diffdiet](https://github.com/jacelovehaha/diffdiet) (Python, zero dependencies) | Rule pack and diet score for a diff, budgets and CI use; practical metrics and violation guidance. | ScopeLeash's primary artefact is not a score. It is a permit agreed beforehand: explicit allowed/forbidden paths, budgets, a Git baseline, and widening that requires a reason and cannot remove restrictions. |
| `tightdiff` and similar diff linters (npm) | Detect common AI slop patterns and style risks in changes. | Complementary quality checks. They do not answer who authorised this file or what the pre-agreed blast radius was. |
| Ponytail (~216k stars) | "The best code is the code you never wrote." A skill that influences how coding agents approach a task; strong distribution and a clear voice. | An inspiration for the problem, not a competitor in mechanism. It cannot tell you that an agent added an extra file. ScopeLeash is the audit companion to that philosophy. |
| Sandboxes and approval modes (agent platforms) | Prevent or interrupt actions; real containment and permission boundaries. | ScopeLeash is not preventive and should not replace them. It produces evidence for review and automation after the work. |

Counts are approximate GitHub API snapshots from 2026-12-19, not endorsements
or quality rankings. Competitor capabilities are summarised from their public
READMEs and project pages on that date; re-check before relying on any detail.

## What would make ScopeLeash useful despite large neighbours

- **One sentence to understand:** a scope permit and a receipt. No prompt
  engineering, no model configuration.
- **Agent-agnostic core:** Git is the common substrate. The DSH bundle is a
  thin, check-only view, not the whole product.
- **A real, inspectable artefact:** `.scopeleash/lease.json` and
  `ledger.jsonl` can be read by a human, diffed, and later consumed by CI.
- **Failure is explicit:** forbidden paths, over-budget changes, missing
  dependency certainty, corrupt state and Git failures are not averaged into a
  vague "risk score".
- **Zero runtime dependencies:** `npm install` is not a supply-chain event, and
  the CLI runs wherever Node and Git already exist.

## What could weaken it

- **It is a cooperative guardrail.** A coding agent with unrestricted shell
  access can widen a permit or edit local state. The value depends on workflow
  and review; a hostile agent needs a real sandbox, not a receipt. This is
  stated in [SECURITY-MODEL.md](SECURITY-MODEL.md).
- **Discipline has a cost.** Writing a permit before every small task is
  friction. The likely wedge is tasks where scope matters: outsourced agent
  work, PR-sized changes, regulated teams, and CI checks on agent-authored
  branches — not one-line edits.
- **"Scope guard" is no longer an empty phrase.** Nearby projects validate the
  demand, and some may add permit-like workflows. Distribution and a crisp
  promise matter more than the feature list.

See [MARKET.ru.md](MARKET.ru.md) for the wider five-idea comparison and sources.
