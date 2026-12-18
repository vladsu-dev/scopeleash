# Changelog

All notable changes to ScopeLeash are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and releases follow
[Semantic Versioning](https://semver.org/).

## [0.1.2] — 2026-12-19

### Fixed

- Normalized the `bin.scopeleash` path to `bin/scopeleash.js` without a leading
  `./`, eliminating npm 12's publish-time invalid-bin warning. The 0.1.0
  tarball itself installed and ran correctly from npm; the prepack check now
  rejects leading `./` in `bin` targets so future manifests stay canonical.

### Changed

- Installation docs now point to npm (`npm install --global scopeleash`).

## [0.1.0] — 2026-12-19

First public preview. Built as a zero-dependency Node.js CLI and library.

### Added

- `start` creates a permit with an intent, allow/forbid path rules and five
  budgets. The baseline is a Git tree snapshot of the whole worktree, so
  changes that existed before the permit are not mixed into the verdict. The
  snapshot includes every tracked file, including tracked files matched by an
  ignore pattern, plus untracked non-ignored files.
- `check` compares the current worktree with the baseline and reports scope
  leaks, budget breaches and unverifiable dependency manifests. Human output
  is a compact receipt; `--json` is stable machine-readable evidence.
  Verification ignores worktree, in-tree, repository-local and global/system
  diff attributes, so `.gitattributes` or `.git/info/attributes` cannot hide
  text line counts or rename detection. Temporary snapshot indexes clear
  `assume-unchanged` and materialized `skip-worktree` flags. Literal backslashes
  in POSIX file names are not path separators.
- `widen` adds allow rules or raises budgets only when a reason is supplied.
  It never removes a forbid rule or lowers a budget. Every amendment is
  appended to the ledger.
- `close` runs the final check and archives the permit. A failing permit needs
  `--abandon --note` to close. Corrupt state can be archived the same way.
- `status` shows the active contract, baseline, budgets and amendment history.
- Direct dependency detection for `package.json` and
  `requirements*.txt`; malformed manifests and non-UTF-8 or unrecognized
  requirement lines fail closed as unverifiable.
- A host-only DeepSeek Harness plugin exposing one tool with `status` and
  `check` actions. It cannot create, widen, or close a permit. The package root
  export resolves to the DSH plugin entry, and `engines.dsh` declares the
  tested host range.
- English, Russian and Chinese DSH locale metadata, an original icon, a detail
  page, a terminal demo asset, and this documentation.

### Known limits

- A cooperative guardrail, not a sandbox or an authentication system. It does
  not stop writes, judge correctness, run tests, or make the ledger tamper-proof.
- Dependency checks cover direct named requirements in the two manifest
  formats above, not lockfiles, includes, VCS/URL requirements, or transitive
  graphs. See [the security model](docs/SECURITY-MODEL.md).
- Submodule worktrees and untracked nested Git repositories captured as gitlinks
  are not recursively snapshotted. A clean pointer is checked as a path; a dirty
  nested worktree blocks `start` or returns `NO VERDICT` on `check` instead of a
  silent PASS.
- Requires Node.js 22+ and Git 2.40+ for attribute-independent tree diffs.
