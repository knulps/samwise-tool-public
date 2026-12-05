// test/detail.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detailPath, ensureDetail, detailSections, detailStamp, readDetail } from '../src/lib/detail.mjs';
import { itemsDir } from '../src/lib/config.mjs';

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-detail-'));
});

test('detailPath 는 기본으로 items/<slug>.md', () => {
  assert.equal(detailPath('personal', 'my-idea'), path.join(itemsDir('personal'), 'my-idea.md'));
});

test('폴더형으로 승격된 항목은 items/<slug>/note.md', () => {
  const dir = path.join(itemsDir('personal'), 'grown');
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(detailPath('personal', 'grown'), path.join(dir, 'note.md'));
});

test('ensureDetail 은 없으면 제목 뼈대로 만들고 경로를 준다', () => {
  const p = ensureDetail('personal', 'fresh', '새 아이디어');
  assert.equal(p, detailPath('personal', 'fresh'));
  assert.equal(fs.readFileSync(p, 'utf8'), '# 새 아이디어\n');
});

test('ensureDetail 은 이미 있으면 내용을 건드리지 않는다', () => {
  const p = ensureDetail('personal', 'kept', '제목');
  fs.appendFileSync(p, '\n## 조사 (2026-08-04)\n내용\n');
  const before = fs.readFileSync(p, 'utf8');
  ensureDetail('personal', 'kept', '다른 제목');
  assert.equal(fs.readFileSync(p, 'utf8'), before);
});

test('폴더형에도 ensureDetail 이 note.md 를 만든다', () => {
  const dir = path.join(itemsDir('work'), 'folder-item');
  fs.mkdirSync(dir, { recursive: true });
  const p = ensureDetail('work', 'folder-item', '큰 항목');
  assert.equal(p, path.join(dir, 'note.md'));
  assert.ok(fs.existsSync(p));
});

test('detailSections 는 조사·프로토타입 섹션 유무를 알려준다', () => {
  const p = ensureDetail('personal', 'sec-item', '제목');
  fs.appendFileSync(p, '\n## 조사 (2026-08-05)\n내용\n');
  assert.deepEqual(detailSections('personal', 'sec-item'), { researched: true, prototyped: false, applied: false });
  fs.appendFileSync(p, '\n## 프로토타입 (2026-08-05)\n- 위치: prototypes/sec-item/\n');
  assert.deepEqual(detailSections('personal', 'sec-item'), { researched: true, prototyped: true, applied: false });
});

test('detailSections 는 세부 파일이 없으면 모두 false', () => {
  assert.deepEqual(detailSections('personal', 'ghost'), { researched: false, prototyped: false, applied: false });
});

test('detailSections 는 본문 중간 언급에 속지 않는다', () => {
  const p = ensureDetail('personal', 'mention', '제목');
  fs.appendFileSync(p, '\n조사 예정이라는 말과 ## 조사같은건아님 이라는 제목 비슷한 줄\n');
  assert.deepEqual(detailSections('personal', 'mention'), { researched: false, prototyped: false, applied: false });
});

test('detailStamp 는 표식이 안 바뀌는 append 도 잡아낸다', () => {
  const p = ensureDetail('personal', 'stamp-item', '제목');
  fs.appendFileSync(p, '\n## 반영 (2026-08-07)\n- 한 것: 처음\n');
  const first = detailStamp('personal', 'stamp-item');
  fs.appendFileSync(p, '\n## 반영 (2026-08-08)\n- 한 것: 두 번째\n');
  // 같은 밀리초 안에 덧붙어도 크기가 달라져 값이 움직인다 — 이 성질이 이 표식의 전부다.
  assert.notEqual(detailStamp('personal', 'stamp-item'), first);
});

test('detailStamp 는 세부 파일이 없으면 null', () => {
  assert.equal(detailStamp('personal', 'ghost'), null);
});

test('readDetail 은 있는 파일의 본문과 경로를 준다', () => {
  const p = ensureDetail('personal', 'read-me', '제목');
  fs.appendFileSync(p, '\n## 조사 (2026-08-05)\n찾은 것\n');
  const r = readDetail('personal', 'read-me');
  assert.equal(r.path, p);
  assert.equal(r.body, fs.readFileSync(p, 'utf8'));
});

test('readDetail 은 없으면 body 가 null 이고 파일을 만들지 않는다', () => {
  const r = readDetail('personal', 'nothing-here');
  assert.equal(r.body, null);
  assert.equal(r.path, detailPath('personal', 'nothing-here'));
  // 조회가 파일을 만들면 "아직 아무것도 안 쓴 항목" 이 화면을 여는 것만으로 쓴 것이 된다.
  assert.equal(fs.existsSync(r.path), false);
});

test('readDetail 은 폴더형 항목의 note.md 를 읽는다', () => {
  const dir = path.join(itemsDir('work'), 'grown-item');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'note.md'), '# 큰 항목\n', 'utf8');
  assert.equal(readDetail('work', 'grown-item').body, '# 큰 항목\n');
});

test('detailSections 는 반영 구획을 알려준다', () => {
  const p = ensureDetail('personal', 'applied-item', '제목');
  fs.appendFileSync(p, '\n## 반영 (2026-08-07)\n- 대상: C:\\proj\\x\n');
  assert.deepEqual(detailSections('personal', 'applied-item'), {
    researched: false, prototyped: false, applied: true,
  });
});

test('detailSections 는 본문에 스친 반영 언급에 속지 않는다', () => {
  const p = ensureDetail('personal', 'applied-mention', '제목');
  fs.appendFileSync(p, '\n반영은 나중에 한다. ## 반영예정 이라는 줄\n');
  assert.equal(detailSections('personal', 'applied-mention').applied, false);
});
