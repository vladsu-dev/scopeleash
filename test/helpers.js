import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLI = fileURLToPath(new URL('../bin/scopeleash.js', import.meta.url));
export const PROJECT_ROOT = fileURLToPath(new URL('..', import.meta.url));

function run(command, args, options) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });
  if (result.error) throw result.error;
  return result;
}

export function git(repo, args, options = {}) {
  const result = run('git', args, { cwd: repo, ...options });
  if (result.status !== 0 && !options.allowFailure) {
    throw new Error(`git ${args.join(' ')} failed (${result.status}): ${result.stderr}`);
  }
  return result;
}

/**
 * Run the real CLI binary inside a repository.
 * @param {string} repo
 * @param {string[]} args
 * @param {{ env?: Record<string,string> }} [options]
 */
export function cli(repo, args, options = {}) {
  const result = run(process.execPath, [CLI, ...args], {
    cwd: repo,
    env: { ...process.env, NO_COLOR: '1', ...(options.env ?? {}) },
  });
  let json = null;
  if (args.includes('--json') && result.stdout.trim() !== '') {
    try {
      json = JSON.parse(result.stdout);
    } catch {
      json = null;
    }
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json };
}

/**
 * Create a disposable Git repository with committed files.
 * @param {import('node:test').TestContext} t
 * @param {Record<string, string|Buffer>} [files]
 * @param {{ commit?: boolean }} [options]
 */
export function makeRepo(t, files = {}, options = {}) {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'scopeleash-test-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 'tests@scopeleash.dev']);
  git(repo, ['config', 'user.name', 'ScopeLeash Tests']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  for (const [rel, content] of Object.entries(files)) write(repo, rel, content);
  if (Object.keys(files).length > 0 && options.commit !== false) {
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'initial']);
  }
  return repo;
}

/** Write a file inside the repo, creating parent directories. */
export function write(repo, rel, content) {
  const target = path.join(repo, ...rel.split('/'));
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
  return target;
}

export function append(repo, rel, content) {
  write(repo, rel, `${readRaw(repo, rel)}${content}`);
}

function readRaw(repo, rel) {
  return spawnSync('cat', [path.join(repo, ...rel.split('/'))], { encoding: 'utf8' }).stdout;
}

/** Standard fixture: tiny discount module, existing test, README. */
export function baseFiles() {
  return {
    'src/discount.js': [
      'export function applyDiscount(total, percent) {',
      '  if (percent < 0 || percent > 100) {',
      "    throw new RangeError('percent must be between 0 and 100');",
      '  }',
      '  return total - (total * percent) / 100;',
      '}',
      '',
    ].join('\n'),
    'test/discount.test.js': [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { applyDiscount } from '../src/discount.js';",
      '',
      "test('applies a discount', () => {",
      '  assert.equal(applyDiscount(200, 10), 180);',
      '});',
      '',
    ].join('\n'),
    'README.md': '# Shop demo\n\nDiscount calculations for the storefront.\n',
    'package.json': JSON.stringify(
      { name: 'shop-demo', version: '1.0.0', type: 'module', dependencies: { ms: '^2.1.3' } },
      null,
      2,
    ) + '\n',
    '.gitignore': 'node_modules/\n',
  };
}

export function startPermit(repo, extra = []) {
  const result = cli(repo, ['start', 'Fix discount rounding', '--allow', 'src/discount.js', '--allow', 'test/', ...extra]);
  if (result.status !== 0) throw new Error(`start failed: ${result.stderr}`);
  return result;
}
