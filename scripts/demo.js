#!/usr/bin/env node
/**
 * A real, self-contained demo. Every line is produced by the actual CLI in a
 * throwaway Git repository. Nothing in your own repositories is touched.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../bin/scopeleash.js', import.meta.url));
const root = mkdtempSync(path.join(os.tmpdir(), 'scopeleash-demo-'));
const shell = (command, args) => {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr}`);
  }
};
const write = (rel, content) => {
  const target = path.join(root, ...rel.split('/'));
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
};

try {
  shell('git', ['init', '-q']);
  shell('git', ['config', 'user.email', 'demo@scopeleash.dev']);
  shell('git', ['config', 'user.name', 'ScopeLeash Demo']);
  shell('git', ['config', 'commit.gpgsign', 'false']);

  write(
    'src/discount.js',
    [
      'export function applyDiscount(total, percent) {',
      '  return Math.round(total - (total * percent) / 100);',
      '}',
      '',
    ].join('\n'),
  );
  write('test/discount.test.js', "// tests for applyDiscount\n");
  write('README.md', '# Shop demo\n');
  shell('git', ['add', '-A']);
  shell('git', ['commit', '-qm', 'initial']);

  const step = (args, expected = 0) => {
    console.log(`\n$ scopeleash ${args.join(' ')}`);
    const result = spawnSync(process.execPath, [CLI, ...args], {
      cwd: root,
      encoding: 'utf8',
      env: process.env,
    });
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    if (result.status !== expected) {
      throw new Error(`demo expected exit ${expected}, got ${result.status}`);
    }
  };

  step(['start', 'Fix discount rounding', '--allow', 'src/discount.js', '--allow', 'test/', '--max-added', '30']);

  // The agent does the asked-for work...
  write(
    'src/discount.js',
    [
      'export function applyDiscount(total, percent) {',
      '  return Math.round(total - (total * percent) / 100);',
      '}',
      'export const roundToCents = (value) => Math.round(value * 100) / 100;',
      '',
    ].join('\n'),
  );
  // ...and quietly adds a file nobody approved.
  write('src/currency.js', 'export const formatUSD = (n) => `$${n.toFixed(2)}`;\n');

  step(['check'], 1);
  step([
    'widen',
    '--allow',
    'src/currency.js',
    '--reason',
    'The rounding fix needs the shared USD formatter for receipts',
  ]);
  step(['check']);
  step(['close']);

  console.log('\nDemo complete. Nothing outside the temporary directory was changed.');
} finally {
  rmSync(root, { recursive: true, force: true });
}
