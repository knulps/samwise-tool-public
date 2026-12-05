// test/pins.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPins, setPin, pinsPath } from '../src/lib/pins.mjs';

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-pin-'));
});

test('파일이 없으면 빈 것으로 본다', () => {
  assert.deepEqual(readPins(), {});
});

test('고정했다가 푼다 — 값은 찍은 때다', () => {
  assert.equal(setPin('sid-1', true, 1700).ok, true);
  assert.deepEqual(readPins(), { 'sid-1': 1700 });
  setPin('sid-1', false);
  assert.deepEqual(readPins(), {});
});

test('이미 고정된 것을 다시 찍어도 찍은 때는 그대로다 — 순서가 흔들리면 안 된다', () => {
  setPin('sid-1', true, 1000);
  setPin('sid-1', true, 9999);
  assert.deepEqual(readPins(), { 'sid-1': 1000 });
});

test('옛 형식(true)도 고정으로 읽는다 — 찍은 때만 모른다', () => {
  fs.mkdirSync(path.dirname(pinsPath()), { recursive: true });
  fs.writeFileSync(pinsPath(), '{"old":true}', 'utf8');
  assert.deepEqual(readPins(), { old: 0 });
});

test('세션 ID 가 없으면 거절한다', () => {
  const r = setPin('  ', true);
  assert.equal(r.ok, false);
  assert.equal(r.status, 400);
});

test('파일이 깨져 있어도 멈추지 않는다', () => {
  fs.mkdirSync(path.dirname(pinsPath()), { recursive: true });
  fs.writeFileSync(pinsPath(), '{ 망가진', 'utf8');
  assert.deepEqual(readPins(), {});
});

test('쓸 수 없는 값은 고정으로 치지 않는다', () => {
  fs.mkdirSync(path.dirname(pinsPath()), { recursive: true });
  fs.writeFileSync(pinsPath(), '{"a":1700,"b":false,"c":"yes","d":-5}', 'utf8');
  assert.deepEqual(readPins(), { a: 1700 });
});

// 죽은 세션의 고정은 남겨 둔다. readSessions 가 쓰는 중인 세션 파일을 조용히 건너뛰므로,
// "그때 살아 있던 목록" 을 믿고 지우면 멀쩡한 고정이 같이 날아간다.
test('다른 세션을 찍어도 앞서 찍어 둔 고정은 그대로 남는다', () => {
  setPin('a', true, 1000);
  setPin('b', true, 2000);
  assert.deepEqual(readPins(), { a: 1000, b: 2000 });
});
