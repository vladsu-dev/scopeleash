# Contributing to ScopeLeash

Thanks for taking a look. Small, well-argued changes are welcome.

## The idea in one paragraph

ScopeLeash is a scope receipt for coding agents. A person writes down what the
agent is allowed to change, the tool snapshots the worktree with Git, and the
agent's real diff is checked against that contract. Keep the product narrow:
deterministic, local, dependency-free, and honest about what a check can prove.

## Development

Requirements: Node.js 22 or newer and Git 2.40 or newer.

```sh
npm test          # node:test suite: core, glob matcher, DSH plugin
npm run demo      # end-to-end demo in a throwaway Git repository
npm run check     # package manifest, docs, locales and entry points
```

There are no runtime or development dependencies. Try the CLI without
installing it:

```sh
node bin/scopeleash.js --help
```

## Good contributions

- **A failing test first** for a bug. Include the smallest repository layout
  that reproduces it. Tests live in `test/` and use the built-in test runner.
- **A rule with a reason.** If you change verdict logic, say which audit
  question it answers. False negatives are worse than a visible FAIL.
- **A small surface.** Prefer a clear error or a documented limit over a
  heuristic that guesses what the agent meant.
- **Docs with the code.** Update the help text, README and `CHANGELOG.md` when
  user-visible behaviour changes. Keep English and Russian READMEs in sync.

Please avoid:

- new runtime dependencies or network calls in the CLI or plugin;
- tools that silently rewrite a contract, remove a forbid rule, or lower a budget;
- claims that the tool proves correctness, prevents all writes, or is tamper-proof;
- style-only churn across the zero-dependency core.

## Changing a verdict

Any change to scope, budgets, path matching or dependency parsing needs:

1. a test that fails without the change;
2. a test showing the happy path still passes;
3. a note in the pull request about false positives and false negatives.

Exit codes are part of the interface: `0` success or PASS, `1` FAIL (scope,
budget or unverifiable manifest), `2` no verdict because of usage, Git,
environment or state errors.

## DSH plugin

The plugin entry is `index.js`, declared by `dsh.bundle.patch` in
`package.json`. The package root export `"."` must resolve to that same plugin
entry because DSH mounts the package name `scopeleash`; `npm run check` verifies
this through Node's package self-reference. It is host-only and registers a
single tool. Do not add mutating actions without a separate design discussion:
the value of the tool is that an agent can inspect and check, but cannot
rewrite the contract.

## Reporting security issues

Read [the security model](docs/SECURITY-MODEL.md) first. If you find a way to
turn a FAIL into a PASS while a real diff still exists, or another issue that
breaks the stated guarantees, please use GitHub's private vulnerability
reporting for this repository rather than a public issue.
Use the [private vulnerability report form](https://github.com/vladsu-dev/scopeleash/security/advisories/new).

## License

By contributing, you agree that your contributions are licensed under the MIT
License in [LICENSE](LICENSE).
