// test/add.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runAdd } from '../src/commands/add.mjs';
import { readInbox } from '../src/lib/store.mjs';

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-add-'));
});

test('runAdd joins args and appends one inbox line', () => {
  const code = runAdd(['SaaS', '하나', '만들어보고', '싶다']);
  assert.equal(code, 0);
  const lines = readInbox();
  assert.equal(lines.length, 1);
  assert.match(lines[0], /SaaS 하나 만들어보고 싶다$/);
});

test('runAdd with no text returns non-zero and writes nothing', () => {
  const code = runAdd([]);
  assert.equal(code, 1);
  assert.deepEqual(readInbox(), []);
});
