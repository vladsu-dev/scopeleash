/**
 * ScopeLeash for DeepSeek Harness.
 *
 * This host plugin never creates, widens, or closes a permit. It lets an agent
 * see the permit and verify its own work. Changing the contract stays a human
 * action in the terminal. Status is a pure read; check runs the same local
 * Git-backed verification as `scopeleash check`, which may refresh a temporary
 * index under `.scopeleash/` and write loose objects to Git's object database.
 * No network.
 */
import { checkPermit, permitStatus } from './src/lease.js';
import { ScopeLeashError } from './src/errors.js';
import { formatReport, formatStatus } from './src/report.js';

export const name = 'scopeleash';
export const inject = ['tools', 'workingDirectory'];

const ACTIONS = ['status', 'check'];

function renderError(action, error) {
  if (!(error instanceof ScopeLeashError)) throw error;
  const lines = [`ScopeLeash ${action}: NO VERDICT`, '', error.message];
  if (error.hint) lines.push(`Hint: ${error.hint}`);
  if (error.code === 'NO_ACTIVE_PERMIT') {
    lines.push(
      '',
      'The ScopeLeash tool cannot create a permit. Ask the user to open one in their terminal; do not invent a contract or bypass the workflow.',
    );
  }
  return lines.join('\n');
}

/**
 * Build the tool definition. Exported for tests; `apply` registers it.
 * @param {(exec: any) => Promise<string>} resolveCwd
 */
export function createScopeLeashTool(resolveCwd) {
  return {
    name: 'scopeleash',
    description: [
      'Read-only window into the ScopeLeash permit recorded for this repository. The permit is the contract the user asked you to work within.',
      'Use action="status" before editing to see the agreed intent, allowed/forbidden paths, amendment history, and budgets.',
      'Use action="check" after editing (and before claiming completion) to verify that the Git diff since the permit baseline is inside the contract. A FAIL means real scope or budget violations: fix the code, or report the findings and ask the user how to proceed. Never try to widen, close, or bypass the permit yourself; ask the user to run `scopeleash widen` or `scopeleash close` in the repository root.',
      'The tool verifies tracked plus untracked changes relative to the permit baseline, not your description of them.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ACTIONS,
          description: '"status" shows the active permit; "check" verifies the current working tree against it.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render(_args, value) {
        return [{ type: 'text', text: typeof value === 'string' ? value : String(value ?? '') }];
      },
    },
    async execute(args, exec) {
      const action = args?.action;
      if (!ACTIONS.includes(action)) {
        return `ScopeLeash: unknown action "${String(action)}". Use "status" or "check".`;
      }
      try {
        const cwd = await resolveCwd(exec);
        if (action === 'status') {
          const lease = permitStatus({ cwd });
          const text = formatStatus(lease);
          const dirty =
            lease.baselineDirtyCount > 0
              ? `\nNote: the baseline already contained ${lease.baselineDirtyCount} uncommitted file change(s); they are not part of the permit diff.`
              : '';
          return `${text}${dirty}\n\nThis tool cannot widen or close the permit. Ask the user to run \`scopeleash widen\` or \`scopeleash close\` in the repository root.`;
        }
        const report = checkPermit({ cwd });
        const header = `ScopeLeash check: ${report.verdict.toUpperCase()}`;
        const footer =
          report.verdict === 'pass'
            ? '\n\nVerification passed. The user still closes the permit after reviewing the diff.'
            : '\n\nDo not claim the task is complete. Fix the flagged changes, or report them and ask the user to widen or close the permit.';
        return `${header}\n\n${formatReport(report)}${footer}`;
      } catch (error) {
        return renderError(action, error);
      }
    },
  };
}

/** Cordis plugin entry. */
export function apply(ctx) {
  const resolveCwd = async (exec) => {
    if (!exec?.agent) {
      throw new Error('ScopeLeash needs an owning agent session to locate the repository.');
    }
    return ctx.workingDirectory.ensure(exec.agent, exec.signal);
  };
  ctx.effect(() => ctx.tools.register(createScopeLeashTool(resolveCwd)));
}
