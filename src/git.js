import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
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
 * @param {{ env?: NodeJS.ProcessEnv, allowFailure?: boolean, encoding?: 'utf8' | 'buffer', input?: string | Buffer }} [options]
 * @returns {{ status: number, stdout: string | Buffer, stderr: string | Buffer }}
 */
export function git(cwd, args, options = {}) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: options.encoding ?? 'utf8',
    env: options.env ?? process.env,
    input: options.input,
    maxBuffer: MAX_BUFFER,
  });
  if (result.error) {
    if (result.error.code === 'ENOENT') {
      throw new ScopeLeashError('Git is not installed or is not on PATH.', {
        code: 'GIT_MISSING',
        hint: 'ScopeLeash compares Git trees with attribute-independent diffs, so it needs Git 2.40+.',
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
    const detail =
      (Buffer.isBuffer(stderr) ? stderr.toString('utf8') : stderr).trim() ||
      (Buffer.isBuffer(stdout) ? stdout.toString('utf8') : stdout).trim() ||
      `exit status ${status}`;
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
 * Return submodule paths whose worktrees carry uncommitted or untracked
 * changes. A parent Git tree stores only each submodule's gitlink commit, so
 * such worktree edits are not represented in the snapshot and must not be
 * mistaken for an empty diff. Uninitialized submodules (no checkout and no
 * `.git` entry) have no worktree changes to inspect. Gitlinks are read from
 * the snapshot tree itself, so an untracked embedded repository that `git add`
 * captured as a gitlink is subject to the same rule.
 *
 * @param {string} root
 * @param {string} tree snapshot tree object id
 * @returns {string[]}
 */
export function findDirtySubmodules(root, tree) {
  const listing = git(root, ['ls-tree', '-r', '-z', tree]).stdout;
  const gitlinks = [];
  for (const entry of listing.split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab === -1) continue;
    const [mode, type] = entry.slice(0, tab).split(' ');
    if (mode !== '160000' || type !== 'commit') continue;
    const subPath = entry.slice(tab + 1);
    if (!existsSync(path.join(root, subPath, '.git'))) continue;
    gitlinks.push(subPath);
  }
  const dirty = [];
  for (const subPath of gitlinks) {
    const result = git(
      root,
      ['-C', path.join(root, subPath), 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none'],
      { allowFailure: true },
    );
    if (result.status !== 0) {
      throw new ScopeLeashError(
        `Could not inspect submodule "${subPath}": ${result.stderr.trim() || `git status exited ${result.status}`}`,
        {
          code: 'SUBMODULE_CHECK_FAILED',
          hint: 'ScopeLeash refuses to skip a submodule it cannot read; check the submodule checkout and retry.',
        },
      );
    }
    if (result.stdout.trim() !== '') dirty.push(subPath);
  }
  return dirty;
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
 * Capture every tracked file plus every untracked non-ignored file currently
 * in the worktree as a Git tree object. The throwaway index starts as a copy
 * of the real index, so tracked files remain tracked even when their names
 * match an ignore rule. The real index, HEAD, branches and working files are
 * never touched. Pre-existing staged, unstaged and untracked work is part of
 * the baseline.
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
  let tree = null;
  let failure = null;
  try {
    const indexPath = git(root, ['rev-parse', '--git-path', 'index']).stdout.trim();
    const sourceIndex = path.resolve(root, indexPath);
    if (existsSync(sourceIndex)) {
      try {
        copyFileSync(sourceIndex, indexFile);
      } catch (error) {
        throw new ScopeLeashError(`Could not read the Git index for a snapshot: ${error.message}`, {
          code: 'SNAPSHOT_FAILED',
        });
      }
    }
    // The copied index can carry assume-unchanged or skip-worktree bits that
    // tell Git to ignore real worktree modifications. Clear assume-unchanged
    // on every entry and skip-worktree on materialized entries of the
    // throwaway index only. Non-materialized sparse entries keep their flag,
    // so sparse checkouts still snapshot every tracked path.
    const flags = git(root, ['ls-files', '-v', '-z'], { env }).stdout;
    const assumeUnchanged = [];
    const skipWorktree = [];
    for (const entry of flags.split('\0')) {
      if (entry.length < 3 || entry[1] !== ' ') continue;
      const tag = entry[0];
      const filePath = entry.slice(2);
      if (tag >= 'a' && tag <= 'z') assumeUnchanged.push(filePath);
      if (tag === 'S' || tag === 's') {
        try {
          lstatSync(path.join(root, filePath));
          skipWorktree.push(filePath);
        } catch {
          // Absent paths outside a sparse-checkout cone stay absent.
        }
      }
    }
    if (assumeUnchanged.length > 0) {
      git(root, ['update-index', '--no-assume-unchanged', '-z', '--stdin'], {
        env,
        input: `${assumeUnchanged.join('\0')}\0`,
      });
    }
    if (skipWorktree.length > 0) {
      git(root, ['update-index', '--no-skip-worktree', '-z', '--stdin'], {
        env,
        input: `${skipWorktree.join('\0')}\0`,
      });
    }
    let added;
    try {
      added = git(root, ['-c', 'core.fsmonitor=false', 'add', '--all', '--', '.'], {
        env,
        allowFailure: true,
      });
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
    tree = written.stdout.trim();
  } catch (error) {
    failure = error;
  }
  let cleanupError = null;
  try {
    if (existsSync(indexFile)) unlinkSync(indexFile);
  } catch (error) {
    cleanupError = error;
  }
  if (failure) throw failure;
  if (cleanupError) {
    throw new ScopeLeashError(`Could not remove the temporary snapshot index: ${cleanupError.message}`, {
      code: 'STATE_WRITE_FAILED',
    });
  }
  return tree;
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
  const result = git(root, ['show', `${tree}:${filePath}`], { allowFailure: true, encoding: 'buffer' });
  if (result.status !== 0) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(result.stdout);
  } catch {
    throw new ScopeLeashError(`${filePath} is not valid UTF-8; dependencies cannot be verified`, {
      code: 'MANIFEST_ENCODING',
    });
  }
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
  // Diff attributes are data the change may itself edit. Reading them from the
  // worktree, an in-tree .gitattributes or $GIT_DIR/info/attributes would let
  // "-diff" turn a text file into a binary one and remove its lines from the
  // budgets. Run diff-tree against a temporary bare Git directory with an
  // empty info/attributes, pointing only at the real object database. Combine
  // that with an empty attribute source, no system attributes and an empty
  // global attributes file so diffs depend solely on the two snapshots.
  const emptyTree = git(root, ['mktree'], { input: '' }).stdout.trim();
  const objectsDir = path.resolve(root, git(root, ['rev-parse', '--git-path', 'objects']).stdout.trim());
  let attrDir;
  try {
    attrDir = mkdtempSync(path.join(os.tmpdir(), 'scopeleash-attributes-'));
  } catch (error) {
    throw new ScopeLeashError(`Could not create a temporary attributes directory: ${error.message}`, {
      code: 'STATE_WRITE_FAILED',
    });
  }
  let names;
  let stats;
  let failure = null;
  let cleanupError = null;
  try {
    git(root, ['init', '--bare', '-q', attrDir]);
    rmSync(path.join(attrDir, 'info'), { recursive: true, force: true });
    mkdirSync(path.join(attrDir, 'info'), { recursive: true });
    writeFileSync(path.join(attrDir, 'info', 'attributes'), '', 'utf8');
    const env = {
      ...process.env,
      GIT_DIR: attrDir,
      GIT_OBJECT_DIRECTORY: objectsDir,
      GIT_ATTR_NOSYSTEM: '1',
    };
    delete env.GIT_COMMON_DIR;
    delete env.GIT_INDEX_FILE;
    const diffArgs = [
      '-c',
      `core.attributesFile=${os.devNull}`,
      `--attr-source=${emptyTree}`,
      'diff-tree',
      '-r',
      '-M',
    ];
    names = git(root, [...diffArgs, '--name-status', '-z', baseTree, currentTree], { env });
    stats = git(root, [...diffArgs, '--numstat', '-z', baseTree, currentTree], { env });
  } catch (error) {
    failure = error;
  }
  try {
    rmSync(attrDir, { recursive: true, force: true });
  } catch (error) {
    cleanupError = error;
  }
  if (failure) throw failure;
  if (cleanupError) {
    throw new ScopeLeashError(
      `Could not remove the temporary attributes directory: ${cleanupError.message}`,
      { code: 'STATE_WRITE_FAILED' },
    );
  }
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
