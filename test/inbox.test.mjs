// test/inbox.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize, parseInboxLine } from '../src/lib/inbox.mjs';

test('줄표 앞까지가 제목', () => {
  assert.equal(
    summarize('샘플 로그를 로컬 파일로 내보내기 — 테스트 데이터가 준비되면 진행, 우선순위 높음.'),
    '샘플 로그를 로컬 파일로 내보내기'
  );
});

test('문장 끝까지가 제목', () => {
  assert.equal(
    summarize('문서 검색 인덱스를 교체해야 한다. 다른 부분은 다 되었는데 그부분이 안되어있음.'),
    '문서 검색 인덱스를 교체해야 한다.'
  );
});

test('끊을 데가 없으면 길이로 자르고 말줄임표', () => {
  const out = summarize('가'.repeat(80));
  assert.equal(out.length, 46);
  assert.ok(out.endsWith('…'));
});

test('짧은 글은 그대로 둔다', () => {
  assert.equal(summarize('짧은 메모'), '짧은 메모');
});

test('빈 값은 빈 문자열', () => {
  assert.equal(summarize(''), '');
  assert.equal(summarize(null), '');
});

test('여러 공백과 줄바꿈은 한 칸으로', () => {
  assert.equal(summarize('앞  \n  뒤'), '앞 뒤');
});

test('parseInboxLine 은 시각과 본문을 가른다', () => {
  const raw = '- [2026-07-24 12:53] 사무실 입구에 대시보드를 만들고 싶음.';
  const p = parseInboxLine(raw);
  assert.equal(p.raw, raw);
  assert.equal(p.when, '2026-07-24 12:53');
  assert.equal(p.body, '사무실 입구에 대시보드를 만들고 싶음.');
  assert.equal(p.summary, '사무실 입구에 대시보드를 만들고 싶음.');
});

test('parseInboxLine 은 형식이 달라도 원문을 잃지 않는다', () => {
  const p = parseInboxLine('형식 밖의 줄');
  assert.equal(p.raw, '형식 밖의 줄');
  assert.equal(p.when, '');
  assert.equal(p.body, '형식 밖의 줄');
});
