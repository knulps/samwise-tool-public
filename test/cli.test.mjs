// test/cli.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRegistry } from '../src/lib/store.mjs';

const CLI = fileURLToPath(new URL('../bin/samwise.mjs', import.meta.url));
let env;
beforeEach(() => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-cli-'));
  // 자식(CLI)과 이 프로세스가 같은 저장소를 보게 한다 — 결과를 readRegistry 로 확인하려면 필요하다.
  process.env.SAMWISE_HOME = home;
  env = { ...process.env, SAMWISE_HOME: home };
});
function run(args) {
  return execFileSync('node', [CLI, ...args], { env, encoding: 'utf8' });
}
// 종료 코드까지 봐야 하는 경우 — run 은 0 이 아니면 예외를 던지므로 여기서 받아 준다.
function runExit(args) {
  try {
    return { status: 0, stdout: execFileSync('node', [CLI, ...args], { env, encoding: 'utf8' }) };
  } catch (e) {
    return { status: e.status, stdout: e.stdout ?? '' };
  }
}

test('add captures text to inbox', () => {
  const out = run(['add', '테스트', '아이디어']);
  assert.match(out, /captured: 테스트 아이디어/);
});

test('summary on empty store prints friendly message', () => {
  const out = run(['summary']);
  assert.match(out, /samwise add/);
});

test('lint on empty store prints OK', () => {
  const out = run(['lint']);
  assert.match(out, /lint: OK/);
});

test('item add then summary surfaces the item (validated write path)', () => {
  run(['item', 'add', '--title', '급한거', '--type', 'task', '--priority', 'p0', '--bucket', 'personal']);
  const out = run(['summary']);
  assert.match(out, /급한거/);
});

test('item add with bad type exits non-zero', () => {
  assert.throws(() => run(['item', 'add', '--title', 'X', '--type', 'bogus']));
});

test('unknown command exits non-zero', () => {
  assert.throws(() => run(['bogus']));
});

test('item queue 는 기존 항목에 큐를 표시하고 해제한다', () => {
  run(['item', 'add', '--title', '큐 대상', '--type', 'idea']);
  const slug = readRegistry('personal')[0].slug;
  run(['item', 'queue', '--slug', slug, '--set', 'research']);
  assert.equal(readRegistry('personal')[0].queued, 'research');
  run(['item', 'queue', '--slug', slug, '--set', 'none']);
  assert.equal(readRegistry('personal')[0].queued, null);
});

test('item queue 는 없는 slug 면 실패한다', () => {
  assert.throws(() => run(['item', 'queue', '--slug', 'ghost', '--set', 'research']));
});

test('item queue 는 잘못된 --set 이면 실패한다', () => {
  run(['item', 'add', '--title', '큐 대상', '--type', 'idea']);
  const slug = readRegistry('personal')[0].slug;
  assert.throws(() => run(['item', 'queue', '--slug', slug, '--set', 'banana']));
});

test('item detail 은 세부 파일을 만들고 절대경로를 출력한다', () => {
  run(['item', 'add', '--title', '세부 대상', '--type', 'idea']);
  const slug = readRegistry('personal')[0].slug;
  const p = run(['item', 'detail', '--slug', slug]).trim();
  assert.ok(path.isAbsolute(p));
  assert.ok(fs.existsSync(p));
  assert.match(fs.readFileSync(p, 'utf8'), /^# 세부 대상/);
});

test('item detail 은 없는 slug 면 실패한다', () => {
  assert.throws(() => run(['item', 'detail', '--slug', 'ghost']));
});

test('drain begin→claim→done 흐름이 CLI 로 돈다', () => {
  run(['item', 'add', '--title', '큐 항목', '--type', 'idea', '--queued', 'research']);
  const r1 = runExit(['drain', 'begin']);
  assert.equal(r1.status, 0);
  assert.match(r1.stdout, /pending: 1/);
  const r2 = runExit(['drain', 'claim']);
  assert.equal(r2.status, 0);
  const claimed = JSON.parse(r2.stdout); // {slug, bucket, kind, title}
  assert.equal(claimed.kind, 'research');
  assert.equal(claimed.bucket, 'personal');
  const r3 = runExit(['drain', 'done', '--bucket', claimed.bucket, '--slug', claimed.slug]);
  assert.equal(r3.status, 0);
});

test('claim 할 것이 없으면 출력 없이 status 3', () => {
  const r = runExit(['drain', 'claim']);
  assert.equal(r.status, 3);
  assert.equal(r.stdout.trim(), '');
});

test('drain status 는 상태별 건수를, report 는 미보고 결과를 준다', () => {
  run(['item', 'add', '--title', '큐 항목', '--type', 'idea', '--queued', 'research']);
  run(['drain', 'begin']);
  const { slug, bucket } = JSON.parse(run(['drain', 'claim']));
  run(['drain', 'fail', '--bucket', bucket, '--slug', slug, '--note', '테스트 실패']);
  assert.match(run(['drain', 'status']), /failed 1/);
  const rep = run(['drain', 'report']).trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rep.length, 1);
  assert.equal(rep[0].note, '테스트 실패');
  assert.equal(run(['drain', 'report']).trim(), ''); // 두 번째는 빈 목록
});

test('sync 는 repo 없는 버킷을 조용히 건너뛴다', () => {
  const r = runExit(['sync']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /personal.*건너뜀/);
  assert.match(r.stdout, /work.*건너뜀/);
});

test('drain done 은 --slug/--bucket 이 없거나 running 이 아니면 실패한다', () => {
  assert.throws(() => run(['drain', 'done']));
  // 기계 창구라 버킷 생략을 봐주지 않는다 — slug 는 버킷별 채번이라 짐작하면 남의 행을 전이시킨다
  assert.throws(() => run(['drain', 'done', '--slug', 'ghost']));
  assert.throws(() => run(['drain', 'done', '--bucket', 'banana', '--slug', 'ghost']));
  assert.throws(() => run(['drain', 'done', '--bucket', 'personal', '--slug', 'ghost']));
});

// slug 는 버킷별 채번이라, 같은 날 personal·work 에 항목을 하나씩 넣으면 slug 가 똑같이 나온다.
// 이 상태에서 slug 만으로 지정하면 어느 쪽인지 알 수 없다.
test('같은 날 두 버킷에 넣은 항목은 slug 가 겹친다 — --bucket 이 필요하다', () => {
  run(['item', 'add', '--title', '개인쪽', '--type', 'idea', '--bucket', 'personal']);
  run(['item', 'add', '--title', '업무쪽', '--type', 'idea', '--bucket', 'work']);
  const slug = readRegistry('personal')[0].slug;
  assert.equal(readRegistry('work')[0].slug, slug); // 전역 유일이 아니다

  // 버킷 없이 부르면 아무것도 바꾸지 않고 멈춘다
  assert.throws(() => run(['item', 'queue', '--slug', slug, '--set', 'research']));
  assert.equal(readRegistry('personal')[0].queued, null);
  assert.equal(readRegistry('work')[0].queued, null);
  assert.throws(() => run(['item', 'detail', '--slug', slug]));

  // 버킷을 주면 그 쪽만 바뀐다
  run(['item', 'queue', '--bucket', 'work', '--slug', slug, '--set', 'research']);
  assert.equal(readRegistry('work')[0].queued, 'research');
  assert.equal(readRegistry('personal')[0].queued, null);

  const p = run(['item', 'detail', '--bucket', 'personal', '--slug', slug]).trim();
  assert.match(fs.readFileSync(p, 'utf8'), /^# 개인쪽/);
});

// 도구(Claude)가 등록한 유지보수 항목을 사람이 넣은 항목과 화면에서 구분하기 위한 밑작업이다.
test('item add --origin assistant 는 출처를 레지스트리에 남긴다', () => {
  run(['item', 'add', '--title', '도구가 넣은 항목', '--type', 'task', '--origin', 'assistant']);
  assert.equal(readRegistry('personal')[0].origin, 'assistant');
});

// user 는 기본값이라 굳이 적지 않는다 — 레지스트리에 의미 없는 줄이 늘지 않게 한다.
test('item add 에 --origin 이 없으면 origin 필드를 넣지 않는다', () => {
  run(['item', 'add', '--title', '사람이 넣은 항목', '--type', 'task']);
  assert.equal('origin' in readRegistry('personal')[0], false);
  run(['item', 'add', '--title', '사람이 직접 표시', '--type', 'task', '--origin', 'user']);
  assert.equal('origin' in readRegistry('personal')[1], false);
});

test('item add 는 모르는 --origin 값을 거절한다', () => {
  const r = runExit(['item', 'add', '--title', 'X', '--type', 'task', '--origin', 'banana']);
  assert.notEqual(r.status, 0);
  assert.equal(readRegistry('personal').length, 0);
});

test('item queue 는 없는 버킷 이름을 거절한다', () => {
  run(['item', 'add', '--title', '큐 대상', '--type', 'idea']);
  const slug = readRegistry('personal')[0].slug;
  assert.throws(() => run(['item', 'queue', '--bucket', 'banana', '--slug', slug, '--set', 'research']));
  assert.equal(readRegistry('personal')[0].queued, null);
});
