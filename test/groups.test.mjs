import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

import { check, ConfigError, loadConfig, validateConfig } from '../src/engine.mjs';
import { loadProject } from '../src/project.mjs';

const cli = join(import.meta.dirname, '..', 'bin', 'betterreadme.mjs');
const base = mkdtempSync(join(tmpdir(), 'br-groups-'));
after(() => rmSync(base, { recursive: true, force: true }));
function fixture(files) {
  const root = mkdtempSync(join(base, 'project-'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

const group = { name: 'client', paths: ['client'], scope: 'client' };
const task = (report) => report.findings.filter(({ rule }) => rule === 'consistency/commands-exist');

test('each package owns its scripts, documented paths and scope', () => {
  const root = fixture({
    'package.json': '{"scripts":{"root":"run"}}',
    'client/package.json': '{"version":"4.2","scripts":{"ui":"run"}}',
    'client/src/test.js': '', 'src/other.js': '',
    'client/AGENTS.md': 'Run `npm run ui`. See `src/test.js`.\n',
    'client/help.md': 'Run `npm run root`. See `src/other.js`.\n',
    'worker/package.json': '{"scripts":{"root":"run"}}',
    'worker/AGENTS.md': 'Run `npm run root`.\n',
  });
  assert.equal(check(root).taskChecks[0].reason, 'nested-instructions');
  const result = check(root, { groups: [group, { name: 'worker', paths: ['worker'], scope: 'worker' }] });
  assert.deepEqual(task(result).map(({ file }) => file), ['client/help.md']);
  assert.match(task(result)[0].message, /package\.json in client/);
  assert.deepEqual(result.findings.filter(({ rule }) => rule === 'consistency/paths-exist').map(({ file }) => file), ['client/help.md']);
  assert.deepEqual(result.taskChecks.filter(({ status }) => status === 'declared').map(({ scope }) => scope).sort(), ['client', 'worker']);
  const mismatched = check(root, { groups: [{ ...group, version: '4.3', language: 'fr', platform: 'server' }] });
  assert.deepEqual(task(mismatched), []);
  assert.equal(mismatched.taskChecks.find(({ file }) => file === 'client/help.md').reason, 'version-unverified');
  assert.equal(mismatched.documents.find(({ path }) => path === 'client/help.md').language, 'fr');
  assert.equal(task(check(root, { groups: [{ ...group, version: '4.2' }] })).length, 1);
});

test('missing local evidence never falls back to root evidence', () => {
  const root = fixture({
    'package.json': '{}', 'client/AGENTS.md': 'Run `npm run custom`.\n',
    'client/ref.md': 'Run `make custom`.\n',
  });
  const result = check(root, { groups: [group] });
  assert.deepEqual(task(result), []);
  assert.deepEqual(result.taskChecks.map(({ reason }) => reason), ['no-manifest', 'no-manifest']);
  const unscoped = check(root, { groups: [{ name: 'auto', paths: ['client/AGENTS.md'] }] });
  assert.equal(unscoped.taskChecks[0].reason, 'nested-instructions');
});

test('a root-only ignore entry leaves nested skills and references available', () => {
  const root = fixture({
    '.gitignore': '/tool\nprivate/\n', 'tool/old.md': 'Ignore\n',
    'lib/tool/skills/run/SKILL.md': '# Run\n\n<!-- note -->\n',
    'lib/tool/skills/run/ref/usage.md': '# Usage\n',
    'lib/tool/skills/run/private/sample.md': 'Ignore\n',
    'lib/tool/skills/run/vendor/other.md': 'Ignore\n',
    'lib/tool/skills/run/temp.md': 'Ignore\n', 'other.md': '# Outside\n',
  });
  const groups = [{ name: 'skills', paths: ['lib/tool/skills'], exclude: ['lib/tool/skills/run/temp.md'] }];
  const output = check(root, { groups });
  assert.deepEqual(output.files, ['lib/tool/skills/run/SKILL.md', 'lib/tool/skills/run/ref/usage.md']);
  assert.ok(output.findings.some(({ rule }) => rule === 'security/hidden-comment'));
  assert.deepEqual(output.selection.counts, { 'ignored-or-unlisted': 1, 'skipped-folder': 1, 'excluded-by-group': 1, 'not-selected': 1 });
  assert.equal(spawnSync('git', ['init', '--quiet', root]).status, 0);
  const withGit = check(root, { groups });
  assert.equal(withGit.selection.source, 'git');
  assert.deepEqual(withGit.files, output.files);
});

test('overlapping groups are rejected and a group exclusion leaves automatic coverage in place', () => {
  const root = fixture({ 'client/AGENTS.md': '# Agent\n', 'client/guide.md': '# Guide\n' });
  assert.throws(() => check(root, { groups: [group, { name: 'other', paths: ['client/guide.md'] }] }), /Ambiguous document/);
  const selected = check(root, { groups: [{ ...group, paths: ['client', 'client/guide.md'], exclude: ['client/AGENTS.md'] }] });
  assert.equal(selected.documents.length, 2);
  assert.equal(selected.documents[0].kind, 'agent');
  assert.equal(selected.documents[0].group, undefined);
  assert.equal(selected.selection.excluded[0].group, 'client');
  for (const groups of [null, {}, [null], [group, group], [{ ...group, paths: [] }], [{ ...group, paths: ['../out'] }],
    [{ ...group, exclude: ['../elsewhere'] }], [{ ...group, scope: '/tmp' }], [{ ...group, extra: 2 }], [{ ...group, language: 4 }]]) {
    assert.throws(() => validateConfig({ groups }), ConfigError);
  }
});

test('linked folders, manifests, policies and paths outside a project cannot become scopes', () => {
  const outside = fixture({ 'package.json': '{"scripts":{"other":"run"}}', 'test.md': '# Outside\n' });
  const root = fixture({ 'client/help.md': 'Run `npm run build`.\n', 'client/data.json': '{}' });
  assert.throws(() => check(root, { groups: [{ ...group, paths: ['client/data.json'] }] }), /needs a local Markdown document/);
  assert.throws(() => check(root, { groups: [{ ...group, scope: 'client/help.md' }] }), /local directory/);
  symlinkSync(outside, join(root, 'client/other'), 'dir');
  symlinkSync(join(outside, 'package.json'), join(root, 'client/package.json'));
  symlinkSync(join(outside, 'package.json'), join(root, '.betterreadme.json'));
  assert.throws(() => loadConfig(root), ConfigError);
  const result = check(root, { groups: [group] });
  assert.equal(result.taskChecks[0].reason, 'incomplete-manifest');
  assert.deepEqual(result.files, ['client/help.md']);
  assert.equal(result.selection.counts['link-or-unreadable'], 2);
  for (const bad of [{ scope: 'client/other' }, { paths: ['client/other/test.md'] }, { paths: ['client/other'] },
    { paths: ['client/package.json'] }, { scope: 'client/missing' }]) {
    assert.throws(() => check(root, { groups: [{ ...group, ...bad }] }), ConfigError);
  }
});

test('explanations count exclusions and bound the human examples', () => {
  const files = Object.fromEntries(Array.from({ length: 270 }, (_, i) => [`outside/${i}.md`, 'Outside\n']));
  const root = fixture({ ...files, 'client/guide.md': 'Read it.\n', '.betterreadme.json': JSON.stringify({ groups: [group] }) });
  const report = check(root, loadConfig(root));
  assert.equal(report.selection.counts['not-selected'], 270);
  assert.equal(report.selection.truncated, true);
  assert.equal(report.selection.excluded.length, 250);
  const output = spawnSync(process.execPath, [cli, '--explain', root], { encoding: 'utf8' });
  assert.match(output.stdout, /Selected client\/guide\.md \(guide, client, scope=client\)/);
  assert.match(output.stdout, /Exclusion list truncated/);
});

test('same-folder aliases inherit their group, cross-folder aliases keep both contexts', () => {
  const paragraph = 'The project guide explains the difference between the root checks and the checks that each individual component requires before a contributor can submit a patch.\n';
  const root = fixture({ 'package.json': '{}', 'AGENTS.md': paragraph + '\nRun `npm run missing`.\n' });
  symlinkSync('AGENTS.md', join(root, 'CLAUDE.md'));
  const all = check(root, { groups: [{ name: 'all', paths: ['.'], scope: '.' }] });
  assert.equal(task(all).length, 1);
  assert.equal(all.documents.find(({ path }) => path === 'CLAUDE.md').aliasOf, 'AGENTS.md');
  assert.equal(all.findings.filter(({ rule }) => rule === 'consistency/no-duplication').length, 0);
  const other = fixture({
    'package.json': '{}', 'client/AGENTS.md': 'Run `npm run missing`. Read [setup](help.md).\n', 'client/help.md': '# Setup\n',
  });
  symlinkSync('client/AGENTS.md', join(other, 'AGENTS.md'));
  const both = check(other);
  assert.equal(task(both)[0].file, 'AGENTS.md');
  assert.ok(!both.findings.some(({ rule }) => rule === 'links/relative-exists'));
});

test('hidden component folders and nested skills need explicit working directories', () => {
  const root = fixture({
    'package.json': '{}', '.components/ui/AGENTS.md': 'Run `npm run ui`.\n',
    'client/skills/first/SKILL.md': 'Run `npm run ui`.\n', 'client/package.json': '{"scripts":{"ui":"run"}}',
  });
  const result = check(root, { groups: [{ name: 'skills', paths: ['client/skills'] }] });
  assert.deepEqual(result.taskChecks.map(({ reason }) => reason), ['nested-instructions', 'nested-instructions']);
  assert.equal(check(root, { groups: [group] }).taskChecks.filter(({ status }) => status === 'declared').length, 1);
});

test('a partial task inventory or unreadable linked page leaves evidence open', () => {
  const large = ' '.repeat(4 * 1024 * 1024 + 1);
  const root = fixture({
    'client/mise.toml': '[tasks.main]\nrun = "true"\n' + large, 'client/mise-tasks/other': '',
    'client/help.md': 'Run `mise run main`. Read [setup](../big.md#start).\n',
    'big.md': large, 'client/large.md': large,
  });
  const result = check(root, { groups: [group] });
  assert.equal(result.taskChecks[0].reason, 'incomplete-manifest');
  assert.deepEqual(task(result), []);
  assert.equal(result.selection.counts['anchor-unavailable'], 1);
  assert.equal(result.selection.counts['unreadable-or-large'], 1);
  assert.equal(result.selection.excluded.find(({ path }) => path === 'client/large.md').group, 'client');
  assert.equal(result.selection.counts['not-selected'], undefined);
});

test('an explicit scope controls inline paths and simple ignore entries without Git', () => {
  const root = fixture({
    'client/src/main.js': '', 'manual/src/missing.js': '', 'client/private/ok.js': '',
    'manual/page.md': 'Read `src/missing.js` and `private/code.js`.\n', '.gitignore': '/client/private/\n',
  });
  const result = check(root, { groups: [{ ...group, paths: ['manual'] }] });
  const found = result.findings.filter(({ rule }) => rule === 'consistency/paths-exist');
  assert.equal(found.length, 1);
  assert.match(found[0].message, /src\/missing/);
});

test('version evidence is visible even on pages with no task', () => {
  const config = { groups: [{ ...group, version: '4.2' }] };
  const root = fixture({
    'client/page.md': '# Page\n', 'client/package.json': '{"version":"4.2.0"}',
    '.betterreadme.json': JSON.stringify(config),
  });
  assert.equal(check(root, config).selection.groups[0].status, 'mismatch');
  const output = spawnSync(process.execPath, [cli, '--explain', root], { encoding: 'utf8' });
  assert.match(output.stdout, /requested version 4\.2: mismatch/);
});

test('a project alias can select a root group without following linked children', () => {
  const root = fixture({ 'client/help.md': '# Setup\n' });
  const alias = join(base, 'alias');
  symlinkSync(root, alias, 'dir');
  symlinkSync('client', join(root, 'duplicate'), 'dir');
  const r = check(alias, { groups: [{ name: 'all', paths: ['.'] }] });
  assert.deepEqual(r.files, ['client/help.md']);
  assert.ok(r.selection.excluded.some(({ path, reason }) => path === 'duplicate' && reason === 'link-or-unreadable'));
});

test('selection reports refusals from a version lookup even when task rules are off', () => {
  const root = fixture({ 'client/help.md': '# Setup\n' });
  symlinkSync('../../external.json', join(root, 'client/package.json'));
  const r = check(root, {
    groups: [{ ...group, version: '4.2' }],
    rules: { 'consistency/commands-exist': 'off', 'consistency/paths-exist': 'off' },
  });
  assert.equal(r.selection.groups[0].status, 'unavailable');
  assert.ok(r.unavailable.includes('client/package.json'));
});


test('an excluded instruction alias keeps independent checks at the root', () => {
  const root = fixture({
    'CLAUDE.md': 'Run `npm run missing`.\n', 'package.json': '{}',
    'client/package.json': '{"scripts":{"missing":"do-not-run"}}',
  });
  symlinkSync('CLAUDE.md', join(root, 'AGENTS.md'));
  for (const settings of [{ paths: ['.'], exclude: ['AGENTS.md'] }, { paths: ['CLAUDE.md'] }]) {
    const r = check(root, { groups: [{ ...group, ...settings }] });
    assert.equal(r.selection.groups[0].files, 1);
    assert.deepEqual(r.documents.find((doc) => doc.path === 'AGENTS.md'), { path: 'AGENTS.md', kind: 'agent' });
    assert.deepEqual(task(r).map(({ file }) => file), ['AGENTS.md']);
    assert.ok(r.taskChecks.some(({ scope, status }) => scope === 'client' && status === 'declared'));
  }
});

test('selected instruction names keep their security rules regardless of case and component', () => {
  const instructions = ['client/agents.md', 'client/skills/a/skill.md', 'client/.claude/rules/a.md',
    'client/.github/copilot-instructions.md', 'client/.github/instructions/x.instructions.md'];
  const root = fixture(Object.fromEntries(instructions.map((file) => [file, '<!-- local instructions -->\nRun `worker --yolo`.\n'])));
  const result = check(root, { groups: [group] });
  assert.equal(result.documents.length, instructions.length);
  for (const { path, kind } of result.documents) {
    assert.equal(kind, 'agent');
    for (const id of ['security/hidden-comment', 'security/unsafe-instruction']) {
      assert.ok(result.findings.some(({ file, rule }) => file === path && rule === id), path + ' ' + id);
    }
    assert.throws(() => check(root, { groups: [group], documents: [{ path, kind: 'template' }] }), /already has a documentation role/);
  }
});

test('a plain include keeps root tasks for skills in hidden and visible folders', () => {
  const paths = ['skills/SKILL.md', '.agents/skills/x/SKILL.md', '.claude/skills/x/SKILL.md'];
  const root = fixture({ 'package.json': '{}', ...Object.fromEntries(paths.map((path) => [path, 'Run `npm run missing`.\n'])) });
  assert.deepEqual(task(check(root, { include: paths })).map(({ file }) => file).sort(), [...paths].sort());
  assert.equal(task(check(root, { groups: [{ name: 'nested', paths }] })).length, 0);
});

test('a group never claims version evidence for unscoped component instructions', () => {
  const config = { groups: [{ name: 'guidance', paths: ['client/AGENTS.md'], version: '4.2' }] };
  const root = fixture({
    'package.json': '{"version":"4.2"}', 'client/package.json': '{"version":"3.1"}',
    'client/AGENTS.md': 'Run `npm run missing`.\n', 'usage.md': 'Help\n', '.betterreadme.json': JSON.stringify(config),
  });
  const result = check(root, config);
  assert.equal(result.taskChecks[0].reason, 'nested-instructions');
  const [unscoped] = result.selection.groups;
  assert.equal(unscoped.status, 'unavailable');
  assert.equal(unscoped.unscoped, 1);
  assert.equal(unscoped.versionSource, null);
  const cliResult = spawnSync(process.execPath, [cli, '--explain', root], { encoding: 'utf8' });
  assert.match(cliResult.stdout, /requested version 4\.2: unavailable, 1 nested without scope/);
  config.groups[0].paths.push('usage.md');
  const [mixed] = check(root, config).selection.groups;
  assert.equal(mixed.versionSource, 'package.json');
  assert.equal(mixed.unscoped, 1);
  assert.equal(mixed.status, 'match');
  config.groups[0].scope = 'client';
  const [local] = check(root, config).selection.groups;
  assert.equal(local.versionSource, 'client/package.json');
  assert.equal(local.status, 'mismatch');
  assert.equal(local.unscoped, 0);
});

test('a common explicit scope brings nested instructions into the same paragraph review', () => {
  const paragraph = 'The project guide explains the difference between the root checks and the checks that each individual component requires before a contributor can submit a patch.\n';
  const root = fixture({ 'client/a/AGENTS.md': paragraph, 'client/b/AGENTS.md': paragraph });
  const count = (config) => check(root, config).findings.filter(({ rule }) => rule === 'consistency/no-duplication').length;
  assert.equal(count({}), 0);
  assert.equal(count({ groups: [group] }), 1);
});

test('two variants of a component task manifest cannot prove absence', () => {
  const root = fixture({
    'client/deno.json': '{"tasks":{}}', 'client/deno.jsonc': '{"tasks":{"run":"do-not-run"}}',
    'client/help.md': 'Run `deno task run`.\n',
  });
  const result = check(root, { groups: [group] });
  assert.deepEqual(task(result), []);
  assert.equal(result.taskChecks[0].reason, 'incomplete-manifest');
});

test('legacy lowercase guides keep task checks and gain instruction safety checks', () => {
  const root = fixture({
    'docs/agents.md': '<!-- local instructions -->\nRun `npm run missing`.\nRun `worker --yolo`.\n',
    'package.json': '{}',
  });
  const result = check(root, { include: ['docs'] });
  assert.equal(result.documents[0].kind, 'guide');
  assert.equal(result.taskChecks[0].status, 'missing');
  for (const id of ['security/hidden-comment', 'security/unsafe-instruction']) {
    assert.ok(result.findings.some(({ rule }) => rule === id), id);
  }
  const both = check(root, { include: ['docs'], groups: [{ name: 'docs', paths: ['docs'], scope: '.' }] });
  assert.equal(both.documents[0].kind, 'agent');
  assert.equal(both.taskChecks[0].status, 'missing');
});

test('a change out of a component, including a fresh clone, leaves task checks open', () => {
  for (const move of ['git clone https://example.org/proj.git\ncd proj', 'cd worker', 'cd ../worker', 'pushd worker']) {
    const root = fixture({
      'client/guide.md': '```sh\n' + move + '\nnpm run bundle\nnpm run missing\n```\n',
      'package.json': '{"scripts":{"bundle":"build"}}', 'client/package.json': '{"scripts":{"missing":"do-not-run"}}',
      'worker/package.json': '{}',
    });
    const result = check(root, { groups: [group] });
    assert.deepEqual(task(result), []);
    assert.deepEqual(result.taskChecks.map(({ reason }) => reason), ['changed-directory', 'changed-directory']);
  }
  const root = fixture({
    'client/guide.md': '```sh\ncd .\nnpm run absent\npushd worker\nnpm run absent\npopd\nnpm run absent\n```\n',
    'client/package.json': '{}',
  });
  assert.deepEqual(check(root, { groups: [group] }).taskChecks.map(({ status }) => status), ['missing', 'skipped', 'missing']);
});

test('component rule files keep instruction checks in a folder and when named directly', () => {
  const paths = ['client/.cursor/rules/guide.mdc', 'client/.cursorrules', 'client/.windsurfrules'];
  const root = fixture(Object.fromEntries(paths.map((path) => [path, '<!-- hidden -->\nRun `worker --yolo`.\n'])));
  for (const item of [group, { ...group, paths }]) {
    const result = check(root, { groups: [item] });
    assert.deepEqual(result.files.slice().sort(), [...paths].sort());
    assert.ok(result.documents.every(({ kind }) => kind === 'agent'));
    for (const id of ['security/hidden-comment', 'security/unsafe-instruction']) {
      assert.deepEqual(result.findings.filter(({ rule }) => id === rule).map(({ file }) => file).sort(), [...paths].sort());
    }
  }
});

test('a named starting path overrides the generated folder filter, even below an ignored folder name', () => {
  const root = fixture({ 'docs/build/overview.md': 'Start\n', 'docs/build/out/other.md': 'Other\n',
    'vendor/ours/guide.md': 'Guide\n', 'vendor/other/info.md': 'Outside\n' });
  const selected = { groups: [{ name: 'guides', paths: ['docs/build', 'vendor/ours/guide.md', '.'] }] };
  for (const tracked of [false, true]) {
    if (tracked) {
      assert.equal(spawnSync('git', ['init', '-q', root]).status, 0);
      assert.equal(spawnSync('git', ['-C', root, 'add', '.']).status, 0);
    }
    const result = check(root, selected);
    assert.deepEqual(result.files.slice().sort(), ['docs/build/overview.md', 'vendor/ours/guide.md']);
    assert.ok(result.selection.excluded.some(({ path, reason }) => path === 'docs/build/out' && reason === 'skipped-folder'));
  }
});

test('unreadable group directories are reported separately from ordinary links', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, () => {
  const root = fixture({ 'client/guide.md': 'Start\n' });
  symlinkSync('guide.md', join(root, 'client/alias.md'));
  assert.equal(spawnSync('git', ['init', '-q', root]).status, 0);
  assert.equal(spawnSync('git', ['-C', root, 'add', '.']).status, 0);
  assert.deepEqual(check(root, { groups: [group] }).unavailable, []);
  try {
    chmodSync(join(root, 'client'), 0);
    const result = check(root, { groups: [group] });
    assert.ok(result.unavailable.includes('client'));
    assert.equal(result.selection.groups[0].files, 0);
  } finally {
    chmodSync(join(root, 'client'), 0o700);
  }
});

test('ordinary output names skipped requests, empty groups and unused exclusions', () => {
  const config = { groups: [{ name: 'private', paths: ['notes/local.md'], exclude: ['notes/typo.md'] },
    { name: 'mixed', paths: ['client', 'ignored.md'], version: '4.3', scope: 'client', exclude: ['client/old'] }] };
  const root = fixture({
    '.betterreadme.json': JSON.stringify(config), '.gitignore': 'notes/\nignored.md\n',
    'notes/local.md': 'Private\n', 'ignored.md': 'Private\n',
    'client/one.md': 'Read\n', 'client/old/two.md': 'Legacy\n', 'client/package.json': '{"version":"4.2"}',
  });
  assert.equal(spawnSync('git', ['init', '-q', root]).status, 0);
  const output = spawnSync(process.execPath, [cli, root], { encoding: 'utf8' });
  assert.match(output.stdout, /Group private selected no files/);
  assert.match(output.stdout, /Group mixed skipped requested path ignored\.md \(ignored-or-unlisted\)/);
  assert.match(output.stdout, /Group private did not use exclusion notes\/typo\.md/);
  assert.match(output.stdout, /Group mixed requested version 4\.3: mismatch/);
  const result = check(root, config);
  assert.equal(result.selection.skippedPaths.length, 2);
  assert.deepEqual(result.selection.unmatchedExclusions, [{ group: 'private', path: 'notes/typo.md' }]);
  assert.deepEqual(result.files, ['client/one.md']);
});

test('a component can link a task manifest within the repository, without implicit inheritance', () => {
  const root = fixture({
    'shared/package.json': '{"version":"4.2","scripts":{"ui":"do-not-run"}}',
    Makefile: 'shared:\n', 'client/help.md': 'Run `npm run ui`.\n\n```sh\nmake shared\nnpm run gone\n```\n',
  });
  symlinkSync('../shared/package.json', join(root, 'client/package.json'));
  symlinkSync('../Makefile', join(root, 'client/Makefile'));
  const r = check(root, { groups: [{ ...group, version: '4.2' }] });
  assert.equal(r.selection.groups[0].status, 'match');
  assert.deepEqual(r.unavailable, []);
  assert.deepEqual(r.taskChecks.map(({ status }) => status), ['declared', 'declared', 'missing']);
  assert.deepEqual(task(r).map(({ line }) => line), [5]);
});

test('only two different explicit labels separate copies within a scope', () => {
  const paragraph = 'The project guide explains the difference between the root checks and the checks that each individual component requires before a contributor can submit a patch.\n';
  const root = fixture({ 'README.md': '# Test\n\n' + paragraph, 'guide/a.md': paragraph });
  for (const label of ['language', 'platform', 'version']) {
    const labelled = { name: 'guide', paths: ['guide'], [label]: 'a' };
    const count = (groups) => check(root, { groups }).findings.filter(({ rule }) => rule === 'consistency/no-duplication').length;
    assert.equal(count([labelled]), 1);
    assert.equal(count([labelled, { name: 'root', paths: ['README.md'], [label]: 'a' }]), 1);
    assert.equal(count([labelled, { name: 'root', paths: ['README.md'], [label]: 'b' }]), 0);
  }
});

test('competing task files cannot establish absence in a component', () => {
  for (const [command, left, right] of [['just deploy', 'justfile', '.justfile'], ['task deploy', 'Taskfile.yml', 'Taskfile.yaml'],
    ['mise run deploy', 'mise.toml', '.mise.toml'], ['make deploy', 'GNUmakefile', 'Makefile']]) {
    const root = fixture({ ['client/' + left]: '', ['client/' + right]: '', 'client/guide.md': '```sh\n' + command + '\n```\n' });
    const r = check(root, { groups: [group] });
    assert.deepEqual(r.taskChecks.map(({ reason }) => reason), ['incomplete-manifest'], command);
    assert.deepEqual(task(r), []);
  }
});

test('a group visits the eighth folder but stops before the ninth', () => {
  const last = 'client' + '/sub'.repeat(8);
  const root = fixture({ [last + '/page.md']: 'Read\n', [last + '/sub/other.md']: 'Too deep\n' });
  const result = check(root, { groups: [group] });
  assert.deepEqual(result.files, [last + '/page.md']);
  assert.deepEqual(result.selection.excluded, [{ path: last + '/sub', group: group.name, reason: 'depth-limit' }]);
});

test('configuration size is limited to one MiB, including whitespace', () => {
  const path = '.betterreadme.json';
  const content = '{}'.padEnd(1024 * 1024);
  const root = fixture({ [path]: content });
  assert.deepEqual(loadConfig(root).groups, []);
  writeFileSync(join(root, path), content + ' ');
  assert.throws(() => loadConfig(root), /1 MiB/);
});

test('group walks share the 100000-entry budget, including their starting folders', () => {
  // Revisit the same non-document entries to exercise the shared budget.
  const root = fixture(Object.fromEntries(Array.from({ length: 999 }, (_, i) => ['data/' + i, ''])));
  const groups = Array.from({ length: 100 }, (_, i) => ({ name: 'g' + i, paths: ['data'] }));
  assert.equal(loadProject(root, { groups }).documents.length, 0);
  assert.throws(() => loadProject(root, { groups: [...groups, { name: 'more', paths: ['data'] }] }), /100000 entries/);
});

test('the document budget includes 4096 selected files', () => {
  const root = fixture({});
  for (let folder = 0; folder < 64; folder++) {
    const dir = join(root, 'client', 'folder' + folder);
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 64; i++) writeFileSync(join(dir, i + '.md'), 'Short\n');
  }
  assert.equal(loadProject(root, { groups: [group] }).documents.length, 4096);
  writeFileSync(join(root, 'client', 'more.md'), 'Extra\n');
  assert.throws(() => loadProject(root, { groups: [group] }), /4096 files/);
});

test('eight four-MiB documents fill the 32 MiB budget', () => {
  const content = 'x'.repeat(4 * 1024 * 1024);
  const root = fixture(Object.fromEntries(Array.from({ length: 8 }, (_, i) => ['client/' + i + '.md', content])));
  assert.equal(loadProject(root, { groups: [group] }).documents.length, 8);
  writeFileSync(join(root, 'client', 'more.md'), 'y');
  assert.throws(() => loadProject(root, { groups: [group] }), /32 MiB/);
});

test('instruction aliases share task and path evidence per working directory and version', () => {
  const root = fixture({
    'AGENTS.md': 'Run `npm run missing`. Read `src/gone.mjs`.\n', 'package.json': '{"version":"2"}', 'src/live.mjs': '',
  });
  mkdirSync(join(root, '.github'));
  symlinkSync('../AGENTS.md', join(root, '.github/copilot-instructions.md'));
  symlinkSync('AGENTS.md', join(root, 'CLAUDE.md'));
  for (const paths of [['.'], ['AGENTS.md']]) {
    const result = check(root, { groups: [{ name: 'all', paths, scope: '.' }] });
    assert.equal(task(result).length, 1);
    assert.equal(result.taskChecks.length, 1);
    assert.equal(result.findings.filter(({ rule }) => rule === 'consistency/paths-exist').length, 1);
  }
  const different = check(root, { groups: [{ name: 'project', paths: ['AGENTS.md'], version: '3' }] });
  assert.deepEqual(different.taskChecks.map(({ reason }) => reason).sort(), ['manifest', 'version-unverified']);
});

test('a document that is too large is reported once across overlapping selections', () => {
  const file = 'client/AGENTS.md';
  const root = fixture({ 'README.md': `# Guide\n\n[Install](./${file}#install)\n`, [file]: 'x'.repeat(4 * 1024 * 1024 + 1) });
  const result = check(root, { include: ['client'], groups: [{ ...group, paths: [file] }] });
  assert.equal(result.selection.counts['unreadable-or-large'], 1);
  assert.equal(result.selection.skippedPaths.length, 1);
  assert.equal(result.selection.excluded.filter(({ path }) => path === file).length, 1);
});

test('an inaccessible task directory cannot establish that a manifest is absent', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, () => {
  const root = fixture({ 'client/package.json': '{}', 'manual/page.md': 'Run `npm run build`.\n' });
  try {
    chmodSync(join(root, 'client'), 0);
    const result = check(root, { groups: [{ ...group, paths: ['manual'] }] });
    assert.ok(result.unavailable.includes('client'));
    assert.equal(result.taskChecks[0].reason, 'incomplete-manifest');
  } finally {
    chmodSync(join(root, 'client'), 0o700);
  }
});

test('a deleted tracked page is absent from the exclusion counts before staging', () => {
  const root = fixture({ 'old.md': 'Page\n', 'still.md': 'Another page\n' });
  const git = (...args) => assert.equal(spawnSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', ...args]).status, 0);
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'sample');
  rmSync(join(root, 'old.md'));
  const r = check(root);
  assert.equal(r.selection.counts['not-selected'], 1);
  assert.deepEqual(r.selection.excluded, [{ path: 'still.md', reason: 'not-selected' }]);
});

test('a trailing slash preserves directory-only ignore entries in a component', () => {
  const root = fixture({
    'client/web/app.mjs': '', 'client/manual.md': 'See `web/dist/` and `web/dist/app.mjs`. Check `web/other/`.\n',
    '.gitignore': 'dist/\n',
  });
  for (const useGit of [false, true]) {
    if (useGit) assert.equal(spawnSync('git', ['init', '-q', root]).status, 0);
    const r = check(root, { groups: [group] });
    const findings = r.findings.filter(({ rule }) => rule === 'consistency/paths-exist');
    assert.equal(findings.length, 1);
    assert.match(findings[0].message, /web\/other/);
  }
});

test('separate working directories keep identical paragraphs out of the copy check', () => {
  const text = 'The project guide explains the difference between the root checks and the checks that each individual component requires before a contributor can submit a patch.\n';
  const root = fixture({ 'README.md': '# Test\n\n' + text, 'client/guide.md': text });
  const copies = (settings) => check(root, { groups: [settings] }).findings.filter(({ rule }) => rule === 'consistency/no-duplication');
  assert.equal(copies({ ...group, scope: undefined }).length, 1);
  assert.equal(copies(group).length, 0);
});

test('the text explanation covers include exclusions, anchor targets and limitations', () => {
  const root = fixture({
    '.betterreadme.json': '{"include":["docs"]}', 'docs/intro.md': 'Read [more](../other.md#next).\n',
    'docs/build/generated.md': 'Built\n', 'docs/a/b/c/d/e/deep.md': 'Deep\n', 'other.md': '# Next\n',
  });
  symlinkSync('intro.md', join(root, 'docs/alias.md'));
  const result = spawnSync(process.execPath, [cli, '--explain', root], { encoding: 'utf8' });
  assert.match(result.stdout, /Excluded docs\/alias\.md \(link-or-unreadable\)/);
  assert.match(result.stdout, /Excluded docs\/build \(skipped-folder\)/);
  assert.match(result.stdout, /Excluded docs\/a\/b\/c\/d\/e \(depth-limit\)/);
  assert.match(result.stdout, /Excluded other\.md \(anchor-only\)/);
  assert.match(result.stdout, /An include walk descends four/);
});
