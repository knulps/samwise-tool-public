// test/classify.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyItems } from '../src/lib/classify.mjs';

const items = [
  { title: '지남건', slug: 's1', type: 'task', status: 'open', bucket: 'personal', created: '2026-07-01', priority: 'p1', due: '2026-07-10' },
  { title: '곧건', slug: 's2', type: 'task', status: 'open', bucket: 'personal', created: '2026-07-14', priority: 'p2', due: '2026-07-16' },
  { title: '방치건', slug: 's3', type: 'idea', status: 'open', bucket: 'personal', created: '2026-06-20', priority: null, due: null },
  { title: '최근건', slug: 's4', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-14', priority: null, due: null },
  { title: '우선건', slug: 's5', type: 'task', status: 'open', bucket: 'work', created: '2026-07-14', priority: 'p0', due: null },
  { title: '큐건', slug: 's6', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-13', priority: null, due: null, queued: 'research' },
  { title: '완료건', slug: 's7', type: 'task', status: 'done', bucket: 'personal', created: '2026-06-01' },
  { title: '완료큐건', slug: 's8', type: 'idea', status: 'done', bucket: 'personal', created: '2026-07-01', queued: 'research' },
];

const titles = (list) => list.map((i) => i.title);

test('overdue 는 기한이 오늘보다 이른 open 항목', () => {
  const s = classifyItems(items, '2026-07-15');
  assert.deepEqual(titles(s.overdue), ['지남건']);
});

test('dueSoon 은 오늘 포함 3일 이내 기한', () => {
  const s = classifyItems(items, '2026-07-15');
  assert.deepEqual(titles(s.dueSoon), ['곧건']);
});

test('focus 는 p0·p1 중 overdue·dueSoon 에 안 나온 것', () => {
  const s = classifyItems(items, '2026-07-15');
  assert.deepEqual(titles(s.focus), ['우선건']);
});

test('stale 은 기한 없고 생성 14일 지난 open 항목', () => {
  const s = classifyItems(items, '2026-07-15');
  assert.deepEqual(titles(s.stale), ['방치건']);
});

test('queued 는 done 이 아닌 큐 항목만', () => {
  const s = classifyItems(items, '2026-07-15');
  assert.deepEqual(titles(s.queued), ['큐건']);
});

test('done 항목은 어느 섹션에도 안 나온다', () => {
  const s = classifyItems(items, '2026-07-15');
  const all = [...s.overdue, ...s.dueSoon, ...s.focus, ...s.stale, ...s.queued];
  assert.ok(!titles(all).includes('완료건'));
  assert.ok(!titles(all).includes('완료큐건'));
});

test('빈 입력은 빈 섹션들을 준다', () => {
  const s = classifyItems([], '2026-07-15');
  assert.deepEqual(s, { overdue: [], dueSoon: [], focus: [], stale: [], queued: [], rest: [] });
});

test('rest 는 어느 칸에도 안 걸린 항목을 담는다', () => {
  const s = classifyItems(items, '2026-07-15');
  assert.deepEqual(titles(s.rest), ['최근건', '큐건']);
});

test('someday 항목도 보드에 남는다 (되돌릴 수 있어야 한다)', () => {
  const withSomeday = [
    ...items,
    { title: '언젠가건', slug: 's9', type: 'idea', status: 'someday', bucket: 'personal', created: '2026-07-14' },
  ];
  const s = classifyItems(withSomeday, '2026-07-15');
  assert.ok(titles(s.rest).includes('언젠가건'));
});

test('done 항목은 rest 에도 안 들어간다', () => {
  const s = classifyItems(items, '2026-07-15');
  assert.ok(!titles(s.rest).includes('완료건'));
});

test('open 항목은 하나도 빠짐없이 어딘가에 담긴다', () => {
  const s = classifyItems(items, '2026-07-15');
  const placed = [...s.overdue, ...s.dueSoon, ...s.focus, ...s.stale, ...s.rest];
  const open = items.filter((i) => i.status === 'open');
  assert.deepEqual(titles(placed).sort(), titles(open).sort());
});
