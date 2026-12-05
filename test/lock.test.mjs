// test/lock.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withLock } from '../src/lib/lock.mjs';

let dir;
let target;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-lock-'));
  target = path.join(dir, 'items.yaml');
});

test('값을 그대로 돌려주고 잠금 파일을 남기지 않는다', () => {
  assert.equal(withLock(target, () => 42), 42);
  assert.equal(fs.existsSync(`${target}.lock`), false);
});

test('예외가 나도 잠금을 푼다', () => {
  assert.throws(() => withLock(target, () => { throw new Error('터짐'); }), /터짐/);
  assert.equal(fs.existsSync(`${target}.lock`), false);
});

test('같은 프로세스 안에서 중첩해도 막히지 않는다 (재진입)', () => {
  const out = withLock(target, () => withLock(target, () => '안쪽까지 됨'));
  assert.equal(out, '안쪽까지 됨');
  assert.equal(fs.existsSync(`${target}.lock`), false);
});

test('잠금 안에서는 잠금 파일이 실제로 있다', () => {
  withLock(target, () => {
    assert.equal(fs.existsSync(`${target}.lock`), true);
  });
});

test('죽은 프로세스가 남긴 잠금은 시각과 무관하게 바로 걷어낸다', () => {
  // 없는 PID 를 주인으로 적어 둔다 — 방금 만든 잠금이어도 주인이 죽었으면 회수한다.
  fs.writeFileSync(`${target}.lock`, '999999:0:0', 'utf8');
  assert.equal(withLock(target, () => '진행됨'), '진행됨');
});

test('살아 있는 주인의 잠금은 시간이 지나도 뺏지 않는다', () => {
  // 지금 이 프로세스를 주인으로 적고 시각을 아주 옛날로 돌린다.
  // 시간만 보고 회수하면 상호 배제가 무너진다 — 기다리다 포기해야 맞다.
  fs.writeFileSync(`${target}.lock`, `${process.pid}:0:0`, 'utf8');
  const old = new Date(Date.now() - 30_000);
  fs.utimesSync(`${target}.lock`, old, old);
  assert.throws(() => withLock(target, () => '들어가면 안 됨'), /lock-timeout/);
});

test('막 만들어져 표식이 아직 없는 잠금은 곧바로 뺏지 않는다', () => {
  // 잠금 파일을 만든 직후~표식을 적기 전의 찰나. 여기서 곧장 뺏으면
  // 살아 있는 주인과 둘이 같이 들어간다. 유예가 지난 뒤에야 회수해야 한다.
  fs.writeFileSync(`${target}.lock`, '', 'utf8');
  const t0 = Date.now();
  assert.equal(withLock(target, () => '유예 뒤 진행'), '유예 뒤 진행');
  assert.ok(Date.now() - t0 >= 1500, `너무 빨리 들어갔다: ${Date.now() - t0}ms`);
});

test('표식 없이 오래 남은 잠금은 걷어낸다 (그 사이 죽은 경우)', () => {
  fs.writeFileSync(`${target}.lock`, '', 'utf8');
  const old = new Date(Date.now() - 10_000);
  fs.utimesSync(`${target}.lock`, old, old);
  assert.equal(withLock(target, () => '진행됨'), '진행됨');
});

test('잠금 시간 초과 오류에 어느 파일인지 담는다', () => {
  fs.writeFileSync(`${target}.lock`, `${process.pid}:0:0`, 'utf8');
  assert.throws(() => withLock(target, () => 'x'), (e) => e.message.includes(`${target}.lock`));
});

test('대상 폴더가 없어도 만들어 쓴다', () => {
  const deep = path.join(dir, '없던', '폴더', 'items.yaml');
  assert.equal(withLock(deep, () => 'ok'), 'ok');
});

test('남이 회수해 새로 만든 잠금은 지우지 않는다', () => {
  const lock = `${target}.lock`;
  withLock(target, () => {
    // 잠금을 쥔 사이 남이 회수하고 자기 것으로 새로 만든 상황을 흉내낸다
    fs.writeFileSync(lock, '남의-표식', 'utf8');
  });
  // 내 것이 아니므로 지우면 안 된다
  assert.equal(fs.existsSync(lock), true);
  assert.equal(fs.readFileSync(lock, 'utf8'), '남의-표식');
});

test('잠금 파일에 소유 표식을 남긴다', () => {
  withLock(target, () => {
    const mark = fs.readFileSync(`${target}.lock`, 'utf8');
    assert.ok(mark.startsWith(`${process.pid}:`), `표식이 없다: ${mark}`);
  });
});
