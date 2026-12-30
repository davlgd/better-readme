import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

import { check, ConfigError, validateConfig } from '../src/engine.mjs';

const base = mkdtempSync(join(tmpdir(), 'br-releases-'));
after(() => rmSync(base, { recursive: true, force: true }));

function fixture(files) {
  const root = mkdtempSync(join(base, 'project-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const history = { kind: 'history', path: 'changes.md' };
const selected = { ...history, versionSource: 'client/package.json' };
const releaseIssues = (result) => result.findings.filter(({ rule }) => rule.startsWith('history/'));

test('a project chooses its own release names and scopes', () => {
  const root = fixture({
    'changes.md': '# Releases\n\n## [Unreleased]\n\n## [spring-26](./diff.md) (2026-04-04)\n\n## [v4.2-rc.2] - 2026-03-16\n\n## 4.2-rc.2\n\n```markdown\n## 4.2-rc.2\n```\n',
    'diff.md': '# Diff\n', 'client/package.json': '{"version":"spring-26"}',
    'earlier.md': '## [spring-26]\n', 'stable.md': '## [spring-26]\n',
  });
  const earlier = { ...history, path: 'earlier.md' };
  const stable = { ...history, path: 'stable.md', series: 'stable' };
  const independent = check(root, { documents: [selected, earlier, stable] });
  assert.deepEqual(releaseIssues(independent), []);
  const h = independent.histories[0];
  assert.deepEqual(h.entries, [
    { line: 5, id: 'spring-26', date: '2026-04-04' },
    { line: 7, id: 'v4.2-rc.2', date: '2026-03-16' },
    { line: 9, id: '4.2-rc.2', date: null },
  ]);
  assert.deepEqual(h.unreleased, [3]);
  assert.equal(h.current.status, 'match');
  assert.equal(h.tags, 'unverified');
  assert.equal(h.dates, 'unverified');
  const sameSeries = check(root, { documents: [{ ...selected, series: 'edge' }, { ...earlier, series: 'edge' }, stable] });
  assert.deepEqual(releaseIssues(sameSeries).map(({ file, line }) => [file, line]), [['earlier.md', 1]]);
});

test('missing evidence, an ambiguous first entry and no comparison remain distinct', () => {
  for (const files of [{}, { 'client/package.json': '{' }, { 'client/package.json': '{}' }, { 'client/package.json': '{"version":42}' }]) {
    const root = fixture({ 'changes.md': '## 4.2\n', ...files });
    const report = check(root, { documents: [selected] });
    assert.equal(report.histories[0].current.status, 'source-unavailable');
    assert.deepEqual(releaseIssues(report), []);
    assert.equal(check(root, { documents: [history] }).histories[0].current.status, 'not-requested');
  }
  for (const text of ['## Unreleased\n', '## Release 4.3\n\n## 4.2\n', '## v4.3 (draft)\n\n## 4.2\n']) {
    const root = fixture({ 'changes.md': text, 'client/package.json': '{"version":"4.3"}' });
    const report = check(root, { documents: [selected] });
    assert.equal(report.histories[0].current.status, 'unknown-first-release');
    assert.deepEqual(releaseIssues(report), []);
  }
});

test('the same retired instruction is historical in two documents and current in a third', () => {
  const example = '\nRun `npm run retired` and follow the [procedure](./gone.md).\n';
  const root = fixture({
    'package.json': '{"scripts":{"verify":"check"}}',
    'changes.md': '## 4.2\n' + example, 'past.md': '# Past\n' + example, 'guide.md': '# Procedure\n' + example,
  });
  const result = check(root, { documents: [history, { kind: 'archive', path: 'past.md' }], include: ['guide.md'] });
  const files = (id) => result.findings.filter(({ rule }) => rule === id).map(({ file }) => file);
  assert.deepEqual(files('consistency/commands-exist'), ['guide.md']);
  assert.deepEqual(files('links/relative-exists'), ['changes.md', 'guide.md', 'past.md']);
  assert.equal(result.taskChecks.filter(({ reason }) => reason === 'historical').length, 2);
});

test('a linked manifest cannot supply a release version', () => {
  const root = fixture({ 'changes.md': '## 4.2\n' });
  symlinkSync(fixture({ 'package.json': '{"version":"4.3"}' }), join(root, 'client'), 'dir');
  assert.equal(check(root, { documents: [selected] }).histories[0].current.status, 'source-unavailable');
  for (const invalid of [{ ...selected, kind: 'archive' }, { ...selected, versionSource: '../package.json' },
    { ...selected, versionSource: 'secrets.json' }, { ...history, series: '' }, { ...history, series: true }]) {
    assert.throws(() => validateConfig({ documents: [invalid] }), ConfigError);
  }
});

test('a configured literal heading prefix separates names from ranges and ordinary headings', () => {
  const root = fixture({
    'changes.md': '## Unreleased\n\n## Tool+ 4.3\n\n## Tool+ 4.1 - 4.2\n\n## 4.3\n',
    'client/package.json': '{"version":"4.3"}',
  });
  const result = check(root, { documents: [{ ...selected, headingPrefix: 'Tool+' }] });
  const [h] = result.histories;
  assert.equal(h.current.status, 'match');
  assert.deepEqual(h.entries, [{ line: 3, id: '4.3', date: null }]);
  assert.deepEqual(h.unrecognized, [5, 7]);
  assert.deepEqual(h.unreleased, [1]);
  assert.deepEqual(releaseIssues(result), []);
  for (const headingPrefix of ['', ' leading', 42, '\n', 'x'.repeat(61)]) {
    assert.throws(() => validateConfig({ documents: [{ ...history, headingPrefix }] }), ConfigError);
  }
});

test('a skipped heading cannot make an earlier release appear current', () => {
  for (const first of ['## [4.2](https://example.test/' + 'a'.repeat(2100) + ')', '---\n\n## 4.2\n\nChanges.\n\n---']) {
    const root = fixture({ 'client/package.json': '{"version":"4.2"}', 'changes.md': first + '\n\n## 4.1\n' });
    const report = check(root, { documents: [selected] });
    assert.equal(report.histories[0].current.status, 'unknown-first-release');
    assert.deepEqual(releaseIssues(report), []);
  }
});

test('release labels support local comparison links and ignore raw text examples', () => {
  const root = fixture({
    'changes.md': '<textarea>\n## 4.1\n</textarea>\n\n## [4.2](./diff(4.2).md)\n\n## [4.1][prev]\n\n[prev]: ./old.md\n\n[Latest](#42)\n',
    'client/package.json': '{"version":"4.2"}', 'diff(4.2).md': '# Changes\n',
  });
  const result = check(root, { documents: [selected] });
  assert.equal(result.histories[0].current.status, 'match');
  assert.deepEqual(result.histories[0].entries.map(({ id }) => id), ['4.2', '4.1']);
  assert.deepEqual(result.findings.filter(({ rule }) => rule === 'links/relative-exists').map(({ line }) => line), [7]);
  assert.deepEqual(result.findings.filter(({ rule }) => rule === 'links/anchor-exists'), []);
  assert.deepEqual(releaseIssues(result), []);
});

test('only category headings reset between releases, including unreleased changes', () => {
  const root = fixture({ 'changes.md': '# Changes\n\n## Notes\n\n## 4.2\n\n### Fixed\n\n## Unreleased\n\n### Fixed\n\n# Changes\n\n## Notes\n' });
  const result = check(root, { documents: [history] });
  assert.deepEqual(result.findings.filter(({ rule }) => rule === 'structure/heading-unique').map(({ line }) => line), [13, 15]);
});

test('linked unreleased labels stay reserved even with a configured prefix', () => {
  const root = fixture({
    'changes.md': '## [Unreleased](./diff.md)\n\n## Tool [V4.2][now]\n\n## [V4.2]\n\n[now]: ./diff.md\n',
    'client/package.json': '{"version":"V4.2"}', 'diff.md': '# Changes\n',
  });
  const result = check(root, { documents: [{ ...selected, headingPrefix: 'Tool' }] });
  const [h] = result.histories;
  assert.equal(h.current.status, 'match');
  assert.deepEqual(h.unreleased, [1]);
  assert.deepEqual(h.unrecognized, [5]);
  assert.deepEqual(h.entries.map((entry) => entry.id), ['V4.2']);
  assert.deepEqual(releaseIssues(result), []);
});

test('pending headings retain structure/heading-unique while release labels have their own check', () => {
  const root = fixture({ 'changes.md': '## Unreleased\n\n### Fixed\n\n## unreleased\n\n### Fixed\n\n## 4.2\n\n## 4.2\n' });
  const result = check(root, { documents: [history] });
  assert.deepEqual(result.findings.filter(({ rule }) => rule === 'structure/heading-unique').map(({ line }) => line), [5]);
  assert.deepEqual(releaseIssues(result).map(({ rule, line }) => [rule, line]), [['history/unique-release', 11]]);
});

test('pending sections remain unique across linked, dated and prefixed headings', () => {
  const root = fixture({
    'changes.md': '## Unreleased\n\n## [Unreleased]\n\n## Client Unreleased\n\n## [Unreleased] - 2026-03-03\n\n[Unreleased]: ./ok.md\n',
    'ok.md': 'Pending changes\n',
  });
  const result = check(root, { documents: [{ ...history, headingPrefix: 'Client' }] });
  assert.deepEqual(result.histories[0].unreleased, [1, 3, 5, 7]);
  assert.deepEqual(result.findings.filter(({ rule }) => rule === 'structure/heading-unique').map(({ line }) => line), [3, 5, 7]);
});

test('a range cannot establish the latest release', () => {
  for (const range of ['4.2..4.4', '4.2...4.4', '[v4.2...v4.4]']) {
    const root = fixture({ 'changes.md': '## ' + range + '\n\n## 4.1\n', 'client/package.json': '{"version":"4.4"}' });
    const result = check(root, { documents: [selected] });
    assert.deepEqual(result.histories[0].unrecognized, [1]);
    assert.equal(result.histories[0].current.status, 'unknown-first-release');
    assert.deepEqual(releaseIssues(result), []);
  }
});


test('release-like headings at another level prevent a false match and a false mismatch', () => {
  for (const intro of ['# [4.3](./a.md)', '### [4.3] - 2026-03-16', '#### v4.3', '### 4.3 [YANKED]',
    '### v43 (2026-03-16)', '### **4.3.1**', '### `4.3`', '### __[4.3]__',
    '### \\[4.3.1\\] - 2026-03-16', '### 4\\.3', '### v5: New engine', '### v5 [YANKED]', '### v5 - New engine', '### v5 (beta)', '### V8 engine upgrade', '4.3\n---', '<h2>4.3</h2>']) {
    for (const version of ['4.2', '4.3']) {
      const root = fixture({
        'changes.md': intro + '\n\n## 4.2\n\n### Fixed\n', 'a.md': 'Changes\n',
        'client/package.json': JSON.stringify({ version }),
      });
      const result = check(root, { documents: [selected] });
      const [h] = result.histories;
      assert.deepEqual(h.unrecognized, [1]);
      assert.equal(h.current.status, 'unknown-first-release');
      assert.deepEqual(releaseIssues(result), []);
    }
  }
});

test('a linked prefix at the wrong level cannot establish version agreement', () => {
  for (const title of ['[Client 4.3](./notes.md)', '[Client](./notes.md) 4.3', '[Client][notes] 4.3', '[Client] 4.3']) {
    for (const version of ['4.2', '4.3']) {
      const root = fixture({
        'changes.md': '### ' + title + '\n\n## Client 4.2\n\n[notes]: ./notes.md\n', 'notes.md': 'Notes\n',
        'client/package.json': JSON.stringify({ version }),
      });
      const result = check(root, { documents: [{ ...selected, headingPrefix: 'Client' }] });
      assert.deepEqual(result.histories[0].unrecognized, [1]);
      assert.equal(result.histories[0].current.status, 'unknown-first-release');
      assert.deepEqual(releaseIssues(result), []);
    }
  }
});

test('unsupported release boundaries still scope their category headings', () => {
  for (const next of ['## [4.2] - 2026-03-16 [YANKED]', '## 4.1...4.2', '### [4.2]', '### Tool 4.2', '### **Tool 4.2**', '### v42 (2026-03-16)', '## 4.2 ' + 'x'.repeat(2100)]) {
    const prefix = next.includes('Tool') ? 'Tool' : undefined;
    const root = fixture({
      'changes.md': (prefix ? '## Tool 4.3' : '## 4.3') + '\n\n### Fixed\n\n' + next + '\n\n### Fixed\n\n### Fixed\n',
      'client/package.json': '{"version":"4.3"}',
    });
    const result = check(root, { documents: [{ ...selected, headingPrefix: prefix }] });
    assert.equal(result.histories[0].current.status, 'match');
    assert.deepEqual(result.histories[0].unrecognized, [5]);
    assert.deepEqual(result.findings.filter(({ rule }) => rule === 'structure/heading-unique').map(({ line }) => line), [9]);
  }
});

test('numbered categories remain ordinary headings within each release', () => {
  const root = fixture({
    'changes.md': '## 4.2\n\n### 1. Features\n\n## 4.1\n\n### 1. Features\n\n### 1. Features\n\n### 2: Details\n\n### 3 [Notes]\n\n### 4 - Changes\n',
    'client/package.json': '{"version":"4.2"}',
  });
  const result = check(root, { documents: [selected] });
  assert.equal(result.histories[0].current.status, 'match');
  assert.deepEqual(result.histories[0].unrecognized, []);
  assert.deepEqual(result.findings.filter(({ rule }) => rule === 'structure/heading-unique').map(({ line }) => line), [9]);
});

test('history options identify the invalid kind or value', () => {
  for (const [key, value] of [['series', 'stable'], ['headingPrefix', 'Client'], ['versionSource', 'package.json']]) {
    const documents = [{ ...history, kind: 'archive', [key]: value }];
    assert.throws(() => validateConfig({ documents }), new RegExp('Only a history can set ' + key));
  }
  assert.throws(() => validateConfig({ documents: [{ ...history, versionsource: 'package.json' }] }),
    /template, draft, history or archive.*path, kind, series, versionSource and headingPrefix/);
  for (const versionSource of ['../package.json', 'client/manifest.json']) {
    assert.throws(() => validateConfig({ documents: [{ ...history, versionSource }] }), /relative path.*package\.json.*versionSource/);
  }
  for (const headingPrefix of [' Client', 'Client ', 'Cl\u007fient']) {
    assert.throws(() => validateConfig({ documents: [{ ...history, headingPrefix }] }), /surrounding spaces.*control characters/);
  }
  assert.throws(() => validateConfig({ documents: [{ ...history, series: 'two words' }] }), /series of 1 to 96/);
});

test('the first definition of a reference in a heading wins', () => {
  for (const [first, second, n] of [['./missing.md', './LICENSE', 1], ['./LICENSE', './missing.md', 0]]) {
    const root = fixture({ 'README.md': '# [Setup][s]\n\n[s]: ' + first + '\n[S]: ' + second + '\n', LICENSE: 'MIT License\n' });
    assert.equal(check(root).findings.filter(({ rule }) => rule === 'links/relative-exists').length, n);
  }
});
