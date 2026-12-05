// test/api.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeRegistry, appendInbox, beginTriageSnapshot } from '../src/lib/store.mjs';
import { getState, currentRev, patchItem, createItem, appendToInbox, deleteInboxLine } from '../src/lib/api.mjs';
import { clearProjectCache } from '../src/lib/sessions.mjs';
import { beginDrain, claimNext, markFail, markDone } from '../src/lib/drain.mjs';
import { ensureDetail } from '../src/lib/detail.mjs';

let home;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-api-'));
  process.env.SAMWISE_HOME = home;
  // 실제 ~/.claude 를 안 보도록 격리한다
  process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-cc-'));
  clearProjectCache();
});

test('상태에 5h·7d 가 실린다', () => {
  const dir = path.join(home, 'session-stats');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'any.json'),
    JSON.stringify({ at: Date.now(), five: { pct: 62, resetsAt: 111 }, seven: { pct: 38, resetsAt: 222 } }),
    'utf8',
  );
  const st = getState();
  assert.equal(st.rate.five.pct, 62);
  assert.equal(st.rate.seven.pct, 38);
});

test('statusline 훅이 없으면 rate 는 null 이다 — 빈 게이지를 보이지 않는다', () => {
  assert.equal(getState().rate, null);
});

const item = (over = {}) => ({
  title: 'A', slug: '2026-07-15-01', type: 'task', status: 'open',
  bucket: 'personal', created: '2026-07-15', priority: 'p1', due: null, queued: null, tags: [], ...over,
});

test('getState 는 항목·섹션·inbox·rev 를 함께 준다', () => {
  writeRegistry('personal', [item({ due: '2026-07-10' })]);
  appendInbox('던진 것');
  const s = getState('2026-07-15');
  assert.equal(s.today, '2026-07-15');
  assert.equal(s.items.length, 1);
  assert.equal(s.sections.overdue.length, 1);
  assert.equal(s.inbox.length, 1);
  assert.equal(s.triageActive, false);
  assert.ok(s.rev.personal && s.rev.work && s.rev.inbox);
});

test('getState 는 triage 진행 중을 알려준다', () => {
  appendInbox('던진 것');
  beginTriageSnapshot();
  assert.equal(getState('2026-07-15').triageActive, true);
});

test('currentRev 는 파일이 바뀌면 값이 달라진다', () => {
  const before = currentRev();
  writeRegistry('work', [item({ bucket: 'work' })]);
  const after = currentRev();
  assert.notEqual(before.work, after.work);
  assert.equal(before.personal, after.personal);
});

test('patchItem 은 상태를 바꾸고 새 state 를 준다', () => {
  writeRegistry('personal', [item()]);
  const res = patchItem('personal', '2026-07-15-01', { status: 'done' }, currentRev());
  assert.equal(res.ok, true);
  assert.equal(res.state.items[0].status, 'done');
});

test('patchItem 은 같은 슬러그라도 지정한 버킷만 고친다', () => {
  writeRegistry('personal', [item({ title: 'P' })]);
  writeRegistry('work', [item({ title: 'W', bucket: 'work' })]);
  patchItem('work', '2026-07-15-01', { status: 'done' }, currentRev());
  const s = getState('2026-07-15');
  assert.equal(s.items.find((i) => i.bucket === 'personal').status, 'open');
  assert.equal(s.items.find((i) => i.bucket === 'work').status, 'done');
});

test('patchItem 은 rev 가 어긋나면 409 이고 저장하지 않는다', () => {
  writeRegistry('personal', [item()]);
  const res = patchItem('personal', '2026-07-15-01', { status: 'done' }, { personal: '1', work: '1', inbox: '1' });
  assert.equal(res.ok, false);
  assert.equal(res.status, 409);
  assert.equal(getState('2026-07-15').items[0].status, 'open');
});

test('patchItem 은 검증에 걸리는 값을 저장하지 않는다', () => {
  writeRegistry('personal', [item()]);
  const res = patchItem('personal', '2026-07-15-01', { status: '없는상태' }, currentRev());
  assert.equal(res.ok, false);
  assert.equal(res.status, 400);
  assert.equal(getState('2026-07-15').items[0].status, 'open');
});

test('patchItem 은 고칠 수 없는 필드를 거절한다', () => {
  writeRegistry('personal', [item()]);
  const res = patchItem('personal', '2026-07-15-01', { bucket: 'work' }, currentRev());
  assert.equal(res.ok, false);
  assert.equal(res.status, 400);
  assert.ok(res.errors.includes('unknown-field:bucket'));
});

test('patchItem 은 없는 항목이면 404', () => {
  writeRegistry('personal', [item()]);
  const res = patchItem('personal', '없는슬러그', { status: 'done' }, currentRev());
  assert.equal(res.status, 404);
});

test('createItem 은 새 항목을 넣는다', () => {
  const res = createItem({ title: '새것', type: 'task', bucket: 'work', priority: 'p2' }, {}, currentRev());
  assert.equal(res.ok, true);
  assert.equal(res.state.items.length, 1);
  assert.equal(res.state.items[0].bucket, 'work');
});

test('createItem 은 승격한 inbox 줄을 지운다', () => {
  appendInbox('던진 것');
  const line = getState('2026-07-15').inbox[0].raw;
  const res = createItem({ title: '승격', type: 'idea', bucket: 'personal' }, { fromInbox: line }, currentRev());
  assert.equal(res.ok, true);
  assert.equal(res.inboxLineRemoved, true);
  assert.equal(res.state.inbox.length, 0);
});

test('createItem 은 triage 중이면 승격을 막는다', () => {
  appendInbox('던진 것');
  const line = getState('2026-07-15').inbox[0].raw;
  beginTriageSnapshot();
  const res = createItem({ title: '승격', type: 'idea', bucket: 'personal' }, { fromInbox: line }, currentRev());
  assert.equal(res.ok, false);
  assert.equal(res.status, 409);
  assert.ok(res.errors.includes('triage-active'));
  assert.equal(getState('2026-07-15').items.length, 0);
});

test('createItem 은 slug 를 밖에서 정하지 못하게 한다', () => {
  writeRegistry('work', [item({ bucket: 'work' })]);
  const res = createItem(
    { title: '끼워넣기', type: 'task', bucket: 'work', slug: '2026-07-15-01' },
    {},
    currentRev()
  );
  assert.equal(res.ok, true);
  const slugs = res.state.items.filter((i) => i.bucket === 'work').map((i) => i.slug);
  assert.equal(new Set(slugs).size, slugs.length, '같은 버킷에 슬러그가 중복되면 안 된다');
});

test('createItem 은 created 를 밖에서 정하지 못하게 한다', () => {
  const res = createItem(
    { title: '과거로', type: 'task', bucket: 'work', today: '2020-01-01' },
    {},
    currentRev()
  );
  assert.equal(res.ok, true);
  assert.notEqual(res.state.items[0].created, '2020-01-01');
});

test('createItem 은 검증에 걸리면 저장하지 않는다', () => {
  const res = createItem({ title: '나쁜것', type: '없는종류', bucket: 'personal' }, {}, currentRev());
  assert.equal(res.ok, false);
  assert.equal(res.status, 400);
  assert.equal(getState('2026-07-15').items.length, 0);
});

test('appendToInbox 는 triage 중에도 된다 (캡처는 막지 않는다)', () => {
  appendInbox('먼저 던진 것');
  beginTriageSnapshot();
  const res = appendToInbox('triage 중에 던진 것');
  assert.equal(res.ok, true);
  assert.equal(res.state.inbox.length, 1);
  assert.match(res.state.inbox[0].raw, /triage 중에 던진 것$/);
});

test('appendToInbox 는 빈 텍스트를 거절한다', () => {
  const res = appendToInbox('   ');
  assert.equal(res.ok, false);
  assert.equal(res.status, 400);
});

test('getState 는 inbox 를 시각·본문·요약으로 갈라 준다', () => {
  appendInbox('문서 검색 인덱스를 교체해야 한다. 나머지는 다 됨.');
  const [e] = getState('2026-07-15').inbox;
  assert.match(e.when, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(e.body, '문서 검색 인덱스를 교체해야 한다. 나머지는 다 됨.');
  assert.equal(e.summary, '문서 검색 인덱스를 교체해야 한다.');
});

test('deleteInboxLine 은 그 줄만 지운다', () => {
  appendInbox('지울 것');
  appendInbox('남길 것');
  const target = getState('2026-07-15').inbox.find((e) => e.body === '지울 것').raw;
  const res = deleteInboxLine(target, currentRev());
  assert.equal(res.ok, true);
  assert.deepEqual(res.state.inbox.map((e) => e.body), ['남길 것']);
});

test('deleteInboxLine 은 triage 중이면 막는다', () => {
  appendInbox('지울 것');
  const target = getState('2026-07-15').inbox[0].raw;
  beginTriageSnapshot();
  const res = deleteInboxLine(target, currentRev());
  assert.equal(res.ok, false);
  assert.equal(res.status, 409);
  assert.ok(res.errors.includes('triage-active'));
});

test('deleteInboxLine 은 rev 가 어긋나면 지우지 않는다', () => {
  appendInbox('지울 것');
  const target = getState('2026-07-15').inbox[0].raw;
  const res = deleteInboxLine(target, { personal: '1', work: '1', inbox: '1' });
  assert.equal(res.status, 409);
  assert.equal(getState('2026-07-15').inbox.length, 1);
});

test('deleteInboxLine 은 없는 줄이면 404', () => {
  appendInbox('지울 것');
  const res = deleteInboxLine('- [2026-01-01 00:00] 없는 줄', currentRev());
  assert.equal(res.status, 404);
  assert.equal(getState('2026-07-15').inbox.length, 1);
});

function fakeSession(over = {}) {
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const o = { pid: process.pid, sessionId: 'sid-1', cwd: 'C:\\proj\\app', name: 'app-1', status: 'busy', startedAt: 1, updatedAt: 2, ...over };
  fs.writeFileSync(path.join(dir, `${o.name}.json`), JSON.stringify(o), 'utf8');
}

test('getState 는 살아 있는 세션 목록을 준다', () => {
  fakeSession();
  const s = getState('2026-08-04');
  assert.equal(s.sessions.length, 1);
  assert.equal(s.sessions[0].name, 'app-1');
});

test('항목은 자기 폴더(하위 포함)에서 도는 세션에 이어진다', () => {
  fakeSession({ cwd: 'C:\\proj\\app\\server' });
  writeRegistry('work', [item({ bucket: 'work', project: 'C:\\proj\\app' })]);
  const s = getState('2026-08-04');
  assert.equal(s.items[0].session.name, 'app-1');
  assert.equal(s.items[0].session.status, 'busy');
});

test('답변을 기다리는 세션이 작업 중인 세션보다 항목에 먼저 붙는다', () => {
  fakeSession({ name: 'app-busy', sessionId: 'sid-busy', status: 'busy', updatedAt: 9 });
  fakeSession({ name: 'app-ask', sessionId: 'sid-ask', status: 'idle', updatedAt: 2 });
  // sid-ask 는 질문을 띄워 두고 답을 기다린다 — 기록 끝이 답 없는 AskUserQuestion.
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'C--proj-app');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'sid-ask.jsonl'),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: {} }] } }) + '\n',
    'utf8'
  );
  writeRegistry('work', [item({ bucket: 'work', project: 'C:\\proj\\app' })]);
  const s = getState('2026-08-04');
  assert.equal(s.items[0].session.name, 'app-ask');
  assert.equal(s.items[0].session.awaitingUser, true);
});

test('project 가 없는 항목은 세션이 붙지 않는다', () => {
  fakeSession();
  writeRegistry('work', [item({ bucket: 'work' })]);
  assert.equal(getState('2026-08-04').items[0].session, null);
});

test('다른 폴더에서 도는 세션은 붙지 않는다', () => {
  fakeSession({ cwd: 'C:\\다른곳' });
  writeRegistry('work', [item({ bucket: 'work', project: 'C:\\proj\\app' })]);
  assert.equal(getState('2026-08-04').items[0].session, null);
});

test('도구(assistant) 항목에는 세션을 붙이지 않는다', () => {
  // samwise 유지보수 항목은 폴더가 samwise 자신이라, 개발 세션이 돌 때마다
  // "작업 중" 으로 오해받는다 — 세션 신호 자체를 빼는 게 맞다.
  fakeSession({ cwd: 'C:\\proj\\app' });
  writeRegistry('work', [item({ bucket: 'work', project: 'C:\\proj\\app', origin: 'assistant' })]);
  const it = getState('2026-08-04').items[0];
  assert.equal(it.session, null);
  // 마지막 작업 시각은 세션과 무관한 사실이므로 남긴다
  assert.notEqual(it.lastWorkedAt, undefined);
});

test('busy 세션이 idle 세션보다 먼저 붙는다', () => {
  fakeSession({ sessionId: 'idle-1', name: 'idle', status: 'idle', updatedAt: 9 });
  fakeSession({ sessionId: 'busy-1', name: 'busy', status: 'busy', updatedAt: 1 });
  writeRegistry('work', [item({ bucket: 'work', project: 'C:\\proj\\app' })]);
  assert.equal(getState('2026-08-04').items[0].session.name, 'busy');
});

test('섹션 안 항목에도 세션 정보가 실린다', () => {
  fakeSession();
  writeRegistry('work', [item({ bucket: 'work', project: 'C:\\proj\\app', due: '2026-07-10' })]);
  const s = getState('2026-08-04');
  assert.equal(s.sections.overdue[0].session.name, 'app-1');
});

test('getState 는 항목에 드레인 상태와 완료 표식을 얹는다', () => {
  writeRegistry('personal', [item({ slug: 'q1', queued: 'research' })]);
  beginDrain();
  claimNext(1000); // q1 → running
  const s = getState('2026-08-05');
  const it = s.items.find((x) => x.slug === 'q1');
  assert.equal(it.drainStatus, 'running');
  assert.equal(it.researched, false);
});

test('getState 는 조사된 항목을 표시한다', () => {
  writeRegistry('personal', [item({ slug: 'r1' })]);
  const p = ensureDetail('personal', 'r1', 'T');
  fs.appendFileSync(p, '\n## 조사 (2026-08-05)\n결과\n');
  const it = getState('2026-08-05').items.find((x) => x.slug === 'r1');
  assert.equal(it.researched, true);
  assert.equal(it.drainStatus, null);
});

test('getState 는 표식이 그대로인 세부 파일 변화도 detailRev 로 알린다', () => {
  // 반영을 두 번 하면 `## 반영` 이 하나 더 붙지만 applied 는 true 그대로고 rev 도 안 움직인다 —
  // 보드가 그 변화를 알아챌 유일한 통로가 이 값이다(없으면 서랍이 옛 본문에 굳었다).
  writeRegistry('personal', [item({ slug: 'a1' })]);
  const p = ensureDetail('personal', 'a1', 'T');
  fs.appendFileSync(p, '\n## 반영 (2026-08-07)\n- 한 것: 처음\n');
  const before = getState('2026-08-07').items.find((x) => x.slug === 'a1');
  assert.equal(before.applied, true);
  assert.ok(before.detailRev);

  fs.appendFileSync(p, '\n## 반영 (2026-08-08)\n- 한 것: 두 번째\n');
  const after = getState('2026-08-07').items.find((x) => x.slug === 'a1');
  assert.equal(after.applied, true); // 플래그는 그대로다 — 그래서 detailRev 가 필요했다
  assert.notEqual(after.detailRev, before.detailRev);
});

test('getState 는 세부 파일이 없으면 detailRev 가 null 이다', () => {
  writeRegistry('personal', [item({ slug: 'n1' })]);
  assert.equal(getState('2026-08-07').items.find((x) => x.slug === 'n1').detailRev, null);
});

test('드레인 실패는 사유와 함께 실린다', () => {
  writeRegistry('personal', [item({ slug: 'f1', queued: 'research' })]);
  beginDrain();
  claimNext(1000);
  markFail('personal', 'f1', 'no-effect', 2000);
  const it = getState('2026-08-05').items.find((x) => x.slug === 'f1');
  assert.equal(it.drainStatus, 'failed');
  assert.equal(it.drainNote, 'no-effect');
});

test('드레인 상태는 같은 slug 라도 버킷이 다르면 옮겨 붙지 않는다', () => {
  // slug 는 버킷별 채번이라 전역 유일이 아니다 — slug 만으로 찾으면 남의 상태를 뒤집어쓴다.
  writeRegistry('personal', [item({ slug: 'dup', queued: 'research' })]);
  writeRegistry('work', [item({ slug: 'dup', bucket: 'work' })]);
  beginDrain();
  claimNext(1000);
  const s = getState('2026-08-05');
  assert.equal(s.items.find((x) => x.bucket === 'personal').drainStatus, 'running');
  assert.equal(s.items.find((x) => x.bucket === 'work').drainStatus, null);
});

test('보고 전 done 드레인 행은 상태로 얹지 않는다', () => {
  // done 은 화면에서 조사됨/프로토타입됨 표식이 이어받는다 — "처리 중" 류로 오해되면 안 된다.
  writeRegistry('personal', [item({ slug: 'd1', queued: 'research' })]);
  beginDrain();
  claimNext(1000);
  markDone('personal', 'd1', 2000);
  const it = getState('2026-08-05').items.find((x) => x.slug === 'd1');
  assert.equal(it.drainStatus, null);
  assert.equal(it.drainNote, null);
});

test('appendToInbox 는 레지스트리가 깨져도 캡처를 실패로 돌려주지 않는다', () => {
  // 실패로 돌려주면 사용자가 다시 던져 같은 캡처가 두 번 들어간다.
  const p = path.join(home, 'work', 'items.yaml');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, 'title: 배열이 아님\n', 'utf8');
  const res = appendToInbox('깨진 상태에서 던진 것');
  assert.equal(res.ok, true);
  assert.equal(res.state, null);
  assert.ok(res.warn);
});
