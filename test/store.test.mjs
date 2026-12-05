// test/store.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readRegistry, writeRegistry, readAllItems, appendInbox, readInbox, clearInbox, beginTriageSnapshot, resolveTriageLine, endTriageSnapshot, removeInboxLine } from '../src/lib/store.mjs';
import { registryPath } from '../src/lib/config.mjs';

let home;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-store-'));
  process.env.SAMWISE_HOME = home;
});

test('empty registry reads as []', () => {
  assert.deepEqual(readRegistry('personal'), []);
});

test('writeRegistry then readRegistry round-trips', () => {
  const items = [{ title: 'A', slug: '2026-07-15-01', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-15' }];
  writeRegistry('personal', items);
  assert.deepEqual(readRegistry('personal'), items);
});

test('readAllItems merges buckets and fills bucket field', () => {
  writeRegistry('personal', [{ title: 'P', slug: '2026-07-15-01', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-15' }]);
  writeRegistry('work', [{ title: 'W', slug: '2026-07-15-01', type: 'task', status: 'open', bucket: 'work', created: '2026-07-15' }]);
  const all = readAllItems();
  assert.equal(all.length, 2);
  assert.deepEqual(all.map((i) => i.title).sort(), ['P', 'W']);
});

test('inbox append/read/clear', () => {
  assert.deepEqual(readInbox(), []);
  appendInbox('첫 아이디어');
  appendInbox('둘째');
  const lines = readInbox();
  assert.equal(lines.length, 2);
  assert.match(lines[0], /첫 아이디어$/);
  clearInbox();
  assert.deepEqual(readInbox(), []);
});

test('snapshot: resolve removes processed line; end returns leftovers to inbox', () => {
  appendInbox('A');
  appendInbox('B');
  const snap = beginTriageSnapshot();
  assert.equal(snap.length, 2);
  assert.deepEqual(readInbox(), []);
  resolveTriageLine(snap.find((l) => /A$/.test(l)));
  appendInbox('C');
  endTriageSnapshot();
  const left = readInbox();
  assert.equal(left.length, 2);
  assert.ok(left.some((l) => /B$/.test(l)));
  assert.ok(left.some((l) => /C$/.test(l)));
  assert.ok(!left.some((l) => /A$/.test(l)));
});

test('snapshot resume returns only unprocessed lines (idempotent — no duplicate re-add)', () => {
  appendInbox('A');
  appendInbox('B');
  const snap = beginTriageSnapshot();
  resolveTriageLine(snap.find((l) => /A$/.test(l)));
  const again = beginTriageSnapshot();
  assert.equal(again.length, 1);
  assert.ok(/B$/.test(again[0]));
});

test('beginTriageSnapshot on empty inbox returns []', () => {
  assert.deepEqual(beginTriageSnapshot(), []);
});

test('readRegistry throws on non-array top-level (not silently [])', () => {
  fs.mkdirSync(path.dirname(registryPath('personal')), { recursive: true });
  fs.writeFileSync(registryPath('personal'), 'title: A\nstatus: open\n', 'utf8');
  assert.throws(() => readRegistry('personal'), /not a list/);
});

test('removeInboxLine 은 그 줄만 지운다', () => {
  appendInbox('A');
  appendInbox('B');
  const lines = readInbox();
  assert.equal(removeInboxLine(lines.find((l) => /A$/.test(l))), true);
  const left = readInbox();
  assert.equal(left.length, 1);
  assert.ok(/B$/.test(left[0]));
});

test('removeInboxLine 은 없는 줄이면 false 이고 아무것도 안 지운다', () => {
  appendInbox('A');
  assert.equal(removeInboxLine('- [2026-01-01 00:00] 없는줄'), false);
  assert.equal(readInbox().length, 1);
});

test('removeInboxLine 은 inbox 가 없으면 false', () => {
  assert.equal(removeInboxLine('아무거나'), false);
});
