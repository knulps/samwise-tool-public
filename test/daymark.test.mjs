// test/daymark.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isFirstRunToday, markSummarized } from '../src/lib/daymark.mjs';

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-day-'));
});

test('isFirstRunToday stays true until markSummarized (check does not mark)', () => {
  assert.equal(isFirstRunToday('2026-07-15'), true);
  assert.equal(isFirstRunToday('2026-07-15'), true); // 확인만으로는 마킹되지 않음
  markSummarized('2026-07-15');
  assert.equal(isFirstRunToday('2026-07-15'), false);
});

test('new day is first-run again', () => {
  markSummarized('2026-07-15');
  assert.equal(isFirstRunToday('2026-07-16'), true);
});
