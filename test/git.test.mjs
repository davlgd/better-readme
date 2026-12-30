// Feed Git's wire format to the real tree reader. This covers names the host
// filesystem cannot create and avoids thousands of external Git processes.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';

import { compare } from '../src/compare.mjs';
import { readTrees } from '../src/git.mjs';

const oid = (index) => index.toString(16).padStart(40, '0');
const entry = (index, size, path) => `100644 blob ${oid(index)}    ${size}\t${path}\0`;
const MiB = 1024 * 1024;

function gitOutput(t, size = 0) {
  let index;
  let reads = 0;
  const requests = [];
  const data = Buffer.alloc(size, 65);
  const mock = t.mock.method(childProcess, 'execFileSync', (command, args, options) => {
    assert.equal(command, 'git');
    if (args.includes('--verify')) requests.push(args.at(-1));
    if (args.includes('ls-tree')) requests.push('tree');
    if (args.includes('rev-parse')) return args.includes('--show-prefix') ? 'true\n\n' : oid(1) + '\n';
    if (args.includes('ls-tree')) {
      assert.equal(options.maxBuffer, 32 * MiB);
      return index;
    }
    assert.ok(args.includes('cat-file'));
    reads++;
    return data;
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
  return {
    list(data) { index = Buffer.from(data); },
    reads: () => reads,
    requests: () => requests,
    tree: () => readTrees('.', ['HEAD'])[0],
    both: () => readTrees('.', ['HEAD', 'HEAD']),
    forgetCalls: () => mock.mock.resetCalls(),
  };
}

test('the tree reader refuses overdeep, ambiguous and non-UTF-8 paths', (t) => {
  const git = gitOutput(t);
  const path = 'd/'.repeat(127) + 'guide.md';
  git.list(entry(1, 0, path));
  assert.ok(git.tree().entries.has(path));
  for (const bad of ['d/' + path, 'line\nbreak', 'a\\b', 'a/.git/other', 'a/../b']) {
    git.list(entry(1, 0, bad));
    assert.throws(() => git.tree(), /file name or tree depth/);
  }
  git.list(Buffer.concat([Buffer.from(entry(1, 0, '').slice(0, -1)), Buffer.from([255, 0])]));
  assert.throws(() => git.tree(), /non-UTF-8/);
});

test('both revisions share immutable blobs in one comparison only', (t) => {
  const git = gitOutput(t, 12);
  git.list(entry(1, 12, 'README.md'));
  for (const n of [1, 2]) {
    const report = compare('.', { base: 'HEAD' });
    assert.equal(report.comparison.status, 'complete');
    assert.equal(git.reads(), n);
  }
});

test('a shared cache never shares the byte or object budget of two revisions', (t) => {
  const size = 4 * MiB;
  const git = gitOutput(t, size);
  git.list(Array.from({ length: 17 }, (_, i) => entry(i + 1, size, String(i))).join(''));
  const [first, next] = git.both();
  const file = (i) => join(first.root, String(i));
  for (const i of [0, 0, 16]) first.readFileSync(file(i));
  assert.equal(git.reads(), 2);
  for (let i = 0; i < 16; i++) next.readFileSync(file(i));
  assert.equal(git.reads(), 17);
  assert.throws(() => next.readFileSync(file(16)), /Revision read limit/);
  assert.throws(() => next.verify(), /Revision read limit/);
  first.verify();
});

test('a revision accepts 8192 distinct blobs, including repeated reads', (t) => {
  const git = gitOutput(t);
  git.list(Array.from({ length: 8193 }, (_, i) => entry(i + 1, 0, String(i))).join(''));
  const tree = git.tree();
  for (let i = 0; i < 8192; i++) {
    tree.readFileSync(join(tree.root, String(i)));
    if (i % 64 === 0) git.forgetCalls();
  }
  tree.readFileSync(join(tree.root, '0'));
  assert.equal(git.reads(), 8192);
  assert.throws(() => tree.readFileSync(join(tree.root, '8192')), /Revision read limit/);
});

test('both revisions are pinned before the first listing, including shared HEAD walks', (t) => {
  const git = gitOutput(t);
  git.list(entry(1, 0, 'README.md'));
  compare('.', { base: 'HEAD^', head: 'HEAD' });
  assert.deepEqual(git.requests(), ['HEAD^{commit}', oid(1) + '^^{commit}', 'tree', 'tree']);
});
