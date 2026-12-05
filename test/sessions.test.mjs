// test/sessions.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodeProjectDir, readSessions, lastWorkedAt, isUnder, overlaps, knownProjects, clearProjectCache, sessionTitle } from '../src/lib/sessions.mjs';
import { setTitle } from '../src/lib/titles.mjs';
import { setPin } from '../src/lib/pins.mjs';

let home;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-sess-'));
  process.env.CLAUDE_CONFIG_DIR = home;
  // 수동 제목 파일도 격리한다 — 실제 ~/samwise 를 건드리면 안 된다
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-sess-home-'));
  clearProjectCache();
});

function writeSession(pid, over = {}) {
  fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
  const o = { pid, sessionId: `sid-${pid}`, cwd: 'C:\\Projects\\demo_dashboard', name: `n-${pid}`, status: 'idle', startedAt: 1, updatedAt: pid, ...over };
  fs.writeFileSync(path.join(home, 'sessions', `${pid}.json`), JSON.stringify(o), 'utf8');
}

function writeProjectLog(cwd, file, line) {
  const dir = path.join(home, 'projects', encodeProjectDir(cwd));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), JSON.stringify(line) + '\n', 'utf8');
  return path.join(dir, file);
}

test('encodeProjectDir 는 실제 규칙과 같다', () => {
  assert.equal(encodeProjectDir('C:\\Projects\\demo_dashboard'), 'C--Projects-demo-dashboard');
  assert.equal(encodeProjectDir('C:\\Users\\demo-user\\.claude'), 'C--Users-demo-user--claude');
  assert.equal(encodeProjectDir('C:\\Projects\\demo_catalog'), 'C--Projects-demo-catalog');
});

test('readSessions 는 살아 있는 세션만 준다', () => {
  writeSession(process.pid); // 지금 이 프로세스 = 반드시 살아 있다
  writeSession(999999); // 없는 PID
  const list = readSessions();
  assert.equal(list.length, 1);
  assert.equal(list[0].pid, process.pid);
});

test('readSessions 는 headless(sdk-cli) 실행을 목록에 넣지 않는다', () => {
  // 드레인 워커 등 claude -p 일회성 실행도 세션 파일을 남긴다(실측: entrypoint 'sdk-cli').
  // 창도 없고 이어갈 대화도 아니라 "돌고 있는 세션" 목록의 목적(창 전환·이어가기)에 안 맞는다.
  writeSession(process.pid, { entrypoint: 'cli' });
  // 파일명이 pid 라 겹치면 덮어쓴다 — 살아 있는 다른 pid(부모)를 쓴다.
  writeSession(process.ppid, { name: 'headless', sessionId: 'sid-h', entrypoint: 'sdk-cli' });
  const list = readSessions();
  assert.equal(list.length, 1);
  assert.notEqual(list[0].name, 'headless');
});

test('entrypoint 가 없는 옛 형식 세션은 그대로 보인다', () => {
  writeSession(process.pid, {}); // entrypoint 없음
  assert.equal(readSessions().length, 1);
});

test('readSessions 는 깨진 파일을 건너뛴다', () => {
  writeSession(process.pid);
  fs.writeFileSync(path.join(home, 'sessions', 'junk.json'), '{ 망가진', 'utf8');
  assert.equal(readSessions().length, 1);
});

test('readSessions 는 sessions 폴더가 없으면 빈 목록', () => {
  assert.deepEqual(readSessions(), []);
});

function writeTurns(cwd, file, records) {
  const dir = path.join(home, 'projects', encodeProjectDir(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const body = `${JSON.stringify({ type: 'system', cwd })}\n` +
    records.map((r) => JSON.stringify(r)).join('\n') + '\n';
  const p = path.join(dir, file);
  fs.writeFileSync(p, body, 'utf8');
  return p;
}

test('lastWorkedAt 은 마지막으로 사람이 입력한 시각', () => {
  const cwd = 'C:\\proj\\app';
  writeTurns(cwd, 'a.jsonl', [
    { type: 'user', message: { content: '첫 입력' }, timestamp: '2026-08-01T01:00:00.000Z' },
    { type: 'assistant', message: { content: '답' }, timestamp: '2026-08-01T02:00:00.000Z' },
  ]);
  assert.equal(lastWorkedAt(cwd), Date.parse('2026-08-01T01:00:00.000Z'));
});

test('lastWorkedAt 은 파일 수정 시각에 속지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  const p = writeTurns(cwd, 'a.jsonl', [
    { type: 'user', message: { content: '오래된 입력' }, timestamp: '2026-08-01T01:00:00.000Z' },
  ]);
  // 사람이 손대지 않아도 파일은 나중에 덧붙는다 — 그 시각을 쓰면 안 된다.
  fs.utimesSync(p, new Date('2026-08-04T09:00:00.000Z'), new Date('2026-08-04T09:00:00.000Z'));
  assert.equal(lastWorkedAt(cwd), Date.parse('2026-08-01T01:00:00.000Z'));
});

test('lastWorkedAt 은 도구 결과를 사람 입력으로 세지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeTurns(cwd, 'a.jsonl', [
    { type: 'user', message: { content: '진짜 입력' }, timestamp: '2026-08-01T01:00:00.000Z' },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] }, timestamp: '2026-08-02T01:00:00.000Z' },
  ]);
  assert.equal(lastWorkedAt(cwd), Date.parse('2026-08-01T01:00:00.000Z'));
});

test('lastWorkedAt 은 여러 기록 중 가장 최근 입력', () => {
  const cwd = 'C:\\proj\\app';
  writeTurns(cwd, 'a.jsonl', [{ type: 'user', message: { content: 'A' }, timestamp: '2026-08-01T01:00:00.000Z' }]);
  writeTurns(cwd, 'b.jsonl', [{ type: 'user', message: { content: 'B' }, timestamp: '2026-08-03T01:00:00.000Z' }]);
  assert.equal(lastWorkedAt(cwd), Date.parse('2026-08-03T01:00:00.000Z'));
});

test('lastWorkedAt 은 하위 폴더 기록도 본다', () => {
  // 세션 매칭은 하위 폴더를 포함하는데 여기만 안 보면 배지 시각이 비어 버린다.
  const sub = 'C:\\proj\\app\\server';
  const dir = path.join(home, 'projects', encodeProjectDir(sub));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'a.jsonl'),
    `${JSON.stringify({ type: 'system', cwd: sub })}\n` +
      JSON.stringify({ type: 'user', message: { content: '하위에서 작업' }, timestamp: '2026-08-02T05:00:00.000Z' }) + '\n',
    'utf8'
  );
  clearProjectCache();
  assert.equal(lastWorkedAt('C:\\proj\\app'), Date.parse('2026-08-02T05:00:00.000Z'));
});

test('lastWorkedAt 은 기록이 없으면 null', () => {
  assert.equal(lastWorkedAt('C:\\없는\\폴더'), null);
});

test('isUnder 는 같은 폴더와 하위 폴더를 참으로 본다', () => {
  assert.equal(isUnder('C:\\a\\b', 'C:\\a\\b'), true);
  assert.equal(isUnder('C:\\a\\b\\c', 'C:\\a\\b'), true);
  assert.equal(isUnder('C:\\a\\bb', 'C:\\a\\b'), false);
  assert.equal(isUnder('C:\\a', 'C:\\a\\b'), false);
});

test('overlaps 는 어느 쪽이 위든 겹치면 참, 남남이면 거짓', () => {
  // isUnder 가 놓치는 쪽 — 세션이 저장소 뿌리에 있고 항목 폴더가 그 하위인 경우다.
  assert.equal(isUnder('C:\\a', 'C:\\a\\b'), false);
  assert.equal(overlaps('C:\\a', 'C:\\a\\b'), true);
  assert.equal(overlaps('C:\\a\\b', 'C:\\a'), true);
  assert.equal(overlaps('C:\\a\\b', 'C:\\a\\b'), true);
  // 넓게 잡으면 멀쩡한 반영까지 막힌다 — 남남은 반드시 거짓이어야 한다.
  assert.equal(overlaps('C:\\a', 'C:\\b'), false);
  assert.equal(overlaps('C:\\a\\b', 'C:\\a\\bb'), false); // 이름이 앞을 공유해도 남남이다
  assert.equal(overlaps('C:\\a\\b\\c', 'C:\\a\\x\\c'), false);
  // 철자만 다른 같은 폴더는 한자리다(normPath).
  assert.equal(overlaps('c:/a/', 'C:\\A\\b'), true);
});

test('knownProjects 는 기록에서 실제 폴더 경로를 되찾는다', () => {
  writeProjectLog('C:\\Projects\\demo_dashboard', 'a.jsonl', { cwd: 'C:\\Projects\\demo_dashboard' });
  writeProjectLog('C:\\Projects\\demo_catalog', 'b.jsonl', { cwd: 'C:\\Projects\\demo_catalog' });
  const paths = knownProjects().map((p) => p.cwd).sort();
  assert.deepEqual(paths, ['C:\\Projects\\demo_catalog', 'C:\\Projects\\demo_dashboard']);
});

function writeTranscript(cwd, sessionId, records) {
  const dir = path.join(home, 'projects', encodeProjectDir(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const body = records.map((r) => JSON.stringify(r)).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), body, 'utf8');
}

test('sessionTitle 은 ai-title 을 쓴다', () => {
  const cwd = 'C:\\proj\\app';
  writeTranscript(cwd, 'sid-1', [
    { type: 'system', cwd },
    { type: 'last-prompt', lastPrompt: '이건 뒤로 밀린다' },
    { type: 'ai-title', aiTitle: '피해사례 열람 성능 최적화' },
  ]);
  assert.equal(sessionTitle(cwd, 'sid-1'), '피해사례 열람 성능 최적화');
});

test('sessionTitle 은 ai-title 이 없으면 마지막 입력을 쓴다', () => {
  const cwd = 'C:\\proj\\app';
  writeTranscript(cwd, 'sid-2', [
    { type: 'system', cwd },
    { type: 'last-prompt', lastPrompt: '  줄바꿈\n포함한   입력  ' },
  ]);
  assert.equal(sessionTitle(cwd, 'sid-2'), '줄바꿈 포함한 입력');
});

test('sessionTitle 은 최신 ai-title 을 고른다', () => {
  const cwd = 'C:\\proj\\app';
  writeTranscript(cwd, 'sid-3', [
    { type: 'system', cwd },
    { type: 'ai-title', aiTitle: '옛날 제목' },
    { type: 'ai-title', aiTitle: '최신 제목' },
  ]);
  assert.equal(sessionTitle(cwd, 'sid-3'), '최신 제목');
});

test('sessionTitle 은 첫 줄에 있는 제목도 놓치지 않는다 (짧은 기록)', () => {
  const cwd = 'C:\\proj\\app';
  const dir = path.join(home, 'projects', encodeProjectDir(cwd));
  fs.mkdirSync(dir, { recursive: true });
  // 파일이 짧으면 앞부터 통째로 읽으므로 첫 줄도 온전하다 — 버리면 안 된다.
  fs.writeFileSync(
    path.join(dir, 'sid-first.jsonl'),
    JSON.stringify({ type: 'ai-title', aiTitle: '첫 줄에 있는 제목' }) + '\n',
    'utf8'
  );
  assert.equal(sessionTitle(cwd, 'sid-first'), '첫 줄에 있는 제목');
});

test('lastWorkedAt 은 첫 줄에 있는 입력도 놓치지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  const dir = path.join(home, 'projects', encodeProjectDir(cwd));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'a.jsonl'),
    JSON.stringify({ type: 'user', message: { content: '첫 줄 입력' }, timestamp: '2026-08-01T01:00:00.000Z' }) + '\n',
    'utf8'
  );
  assert.equal(lastWorkedAt(cwd), Date.parse('2026-08-01T01:00:00.000Z'));
});

test('sessionTitle 은 기록이 없으면 null', () => {
  assert.equal(sessionTitle('C:\\없는\\폴더', 'sid-x'), null);
});

test('수동 제목이 있으면 ai-title 이 덮지 못한다', () => {
  const cwd = 'C:\\proj\\app';
  writeTranscript(cwd, 'sid-9', [
    { type: 'system', cwd },
    { type: 'ai-title', aiTitle: '자동으로 붙은 엉뚱한 제목' },
  ]);
  setTitle('sid-9', '내가 정한 제목');
  assert.equal(sessionTitle(cwd, 'sid-9'), '내가 정한 제목');
});

test('수동 제목을 지우면 다시 ai-title 을 쓴다', () => {
  const cwd = 'C:\\proj\\app';
  writeTranscript(cwd, 'sid-9', [
    { type: 'system', cwd },
    { type: 'ai-title', aiTitle: '자동 제목' },
  ]);
  setTitle('sid-9', '내가 정한 제목');
  setTitle('sid-9', '');
  assert.equal(sessionTitle(cwd, 'sid-9'), '자동 제목');
});

test('readSessions 는 수동 제목 여부를 알려준다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-9' });
  writeTranscript(cwd, 'sid-9', [{ type: 'system', cwd }, { type: 'ai-title', aiTitle: '자동' }]);
  assert.equal(readSessions()[0].titleManual, false);
  setTitle('sid-9', '수동');
  const s = readSessions()[0];
  assert.equal(s.title, '수동');
  assert.equal(s.titleManual, true);
});

test('readSessions 는 세션마다 제목을 붙인다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-1' });
  writeTranscript(cwd, 'sid-1', [
    { type: 'system', cwd },
    { type: 'ai-title', aiTitle: '세션 제목' },
  ]);
  assert.equal(readSessions()[0].title, '세션 제목');
});

// ---- 세션이 사용자의 선택을 기다리는지 (기록 끝의 미완결 tool_use 로 판정) ----

test('readSessions 는 답 없는 질문(tool_use)을 기다림으로 알려준다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-ask' });
  writeTranscript(cwd, 'sid-ask', [
    { type: 'system', cwd },
    { type: 'user', message: { content: '질문 있으면 물어봐' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: {} }] } },
  ]);
  assert.equal(readSessions()[0].pendingTool, 'AskUserQuestion');
});

test('readSessions 는 텍스트로 끝난 세션을 기다림으로 보지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-done' });
  writeTranscript(cwd, 'sid-done', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: '다 했습니다' }] } },
  ]);
  assert.equal(readSessions()[0].pendingTool, null);
});

test('답이 이미 붙은 tool_use 는 기다림이 아니다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-answered' });
  writeTranscript(cwd, 'sid-answered', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: {} }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: '골랐음' }] } },
  ]);
  assert.equal(readSessions()[0].pendingTool, null);
});

test('질문 뒤에 붙는 제목 기록이 기다림을 가리지 못한다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-ask2' });
  writeTranscript(cwd, 'sid-ask2', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'ExitPlanMode', input: {} }] } },
    { type: 'last-prompt', lastPrompt: '계획 검토' },
    { type: 'ai-title', aiTitle: '계획 승인 대기' },
  ]);
  assert.equal(readSessions()[0].pendingTool, 'ExitPlanMode');
});

test('곁가지(sidechain) 기록은 기다림 판정에 끼지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-side' });
  writeTranscript(cwd, 'sid-side', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text: '끝' }] } },
    { type: 'assistant', isSidechain: true, message: { content: [{ type: 'tool_use', id: 's1', name: 'Bash', input: {} }] } },
  ]);
  assert.equal(readSessions()[0].pendingTool, null);
});

test('기록이 없으면 기다림도 없다', () => {
  writeSession(process.pid, { cwd: 'C:\\없는\\폴더', sessionId: 'sid-none' });
  assert.equal(readSessions()[0].pendingTool, null);
});

test('knownProjects 는 첫 줄에 cwd 가 없어도 뒤 줄에서 찾는다', () => {
  const cwd = 'C:\\Projects\\demo_dashboard';
  const dir = path.join(home, 'projects', encodeProjectDir(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const first = JSON.stringify({ type: 'queue-operation', content: '큐 기록이라 cwd 가 없다' });
  const second = JSON.stringify({ type: 'system', cwd });
  fs.writeFileSync(path.join(dir, 'a.jsonl'), `${first}\n${second}\n`, 'utf8');
  assert.deepEqual(knownProjects().map((p) => p.cwd), [cwd]);
});

test('knownProjects 는 한 줄이 아주 길어 잘려도 cwd 를 집어낸다', () => {
  const cwd = 'C:\\Projects\\demo_catalog';
  const dir = path.join(home, 'projects', encodeProjectDir(cwd));
  fs.mkdirSync(dir, { recursive: true });
  // 개행 없이 300KB — 읽는 창(256KB)을 넘겨 온전한 줄이 하나도 안 잡히게 만든다
  const huge = JSON.stringify({ type: 'user', cwd, content: 'x'.repeat(300 * 1024) });
  fs.writeFileSync(path.join(dir, 'a.jsonl'), huge, 'utf8');
  assert.deepEqual(knownProjects().map((p) => p.cwd), [cwd]);
});

// ── 고정·ctx·마지막 입력 ──────────────────────────────────────
test('고정과 ctx 가 세션에 실린다', () => {
  writeSession(process.pid);
  const sid = `sid-${process.pid}`;
  setPin(sid, true);

  const dir = path.join(process.env.SAMWISE_HOME, 'session-stats');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${sid}.json`), JSON.stringify({ at: Date.now(), ctxPct: 66 }), 'utf8');

  const s = readSessions().find((x) => x.sessionId === sid);
  assert.equal(s.pinned, true);
  assert.equal(s.ctxPct, 66);
});

test('고정도 ctx 도 없으면 false·null 이다', () => {
  writeSession(process.pid);
  const s = readSessions().find((x) => x.sessionId === `sid-${process.pid}`);
  assert.equal(s.pinned, false);
  assert.equal(s.ctxPct, null);
});

// 멈춘 세션은 statusline 이 안 돌아 값이 오래됐지만, 문맥은 그동안 안 바뀐다 —
// 그래서 그 값이 지금도 맞는 값이다. 시간으로 버리면 화면이 통째로 비어 버린다.
test('오래된 ctx 도 세션에 그대로 실린다', () => {
  writeSession(process.pid);
  const sid = `sid-${process.pid}`;
  const dir = path.join(process.env.SAMWISE_HOME, 'session-stats');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${sid}.json`),
    JSON.stringify({ at: Date.now() - 3 * 60 * 60 * 1000, ctxPct: 66 }),
    'utf8',
  );
  assert.equal(readSessions().find((x) => x.sessionId === sid).ctxPct, 66);
});

test('마지막 입력이 제목과 다르면 싣는다', () => {
  const cwd = 'C:\\Projects\\demo_dashboard';
  writeSession(process.pid);
  const sid = `sid-${process.pid}`;
  const dir = path.join(home, 'projects', encodeProjectDir(cwd));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${sid}.jsonl`),
    `${JSON.stringify({ type: 'ai-title', aiTitle: '결제 모듈 정리' })}\n` +
      `${JSON.stringify({ type: 'last-prompt', lastPrompt: '  웹훅   재시도를  손봐줘 ' })}\n`,
    'utf8',
  );
  const s = readSessions().find((x) => x.sessionId === sid);
  assert.equal(s.title, '결제 모듈 정리');
  assert.equal(s.lastPrompt, '웹훅 재시도를 손봐줘'); // 공백은 한 칸으로
});

// titleFrom 은 안 자르고 lastPromptFrom 은 200자에서 자른다. 그냥 !== 로 비교하면
// 긴 입력(붙여넣은 스택 트레이스 등)이 제목 아래에 잘린 사본으로 한 번 더 찍힌다.
test('긴 입력이 제목 대타로 쓰였을 때도 두 번 싣지 않는다', () => {
  const cwd = 'C:\\Projects\\demo_dashboard';
  writeSession(process.pid);
  const sid = `sid-${process.pid}`;
  const dir = path.join(home, 'projects', encodeProjectDir(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const long = 'ㄱ'.repeat(500);
  fs.writeFileSync(
    path.join(dir, `${sid}.jsonl`),
    `${JSON.stringify({ type: 'last-prompt', lastPrompt: long })}\n`,
    'utf8',
  );
  const s = readSessions().find((x) => x.sessionId === sid);
  assert.equal(s.title, long);
  assert.equal(s.lastPrompt, null);
});

test('제목이 곧 마지막 입력이면 같은 말을 두 번 싣지 않는다', () => {
  const cwd = 'C:\\Projects\\demo_dashboard';
  writeSession(process.pid);
  const sid = `sid-${process.pid}`;
  const dir = path.join(home, 'projects', encodeProjectDir(cwd));
  fs.mkdirSync(dir, { recursive: true });
  // ai-title 이 없으면 titleFrom 이 last-prompt 를 제목 대타로 쓴다 — 그때가 이 경우다.
  fs.writeFileSync(
    path.join(dir, `${sid}.jsonl`),
    `${JSON.stringify({ type: 'last-prompt', lastPrompt: '웹훅 재시도를 손봐줘' })}\n`,
    'utf8',
  );
  const s = readSessions().find((x) => x.sessionId === sid);
  assert.equal(s.title, '웹훅 재시도를 손봐줘');
  assert.equal(s.lastPrompt, null);
});

// 짧은 입력에 startsWith 를 쓰면 ai-title 이 그 글자로 시작하기만 해도 미리보기가 사라진다.
test('짧은 입력은 제목이 그 글자로 시작해도 미리보기를 남긴다', () => {
  const cwd = 'C:\\Projects\\demo_dashboard';
  writeSession(process.pid);
  const sid = `sid-${process.pid}`;
  const dir = path.join(home, 'projects', encodeProjectDir(cwd));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${sid}.jsonl`),
    `${JSON.stringify({ type: 'ai-title', aiTitle: '계속 진행: 결제 모듈 정리' })}\n` +
      `${JSON.stringify({ type: 'last-prompt', lastPrompt: '계속' })}\n`,
    'utf8',
  );
  const s = readSessions().find((x) => x.sessionId === sid);
  assert.equal(s.title, '계속 진행: 결제 모듈 정리');
  assert.equal(s.lastPrompt, '계속');
});

// startedAt 은 터미널을 연 때라 "이 작업을 언제 시작했나" 와 무관하다(실측: 9시간 차).
// 완료 알림의 걸린 시간은 statusUpdatedAt 을 써야 한다.
test('상태가 바뀐 때(statusUpdatedAt)를 세션에 싣는다', () => {
  writeSession(process.pid, { startedAt: 1000, statusUpdatedAt: 777000 });
  const s = readSessions().find((x) => x.sessionId === `sid-${process.pid}`);
  assert.equal(s.statusUpdatedAt, 777000);
  assert.equal(s.startedAt, 1000);
});

test('statusUpdatedAt 이 없는 옛 형식 세션은 null 이다', () => {
  writeSession(process.pid);
  assert.equal(readSessions().find((x) => x.sessionId === `sid-${process.pid}`).statusUpdatedAt, null);
});

// 값을 감추지 않는 대신 나이를 밝힌다 — 화면이 "N시간 전 값" 으로 쓴다.
test('ctx 를 언제 적었는지(ctxAt)도 세션에 싣는다', () => {
  writeSession(process.pid);
  const sid = `sid-${process.pid}`;
  const dir = path.join(process.env.SAMWISE_HOME, 'session-stats');
  fs.mkdirSync(dir, { recursive: true });
  const at = Date.now() - 2 * 60 * 60 * 1000;
  fs.writeFileSync(path.join(dir, `${sid}.json`), JSON.stringify({ at, ctxPct: 66 }), 'utf8');
  const s = readSessions().find((x) => x.sessionId === sid);
  assert.equal(s.ctxPct, 66);
  assert.equal(s.ctxAt, at);
});

test('ctx 가 없으면 ctxAt 도 null 이다', () => {
  writeSession(process.pid);
  assert.equal(readSessions().find((x) => x.sessionId === `sid-${process.pid}`).ctxAt, null);
});

// ---- 답을 기다릴 때, 무엇을 묻는지 (askQuestion) ----
// 알림에 "마지막으로 내가 시킨 말" 을 싣던 자리다. 그런데 답을 기다리는 순간에 정작 알고 싶은 것은
// 내가 뭐라고 했는지가 아니라 **저쪽이 뭘 묻는지** 다 — 그게 지금 가야 하는지 마는지를 가른다.

test('답변 대기 세션은 무엇을 묻는지 함께 싣는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-q' });
  writeTranscript(cwd, 'sid-q', [
    { type: 'system', cwd },
    {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { questions: [{ question: '어떤 feature 브랜치에서 작업할까요?', header: '브랜치' }] } }] },
    },
  ]);
  const s = readSessions().find((x) => x.sessionId === 'sid-q');
  assert.equal(s.pendingTool, 'AskUserQuestion');
  assert.equal(s.askQuestion, '어떤 feature 브랜치에서 작업할까요?');
});

test('묻는 것이 여럿이면 첫 물음에 남은 개수를 붙인다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-q2' });
  writeTranscript(cwd, 'sid-q2', [
    { type: 'system', cwd },
    {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { questions: [{ question: '어느 쪽으로 갈까요?' }, { question: '언제까지 할까요?' }] } }] },
    },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-q2').askQuestion, '어느 쪽으로 갈까요? (외 1개)');
});

// 계획 승인은 물음이 따로 없다 — 계획 자체가 물음이라 그 첫 줄을 쓴다.
test('계획 승인 대기는 계획 첫 줄을 물음으로 쓴다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-plan' });
  writeTranscript(cwd, 'sid-plan', [
    { type: 'system', cwd },
    {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 't1', name: 'ExitPlanMode', input: { plan: '\n## 알림 본문을 물음으로 바꾼다\n\n- 첫째\n- 둘째\n' } }] },
    },
  ]);
  const s = readSessions().find((x) => x.sessionId === 'sid-plan');
  assert.equal(s.pendingTool, 'ExitPlanMode');
  assert.equal(s.askQuestion, '알림 본문을 물음으로 바꾼다'); // 머리표(##)는 뗀다
});

test('기다리는 것이 질문이 아니면 물음은 없다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-bash' });
  writeTranscript(cwd, 'sid-bash', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } },
  ]);
  const s = readSessions().find((x) => x.sessionId === 'sid-bash');
  assert.equal(s.pendingTool, 'Bash');
  assert.equal(s.askQuestion, null);
});

// 도구 입력이 통째로 안 읽힌 채 원문 문자열로만 남는 일이 있다(실측 117건 중 4건).
// 물음은 그 원문 안에 그대로 있으므로 거기서 건진다 — 안 그러면 그때만 알림이 빈다.
test('도구 입력이 원문으로만 남았어도 물음을 건진다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-raw' });
  const raw = JSON.stringify({ questions: [{ question: '브랜치 이름을 무엇으로 할까요?', header: '브랜치명' }] });
  writeTranscript(cwd, 'sid-raw', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { __unparsedToolInput: { raw } } }] } },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-raw').askQuestion, '브랜치 이름을 무엇으로 할까요?');
});

test('원문이 중간에 잘렸어도 첫 물음은 건진다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-cut' });
  const raw = '{"questions": [{"question": "\\uc218\\uc2e0 \\uc5ed\\ud560\\uc744 \\uc190\\ubcfc\\uae4c\\uc694?", "header": "\\uc720\\uc9c0", "options": [{"lab';
  writeTranscript(cwd, 'sid-cut', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { __unparsedToolInput: { raw } } }] } },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-cut').askQuestion, '수신 역할을 손볼까요?');
});

test('긴 물음은 잘린 것을 밝히고, 글자를 반쪽으로 자르지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-long' });
  // 200자 자리에 이모지(짝으로 한 글자)를 두어 앞짝만 남는 자리를 만든다
  const q = '가'.repeat(199) + '🙂' + '나'.repeat(20);
  writeTranscript(cwd, 'sid-long', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { questions: [{ question: q }] } }] } },
  ]);
  const got = readSessions().find((x) => x.sessionId === 'sid-long').askQuestion;
  assert.equal(got, '가'.repeat(199) + '…'); // 이모지 앞짝은 남기지 않는다
  assert.ok(!/[\uD800-\uDBFF]$/.test(got.slice(0, -1)), '깨진 글자가 남으면 안 된다');
});

test('물음이 비어 있으면 억지로 만들지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-empty' });
  writeTranscript(cwd, 'sid-empty', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: {} }] } },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-empty').askQuestion, null);
});

// ---- 번호로만 답했을 때, 그 번호가 고른 것 (lastPrompt) ----
// "1" 만 남으면 미리보기가 아무것도 알려 주지 않는다. 그 번호가 무엇을 골랐는지는
// 바로 앞 차례에 저쪽이 늘어놓은 목록에 있다.

test('번호로만 답했으면 그 번호가 고른 것을 함께 보인다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-pick' });
  writeTranscript(cwd, 'sid-pick', [
    { type: 'system', cwd },
    {
      type: 'assistant',
      message: { content: [{ type: 'text', text: '## 확인 부탁드립니다\n\n1. **완전 삭제** — 권장. 필요해지면 다시 만들 수 있습니다\n2. **값만 비우고 보관** — 상수를 빈 값으로 되돌립니다\n' }] },
    },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'assistant', message: { content: [{ type: 'text', text: '지웠습니다' }] } },
    { type: 'ai-title', aiTitle: '테스트 파일 정리' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-pick').lastPrompt, '1 → 완전 삭제');
});

// 답한 뒤에도 last-prompt 는 계속 다시 적힌다. 되짚는 자리를 그 기록에 두면
// 한참 뒤 도구를 돌리던 대목에 닿아 엉뚱한 것을 집는다 — 사람이 친 그 줄을 앵커로 삼아야 한다.
test('답한 지 한참 지나 다시 적힌 기록에서도 고른 것을 되찾는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-late' });
  const noise = [];
  for (let i = 0; i < 12; i++) {
    noise.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `n${i}`, name: 'Bash', input: {} }] } });
    noise.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `n${i}`, content: 'ok' }] } });
    noise.push({ type: 'last-prompt', lastPrompt: '2' });
  }
  writeTranscript(cwd, 'sid-late', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text: '어느 쪽으로 갈까요?\n\n1. 지금 고치기\n2. 다음에 몰아서 고치기 — 위험이 적습니다\n' }] } },
    { type: 'user', message: { role: 'user', content: '2' }, promptSource: 'typed' },
    ...noise,
    { type: 'ai-title', aiTitle: '알림 손보기' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-late').lastPrompt, '2 → 다음에 몰아서 고치기');
});

test('여러 개를 골랐으면 고른 것을 모두 보인다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-multi' });
  writeTranscript(cwd, 'sid-multi', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text: '## (A) 버튼을 감춘다 — 위험 없음\n\n## (B) `opacity:0` 으로 재시도 — 깨질 수도\n' }] } },
    { type: 'user', message: { role: 'user', content: 'A,B' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '웹뷰 문구 가리기' },
    { type: 'last-prompt', lastPrompt: 'A,B' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-multi').lastPrompt, 'A,B → 버튼을 감춘다 + opacity:0 으로 재시도');
});

// 선택지를 표로 늘어놓는 일도 흔하다 — 목록만 볼 줄 알면 그때마다 미리보기가 빈손이 된다.
test('표로 늘어놓은 선택지에서도 고른 것을 찾는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-table' });
  const text = [
    '| 안 | 담기는 것 | 위험 |',
    '|---|---|---|',
    '| **A** | 지금 develop 것만 (주말색) | 낮음 |',
    '| **B** | 셋 다 머지 후 릴리즈 | 대시보드가 dev 검증 없이 상용행 |',
  ].join('\n');
  writeTranscript(cwd, 'sid-table', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'user', message: { role: 'user', content: 'B' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '릴리즈 범위 정하기' },
    { type: 'last-prompt', lastPrompt: 'B' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-table').lastPrompt, 'B → 셋 다 머지 후 릴리즈');
});

// 표처럼 시작해 놓고 닫는 세로줄이 없는 줄에 공백이 길게 이어지면, 예전 정규식은 되짚기가
// 폭발했다(실측: 공백 6천 칸 한 줄에 40초). readSessions 는 한 줄로 도는 코드라 그동안 보드가
// 통째로 선다. node:test 의 timeout 은 동기 코드를 끊지 못하므로 걸린 시간을 직접 잰다.
test('닫히지 않은 표 비슷한 줄에 걸려 멈추지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-redos' });
  const text = ['어느 쪽?', '1. 지금 고치기 — 바로 반영', '2. 나중에', '| A | ' + ' '.repeat(6000) + 'x'].join('\n');
  writeTranscript(cwd, 'sid-redos', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '고칠 시점' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  const began = Date.now();
  const got = readSessions().find((x) => x.sessionId === 'sid-redos').lastPrompt;
  const took = Date.now() - began;
  assert.equal(got, '1 → 지금 고치기');
  assert.ok(took < 1000, `되짚기가 폭발했다 — ${took}ms 걸렸다`);
});

test('글머리표를 붙여 늘어놓은 선택지에서도 찾는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-bullet' });
  const text = [
    '어느 쪽을 원하시나요?',
    '',
    '- **A. 기존 알림 지표의 추이만** — 데이터가 이미 있어 작업이 가장 작습니다',
    '- **B. DAU/WAU/MAU 신규 지표까지 포함** — 범위가 꽤 커집니다',
  ].join('\n');
  writeTranscript(cwd, 'sid-bullet', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'user', message: { role: 'user', content: 'A' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '통계 알림 개편' },
    { type: 'last-prompt', lastPrompt: 'A' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-bullet').lastPrompt, 'A → 기존 알림 지표의 추이만');
});

// 늘어놓은 목록이 아예 없으면 애초에 고른 번호가 아니다 — 개수를 묻고 "3" 이라 답한 것이다.
// 그건 사람이 실제로 넣은 말이므로 있는 그대로 둔다. 비우면 멀쩡한 입력을 잃는다.
test('고를 목록이 없었으면 답을 그대로 둔다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-nolist' });
  writeTranscript(cwd, 'sid-nolist', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text: '몇 개나 남았습니까?' }] } },
    { type: 'user', message: { role: 'user', content: '3' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '남은 개수 세기' },
    { type: 'last-prompt', lastPrompt: '3' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-nolist').lastPrompt, '3');
});

// 한 차례 글에 목록이 둘 이상 나오는 일이 있다(실측: 목록을 담은 글 220건 중 12건, 그 12건은
// 모두 첫 목록과 끝 목록의 1번이 다르다). 사람이 답한 것은 **바로 앞에 놓인** 목록이다 —
// 앞쪽 목록을 집으면 고르지도 않은 것을 자신 있게 보여 주게 된다.
test('한 글에 목록이 여럿이면 물음에 가장 가까운 목록에서 고른다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-two' });
  const text = [
    '지금까지 한 것:',
    '1. 훅을 붙였다',
    '2. 알림을 고쳤다',
    '',
    '어느 쪽으로 갈까요?',
    '1. 지금 고치기 — 바로 반영됩니다',
    '2. 다음에 몰아서',
  ].join('\n');
  writeTranscript(cwd, 'sid-two', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '고칠 시점 정하기' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-two').lastPrompt, '1 → 지금 고치기');
});

// 기억해 둔 것은 "그 줄이 꼬리 밖으로 밀려났을 때" 쓰라고 만든 것이다. 줄이 눈앞에 있는데도
// 못 읽었다면 그건 **다른 물음에 같은 번호로 답한 것**일 수 있다 — 그때 옛 답을 들이밀면
// 하지도 않은 선택을 지어낸다. "1" 을 비우는 것보다 나쁘다.
test('앞선 답의 이름을 다른 물음의 같은 번호에 갖다 붙이지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-reuse' });
  const first = [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text: '1. 완전 삭제 — 권장\n2. 값만 비우고 보관\n' }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '테스트 파일 정리' },
    { type: 'last-prompt', lastPrompt: '1' },
  ];
  writeTranscript(cwd, 'sid-reuse', first);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-reuse').lastPrompt, '1 → 완전 삭제');

  // 이번에는 선택지 없이 그냥 물었고, 사람이 같은 "1" 로 답했다.
  writeTranscript(cwd, 'sid-reuse', [
    ...first,
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't9', name: 'AskUserQuestion', input: { questions: [{ question: '재시도는 몇 번 할까요?' }] } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't9', content: '고름' }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  // 앞선 답의 이름("완전 삭제")이 붙으면 안 된다. 고를 것이 없었으므로 답은 그대로 둔다.
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-reuse').lastPrompt, '1');
});

// 선택지를 골라 주면 사람이 친 입력이 아니라 도구 결과로 기록돼 여기까지 안 온다(실측 11건 중 0건).
// 다만 목록을 보고 번호를 손으로 쳐 넣으면 이 길로 온다 — 그때는 도구가 들고 있는 이름이 정본이다.
test('선택지가 도구 안에 있으면 거기서 이름을 가져온다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-toolopt' });
  const input = { questions: [{ question: '이 파일을 어떻게 할까요?', options: [{ label: '유지' }, { label: '삭제' }] }] };
  writeTranscript(cwd, 'sid-toolopt', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input }] } },
    { type: 'user', message: { role: 'user', content: '2' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '파일 처리' },
    { type: 'last-prompt', lastPrompt: '2' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-toolopt').lastPrompt, '2 → 삭제');
});

// 한 차례에 글과 도구가 함께 실릴 수 있다. 그때도 정본은 도구 쪽이다 —
// 글만 보면 목록이 없으니 "고른 게 아니다" 로 잘못 읽어 번호만 남는다.
test('글과 도구가 함께 있으면 도구 쪽 선택지를 앞세운다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-mixed' });
  const input = { questions: [{ question: '이 파일을 어떻게 할까요?', options: [{ label: '유지' }, { label: '삭제' }] }] };
  writeTranscript(cwd, 'sid-mixed', [
    { type: 'system', cwd },
    {
      type: 'assistant',
      message: { content: [{ type: 'text', text: '하나를 골라 주세요.' }, { type: 'tool_use', id: 't1', name: 'AskUserQuestion', input }] },
    },
    { type: 'user', message: { role: 'user', content: '2' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '파일 처리' },
    { type: 'last-prompt', lastPrompt: '2' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-mixed').lastPrompt, '2 → 삭제');
});

// 물음이 선택지를 내놓지 않았으면(자유 응답) 그 답은 고른 번호가 아니라 진짜 답이다.
test('선택지 없이 그냥 물었으면 답을 그대로 둔다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-free' });
  const input = { questions: [{ question: '몇 번째 배포인가요?' }] }; // 고를 것이 없다
  writeTranscript(cwd, 'sid-free', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '배포 회차' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-free').lastPrompt, '1');
});

// 글에 목록이 없어도 그 차례가 고를 것을 내놓았으면 비운다 — 고른 번호인 것은 분명한데 못 읽은 것이다.
test('고를 것을 내놓은 자리인데 못 읽었으면 번호만 남기지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-mixedq' });
  // 여럿을 한꺼번에 물었다 — 선택지는 있는데 그 번호가 어느 물음 것인지 못 믿는다
  const input = {
    questions: [
      { question: '어느 쪽?', options: [{ label: '유지' }, { label: '삭제' }] },
      { question: '언제?', options: [{ label: '지금' }, { label: '나중' }] },
    ],
  };
  writeTranscript(cwd, 'sid-mixedq', [
    { type: 'system', cwd },
    {
      type: 'assistant',
      message: { content: [{ type: 'text', text: '골라 주세요.' }, { type: 'tool_use', id: 't1', name: 'AskUserQuestion', input }] },
    },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '파일 처리' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-mixedq').lastPrompt, null);
});

// 한 번에 여러 개를 물었으면 그 번호가 어느 물음 것인지 알 수 없다 — 지어내느니 비운다.
test('여러 물음을 한꺼번에 물었으면 도구 선택지로 짐작하지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-multiq' });
  const input = {
    questions: [
      { question: '어느 쪽?', options: [{ label: '유지' }, { label: '삭제' }] },
      { question: '언제?', options: [{ label: '지금' }, { label: '나중' }] },
    ],
  };
  writeTranscript(cwd, 'sid-multiq', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '파일 처리' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-multiq').lastPrompt, null);
});

// 코드펜스 안에는 순서를 적어 둔 예시가 자주 들어간다 — 구조상 고를 수 있는 것이 아니다.
test('코드펜스 안 번호는 선택지로 세지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-fence' });
  const text = [
    '어느 쪽으로 갈까요?',
    '1. **지금 고치기** — 바로 반영됩니다',
    '2. **나중에**',
    '',
    '```',
    '1. step one',
    '2. step two',
    '```',
  ].join('\n');
  writeTranscript(cwd, 'sid-fence', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '고칠 시점' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-fence').lastPrompt, '1 → 지금 고치기');
});

// 선택지 설명에 딸린 하위 목록은 그 선택지의 **일부** 다 — 따로 고를 수 있는 것이 아니다.
test('선택지 안에 들여쓴 하위 번호는 그 선택지의 일부로 본다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-nest' });
  const text = [
    '어떻게 할까요?',
    '',
    '1. **바로 수정** — 아래 순서로 갑니다',
    '   1. 훅을 고친다',
    '   2. 테스트를 붙인다',
    '2. **나중에 몰아서**',
  ].join('\n');
  writeTranscript(cwd, 'sid-nest', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '수정 시점' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-nest').lastPrompt, '1 → 바로 수정');
});

// 목록 뒤에 "참고:" 하고 한 줄 붙이는 꼴. 고를 것이 하나뿐이면 선택지가 아니다.
test('목록 뒤 한 줄짜리 덧붙임은 선택지로 세지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-note' });
  const text = ['어느 쪽?', '1. **지금 고치기** — 바로 반영', '2. **나중에**', '', '참고:', '1) 되돌릴 수 없습니다'].join('\n');
  writeTranscript(cwd, 'sid-note', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '고칠 시점' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-note').lastPrompt, '1 → 지금 고치기');
});

// 여러 개를 골랐으면 그 번호들이 **한 목록 안에** 다 있어야 한다.
// 목록을 넘나들며 뽑으면 실제로 있은 적 없는 짝을 지어낸다.
test('여러 개를 고를 때 목록을 넘나들며 뽑지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-cross' });
  const text = [
    '지금까지 한 것:',
    '1. 훅을 붙였다',
    '2. 알림을 고쳤다',
    '',
    '이제 무엇을 더 할까요?',
    '1. 문서 갱신',
  ].join('\n');
  writeTranscript(cwd, 'sid-cross', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'user', message: { role: 'user', content: '1,2' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '다음 할 일' },
    { type: 'last-prompt', lastPrompt: '1,2' },
  ]);
  // 끝 목록에는 2 가 없다 — 앞 목록에서 끌어와 짝을 맞추느니 비운다
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-cross').lastPrompt, null);
});

// 걸러내는 문자열이 실제 견줌보다 빡빡하면, 답 끝에 공백 한 칸만 붙어도 그 줄을 못 보고
// "밀려났다" 로 잘못 읽어 옛 답을 되살린다.
test('답 끝에 공백이 붙어도 옛 답이 되살아나지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-space' });
  const first = [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text: '1. 완전 삭제 — 권장\n2. 값만 비우고 보관\n' }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '파일 정리' },
    { type: 'last-prompt', lastPrompt: '1' },
  ];
  writeTranscript(cwd, 'sid-space', first);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-space').lastPrompt, '1 → 완전 삭제');

  writeTranscript(cwd, 'sid-space', [
    ...first,
    { type: 'assistant', message: { content: [{ type: 'text', text: '몇 개나 남았습니까?\n' }] } },
    { type: 'user', message: { role: 'user', content: '1 ' }, promptSource: 'typed' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  // 앞선 답의 이름("완전 삭제")이 붙지 않아야 한다. 이번 물음에는 고를 목록이 없으므로 그대로 둔다.
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-space').lastPrompt, '1');
});

// 한때는 되찾은 것을 기억해 뒀다가 그 줄이 밀려난 뒤에도 계속 보여 줬다. 그런데 같은 세션에서
// **다른 물음에 같은 번호로** 답하는 일이 실제로 있다(실측: 한 세션에서 "1" 을 세 번, 뜻은 셋 다
// 다름). 그 새 답의 줄을 꼬리 안에서 한 번도 못 본 채 지나가면 — 보드를 닫아 뒀거나 PC 가
// 자는 사이 — 옛 답의 이름이 되살아나 하지도 않은 선택을 지어낸다.
// 기억해 둔 것으로는 "본 적 없는 사이에 무슨 일이 있었나" 를 알 길이 없다. 그래서 안 들고 있는다.
test('그 줄이 꼬리 밖으로 밀려나면 되찾았던 것도 비운다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-scroll' });
  const head = [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text: '1. 지금 고치기 — 바로 반영됩니다\n2. 다음에 몰아서\n' }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '고칠 시점 정하기' },
    { type: 'last-prompt', lastPrompt: '1' },
  ];
  writeTranscript(cwd, 'sid-scroll', head);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-scroll').lastPrompt, '1 → 지금 고치기');

  // 300KB 를 덧붙여 그 줄을 꼬리 밖으로 밀어낸다
  const file = path.join(home, 'projects', encodeProjectDir(cwd), 'sid-scroll.jsonl');
  const filler = [];
  for (let i = 0; i < 1400; i++) {
    filler.push(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'x'.repeat(200) }] } }));
    filler.push(JSON.stringify({ type: 'last-prompt', lastPrompt: '1' }));
  }
  fs.appendFileSync(file, filler.join('\n') + '\n', 'utf8');
  assert.ok(fs.statSync(file).size > 256 * 1024, '꼬리 밖으로 밀어낼 만큼 커야 한다');
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-scroll').lastPrompt, null);
});

// 하위 목록이냐 새 물음이냐는 **부모 목록이 뒤에서 이어지는가** 로 가린다.
// 설명 문단이 얼마나 끼든, 뒤에 부모가 같은 자리에서 이어지면 그 사이 것은 부모의 일부다.
test('설명이 낀 뒤에 오는 하위 목록도 그 항목의 일부로 본다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-deep' });
  const text = [
    '어떻게 할까요?',
    '',
    '1. **바로 수정** — 아래 순서로',
    '',
    '   먼저 훅부터 고칩니다.',
    '',
    '   1. 훅을 고친다',
    '   2. 테스트를 붙인다',
    '',
    '2. **나중에 몰아서**',
  ].join('\n');
  writeTranscript(cwd, 'sid-deep', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '수정 시점' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-deep').lastPrompt, '1 → 바로 수정');
});

// 코드펜스가 사이에 끼어도 판단이 달라지면 안 된다 — 부모가 안 이어지므로 뒤 목록이 물음이다.
test('코드펜스 뒤에 오는 들여쓴 목록은 새 물음으로 본다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-fencegap' });
  const text = [
    '지금까지 한 것:',
    '1. 훅을 붙였다',
    '2. 알림을 고쳤다',
    '',
    '```js',
    'foo();',
    '```',
    '',
    '이제 고르세요:',
    '  1. 지금 고치기 — 바로 반영됩니다',
    '  2. 나중에',
  ].join('\n');
  writeTranscript(cwd, 'sid-fencegap', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '고칠 시점' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-fencegap').lastPrompt, '1 → 지금 고치기');
});

// "부모가 이어진다" 는 **아직 안 쓴 번호로** 이어질 때만이다. 글 끝에 관계없는 목록이 하나만
// 더 있어도 그것을 부모가 이어진 것으로 보면, 사이의 진짜 물음이 통째로 삼켜져 앞 목록을 집는다.
test('뒤에 관계없는 목록이 더 있어도 사이의 물음을 삼키지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-tail' });
  const text = [
    '지금까지 한 것:',
    '1. 훅을 붙였다',
    '2. 알림을 고쳤다',
    '',
    '이제 고르세요:',
    '  1. 지금 고치기 — 바로 반영됩니다',
    '  2. 나중에',
    '',
    '정리:',
    '1. 끝',
  ].join('\n');
  writeTranscript(cwd, 'sid-tail', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '고칠 시점' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-tail').lastPrompt, '1 → 지금 고치기');
});

// "부모가 안 쓴 번호로 이어지는가" 를 자리 목록 전체로 훑으면, 뒤따르는 것이 전부 이미 쓴
// 번호일 때 끝까지 간다 — 마커 수의 제곱이다. 서로 다른 번호 수로 갇혀야 한다.
test('같은 번호가 잔뜩 되풀이돼도 덩어리 나누기가 늘어지지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-manymarks' });
  // 256KB 꼬리 안에 들어와야 이 길을 탄다 — 넘으면 그 줄이 통째로 밀려나 아예 안 읽힌다.
  const rows = ['어느 쪽?', '1. 지금 고치기 — 바로 반영', '2. 나중에'];
  for (let i = 0; i < 16000; i++) rows.push('1. x', '  1. y');
  writeTranscript(cwd, 'sid-manymarks', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text: rows.join('\n') }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '고칠 시점' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  const began = Date.now();
  const got = readSessions().find((x) => x.sessionId === 'sid-manymarks').lastPrompt;
  const took = Date.now() - began;
  assert.equal(got, '1 → 지금 고치기'); // 꼬리 안에 들어와 실제로 이 길을 탔다는 확인
  assert.ok(took < 250, `덩어리 나누기가 늘어졌다 — ${took}ms 걸렸다`);
});

// 표 정규식과 같은 종류의 되짚기 폭발이 이름 다듬는 자리에도 있었다.
test('이름 안에 공백이 길게 이어져도 멈추지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-slow' });
  const text = ['어느 쪽?', '1. 지금' + ' '.repeat(60000) + '고치기', '2. 나중에'].join('\n');
  writeTranscript(cwd, 'sid-slow', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '고칠 시점' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  const began = Date.now();
  const got = readSessions().find((x) => x.sessionId === 'sid-slow').lastPrompt;
  const took = Date.now() - began;
  assert.equal(got, '1 → 지금 고치기'); // 공백은 한 칸으로 눌린다
  assert.ok(took < 1000, `되짚기가 폭발했다 — ${took}ms 걸렸다`);
});

// 도구 입력이 깨진 채 남는 일이 있어서, 물음 자리에 글자 아닌 것이 올 수 있다.
// 그걸 그대로 찍으면 알림 본문이 "[object Object]" 가 된다.
test('물음 자리에 글이 아닌 것이 오면 없는 것으로 본다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-odd' });
  writeTranscript(cwd, 'sid-odd', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { questions: [{ question: { a: 1 } }] } }] } },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-odd').askQuestion, null);
});

// 문단이 갈린 뒤에 나오는 들여쓴 목록은 앞 항목의 하위가 아니라 **새 물음** 이다.
// 앞 항목에 딸린 하위 단계는 그 항목 바로 밑에 붙지, 빈 줄과 문단을 건너뛰고 나오지 않는다.
test('문단이 갈린 뒤 들여쓴 목록은 앞 항목의 하위로 삼키지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-gap' });
  const text = [
    '지금까지 한 것:',
    '1. 훅을 붙였다',
    '2. 알림을 고쳤다',
    '',
    '이제 고르세요:',
    '  1. 지금 고치기 — 바로 반영됩니다',
    '  2. 다음에 몰아서',
  ].join('\n');
  writeTranscript(cwd, 'sid-gap', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'user', message: { role: 'user', content: '1' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '고칠 시점' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-gap').lastPrompt, '1 → 지금 고치기');
});

// 끝내 모르겠으면 "1" 을 그대로 두지 않는다 — 그 한 글자는 알려 주는 게 없는데,
// 자리를 차지해 "무슨 일을 시킨 세션인가" 를 되살리라고 만든 줄을 통째로 버린다.
test('무엇을 골랐는지 끝내 모르면 번호만 남기지 않고 비운다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-blank' });
  writeTranscript(cwd, 'sid-blank', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
    { type: 'ai-title', aiTitle: '무언가 하는 중' },
    { type: 'last-prompt', lastPrompt: '1' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-blank').lastPrompt, null);
});

test('번호가 아닌 보통 입력은 손대지 않는다', () => {
  const cwd = 'C:\\proj\\app';
  writeSession(process.pid, { cwd, sessionId: 'sid-plain' });
  writeTranscript(cwd, 'sid-plain', [
    { type: 'system', cwd },
    { type: 'assistant', message: { content: [{ type: 'text', text: '1. 지금 고치기\n2. 나중에\n' }] } },
    { type: 'user', message: { role: 'user', content: '웹훅 재시도를 손봐줘' }, promptSource: 'typed' },
    { type: 'ai-title', aiTitle: '웹훅 손보기' },
    { type: 'last-prompt', lastPrompt: '웹훅 재시도를 손봐줘' },
  ]);
  assert.equal(readSessions().find((x) => x.sessionId === 'sid-plain').lastPrompt, '웹훅 재시도를 손봐줘');
});
