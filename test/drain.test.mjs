// test/drain.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beginDrain, claimNext, markDone, markFail, takeReport, markReported, readDrain } from '../src/lib/drain.mjs';
import { writeRegistry } from '../src/lib/store.mjs';

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-drain-'));
});

function seedQueued(slug, kind, over = {}) {
  writeRegistry('personal', [
    { title: `t-${slug}`, slug, type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: kind, ...over },
  ]);
}

test('beginDrain 은 queued 항목을 pending 으로 스냅샷한다', () => {
  seedQueued('a', 'research');
  const pending = beginDrain();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].slug, 'a');
  assert.equal(pending[0].kind, 'research');
});

test('beginDrain 은 이미 추적 중인 항목을 중복 추가하지 않는다 (idempotent)', () => {
  seedQueued('a', 'research');
  beginDrain();
  const again = beginDrain();
  assert.equal(again.length, 1);
  assert.equal(readDrain().length, 1);
});

test('done 인 항목과 queued 없는 항목은 스냅샷에 안 들어간다', () => {
  writeRegistry('personal', [
    { title: 'A', slug: 'aa', type: 'idea', status: 'done', bucket: 'personal', created: '2026-08-01', queued: 'research' },
    { title: 'B', slug: 'bb', type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: null },
  ]);
  assert.equal(beginDrain().length, 0);
});

test('beginDrain 은 미보고 done 행이 남아 있어도 재큐 항목을 pending 으로 되살린다', () => {
  // 완료 → 보드에서 결과를 읽고 다시 대기에 올리는 흐름. done 행(reported:false)이 남은 채
  // 항목이 다시 queued 가 되면, 그 행이 "이미 추적 중" 으로 잡혀 영영 처리되지 않으면 안 된다.
  seedQueued('a', 'research');
  beginDrain();
  claimNext(1000);
  seedQueued('a', null); // 워커는 절차 마지막에 큐를 해제한 뒤 done 이 된다
  markDone('personal', 'a', 2000);
  assert.equal(beginDrain().length, 0); // 아직 재큐 전 — done 행은 그대로

  seedQueued('a', 'prototype'); // 재큐 (종류도 바꿔서)
  const pending = beginDrain();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].slug, 'a');
  assert.equal(pending[0].kind, 'prototype'); // 바뀐 종류가 반영된다
  const row = readDrain()[0];
  assert.equal(row.status, 'pending');
  assert.equal(row.startedAt, null);
  assert.equal(row.finishedAt, null);
});

test('claimNext 는 pending 하나를 running 으로 바꿔 준다', () => {
  seedQueued('a', 'research');
  beginDrain();
  const it = claimNext(1000);
  assert.equal(it.slug, 'a');
  assert.equal(readDrain()[0].status, 'running');
  assert.equal(readDrain()[0].startedAt, 1000);
});

test('running 이 있으면 claimNext 는 null (한 번에 하나)', () => {
  writeRegistry('personal', [
    { title: 'A', slug: 'aa', type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: 'research' },
    { title: 'B', slug: 'bb', type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: 'research' },
  ]);
  beginDrain();
  claimNext(1000);
  assert.equal(claimNext(2000), null);
});

test('markDone/markFail 은 running 만 전이시킨다', () => {
  seedQueued('a', 'research');
  beginDrain();
  assert.equal(markDone('personal', 'a', 5000).code, 1); // 아직 pending — 전이 불가
  claimNext(1000);
  assert.equal(markDone('personal', 'a', 5000).code, 0);
  assert.equal(readDrain()[0].status, 'done');
  assert.equal(readDrain()[0].finishedAt, 5000);
});

test('오래 매달린 running 은 beginDrain 이 pending 으로 회수한다', () => {
  seedQueued('a', 'research');
  beginDrain();
  claimNext(1000);
  beginDrain(1000 + 46 * 60 * 1000); // 46분 뒤
  assert.equal(readDrain()[0].status, 'pending');
});

test('failed 는 여전히 queued 면 다음 beginDrain 에서 재시도된다', () => {
  seedQueued('a', 'research');
  beginDrain();
  claimNext(1000);
  markFail('personal', 'a', 'timeout', 2000);
  const pending = beginDrain(3000);
  assert.equal(pending.length, 1);
  assert.equal(readDrain()[0].status, 'pending');
});

test('takeReport 는 미보고 done/failed 를 주고 보고 표시한다', () => {
  seedQueued('a', 'research');
  beginDrain();
  claimNext(1000);
  markDone('personal', 'a', 2000);
  const rep = takeReport();
  assert.equal(rep.length, 1);
  assert.equal(rep[0].slug, 'a');
  assert.equal(takeReport().length, 0); // 두 번째는 빈 목록
});

test('markReported 는 지정한 항목만 표시한다 — 그 사이 끝난 항목은 다음 요약으로 넘어간다', () => {
  writeRegistry('personal', [
    { title: 'A', slug: 'aa', type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: 'research' },
    { title: 'B', slug: 'bb', type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: 'research' },
  ]);
  beginDrain();
  claimNext(1000);
  markDone('personal', 'aa', 2000);
  // 화면에 실린 것은 aa 뿐인데, 그 사이 bb 도 끝났다고 하자
  claimNext(3000);
  markDone('personal', 'bb', 4000);
  assert.equal(markReported([{ bucket: 'personal', slug: 'aa' }]), 1);
  const rows = readDrain();
  assert.equal(rows.find((r) => r.slug === 'aa').reported, true);
  assert.equal(rows.find((r) => r.slug === 'bb').reported, false);
  assert.deepEqual(takeReport().map((r) => r.slug), ['bb']); // 다음 요약에 실린다
});

test('markReported 는 아직 안 끝난 항목을 표시하지 않는다', () => {
  seedQueued('a', 'research');
  beginDrain();
  claimNext(1000);
  assert.equal(markReported([{ bucket: 'personal', slug: 'a' }]), 0);
  assert.equal(readDrain()[0].reported, false);
});

test('보고 끝난 기록은 다음 beginDrain 이 정리한다', () => {
  seedQueued('a', 'research');
  beginDrain();
  claimNext(1000);
  markDone('personal', 'a', 2000);
  takeReport();
  writeRegistry('personal', []); // 더는 queued 없음
  beginDrain(3000);
  assert.equal(readDrain().length, 0);
});

// slug 는 버킷별 채번이라 전역 유일이 아니다 — personal·work 에 같은 slug 가 나란히 존재할 수 있다.
// 드레인 행 식별이 slug 단독이면 한쪽만 잡히고, 전이도 엉뚱한 행에 걸린다.
function seedBothQueued(slug, kind) {
  writeRegistry('personal', [
    { title: '개인쪽', slug, type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: kind },
  ]);
  writeRegistry('work', [
    { title: '업무쪽', slug, type: 'idea', status: 'open', bucket: 'work', created: '2026-08-01', queued: kind },
  ]);
}

test('두 버킷의 같은 slug 는 서로 다른 항목이다 — 둘 다 pending 으로 잡는다', () => {
  seedBothQueued('2026-08-05-01', 'research');
  const pending = beginDrain();
  assert.equal(pending.length, 2);
  assert.deepEqual(pending.map((p) => p.bucket).sort(), ['personal', 'work']);
  assert.equal(readDrain().length, 2);
  beginDrain(); // 두 번째 호출도 늘리지 않는다 (idempotent)
  assert.equal(readDrain().length, 2);
});

test('markDone 은 bucket+slug 가 맞는 행만 전이시킨다', () => {
  seedBothQueued('2026-08-05-01', 'research');
  beginDrain();
  const it = claimNext(1000);
  assert.equal(markDone(it.bucket === 'personal' ? 'work' : 'personal', it.slug, 2000).code, 1); // 남의 버킷
  assert.equal(markDone(it.bucket, it.slug, 2000).code, 0);
  const rows = readDrain();
  assert.equal(rows.find((r) => r.bucket === it.bucket).status, 'done');
  assert.equal(rows.find((r) => r.bucket !== it.bucket).status, 'pending'); // 다른 버킷 행은 그대로
});

test('failed 재시도 판정도 bucket+slug 로 본다', () => {
  seedBothQueued('2026-08-05-01', 'research');
  beginDrain();
  const it = claimNext(1000);
  markFail(it.bucket, it.slug, 'timeout', 2000);
  // 그 버킷 쪽만 큐를 풀어 둔다 — 재시도 대상에서 빠져야 한다
  writeRegistry(it.bucket, [
    { title: 't', slug: it.slug, type: 'idea', status: 'open', bucket: it.bucket, created: '2026-08-01', queued: null },
  ]);
  beginDrain(3000);
  const rows = readDrain();
  assert.equal(rows.find((r) => r.bucket === it.bucket).status, 'failed'); // 큐 풀림 → 재시도 안 함
});

// begin 과 claim 사이는 사람의 시간이다 — 그 사이에 큐를 풀거나 종류를 바꿀 수 있다.
// 스냅샷을 그대로 믿으면 취소한 항목이 백그라운드에서 돌고, 바뀐 종류가 무시된다.
test('큐를 푼 항목의 pending 행은 다음 beginDrain 이 걷어낸다', () => {
  seedQueued('a', 'research');
  beginDrain();
  assert.equal(readDrain().length, 1);
  seedQueued('a', null); // 사용자가 item queue --set none 으로 취소
  const pending = beginDrain(2000);
  assert.equal(pending.length, 0);
  assert.equal(readDrain().length, 0);
});

test('항목이 사라져도 pending 행은 걷어낸다', () => {
  seedQueued('a', 'research');
  beginDrain();
  writeRegistry('personal', []);
  assert.equal(beginDrain(2000).length, 0);
  assert.equal(readDrain().length, 0);
});

test('queued 종류가 바뀌면 pending 행의 kind 를 갱신한다', () => {
  seedQueued('a', 'research');
  beginDrain();
  seedQueued('a', 'prototype'); // item queue --set prototype 으로 종류 변경
  const pending = beginDrain(2000);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].kind, 'prototype');
  assert.equal(readDrain()[0].kind, 'prototype');
});

// 재대조는 pending 에만 건다. 이미 워커가 잡은 running 행을 지우면 markDone/markFail 이
// 걸 자리를 잃고, 끝난 기록(done/failed)을 지우면 보고 대기 중인 결과가 사라진다.
test('running 행은 registry 재대조가 건드리지 않는다', () => {
  seedQueued('a', 'research');
  beginDrain();
  claimNext(1000);
  writeRegistry('personal', []);
  beginDrain(2000);
  const rows = readDrain();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'running');
});

test('보고 전 done 행은 registry 재대조가 건드리지 않는다', () => {
  seedQueued('a', 'research');
  beginDrain();
  claimNext(1000);
  markDone('personal', 'a', 2000); // 끝나면서 큐도 풀렸다 (registry 에는 이제 없다)
  writeRegistry('personal', []);
  beginDrain(3000);
  assert.equal(readDrain().length, 1);
  assert.deepEqual(takeReport().map((r) => r.slug), ['a']); // 보고까지 살아남는다
});

test('markReported 는 bucket+slug 쌍으로 표시한다', () => {
  seedBothQueued('2026-08-05-01', 'research');
  beginDrain();
  const first = claimNext(1000);
  markDone(first.bucket, first.slug, 2000);
  const second = claimNext(3000);
  markDone(second.bucket, second.slug, 4000);
  assert.equal(markReported([{ bucket: first.bucket, slug: first.slug }]), 1);
  const rows = readDrain();
  assert.equal(rows.find((r) => r.bucket === first.bucket).reported, true);
  assert.equal(rows.find((r) => r.bucket === second.bucket).reported, false);
});
