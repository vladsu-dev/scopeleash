import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { ScopeLeashError } from './errors.js';

export const STATE_DIR = '.scopeleash';
const MAX_BUFFER = 64 * 1024 * 1024;

/**
 * Run git in a repository. Throws a ScopeLeashError on a non-zero exit unless
 * the caller allows failure.
 *
 * @param {string} cwd
 * @param {string[]} args
 * @param {{ env?: NodeJS.ProcessEnv, allowFailure?: boolean }} [options]
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
export function git(cwd, args, options = {}) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: options.env ?? process.env,
    maxBuffer: MAX_BUFFER,
  });
  if (result.error) {
    if (result.error.code === 'ENOENT') {
      throw new ScopeLeashError('Git is not installed or is not on PATH.', {
        code: 'GIT_MISSING',
        hint: 'ScopeLeash compares Git trees, so it needs Git 2.30+.',
      });
    }
    throw new ScopeLeashError(`Could not run git: ${result.error.message}`, {
      code: 'GIT_FAILED',
    });
  }
  const status = result.status ?? 1;
  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  if (status !== 0 && !options.allowFailure) {
    const detail = stderr.trim() || stdout.trim() || `exit status ${status}`;
    throw new ScopeLeashError(`git ${args[0]} failed: ${detail}`, { code: 'GIT_FAILED' });
  }
  return { status, stdout, stderr };
}

/**
 * Resolve the top level of the Git worktree containing `startDir`.
 * @param {string} startDir
 * @returns {string}
 */
export function findRepositoryRoot(startDir) {
  let result;
  try {
    result = git(startDir, ['rev-parse', '--show-toplevel'], { allowFailure: true });
  } catch (error) {
    if (error instanceof ScopeLeashError && error.code === 'GIT_MISSING') throw error;
    throw new ScopeLeashError('Could not inspect the current directory with Git.', {
      code: 'GIT_FAILED',
    });
  }
  if (result.status !== 0 || !result.stdout.trim()) {
    throw new ScopeLeashError(`Not inside a Git repository: ${startDir}`, {
      code: 'NOT_A_REPOSITORY',
      hint: 'Run ScopeLeash from your project checkout (or any directory inside it).',
    });
  }
  return result.stdout.trim();
}

/**
 * Ensure the ignored state directory exists. `.scopeleash/.gitignore` contains
 * a single "*" so permits, the ledger and temporary Git indexes never leak into
 * snapshots or commits, without touching the project's own .gitignore.
 *
 * @param {string} root
 */
export function ensureStateDirectory(root) {
  const stateDir = path.join(root, STATE_DIR);
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(path.join(stateDir, '.gitignore'), '*\n', 'utf8');
  return stateDir;
}

/**
 * Capture every non-ignored file currently in the worktree as a Git tree
 * object. A throwaway index is used, so the real index, HEAD, branches and
 * working files are never touched. Pre-existing staged, unstaged and
 * untracked-but-not-ignored work is part of the baseline.
 *
 * @param {string} root repository root
 * @returns {string} tree object id
 */
export function snapshotTree(root) {
  ensureStateDirectory(root);
  const stateDir = path.join(root, STATE_DIR);
  const indexFile = path.join(
    stateDir,
    `snapshot-${process.pid}-${randomBytes(5).toString('hex')}.index`,
  );
  const env = { ...process.env, GIT_INDEX_FILE: indexFile };
  try {
    let added;
    try {
      added = git(root, ['add', '--all', '--', '.'], { env, allowFailure: true });
    } catch (error) {
      if (error instanceof ScopeLeashError && error.code === 'GIT_MISSING') throw error;
      throw new ScopeLeashError(`Could not scan the worktree: ${error.message}`, {
        code: 'SNAPSHOT_FAILED',
      });
    }
    if (added.status !== 0) {
      throw new ScopeLeashError(
        `Could not scan the worktree: ${added.stderr.trim() || `git add exited ${added.status}`}`,
        { code: 'SNAPSHOT_FAILED' },
      );
    }
    const written = git(root, ['write-tree'], { env, allowFailure: true });
    if (written.status !== 0 || !written.stdout.trim()) {
      throw new ScopeLeashError(
        `Could not store the worktree snapshot: ${written.stderr.trim() || `git write-tree exited ${written.status}`}`,
        { code: 'SNAPSHOT_FAILED' },
      );
    }
    return written.stdout.trim();
  } finally {
    try {
      if (existsSync(indexFile)) unlinkSync(indexFile);
    } catch {
      // Best effort cleanup of a temporary index inside ignored state.
    }
  }
}

/**
 * @param {string} root
 * @param {string} tree
 * @returns {boolean}
 */
export function treeExists(root, tree) {
  if (!/^[0-9a-f]{40,64}$/i.test(tree)) return false;
  const result = git(root, ['cat-file', '-t', tree], { allowFailure: true });
  return result.status === 0 && result.stdout.trim() === 'tree';
}

/**
 * Read a file's content from a tree object. Returns null when absent.
 *
 * @param {string} root
 * @param {string} tree
 * @param {string} filePath repository-relative POSIX path
 * @returns {string | null}
 */
export function readTreeFile(root, tree, filePath) {
  // `git show tree:path` is unambiguous even when path contains odd characters.
  const result = git(root, ['show', `${tree}:${filePath}`], { allowFailure: true });
  if (result.status !== 0) return null;
  return result.stdout;
}

/**
 * Best-effort metadata about the checkout captured at permit start.
 * @param {string} root
 */
export function gitMetadata(root) {
  const head = git(root, ['rev-parse', '--verify', 'HEAD'], { allowFailure: true });
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFailure: true });
  const status = git(root, ['status', '--porcelain'], { allowFailure: true });
  const dirtyCount =
    status.status === 0 && status.stdout
      ? status.stdout.split('\n').filter((line) => line.trim() !== '').length
      : 0;
  return {
    head: head.status === 0 ? head.stdout.trim() : null,
    branch: branch.status === 0 ? branch.stdout.trim() : null,
    dirtyCount,
  };
}

/**
 * Parse `git diff-tree --name-status -z` output.
 * @param {string} stdout
 */
export function parseNameStatusZ(stdout) {
  const tokens = stdout.split('\0');
  const entries = [];
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    i += 1;
    if (!token) continue;
    const code = token[0];
    if (code === 'R' || code === 'C') {
      const from = tokens[i];
      const to = tokens[i + 1];
      i += 2;
      entries.push({ code, from, path: to });
    } else {
      const filePath = tokens[i];
      i += 1;
      entries.push({ code, from: null, path: filePath });
    }
  }
  return entries;
}

/**
 * Parse `git diff-tree --numstat -z` output. Binary files carry null counts.
 * A rename entry starts with an empty path field, followed by old and new path.
 *
 * @param {string} stdout
 */
export function parseNumstatZ(stdout) {
  const tokens = stdout.split('\0');
  const entries = [];
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    i += 1;
    if (!token) continue;
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(token);
    if (!match) {
      throw new ScopeLeashError('Could not parse Git numstat output.', {
        code: 'GIT_OUTPUT',
      });
    }
    const added = match[1] === '-' ? null : Number(match[1]);
    const deleted = match[2] === '-' ? null : Number(match[2]);
    let from = null;
    let filePath = match[3];
    if (match[3] === '') {
      from = tokens[i];
      filePath = tokens[i + 1];
      i += 2;
    }
    entries.push({ added, deleted, from, path: filePath });
  }
  return entries;
}

const STATUS_NAMES = {
  A: 'added',
  D: 'deleted',
  M: 'modified',
  T: 'typechange',
  R: 'renamed',
  C: 'copied',
  U: 'unmerged',
  X: 'unknown',
};

/**
 * Describe all differences between two tree snapshots, with rename detection.
 * Pure renames report line counts from Git and are NOT treated as new files.
 *
 * @param {string} root
 * @param {string} baseTree
 * @param {string} currentTree
 */
export function diffTrees(root, baseTree, currentTree) {
  if (!treeExists(root, baseTree)) {
    throw new ScopeLeashError('The permit baseline snapshot is missing from Git.', {
      code: 'MISSING_BASELINE',
      hint: 'Git may have pruned it. Abandon and start a fresh permit: scopeleash close --abandon --note "baseline lost"',
    });
  }
  const names = git(root, ['diff-tree', '-r', '-M', '--name-status', '-z', baseTree, currentTree]);
  const stats = git(root, ['diff-tree', '-r', '-M', '--numstat', '-z', baseTree, currentTree]);
  const nameEntries = parseNameStatusZ(names.stdout);
  const numEntries = parseNumstatZ(stats.stdout);
  const keyOf = (from, to) => (from ? `${from}\0${to}` : `${to}`);
  const numByKey = new Map();
  for (const entry of numEntries) numByKey.set(keyOf(entry.from, entry.path), entry);

  return nameEntries
    .map((entry) => {
      const stat = numByKey.get(keyOf(entry.from, entry.path));
      if (!stat) {
        throw new ScopeLeashError('Git returned inconsistent diff data.', {
          code: 'GIT_OUTPUT',
        });
      }
      return {
        path: entry.path,
        oldPath: entry.from,
        status: STATUS_NAMES[entry.code] ?? 'unknown',
        added: stat.added,
        deleted: stat.deleted,
        binary: stat.added === null,
      };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
