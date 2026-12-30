import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checklist, EDITION } from '../src/edition.mjs';

const root = join(import.meta.dirname, '..');
const run = (...args) => spawnSync(process.execPath, ['bin/betterreadme.mjs', ...args], { cwd: root, encoding: 'utf8' });

test('published checklists, statements and badges stay fixed', () => {
  const published = {
    '0.2.0': {
      'BETTER-README.md': 'c94a184800c3e6df7c1d9359112ae46538a93f86476423dc922d0381acd7a390',
      'README.md': 'e9d66956d9bff07caea670cd3619b1ccc5a4d6a5e779ea7dbcf9b8d815bdc100',
      'better-readme-0.2.0.svg': '86abff53397c3056e90deacfe7ffc341338301ed8845bde7d4161f87364660bc',
    },
  };
  assert.ok(Object.hasOwn(published, EDITION));
  for (const [edition, assets] of Object.entries(published)) {
    for (const [name, digest] of Object.entries(assets)) {
      const content = readFileSync(join(root, 'editions', edition, name), 'utf8').replaceAll('\r\n', '\n');
      assert.equal(createHash('sha256').update(content).digest('hex'), digest, `${edition}/${name}`);
    }
  }
});

test('the README edition links a fixed checklist, badge and review statement', () => {
  const { requirements } = checklist();
  assert.equal(EDITION, '0.2.0');
  assert.deepEqual(requirements.map(({ id }) => id), ['R01', 'R02', 'R03', 'R04', 'R05', 'R06', 'R07', 'R08']);
  const asset = (name) => readFileSync(join(root, 'editions', EDITION, name), 'utf8');
  assert.ok(asset('BETTER-README.md').includes(`/blob/${EDITION}/editions/${EDITION}/README.md`));
  assert.ok(asset('README.md').includes(`./better-readme-${EDITION}.svg`));
  const svg = asset(`better-readme-${EDITION}.svg`);
  assert.ok(svg.includes(`<title id="name">Better README ${EDITION}</title>`));
  assert.ok(svg.includes(`>${EDITION}</text>`));
  assert.doesNotMatch(svg, /href=|<script/);
  const list = run('--list-rules', '--format', 'json', '--edition', EDITION);
  assert.deepEqual(JSON.parse(list.stdout).checklist, checklist());
});

test('the checker names the document without certifying it', () => {
  const result = run('--format', 'json', '--edition', EDITION, '.');
  assert.deepEqual(JSON.parse(result.stdout).review, {
    edition: EDITION, scope: 'readme', file: 'README.md', status: 'unassessed',
  });
  const unsupported = run('--edition', 'latest');
  assert.equal(unsupported.status, 2);
  assert.equal(unsupported.stdout, '');
  assert.match(unsupported.stderr, /unknown edition/);
});
