#!/usr/bin/env node
/**
 * Pre-pack gate. Verifies that every file a user or DSH host needs is present
 * and that the published manifest points at real entry points.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const problems = [];
const requireFile = (rel, label = rel) => {
  if (!existsSync(path.join(root, rel))) problems.push(`missing ${label}: ${rel}`);
};

for (const rel of [
  'index.js',
  'bin/scopeleash.js',
  'src/lease.js',
  'src/cli.js',
  'cordis.patch.yml',
  'icon.svg',
  'detail/DETAIL.md',
  'README.md',
  'README.ru.md',
  'LICENSE',
  'CONTRIBUTING.md',
  'CHANGELOG.md',
]) {
  requireFile(rel);
}

for (const target of Object.values(pkg.bin ?? {})) {
  requireFile(target, 'bin target');
  // npm 12 silently strips bin entries that start with "./" when publishing.
  if (typeof target === 'string' && target.startsWith('./')) {
    problems.push(`bin target must not start with "./": ${target}`);
  }
}
requireFile(pkg.main, 'main entry');
if (pkg.icon) requireFile(pkg.icon, 'icon');

for (const [key, target] of Object.entries(pkg.exports ?? {})) {
  if (key.includes('*')) continue;
  const rel = typeof target === 'string' ? target : target.import ?? target.default;
  if (rel) requireFile(rel, `export "${key}"`);
}

const patch = pkg.dsh?.bundle?.patch;
if (!patch) problems.push('package.json is missing dsh.bundle.patch');
else {
  requireFile(patch, 'DSH bundle patch');
  if (existsSync(path.join(root, patch))) {
    const text = readFileSync(path.join(root, patch), 'utf8');
    if (!/id:\s*scopeleash\b/.test(text) || !/name:\s*scopeleash\b/.test(text)) {
      problems.push('DSH bundle patch must mount id/name scopeleash');
    }
  }
}

for (const locale of ['en', 'ru', 'zh']) {
  const rel = `locale/${locale}.json`;
  requireFile(rel);
  if (!existsSync(path.join(root, rel))) continue;
  try {
    const doc = JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
    const meta = doc.meta;
    if (!meta?.title || !meta?.description || !meta?.detail) {
      problems.push(`${rel}: meta.title, meta.description, meta.detail are required`);
    } else {
      requireFile(meta.detail, `${rel} detail`);
    }
  } catch (error) {
    problems.push(`${rel}: invalid JSON (${error.message})`);
  }
}

if (problems.length === 0) {
  const mod = await import(pathToFileURL(path.join(root, 'index.js')).href);
  if (mod.name !== 'scopeleash') problems.push('index.js must export name = "scopeleash"');
  if (!Array.isArray(mod.inject) || !mod.inject.includes('tools')) {
    problems.push('index.js must inject the tools service');
  }
  if (typeof mod.apply !== 'function') problems.push('index.js must export apply(ctx)');
  try {
    // DSH resolves the package name mounted by the bundle patch, not index.js
    // by path. Node's package self-reference exercises the same exports map.
    const rootExport = await import(pkg.name);
    if (
      rootExport.name !== 'scopeleash' ||
      typeof rootExport.apply !== 'function' ||
      !Array.isArray(rootExport.inject) ||
      !rootExport.inject.includes('tools')
    ) {
      problems.push(
        `package root export "." must expose the DSH plugin (name, apply, inject); DSH mounts "${pkg.name}" through that export`,
      );
    }
  } catch (error) {
    problems.push(`package root export "${pkg.name}" cannot be imported: ${error.message}`);
  }
}

const binFile = path.join(root, 'bin/scopeleash.js');
if (existsSync(binFile)) {
  const firstLine = readFileSync(binFile, 'utf8').split('\n')[0];
  if (!firstLine.startsWith('#!/usr/bin/env node')) problems.push('bin/scopeleash.js needs a Node shebang');
  if ((statSync(binFile).mode & 0o111) === 0) {
    problems.push('bin/scopeleash.js is not executable (chmod +x bin/scopeleash.js)');
  }
}

if (problems.length > 0) {
  console.error(`scopeleash package check failed:\n  - ${problems.join('\n  - ')}`);
  process.exit(1);
}
console.log('scopeleash package check passed: CLI, library, DSH bundle, locales and docs are wired up.');
