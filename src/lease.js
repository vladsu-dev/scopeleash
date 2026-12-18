import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { collectNewDependencies } from './deps.js';
import { noActivePermit, ScopeLeashError, usageError } from './errors.js';
import {
  diffTrees,
  ensureStateDirectory,
  findRepositoryRoot,
  gitMetadata,
  snapshotTree,
  STATE_DIR,
} from './git.js';
import { checkPath, hasGlobMagic, normalizePattern } from './glob.js';

export const SCHEMA_VERSION = 1;
export const TOOL_VERSION = '0.1.0';

/** Default budgets, also documented in README.md and --help. */
export const DEFAULT_BUDGETS = Object.freeze({
  maxFiles: 6,
  maxAdded: 200,
  maxDeleted: 120,
  maxNewFiles: 2,
  maxNewDeps: 0,
});

export const BUDGET_KEYS = Object.freeze(Object.keys(DEFAULT_BUDGETS));

const BUDGET_LABELS = {
  maxFiles: 'changed files',
  maxAdded: 'added lines',
  maxDeleted: 'deleted lines',
  maxNewFiles: 'new files',
  maxNewDeps: 'new dependencies',
};

const STAT_FOR_BUDGET = {
  maxFiles: 'files',
  maxAdded: 'added',
  maxDeleted: 'deleted',
  maxNewFiles: 'newFiles',
  maxNewDeps: 'newDependencies',
};

/** Resolve the Git top level for a working directory. */
export function resolveRoot(cwd = process.cwd()) {
  return findRepositoryRoot(cwd);
}

function leasePath(root) {
  return path.join(root, STATE_DIR, 'lease.json');
}

function ledgerPath(root) {
  return path.join(root, STATE_DIR, 'ledger.jsonl');
}

function requireRoot(options) {
  const root = options.root ?? resolveRoot(options.cwd ?? process.cwd());
  return root;
}

/**
 * Read the active permit, or null when there is none.
 * @param {string} root
 */
export function readLease(root) {
  const file = leasePath(root);
  if (!existsSync(file)) return null;
  let lease;
  try {
    lease = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new ScopeLeashError(
      `The active permit file is not valid JSON: ${path.relative(root, file)} (${error.message})`,
      { code: 'STATE_CORRUPT', hint: 'Close it with: scopeleash close --abandon --note "corrupt state"' },
    );
  }
  if (!lease || lease.schemaVersion !== SCHEMA_VERSION || !Array.isArray(lease.allow) || typeof lease.baselineTree !== 'string') {
    throw new ScopeLeashError('The active permit file has an unsupported shape or version.', {
      code: 'STATE_CORRUPT',
      hint: 'Close it with: scopeleash close --abandon --note "unsupported state"',
    });
  }
  return lease;
}

function requireLease(root) {
  const lease = readLease(root);
  if (!lease) throw noActivePermit();
  return lease;
}

function writeLease(root, lease) {
  ensureStateDirectory(root);
  const file = leasePath(root);
  const temp = `${file}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
  writeFileSync(temp, `${JSON.stringify(lease, null, 2)}\n`, 'utf8');
  renameSync(temp, file);
}

function appendLedger(root, record) {
  ensureStateDirectory(root);
  appendFileSync(ledgerPath(root), `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`, 'utf8');
}

/** Read all ledger records (oldest first). Useful for audits and demos. */
export function readLedger(root) {
  const file = ledgerPath(root);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

function validateBudgetValue(key, value) {
  if (!BUDGET_KEYS.includes(key)) {
    throw usageError(`Unknown budget "${key}".`, `Valid budgets: ${BUDGET_KEYS.join(', ')}`);
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    throw usageError(`--${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)} must be a non-negative integer.`);
  }
  if (value > 1_000_000_000) {
    throw usageError(`Budget ${key} is unreasonably large (maximum 1000000000).`);
  }
  return value;
}

function buildBudget(input = {}) {
  const budget = { ...DEFAULT_BUDGETS };
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    budget[key] = validateBudgetValue(key, value);
  }
  return budget;
}

function preparePattern(input, root, flagName) {
  let normalized;
  try {
    normalized = normalizePattern(input);
  } catch (error) {
    throw usageError(`${flagName}: ${error.message}`);
  }
  if (!hasGlobMagic(normalized)) {
    try {
      const candidate = path.join(root, normalized);
      if (statSync(candidate).isDirectory()) normalized = `${normalized.replace(/\/+$/, '')}/**`;
    } catch {
      // Pattern may name a file or a directory that does not exist yet.
    }
  }
  return normalized;
}

function normalizePatterns(inputs, root, flagName) {
  if (inputs === undefined) return [];
  if (!Array.isArray(inputs)) throw usageError(`${flagName} must be provided one or more times.`);
  const result = [];
  for (const input of inputs) {
    if (typeof input !== 'string' || input.trim() === '') {
      throw usageError(`${flagName} needs a non-empty repository-relative path or glob.`);
    }
    const pattern = preparePattern(input, root, flagName);
    if (!result.includes(pattern)) result.push(pattern);
  }
  return result;
}

function newPermitId() {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  return `sl-${stamp}-${randomUUID().slice(0, 6)}`;
}

/**
 * Open a change permit. Captures the current worktree as the baseline BEFORE
 * any new edits; pre-existing uncommitted work is part of that baseline.
 *
 * @param {{
 *   cwd?: string,
 *   root?: string,
 *   intent: string,
 *   allow: string[],
 *   forbid?: string[],
 *   budgets?: Partial<typeof DEFAULT_BUDGETS>
 * }} options
 */
export function startPermit(options) {
  const root = requireRoot(options);
  if (typeof options.intent !== 'string' || options.intent.trim() === '') {
    throw usageError('A permit needs an intent.', 'Example: scopeleash start "Fix divide by zero" --allow src/divide.js');
  }
  if (!Array.isArray(options.allow) || options.allow.length === 0) {
    throw usageError('A permit needs at least one --allow path or glob.', 'Example: --allow "src/**" --allow "test/**"');
  }
  const existing = readLease(root);
  if (existing) {
    throw new ScopeLeashError(
      `A permit is already active (${existing.id}: "${existing.intent}").`,
      {
        code: 'ACTIVE_PERMIT',
        hint: 'Finish it with `scopeleash close`, or record an abandonment with `scopeleash close --abandon --note "<why>"`.',
      },
    );
  }
  const allow = normalizePatterns(options.allow, root, '--allow');
  const forbid = normalizePatterns(options.forbid ?? [], root, '--forbid');
  for (const pattern of allow) {
    if (pattern === '.scopeleash/**' || pattern === '.scopeleash') {
      throw usageError('--allow cannot include .scopeleash', 'ScopeLeash state is always off limits.');
    }
  }
  const budget = buildBudget(options.budgets ?? {});
  const baselineTree = snapshotTree(root);
  const metadata = gitMetadata(root);
  const createdAt = new Date().toISOString();
  const lease = {
    schemaVersion: SCHEMA_VERSION,
    toolVersion: TOOL_VERSION,
    id: newPermitId(),
    intent: options.intent.trim(),
    createdAt,
    baselineTree,
    baselineHead: metadata.head,
    baselineBranch: metadata.branch,
    baselineDirtyCount: metadata.dirtyCount,
    allow,
    forbid,
    budget,
    amendments: [],
  };
  writeLease(root, lease);
  appendLedger(root, {
    event: 'permit.started',
    permitId: lease.id,
    intent: lease.intent,
    allow,
    forbid,
    budget,
    baselineTree,
  });
  return lease;
}

/**
 * Expand an active permit: add allow rules or raise budgets. Never narrows,
 * never removes a forbid rule, and always requires a written reason.
 *
 * @param {{
 *   root?: string,
 *   cwd?: string,
 *   reason: string,
 *   allow?: string[],
 *   budgets?: Partial<typeof DEFAULT_BUDGETS>
 * }} options
 * @returns {{ permit: any, amendment: any }}
 */
export function widenPermit(options) {
  const root = requireRoot(options);
  const lease = requireLease(root);
  const reason = typeof options.reason === 'string' ? options.reason.trim() : '';
  if (!reason) {
    throw usageError('Widening a permit requires --reason "<why this is needed>".', 'The reason is recorded in the ledger review trail.');
  }
  const newAllow = normalizePatterns(options.allow ?? [], root, '--allow');
  const addedAllow = newAllow.filter((pattern) => !lease.allow.includes(pattern));
  const raised = {};
  for (const [key, value] of Object.entries(options.budgets ?? {})) {
    if (value === undefined) continue;
    const next = validateBudgetValue(key, value);
    if (next < lease.budget[key]) {
      throw usageError(
        `--${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)} ${next} is below the current limit ${lease.budget[key]}.`,
        'Widening may only raise a budget. Close this permit and start a new one to tighten the contract.',
      );
    }
    if (next > lease.budget[key]) raised[key] = { from: lease.budget[key], to: next };
  }
  if (addedAllow.length === 0 && Object.keys(raised).length === 0) {
    throw usageError('Nothing to widen: all given --allow rules and budgets already match the permit.');
  }
  const amendment = {
    at: new Date().toISOString(),
    reason,
    addedAllow,
    raised,
  };
  lease.amendments = [...(lease.amendments ?? []), amendment];
  if (addedAllow.length > 0) lease.allow = [...lease.allow, ...addedAllow];
  for (const [key, change] of Object.entries(raised)) lease.budget[key] = change.to;
  writeLease(root, lease);
  appendLedger(root, {
    event: 'permit.widened',
    permitId: lease.id,
    reason,
    addedAllow,
    raised,
  });
  return { permit: lease, amendment };
}

/**
 * Evaluate the current worktree against the active permit.
 *
 * @param {{ root?: string, cwd?: string }} [options]
 */
export function checkPermit(options = {}) {
  const root = requireRoot(options);
  const lease = requireLease(root);
  const currentTree = snapshotTree(root);
  const rawChanges = diffTrees(root, lease.baselineTree, currentTree);
  const dependencies = collectNewDependencies(root, lease.baselineTree, currentTree, rawChanges);
  return buildReport(lease, rawChanges, dependencies);
}

function violation(role, filePath, verdict, extra = {}) {
  return {
    role,
    path: filePath,
    reason: verdict.forbidden ? 'forbidden' : 'outside-allow',
    rule: verdict.rule,
    ...extra,
  };
}

/**
 * Build a deterministic verdict from a diff and dependency scan. Exported for
 * focused unit tests; `checkPermit` is the normal entry point.
 *
 * @param {any} lease
 * @param {Array<any>} rawChanges
 * @param {{ items: Array<any>, issues: string[] }} dependencies
 */
export function buildReport(lease, rawChanges, dependencies) {
  const scopeViolations = [];
  const changes = rawChanges.map((change) => {
    let inScope;
    if (change.oldPath) {
      const oldVerdict = checkPath(change.oldPath, lease);
      const newVerdict = checkPath(change.path, lease);
      if (!oldVerdict.allowed) {
        scopeViolations.push(
          violation('rename-source', change.oldPath, oldVerdict, {
            relatedPath: change.path,
            oldPath: change.oldPath,
          }),
        );
      }
      if (!newVerdict.allowed) {
        scopeViolations.push(
          violation('rename-destination', change.path, newVerdict, {
            oldPath: change.oldPath,
          }),
        );
      }
      inScope = oldVerdict.allowed && newVerdict.allowed;
    } else {
      const verdict = checkPath(change.path, lease);
      if (!verdict.allowed) {
        scopeViolations.push(violation('changed', change.path, verdict));
      }
      inScope = verdict.allowed;
    }
    return { ...change, inScope };
  });

  const stats = {
    files: changes.length,
    added: changes.reduce((sum, change) => sum + (change.added ?? 0), 0),
    deleted: changes.reduce((sum, change) => sum + (change.deleted ?? 0), 0),
    newFiles: changes.filter((change) => change.status === 'added').length,
    deletedFiles: changes.filter((change) => change.status === 'deleted').length,
    newDependencies: dependencies.items.length,
    binaryFiles: changes.filter((change) => change.binary).length,
  };

  const budgetViolations = [];
  for (const key of BUDGET_KEYS) {
    const limit = lease.budget[key];
    const actual = stats[STAT_FOR_BUDGET[key]];
    if (actual > limit) {
      budgetViolations.push({
        metric: key,
        label: BUDGET_LABELS[key],
        actual,
        limit,
        over: actual - limit,
      });
    }
  }

  const verdict =
    scopeViolations.length === 0 && budgetViolations.length === 0 && dependencies.issues.length === 0
      ? 'pass'
      : 'fail';

  return {
    schemaVersion: SCHEMA_VERSION,
    verdict,
    generatedAt: new Date().toISOString(),
    permit: {
      id: lease.id,
      intent: lease.intent,
      createdAt: lease.createdAt,
      allow: [...lease.allow],
      forbid: [...lease.forbid],
      budget: { ...lease.budget },
      amendmentCount: (lease.amendments ?? []).length,
    },
    baselineTree: lease.baselineTree,
    changes,
    stats,
    newDependencies: dependencies.items,
    scopeViolations,
    budgetViolations,
    unverified: dependencies.issues,
  };
}

/**
 * Finish the active permit. A failing permit stays active unless `abandon` is
 * set, in which case a mandatory note is recorded in the ledger.
 *
 * @param {{ root?: string, cwd?: string, abandon?: boolean, note?: string }} options
 */
export function closePermit(options = {}) {
  const root = requireRoot(options);
  const abandon = Boolean(options.abandon);
  const note = typeof options.note === 'string' ? options.note.trim() : '';
  if (abandon && !note) {
    throw usageError('Abandoning a permit requires --note "<why>".', 'The note is recorded in the ledger.');
  }
  let lease;
  try {
    lease = requireLease(root);
  } catch (error) {
    // An explicit abandonment is the recovery path for a permit that can no
    // longer be parsed (for example, after a crash or manual edit). Without
    // this, the hint printed by readLease would point at a command that fails.
    if (abandon && error instanceof ScopeLeashError && error.code === 'STATE_CORRUPT') {
      try {
        unlinkSync(leasePath(root));
      } catch (removeError) {
        throw new ScopeLeashError(`Could not remove the corrupt permit file: ${removeError.message}`, {
          code: 'STATE_WRITE_FAILED',
        });
      }
      appendLedger(root, {
        event: 'permit.recovered',
        permitId: null,
        intent: null,
        verdict: 'unverified',
        abandoned: true,
        recovered: true,
        error: error.message,
        note,
      });
      return { closed: true, abandoned: true, recovered: true, report: null, error: error.message };
    }
    throw error;
  }
  const report = checkPermit({ root });
  if (report.verdict !== 'pass' && !abandon) {
    return { closed: false, report };
  }
  appendLedger(root, {
    event: 'permit.closed',
    permitId: lease.id,
    intent: lease.intent,
    verdict: report.verdict,
    abandoned: abandon,
    note: note || null,
    stats: report.stats,
    changes: report.changes,
    amendments: lease.amendments ?? [],
  });
  try {
    unlinkSync(leasePath(root));
  } catch (error) {
    throw new ScopeLeashError(`Could not remove the active permit: ${error.message}`, {
      code: 'STATE_WRITE_FAILED',
    });
  }
  return { closed: true, abandoned: abandon, report };
}

/**
 * Read-only summary of the active permit.
 * @param {{ root?: string, cwd?: string }} [options]
 */
export function permitStatus(options = {}) {
  const root = requireRoot(options);
  return requireLease(root);
}
