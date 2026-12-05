// test/config.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { samwiseHome, inboxPath, inboxTriagePath, registryPath, bucketDir, itemsDir, BUCKETS, today, nowStamp } from '../src/lib/config.mjs';

test('samwiseHome honors SAMWISE_HOME', () => {
  process.env.SAMWISE_HOME = '/tmp/sw-test';
  assert.equal(samwiseHome(), '/tmp/sw-test');
});

test('path helpers derive from home', () => {
  process.env.SAMWISE_HOME = '/tmp/sw-test';
  assert.equal(inboxPath(), path.join('/tmp/sw-test', 'inbox.md'));
  assert.equal(inboxTriagePath(), path.join('/tmp/sw-test', 'inbox.triage'));
  assert.equal(bucketDir('personal'), path.join('/tmp/sw-test', 'personal'));
  assert.equal(registryPath('personal'), path.join('/tmp/sw-test', 'personal', 'items.yaml'));
  assert.equal(itemsDir('personal'), path.join('/tmp/sw-test', 'personal', 'items'));
});

test('BUCKETS lists personal and work', () => {
  assert.deepEqual(BUCKETS, ['personal', 'work']);
});

test('today() returns local YYYY-MM-DD (not UTC)', () => {
  assert.match(today(), /^\d{4}-\d{2}-\d{2}$/);
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  assert.equal(today(), `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`);
});

test('nowStamp() returns local YYYY-MM-DD HH:MM', () => {
  assert.match(nowStamp(), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});
