# Changelog

All notable changes to ScopeLeash are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and releases follow
[Semantic Versioning](https://semver.org/).

## [0.1.0] — 2026-12-19

First public preview. Built as a zero-dependency Node.js CLI and library.

### Added

- `start` creates a permit with an intent, allow/forbid path rules and five
  budgets. The baseline is a Git tree snapshot of the whole worktree, so
  changes that existed before the permit are not mixed into the verdict.
- `check` compares the current worktree with the baseline and reports scope
  leaks, budget breaches and unverifiable dependency manifests. Human output
  is a compact receipt; `--json` is stable machine-readable evidence.
- `widen` adds allow rules or raises budgets only when a reason is supplied.
  It never removes a forbid rule or lowers a budget. Every amendment is
  appended to the ledger.
- `close` runs the final check and archives the permit. A failing permit needs
  `--abandon --note` to close. Corrupt state can be archived the same way.
- `status` shows the active contract, baseline, budgets and amendment history.
- Direct dependency detection for `package.json` and
  `requirements*.txt`; malformed manifests fail closed as unverifiable.
- A host-only DeepSeek Harness plugin exposing one tool with `status` and
  `check` actions. It cannot create, widen, or close a permit.
- English, Russian and Chinese DSH locale metadata, an original icon, a detail
  page, a terminal demo asset, and this documentation.

### Known limits

- A cooperative guardrail, not a sandbox or an authentication system. It does
  not stop writes, judge correctness, run tests, or make the ledger tamper-proof.
- Dependency checks cover direct named requirements in the two manifest
  formats above, not lockfiles, includes, VCS/URL requirements, or transitive
  graphs. See [the security model](docs/SECURITY-MODEL.md).
- Not yet published to npm. Install from a checkout or a packed tarball.
