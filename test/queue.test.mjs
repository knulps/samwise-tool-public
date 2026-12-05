// test/queue.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setQueued } from '../src/lib/queue.mjs';
import { readRegistry, writeRegistry } from '../src/lib/store.mjs';

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-queue-'));
});

function seed(bucket, slug, over = {}) {
  writeRegistry(bucket, [
    { title: '제목', slug, type: 'idea', status: 'open', bucket, created: '2026-08-01', queued: null, ...over },
  ]);
}

test('setQueued 는 personal 항목에 큐를 표시한다', () => {
  seed('personal', 'a-idea');
  const r = setQueued('a-idea', 'research');
  assert.equal(r.code, 0);
  assert.equal(r.bucket, 'personal');
  assert.equal(readRegistry('personal')[0].queued, 'research');
});

test('setQueued 는 work 버킷도 찾는다', () => {
  seed('work', 'b-task');
  const r = setQueued('b-task', 'prototype');
  assert.equal(r.code, 0);
  assert.equal(readRegistry('work')[0].queued, 'prototype');
});

test('setQueued 는 null 로 해제한다', () => {
  seed('personal', 'c-idea', { queued: 'research' });
  const r = setQueued('c-idea', null);
  assert.equal(r.code, 0);
  assert.equal(readRegistry('personal')[0].queued, null);
});

test('없는 slug 는 not-found 오류', () => {
  seed('personal', 'exists');
  const r = setQueued('ghost', 'research');
  assert.equal(r.code, 1);
  assert.deepEqual(r.errors, ['not-found:ghost']);
});

test('잘못된 kind 는 검증 오류 (레지스트리 안 건드림)', () => {
  seed('personal', 'd-idea');
  const r = setQueued('d-idea', 'banana');
  assert.equal(r.code, 1);
  assert.deepEqual(r.errors, ['queued:banana']);
  assert.equal(readRegistry('personal')[0].queued, null);
});

// slug 는 버킷별로 채번된다(src/lib/slug.mjs) — 같은 날 personal·work 둘 다 `2026-08-05-01` 이 나온다.
// 그래서 slug 만으로 항목을 집으면 엉뚱한 버킷을 건드린다.
function seedBoth(slug) {
  seed('personal', slug, { title: '개인쪽' });
  seed('work', slug, { title: '업무쪽' });
}

test('버킷을 지정하면 그 버킷만 바꾼다 (같은 slug 가 양쪽에 있어도)', () => {
  seedBoth('2026-08-05-01');
  const r = setQueued('2026-08-05-01', 'research', { bucket: 'work' });
  assert.equal(r.code, 0);
  assert.equal(r.bucket, 'work');
  assert.equal(readRegistry('work')[0].queued, 'research');
  assert.equal(readRegistry('personal')[0].queued, null); // 남의 버킷은 그대로
});

test('버킷 미지정 + 양쪽에 같은 slug 면 ambiguous 오류 — 아무것도 안 바뀐다', () => {
  seedBoth('2026-08-05-01');
  const r = setQueued('2026-08-05-01', 'research');
  assert.equal(r.code, 1);
  assert.deepEqual(r.errors, ['ambiguous-slug:2026-08-05-01']);
  assert.equal(readRegistry('personal')[0].queued, null);
  assert.equal(readRegistry('work')[0].queued, null);
});

test('버킷을 지정하면 다른 버킷에만 있는 slug 는 not-found', () => {
  seed('work', 'only-work');
  const r = setQueued('only-work', 'research', { bucket: 'personal' });
  assert.equal(r.code, 1);
  assert.deepEqual(r.errors, ['not-found:personal:only-work']);
  assert.equal(readRegistry('work')[0].queued, null);
});

test('없는 버킷 이름은 검증 오류', () => {
  seed('personal', 'x');
  const r = setQueued('x', 'research', { bucket: 'banana' });
  assert.equal(r.code, 1);
  assert.deepEqual(r.errors, ['bucket:banana']);
  assert.equal(readRegistry('personal')[0].queued, null);
});

test('다른 항목은 건드리지 않는다', () => {
  writeRegistry('personal', [
    { title: 'A', slug: 'aa', type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: null },
    { title: 'B', slug: 'bb', type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: 'prototype' },
  ]);
  setQueued('aa', 'research');
  const items = readRegistry('personal');
  assert.equal(items.find((i) => i.slug === 'bb').queued, 'prototype');
});

// 읽기가 잠금 밖이면, 잠금을 쥔 다른 쪽이 그 사이 넣은 항목을 통째로 덮어써 잃는다
// (읽어 둔 배열로 파일 전체를 다시 쓰기 때문).
// 순서를 확실히 못 박기 위해 표식 파일로 손을 맞춘다:
//   자식이 잠금을 쥐고(A) → 부모가 "이제 부른다"고 알리고(B) → 자식이 잠깐 뒤 항목을 넣고 잠금을 놓는다.
// 부모의 읽기가 잠금 밖이면 B 직후의(항목 하나뿐인) 내용을 읽어 뒀다가 자식의 추가를 덮어쓴다.
test('setQueued 는 읽기-수정-쓰기를 한 잠금 안에서 한다 (동시 쓰기 유실 방지)', async () => {
  seed('personal', 'a-idea');
  const home = process.env.SAMWISE_HOME;
  const markA = path.join(home, 'held.mark');   // 자식: 잠금 쥠
  const markB = path.join(home, 'go.mark');     // 부모: setQueued 부르기 직전
  const script = path.join(home, 'holder.mjs');
  const url = (m) => JSON.stringify(new URL(`../src/lib/${m}`, import.meta.url).href);
  fs.writeFileSync(script, `
    import fs from 'node:fs';
    const { withLock } = await import(${url('lock.mjs')});
    const { readRegistry, writeRegistry } = await import(${url('store.mjs')});
    const { registryPath } = await import(${url('config.mjs')});
    const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    withLock(registryPath('personal'), () => {
      fs.writeFileSync(process.env.MARK_A, 'x');
      const until = Date.now() + 2000;
      while (!fs.existsSync(process.env.MARK_B) && Date.now() < until) nap(5); // 부모가 부를 때까지
      nap(200); // 부모의 읽기가 잠금 밖이면 이 사이에 끝나 버린다
      const items = readRegistry('personal');
      items.push({ title: '끼어든 항목', slug: 'z-late', type: 'idea', status: 'open',
                   bucket: 'personal', created: '2026-08-01', queued: null });
      writeRegistry('personal', items);
    });
  `, 'utf8');

  const child = spawn(process.execPath, [script], {
    env: { ...process.env, SAMWISE_HOME: home, MARK_A: markA, MARK_B: markB }, stdio: 'ignore',
  });
  const exited = new Promise((res) => child.on('close', res));
  while (!fs.existsSync(markA)) await new Promise((r) => setTimeout(r, 5)); // 자식이 잠금을 쥘 때까지

  fs.writeFileSync(markB, 'x');
  const r = setQueued('a-idea', 'research', { bucket: 'personal' }); // 잠금을 기다렸다 실행돼야 한다
  await exited;

  assert.equal(r.code, 0);
  const items = readRegistry('personal');
  assert.deepEqual(items.map((i) => i.slug).sort(), ['a-idea', 'z-late']); // 끼어든 항목이 살아 있어야
  assert.equal(items.find((i) => i.slug === 'a-idea').queued, 'research');
});
