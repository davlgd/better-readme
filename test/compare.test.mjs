import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';

import { compare } from '../src/compare.mjs';
import { check, ConfigError } from '../src/engine.mjs';

const cli = resolve('bin/betterreadme.mjs');
const taskRule = 'consistency/commands-exist';
const example = 'Run `npm run ship`.\n';
const readme = '# Ferry\n\nA small command for sending local files.\n\n## Usage\n\n' + example;
const pkg = (scripts) => JSON.stringify({ name: 'ferry', scripts });
const defaults = { 'README.md': readme, 'package.json': pkg({ ship: 'do-not-run' }) };

function repository(t, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'br-revisions-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgSign=false', '-c', 'core.autocrlf=false', '-c', 'core.symlinks=true', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8' }).trim();
  const write = (file, content) => {
    const path = join(root, file);
    if (content === null) return rmSync(path, { force: true });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  };
  const save = (changes) => {
    for (const [file, value] of Object.entries(changes)) write(file, value);
    git('add', '--all');
    git('commit', '--quiet', '--allow-empty', '-m', 'test');
    return git('rev-parse', 'HEAD');
  };
  const run = (...args) => spawnSync(process.execPath, [cli, ...args, root], { encoding: 'utf8' });
  git('init', '--quiet');
  const base = save({ ...defaults, ...files });
  return { root, git, write, save, run, base, scan: (options) => compare(root, { base, ...options }) };
}

function rows(result, rule = taskRule) {
  return result.comparison.changes.filter((row) => row.rule === rule);
}

test('removing a script breaks unchanged files with every location, regardless of the index and worktree', (t) => {
  const r = repository(t, { 'CONTRIBUTING.md': example.repeat(2) });
  const head = r.save({ 'package.json': pkg({}) });
  r.write('package.json', defaults['package.json']);
  r.git('add', 'package.json');
  r.write('README.md', '# Not committed\n');
  const before = r.git('status', '--porcelain');
  const result = r.scan();
  assert.equal(result.comparison.head, head);
  const [change] = rows(result);
  assert.equal(change.status, 'new');
  assert.deepEqual(change.locations.map(({ file, line }) => [file, line]), [['README.md', 7], ['CONTRIBUTING.md', 1], ['CONTRIBUTING.md', 2]]);
  assert.equal(result.findings.filter(({ rule }) => rule === taskRule).length, 2);
  assert.equal(r.git('status', '--porcelain'), before);
  assert.deepEqual(rows(r.scan({ head: r.base })), []);
});

test('moving an instruction does not create debt, copying adds one and a partial repair removes one', (t) => {
  const r = repository(t, { 'package.json': pkg({}), 'CONTRIBUTING.md': '# Instructions\n' });
  const moved = r.save({ 'README.md': readme.replace(example, ''), 'CONTRIBUTING.md': '# Instructions\n\n' + example });
  const [existing] = rows(r.scan());
  assert.equal(existing.status, 'existing');
  assert.equal(existing.locations[0].previous.file, 'README.md');
  assert.equal(existing.locations[0].file, 'CONTRIBUTING.md');
  const copied = r.save({ 'CONTRIBUTING.md': '# Instructions\n\n' + example.repeat(2) });
  const changes = rows(r.scan({ base: moved }));
  assert.deepEqual(changes.map(({ status, locations }) => [status, locations[0].line]), [['existing', 3], ['new', 4]]);
  r.save({ 'CONTRIBUTING.md': '# Instructions\n\n' + example });
  assert.deepEqual(rows(r.scan({ base: copied })).map(({ status }) => status), ['existing', 'resolved']);
  assert.equal(r.run('--base', copied, '--only-new').status, 0);
  assert.equal(r.run('--base', copied).status, 1);
});

test('losing a manifest or moving an instruction out of scope does not resolve a task', (t) => {
  const r = repository(t, { 'package.json': pkg({}), 'CONTRIBUTING.md': example });
  r.save({ 'package.json': null, 'CONTRIBUTING.md': null });
  assert.deepEqual(rows(r.scan()).map(({ status, reason }) => [status, reason]), [
    ['indeterminate', 'no-manifest'], ['indeterminate', 'document-unavailable'],
  ]);
  r.save({ 'package.json': '{' });
  assert.equal(rows(r.scan())[0].reason, 'incomplete-manifest');
  r.save({ 'package.json': pkg({ ship: 'true' }) });
  assert.equal(rows(r.scan())[0].status, 'resolved');
  r.save({ 'package.json': pkg({}), 'README.md': readme.replace('npm run ship', 'npm run ship --if-present') });
  assert.equal(rows(r.scan())[0].status, 'indeterminate');
});

test('an absent configured guide is visible, and invalid proposed policy cannot silence a new problem', (t) => {
  const r = repository(t, { '.betterreadme.json': { include: ['docs'] }, 'docs/start.md': example });
  r.save({ 'docs/start.md': null, 'package.json': pkg({}), '.betterreadme.json': '{', '.gitignore': 'README.md' });
  const result = r.scan();
  assert.equal(result.comparison.policy, 'base');
  assert.deepEqual(result.comparison.selection.unavailable.head, ['docs']);
  assert.deepEqual(result.comparison.selection.removed, ['docs/start.md']);
  assert.deepEqual(result.comparison.configuration, { changed: true, base: 'valid', head: 'invalid', keys: null, ignores: ['.gitignore'] });
  assert.equal(rows(result)[0].status, 'new');
  const bad = r.git('rev-parse', 'HEAD');
  assert.throws(() => r.scan({ base: bad }), ConfigError);
  r.write('trusted.json', { rules: { [taskRule]: 'off' } });
  assert.deepEqual(rows(r.scan({ base: bad, config: join(r.root, 'trusted.json') })), []);
});

test('changes to proposed exclusions and rule levels are reported without applying them', (t) => {
  const groups = [{ name: 'client', scope: 'web', paths: ['web/docs'] }];
  const r = repository(t, {
    '.betterreadme.json': { groups }, 'web/docs/guide.md': example, 'web/package.json': pkg({ ship: 'true' }),
  });
  r.save({ '.betterreadme.json': { groups: [{ ...groups[0], exclude: ['web/docs'] }], rules: { [taskRule]: 'off' } },
    'web/package.json': pkg({}) });
  const result = r.scan();
  assert.deepEqual(result.comparison.configuration.keys, ['rules', 'groups']);
  assert.equal(rows(result)[0].scope, 'web');
  assert.equal(rows(result)[0].locations[0].file, 'web/docs/guide.md');
  assert.equal(rows(result)[0].status, 'new');
});

test('a same-line copy counts twice and a new suppression cannot bypass the new-only gate', (t) => {
  const r = repository(t);
  const disable = '<!-- betterreadme-disable-next-line consistency/commands-exist -->\n';
  const suppressed = r.save({ 'package.json': pkg({}), 'README.md': readme.replace(example, disable + 'Run `npm run ship && npm run ship`.\n') });
  const result = r.scan();
  const [change] = rows(result);
  assert.equal(change.reason, 'suppressed-new');
  assert.deepEqual(change.locations.map(({ suppressed }) => suppressed), [true, true]);
  assert.equal(result.findings.some(({ rule }) => rule === taskRule), false);
  assert.equal(r.run('--base', r.base, '--only-new').status, 1);
  r.save({ 'README.md': readme.replace(example, 'Run `npm run ship && npm run ship`.\n') });
  assert.equal(rows(r.scan({ base: suppressed }))[0].reason, 'suppression-removed');
  assert.equal(rows(r.scan({ base: 'HEAD', head: suppressed }))[0].reason, 'suppression-added');
});

test('grouping never lets an inline suppression hide the second occurrence in a file', (t) => {
  const r = repository(t, { 'package.json': pkg({}), 'README.md': readme.replace(example,
    '<!-- betterreadme-disable-next-line consistency/commands-exist -->\n' + example.repeat(2)) });
  assert.deepEqual(check(r.root).findings.filter(({ rule }) => rule === taskRule).map(({ line }) => line), [9]);
  assert.deepEqual(rows(r.scan())[0].locations.map(({ suppressed }) => suppressed), [true, false]);
});

test('missing anchor targets and unavailable release evidence remain indeterminate', (t) => {
  const r = repository(t, {
    '.betterreadme.json': { documents: [{ path: 'past.md', kind: 'history', versionSource: 'package.json' }] },
    'package.json': { version: '4.3' }, 'past.md': '## 4.2\n', 'README.md': readme + '\n[Details](./guide.md#missing)\n', 'guide.md': '# Guide\n',
  });
  r.save({ 'package.json': pkg({}), 'guide.md': null });
  const result = r.scan();
  assert.equal(rows(result, 'history/current-version')[0].status, 'indeterminate');
  assert.equal(rows(result, 'links/anchor-exists')[0].reason, 'anchor-unavailable');
  assert.equal(rows(result, 'links/relative-exists')[0].status, 'new');
});

test('a lost command inventory does not imply a corrected command', (t) => {
  const r = repository(t, { 'README.md': readme + '\nRun `ferry --missing`.\n', 'flags.json': { options: {} },
    '.betterreadme.json': { interfaces: [{ path: 'flags.json', command: 'ferry', format: 'parseArgs', version: '2', complete: true }] } });
  r.save({ 'flags.json': null });
  const [row] = rows(r.scan(), 'consistency/command-options');
  assert.deepEqual([row.status, row.reason], ['indeterminate', 'unreadable']);
});

test('a new release can pass the gate while the base inventory no longer applies', (t) => {
  const policy = (version) => ({ interfaces: [{ path: 'flags.json', command: 'ferry', format: 'parseArgs',
    version, versionSource: 'package.json', complete: true }] });
  const pack = (version) => ({ name: 'ferry', version, scripts: { ship: 'do-not-run' } });
  const r = repository(t, {
    'README.md': readme + '\nRun `ferry --quiet`.\n', 'package.json': pack('2'),
    'flags.json': { options: { quiet: { type: 'boolean' } } }, '.betterreadme.json': policy('2'),
  });
  r.save({ 'package.json': pack('3'), 'flags.json': { options: {} }, '.betterreadme.json': policy('3') });
  const args = ['--base', r.base, '--only-new', '--format', 'json'];
  const first = r.run(...args);
  assert.equal(first.status, 0, first.stderr);
  const { comparison } = JSON.parse(first.stdout);
  assert.equal(comparison.policy, 'base');
  assert.deepEqual(comparison.configuration.keys, ['interfaces']);
  assert.deepEqual(comparison.coverage.lost.map(({ reason }) => reason), ['version-mismatch']);
  assert.equal(comparison.counts.new, 0);

  r.write('reviewed.json', policy('3'));
  const second = r.run(...args, '--config', join(r.root, 'reviewed.json'));
  assert.equal(second.status, 1, second.stderr);
  const result = JSON.parse(second.stdout);
  assert.equal(result.comparison.policy, 'explicit');
  assert.deepEqual(result.comparison.coverage.base, { assessed: 1, skipped: 1 });
  assert.equal(result.interfaceChecks[0].reason, 'absent');
  assert.equal(rows(result, 'consistency/command-options')[0].status, 'new');
});

test('the CLI rejects unavailable history, ambiguous flags, nested roots and option-like revisions', (t) => {
  const r = repository(t);
  for (const args of [['--base', 'missing'], ['--base', 'HEAD^'], ['--base', 'refs/heads/../other'],
    ['--head', 'HEAD'], ['--only-new'], ['--base=--help'], ['--base', 'HEAD', '--draft', 'draft.md']]) {
    assert.equal(r.run(...args).status, 2, args.join(' '));
  }
  const output = r.run('--format', 'json', '--base', 'missing');
  assert.equal(JSON.parse(output.stdout).comparison.status, 'unavailable');
  r.write('nested/file', 'text');
  assert.throws(() => compare(join(r.root, 'nested'), { base: r.base }), ConfigError);
  const passed = r.run('--base', r.base, '--head', 'HEAD', '--only-new', '--format', 'json');
  assert.equal(passed.status, 0);
  assert.deepEqual(JSON.parse(passed.stdout).comparison.gate, { onlyNew: true, failOn: 'error', failed: false });
});

test('untrusted filters, documented programs and external links are never executed or followed', (t) => {
  const r = repository(t);
  r.write('.gitattributes', '*.md filter=trap\n');
  r.write('package.json', { scripts: { ship: 'echo bad > marker' } });
  symlinkSync('../outside.md', join(r.root, 'CLAUDE.md'));
  r.save({ 'README.md': readme + '\n```sh\necho bad > marker\n```\n' });
  r.git('config', 'filter.trap.smudge', 'echo bad > marker');
  r.git('config', 'core.fsmonitor', 'echo bad > marker');
  const index = readFileSync(join(r.root, '.git', 'index'));
  const result = r.scan();
  assert.equal(result.files.includes('CLAUDE.md'), false);
  assert.deepEqual(result.comparison.selection.unavailable, { base: [], head: ['CLAUDE.md'] });
  assert.equal(existsSync(join(r.root, 'marker')), false);
  assert.deepEqual(readFileSync(join(r.root, '.git', 'index')), index);
});

test('a renamed guide keeps debt, while separate components cannot cancel each other', (t) => {
  const r = repository(t, { '.betterreadme.json': { groups: [
    { name: 'web', scope: 'web', paths: ['web'] }, { name: 'api', scope: 'api', paths: ['api'] },
  ] }, 'web/package.json': pkg({}), 'api/package.json': pkg({}), 'web/start.md': example, 'api/read.md': '# API\n' });
  const renamed = r.save({ 'web/start.md': null, 'web/other.md': example });
  assert.deepEqual(rows(r.scan()).map(({ status }) => status), ['existing']);
  r.save({ 'web/other.md': '# Other\n', 'api/read.md': example });
  const statuses = rows(r.scan({ base: renamed })).map(({ status }) => status);
  assert.deepEqual(statuses, ['new', 'resolved']);
});

test('losing evidence for passing examples affects coverage without creating a resolved finding', (t) => {
  const r = repository(t, {
    'README.md': readme + '\nRun `ferry --quiet`.\n', 'options.json': { options: { quiet: { type: 'boolean' } } },
    '.betterreadme.json': { interfaces: [{ path: 'options.json', command: 'ferry', format: 'parseArgs', version: '2', complete: true }] },
  });
  r.save({ 'options.json': null, 'package.json': null });
  const result = r.scan();
  assert.deepEqual(result.comparison.coverage.lost.map(({ reason }) => reason).sort(), ['no-manifest', 'unreadable']);
  assert.deepEqual(result.comparison.coverage.head, { assessed: 0, skipped: 2 });
  assert.match(r.run('--base', r.base, '--only-new').stdout, /Lost evidence/);
});

test('missing component directories cannot fall back to a root manifest', (t) => {
  const r = repository(t, {
    'package.json': pkg({}), 'client/package.json': pkg({ ship: 'ok' }),
    '.betterreadme.json': { groups: [{ name: 'client', scope: 'client', paths: ['README.md'] }] },
  });
  r.save({ 'client/package.json': null });
  const result = r.scan();
  assert.deepEqual(result.comparison.selection.unavailable.head, ['client']);
  assert.deepEqual(rows(result), []);
  assert.equal(result.taskChecks[0].scope, 'client');
  assert.equal(result.comparison.coverage.lost[0].reason, 'no-manifest');
});

test('loss of the first release in another history cannot resolve a duplicate', (t) => {
  const r = repository(t, {
    'a.md': '## 4.2\n', 'b.md': '## 4.2\n',
    '.betterreadme.json': { documents: ['a.md', 'b.md'].map((path) => ({ kind: 'history', series: 'stable', path })) },
  });
  for (const content of ['## Version 4.2\n', null]) {
    r.save({ 'a.md': content });
    assert.equal(rows(r.scan(), 'history/unique-release')[0].status, 'indeterminate');
  }
  r.save({ 'a.md': '## 4.3\n' });
  assert.equal(rows(r.scan(), 'history/unique-release')[0].status, 'resolved');
});

test('internal directory links preserve missing paths and submodule interiors stay opaque', (t) => {
  const r = repository(t, { 'README.md': readme + '\n[Start](./manual/start.md)\n', 'pages/info.md': 'Text' });
  symlinkSync('pages', join(r.root, 'manual'), 'dir');
  r.save({});
  assert.equal(rows(r.scan(), 'links/relative-exists')[0].status, 'existing');
  r.git('update-index', '--add', '--cacheinfo', '160000,' + r.base + ',manual');
  r.git('commit', '--quiet', '-m', 'record opaque component');
  assert.equal(rows(r.scan(), 'links/relative-exists')[0].reason, 'path-unavailable');
});

test('a newly dynamic task stays unknown and an unrelated mention cannot hide a real correction', (t) => {
  const r = repository(t, {
    'package.json': pkg({}), 'README.md': readme + '\nRun `ferry --gone`.\nThe `ferry --other` example.\n',
    '.betterreadme.json': { interfaces: [{ path: 'flags.json', command: 'ferry', format: 'parseArgs', version: '2', complete: true }] },
    'flags.json': { options: { quiet: { type: 'boolean' } } },
  });
  r.save({ 'README.md': readme.replace('run ship', 'run "$TASK"') + '\nRun `ferry --quiet`.\nThe `ferry --other` example.\n' });
  const result = r.scan();
  assert.equal(rows(result)[0].status, 'indeterminate');
  assert.equal(rows(result, 'consistency/command-options')[0].status, 'resolved');
});

test('changing the unknown subcommand creates a new occurrence without printing the argument', (t) => {
  const r = repository(t, {
    'README.md': readme + '\nRun `ferry typo`.\n',
    '.betterreadme.json': { interfaces: [{ path: 'flags.json', command: 'ferry', format: 'help', version: '2', complete: true }] },
    'flags.json': { command: 'ferry', commands: [{ name: 'get' }], runnable: false, options: [] },
  });
  r.save({ 'README.md': readme + '\nRun `ferry privateargument`.\n' });
  const result = r.scan();
  assert.equal(rows(result, 'consistency/command-options')[0].status, 'new');
  assert.doesNotMatch(JSON.stringify(result), /privateargument/);
});

test('the origin of the working copy cannot change a revision comparison', (t) => {
  const r = repository(t, { 'package.json': { repository: 'https://github.com/org/ferry.git' } });
  r.save({ 'README.md': readme + '\n[Usage](/org/ferry/blob/earlier/docs.md)\n' });
  const first = r.scan();
  r.git('remote', 'add', 'origin', 'local-only');
  assert.deepEqual(r.scan(), first);
});

test('permuting a suppression between identical instructions does not create an occurrence', (t) => {
  const disable = '<!-- betterreadme-disable-next-line consistency/commands-exist -->\n';
  const base = readme.replace(example, '');
  const r = repository(t, { 'package.json': pkg({}), 'README.md': base + disable + example.repeat(2) });
  r.save({ 'README.md': base + example + disable + example });
  assert.deepEqual(rows(r.scan()).map(({ reason }) => reason), ['matched']);
});

test('identical release labels in independent histories cannot cancel each other', (t) => {
  const once = '## 4.2\n';
  const r = repository(t, {
    'a.md': once.repeat(2), 'b.md': once,
    '.betterreadme.json': { documents: ['a.md', 'b.md'].map((path) => ({ kind: 'history', path })) },
  });
  r.save({ 'a.md': once, 'b.md': once.repeat(2) });
  const result = rows(r.scan(), 'history/unique-release');
  assert.deepEqual(result.map((x) => [x.status, x.locations[0].file]), [['new', 'b.md'], ['resolved', 'a.md']]);
  assert.equal(r.run('--base', r.base, '--only-new').status, 1);
});

test('recurring text cannot move a local anchor or a repeated title between existing files', (t) => {
  const page = (heading) => `# Guide\n\n[Setup](#setup)\n\n## ${heading}\n\n## Usage\n`;
  const r = repository(t, {
    'docs/a.md': page('Usage'), 'docs/b.md': page('Setup'), '.betterreadme.json': { include: ['docs'] },
  });
  r.save({ 'docs/a.md': page('Setup'), 'docs/b.md': page('Usage') });
  for (const rule of ['links/anchor-exists', 'structure/heading-unique']) {
    assert.deepEqual(rows(r.scan(), rule).map((x) => [x.status, x.locations[0].file]), [['new', 'docs/b.md'], ['resolved', 'docs/a.md']]);
  }
});

test('a dangling file link cannot prove that a missing relative target was repaired', (t) => {
  const r = repository(t, { 'README.md': readme + '[Read](usage.md)\n' });
  symlinkSync('missing.md', join(r.root, 'usage.md'));
  r.save({});
  assert.equal(rows(r.scan(), 'links/relative-exists')[0].status, 'existing');
});

test('unrecognized license declarations no longer supply positive evidence', (t) => {
  const claims = (license) => ({
    'README.md': readme + '\n## License\n\n' + license + '\n', 'package.json': { license },
  });
  const r = repository(t, { ...claims('Apache-2.0'), LICENSE: 'MIT License\n' });
  r.save(claims('LicenseRef-Custom'));
  const unclear = rows(r.scan(), 'consistency/license-matches');
  assert.equal(unclear.flatMap((x) => x.locations).length, 2);
  assert.ok(unclear.every(({ status }) => status === 'indeterminate'));
  r.save(claims('MIT'));
  assert.ok(rows(r.scan(), 'consistency/license-matches').every(({ status }) => status === 'resolved'));
});

test('an unchanged command moved under a directory change is a loss of evidence', (t) => {
  const r = repository(t, { 'package.json': pkg({ test: 'ok' }), 'CONTRIBUTING.md': '# Help\n', 'sub/file': '' });
  r.save({ 'README.md': readme.replace('npm run ship', 'npm test'),
    'CONTRIBUTING.md': '# Help\n\n```sh\ncd ./sub\n```\n\n' + example });
  const result = r.scan();
  assert.equal(rows(result)[0].status, 'indeterminate');
  const [lost] = result.comparison.coverage.lost;
  assert.equal(lost.previousFile, 'README.md');
  assert.equal(lost.file, 'CONTRIBUTING.md');
  assert.equal(lost.reason, 'changed-directory');
});

test('file-wide findings stay open when just their counts fall', (t) => {
  const section = '> [!NOTE]\n> Wait for the result.\n\n';
  const paragraph = 'The first line of this paragraph\nis continued here.\n\n';
  const r = repository(t, {
    '.betterreadme.json': { options: { maxCallouts: 1 } }, 'README.md': readme + section.repeat(3) + paragraph.repeat(2),
  });
  r.save({ 'README.md': readme + section.repeat(2) + paragraph });
  for (const rule of ['structure/callouts', 'structure/line-wrap']) {
    assert.deepEqual(rows(r.scan(), rule).map((x) => x.status), ['existing']);
  }
});

test('renaming the first of two duplicate paragraphs does not add another copy', (t) => {
  const paragraph = 'A shared paragraph must be long enough to show that renaming the first document can make a different file appear first in the new ordered list of documents.\n';
  const r = repository(t, { '.betterreadme.json': { include: ['docs'] }, 'docs/a.md': paragraph, 'docs/b.md': paragraph });
  r.save({ 'docs/a.md': null, 'docs/z.md': paragraph });
  assert.deepEqual(rows(r.scan(), 'consistency/no-duplication').map((x) => x.status), ['existing']);
});

test('refused entry documents cannot resolve a missing-file finding', (t) => {
  const r = repository(t, { 'README.md': null });
  for (const name of ['README.md', 'CONTRIBUTING.md', 'AGENTS.md', 'SECURITY.md', 'LICENSE']) {
    symlinkSync('../outside', join(r.root, name));
  }
  r.save({});
  const result = r.scan();
  for (const rule of ['readme/exists', 'contributing/exists', 'agents/exists', 'project/security-policy', 'project/license']) {
    assert.equal(rows(result, rule)[0]?.status, 'indeterminate', rule);
  }
});

test('unavailable terms do not resolve missing project policies', (t) => {
  const r = repository(t, { 'package.json': null });
  symlinkSync('../outside', join(r.root, 'package.json'));
  r.save({});
  const result = r.scan();
  for (const rule of ['project/security-policy', 'project/license']) {
    const [change] = rows(result, rule);
    assert.equal(change.status, 'indeterminate', rule);
    assert.equal(change.reason, 'manifest-unavailable', rule);
  }
  r.save({ 'SECURITY.md': 'Private reporting channel', LICENSE: 'MIT License' });
  const corrected = r.scan();
  for (const rule of ['project/security-policy', 'project/license']) {
    assert.equal(rows(corrected, rule)[0]?.status, 'resolved', rule);
  }
});


test('a change of entry point preserves link debt and leaves role-specific checks open', (t) => {
  const r = repository(t, {
    'README.md': 'Plain text [setup](missing.md).\n',
    'CONTRIBUTING.md': 'Read the repository.\n',
    '.betterreadme.json': { include: ['README.md', 'CONTRIBUTING.md'] },
  });
  const head = r.save({ '.github/README.md': readme, '.github/CONTRIBUTING.md': 'Explain a contribution.\n' });
  const result = r.scan();
  assert.deepEqual(result.comparison.selection.removed, []);
  assert.deepEqual(result.comparison.selection.reclassified, [
    { path: 'README.md', from: 'readme', to: 'guide' },
    { path: 'CONTRIBUTING.md', from: 'contributing', to: 'guide' },
  ]);
  assert.deepEqual(rows(result, 'links/relative-exists').map((x) => x.status), ['existing']);
  assert.deepEqual(rows(r.scan({ base: head, head: r.base }), 'links/relative-exists').map((x) => x.status), ['existing']);
  assert.equal(rows(result, 'readme/title')[0].reason, 'role-changed');
  assert.equal(rows(result, 'contributing/checks').find((x) => x.status === 'indeterminate')?.reason, 'role-changed');
  assert.equal(r.run('--base', r.base, '--only-new').status, 0);
});

test('a refused original cannot resolve a copied paragraph', (t) => {
  const paragraph = 'The first setup uses a local copy of the input file to show a reader what changes when the job runs twice in a row.';
  const r = repository(t, {
    '.betterreadme.json': { include: ['docs/a.md', 'docs/b.md'] }, 'docs/a.md': paragraph, 'docs/b.md': paragraph,
  });
  r.write('docs/a.md', null);
  symlinkSync('../outside.md', join(r.root, 'docs/a.md'));
  r.save({});
  const [unreadable] = rows(r.scan(), 'consistency/no-duplication');
  assert.equal(unreadable.status, 'indeterminate');
  assert.equal(unreadable.reason, 'original-unavailable');
  r.write('docs/a.md', null);
  r.save({ 'docs/a.md': 'A new description.\n' });
  assert.equal(rows(r.scan(), 'consistency/no-duplication')[0].status, 'resolved');
});

test('a single new dynamic replacement can move without hiding the loss of coverage', (t) => {
  const dynamic = 'Run `npm run "$TASK"`.\n';
  const r = repository(t, { 'package.json': pkg({}) });
  r.save({ 'README.md': readme.replace(example, 'New introduction.\n\n' + dynamic) });
  const result = r.scan();
  assert.deepEqual(rows(result).map(({ status }) => status), ['indeterminate']);
  assert.deepEqual(result.comparison.coverage.lost.map(({ previousLine, line }) => [previousLine, line]), [[7, 9]]);
  const more = r.save({ 'README.md': readme + dynamic });
  r.save({ 'README.md': readme.replace(example, '') + dynamic });
  const corrected = r.scan({ base: more });
  assert.equal(rows(corrected)[0].status, 'resolved');
  assert.deepEqual(corrected.comparison.coverage.lost, []);
});


test('unreadable context cannot resolve advice about repository and instruction links', (t) => {
  const r = repository(t, {
    'README.md': readme + '[Setup](https://github.com/example/sample/blob/main/setup.md)\n',
    'setup.md': '# Setup\n', 'AGENTS.md': 'Instructions\n', 'package.json': { repository: 'https://github.com/example/sample' },
  });
  for (const name of ['pyproject.toml', 'CONTRIBUTING.md']) symlinkSync('../outside', join(r.root, name));
  r.save({});
  const result = r.scan();
  for (const id of ['links/relative-in-repository', 'readme/agent-instructions']) {
    assert.equal(rows(result, id)[0].status, 'indeterminate', id);
  }
});

test('comparison output escapes untrusted control characters in decoded link paths', (t) => {
  const r = repository(t);
  symlinkSync('../elsewhere', join(r.root, 'outside'), 'dir');
  r.save({ 'README.md': readme + '[Setup](outside/%0A::error::text%1B%5B2K)\n' });
  const result = r.run('--base', r.base, '--only-new');
  assert.match(result.stdout, /Unavailable in head: outside\/%0A::error::text%1B\[2K/);
  assert.doesNotMatch(result.stdout, /\n::error::|\x1B/);
});

test('a linked component manifest supplies evidence in both trees and never borrows root tasks', (t) => {
  const r = repository(t, {
    'client/guide.md': example + '\n```sh\ncd worker\nnpm run missing\n```\n',
    'client/.cursor/rules/start.mdc': example,
    'shared/package.json': pkg({ ship: 'do-not-run' }),
    '.betterreadme.json': { groups: [{ name: 'client', scope: 'client', paths: ['client'] }] },
  });
  symlinkSync('../shared/package.json', join(r.root, 'client/package.json'));
  const base = r.save({});
  const changed = r.save({ 'shared/package.json': pkg({}) });
  const result = r.scan({ base, head: changed });
  const introduced = rows(result).filter(({ status }) => status === 'new');
  assert.equal(introduced.length, 1);
  assert.deepEqual(introduced[0].locations.map(({ file }) => file).sort(),
    ['client/.cursor/rules/start.mdc', 'client/guide.md']);
  assert.ok(result.taskChecks.some(({ scope, reason }) => scope === 'client' && reason === 'changed-directory'));
  r.save({ 'shared/package.json': null });
  const missing = r.scan({ base: changed });
  assert.equal(rows(missing)[0].status, 'indeterminate');
  assert.ok(missing.comparison.selection.unavailable.head.includes('client/package.json'));
});

test('grouped unknown children have a separate command number at each location', (t) => {
  const r = repository(t, {
    '.betterreadme.json': { interfaces: [{ path: 'flags.json', command: 'ferry', format: 'help', version: '2', complete: true }] },
    'flags.json': { command: 'ferry', commands: [{ name: 'get' }], runnable: false, options: [] },
  });
  r.save({ 'README.md': readme + '\n```sh\nferry privatearg && ferry privatearg\n```\n' });
  const result = r.scan();
  const findings = rows(result, 'consistency/command-options');
  assert.equal(findings.length, 1);
  assert.deepEqual(findings[0].locations.map(({ invocation }) => invocation), [1, 2]);
  assert.doesNotMatch(JSON.stringify(result), /privatearg/);
  const output = r.run('--base', r.base, '--only-new');
  assert.equal(output.status, 1);
  assert.match(output.stdout, /README.md:10 \(command 1\)/);
  assert.match(output.stdout, /README.md:10 \(command 2\)/);
  assert.doesNotMatch(output.stdout, /privatearg/);
});

test('ordinary checks honor the user ignore file and command-scope overrides', (t) => {
  const r = repository(t);
  const excludes = join(r.root, 'excluded.txt').replaceAll('\\', '/');
  r.write('excluded.txt', 'AGENTS.md\n');
  r.write('sub/AGENTS.md', 'Local instructions.\n');
  r.git('config', '--file', join(r.root, 'user.conf'), 'core.excludesFile', excludes);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(r.root, 'user.conf') };
  const names = (env) => {
    const run = spawnSync(process.execPath, [cli, '--format', 'json', r.root], { env, encoding: 'utf8' });
    assert.equal(run.status, 1, run.stderr); // the fixture lacks a license
    return JSON.parse(run.stdout).files;
  };
  assert.ok(!names(env).includes('sub/AGENTS.md'));
  r.write('empty.txt', '');
  const extra = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.excludesFile' };
  assert.ok(names({ ...env, ...extra, GIT_CONFIG_VALUE_0: join(r.root, 'empty.txt') }).includes('sub/AGENTS.md'));
  assert.ok(!names({ ...env, ...extra, GIT_CONFIG_VALUE_0: excludes }).includes('sub/AGENTS.md'));
});

test('a command in a submodule cannot inherit root tasks, even through a local link', (t) => {
  const r = repository(t);
  symlinkSync('engine', join(r.root, 'shortcut'), 'dir');
  const moved = (path) => '```sh\ncd ' + path + '\nnpm run build\n```\n\n';
  r.write('README.md', readme + moved('engine') + moved('shortcut') + '[Start](./shortcut/start.md)\n');
  r.git('add', 'README.md', 'shortcut');
  r.git('update-index', '--add', '--cacheinfo', '160000,' + r.base + ',engine');
  r.git('commit', '--quiet', '-m', 'link a component');
  const result = r.scan();
  assert.deepEqual(result.taskChecks.slice(1).map((row) => row.reason),
    ['changed-directory', 'changed-directory']);
  assert.deepEqual(rows(result), []);
  assert.deepEqual(rows(result, 'links/relative-exists'), []);
});

test('a file replacing a directory breaks links through the old directory', (t) => {
  const r = repository(t, { 'README.md': readme + '\n[Start](./docs/start.md)\n', 'docs/start.md': '# Start\n' });
  rmSync(join(r.root, 'docs'), { recursive: true });
  r.save({ docs: 'This is a file.\n' });
  assert.equal(rows(r.scan(), 'links/relative-exists')[0]?.status, 'new');
  assert.equal(r.run('--base', r.base, '--only-new').status, 1);
});

test('editing word and emphasis counts leaves the earlier findings open', (t) => {
  const text = (n) => readme + '\nMore than a few words ' + 'can be removed '.repeat(n) + 'here.\n';
  const instructions = (n) => '# Notes\n\n' + 'You MUST record the result. '.repeat(n) + '\n';
  const r = repository(t, { 'README.md': text(40), 'AGENTS.md': instructions(10) });
  r.save({ 'README.md': text(30), 'AGENTS.md': instructions(8) });
  const result = r.scan();
  for (const rule of ['style/paragraph-length', 'style/sentence-length', 'agents/emphasis']) {
    assert.deepEqual(rows(result, rule).map((x) => x.status), ['existing'], rule);
  }
  assert.equal(r.run('--base', r.base, '--only-new', '--fail-on', 'info').status, 0);
});

test('shifting repeated instructions preserves the order of findings and skips', (t) => {
  const cmd = 'npm run ship\n';
  const text = readme.replace(example, '') + '```sh\n' + cmd.repeat(2) + 'cd ./sub\n' + cmd + '```\n';
  const r = repository(t, { 'README.md': text, 'sub/data': '', 'package.json': pkg({}) });
  for (const shift of [5, 2, 1]) {
    r.save({ 'README.md': '\n'.repeat(shift) + text });
    const result = r.scan();
    assert.deepEqual(result.comparison.coverage.lost, []);
    const [change] = rows(result);
    assert.equal(change.status, 'existing');
    assert.equal(change.locations.length, 2);
    assert.ok(change.locations.every((where) => where.line === where.previous.line + shift));
  }
});

test('missing objects and unreadable content stop comparisons and give a useful error', (t) => {
  const r = repository(t);
  const hash = r.git('rev-parse', 'HEAD:README.md');
  const file = join(r.root, '.git', 'objects', hash.slice(0, 2), hash.slice(2));
  const assertUnavailable = (pattern) => {
    assert.throws(() => r.scan(), (error) => error instanceof ConfigError && pattern.test(error.message));
    const check = r.run('--base', r.base, '--format', 'json');
    assert.equal(check.status, 2, check.stderr);
    const { comparison } = JSON.parse(check.stdout);
    assert.equal(comparison.status, 'unavailable');
    assert.match(comparison.reason, pattern);
  };
  rmSync(file, { force: true });
  assertUnavailable(/missing|unavailable|object/i);
  // A readable header allows a tree listing. The short payload fails
  // only on demand, when readText would otherwise swallow the error.
  writeFileSync(file, deflateSync(Buffer.from('blob ' + Buffer.byteLength(readme) + '\0short')));
  assert.match(r.git('ls-tree', '-l', 'HEAD', 'README.md'), new RegExp(' ' + Buffer.byteLength(readme) + '\\t'));
  assertUnavailable(/required local blob/i);
});

test('a Git timeout cannot silently replace a directory check or leave a partial comparison', (t) => {
  const r = repository(t);
  const configured = repository(t, { '.betterreadme.json': {} });
  const original = execFileSync;
  let operation = 'ls-files';
  const mock = t.mock.method(childProcess, 'execFileSync', (command, args, options) => {
    if (command === 'git' && args.includes(operation)) {
      throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
    }
    return original(command, args, options);
  });
  try {
    syncBuiltinESMExports();
    assert.throws(() => check(r.root), /timed out.*ls-files/);
    operation = 'rev-parse';
    assert.throws(() => r.scan(), /timed out.*rev-parse/);
    operation = 'cat-file';
    assert.throws(() => r.scan(), /timed out.*cat-file/);
    assert.throws(() => configured.scan(), /timed out.*cat-file/);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('different measurements keep their own messages in the comparison', (t) => {
  const r = repository(t);
  const text = (words) => 'Content ' + 'word '.repeat(words - 2) + 'ends.\n\n';
  r.save({ 'README.md': readme + '\n' + text(96) + text(114) });
  const result = r.scan();
  for (const rule of ['style/paragraph-length', 'style/sentence-length']) {
    assert.deepEqual(rows(result, rule).map((row) => row.message.match(/ has (\d+) words/)[1]), ['96', '114']);
  }
});

test('changing only a hidden comment or key body introduces a new security finding without disclosing it', (t) => {
  const block = (value) => '# Instructions\n\n<!--\nA private note ' + value
    + '\n-->\n\n```text\n-----BEGIN PRIVATE KEY-----\n' + 'x'.repeat(52)
    + '\n' + value.repeat(8) + '\n-----END PRIVATE KEY-----\n```\n';
  const r = repository(t, { 'AGENTS.md': block('oldValue') });
  r.save({ 'AGENTS.md': block('newValue') });
  const result = r.scan();
  for (const rule of ['security/hidden-comment', 'security/secret']) {
    assert.deepEqual(rows(result, rule).map((x) => x.status), ['new', 'resolved']);
  }
  assert.doesNotMatch(JSON.stringify(result), /oldValue|newValue|x{30}/);
  const cli = r.run('--base', r.base, '--only-new');
  assert.equal(cli.status, 1);
  assert.doesNotMatch(cli.stdout, /oldValue|newValue|x{30}/);
});

test('swapping broken blocks between existing pages cannot hide the new defect', (t) => {
  const a = 'docs/a.md';
  const b = 'docs/b.md';
  const blocks = '```\ntext\n```\n\n```sh\necho unclosed\n';
  const r = repository(t, { '.betterreadme.json': { include: ['docs'] }, [a]: blocks, [b]: 'Plain\n' });
  r.save({ [a]: 'Done\n', [b]: blocks.replace('unclosed', 'other') });
  const result = r.scan();
  for (const rule of ['code/fence-closed', 'code/language']) {
    assert.deepEqual(rows(result, rule).map((x) => [x.status, x.locations[0].file]), [['new', b], ['resolved', a]]);
  }
  const broken = r.save({ [a]: '<pre>\nwrong\n', [b]: 'Done\n' });
  r.save({ [a]: 'Fixed\n', [b]: '<pre>\nother\n' });
  assert.deepEqual(rows(r.scan({ base: broken }), 'code/unread').map((x) => x.status), ['new', 'resolved']);
});

test('losing a shell block leaves both passing and failing examples unverified', (t) => {
  const commands = 'npm run ship\nnpm run missing\nferry --wrong\n';
  const shell = (prefix) => readme.replace(example, '') + '```sh\n' + prefix + commands + '```\n';
  const r = repository(t, {
    'README.md': shell(''), 'options.json': { options: { quiet: { type: 'boolean' } } },
    '.betterreadme.json': { interfaces: [{ path: 'options.json', command: 'ferry', format: 'parseArgs', version: '2', complete: true }] },
  });
  const hidden = r.save({ 'README.md': shell('cat <<EOF\nexample\nEOF\n') });
  const result = r.scan();
  assert.match(r.run('--base', r.base, '--only-new').stdout, /New unread range: README\.md:8-13 \(shell\)/);
  for (const rule of [taskRule, 'consistency/command-options']) {
    assert.deepEqual(rows(result, rule).map((x) => [x.status, x.reason]), [['indeterminate', 'content-unread']]);
  }
  assert.deepEqual(result.comparison.coverage.lost.map((x) => x.previousLine).sort((a, b) => a - b), [8, 9, 10]);
  assert.ok(result.comparison.coverage.lost.every((x) => x.reason === 'content-unread' && x.line === 8));
  r.save({ 'README.md': shell('cat <<EOF\nexample\nEOF\n') + '\n' + example });
  assert.deepEqual(r.scan({ base: hidden }).comparison.coverage.lost, []);
});

test('a new unread range does not turn a link or a task into a repair', (t) => {
  const line = '[Broken](./missing.md) and run `npm run missing`.\n';
  const r = repository(t, { 'README.md': readme + '\n' + line });
  for (const gap of ['<pre>\n', '<!--\n', 'x'.repeat(20001) + ' ', '```text\n']) {
    r.save({ 'README.md': readme + '\n' + gap + line });
    const result = r.scan();
    for (const rule of ['links/relative-exists', taskRule]) {
      assert.deepEqual(rows(result, rule).map((x) => x.reason), ['content-unread']);
    }
    assert.equal(result.comparison.coverage.lost.length, 1);
    assert.deepEqual(result.comparison.coverage.unread.map((x) => [x.file, x.line, x.kind]), [['README.md', 9, 'markup']]);
  }
  const unread = r.save({ 'README.md': readme + '\n' + line + '\n<pre>\nend\n' });
  r.save({ 'README.md': readme + '\n<pre>\nend\n' });
  assert.equal(rows(r.scan({ base: unread }))[0].status, 'resolved');
});

test('a continuing version mismatch keeps its status and its current measurements', (t) => {
  const config = { documents: [{ path: 'past.md', kind: 'history', versionSource: 'package.json' }] };
  const r = repository(t, { '.betterreadme.json': config, 'past.md': '## 4.2\n', 'package.json': { version: '4.3' } });
  r.save({ 'package.json': { version: '4.4' } });
  const result = rows(r.scan(), 'history/current-version');
  assert.deepEqual(result.map((x) => x.status), ['existing']);
  assert.match(result[0].message, /4\.4/);
  const matched = r.save({ 'package.json': { version: '4.2' } });
  assert.equal(rows(r.scan(), 'history/current-version')[0].status, 'resolved');
  assert.equal(rows(r.scan({ base: matched, head: r.base }), 'history/current-version')[0].status, 'new');
});

test('a replaced group folder is unavailable while other checks still run', (t) => {
  const r = repository(t, { '.betterreadme.json': { groups: [{ name: 'guides', paths: ['docs'] }] },
    'docs/start.md': '[Broken](./missing.md)\n', 'README.md': readme + '\n[Start](./docs/start.md)\n' });
  rmSync(join(r.root, 'docs'), { recursive: true });
  r.save({ docs: 'Now a file.\n' });
  const result = r.scan();
  assert.deepEqual(result.comparison.selection.unavailable.head, ['docs']);
  assert.deepEqual(rows(result, 'links/relative-exists').map((x) => x.status), ['new', 'indeterminate']);
});

test('unrelated callout counts are not printed as one measurement', (t) => {
  const r = repository(t, { '.betterreadme.json': { include: ['docs'] }, 'docs/index.md': '# Start\n' });
  const section = '> [!NOTE]\n> Wait for the result.\n\n';
  r.save({ 'docs/a.md': section.repeat(3), 'docs/b.md': section.repeat(7) });
  const result = rows(r.scan(), 'structure/callouts');
  assert.deepEqual(result.map((row) => row.message.match(/\d+/)[0]).sort(), ['3', '7']);
});

test('a link can lose a document scope and leave a contribution policy unreadable', (t) => {
  const r = repository(t, { '.betterreadme.json': { groups: [{ name: 'client', scope: 'client', paths: ['README.md'] }] },
    'client/package.json': pkg({}), 'CONTRIBUTING.md': '# Contributing\n\nPropose a change.\n' });
  rmSync(join(r.root, 'README.md'));
  r.write('start.md', readme);
  symlinkSync('start.md', join(r.root, 'README.md'));
  symlinkSync('../outside.md', join(r.root, 'AI_POLICY.md'));
  r.save({});
  const result = r.scan();
  assert.deepEqual(rows(result).map((x) => [x.status, x.reason]), [['indeterminate', 'scope-changed']]);
  assert.deepEqual(rows(result, 'contributing/ai-policy').map((x) => [x.status, x.reason]), [['indeterminate', 'policy-unavailable']]);
});

test('comparison ignores inherited locations and refuses a resolvable short ref', (t) => {
  const r = repository(t);
  const other = repository(t, { 'CONTRIBUTING.md': 'Other\n' });
  other.git('branch', 'subject');
  assert.equal(other.scan({ base: 'refs/heads/subject' }).comparison.base, other.base);
  assert.throws(() => other.scan({ base: 'subject' }), /explicit ref or HEAD/);
  const dir = join(r.root, '.git');
  const locations = { GIT_DIR: dir, GIT_WORK_TREE: r.root, GIT_INDEX_FILE: join(dir, 'index'),
    GIT_COMMON_DIR: dir, GIT_OBJECT_DIRECTORY: join(dir, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: join(dir, 'objects') };
  const result = spawnSync(process.execPath, [cli, '--base', 'HEAD', '--format', 'json', other.root], {
    env: { ...process.env, ...locations }, encoding: 'utf8',
  });
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.comparison.base, other.base);
  assert.ok(report.files.includes('CONTRIBUTING.md'));
  const empty = mkdtempSync(join(tmpdir(), 'br-empty-'));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  assert.throws(() => compare(empty, { base: 'HEAD' }), /Git cannot open/);
});

test('an instruction link can change the reporting path without changing the source', (t) => {
  const page = '# Contributing\n\n## Setup\n\n## Setup\n\n```\nRead this example.\n```\n\n```text\nUnclosed.\n';
  const r = repository(t, { 'CONTRIBUTING.md': page });
  symlinkSync('CONTRIBUTING.md', join(r.root, 'AGENTS.md'));
  const linked = r.save({});
  for (const [result, from, to] of [[r.scan(), 'CONTRIBUTING.md', 'AGENTS.md'],
    [r.scan({ base: linked, head: r.base }), 'AGENTS.md', 'CONTRIBUTING.md']]) {
    for (const rule of ['code/fence-closed', 'structure/heading-unique', 'code/language']) {
      const changes = rows(result, rule);
      assert.deepEqual(changes.map((x) => x.status), ['existing'], rule);
      assert.equal(changes[0].locations[0].file, to);
      assert.equal(changes[0].locations[0].previous.file, from);
    }
  }
  assert.equal(r.run('--base', r.base, '--only-new').status, 0);
});

test('the single-source repair is resolved only for an available target', (t) => {
  const r = repository(t, { 'AGENTS.md': 'Shared instructions.\n', 'CLAUDE.md': 'Another procedure.\n' });
  for (const [target, status] of [['AGENTS.md', 'resolved'], ['../outside.md', 'indeterminate']]) {
    const path = join(r.root, 'CLAUDE.md');
    rmSync(path);
    symlinkSync(target, path);
    r.save({});
    assert.deepEqual(rows(r.scan(), 'agents/single-source').map((x) => x.status), [status]);
  }
});

test('a lost project identity cannot resolve advice about repository links', (t) => {
  const r = repository(t, {
    'README.md': readme + '[Setup](https://github.com/example/sample/blob/main/setup.md)\n',
    'setup.md': '# Setup\n', 'package.json': { repository: 'https://github.com/example/sample' },
  });
  for (const pkg of [null, '{', {}]) {
    r.save({ 'package.json': pkg });
    const [item] = rows(r.scan(), 'links/relative-in-repository');
    assert.equal(item.status, 'indeterminate');
    assert.equal(item.reason, 'project-identity-unavailable');
  }
});

test('inline paths stay out of comparisons while relative links remain actionable', (t) => {
  const r = repository(t, { 'src/index.mjs': '' });
  r.save({ 'README.md': readme + '\nThe parser lives in `src/missing.mjs`.\n\n[Guide](./missing.md)\n' });
  const rule = 'consistency/paths-exist';
  assert.ok(check(r.root).findings.some((x) => x.rule === rule));
  const result = r.scan();
  assert.deepEqual(rows(result, rule), []);
  assert.equal(rows(result, 'links/relative-exists')[0].status, 'new');
  assert.match(result.comparison.limitations.join(' '), /inline paths?.*ignore/i);
  r.write('.gitignore', 'src/\n');
  assert.deepEqual(r.scan(), result);
});

test('manifest shorthand identifies hosted routes and local links without treating local remotes as hosts', (t) => {
  const r = repository(t, { 'setup.md': '# Setup\n' });
  const doc = readme + '[Current](https://github.com/org/ferry/blob/main/setup.md)\n[Old](/org/ferry/blob/v2/older.md)\n';
  for (const repository of ['github:org/ferry', 'org/ferry', { url: 'github:org/ferry.git' }]) {
    r.save({ 'README.md': doc, 'package.json': { repository } });
    const report = r.scan();
    assert.deepEqual(rows(report, 'links/relative-exists'), []);
    assert.equal(rows(report, 'links/relative-in-repository')[0]?.status, 'new');
    assert.ok(!check(r.root).findings.some((x) => x.rule === 'links/relative-exists'));
  }
  r.git('remote', 'add', 'origin', 'org/ferry');
  r.save({ 'package.json': {} });
  assert.ok(check(r.root).findings.some((x) => x.rule === 'links/relative-exists'));
  assert.ok(rows(r.scan(), 'links/relative-exists').length);
});

test('persistent advice keeps its identity when a companion document or a partial repair changes the wording', (t) => {
  const r = repository(t, { 'CLAUDE.md': '# Notes\n' });
  const first = r.save({ 'AGENTS.md': 'Shared instructions.\n', 'CONTRIBUTING.md': '# Contributing\n' });
  const introduced = r.scan();
  for (const rule of ['agents/single-source', 'readme/contributing', 'readme/agent-instructions']) {
    assert.deepEqual(rows(introduced, rule).map((x) => x.status), ['existing'], rule);
  }
  assert.match(rows(introduced, 'readme/contributing')[0].message, /No link/);
  r.save({ 'CONTRIBUTING.md': '# Contributing\n\n## Testing\n\nRun the checks.\n' });
  const checks = rows(r.scan({ base: first }), 'contributing/checks');
  assert.deepEqual(checks.map((x) => x.status), ['existing']);
  assert.match(checks[0].message, /No command/);
});

test('unread inline shell examples keep their previous checks open while ordinary prose remains quiet', (t) => {
  const r = repository(t, { 'README.md': readme + '\nRun `npm run missing`.\n' });
  r.save({ 'README.md': readme.replace('npm run ship', 'npm run ship <<EOF') + '\nRun `npm run missing <<EOF`.\n'
    + "\nThe word `isn't` is quoted. A function `open(` is mentioned.\n" });
  const result = r.scan();
  assert.equal(rows(result)[0].status, 'indeterminate');
  assert.equal(rows(result)[0].reason, 'content-unread');
  assert.deepEqual(result.comparison.coverage.unread.map((x) => [x.line, x.end]), [[7, 7], [9, 9]]);
  assert.deepEqual(result.comparison.coverage.lost.map((x) => [x.previousLine, x.line]), [[7, 7], [9, 9]]);
});

test('removed commands need the manifest, version and inventory to demonstrate a repair', (t) => {
  const r = repository(t, {
    'README.md': readme + '\nRun `ferry --wrong`.\n',
    'package.json': { version: '4.3', scripts: {} },
    'options.json': { options: { quiet: { type: 'boolean' } } },
    '.betterreadme.json': { groups: [{ name: 'client', scope: '.', version: '4.3', paths: ['README.md'] }],
      interfaces: [{ group: 'client', path: 'options.json', command: 'ferry', format: 'parseArgs', version: '4.3', complete: true }] },
  });
  r.save({ 'README.md': readme.replace(example, 'Ready.\n'), 'package.json': null, 'options.json': null });
  const result = r.scan();
  assert.equal(rows(result)[0].reason, 'manifest-unavailable');
  assert.equal(rows(result, 'consistency/command-options')[0].reason, 'inventory-unavailable');
  r.save({ 'package.json': { version: '4.4', scripts: {} } });
  assert.equal(rows(r.scan())[0].reason, 'version-unverified');
});

test('a missing explicit reference never falls back to a tag with that spelling', (t) => {
  const r = repository(t);
  r.git('update-ref', 'refs/tags/refs/heads/gone', 'HEAD');
  assert.throws(() => r.scan({ base: 'refs/heads/gone' }), /unavailable locally/);
  const added = r.save({ 'README.md': readme + '\nDone.\n' });
  r.git('update-ref', 'refs/heads/gone', added);
  assert.equal(r.scan({ base: 'refs/heads/gone' }).comparison.base, added);
  assert.equal(r.scan({ base: 'refs/tags/refs/heads/gone' }).comparison.base, r.base);
});

test('the published workflow summary accepts real reports and rejects incomplete or malformed ones', (t) => {
  const yaml = readFileSync(new URL('../examples/compare.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const program = yaml.split("<<'SUMMARY'\n")[1].split('\n          SUMMARY')[0].replace(/^          /gm, '');
  const r = repository(t);
  const source = r.run('--base', r.base, '--only-new', '--format', 'json');
  const data = JSON.parse(source.stdout);
  const summarize = (content) => {
    const file = join(r.root, 'report.json');
    writeFileSync(file, content);
    return spawnSync(process.execPath, ['-', file], { input: program, encoding: 'utf8' });
  };
  const ok = summarize(source.stdout);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /new 0/);
  for (const bad of [source.stdout.slice(0, -3), '{"comparison":{"status":"unavailable"}}', '{}']) {
    assert.equal(summarize(bad).status, 2);
  }
  delete data.comparison.coverage.unread;
  assert.equal(summarize(JSON.stringify(data)).status, 2);
  data.comparison.coverage.unread = [];
  data.comparison.coverage.head.skipped = 'untrusted text';
  const invalid = summarize(JSON.stringify(data));
  assert.equal(invalid.status, 2);
  assert.doesNotMatch(invalid.stdout + invalid.stderr, /untrusted text/);
});
