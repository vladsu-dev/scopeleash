import { readFileSync } from 'node:fs';

import { ScopeLeashError, usageError } from './errors.js';
import {
  BUDGET_KEYS,
  checkPermit,
  closePermit,
  DEFAULT_BUDGETS,
  permitStatus,
  startPermit,
  widenPermit,
} from './lease.js';
import {
  formatReport,
  formatStart,
  formatStatus,
  formatWiden,
  statusSummary,
} from './report.js';

function packageVersion() {
  try {
    const meta = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return meta.version;
  } catch {
    return '0.0.0';
  }
}

function flagForBudget(key) {
  return `--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}

export function helpText(version = packageVersion()) {
  return `ScopeLeash ${version} — a scope permit for AI coding agents.

Usage
  scopeleash start "<intent>" --allow <path-or-glob> [--allow ...] [options]
  scopeleash check [--json]
  scopeleash widen --reason "<why>" [--allow <glob>] [--max-... <n>]
  scopeleash close [--note "<text>"] [--abandon]
  scopeleash status [--json]

Commands
  start    Open a permit and snapshot the current worktree as the baseline.
  check    Compare the worktree with the baseline; print a PASS/FAIL receipt.
  widen    Expand the active permit (add allow rules or raise budgets) with a reason.
  close    Run the final check and archive the permit. A failing permit stays
           active unless you pass --abandon (which requires --note).
  status   Show the active permit, its contract, and every amendment.

Start options
  --allow <glob>        Repeatable. Files the change may touch. An existing
                        directory at start, or a trailing "/", means "<dir>/**".
  --forbid <glob>       Repeatable. Forbid rules always beat allow rules.
  --intent <text>       Alternative to the positional intent.
  --max-files <n>       Changed files (default ${DEFAULT_BUDGETS.maxFiles}).
  --max-added <n>       Added diff lines (default ${DEFAULT_BUDGETS.maxAdded}).
  --max-deleted <n>     Deleted diff lines (default ${DEFAULT_BUDGETS.maxDeleted}).
  --max-new-files <n>   Newly added files (default ${DEFAULT_BUDGETS.maxNewFiles}).
  --max-new-deps <n>    New direct deps in package.json or requirements*.txt (default ${DEFAULT_BUDGETS.maxNewDeps}).

Widen options
  --reason <text>       Required. Recorded in the permit and the ledger.
  --allow <glob>        Add another allowed path or glob.
  --max-... <n>         Raise one of the five budgets. Widening never lowers a
                        budget and never removes a forbid rule.

Close options
  --note <text>         Optional closing note; required with --abandon.
  --abandon             Close even when the verdict is FAIL. Ledger records it.

Global
  --json                Machine-readable output. Errors remain on stderr.
  --color               Force ANSI color in human output (NO_COLOR disables).
  -h, --help            Show this help.
  --version             Print the version.

Path rules
  Globs are repository-relative. Supported: *  **  ?  [abc]  [!abc].
  "*" does not cross "/"; "**/" also matches zero directories. Forbid beats
  allow. .scopeleash state is always excluded and state files are never part
  of the diff. No lockfile-only or transitive dependency is counted as new.

Exit codes
  0  success, PASS, or a recorded abandonment
  1  scope leak, budget breach, or unverifiable dependency manifest (FAIL)
  2  usage, Git, environment, or state error (no verdict)
`;
}

/**
 * Parse long flags. Repeatable flags accumulate; booleans take no value.
 * @param {string[]} argv
 * @param {{ booleans?: string[], singles?: string[], multis?: string[] }} spec
 */
function parseFlags(argv, spec = {}) {
  const booleans = new Set(['json', 'color', 'help', ...(spec.booleans ?? [])]);
  const singles = new Set(spec.singles ?? []);
  const multis = new Set(spec.multis ?? []);
  if (spec.budgets) {
    for (const key of BUDGET_KEYS) singles.add(flagForBudget(key).slice(2));
  }
  const options = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      options._.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h') {
      options.help = true;
      continue;
    }
    if (!arg.startsWith('-') || arg === '-') {
      options._.push(arg);
      continue;
    }
    if (!arg.startsWith('--')) {
      throw usageError(`Unknown option "${arg}".`, 'Run scopeleash --help for usage.');
    }
    const equals = arg.indexOf('=');
    const name = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
    const inline = equals === -1 ? undefined : arg.slice(equals + 1);
    if (booleans.has(name)) {
      if (inline !== undefined) throw usageError(`--${name} does not take a value.`);
      options[name] = true;
      continue;
    }
    if (singles.has(name) || multis.has(name)) {
      let value = inline;
      if (value === undefined) {
        i += 1;
        value = argv[i];
      }
      if (value === undefined || (value === '' && !multis.has(name))) {
        throw usageError(`--${name} needs a value.`);
      }
      if (multis.has(name)) {
        if (!Array.isArray(options[name])) options[name] = [];
        options[name].push(value);
      } else {
        if (options[name] !== undefined) throw usageError(`--${name} was given more than once.`);
        options[name] = value;
      }
      continue;
    }
    throw usageError(`Unknown option "--${name}".`, 'Run scopeleash --help for usage.');
  }
  return options;
}

function parseBudgetInput(options) {
  const budgets = {};
  for (const key of BUDGET_KEYS) {
    const name = flagForBudget(key).slice(2);
    if (options[name] === undefined) continue;
    const raw = String(options[name]).trim();
    if (!/^\d+$/.test(raw)) {
      throw usageError(`${flagForBudget(key)} must be a non-negative integer, got "${options[name]}".`);
    }
    budgets[key] = Number(raw);
  }
  return budgets;
}

function rejectPositionals(options, command) {
  if (options._.length > 0) {
    throw usageError(`Unexpected argument for "${command}": ${options._.join(' ')}`, 'Run scopeleash --help for usage.');
  }
}

function useColor(options) {
  if (options.color) return true;
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== '') return false;
  if (process.env.TERM === 'dumb') return false;
  return Boolean(process.stdout.isTTY);
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Run the CLI. Returns a process exit code. All output goes to stdout/stderr,
 * which keeps the command easy to test and to spawn from DSH or an editor.
 *
 * @param {string[]} argv
 * @returns {number}
 */
export function runCli(argv) {
  try {
    const command = argv[0];
    if (!command || command === 'help' || command === '--help' || command === '-h') {
      process.stdout.write(helpText());
      return 0;
    }
    if (command === '--version' || command === 'version') {
      process.stdout.write(`${packageVersion()}\n`);
      return 0;
    }
    const rest = argv.slice(1);
    switch (command) {
      case 'start': {
        const options = parseFlags(rest, {
          singles: ['intent'],
          multis: ['allow', 'forbid'],
          budgets: true,
        });
        if (options.help) {
          process.stdout.write(helpText());
          return 0;
        }
        if (options.intent !== undefined && options._.length > 0) {
          throw usageError('Give the intent once: either positionally or with --intent.');
        }
        const intent = options.intent !== undefined ? options.intent : options._.join(' ');
        const lease = startPermit({
          intent,
          allow: options.allow ?? [],
          forbid: options.forbid ?? [],
          budgets: parseBudgetInput(options),
        });
        if (options.json) printJson(lease);
        else process.stdout.write(`${formatStart(lease, { color: useColor(options) })}\n`);
        return 0;
      }
      case 'check': {
        const options = parseFlags(rest);
        if (options.help) {
          process.stdout.write(helpText());
          return 0;
        }
        rejectPositionals(options, 'check');
        const report = checkPermit();
        if (options.json) printJson(report);
        else process.stdout.write(`${formatReport(report, { color: useColor(options) })}\n`);
        return report.verdict === 'pass' ? 0 : 1;
      }
      case 'widen': {
        const options = parseFlags(rest, {
          singles: ['reason'],
          multis: ['allow'],
          budgets: true,
        });
        if (options.help) {
          process.stdout.write(helpText());
          return 0;
        }
        rejectPositionals(options, 'widen');
        const { permit, amendment } = widenPermit({
          reason: options.reason ?? '',
          allow: options.allow ?? [],
          budgets: parseBudgetInput(options),
        });
        if (options.json) printJson({ permit: statusSummary(permit), amendment });
        else process.stdout.write(`${formatWiden(amendment, { color: useColor(options) })}\n`);
        return 0;
      }
      case 'close': {
        const options = parseFlags(rest, {
          booleans: ['abandon'],
          singles: ['note'],
        });
        if (options.help) {
          process.stdout.write(helpText());
          return 0;
        }
        rejectPositionals(options, 'close');
        const result = closePermit({ abandon: options.abandon === true, note: options.note ?? '' });
        if (options.json) printJson(result);
        else if (result.recovered) {
          process.stdout.write(
            `The active permit could not be verified: ${result.error}\n` +
              'Permit closed as ABANDONED (unverified) — the recovery is recorded in .scopeleash/ledger.jsonl.\n' +
              'Start a fresh permit with: scopeleash start "<intent>" --allow <path-or-glob>\n',
          );
        } else {
          const color = useColor(options);
          let footer;
          if (result.closed) {
            footer = result.abandoned === true
              ? 'Permit closed as ABANDONED — the receipt is recorded in .scopeleash/ledger.jsonl.'
              : 'Permit closed — receipt recorded in .scopeleash/ledger.jsonl.';
          } else {
            footer = 'Permit remains ACTIVE. Fix the flagged items, or record an abandonment:\n  scopeleash close --abandon --note "<why>"';
          }
          process.stdout.write(`${formatReport(result.report, { color, footer })}\n`);
        }
        return result.closed ? 0 : 1;
      }
      case 'status': {
        const options = parseFlags(rest);
        if (options.help) {
          process.stdout.write(helpText());
          return 0;
        }
        rejectPositionals(options, 'status');
        const lease = permitStatus();
        if (options.json) printJson(statusSummary(lease));
        else process.stdout.write(`${formatStatus(lease, { color: useColor(options) })}\n`);
        return 0;
      }
      default:
        throw usageError(`Unknown command "${command}".`, 'Run scopeleash --help for usage.');
    }
  } catch (error) {
    if (error instanceof ScopeLeashError) {
      process.stderr.write(`scopeleash: ${error.message}\n`);
      if (error.hint) process.stderr.write(`  ${error.hint}\n`);
      return error.exitCode;
    }
    process.stderr.write(`scopeleash: unexpected error: ${error?.message ?? String(error)}\n`);
    if (process.env.SCOPELEASH_DEBUG && error?.stack) process.stderr.write(`${error.stack}\n`);
    return 2;
  }
}
