// test/lint.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lintStores } from '../src/commands/lint.mjs';
import { writeRegistry } from '../src/lib/store.mjs';
import { itemsDir, registryPath } from '../src/lib/config.mjs';

let home;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-lint-'));
  process.env.SAMWISE_HOME = home;
});

test('clean stores produce no problems', () => {
  writeRegistry('personal', [{ title: 'A', slug: '2026-07-15-01', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-15' }]);
  assert.deepEqual(lintStores(), []);
});

test('invalid item is reported', () => {
  writeRegistry('personal', [{ title: 'A', slug: '2026-07-15-01', type: 'bad', status: 'open', bucket: 'personal', created: '2026-07-15' }]);
  const problems = lintStores();
  assert.ok(problems.some((p) => p.includes('type:bad')));
});

test('duplicate slug within a bucket is reported', () => {
  writeRegistry('personal', [
    { title: 'A', slug: '2026-07-15-01', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-15' },
    { title: 'B', slug: '2026-07-15-01', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-15' },
  ]);
  assert.ok(lintStores().some((p) => p.includes('duplicate slug')));
});

test('orphan detail file (no registry entry) is reported', () => {
  writeRegistry('personal', []);
  fs.mkdirSync(itemsDir('personal'), { recursive: true });
  fs.writeFileSync(path.join(itemsDir('personal'), '2026-07-15-99.md'), '# orphan', 'utf8');
  assert.ok(lintStores().some((p) => p.includes('orphan detail')));
});

test('registry entry without a detail file is fine', () => {
  writeRegistry('personal', [{ title: 'A', slug: '2026-07-15-01', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-15' }]);
  assert.deepEqual(lintStores(), []);
});

test('malformed registry (non-array) is reported, not silently OK', () => {
  fs.mkdirSync(path.dirname(registryPath('personal')), { recursive: true });
  fs.writeFileSync(registryPath('personal'), 'title: A\nstatus: open\n', 'utf8');
  assert.ok(lintStores().some((p) => p.includes('not a list')));
});
