import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { check, ConfigError, loadConfig, validateConfig, VERSION } from '../src/engine.mjs';
import { instructionText } from '../src/markdown.mjs';

const send = { command: 'ferry send', aliases: ['row send'], format: 'help', path: 'send.json', version: '4.2.0', complete: true };
const get = { command: 'ferry get', format: 'parseArgs', path: 'get.json', version: send.version, complete: true };
const help = {
  command: send.command, commands: [], runnable: true, arguments: [],
  options: [
    { type: 'string', flags: ['--file', '-f'], deprecated: null },
    { type: 'boolean', flags: ['--watch'], deprecated: null },
    { type: 'boolean', flags: ['--old'], deprecated: 'a sensitive reason' },
    { type: 'number', flags: ['--count'], deprecated: null },
  ],
};
const native = { options: { remote: { type: 'string', short: 'r' }, verbose: { type: 'boolean', short: 'v' } } };
const block = (text, lang = 'sh') => `\`\`\`${lang}\n${text}\n\`\`\`\n`;
const report = (result) => result.findings.filter(({ rule }) => rule === 'consistency/command-options');
const reasons = (result) => result.interfaceChecks.map(({ reason }) => reason);

function fixture(t, text, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'br-cli-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  for (const [file, value] of Object.entries({ 'README.md': '# Ferry\n\n' + text, 'send.json': help, 'get.json': native, ...files })) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  }
  return (interfaces = [send, get], config = {}) => check(root, { interfaces, ...config });
}

test('match the longest configured command and keep its own option set', (t) => {
  const root = { ...send, command: 'ferry', aliases: [], path: 'root.json' };
  const run = fixture(t, block('ferry send --remote input\nrow send --watch\nferry get -r test -v\nferry bad\nferry edit\nferry send --none'),
    { 'root.json': { command: 'ferry', commands: [{ name: 'edit' }, { name: 'send' }, { name: 'get' }], runnable: false, options: [] } });
  const result = run([root, send, get]);
  assert.deepEqual(reasons(result), ['other-command', 'inventory', 'inventory', 'unknown-subcommand', 'no-child-inventory', 'absent']);
  assert.deepEqual(report(result).map(({ line }) => line), [4, 7, 9]);
  assert.equal(result.interfaceChecks[1].command, send.command);
  assert.equal(result.interfaceChecks[1].path, send.path);
  assert.equal(result.interfaceChecks[1].version, send.version);
  assert.deepEqual(reasons(run([send, get, { ...root, complete: false }])), ['other-command', 'inventory', 'inventory', 'ambiguous-subcommand', 'no-child-inventory', 'absent']);
});

test('read literal values and aliases without copying their contents into the report', (t) => {
  const result = fixture(t, block('ferry send -f "a sensitive flag" && ferry send --file=out\nferry send --count -5\nferry send --old\nferry send --file\nferry send -- --invalid\nferry get --invalid=sensitive'))();
  assert.deepEqual(reasons(result), ['inventory', 'inventory', 'inventory', 'deprecated', 'missing-value', 'inventory', 'absent']);
  assert.deepEqual(report(result).map(({ level }) => level), ['warning', 'error', 'error']);
  assert.doesNotMatch(JSON.stringify(result), /sensitive/);
});

test('skip dynamic input, unsupported options and ambiguous value syntax', (t) => {
  const result = fixture(t, block('ferry send --gone "$branch"\nferry send <input> --gone\nferry get -vr\nferry send --file --watch\nferry send --watch=true\nferry send $(echo --watch)'))();
  assert.deepEqual(reasons(result), ['dynamic-or-placeholder', 'dynamic-or-placeholder', 'unsupported-option', 'ambiguous-value', 'unsupported-value', 'dynamic-or-placeholder']);
  assert.deepEqual(report(result), []);
});

test('a transcript, continued command and inline instruction keep their first line', (t) => {
  const result = fixture(t, block('$ ferry send \\\n> --bad\nferry send --output\n$ ferry send --watch', 'console')
    + '\nRun `ferry send --bad`.\n\nDo not use `ferry send --bad`.\n\nThe `ferry send --bad` option.\n'
    + block('ferry send --bad', 'shell-session') + block('ferry send --bad', 'text'))();
  assert.deepEqual(report(result).map(({ line }) => line), [4, 10]);
  assert.deepEqual(reasons(result), ['absent', 'inventory', 'absent', 'counterexample', 'inline-mention', 'unprompted-transcript']);
});

test('ignore historical commands, explicit counterexamples and changed directories', (t) => {
  const run = fixture(t, '## Incorrect\n\n' + block('ferry send --bad') + '\n## Send\n\n' + block('cd ./sub\nferry send --bad'), {
    'notes.md': block('ferry send --old'), 'old.md': block('ferry send --old'),
  });
  const result = run([send], { documents: [{ path: 'notes.md', kind: 'history' }, { path: 'old.md', kind: 'archive' }] });
  assert.deepEqual(reasons(result), ['counterexample', 'changed-directory', 'historical', 'historical']);
  assert.deepEqual(report(result), []);
});

test('only an exact group binding is used for grouped examples', (t) => {
  const run = fixture(t, block('ferry send --watch'), { 'docs/start.md': block('ferry send --watch') });
  const groups = [{ name: 'guides', version: '4.2.0', paths: ['docs'] }];
  const entry = { ...send, group: 'guides' };
  assert.deepEqual(reasons(run([send], { groups })), ['inventory']);
  assert.deepEqual(reasons(run([send, entry], { groups })), ['inventory', 'inventory']);
  assert.deepEqual(reasons(run([{ ...entry, version: '5.8.0' }], { groups })), ['group-version-mismatch']);
});

test('an option can be current in an older version and deprecated in a newer one', (t) => {
  const later = { ...help, options: [{ ...help.options[1], deprecated: 'Use another mode' }] };
  const run = fixture(t, block('ferry send --watch'), { 'later.json': later });
  assert.deepEqual(report(run([send])), []);
  const result = run([{ ...send, path: 'later.json', version: '5.8.0' }]);
  assert.deepEqual(reasons(result), ['deprecated']);
  assert.equal(report(result)[0].level, 'warning');
});

test('partial inventories can confirm a known flag or an explicit removal', (t) => {
  const run = fixture(t, block('ferry send --watch\nferry send --gone\nferry send --nope'));
  const entry = { ...send, complete: false, removed: ['--gone'], features: ['local'] };
  const result = run([entry]);
  assert.deepEqual(reasons(result), ['inventory', 'removed', 'partial-inventory']);
  assert.deepEqual(result.interfaces[0].features, ['local']);
  assert.deepEqual(report(result).map(({ line }) => line), [5]);
  assert.deepEqual(reasons(run([{ ...entry, removed: ['--watch'] }])), Array(3).fill('invalid-inventory'));
});

test('unknown, oversized, malformed and stale sources cannot prove absence', (t) => {
  const run = fixture(t, block('ferry send --absent'), {
    'package.json': { version: '5.8.0' }, 'broken.json': '{', 'empty.json': {}, 'large.json': JSON.stringify(help).padEnd(1024 * 1024 + 1),
    'duplicate.json': { ...help, options: [...help.options, help.options[0]] },
    'bad.json': { options: { file: { type: 'string', short: 'q' }, quiet: { type: 'boolean', short: 'q' } } },
  });
  for (const [reason, patch] of [
    ['unreadable', { path: 'missing.json' }], ['unreadable', { path: 'large.json' }], ['unreadable', { path: 'broken.json' }],
    ['version-unavailable', { versionSource: 'sub/package.json' }], ['version-mismatch', { versionSource: 'package.json' }],
    ['invalid-inventory', { path: 'empty.json' }], ['invalid-inventory', { path: 'duplicate.json' }],
    ['invalid-inventory', { path: 'bad.json', format: 'parseArgs' }],
  ]) {
    const result = run([{ ...send, ...patch }]);
    assert.deepEqual(reasons(result), [reason]);
    assert.deepEqual(report(result), []);
  }
  const { root } = run();
  symlinkSync('send.json', join(root, 'link.json'));
  assert.deepEqual(reasons(run([{ ...send, path: 'link.json' }])), ['unreadable']);
});

test('interfaces are optional, uniquely scoped and local', (t) => {
  for (const interfaces of [{}, [null], [send, send], [send, { ...get, aliases: send.aliases }],
    ...[{ path: '../meta.json' }, { format: 'shell' }, { group: 'unknown' }, { executable: 'tool' }, { complete: 1 },
      { command: 'echo & cat' }, { version: undefined }, { versionSource: '.git/package.json' }, { aliases: [''] }, { removed: ['file'] },
    ].map((patch) => [{ ...send, ...patch }])]) {
    assert.throws(() => validateConfig({ interfaces }), ConfigError);
  }
  const run = fixture(t, block('ferry send --bad'));
  assert.deepEqual(run([]).interfaceChecks, []);
  const result = run([send], { rules: { 'consistency/command-options': 'off' } });
  assert.deepEqual(result.interfaceChecks, []);
  assert.deepEqual(report(result), []);
});

test('the bundled command model applies to the actual examples at this release', () => {
  const result = check('.', loadConfig('.'));
  assert.ok(result.interfaces.length);
  assert.ok(result.interfaces.every(({ status, version }) => status === 'available' && version === VERSION));
  assert.ok(result.interfaceChecks.some(({ file, status }) => file === 'README.md' && status === 'checked'));
  assert.ok(result.interfaceChecks.some(({ file, status, options }) => file.startsWith('guide/') && status === 'checked' && options > 0));
  assert.deepEqual(report(result), []);
});

test('hidden comments and indented code do not introduce inline instructions', (t) => {
  const run = fixture(t, '<!-- Run `ferry send --gone`. -->\n\n    Run `ferry send --gone`.\n\nRun `ferry send --gone`. <!-- Run `ferry send --gone`. -->');
  assert.deepEqual(run().interfaceChecks.map(({ line }) => line), [7]);
});

test('a negative number can be a short name and a value can need an equals sign', (t) => {
  const options = { ...native.options, count: { type: 'boolean', short: '1' } };
  const result = fixture(t, block('ferry get -1\nferry get -5\nferry get --remote -5\nferry get --remote=-5\nferry send --count -5\nferry send --file -5'), {
    'get.json': { options },
  })();
  assert.deepEqual(reasons(result), ['inventory', 'absent', 'ambiguous-value', 'inventory', 'inventory', 'ambiguous-value']);
  assert.deepEqual(report(result).map(({ line }) => line), [5, 6]);
  assert.equal(result.interfaceChecks[0].options, 1);
});

test('a partial or conflicting snapshot cannot prove a flag is absent', (t) => {
  for (const patch of [{ version: '4.3.0' }, { complete: false }, { features: ['extra'] }, { commands: [{ name: 'child', aliases: ['c'] }] },
    { command: 'ferry get' }, { runnable: 'true' }, { options: [{ flags: ['--watch'], type: 'boolean' }] },
    ...['', '  '].map((deprecated) => ({ options: [{ ...help.options[1], deprecated }] })),
    ...['-verbose', '-?', '--set.value'].map((name) => ({ options: [{ ...help.options[1], flags: [name] }] }))]) {
    const run = fixture(t, block('ferry send --gone'), { 'send.json': { ...help, ...patch } });
    assert.deepEqual(reasons(run()), ['invalid-inventory']);
    assert.deepEqual(report(run()), []);
  }
});

test('continued transcripts in quotes keep real inputs even with malformed output', (t) => {
  const example = '$ ferry send --watch && \\\n> ferry send --bad\nthis isn\'t an error\n$ ferry send --gone';
  const quoted = block(example, 'console').trimEnd().split('\n').map((line) => '> ' + line).join('\n');
  const result = fixture(t, quoted + '\n\n' + block(example))();
  assert.deepEqual(reasons(result), ['inventory', 'absent', 'absent', 'inventory', 'absent', 'absent']);
});

test('counterexamples stop at a sibling heading and do not hide the recommended command', (t) => {
  const result = fixture(t, '## Incorrect\n\n### Example\n\n' + block('ferry send --bad') + '\n## Upload old files\n\n'
    + block('ferry send --bad\n# Do not use this flag\nferry send --gone')
    + '\nRun `ferry send --bad` instead of `ferry send --old`.\n\nDo not run `ferry send --gone`.\n\nRun `ferry send --bad`. Do not copy private files.\n')();
  assert.deepEqual(reasons(result), ['counterexample', 'absent', 'counterexample', 'absent', 'inline-mention', 'counterexample', 'absent']);
});

test('a negative recommendation applies to its own inline command', (t) => {
  const result = fixture(t, 'You must not use `ferry send --gone`. You should not run `ferry send --bad`.\n\n'
    + 'Do not use `ferry send --silent`, run `ferry send --bad` instead.\n\n'
    + 'Do not, under any conditions, run `ferry send --bad`.\n\n'
    + 'You shouldn’t try `ferry send --bad`; use `ferry send --watch`.\n')();
  assert.deepEqual(reasons(result), ['counterexample', 'counterexample', 'counterexample', 'absent',
    'counterexample', 'counterexample', 'inventory']);
  assert.deepEqual(report(result).map(({ line }) => line), [5]);
});

test('unsupported help states and coverage fields cannot prove presence or absence', (t) => {
  for (const patch of [{ partial: true }, { optionsComplete: false }, { status: 'removed' },
    { commands: [{ name: 'child', status: 'hidden' }] }, { options: [{ ...help.options[1], status: 'removed' }] }]) {
    const run = fixture(t, block('ferry send --watch\nferry send --absent'), { 'send.json': { ...help, ...patch } });
    const result = run();
    assert.deepEqual(reasons(result), ['invalid-inventory', 'invalid-inventory']);
    assert.deepEqual(report(result), []);
  }
  const snapshot = { ...help, status: 'stable', usage: 'ferry send', examples: [], description: 'Deliver a file',
    options: [{ ...help.options[1], status: 'beta' }] };
  const result = fixture(t, block('ferry send --watch'), { 'send.json': snapshot })();
  assert.deepEqual(reasons(result), ['inventory']);
});

test('a global option before a child command makes its scope uncertain', (t) => {
  const parent = { ...get, command: 'ferry' };
  const result = fixture(t, block('ferry -v send --watch'))([parent, send]);
  assert.deepEqual(reasons(result), ['ambiguous-subcommand']);
});

test('two identical occurrences on a line share a diagnostic', (t) => {
  const result = fixture(t, block('ferry send --nope && ferry send --nope'))();
  assert.equal(report(result).length, 1);
  assert.equal(result.interfaceChecks.length, 2);
});

test('a shared guide and instruction file count an option mistake once', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'br-cli-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  writeFileSync(join(root, 'CONTRIBUTING.md'), block('ferry send --gone'));
  writeFileSync(join(root, 'send.json'), JSON.stringify(help));
  symlinkSync('CONTRIBUTING.md', join(root, 'AGENTS.md'));
  const r = check(root, { interfaces: [send] });
  assert.deepEqual(reasons(r), ['absent']);
  assert.equal(report(r).length, 1);
});

test('nested lists keep inline tasks, flags and a directory change in reading order', (t) => {
  const result = fixture(t, '1. Prepare\n    - Run `npm run missing`.\n    - Run `ferry send --wrong`.\n\n'
    + '    Run `cd web`.\n\n    Run `npm run dev`.\n    Run `ferry send --wrong`.\n', {
    'package.json': { scripts: { lint: 'lint' } }, 'web/package.json': { scripts: { dev: 'dev' } },
  })();
  assert.deepEqual(result.taskChecks.map(({ status, reason }) => [status, reason]), [['missing', 'manifest'], ['skipped', 'changed-directory']]);
  assert.deepEqual(reasons(result), ['absent', 'changed-directory']);
  assert.deepEqual(report(result).map(({ line }) => line), [5]);
});

test('wrapped instructions and introductions preserve negation and sentence boundaries', (t) => {
  const result = fixture(t, 'You should not\nrun `ferry send --one`.\nRun `ferry send --two`.\n\n'
    + 'You should\nnot run this example:\n\n' + block('ferry send --three')
    + '\nDo not use `ferry send --four`,\nrun `ferry send --five` instead.\n\n'
    + 'Do not use this flag. Try this instead:\n\n' + block('ferry send --six')
    + '\n## Exemples à éviter\n\n' + block('ferry send --seven'))();
  assert.deepEqual(reasons(result), ['counterexample', 'absent', 'counterexample', 'counterexample', 'absent', 'absent', 'counterexample']);
  assert.deepEqual(report(result).map(({ message }) => message.match(/--\w+/)[0]), ['--two', '--five', '--six']);
});

test('strict option definitions never treat an unknown child as a positional by default', (t) => {
  const parent = { ...get, command: 'ferry' };
  const example = block('ferry send --file x\nferry --remote send -v\nferry -- -v <name>');
  for (const allowPositionals of [false, undefined, true]) {
    const result = fixture(t, example, { 'get.json': { ...native, allowPositionals } })([parent]);
    assert.deepEqual(reasons(result), [allowPositionals ? 'absent' : 'ambiguous-subcommand', 'inventory', 'inventory']);
  }
});

test('the option terminator can occur where a value was expected', (t) => {
  const result = fixture(t, block('ferry send --file -- report.txt\nferry get --remote --\nferry send -- --invalid $VALUE'))();
  assert.deepEqual(reasons(result), ['ambiguous-value', 'ambiguous-value', 'inventory']);
  assert.deepEqual(result.interfaceChecks.map(({ status }) => status), ['skipped', 'invalid', 'checked']);
  assert.match(report(result)[0].message, /Supply a value for --remote before the next option.*value itself.*equals sign/);
  assert.equal(report(result).length, 1);
});

test('a later unknown argument leaves a proven deprecation intact', (t) => {
  const run = fixture(t, block(['--retry 3', '--file --watch', '--watch=true', '-ab', '-5', '--file'].map((rest) => 'ferry send --old ' + rest).join('\n')));
  const result = run([{ ...send, complete: false }]);
  assert.deepEqual(reasons(result), [...Array(5).fill('deprecated'), 'missing-value']);
  assert.deepEqual(report(result).map(({ level }) => level), [...Array(5).fill('warning'), 'error']);
});

test('inventory read limits count unique regular files and include both boundaries', (t) => {
  const bindings = Array.from({ length: 64 }, (_, i) => ({ ...get, command: 'get' + i, path: 'input' + Math.min(i, 8) + '.json' }));
  const files = Object.fromEntries(bindings.map(({ path }) => [path, JSON.stringify(native).padEnd(1024 * 1024)]));
  const run = fixture(t, block('get0 --verbose\nget7 --verbose\nget8 --verbose'), files);
  const result = run(bindings);
  assert.equal(result.interfaces.length, 64);
  assert.deepEqual(reasons(result), ['inventory', 'inventory', 'unreadable']);
  assert.deepEqual(reasons(run(bindings.map((item, i) => i === 0 ? { ...item, path: bindings[1].path } : item))),
    ['inventory', 'inventory', 'inventory']);
  assert.throws(() => validateConfig({ interfaces: [...bindings, get] }), /64 interfaces/);
});

test('the human report names unusable inventories and explains recognized examples', (t) => {
  const interfaces = [{ ...send, versionSource: 'package.json' }, { ...get, path: '##build[get].json' }];
  const { root } = fixture(t, 'Send documents to a local destination.\n\n' + block('ferry send --wrong\nferry get --remote "$VALUE"'), {
    '##build[get].json': native, 'package.json': { version: '4.3.0', license: 'UNLICENSED' }, '.betterreadme.json': { interfaces },
  })(interfaces);
  const cli = join(import.meta.dirname, '..', 'bin', 'betterreadme.mjs');
  const run = (...args) => spawnSync(process.execPath, [cli, ...args, root], { encoding: 'utf8' });
  const normal = run();
  assert.equal(normal.status, 0, normal.stderr + normal.stdout);
  assert.match(normal.stdout, /Interface ferry send .*: version-mismatch/);
  assert.doesNotMatch(normal.stdout, /Interface ferry get/);
  const details = run('--explain');
  assert.match(details.stdout, /Interface ferry get .*: available/);
  assert.ok(details.stdout.includes('%23#build[get].json'));
  assert.doesNotMatch(details.stdout, /##build/);
  assert.match(details.stdout, /README.md:7  ferry get  skipped \(dynamic-or-placeholder\)/);
  assert.equal(details.stdout.match(/: version-mismatch/g).length, 1);
  assert.doesNotMatch(details.stdout, /\$VALUE/);
});

test('a warning survives a quoted blank line and hidden comments before a block', (t) => {
  const quoted = block('ferry send --bad').trimEnd().split('\n').map((line) => '> ' + line).join('\n');
  const result = fixture(t, '> Do not run this command.\n>\n' + quoted
    + '\n\nDo not run this:\n\n<!-- fence note -->\n' + block('ferry send --bad')
    + '\nDo not run this:\n\n<!--\nfence note\n-->\n' + block('ferry send --bad')
    + '\n> You should\n> not run `ferry send --wrong`.\n\n> You should\n> not run this:\n' + quoted)();
  assert.deepEqual(reasons(result), Array(5).fill('counterexample'));
});

test('common negative introductions leave a conditional recommendation active', (t) => {
  const warnings = ['This command does not work:', 'This no longer works:', "It doesn't work:", 'Ne lancez pas cette commande :',
    'N’utilisez pas cette option :', "N'exécutez pas ceci :", 'Ne faites pas cela :'];
  const body = [...warnings, 'If this does not work, run:', 'If this no longer works, try:']
    .map((intro) => intro + '\n\n' + block('ferry send --wrong')).join('\n');
  assert.deepEqual(reasons(fixture(t, body)()), [...warnings.map(() => 'counterexample'), 'absent', 'absent']);
});

test('a recommendation after a rejected inline span can wrap or introduce a block', (t) => {
  const result = fixture(t, 'Instead of `ferry send --old`, run:\n\n' + block('ferry send --wrong')
    + '\nDo not use `ferry send --old`, then\nrun `ferry send --wrong`.\n\n'
    + 'Use `ferry send --file wrong`, then run `ferry send --wrong`.\n')();
  assert.deepEqual(reasons(result), ['inline-mention', 'absent', 'counterexample', 'absent', 'inventory', 'absent']);
});

test('trailing judgements apply to their own command and exclude literal arguments', (t) => {
  const result = fixture(t, block('ferry send --wrong # wrong\nferry send --wrong # don’t prompt\nferry send --bad --file " # wrong"\n'
    + 'ferry send --one && ferry send --two # deprecated spelling'))();
  assert.deepEqual(reasons(result), ['counterexample', 'absent', 'absent', 'absent', 'counterexample']);
});

test('a relative invocation in nested instructions requires an explicit scope', (t) => {
  const relative = { ...get, command: 'node bin/cli.mjs', aliases: ['ferry', './bin/cli'] };
  const path = 'packages/client/AGENTS.md';
  const run = fixture(t, '', { [path]: block('node bin/cli.mjs --watch\nferry --watch\n./bin/cli --watch') });
  const uncertain = ['nested-instructions', 'absent', 'nested-instructions'];
  assert.deepEqual(reasons(run([relative])), uncertain);
  const entry = { ...relative, group: 'client' };
  const group = { name: entry.group, paths: [path] };
  assert.deepEqual(reasons(run([entry], { groups: [group] })), uncertain);
  assert.deepEqual(reasons(run([entry], { groups: [{ ...group, scope: 'packages/client' }] })), Array(3).fill('absent'));
});

test('a prompted body retains its last invocation and a directory change', (t) => {
  const result = fixture(t, block('$ if true; then\n> echo start\n> ferry send --wrong\n> cd ./web\n> fi\n> ferry send --banner\n$ ferry send --gone', 'console'))();
  assert.deepEqual(reasons(result), ['absent', 'changed-directory']);
  assert.deepEqual(result.interfaceChecks.map(({ line }) => line), [6, 10]);
});

test('refusing an inventory leaves room for a later version source and small file', (t) => {
  const large = JSON.stringify(native).padEnd(1024 * 1024);
  const bindings = Array.from({ length: 10 }, (_, i) => ({ ...get, command: 'get' + i, path: 'input' + i + '.json' }));
  const files = Object.fromEntries(bindings.map(({ path }, i) => [path, i === 7 ? large.slice(0, large.length / 2) : large]));
  files['input9.json'] = native;
  files['package.json'] = { version: get.version };
  bindings[9].versionSource = 'package.json';
  const run = fixture(t, block('get7 --verbose\nget8 --verbose\nget9 --verbose'), files);
  assert.deepEqual(reasons(run(bindings)), ['inventory', 'unreadable', 'inventory']);
});

test('unsupported argument definitions cannot establish a spelling is absent', (t) => {
  const options = (fields) => ({ options: { remote: { type: 'string', ...fields } } });
  for (const patch of [{ strict: false }, { unknown: true }, { allowPositionals: 'false' }, options({ short: 'rr' }),
    options({ type: 'number' }), options({ default: true }), options({ multiple: 1 }), options({ multiple: true, default: 'abc' })]) {
    const result = fixture(t, block('ferry get --wrong'), { 'get.json': { ...native, ...patch } })();
    assert.deepEqual(reasons(result), ['invalid-inventory']);
    assert.deepEqual(report(result), []);
  }
});

test('a partial strict parent leaves all options after a bare word undecided', (t) => {
  const parent = { ...get, command: 'ferry', complete: false, removed: ['--silent'] };
  const result = fixture(t, block('ferry send --silent\nferry send --file\nferry send --file x\nferry --file x\nferry --silent'), {
    'get.json': { options: { file: { type: 'string' } }, allowPositionals: true },
  })([parent]);
  assert.deepEqual(reasons(result), [...Array(3).fill('ambiguous-subcommand'), 'inventory', 'removed']);
  assert.deepEqual(report(result).map(({ line }) => line), [8]);
  const partial = fixture(t, block('ferry send report.txt --old'))([{ ...send, complete: false }]);
  assert.deepEqual(reasons(partial), ['deprecated']);
});

test('script names with an extension need a working directory in nested instructions', (t) => {
  const path = 'packages/client/AGENTS.md';
  const aliases = ['python tool.py', 'bash build.sh', 'ferry.bin'];
  const command = 'node cli.mjs';
  const run = fixture(t, '', { [path]: block([command, ...aliases].map((name) => name + ' --watch').join('\n')) });
  const result = run([{ ...get, command, aliases }]);
  assert.deepEqual(reasons(result), [...Array(3).fill('nested-instructions'), 'absent']);
});

test('a runnable parent checks its own options even when it lists children', (t) => {
  const command = 'ferry';
  const parent = { ...send, command, removed: ['--silent'] };
  const definition = { ...help, command, commands: [{ name: 'send' }, { name: 'VIEW' }] };
  const run = fixture(t, block('ferry --silent\nferry --old\nferry --wrong\nferry --watch\nferry --file out\nferry send\nferry other --silent'), {
    'send.json': definition,
  });
  assert.deepEqual(reasons(run([parent])), ['removed', 'deprecated', 'absent', 'inventory', 'inventory', 'no-child-inventory', 'ambiguous-subcommand']);
  const result = fixture(t, block('ferry COMMAND --help\nferry VIEW --watch\nferry privatearg && ferry anotherarg && ferry privatearg'), {
    'send.json': { ...definition, runnable: false },
  })([parent]);
  assert.deepEqual(reasons(result), ['dynamic-or-placeholder', 'no-child-inventory', ...Array(3).fill('unknown-subcommand')]);
  assert.deepEqual(result.interfaceChecks.slice(2).map(({ invocation }) => invocation), [1, 2, 3]);
  assert.equal(report(result).length, 2);
  assert.match(report(result)[1].message, /Command 2 on this line/);
  assert.doesNotMatch(JSON.stringify(result), /privatearg|anotherarg/);
});

test('empty attached and separate values need a manual check', (t) => {
  const result = fixture(t, block('ferry send --file= report.txt\nferry send --count=\nferry get --remote=\nferry get -r ""\nferry send --file=a='))();
  assert.deepEqual(reasons(result), [...Array(4).fill('unsupported-value'), 'inventory']);
  assert.deepEqual(report(result), []);
});

test('a troubleshooting condition or purpose need not reject its recommendation', (t) => {
  const positive = ['To avoid prompts, run:', 'If you cannot connect, run:', 'If you do not use a package manager, run:', 'When credentials are invalid, try:'];
  const body = positive.map((intro) => intro + '\n\n' + block('ferry send --wrong')).join('\n');
  const result = fixture(t, '## Invalid credentials\n\n' + body + '\n' + block('# To avoid prompts\nferry send --wrong')
    + '\nIf the option is wrong, run `ferry send --wrong`.\n\nIf this fails, do not run `ferry send --wrong`.\n\n'
    + '## Invalid example\n\n' + block('ferry send --wrong'))();
  assert.deepEqual(reasons(result), [...Array(6).fill('absent'), 'counterexample', 'counterexample']);
});

test('footnotes contain instructions while hidden definitions do not', (t) => {
  const result = fixture(t, '[a]: # "Run `ferry send --bad`"\n\n[^1]: Run `npm run missing`. Run `ferry send --bad`.\n', {
    'package.json': { scripts: {} },
  })();
  assert.deepEqual(reasons(result), ['absent']);
  assert.deepEqual(result.taskChecks.map(({ status }) => status), ['missing']);
});

test('a quoted transcript preserves secondary prompts including empty input', (t) => {
  for (const prefix of ['> ', '> > ']) {
    const quoted = block('$ npm ci &&\n> npm run missing\n$ if true; then\n>\n> ferry send --wrong\n> cd ./web\n> fi\n$ ferry send --gone', 'console')
      .trimEnd().split('\n').map((line) => prefix + line).join('\n');
    const result = fixture(t, quoted, { 'package.json': { scripts: {} } })();
    assert.deepEqual(reasons(result), ['absent', 'changed-directory']);
    assert.deepEqual(result.taskChecks.map(({ status, line }) => [status, line]), [['missing', 5]]);
  }
});

test('a trailing value option is open in prose and invalid in a command block', (t) => {
  const result = fixture(t, 'Use `ferry send --file` to choose the document.\n\n' + block('ferry send --file'))();
  assert.deepEqual(reasons(result), ['inline-mention', 'missing-value']);
  assert.deepEqual(report(result).map(({ line }) => line), [6]);
});

test('a help snapshot cannot assign a forwarded option to the wrapper', (t) => {
  const command = 'ferry exec';
  const binding = { ...send, command, removed: ['--silent'] };
  const result = fixture(t, block('ferry exec list --all\nferry exec list --verbose\nferry exec list --silent\n'
    + 'ferry exec list --file\nferry exec --file list --all\nferry exec --old list --all\nferry get list --all'), {
    'send.json': { ...help, command }, 'get.json': { ...native, allowPositionals: true },
  })([binding, get]);
  assert.deepEqual(reasons(result), [...Array(4).fill('possible-forwarding'), 'absent', 'deprecated', 'absent']);
  assert.deepEqual(report(result).map(({ level }) => level), ['error', 'warning', 'error']);
});

test('a warning can continue after a span or a hard wrap and ends at the next table row', (t) => {
  const result = fixture(t, 'Do not use `ferry send --old`, or run `ferry send --gone`.\n\n'
    + 'Do not use `ferry send --old`,\n  or run `ferry send --gone`.\n\n'
    + 'Do not run `ferry send --old`, which hangs:\n\n' + block('ferry send --gone')
    + '\n| Mode | Usage |\n| --- | --- |\n| Old | Deprecated |\n| Upload | Run `ferry send --wrong` |\n')();
  assert.deepEqual(reasons(result), [...Array(6).fill('counterexample'), 'absent']);
});

test('the explanation identifies a grouped command by position without its argument', (t) => {
  const command = 'ferry';
  const path = 'docs/example.md';
  const interfaces = [{ ...send, command, group: 'guides' }];
  const groups = [{ name: 'guides', paths: [path] }];
  const { root } = fixture(t, '', {
    [path]: block('ferry privateargument && ferry anotherargument'),
    'send.json': { command, runnable: false, commands: [{ name: 'send' }], options: [] },
    '.betterreadme.json': { interfaces, groups },
  })(interfaces, { groups });
  const cli = join(import.meta.dirname, '..', 'bin', 'betterreadme.mjs');
  const output = spawnSync(process.execPath, [cli, '--explain', root], { encoding: 'utf8' });
  assert.equal(output.status, 1, output.stderr);
  assert.match(output.stdout, /Interface ferry .*group=guides\): available/);
  assert.match(output.stdout, /ferry \(command 1\)  invalid \(unknown-subcommand\)/);
  assert.match(output.stdout, /ferry \(command 2\)  invalid \(unknown-subcommand\)/);
  assert.doesNotMatch(output.stdout, /privateargument|anotherargument/);
});

test('emphasis and hard wraps preserve the meaning of an instruction', (t) => {
  const result = fixture(t, 'Do **not** run `ferry send --wrong`.\n\nYou must _not_ use `ferry send --wrong`.\n\n'
    + 'Do **not** run this:\n\n' + block('ferry send --wrong')
    + '\n* You must\n  ___not___ run `ferry send --wrong`.\n\n**Run** `ferry send --wrong`.\n')();
  assert.deepEqual(reasons(result), [...Array(4).fill('counterexample'), 'absent']);
  assert.equal(instructionText('* The snake_case name'), '* The snake_case name');
  assert.equal(instructionText('***'), '***');
});

test('a warning in consecutive shell comments lasts until its example or a new sentence', (t) => {
  const result = fixture(t, block('# Do not use this option:\n# it was removed in the last release\nferry send --bad\n'
    + 'ferry send --bad\n# Do not use older options. Try this instead:\nferry send --bad\n'
    + '# Do\n# not run this\nferry send --bad'))();
  assert.deepEqual(reasons(result), ['counterexample', 'absent', 'absent', 'counterexample']);
});

test('invalid bindings identify their position and field without copying private values', () => {
  for (const [patch, field] of [[{ complet: true }, 'unsupported key'], [{ removed: ['privatevalue'] }, 'removed'],
    [{ versionSource: 'privatevalue' }, 'versionSource']]) {
    assert.throws(() => validateConfig({ interfaces: [send, { ...get, ...patch }] }), (error) =>
      error instanceof ConfigError && error.message.includes('interface 2 ') && error.message.includes('(' + field + ')')
        && error.message.includes('complete, features, removed') && !error.message.includes('privatevalue'));
  }
});

test('only available siblings of the same version and group can own a misplaced flag', (t) => {
  const run = fixture(t, block('ferry send --remote input'), { 'docs/start.md': '# Guide\n' });
  for (const other of [{ ...get, path: 'missing.json' }, { ...get, version: '4.3.0' }, { ...get, group: 'docs' }]) {
    const result = run([send, other], { groups: [{ name: 'docs', paths: ['docs'] }] });
    assert.deepEqual(reasons(result), ['absent']);
  }
  assert.deepEqual(reasons(run()), ['other-command']);
});

test('the published help lists exactly the long and short names of the bundled definition', () => {
  const { options } = JSON.parse(readFileSync(new URL('../interfaces/betterreadme.json', import.meta.url), 'utf8'));
  const cli = join(import.meta.dirname, '..', 'bin', 'betterreadme.mjs');
  const help = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  const section = help.stdout.split('Options:')[1].split('Exit codes:')[0];
  const actual = [...section.matchAll(/^  (?:-(\w), )?--([\w-]+)\b/gm)].map(([, short, name]) => [name, short]);
  assert.deepEqual(actual.sort(), Object.entries(options).map(([name, option]) => [name, option.short]).sort());
});

test('retired syntax and negative headings leave troubleshooting instructions active', (t) => {
  const cases = ['This option is no longer supported:', 'This syntax is not supported:', 'This flag was removed in an earlier release:',
    'The UI is not available, run:', 'To remove obsolete files, run:', 'Never commit your token.',
    'Windows is not supported.', 'The server is not available.', 'The graphical viewer was removed.'];
  const body = cases.map((intro) => intro + '\n\n' + block('ferry send --wrong')).join('\n');
  const result = fixture(t, body + '\nYou no longer need to run `ferry send --wrong`.\n\n'
    + 'Don’t forget to run `ferry send --wrong`.\n\nDo not hesitate to try `ferry send --wrong`.\n\n'
    + "### Don't\n\n" + block('ferry send --wrong') + '\n### Don’t do this\n\n' + block('ferry send --wrong')
    + '\n### Do\n\n' + block('ferry send --wrong'))();
  assert.deepEqual(reasons(result), [...Array(3).fill('counterexample'), ...Array(6).fill('absent'),
    'counterexample', 'absent', 'absent', 'counterexample', 'counterexample', 'absent']);
});

test('a blank line preserves a caution until an example or another comment', (t) => {
  const result = fixture(t, block('# Do not run this:\n\nferry send --bad\n# Do not run this:\n\n# Try this instead\nferry send --bad'))();
  assert.deepEqual(reasons(result), ['counterexample', 'absent']);
});

test('French inline recommendations after a warning are checked', (t) => {
  const result = fixture(t, 'Utilisez `ferry send --wrong`.\n\nN’utilisez pas `ferry send --wrong`, utilisez `ferry send --watch`.\n')();
  assert.deepEqual(reasons(result), ['absent', 'counterexample', 'inventory']);
});

test('the partial help example and its binding agree on coverage', (t) => {
  const guide = readFileSync(new URL('../guide/commands.md', import.meta.url), 'utf8');
  const [, config, snapshot] = [...guide.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)].map((match) => JSON.parse(match[1]));
  const binding = { ...config.interfaces[0], format: 'help' };
  const run = fixture(t, block('ferry send --absent\nferry send --quiet'), { [binding.path]: snapshot });
  assert.equal(binding.complete, true);
  assert.equal(snapshot.complete, false);
  assert.deepEqual(reasons(run([binding])), ['invalid-inventory', 'invalid-inventory']);
  assert.deepEqual(reasons(run([{ ...binding, complete: false }])), ['partial-inventory', 'deprecated']);
});

test('a negative introduction can refer to the next example without a command verb', (t) => {
  const intros = ['Avoid this:', 'Avoid the following:', 'Don’t do the following:', 'This is wrong:', 'Wrong way:',
    'This will not work:', "This won't work:", 'Never do that.', 'Avoid these', '### What to avoid'];
  const body = intros.map((intro) => intro + '\n\n' + block('ferry send --wrong')).join('\n');
  assert.deepEqual(reasons(fixture(t, body)()), Array(intros.length).fill('counterexample'));
});

test('problem headings leave the commands in a troubleshooting section active', (t) => {
  const headers = ['### Cannot run the tests', "### I can't use the CLI", "### The tests won't run", '### Could not run the suite'];
  const prose = ['The UI is not available on this system, run:', 'Once the old files were removed from disk, run:'];
  const body = [...prose, ...headers].map((line) => line + '\n\n' + block('ferry send --wrong')).join('\n');
  assert.deepEqual(reasons(fixture(t, body)()), Array(6).fill('absent'));
});

test('negative labels mark the following block without affecting unrelated instructions', (t) => {
  const body = ['Bad:', 'Old:', 'Wrong:', 'Incorrect:', 'Remove old files:']
    .map((label) => label + '\n\n' + block('ferry send --wrong')).join('\n');
  assert.deepEqual(reasons(fixture(t, body)()), [...Array(4).fill('counterexample'), 'absent']);
});
