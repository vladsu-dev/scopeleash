import { BUDGET_KEYS } from './lease.js';

const CODES = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
};

function paint(enabled, text, ...codes) {
  if (!enabled) return text;
  return `${codes.map((code) => CODES[code]).join('')}${text}${CODES.reset}`;
}

function utc(iso) {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

function shortTree(tree) {
  return tree.slice(0, 10);
}

function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

function statusLabel(change) {
  switch (change.status) {
    case 'modified':
      return 'modified';
    case 'added':
      return 'added';
    case 'deleted':
      return 'deleted';
    case 'renamed':
      return 'renamed';
    case 'typechange':
      return 'type chg';
    default:
      return change.status;
  }
}

/** Human-readable confirmation after `start`. */
export function formatStart(lease, { color = false } = {}) {
  const lines = [];
  lines.push(`${paint(color, 'ScopeLeash', 'bold', 'cyan')}  ${paint(color, `permit ${lease.id}`, 'dim')}  ${paint(color, 'ACTIVE', 'green', 'bold')}`);
  lines.push(`${paint(color, 'Intent', 'dim')}      ${lease.intent}`);
  lines.push(`${paint(color, 'Allowed', 'dim')}     ${lease.allow.join('\n            ')}`);
  lines.push(`${paint(color, 'Forbidden', 'dim')}   ${lease.forbid.length > 0 ? lease.forbid.join('\n            ') : paint(color, '(none — only the allow rules apply)', 'dim')}`);
  const b = lease.budget;
  lines.push(
    `${paint(color, 'Budgets', 'dim')}     ${b.maxFiles} files  ·  +${b.maxAdded} / -${b.maxDeleted} lines  ·  ${b.maxNewFiles} new files  ·  ${b.maxNewDeps} new deps`,
  );
  const dirty =
    lease.baselineDirtyCount > 0
      ? `  (${plural(lease.baselineDirtyCount, 'pre-existing change')} included in the baseline)`
      : '';
  lines.push(`${paint(color, 'Baseline', 'dim')}    ${shortTree(lease.baselineTree)}  ${utc(lease.createdAt)}${dirty}`);
  lines.push('');
  lines.push(`Work now. Then run ${paint(color, 'scopeleash check', 'bold')} for a verdict, or ${paint(color, 'scopeleash close', 'bold')} when done.`);
  return lines.join('\n');
}

/** Human-readable receipt after `check`. */
export function formatReport(report, { color = false, footer = null } = {}) {
  const lines = [];
  const pass = report.verdict === 'pass';
  lines.push(`${paint(color, 'ScopeLeash', 'bold', 'cyan')}  ${paint(color, report.permit.id, 'dim')}  ${paint(color, pass ? 'PASS' : 'FAIL', 'bold', pass ? 'green' : 'red')}`);
  lines.push(`Intent: ${report.permit.intent}`);
  lines.push('');

  if (report.changes.length === 0) {
    lines.push(paint(color, 'No files changed since the baseline.', 'dim'));
  } else {
    for (const change of report.changes) {
      const mark = change.inScope ? paint(color, '✓', 'green') : paint(color, '✗', 'red');
      const label = change.oldPath ? `${change.oldPath} -> ${change.path}` : change.path;
      const counts = change.binary ? 'binary' : `+${change.added ?? 0} -${change.deleted ?? 0}`;
      lines.push(`  ${mark} ${statusLabel(change).padEnd(9)} ${String(counts).padStart(11)}  ${label}`);
    }
  }
  lines.push('');

  const s = report.stats;
  const summary = [
    plural(s.files, 'file') + ' changed',
    `+${s.added} / -${s.deleted} lines`,
    plural(s.newFiles, 'new file'),
    plural(s.newDependencies, 'new dep', 'new deps'),
  ];
  if (s.binaryFiles > 0) summary.push(plural(s.binaryFiles, 'binary file'));
  lines.push(paint(color, summary.join('  ·  '), 'dim'));

  if (report.newDependencies.length > 0) {
    lines.push('');
    lines.push(paint(color, 'NEW DEPENDENCIES', 'bold'));
    for (const dep of report.newDependencies) {
      lines.push(`  • ${dep.name}${dep.spec}  (${dep.section})  via ${dep.manifest}`);
    }
  }

  if (report.scopeViolations.length > 0) {
    lines.push('');
    lines.push(paint(color, `SCOPE LEAKS (${report.scopeViolations.length})`, 'red', 'bold'));
    for (const v of report.scopeViolations) {
      let where;
      if (v.role === 'rename-source') where = `${v.path} (renamed to ${v.relatedPath}; source)`;
      else if (v.role === 'rename-destination') where = `${v.oldPath} -> ${v.path} (destination)`;
      else where = v.path;
      let why;
      if (v.reason === 'forbidden') why = `matches the forbidden rule "${v.rule}"`;
      else why = 'no --allow rule covers this path';
      lines.push(`  ${paint(color, '✗', 'red')} ${where} — ${why}`);
    }
  }

  if (report.budgetViolations.length > 0) {
    lines.push('');
    lines.push(paint(color, `BUDGET EXCEEDED (${report.budgetViolations.length})`, 'red', 'bold'));
    for (const b of report.budgetViolations) {
      let detail = '';
      if (b.metric === 'maxNewDeps' && report.newDependencies.length > 0) {
        detail = ` (${report.newDependencies.map((d) => `${d.name}${d.spec}`).join(', ')})`;
      }
      lines.push(`  ${paint(color, '✗', 'red')} ${b.label}: ${b.actual} > ${b.limit}${detail}`);
    }
  }

  if (report.unverified.length > 0) {
    lines.push('');
    lines.push(paint(color, `CANNOT VERIFY (${report.unverified.length})`, 'yellow', 'bold'));
    for (const issue of report.unverified) {
      lines.push(`  ${paint(color, '!', 'yellow')} ${issue}`);
    }
  }

  if (pass) {
    lines.push('');
    lines.push(paint(color, 'Verdict: PASS — every change is inside the permit.', 'green', 'bold'));
  } else {
    const leaks = report.scopeViolations.length;
    const over = report.budgetViolations.length;
    const unverified = report.unverified.length;
    const counts = [
      leaks > 0 ? plural(leaks, 'scope leak') : null,
      over > 0 ? plural(over, 'budget breach', 'budget breaches') : null,
      unverified > 0 ? plural(unverified, 'unverified item') : null,
    ].filter(Boolean);
    lines.push('');
    lines.push(paint(color, `Verdict: FAIL — ${counts.join(', ')}.`, 'red', 'bold'));
    lines.push(paint(color, '  Widen the permit with a recorded reason, or revert the flagged changes:', 'dim'));
    lines.push(paint(color, '  scopeleash widen --reason "<why>" --allow "<path>"', 'dim'));
  }
  if (report.permit.amendmentCount > 0) {
    lines.push(paint(color, `  ${plural(report.permit.amendmentCount, 'amendment')} on record (see scopeleash status).`, 'yellow'));
  }
  if (footer) {
    lines.push('');
    lines.push(footer);
  }
  return lines.join('\n');
}

/** Human-readable confirmation after `widen`. */
export function formatWiden(amendment, { color = false } = {}) {
  const lines = [];
  lines.push(paint(color, 'Permit widened', 'yellow', 'bold'));
  lines.push(`Reason: ${amendment.reason}`);
  for (const pattern of amendment.addedAllow) lines.push(`  + allow  ${pattern}`);
  for (const [key, change] of Object.entries(amendment.raised)) {
    lines.push(`  + ${key}  ${change.from} -> ${change.to}`);
  }
  lines.push(paint(color, 'Recorded in .scopeleash/ledger.jsonl.', 'dim'));
  return lines.join('\n');
}

/** Human-readable summary for `status`. */
export function formatStatus(lease, { color = false } = {}) {
  const lines = [formatStart(lease, { color })];
  if ((lease.amendments ?? []).length > 0) {
    lines.push('');
    lines.push(paint(color, `AMENDMENTS (${lease.amendments.length})`, 'yellow', 'bold'));
    lease.amendments.forEach((amendment, index) => {
      lines.push(`  ${index + 1}. ${utc(amendment.at)} — "${amendment.reason}"`);
      if (amendment.addedAllow.length > 0) lines.push(`     + allow ${amendment.addedAllow.join(', ')}`);
      for (const [key, change] of Object.entries(amendment.raised)) {
        lines.push(`     + ${key} ${change.from} -> ${change.to}`);
      }
    });
  }
  return lines.join('\n');
}

/** JSON summary for `status --json`. */
export function statusSummary(lease) {
  return {
    active: true,
    id: lease.id,
    intent: lease.intent,
    createdAt: lease.createdAt,
    allow: lease.allow,
    forbid: lease.forbid,
    budget: lease.budget,
    baselineTree: lease.baselineTree,
    baselineDirtyCount: lease.baselineDirtyCount,
    amendments: lease.amendments,
  };
}

/** Labels for budget flags, shared by CLI help. */
export const BUDGET_FLAG_NAMES = BUDGET_KEYS.map((key) => `--${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`);
