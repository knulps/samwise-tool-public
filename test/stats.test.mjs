// test/stats.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readStats, statsDir, RATE_STALE_MS, PRUNE_MS } from '../src/lib/stats.mjs';

const NOW = 1_700_000_000_000;

function put(sessionId, o) {
  fs.mkdirSync(statsDir(), { recursive: true });
  fs.writeFileSync(path.join(statsDir(), `${sessionId}.json`), JSON.stringify(o), 'utf8');
}

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-stats-'));
});

test('폴더가 없으면 빈 값이다', () => {
  assert.deepEqual(readStats(NOW), { bySession: {}, rate: null });
});

test('세션별 ctx 를 읽는다', () => {
  put('s1', { at: NOW - 1000, ctxPct: 66.4 });
  assert.equal(readStats(NOW).bySession.s1.ctxPct, 66);
});

// ctx 는 그 세션이 일할 때만 늘어난다 — 멈춰 있는 동안에는 안 바뀌므로
// 오래 전에 적힌 값도 지금 맞는 값이다. 시간으로 버리면 맞는 값을 버리게 된다.
test('오래된 ctx 도 그대로 준다 — 멈춘 세션은 문맥이 안 바뀐다', () => {
  put('s1', { at: NOW - 3 * 24 * 60 * 60 * 1000, ctxPct: 66 });
  assert.equal(readStats(NOW).bySession.s1.ctxPct, 66);
});

test('5h·7d 는 가장 최근에 쓰인 파일에서 뽑는다 — 계정 단위 값이라 하나면 된다', () => {
  put('old', { at: NOW - 60_000, five: { pct: 10, resetsAt: 1 }, seven: { pct: 20, resetsAt: 2 } });
  put('new', { at: NOW - 1_000, five: { pct: 62, resetsAt: 3 }, seven: { pct: 38, resetsAt: 4 } });
  const r = readStats(NOW).rate;
  assert.equal(r.five.pct, 62);
  assert.equal(r.seven.pct, 38);
  assert.equal(r.stale, false);
});

test('5h·7d 가 오래됐으면 stale 로 표시한다', () => {
  put('s1', { at: NOW - RATE_STALE_MS - 1, five: { pct: 62, resetsAt: 3 } });
  assert.equal(readStats(NOW).rate.stale, true);
});

test('한도 값이 없는 파일뿐이면 rate 는 null 이다 — 빈 게이지를 보이지 않는다', () => {
  put('s1', { at: NOW - 1000, ctxPct: 40 });
  assert.equal(readStats(NOW).rate, null);
});

test('깨진 파일은 건너뛰고 나머지는 읽는다', () => {
  fs.mkdirSync(statsDir(), { recursive: true });
  fs.writeFileSync(path.join(statsDir(), 'bad.json'), '{ 망가진', 'utf8');
  put('s1', { at: NOW - 1000, ctxPct: 40 });
  const r = readStats(NOW);
  assert.equal(r.bySession.bad, undefined);
  assert.equal(r.bySession.s1.ctxPct, 40);
});

test('at 이 없는 파일은 무시한다 — 언제 값인지 모르면 쓸 수 없다', () => {
  put('s1', { ctxPct: 40 });
  assert.deepEqual(readStats(NOW).bySession, {});
});


// 미래 파일밖에 없으면 믿을 값이 없는 것이다 — 낡았다고 표시하며 보여 주느니 자리를 감춘다.
test('미래 파일뿐이면 5h·7d 는 없는 것으로 본다', () => {
  put('s1', { at: NOW + RATE_STALE_MS + 1, five: { pct: 62, resetsAt: 3 } });
  assert.equal(readStats(NOW).rate, null);
});

// 미래 파일이 늘 "가장 최근" 이 되면, 믿지 않기로 한 값이 멀쩡한 최신 값을 가리고 게이지에 그려진다.
test('미래 시각 파일은 5h·7d 후보에서 뺀다', () => {
  put('now', { at: NOW - 1000, five: { pct: 10, resetsAt: 1 } });
  put('future', { at: NOW + RATE_STALE_MS + 1, five: { pct: 90, resetsAt: 2 } });
  const r = readStats(NOW).rate;
  assert.equal(r.five.pct, 10);
  assert.equal(r.stale, false);
});

test('오래 지난 캐시 파일은 치운다 — 아무도 안 지우면 폴링마다 읽는 양이 계속 는다', () => {
  put('old', { at: NOW - PRUNE_MS - 1, ctxPct: 40 });
  put('new', { at: NOW - 1000, ctxPct: 50 });
  const r = readStats(NOW);
  assert.equal(r.bySession.old, undefined);
  assert.equal(r.bySession.new.ctxPct, 50);
  assert.equal(fs.existsSync(path.join(statsDir(), 'old.json')), false);
  assert.equal(fs.existsSync(path.join(statsDir(), 'new.json')), true);
});
