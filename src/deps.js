import path from 'node:path';

import { readTreeFile } from './git.js';

const NPM_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

/**
 * @param {string} filePath
 */
export function manifestKind(filePath) {
  const base = path.posix.basename(filePath);
  if (base === 'package.json') return 'npm';
  if (/^requirements.*\.txt$/i.test(base) || /(^|\/)requirements\/[^/]+\.txt$/i.test(filePath)) {
    return 'pip';
  }
  return null;
}

/**
 * @param {string} filePath
 * @returns {Map<string, { spec: string, section: string }>}
 */
function parsePackageJson(text) {
  const doc = JSON.parse(text);
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('expected a JSON object');
  }
  const deps = new Map();
  for (const section of NPM_SECTIONS) {
    const group = doc[section];
    if (!group || typeof group !== 'object' || Array.isArray(group)) continue;
    for (const [name, spec] of Object.entries(group)) {
      if (!deps.has(name)) deps.set(name, { spec: String(spec), section });
    }
  }
  return deps;
}

/**
 * @param {string} text
 * @returns {Map<string, { spec: string, section: string }>}
 */
function parseRequirements(text) {
  const deps = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, '').split(' #')[0].trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('-')) continue; // options such as -r, -e, --index-url
    if (/^(git\+|https?:|file:|\.{1,2}\/|\/)/i.test(line)) continue; // bare URL / local path
    const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line);
    if (!match) continue;
    const name = match[1].toLowerCase().replace(/[-_.]+/g, '-');
    const spec = line.slice(match[0].length).trim();
    if (!deps.has(name)) deps.set(name, { spec: spec || '*', section: 'requirements' });
  }
  return deps;
}

/**
 * Find direct dependencies added between two snapshots.
 * Supported manifests: npm package.json files (including workspace packages)
 * and pip requirements*.txt / requirements/**\/*.txt files.
 *
 * @param {string} root
 * @param {string} baseTree
 * @param {string} currentTree
 * @param {Array<{ path: string, oldPath?: string|null, status: string, binary?: boolean }>} changes
 * @returns {{ items: Array<{ name: string, spec: string, manifest: string, section: string }>, issues: string[] }}
 */
export function collectNewDependencies(root, baseTree, currentTree, changes) {
  const items = [];
  const issues = [];

  const visit = (manifestPath, oldText, newText, binary) => {
    const kind = manifestKind(manifestPath);
    if (!kind) return;
    if (binary) {
      issues.push(`${manifestPath} is binary, so its dependencies cannot be verified`);
      return;
    }
    let oldDeps = new Map();
    let newDeps = new Map();
    try {
      if (oldText !== null) {
        oldDeps = kind === 'npm' ? parsePackageJson(oldText) : parseRequirements(oldText);
      }
    } catch (error) {
      issues.push(`Could not read baseline ${manifestPath}: ${error.message}`);
      return;
    }
    try {
      if (newText !== null) {
        newDeps = kind === 'npm' ? parsePackageJson(newText) : parseRequirements(newText);
      }
    } catch (error) {
      issues.push(`Could not verify dependencies in ${manifestPath}: ${error.message}`);
      return;
    }
    for (const name of [...newDeps.keys()].sort()) {
      if (oldDeps.has(name)) continue;
      const info = newDeps.get(name);
      items.push({ name, spec: info.spec, manifest: manifestPath, section: info.section });
    }
  };

  for (const change of changes) {
    if (change.status === 'deleted' || change.oldPath) {
      // A manifest under its old name disappearing does not add dependencies.
      if (change.status === 'deleted') continue;
      if (change.oldPath && change.oldPath !== change.path) {
        // Destination matters: new file named requirements.txt or package.json
        // is compared against the old path only when its kind matches.
      }
    }
    const kind = manifestKind(change.path);
    if (!kind) continue;
    const oldText = change.oldPath
      ? readTreeFile(root, baseTree, change.oldPath)
      : readTreeFile(root, baseTree, change.path);
    const newText = readTreeFile(root, currentTree, change.path);
    visit(change.path, oldText, newText, Boolean(change.binary));
  }

  return { items, issues };
}
