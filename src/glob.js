/**
 * Repository-relative glob matching for scope rules.
 *
 * Supported syntax:
 *   *      any run of characters except "/"
 *   **     any run of characters including "/"; a double-star followed by a
 *          slash also matches zero directories
 *   ?      one character except "/"
 *   [abc]  character class, [!abc] or [^abc] negates
 * Everything else is literal. Matching is anchored to the repository root.
 */

const GLOB_MAGIC = /[*?[\]]/;

/**
 * Validate and normalize a user-supplied scope pattern.
 * Backslashes become "/", a leading "./" or "/" is stripped, and a trailing
 * "/" means "everything below this directory".
 *
 * @param {string} input
 * @returns {string}
 */
export function normalizePattern(input) {
  if (typeof input !== 'string') throw new TypeError('pattern must be a string');
  let pattern = input.trim().replace(/\\/g, '/');
  if (/^[A-Za-z]:\//.test(pattern) || pattern.startsWith('/')) {
    throw new Error(`scope pattern must be repository-relative: "${input}"`);
  }
  while (pattern.startsWith('./')) pattern = pattern.slice(2);
  pattern = pattern.replace(/\/{2,}/g, '/');
  if (pattern === '' || pattern === '.' || pattern === './') {
    throw new Error('scope pattern must not be empty or the repository root');
  }
  const segments = pattern.split('/');
  if (segments.some((segment) => segment === '..')) {
    throw new Error(`scope pattern must stay inside the repository: "${input}"`);
  }
  if (/^[A-Za-z]:\//.test(pattern)) {
    throw new Error(`scope pattern must be repository-relative: "${input}"`);
  }
  if (pattern.endsWith('/')) pattern += '**';
  return pattern;
}

/**
 * Normalize a repository-relative POSIX path without leading "./".
 * Git always reports paths with "/" separators. A backslash is a literal
 * character in a POSIX filename, not a separator, so it must be preserved:
 * turning "src\escape.js" into "src/escape.js" would let a root file match
 * a "src/**" rule. Pattern strings are normalized separately.
 * @param {string} path
 */
export function normalizePath(path) {
  let out = String(path);
  while (out.startsWith('./')) out = out.slice(2);
  return out.replace(/^\/+/, '');
}

/** @param {string} pattern */
export function hasGlobMagic(pattern) {
  return GLOB_MAGIC.test(pattern);
}

/**
 * Compile a normalized glob pattern into an anchored RegExp.
 * @param {string} pattern
 * @returns {RegExp}
 */
export function compileGlob(pattern) {
  const normalized = normalizePattern(pattern);
  let source = '^';
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === '*') {
      const next = normalized[i + 1];
      if (next === '*') {
        // Collapse any run of asterisks.
        let end = i + 2;
        while (normalized[end] === '*') end += 1;
        if (normalized[end] === '/') {
          source += '(?:.*/)?';
          i = end; // consume the slash too
        } else {
          source += '.*';
          i = end - 1;
        }
      } else {
        source += '[^/]*';
      }
    } else if (ch === '?') {
      source += '[^/]';
    } else if (ch === '[') {
      const close = findClassEnd(normalized, i);
      if (close === -1) {
        source += '\\[';
      } else {
        let body = normalized.slice(i + 1, close);
        let negated = false;
        if (body[0] === '!' || body[0] === '^') {
          negated = true;
          body = body.slice(1);
        }
        if (body === '') {
          source += '\\[';
        } else {
          const escaped = body
            .replace(/\\/g, '\\\\')
            .replace(/\]/g, '\\]')
            .replace(/\^/g, '\\^');
          source += `[${negated ? '^/' : ''}${escaped}]`;
        }
        i = close;
      }
    } else {
      source += escapeRegExp(ch);
    }
  }
  source += '$';
  return new RegExp(source);
}

function findClassEnd(pattern, start) {
  let i = start + 1;
  if (pattern[i] === '!' || pattern[i] === '^') i += 1;
  if (pattern[i] === ']') i += 1;
  for (; i < pattern.length; i += 1) {
    if (pattern[i] === '\\') {
      i += 1;
      continue;
    }
    if (pattern[i] === ']') return i;
  }
  return -1;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * @param {string} path
 * @param {string} pattern
 */
export function matchesGlob(path, pattern) {
  return compileGlob(pattern).test(normalizePath(path));
}

/**
 * Decide whether one file path is covered by a permit.
 * Forbid rules always beat allow rules. State files are always off limits.
 *
 * @param {string} path
 * @param {{ allow: string[], forbid?: string[] }} permit
 * @returns {{ allowed: boolean, forbidden: boolean }}
 */
export function checkPath(path, permit) {
  const normalized = normalizePath(path);
  if (normalized === '.scopeleash' || normalized.startsWith('.scopeleash/')) {
    return { allowed: false, forbidden: true, rule: '.scopeleash/**' };
  }
  const forbid = permit.forbid ?? [];
  for (const pattern of forbid) {
    if (matchesGlob(normalized, pattern)) {
      return { allowed: false, forbidden: true, rule: pattern };
    }
  }
  for (const pattern of permit.allow) {
    if (matchesGlob(normalized, pattern)) {
      return { allowed: true, forbidden: false, rule: pattern };
    }
  }
  return { allowed: false, forbidden: false, rule: null };
}
