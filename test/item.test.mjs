// test/item.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runItemAdd } from '../src/commands/item.mjs';
import { readRegistry } from '../src/lib/store.mjs';

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-item-'));
});

test('adds a validated item with generated slug', () => {
  const res = runItemAdd({ title: 'SaaS 하나', type: 'idea', bucket: 'personal', priority: 'p2', today: '2026-07-15' });
  assert.equal(res.code, 0);
  assert.equal(res.slug, '2026-07-15-01');
  const items = readRegistry('personal');
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'SaaS 하나');
  assert.equal(items[0].status, 'open');
  assert.equal(items[0].created, '2026-07-15');
});

test('second item same day increments slug', () => {
  runItemAdd({ title: 'A', type: 'idea', bucket: 'personal', today: '2026-07-15' });
  const res = runItemAdd({ title: 'B', type: 'task', bucket: 'personal', today: '2026-07-15' });
  assert.equal(res.slug, '2026-07-15-02');
});

test('invalid field is rejected without writing', () => {
  const res = runItemAdd({ title: 'X', type: 'bogus', bucket: 'personal', today: '2026-07-15' });
  assert.equal(res.code, 1);
  assert.ok(res.errors.includes('type:bogus'));
  assert.deepEqual(readRegistry('personal'), []);
});

test('missing title is rejected', () => {
  const res = runItemAdd({ type: 'idea', bucket: 'personal', today: '2026-07-15' });
  assert.equal(res.code, 1);
  assert.ok(res.errors.includes('missing:title'));
});

test('runItemAdd 는 project 를 담는다', () => {
  runItemAdd({ title: 'P', type: 'task', bucket: 'work', project: 'C:\\Projects\\demo_dashboard', today: '2026-08-04' });
  const [it] = readRegistry('work');
  assert.equal(it.project, 'C:\\Projects\\demo_dashboard');
});

test('runItemAdd 는 project 가 없으면 null 로 둔다', () => {
  runItemAdd({ title: 'P', type: 'task', bucket: 'work', today: '2026-08-04' });
  const [it] = readRegistry('work');
  assert.equal(it.project, null);
});
