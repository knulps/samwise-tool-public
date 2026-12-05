// test/titles.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readTitles, setTitle, titlesPath } from '../src/lib/titles.mjs';

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-title-'));
});

test('파일이 없으면 빈 것으로 본다', () => {
  assert.deepEqual(readTitles(), {});
});

test('제목을 정하고 다시 읽는다', () => {
  const r = setTitle('sid-1', '  결제  모듈   정리  ');
  assert.equal(r.ok, true);
  assert.equal(r.title, '결제 모듈 정리'); // 공백은 한 칸으로
  assert.equal(readTitles()['sid-1'], '결제 모듈 정리');
});

test('빈 제목을 주면 지운다 (자동 제목으로 되돌림)', () => {
  setTitle('sid-1', '내가 정한 것');
  setTitle('sid-1', '   ');
  assert.equal(readTitles()['sid-1'], undefined);
});

test('세션 ID 가 없으면 거절한다', () => {
  const r = setTitle('  ', '제목');
  assert.equal(r.ok, false);
  assert.equal(r.status, 400);
});

test('너무 긴 제목은 거절한다', () => {
  const r = setTitle('sid-1', 'ㄱ'.repeat(200));
  assert.equal(r.ok, false);
  assert.equal(r.status, 400);
  assert.deepEqual(readTitles(), {});
});

test('다른 세션 제목을 건드리지 않는다', () => {
  setTitle('sid-1', 'A');
  setTitle('sid-2', 'B');
  setTitle('sid-1', '');
  assert.deepEqual(readTitles(), { 'sid-2': 'B' });
});

test('파일이 깨져 있어도 멈추지 않는다', () => {
  fs.mkdirSync(path.dirname(titlesPath()), { recursive: true });
  fs.writeFileSync(titlesPath(), '{ 망가진', 'utf8');
  assert.deepEqual(readTitles(), {});
});
