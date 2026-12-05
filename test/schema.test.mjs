// test/schema.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateItem, TYPES, STATUSES, PRIORITIES, ORIGINS } from '../src/lib/schema.mjs';

const valid = {
  title: 'SaaS 하나', slug: '2026-07-15-01', type: 'idea',
  status: 'open', bucket: 'personal', created: '2026-07-15',
  priority: 'p2', due: null, queued: null, tags: ['saas'],
};

test('valid item returns no errors', () => {
  assert.deepEqual(validateItem(valid), []);
});

test('missing required field is reported', () => {
  const { title, ...noTitle } = valid;
  assert.ok(validateItem(noTitle).includes('missing:title'));
});

test('bad enum values are reported', () => {
  const errs = validateItem({ ...valid, type: 'nope', status: 'weird', priority: 'p9' });
  assert.ok(errs.includes('type:nope'));
  assert.ok(errs.includes('status:weird'));
  assert.ok(errs.includes('priority:p9'));
});

test('bad date format is reported', () => {
  assert.ok(validateItem({ ...valid, due: '07/15' }).includes('due:07/15'));
});

test('null priority/due/queued are allowed', () => {
  assert.deepEqual(validateItem({ ...valid, priority: null, due: null, queued: null }), []);
});

test('bad slug is reported', () => {
  assert.ok(validateItem({ ...valid, slug: 'Has Space' }).includes('slug:Has Space'));
});

test('enum constants exported', () => {
  assert.deepEqual(TYPES, ['idea', 'task']);
  assert.deepEqual(STATUSES, ['open', 'done', 'someday']);
  assert.deepEqual(PRIORITIES, ['p0', 'p1', 'p2', 'p3']);
});

test('project 는 문자열이면 통과한다', () => {
  assert.deepEqual(validateItem({ ...valid, project: 'C:\\Projects\\demo_dashboard' }), []);
});

test('project 는 없거나 null 이어도 통과한다', () => {
  assert.deepEqual(validateItem({ ...valid, project: null }), []);
});

test('project 가 문자열이 아니면 걸린다', () => {
  const errs = validateItem({ ...valid, project: 123 });
  assert.ok(errs.some((e) => e.startsWith('project:')));
});

test('tags 가 배열이 아니면 걸린다 (손으로 스칼라로 적은 경우)', () => {
  const errs = validateItem({ ...valid, tags: '급함' });
  assert.ok(errs.some((e) => e.startsWith('tags:')));
});

test('tags 는 없거나 배열이면 통과한다', () => {
  assert.deepEqual(validateItem({ ...valid, tags: undefined }), []);
  assert.deepEqual(validateItem({ ...valid, tags: ['a', 'b'] }), []);
});

// origin 은 선택 필드다 — 없으면 사용자 항목으로 본다.
test('origin 은 없거나 null 이어도 통과한다', () => {
  assert.deepEqual(validateItem(valid), []);
  assert.deepEqual(validateItem({ ...valid, origin: null }), []);
  assert.deepEqual(validateItem({ ...valid, origin: undefined }), []);
});

test('origin 은 assistant 면 통과한다', () => {
  assert.deepEqual(validateItem({ ...valid, origin: 'assistant' }), []);
  assert.deepEqual(validateItem({ ...valid, origin: 'user' }), []);
});

test('origin 이 목록에 없으면 걸린다', () => {
  assert.ok(validateItem({ ...valid, origin: 'banana' }).includes('origin:banana'));
});

test('ORIGINS 상수가 나온다', () => {
  assert.deepEqual(ORIGINS, ['user', 'assistant']);
});
