import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { append, baseFiles, cli, git, makeRepo, startPermit, write } from './helpers.js';

function leasePath(repo) {
  return path.join(repo, '.scopeleash', 'lease.json');
}

function ledger(repo) {
  return git(repo, ['status']).status === 0
    ? JSON.parse(`[${requireText(path.join(repo, '.scopeleash', 'ledger.jsonl'))
        .split('\n')
        .filter(Boolean)
        .join(',')}]`)
    : [];
}

function requireText(file) {
  return existsSync(file) ? process.getBuiltinModule('node:fs').readFileSync(file, 'utf8') : '';
}

test('start captures pre-existing tracked and untracked work in the baseline', (t) => {
  const repo = makeRepo(t, baseFiles());
  append(repo, 'src/discount.js', '// pre-existing unstaged edit\n');
  write(repo, 'scratch/wip.txt', 'pre-existing untracked work\n');
  write(repo, 'staged.txt', 'staged before permit\n');
  git(repo, ['add', 'staged.txt']);

  const started = startPermit(repo, ['--json']);
  assert.equal(started.json.baselineDirtyCount, 3);
  assert.match(started.json.id, /^sl-/);

  const checked = cli(repo, ['check', '--json']);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(checked.json.verdict, 'pass');
  assert.equal(checked.json.stats.files, 0);
  assert.deepEqual(checked.json.changes, []);

  // The snapshot really includes the pre-existing edit as the new baseline:
  // reverting that edit would now be a change relative to the permit.
  write(repo, 'src/discount.js', baseFiles()['src/discount.js']);
  const reverted = cli(repo, ['check', '--json']);
  assert.equal(reverted.status, 0); // still in scope
  assert.equal(reverted.json.changes.length, 1);
  assert.equal(reverted.json.changes[0].status, 'modified');
});

test('in-scope edits pass, are counted, and checking is repeatable', (t) => {
  const repo = makeRepo(t, baseFiles());
  startPermit(repo);

  const before = baseFiles()['src/discount.js'];
  write(
    repo,
    'src/discount.js',
    before.replace('return total - (total * percent) / 100;', 'const discounted = total - (total * percent) / 100;\n  return Math.round(discounted * 100) / 100;'),
  );
  const testBefore = baseFiles()['test/discount.test.js'];
  write(
    repo,
    'test/discount.test.js',
    testBefore.replace("});\n", "  assert.equal(applyDiscount(10, 33), 6.7);\n});\n"),
  );

  const first = cli(repo, ['check', '--json']);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.json.verdict, 'pass');
  assert.equal(first.json.stats.files, 2);
  assert.equal(first.json.stats.added, 3);
  assert.equal(first.json.stats.deleted, 1);
  assert.equal(first.json.stats.newFiles, 0);
  assert.equal(first.json.stats.newDependencies, 0);
  assert.deepEqual(first.json.scopeViolations, []);
  assert.deepEqual(first.json.budgetViolations, []);
  assert.deepEqual(
    first.json.changes.map((c) => [c.path, c.status, c.inScope]),
    [
      ['src/discount.js', 'modified', true],
      ['test/discount.test.js', 'modified', true],
    ],
  );

  const second = cli(repo, ['check', '--json']);
  assert.equal(second.status, 0);
  assert.deepEqual(second.json.changes, first.json.changes);
  assert.deepEqual(second.json.stats, first.json.stats);

  const human = cli(repo, ['check']);
  assert.equal(human.status, 0);
  assert.match(human.stdout, /PASS/);
  assert.match(human.stdout, /2 files changed/);
  assert.match(human.stdout, /\+3 \/ -1 lines/);
  assert.match(human.stdout, /every change is inside the permit/);
});

test('an out-of-scope file fails check, fails close, and keeps the permit active', (t) => {
  const repo = makeRepo(t, baseFiles());
  startPermit(repo);
  write(repo, 'README.md', `${baseFiles()['README.md']}\nUnrequested rewrite.\n`);
  write(repo, 'docs/notes.md', '# Drive-by documentation\n');

  const checked = cli(repo, ['check', '--json']);
  assert.equal(checked.status, 1);
  assert.equal(checked.json.verdict, 'fail');
  assert.deepEqual(
    checked.json.scopeViolations.map((v) => [v.path, v.role, v.reason]),
    [
      ['README.md', 'changed', 'outside-allow'],
      ['docs/notes.md', 'changed', 'outside-allow'],
    ],
  );
  assert.ok(checked.json.changes.every((c) => c.inScope === false));

  const human = cli(repo, ['check']);
  assert.equal(human.status, 1);
  assert.match(human.stdout, /FAIL/);
  assert.match(human.stdout, /SCOPE LEAKS \(2\)/);
  assert.match(human.stdout, /README\.md — no --allow rule covers this path/);

  const closed = cli(repo, ['close', '--note', 'trying to slip away']);
  assert.equal(closed.status, 1);
  assert.match(closed.stdout, /Permit remains ACTIVE/);
  assert.equal(existsSync(leasePath(repo)), true);
  assert.equal(cli(repo, ['status', '--json']).status, 0);

  // Reverting the leak is enough to close cleanly.
  write(repo, 'README.md', baseFiles()['README.md']);
  rmSync(path.join(repo, 'docs', 'notes.md'));
  const cleanClose = cli(repo, ['close', '--note', 'done']);
  assert.equal(cleanClose.status, 0, cleanClose.stderr);
  assert.match(cleanClose.stdout, /Permit closed/);
  assert.equal(existsSync(leasePath(repo)), false);
  const entries = ledger(repo);
  assert.equal(entries.at(-1).event, 'permit.closed');
  assert.equal(entries.at(-1).verdict, 'pass');
  assert.equal(entries.at(-1).note, 'done');
  assert.equal(cli(repo, ['check']).status, 2);
});

test('forbid rules override allow rules', (t) => {
  const repo = makeRepo(t, baseFiles());
  const started = cli(repo, [
    'start',
    'Update discount logic',
    '--allow',
    'src/**',
    '--forbid',
    'src/**/*.secret',
    '--json',
  ]);
  assert.equal(started.status, 0, started.stderr);
  append(repo, 'src/discount.js', '// in scope\n');
  write(repo, 'src/prod.secret', 'TOP=secret\n');

  const checked = cli(repo, ['check', '--json']);
  assert.equal(checked.status, 1);
  assert.equal(checked.json.verdict, 'fail');
  assert.equal(checked.json.scopeViolations.length, 1);
  assert.deepEqual(
    {
      path: checked.json.scopeViolations[0].path,
      reason: checked.json.scopeViolations[0].reason,
      rule: checked.json.scopeViolations[0].rule,
      role: checked.json.scopeViolations[0].role,
    },
    { path: 'src/prod.secret', reason: 'forbidden', rule: 'src/**/*.secret', role: 'changed' },
  );
  const byPath = Object.fromEntries(checked.json.changes.map((c) => [c.path, c.inScope]));
  assert.equal(byPath['src/discount.js'], true);
  assert.equal(byPath['src/prod.secret'], false);

  const human = cli(repo, ['check']);
  assert.match(human.stdout, /matches the forbidden rule "src\/\*\*\/\*\.secret"/);
});

test('directory allows accept both "test/" and a bare existing directory name', (t) => {
  const repo = makeRepo(t, baseFiles());
  const started = cli(repo, ['start', 'Directory rules', '--allow', 'test', '--allow', 'src/discount.js', '--json']);
  assert.equal(started.status, 0, started.stderr);
  assert.deepEqual(started.json.allow, ['test/**', 'src/discount.js']);
  append(repo, 'test/discount.test.js', '\n// more coverage\n');
  assert.equal(cli(repo, ['check', '--json']).json.verdict, 'pass');
  write(repo, 'tests-extra/x.js', '// not under test/\n');
  assert.equal(cli(repo, ['check', '--json']).json.verdict, 'fail');
});

test('renames are detected as renames, must pass scope on both sides, and are not new files', (t) => {
  const files = { ...baseFiles(), 'docs/old-name.md': '# Old name\n\nSome content that stays.\n' };
  const repo = makeRepo(t, files);
  const started = cli(repo, [
    'start',
    'Rename the doc',
    '--allow',
    'docs/**',
    '--forbid',
    'docs/private/**',
    '--allow',
    'src/discount.js',
    '--json',
  ]);
  assert.equal(started.status, 0, started.stderr);
  git(repo, ['mv', 'docs/old-name.md', 'docs/new-name.md']);

  const checked = cli(repo, ['check', '--json']);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(checked.json.verdict, 'pass');
  assert.equal(checked.json.changes.length, 1);
  assert.deepEqual(
    {
      path: checked.json.changes[0].path,
      oldPath: checked.json.changes[0].oldPath,
      status: checked.json.changes[0].status,
      added: checked.json.changes[0].added,
      deleted: checked.json.changes[0].deleted,
      inScope: checked.json.changes[0].inScope,
    },
    { path: 'docs/new-name.md', oldPath: 'docs/old-name.md', status: 'renamed', added: 0, deleted: 0, inScope: true },
  );
  assert.equal(checked.json.stats.newFiles, 0);
  assert.equal(checked.json.stats.files, 1);
  assert.equal(checked.json.stats.deletedFiles, 0);

  mkdirSync(path.join(repo, 'docs', 'private'), { recursive: true });
  git(repo, ['mv', 'docs/new-name.md', 'docs/private/new-name.md']);
  const forbidden = cli(repo, ['check', '--json']);
  assert.equal(forbidden.status, 1);
  assert.equal(forbidden.json.scopeViolations.length, 1);
  assert.equal(forbidden.json.scopeViolations[0].role, 'rename-destination');
  assert.equal(forbidden.json.scopeViolations[0].reason, 'forbidden');
  assert.equal(forbidden.json.scopeViolations[0].rule, 'docs/private/**');
  assert.equal(forbidden.json.scopeViolations[0].path, 'docs/private/new-name.md');
  const human = cli(repo, ['check']);
  assert.match(human.stdout, /docs\/old-name\.md -> docs\/private\/new-name\.md \(destination\)/);
});

test('renaming an out-of-scope file into an allowed directory also fails', (t) => {
  const files = { ...baseFiles(), 'unlisted/notes.txt': 'notes\n' };
  const repo = makeRepo(t, files);
  startPermit(repo);
  git(repo, ['mv', 'unlisted/notes.txt', 'test/notes.txt']);
  const checked = cli(repo, ['check', '--json']);
  assert.equal(checked.status, 1);
  assert.equal(checked.json.scopeViolations.length, 1);
  assert.equal(checked.json.scopeViolations[0].role, 'rename-source');
  assert.equal(checked.json.scopeViolations[0].path, 'unlisted/notes.txt');
  assert.equal(checked.json.scopeViolations[0].relatedPath, 'test/notes.txt');
});

test('budget violations are reported per metric with actual and limit', (t) => {
  const repo = makeRepo(t, baseFiles());
  const started = cli(repo, [
    'start',
    'Tiny budget',
    '--allow',
    '**',
    '--max-files',
    '1',
    '--max-added',
    '1',
    '--max-deleted',
    '0',
    '--max-new-files',
    '0',
    '--max-new-deps',
    '0',
    '--json',
  ]);
  assert.equal(started.status, 0, started.stderr);
  const old = baseFiles()['src/discount.js'].split('\n');
  const edited = old.slice(0, 1).concat(['  // extra one', '  // extra two'], old.slice(3)).join('\n');
  write(repo, 'src/discount.js', edited);
  write(repo, 'test/new.test.js', '// new\n');

  const checked = cli(repo, ['check', '--json']);
  assert.equal(checked.status, 1);
  assert.equal(checked.json.scopeViolations.length, 0, 'everything is allowed; only budgets should fail');
  const byMetric = Object.fromEntries(checked.json.budgetViolations.map((b) => [b.metric, b]));
  assert.deepEqual(Object.keys(byMetric).sort(), ['maxAdded', 'maxDeleted', 'maxFiles', 'maxNewFiles']);
  assert.deepEqual(
    { actual: byMetric.maxFiles.actual, limit: byMetric.maxFiles.limit, over: byMetric.maxFiles.over },
    { actual: 2, limit: 1, over: 1 },
  );
  assert.equal(byMetric.maxAdded.actual >= 2, true);
  assert.equal(byMetric.maxDeleted.actual, 2);
  assert.equal(byMetric.maxNewFiles.actual, 1);

  const human = cli(repo, ['check']);
  assert.equal(human.status, 1);
  assert.match(human.stdout, /BUDGET EXCEEDED \(4\)/);
  assert.match(human.stdout, /changed files: 2 > 1/);
  assert.match(human.stdout, /deleted lines: 2 > 0/);
  assert.match(human.stdout, /new files: 1 > 0/);
});

test('deleting and binary files are counted correctly and stay inside scope', (t) => {
  const repo = makeRepo(t, baseFiles());
  const started = cli(repo, [
    'start',
    'Drop old test, add binary asset',
    '--allow',
    'test/**',
    '--allow',
    'assets/**',
    '--max-files',
    '5',
    '--json',
  ]);
  assert.equal(started.status, 0, started.stderr);
  rmSync(path.join(repo, 'test', 'discount.test.js'));
  write(repo, 'assets/logo.bin', Buffer.from([0, 1, 2, 3, 0, 255, 10, 13, 0]));

  const checked = cli(repo, ['check', '--json']);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(checked.json.verdict, 'pass');
  assert.deepEqual(checked.json.stats, {
    files: 2,
    added: 0,
    deleted: 7,
    newFiles: 1,
    deletedFiles: 1,
    newDependencies: 0,
    binaryFiles: 1,
  });
  const byPath = Object.fromEntries(checked.json.changes.map((c) => [c.path, c]));
  assert.equal(byPath['test/discount.test.js'].status, 'deleted');
  assert.equal(byPath['assets/logo.bin'].binary, true);
  assert.equal(byPath['assets/logo.bin'].added, null);
  assert.match(cli(repo, ['check']).stdout, /binary/);
});

test('ignored files and .scopeleash state never register as changes', (t) => {
  const repo = makeRepo(t, baseFiles());
  startPermit(repo);
  write(repo, 'node_modules/left-pad/index.js', '// ignored dependency\n');
  write(repo, '.scopeleash/extra.txt', 'internal notes\n');
  const checked = cli(repo, ['check', '--json']);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(checked.json.stats.files, 0);
  assert.equal(checked.json.changes.length, 0);
  assert.equal(git(repo, ['check-ignore', '.scopeleash/extra.txt']).status, 0);
  assert.equal(git(repo, ['check-ignore', 'node_modules/left-pad/index.js']).status, 0);
});

test('new npm dependency fails the default zero-dependency budget; widening with a reason passes', (t) => {
  const repo = makeRepo(t, baseFiles());
  const started = startPermit(repo, ['--allow', 'package.json']);
  assert.equal(started.status, 0);
  const pkg = JSON.parse(baseFiles()['package.json']);
  pkg.dependencies.ms = '^2.1.4'; // version bump of an existing dep is not a new dep
  pkg.dependencies['left-pad'] = '^1.3.0';
  write(repo, 'package.json', `${JSON.stringify(pkg, null, 2)}\n`);

  const rejected = cli(repo, ['check', '--json']);
  assert.equal(rejected.status, 1);
  assert.equal(rejected.json.scopeViolations.length, 0);
  assert.equal(rejected.json.stats.newDependencies, 1);
  assert.deepEqual(rejected.json.newDependencies, [
    { name: 'left-pad', spec: '^1.3.0', manifest: 'package.json', section: 'dependencies' },
  ]);
  assert.equal(rejected.json.budgetViolations.length, 1);
  assert.deepEqual(
    {
      metric: rejected.json.budgetViolations[0].metric,
      actual: rejected.json.budgetViolations[0].actual,
      limit: rejected.json.budgetViolations[0].limit,
    },
    { metric: 'maxNewDeps', actual: 1, limit: 0 },
  );
  assert.match(cli(repo, ['check']).stdout, /new dependencies: 1 > 0 \(left-pad\^1\.3\.0\)/);

  const widened = cli(repo, [
    'widen',
    '--max-new-deps',
    '1',
    '--reason',
    'left-pad is needed for the tax calculation',
    '--json',
  ]);
  assert.equal(widened.status, 0, widened.stderr);
  assert.equal(widened.json.amendment.raised.maxNewDeps.from, 0);
  assert.equal(widened.json.amendment.raised.maxNewDeps.to, 1);
  assert.equal(widened.json.permit.budget.maxNewDeps, 1);

  const accepted = cli(repo, ['check', '--json']);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(accepted.json.verdict, 'pass');
  assert.equal(accepted.json.stats.newDependencies, 1);
  assert.equal(accepted.json.permit.amendmentCount, 1);
  const human = cli(repo, ['check']);
  assert.match(human.stdout, /NEW DEPENDENCIES/);
  assert.match(human.stdout, /1 amendment on record/);
});

test('existing deps are not new even when their range changes or they move sections', (t) => {
  const files = baseFiles();
  files['package.json'] = JSON.stringify(
    { name: 'shop-demo', version: '1.0.0', dependencies: { ms: '^2.1.3' }, devDependencies: { picocolors: '^1.0.0' } },
    null,
    2,
  ) + '\n';
  const repo = makeRepo(t, files);
  startPermit(repo, ['--allow', 'package.json']);
  write(
    repo,
    'package.json',
    JSON.stringify(
      {
        name: 'shop-demo',
        version: '1.1.0',
        dependencies: { picocolors: '^1.0.0' },
        devDependencies: { ms: '^3.0.0' },
      },
      null,
      2,
    ) + '\n',
  );
  const checked = cli(repo, ['check', '--json']);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(checked.json.stats.newDependencies, 0);
  assert.deepEqual(checked.json.newDependencies, []);
});

test('a new workspace package.json counts all of its direct dependencies', (t) => {
  const repo = makeRepo(t, baseFiles());
  startPermit(repo, ['--allow', 'packages/**', '--max-new-files', '1', '--max-files', '1']);
  write(
    repo,
    'packages/tax/package.json',
    JSON.stringify({ name: '@shop/tax', dependencies: { decimal: '^2.0.0' }, devDependencies: { vitest: '^2.0.0' } }, null, 2) + '\n',
  );
  const checked = cli(repo, ['check', '--json']);
  assert.equal(checked.status, 1);
  assert.deepEqual(
    checked.json.newDependencies.map((d) => [d.name, d.section, d.manifest]).sort(),
    [
      ['decimal', 'dependencies', 'packages/tax/package.json'],
      ['vitest', 'devDependencies', 'packages/tax/package.json'],
    ],
  );
  assert.equal(checked.json.budgetViolations.some((b) => b.metric === 'maxNewDeps' && b.actual === 2), true);
});

test('an unreadable or malformed dependency manifest fails closed as unverified', (t) => {
  const repo = makeRepo(t, baseFiles());
  startPermit(repo, ['--allow', 'package.json']);
  write(repo, 'package.json', '{"dependencies": {"left-pad": "^1.3.0"}, oops\n');
  const checked = cli(repo, ['check', '--json']);
  assert.equal(checked.status, 1);
  assert.equal(checked.json.verdict, 'fail');
  assert.equal(checked.json.unverified.length, 1);
  assert.match(checked.json.unverified[0], /Could not verify dependencies in package\.json/);
  const human = cli(repo, ['check']);
  assert.match(human.stdout, /CANNOT VERIFY \(1\)/);
});

test('requirements.txt dependencies are detected by normalized name', (t) => {
  const files = {
    ...baseFiles(),
    'requirements.txt': 'requests==2.31.0\n# pinned below\n-r base.txt\nFlask==3.0.0\n',
  };
  const repo = makeRepo(t, files);
  const started = cli(repo, ['start', 'Add HTTP client', '--allow', 'requirements*.txt', '--json']);
  assert.equal(started.status, 0, started.stderr);
  write(repo, 'requirements.txt', 'requests==2.32.0\n# pinned below\n-r base.txt\nFlask==3.0.0\nhttpx==0.27.0\nhttpx[http2]==0.27.0\n');

  const checked = cli(repo, ['check', '--json']);
  assert.equal(checked.status, 1);
  assert.deepEqual(
    checked.json.newDependencies.map((d) => [d.name, d.spec, d.manifest, d.section]),
    [['httpx', '==0.27.0', 'requirements.txt', 'requirements']],
  );
  assert.equal(checked.json.budgetViolations[0].metric, 'maxNewDeps');
});

test('widen requires a reason, only expands the contract, and records an amendment', (t) => {
  const repo = makeRepo(t, baseFiles());
  startPermit(repo, ['--max-added', '5']);

  const noReason = cli(repo, ['widen', '--allow', 'docs/**']);
  assert.equal(noReason.status, 2);
  assert.match(noReason.stderr, /requires --reason/);
  assert.equal(JSON.parse(requireText(leasePath(repo))).allow.includes('docs/**'), false);

  const lower = cli(repo, ['widen', '--reason', 'make it smaller', '--max-added', '3']);
  assert.equal(lower.status, 2);
  assert.match(lower.stderr, /below the current limit 5/);
  assert.match(lower.stderr, /only raise/);

  const noop = cli(repo, ['widen', '--reason', 'nothing really', '--allow', 'src/discount.js']);
  assert.equal(noop.status, 2);
  assert.match(noop.stderr, /Nothing to widen/);

  const widened = cli(repo, [
    'widen',
    '--reason',
    'the test file and a short changelog entry are part of this fix',
    '--allow',
    'docs/changelog.md',
    '--max-added',
    '20',
    '--json',
  ]);
  assert.equal(widened.status, 0, widened.stderr);
  assert.deepEqual(widened.json.permit.allow, ['src/discount.js', 'test/**', 'docs/changelog.md']);
  assert.equal(widened.json.permit.budget.maxAdded, 20);
  assert.equal(widened.json.amendment.reason, 'the test file and a short changelog entry are part of this fix');
  assert.deepEqual(widened.json.amendment.addedAllow, ['docs/changelog.md']);
  assert.deepEqual(widened.json.amendment.raised, { maxAdded: { from: 5, to: 20 } });

  write(repo, 'docs/changelog.md', '# Changes\n\n- Rounded discounts to cents.\n');
  append(repo, 'test/discount.test.js', '\n// 1\n// 2\n// 3\n// 4\n// 5\n// 6\n');
  const checked = cli(repo, ['check', '--json']);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(checked.json.stats.files, 2);
  assert.equal(checked.json.permit.amendmentCount, 1);

  const status = cli(repo, ['status', '--json']);
  assert.equal(status.status, 0);
  assert.equal(status.json.amendments.length, 1);
  assert.equal(status.json.budget.maxAdded, 20);
  const human = cli(repo, ['status']);
  assert.match(human.stdout, /AMENDMENTS \(1\)/);
  assert.match(human.stdout, /changelog entry are part of this fix/);

  const events = ledger(repo).map((entry) => entry.event);
  assert.deepEqual(events, ['permit.started', 'permit.widened']);
  assert.equal(ledger(repo).at(-1).reason, 'the test file and a short changelog entry are part of this fix');
});

test('abandoning records the failing receipt and requires a note', (t) => {
  const repo = makeRepo(t, baseFiles());
  startPermit(repo);
  write(repo, 'README.md', `${baseFiles()['README.md']}\nLeak\n`);

  const withoutNote = cli(repo, ['close', '--abandon']);
  assert.equal(withoutNote.status, 2);
  assert.match(withoutNote.stderr, /requires --note/);
  assert.equal(existsSync(leasePath(repo)), true);

  const abandoned = cli(repo, ['close', '--abandon', '--note', 'superseded by a different fix', '--json']);
  assert.equal(abandoned.status, 0, abandoned.stderr);
  assert.equal(abandoned.json.closed, true);
  assert.equal(abandoned.json.report.verdict, 'fail');
  assert.equal(existsSync(leasePath(repo)), false);

  const entries = ledger(repo);
  const last = entries.at(-1);
  assert.equal(last.event, 'permit.closed');
  assert.equal(last.abandoned, true);
  assert.equal(last.verdict, 'fail');
  assert.equal(last.note, 'superseded by a different fix');
  assert.equal(last.changes.some((c) => c.path === 'README.md' && c.inScope === false), true);

  // A fresh permit can now be opened; the old ledger trail is kept.
  const next = cli(repo, ['start', 'Fix the new way', '--allow', 'src/**', '--json']);
  assert.equal(next.status, 0, next.stderr);
  assert.deepEqual(ledger(repo).map((e) => e.event), ['permit.started', 'permit.closed', 'permit.started']);
  const human = cli(repo, ['close', '--abandon', '--note', 'starting over']);
  assert.equal(human.status, 0);
  assert.match(human.stdout, /ABANDONED/);
});

test('a second start is refused while a permit is active', (t) => {
  const repo = makeRepo(t, baseFiles());
  const first = startPermit(repo, ['--json']);
  const before = requireText(leasePath(repo));
  const second = cli(repo, ['start', 'Another task', '--allow', 'README.md']);
  assert.equal(second.status, 2);
  assert.match(second.stderr, /already active/);
  assert.match(second.stderr, /close --abandon/);
  assert.equal(requireText(leasePath(repo)), before);
  assert.equal(JSON.parse(before).id, first.json.id);
});

test('works from a subdirectory and resolves the repository root', (t) => {
  const repo = makeRepo(t, baseFiles());
  const subdir = path.join(repo, 'src');
  const started = cli(subdir, ['start', 'Subdir start', '--allow', 'src/discount.js', '--json']);
  assert.equal(started.status, 0, started.stderr);
  assert.equal(existsSync(leasePath(repo)), true);
  append(repo, 'src/discount.js', '// changed\n');
  const checked = cli(subdir, ['check', '--json']);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(checked.json.changes[0].path, 'src/discount.js');
  assert.equal(cli(repo, ['check']).status, 0);
});

test('reports usage and environment errors with exit code 2', (t) => {
  const outside = mkdtempSync(path.join(os.tmpdir(), 'scopeleash-norepo-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const notRepo = cli(outside, ['check']);
  assert.equal(notRepo.status, 2);
  assert.match(notRepo.stderr, /Not inside a Git repository/);

  const repo = makeRepo(t, baseFiles());
  const noPermit = cli(repo, ['check']);
  assert.equal(noPermit.status, 2);
  assert.match(noPermit.stderr, /No active permit/);
  assert.match(noPermit.stderr, /scopeleash start/);
  assert.equal(cli(repo, ['close']).status, 2);
  assert.equal(cli(repo, ['status']).status, 2);

  const noIntent = cli(repo, ['start', '--allow', 'src/**']);
  assert.equal(noIntent.status, 2);
  assert.match(noIntent.stderr, /needs an intent/);
  const noAllow = cli(repo, ['start', 'Something']);
  assert.equal(noAllow.status, 2);
  assert.match(noAllow.stderr, /at least one --allow/);
  const badBudget = cli(repo, ['start', 'Something', '--allow', 'src/**', '--max-added', '-2']);
  assert.equal(badBudget.status, 2);
  assert.match(badBudget.stderr, /non-negative integer/);
  const escape = cli(repo, ['start', 'Something', '--allow', '../secrets/**']);
  assert.equal(escape.status, 2);
  assert.match(escape.stderr, /stay inside the repository/);
  const state = cli(repo, ['start', 'Something', '--allow', '.scopeleash/**']);
  assert.equal(state.status, 2);
  assert.match(state.stderr, /cannot include \.scopeleash/);
  const unknown = cli(repo, ['frobnicate']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /Unknown command/);
  assert.equal(existsSync(leasePath(repo)), false);

  const help = cli(repo, ['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage/);
  assert.match(help.stdout, /Exit codes/);
  const version = cli(repo, ['--version']);
  assert.equal(version.status, 0);
  assert.match(version.stdout, /^\d+\.\d+\.\d+/);
});

test('start works in a repository with no commits yet', (t) => {
  const repo = makeRepo(t, {}, { commit: false });
  write(repo, 'note.txt', 'draft\n');
  const started = cli(repo, ['start', 'First edit before first commit', '--allow', 'note.txt', '--json']);
  assert.equal(started.status, 0, started.stderr);
  assert.equal(started.json.baselineHead, null);
  append(repo, 'note.txt', 'more\n');
  const checked = cli(repo, ['check', '--json']);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(checked.json.changes[0].status, 'modified');
  assert.equal(checked.json.stats.added, 1);
});

test('start does not leave temporary indexes or modify the user index or HEAD', (t) => {
  const repo = makeRepo(t, baseFiles());
  const beforeHead = git(repo, ['rev-parse', 'HEAD']).stdout.trim();
  const beforeIndex = git(repo, ['ls-files', '--stage']).stdout;
  const started = startPermit(repo, ['--json']);
  assert.equal(started.status, 0);
  assert.equal(git(repo, ['rev-parse', 'HEAD']).stdout.trim(), beforeHead);
  assert.equal(git(repo, ['ls-files', '--stage']).stdout, beforeIndex);
  append(repo, 'src/discount.js', '// unstaged\n');
  assert.equal(cli(repo, ['check', '--json']).status, 0);
  const stateEntries = process.getBuiltinModule('node:fs').readdirSync(path.join(repo, '.scopeleash'));
  assert.deepEqual(stateEntries.sort(), ['.gitignore', 'lease.json', 'ledger.jsonl']);
  assert.ok(statSync(path.join(repo, '.gitignore')).isFile());
  // Original project .gitignore was not rewritten.
  assert.equal(process.getBuiltinModule('node:fs').readFileSync(path.join(repo, '.gitignore'), 'utf8'), 'node_modules/\n');
});
