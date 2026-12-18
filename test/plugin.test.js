import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { apply, createScopeLeashTool, inject, name } from '../index.js';
import { append, baseFiles, cli, makeRepo, startPermit, write } from './helpers.js';

function mount(repo, overrides = {}) {
  let definition;
  const calls = [];
  const ctx = {
    effect(create) {
      return create();
    },
    tools: {
      register(def) {
        definition = def;
        return () => { definition = undefined; };
      },
    },
    workingDirectory: {
      async ensure(agent, signal) {
        calls.push({ agent, signal });
        return repo;
      },
    },
  };
  apply(ctx);
  const exec = { agent: { id: 'agent-1' }, signal: new AbortController().signal, ...overrides };
  return { definition, calls, exec };
}

test('tool registration is owned by the plugin effect and removed on dispose', () => {
  let registered;
  let cleanup;
  let effectCalls = 0;
  const ctx = {
    effect(create) {
      effectCalls += 1;
      cleanup = create();
    },
    tools: {
      register(definition) {
        registered = definition;
        return () => { registered = undefined; };
      },
    },
    workingDirectory: { ensure: async () => process.cwd() },
  };
  apply(ctx);
  assert.equal(effectCalls, 1);
  assert.equal(registered.name, 'scopeleash');
  assert.equal(typeof cleanup, 'function');
  cleanup();
  assert.equal(registered, undefined);
});

test('bundle registers one read-only scopeleash tool and resolves cwd via DSH', async () => {
  const repo = makeRepo(test, baseFiles());
  const { definition, calls, exec } = mount(repo);
  assert.equal(name, 'scopeleash');
  assert.deepEqual(inject, ['tools', 'workingDirectory']);
  assert.equal(definition.name, 'scopeleash');
  assert.deepEqual(definition.parameters.properties.action.enum, ['status', 'check']);
  assert.equal(definition.parameters.additionalProperties, false);
  assert.equal(definition.output.schema.type, 'string');
  const rendered = definition.output.render({}, 'hello');
  assert.deepEqual(rendered, [{ type: 'text', text: 'hello' }]);

  const out = await definition.execute({ action: 'status' }, exec);
  assert.match(out, /^ScopeLeash status: NO VERDICT/);
  assert.match(out, /No active permit in this repository/);
  assert.match(out, /cannot create a permit/);
  assert.deepEqual(calls, [{ agent: exec.agent, signal: exec.signal }]);
});

test('status shows the recorded contract without editing state', async () => {
  const repo = makeRepo(test, baseFiles());
  startPermit(repo);
  const before = readFileSync(path.join(repo, '.scopeleash', 'lease.json'), 'utf8');
  const { definition, exec } = mount(repo);

  const out = await definition.execute({ action: 'status' }, exec);
  assert.match(out, /Fix discount rounding/);
  assert.match(out, /src\/discount\.js/);
  assert.match(out, /test\//);
  assert.match(out, /This tool cannot widen or close the permit/);

  assert.equal(readFileSync(path.join(repo, '.scopeleash', 'lease.json'), 'utf8'), before);
});

test('check passes only when actual working-tree changes fit the permit', async () => {
  const repo = makeRepo(test, baseFiles());
  startPermit(repo);
  const { definition, exec } = mount(repo);

  const clean = await definition.execute({ action: 'check' }, exec);
  assert.match(clean, /^ScopeLeash check: PASS/);
  assert.match(clean, /Verification passed/);

  append(repo, 'src/discount.js', '// rounding fix\n');
  const edited = await definition.execute({ action: 'check' }, exec);
  assert.match(edited, /^ScopeLeash check: PASS/);

  write(repo, 'src/unrelated.js', 'export const surprise = true;\n');
  const leaked = await definition.execute({ action: 'check' }, exec);
  assert.match(leaked, /^ScopeLeash check: FAIL/);
  assert.match(leaked, /src\/unrelated\.js/);
  assert.match(leaked, /Do not claim the task is complete/);
});

test('check refuses to hide a violation and leaves the permit intact', async () => {
  const repo = makeRepo(test, baseFiles());
  startPermit(repo);
  write(repo, 'README.md', '# rewritten without permission\n');
  const { definition, exec } = mount(repo);
  const before = readFileSync(path.join(repo, '.scopeleash', 'lease.json'), 'utf8');

  const out = await definition.execute({ action: 'check' }, exec);
  assert.match(out, /^ScopeLeash check: FAIL/);
  assert.match(out, /README\.md/);
  assert.equal(readFileSync(path.join(repo, '.scopeleash', 'lease.json'), 'utf8'), before);
});

test('budget and state corruption are reported, never auto-corrected', async () => {
  const repo = makeRepo(test, baseFiles());
  startPermit(repo, ['--max-added', '1']);
  append(repo, 'src/discount.js', '// one\n// two\n');
  const { definition, exec } = mount(repo);
  const over = await definition.execute({ action: 'check' }, exec);
  assert.match(over, /^ScopeLeash check: FAIL/);
  assert.match(over, /BUDGET EXCEEDED/);

  const leaseFile = path.join(repo, '.scopeleash', 'lease.json');
  const saved = readFileSync(leaseFile, 'utf8');
  write(repo, '.scopeleash/lease.json', '{ not json');
  const corrupt = await definition.execute({ action: 'check' }, exec);
  assert.match(corrupt, /^ScopeLeash check: NO VERDICT/);
  assert.match(corrupt, /not valid JSON/);
  assert.match(corrupt, /close --abandon/);
  assert.equal(readFileSync(leaseFile, 'utf8'), '{ not json');

  // The hint must be a real recovery path: explicit abandonment removes the
  // unreadable lease and writes an auditable ledger receipt.
  const recovered = cli(repo, ['close', '--abandon', '--note', 'corrupt after crash']);
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.match(recovered.stdout, /ABANDONED/);
  assert.match(recovered.stdout, /recovery is recorded/);
  const after = await definition.execute({ action: 'status' }, exec);
  assert.match(after, /No active permit/);
  const ledger = readFileSync(path.join(repo, '.scopeleash', 'ledger.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(ledger.at(-1).event, 'permit.recovered');
  assert.equal(ledger.at(-1).note, 'corrupt after crash');
  assert.notEqual(ledger.at(-1).verdict, 'pass');
  write(repo, '.scopeleash/lease.json', saved);
});

test('invalid action is rejected without touching permit state', async () => {
  const repo = makeRepo(test, baseFiles());
  const { definition, exec } = mount(repo);
  const out = await definition.execute({ action: 'widen' }, exec);
  assert.match(out, /unknown action "widen"/);
  assert.match(out, /Use "status" or "check"/);
});

test('unexpected failures propagate and missing agent is explicit', async () => {
  const repo = makeRepo(test, baseFiles());
  const { definition, exec } = mount(repo);
  await assert.rejects(
    () => definition.execute({ action: 'status' }, { ...exec, agent: undefined }),
    /needs an owning agent session/,
  );
  const failing = createScopeLeashTool(async () => {
    throw new Error('host offline');
  });
  await assert.rejects(() => failing.execute({ action: 'check' }, exec), /host offline/);
});

test('tool works from a nested directory because the core resolves the Git root', async () => {
  const repo = makeRepo(test, baseFiles());
  startPermit(repo);
  const nested = path.join(repo, 'src');
  const { definition } = mount(nested);
  const out = await definition.execute({ action: 'status' }, { agent: { id: 'nested' } });
  assert.match(out, /Fix discount rounding/);
  assert.doesNotMatch(out, /NO ACTIVE PERMIT/);
});
