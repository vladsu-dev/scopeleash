# Security model and honest limits

ScopeLeash is a **cooperative audit guardrail**. It makes an agent's agreed
blast radius explicit and gives both sides the same deterministic receipt. It is
not a sandbox, an access-control system, or a test of whether the code is right.

## What a PASS means

When `scopeleash check` exits `0`:

- the worktree is readable and matches the permit baseline after accounting for
  every tracked file (even one matched by an ignore pattern) plus untracked
  non-ignored files (content, mode and symlinks);
- every changed path is covered by an allow rule and not matched by a forbid
  rule; for renames, both the old and the new path are checked;
- changed files, added and deleted diff lines, new files and detected new
  direct dependencies are within the budgets in the active permit;
- every changed `package.json` or `requirements*.txt` that was inspected could
  be parsed, and no new named direct dependency was found beyond the budget;
- no gitlink-captured worktree (a submodule or an untracked nested repository)
  contains uncommitted or untracked files; a dirty one returns `NO VERDICT`
  rather than an empty diff;
- index flags such as `assume-unchanged` and a materialized `skip-worktree`
  entry did not hide worktree edits from the temporary snapshot index;
- diff attributes in the working tree, `.gitattributes`,
  `$GIT_DIR/info/attributes`, global Git config or the system attributes file
  did not decide whether a changed text file is binary; attributes such as
  `-diff` cannot remove line counts or rename detection from the verdict;
- the report was produced from the actual diff, not from the agent's summary.

The baseline is captured when `start` runs. It includes staged, unstaged, all
tracked files and untracked non-ignored files, so earlier work does not leak
into this permit's diff. `.scopeleash/` is always excluded from the diff.

## What it does not mean

- **Not correctness or intent.** A change can be inside every limit and still
  be a bad fix. The tool checks mechanical scope, not whether the rounding bug
  is fixed or tests pass. Review the diff yourself.
- **Not prevention.** Nothing blocks a write while the agent works. A FAIL is
  evidence after the fact, and the agent could still have changed forbidden
  files.
- **Not tamper-proof.** The permit and ledger are plain local files. Someone
  with write access can edit them or call `widen`, `close --abandon`, or the
  CLI directly. There is no identity check on who ran a command. Whether a
  change was truly authorised is a process question, not something this tool
  can cryptographically prove. The DSH tool simply chooses not to offer those
  mutating actions.
- **Not a substitute for Git hygiene.** Files ignored by Git (`.gitignore`,
  `.git/info/exclude`, global excludes) are outside the snapshot. Changes to
  Git's own internals, such as ignore rules or objects, can hide files or
  corrupt evidence. A state or Git error returns `NO VERDICT` (exit `2`)
  rather than PASS, but a deliberately forged state file may not be detected.
  Run the guardrail and read the receipt in an environment where the agent is
  not deliberately adversarial against `.git` or `.scopeleash`.
- **Not a full dependency audit.** Only direct, named dependencies in touched
  `package.json` and `requirements*.txt` / `requirements/*.txt` files are
  compared. Changing the specifier of a dependency that already existed is not
  a new dependency. Option lines such as `-r`, `-e`, `--index-url`, VCS/URL or
  local-path requirements, lockfiles, transitive dependencies, and ecosystems
  such as Cargo, Go modules, Poetry or Pipfile are **not analysed**. Adding a
  dependency through one of those routes can evade the new-dependency budget.
  Malformed or non-UTF-8 manifests that are inspected fail closed as
  `CANNOT VERIFY`, as do unrecognized non-comment lines in a requirements file;
  a clean parse is not proof of a clean dependency graph.
- **Not recursive submodule auditing.** The parent Git tree records only each
  submodule's gitlink commit. A clean submodule whose pointer changed is checked
  as a normal path, but edits or untracked files inside its worktree are not
  attributed to allow rules or budgets. The same rule applies to an untracked
  nested Git repository that `git add` captured in the snapshot as a gitlink.
  `start` refuses to baseline a dirty nested worktree and `check` returns
  `NO VERDICT` while one is dirty, so the result is fail-closed rather than a
  silent PASS.
- **Not secret scanning, linting, licence checking or sandboxing.**

## Local data and side effects

- No network calls and no telemetry. The CLI reads repository files and uses
  the local `git` executable.
- `start` writes the permit and ledger under `.scopeleash/` and creates a
  temporary Git index (copied from the real index, then refreshed against the
  worktree) plus tree/blob objects through `git write-tree`. This does not
  change your real index, HEAD or branches.
- `check` refreshes the temporary index and creates loose Git objects in the
  repository object database for the snapshot, empty-tree attribute source and
  diff. For the diff it creates a temporary bare Git directory in the OS temp
  directory with an empty `info/attributes`, pointed only at the repository's
  object database, then removes it. A PASS/FAIL never silently rewrites the
  active permit. Cleanup errors are surfaced as no verdict rather than ignored.
- `widen` appends an amendment to the ledger and updates the active permit.
  It only adds allow rules or raises a budget; it requires a non-empty reason.
- `close` records a receipt and archives the permit. A failing permit cannot be
  closed without explicit `--abandon --note`.
- The DSH plugin runs locally in the host process. `status` reads state;
  `check` invokes the same Git-backed verification as the CLI. It does not
  create, widen or close permits, and it makes no network requests.

## Reporting a bypass

If you find a case where a real diff exists and `check` reports PASS in a way
that contradicts the guarantees above, please use
[GitHub's private vulnerability reporting](https://github.com/vladsu-dev/scopeleash/security/advisories/new).
Include a minimal reproduction and the output of `scopeleash check --json`.
Limitations listed on this page are documented trade-offs, not vulnerabilities.
