// test/summary.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSummary, buildDrainReport } from '../src/commands/summary.mjs';

const items = [
  { title: '지남건', slug: 's1', type: 'task', status: 'open', bucket: 'personal', created: '2026-07-01', priority: 'p1', due: '2026-07-10' },
  { title: '곧건', slug: 's2', type: 'task', status: 'open', bucket: 'personal', created: '2026-07-14', priority: 'p2', due: '2026-07-16' },
  { title: '방치건', slug: 's3', type: 'idea', status: 'open', bucket: 'personal', created: '2026-06-20', priority: null, due: null },
  { title: '최근건', slug: 's4', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-14', priority: null, due: null },
  { title: '큐건', slug: 's5', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-13', priority: null, due: null, queued: 'research' },
  { title: '완료건', slug: 's6', type: 'task', status: 'done', bucket: 'personal', created: '2026-06-01' },
  { title: '완료큐건', slug: 's7', type: 'idea', status: 'done', bucket: 'personal', created: '2026-07-01', queued: 'research' },
];

test('overdue section lists past-due open items', () => {
  const out = buildSummary(items, '2026-07-15');
  assert.match(out, /기한 지남/);
  assert.match(out, /지남건/);
});

test('due-soon lists items due within 3 days', () => {
  const out = buildSummary(items, '2026-07-15');
  assert.match(out, /곧 기한/);
  assert.match(out, /곧건/);
});

test('stale section surfaces open items older than 14 days with no due', () => {
  const out = buildSummary(items, '2026-07-15');
  assert.match(out, /2주\+ 방치/);
  assert.match(out, /방치건/);
});

test('recent no-due item is NOT stale', () => {
  const out = buildSummary(items, '2026-07-15');
  assert.doesNotMatch(out, /최근건/);
});

test('queue section shows queued items', () => {
  const out = buildSummary(items, '2026-07-15');
  assert.match(out, /큐 대기/);
  assert.match(out, /큐건/);
});

test('done items never surface', () => {
  const out = buildSummary(items, '2026-07-15');
  assert.doesNotMatch(out, /완료건/);
});

test('done item is excluded from queue section even if queued', () => {
  const out = buildSummary(items, '2026-07-15');
  assert.doesNotMatch(out, /완료큐건/);
});

test('empty input yields friendly message', () => {
  const out = buildSummary([], '2026-07-15');
  assert.match(out, /samwise add/);
});

test('buildDrainReport 는 완료·실패를 사람 말로 요약한다', () => {
  const txt = buildDrainReport([
    { slug: 'a', title: 'SaaS 조사', kind: 'research', status: 'done' },
    { slug: 'b', title: '뱃지 도구', kind: 'prototype', status: 'done' },
    { slug: 'c', title: '어려운 것', kind: 'research', status: 'failed', note: 'timeout' },
  ]);
  assert.match(txt, /자리 비운 사이/);
  assert.match(txt, /조사.*SaaS 조사/);
  assert.match(txt, /프로토타입.*뱃지 도구/);
  assert.match(txt, /실패.*어려운 것.*timeout/);
});

test('buildDrainReport 는 빈 목록이면 빈 문자열', () => {
  assert.equal(buildDrainReport([]), '');
});
