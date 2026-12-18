/**
 * A user-facing failure. Exit code 2 means ScopeLeash could not reach a
 * verdict (usage, environment, or state problem); exit code 1 is reserved for
 * a real contract violation reported by `check` / `close`.
 */
export class ScopeLeashError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string, exitCode?: number, hint?: string }} [options]
   */
  constructor(message, options = {}) {
    super(message);
    this.name = 'ScopeLeashError';
    this.code = options.code ?? 'ERROR';
    this.exitCode = options.exitCode ?? 2;
    this.hint = options.hint ?? null;
  }
}

export function usageError(message, hint) {
  return new ScopeLeashError(message, { code: 'USAGE', hint });
}

export function noActivePermit() {
  return new ScopeLeashError('No active permit in this repository.', {
    code: 'NO_ACTIVE_PERMIT',
    hint: 'Create one first: scopeleash start "<intent>" --allow <path-or-glob>',
  });
}
