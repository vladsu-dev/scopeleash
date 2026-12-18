import assert from 'node:assert/strict';
import test from 'node:test';

import {
  checkPath,
  compileGlob,
  matchesGlob,
  normalizePath,
  normalizePattern,
} from '../src/glob.js';

test('normalizePattern makes patterns repository-relative and directory-friendly', () => {
  assert.equal(normalizePattern('./src/**'), 'src/**');
  assert.equal(normalizePattern('src\\**\\*.js'), 'src/**/*.js');
  assert.equal(normalizePattern('test/'), 'test/**');
  assert.equal(normalizePattern('  docs/**  '), 'docs/**');
});

test('normalizePattern rejects root, parent traversal and absolute patterns', () => {
  for (const bad of ['', '.', './', '/etc/passwd', '../secrets/**', 'src/../../x', 'C:\\Users\\me']) {
    assert.throws(() => normalizePattern(bad), /pattern/, `expected rejection: ${bad}`);
  }
});

test('normalizePath strips ./ but keeps literal backslashes in a Git path', () => {
  assert.equal(normalizePath('./src/a.js'), 'src/a.js');
  assert.equal(normalizePath('./src\\a.js'), 'src\\a.js');
});

test('* never crosses a slash, ** does', () => {
  assert.equal(matchesGlob('README.md', '*.md'), true);
  assert.equal(matchesGlob('docs/README.md', '*.md'), false);
  assert.equal(matchesGlob('docs/a.md', 'docs/*.md'), true);
  assert.equal(matchesGlob('docs/deep/a.md', 'docs/*.md'), false);
  assert.equal(matchesGlob('docs/deep/a.md', 'docs/**/*.md'), true);
  assert.equal(matchesGlob('docs/a.md', 'docs/**/*.md'), true);
  assert.equal(matchesGlob('a.js', '**/*.js'), true);
  assert.equal(matchesGlob('src/deep/a.js', '**/*.js'), true);
});

test('directory patterns match everything below and nothing similarly named', () => {
  assert.equal(matchesGlob('src/a.js', 'src/**'), true);
  assert.equal(matchesGlob('src/deep/a.js', 'src/**'), true);
  assert.equal(matchesGlob('srcfile/a.js', 'src/**'), false);
  assert.equal(matchesGlob('src/a.js', 'src/'), true);
  assert.equal(matchesGlob('tests/a.js', 'test/'), false);
});

test('dot is literal, ? is one non-slash character, classes work', () => {
  assert.equal(matchesGlob('README1md', 'README.md'), false);
  assert.equal(matchesGlob('README.md', 'README.md'), true);
  assert.equal(matchesGlob('a1.js', 'a?.js'), true);
  assert.equal(matchesGlob('a/.js', 'a?.js'), false);
  assert.equal(matchesGlob('a12.js', 'a?.js'), false);
  assert.equal(matchesGlob('src/ab.js', 'src/[ab]*.js'), true);
  assert.equal(matchesGlob('src/cb.js', 'src/[ab]*.js'), false);
  assert.equal(matchesGlob('src/cb.js', 'src/[!a]*.js'), true);
  assert.equal(matchesGlob('src/ab.js', 'src/[!a]*.js'), false);
  assert.equal(matchesGlob('src/x.js', 'src/[!a/]*.js'), true);
  assert.equal(matchesGlob('src//x.js', 'src/[!a/]*.js'), false);
});

test('regex metacharacters in literal patterns are escaped', () => {
  assert.equal(matchesGlob('a+b(1).js', 'a+b(1).js'), true);
  assert.equal(matchesGlob('aab1.js', 'a+b(1).js'), false);
  assert.equal(matchesGlob('src/x.js', 'src/a\\b.js'), false);
  assert.doesNotThrow(() => compileGlob('src/**/[a-z]?.js'));
});

test('checkPath: allow covers, forbid overrides, state is always protected', () => {
  const permit = { allow: ['src/**', 'test/**'], forbid: ['src/**/*.secret', 'test/fixtures/**'] };
  assert.equal(checkPath('src/a.js', permit).allowed, true);
  assert.equal(checkPath('README.md', permit).allowed, false);
  const forbidden = checkPath('src/prod.secret', permit);
  assert.equal(forbidden.allowed, false);
  assert.equal(forbidden.forbidden, true);
  assert.equal(forbidden.rule, 'src/**/*.secret');
  assert.equal(checkPath('test/fixtures/a.json', permit).forbidden, true);
  assert.equal(checkPath('.scopeleash/lease.json', { allow: ['**'] }).allowed, false);
  assert.equal(checkPath('.scopeleash/lease.json', { allow: ['**'] }).forbidden, true);
});

test('allow and forbid accept repeated overlapping rules with forbid priority', () => {
  const permit = { allow: ['docs/**', 'docs/internal/roadmap.md'], forbid: ['docs/internal/**'] };
  assert.equal(checkPath('docs/public.md', permit).allowed, true);
  assert.equal(checkPath('docs/internal/roadmap.md', permit).allowed, false);
});
