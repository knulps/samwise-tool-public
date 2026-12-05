# samwise 세션 연결 Implementation Plan (2차)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 웹 보드의 항목 카드에서 "지금 그 프로젝트에서 Claude 세션이 돌고 있는지", "마지막으로 언제 작업했는지" 를 보고, 버튼 하나로 그 세션이 열린 터미널을 띄운다.

**Architecture:** Claude Code 가 남기는 두 곳을 읽는다 — `~/.claude/sessions/<PID>.json`(살아 있는 세션)과 `~/.claude/projects/<인코딩경로>/*.jsonl`(작업 기록). 읽기 전용 계층 `sessions.mjs` 로 감싸고, samwise 항목에 `project` 필드를 더해 둘을 잇는다. 터미널은 `wt.exe` 로 띄운다.

**Tech Stack:** Node 내장 `fs`·`child_process` (새 의존성 없음).

**1차 계획:** `docs/superpowers/plans/2026-08-04-samwise-web-viewer.md`

---

## 확인된 사실 (설계 근거)

- `~/.claude/sessions/<PID>.json` = 살아 있는 세션 1건. 실제 필드:
  `pid, sessionId, cwd, startedAt, version, kind, entrypoint, name, status, updatedAt`.
  `status` 는 `idle` / `busy`다.
- 작업 기록은 `~/.claude/projects/<인코딩경로>/<세션ID>.jsonl`.
  인코딩 규칙은 `cwd.replace(/[:\\/._]/g, '-')` — 실제 세션 6건 전부 일치함을 확인했다.
- 진입 명령은 `claude -r <세션ID>` (`claude --help` 로 확인).
- `wt.exe`의 위치는 Windows 환경에 따라 다르다. 예를 들어 사용자 앱 실행 별칭은 `%LOCALAPPDATA%\Microsoft\WindowsApps`에 있다.

## 하지 않는 것

- **이미 돌고 있는 세션에 붙기.** Claude Code 가 외부 접속 방법을 공개하지 않는다.
  세션 파일의 `peerProtocol` 은 문서화되지 않은 내부 규약이라 기대지 않는다.
- **브라우저 안에 터미널 심기.** native 모듈(node-pty)과 터미널 화면 라이브러리가 필요해
  "의존성 0" 구성이 깨진다. 또 그것은 붙는 게 아니라 같은 대화를 다시 여는 것이라,
  이미 돌고 있는 세션과 부딪힌다.
- **버킷 이동**, **자동 git 커밋** — 1차와 같다.

---

## File Structure

| 파일 | 책임 |
|---|---|
| `src/lib/sessions.mjs` | 신규 — Claude Code 세션·작업기록 읽기 (읽기 전용) |
| `src/lib/schema.mjs` | 수정 — `project` 필드 검증 |
| `src/lib/api.mjs` | 수정 — state 에 세션 정보 얹기, `project` 를 고칠 수 있게 |
| `src/commands/item.mjs` | 수정 — `project` 를 항목에 담기 |
| `bin/samwise.mjs` | 수정 — `item add --project` 플래그 |
| `src/commands/serve.mjs` | 수정 — 세션 API 2개, 다른 사이트 요청 차단 |
| `web/app.js`, `web/app.css` | 수정 — 배지·프로젝트 선택·세션 목록 |
| `test/sessions.test.mjs` | 신규 |

---

## Task 9: 항목에 프로젝트 폴더 필드

**Files:**
- Modify: `src/lib/schema.mjs`, `src/commands/item.mjs`, `bin/samwise.mjs`, `src/lib/api.mjs`
- Modify: `test/schema.test.mjs`, `test/item.test.mjs`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`test/schema.test.mjs` 맨 아래에 덧붙인다:

```js
test('project 는 문자열이면 통과한다', () => {
  assert.deepEqual(validateItem({ title: 'A', slug: 'a', type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-04', project: 'C:\\Projects\\demo_dashboard' }), []);
});

test('project 는 없거나 null 이어도 통과한다', () => {
  assert.deepEqual(validateItem({ title: 'A', slug: 'a', type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-04', project: null }), []);
});

test('project 가 문자열이 아니면 걸린다', () => {
  const errs = validateItem({ title: 'A', slug: 'a', type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-04', project: 123 });
  assert.ok(errs.some((e) => e.startsWith('project:')));
});
```

`test/item.test.mjs` 맨 아래에 덧붙인다:

```js
test('runItemAdd 는 project 를 담는다', () => {
  runItemAdd({ title: 'P', type: 'task', bucket: 'work', project: 'C:\\Projects\\demo_dashboard', today: '2026-08-04' });
  const [it] = readRegistry('work');
  assert.equal(it.project, 'C:\\Projects\\demo_dashboard');
});

test('runItemAdd 는 project 가 없으면 null 로 둔다', () => {
  runItemAdd({ title: 'P', type: 'task', bucket: 'work', today: '2026-08-04' });
  const [it] = readRegistry('work');
  assert.equal(it.project, null);
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `cd /c/Projects/samwise-tool && node --test test/schema.test.mjs test/item.test.mjs`
Expected: FAIL — project 관련 테스트가 깨진다

- [ ] **Step 3: 검증에 project 를 넣는다**

`src/lib/schema.mjs` 의 `validateItem` 에서 `slug` 검사 줄 **위에** 넣는다:

```js
  if (item.project != null && typeof item.project !== 'string') errors.push(`project:${typeof item.project}`);
```

- [ ] **Step 4: 항목에 담는다**

`src/commands/item.mjs` 의 `item` 객체에서 `queued` 줄 아래에 넣는다:

```js
    project: opts.project ?? null,
```

- [ ] **Step 5: CLI 플래그를 넣는다**

`bin/samwise.mjs` 의 `runItemAdd({...})` 호출에서 `queued: f.queued,` 아래에 넣는다:

```js
        project: f.project,
```

같은 `case 'item':` 의 usage 문자열에 `[--project <경로>]` 를 더한다:

```js
      console.error('usage: samwise item add --title "..." --type <idea|task> [--bucket personal|work] [--priority p0..p3] [--due YYYY-MM-DD] [--status open|done|someday] [--queued research|prototype] [--project <경로>] [--tags a,b]');
```

- [ ] **Step 6: 화면에서 고칠 수 있게 한다**

`src/lib/api.mjs` 의 `PATCHABLE` 을 바꾼다:

```js
export const PATCHABLE = ['title', 'status', 'priority', 'due', 'tags', 'project'];
```

- [ ] **Step 7: 전체 테스트**

Run: `cd /c/Projects/samwise-tool && npm test`
Expected: PASS — 전부 통과

- [ ] **Step 8: 커밋**

```bash
git add src/lib/schema.mjs src/commands/item.mjs bin/samwise.mjs src/lib/api.mjs test/schema.test.mjs test/item.test.mjs
git commit -m "feat: 항목에 작업 폴더(project) 필드 추가"
```

---

## Task 10: 세션 읽기 계층

**Files:**
- Create: `src/lib/sessions.mjs`
- Create: `test/sessions.test.mjs`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```js
// test/sessions.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodeProjectDir, readSessions, lastWorkedAt, isUnder, knownProjects, clearProjectCache } from '../src/lib/sessions.mjs';

let home;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-sess-'));
  process.env.CLAUDE_CONFIG_DIR = home;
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
  writeSession(process.pid);          // 지금 이 프로세스 = 반드시 살아 있다
  writeSession(999999);               // 없는 PID
  const list = readSessions();
  assert.equal(list.length, 1);
  assert.equal(list[0].pid, process.pid);
});

test('readSessions 는 깨진 파일을 건너뛴다', () => {
  writeSession(process.pid);
  fs.writeFileSync(path.join(home, 'sessions', 'junk.json'), '{ 망가진', 'utf8');
  assert.equal(readSessions().length, 1);
});

test('readSessions 는 sessions 폴더가 없으면 빈 목록', () => {
  assert.deepEqual(readSessions(), []);
});

test('lastWorkedAt 은 기록 파일 중 가장 최근 시각', () => {
  const cwd = 'C:\\Projects\\demo_dashboard';
  const a = writeProjectLog(cwd, 'a.jsonl', { cwd });
  const b = writeProjectLog(cwd, 'b.jsonl', { cwd });
  fs.utimesSync(a, new Date(1000), new Date(1000));
  fs.utimesSync(b, new Date(50000), new Date(50000));
  assert.equal(Math.round(lastWorkedAt(cwd)), 50000000);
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

test('knownProjects 는 기록에서 실제 폴더 경로를 되찾는다', () => {
  writeProjectLog('C:\\Projects\\demo_dashboard', 'a.jsonl', { cwd: 'C:\\Projects\\demo_dashboard' });
  writeProjectLog('C:\\Projects\\demo_catalog', 'b.jsonl', { cwd: 'C:\\Projects\\demo_catalog' });
  const paths = knownProjects().map((p) => p.cwd).sort();
  assert.deepEqual(paths, ['C:\\Projects\\demo_catalog', 'C:\\Projects\\demo_dashboard']);
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `cd /c/Projects/samwise-tool && node --test test/sessions.test.mjs`
Expected: FAIL — `Cannot find module '.../src/lib/sessions.mjs'`

- [ ] **Step 3: 구현한다**

```js
// src/lib/sessions.mjs
// Claude Code 가 남기는 기록을 읽기만 한다. 절대 쓰지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function claudeHome() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

// 프로세스 생존 확인. 신호 0 은 아무 일도 하지 않고 존재만 본다.
// EPERM 은 "있는데 내 권한 밖" 이므로 살아 있는 것으로 친다.
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// C:\Projects\demo_dashboard -> C--Projects-demo-dashboard
export function encodeProjectDir(cwd) {
  return String(cwd).replace(/[:\\/._]/g, '-');
}

const norm = (p) => String(p).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

export function isUnder(cwd, root) {
  const a = norm(cwd);
  const b = norm(root);
  return a === b || a.startsWith(b + '\\');
}

export function readSessions() {
  const dir = path.join(claudeHome(), 'sessions');
  let files;
  try {
    files = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    let o;
    try {
      o = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    } catch {
      continue; // 쓰는 중이거나 깨진 파일 — 조용히 건너뛴다
    }
    if (!o || typeof o.pid !== 'number' || !o.sessionId || !o.cwd) continue;
    if (!alive(o.pid)) continue;
    out.push({
      sessionId: o.sessionId,
      pid: o.pid,
      cwd: o.cwd,
      name: o.name || String(o.sessionId).slice(0, 8),
      status: o.status || 'idle',
      startedAt: o.startedAt ?? null,
      updatedAt: o.updatedAt ?? null,
    });
  }
  out.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return out;
}

// 그 폴더에서 마지막으로 작업한 시각(ms). 기록이 없으면 null.
export function lastWorkedAt(cwd) {
  const dir = path.join(claudeHome(), 'projects', encodeProjectDir(cwd));
  let files;
  try {
    files = fs.readdirSync(dir);
  } catch {
    return null;
  }
  let max = null;
  for (const f of files) {
    if (!f.endsWith('.jsonl')) continue;
    try {
      const m = fs.statSync(path.join(dir, f)).mtimeMs;
      if (max === null || m > max) max = m;
    } catch {
      // 방금 사라진 파일 — 건너뛴다
    }
  }
  return max;
}

// 기록 폴더 이름은 되돌릴 수 없다(구분자가 전부 '-' 로 뭉개진다).
// 그래서 폴더마다 최신 기록 파일의 첫 줄에서 실제 cwd 를 읽는다.
function firstLineCwd(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(8192);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const text = buf.subarray(0, n).toString('utf8');
    const nl = text.indexOf('\n');
    if (nl === -1) return null;
    const o = JSON.parse(text.slice(0, nl));
    return typeof o.cwd === 'string' ? o.cwd : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // 이미 닫힘
      }
    }
  }
}

let projectCache = null;
export function clearProjectCache() {
  projectCache = null;
}

// 드롭다운용 폴더 목록. 폴더가 134개라 서버가 사는 동안 한 번만 훑는다.
export function knownProjects() {
  if (projectCache) return projectCache;
  const root = path.join(claudeHome(), 'projects');
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const d of entries) {
    if (!d.isDirectory()) continue;
    const dir = path.join(root, d.name);
    let newest = null;
    let newestAt = -1;
    let files;
    try {
      files = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue;
      try {
        const at = fs.statSync(path.join(dir, f)).mtimeMs;
        if (at > newestAt) {
          newestAt = at;
          newest = f;
        }
      } catch {
        // 건너뛴다
      }
    }
    if (!newest) continue;
    const cwd = firstLineCwd(path.join(dir, newest));
    if (cwd) out.push({ cwd, lastWorkedAt: newestAt });
  }
  out.sort((a, b) => b.lastWorkedAt - a.lastWorkedAt);
  projectCache = out;
  return out;
}
```

- [ ] **Step 4: 통과를 확인한다**

Run: `cd /c/Projects/samwise-tool && node --test test/sessions.test.mjs`
Expected: PASS — 8 tests

- [ ] **Step 5: 커밋**

```bash
git add src/lib/sessions.mjs test/sessions.test.mjs
git commit -m "feat: Claude Code 세션·작업기록 읽기 계층"
```

---

## Task 11: state 에 세션 정보 얹기

**Files:**
- Modify: `src/lib/api.mjs`
- Modify: `test/api.test.mjs`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`test/api.test.mjs` 의 import 아래에 `sessions.mjs` 를 더한다:

```js
import { clearProjectCache } from '../src/lib/sessions.mjs';
```

`beforeEach` 안에 두 줄을 더한다 (실제 `~/.claude` 를 안 보게 격리):

```js
  process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-cc-'));
  clearProjectCache();
```

파일 맨 아래에 덧붙인다:

```js
function fakeSession(over = {}) {
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const o = { pid: process.pid, sessionId: 'sid-1', cwd: 'C:\\proj\\app', name: 'app-1', status: 'busy', startedAt: 1, updatedAt: 2, ...over };
  fs.writeFileSync(path.join(dir, `${o.pid}.json`), JSON.stringify(o), 'utf8');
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

test('busy 세션이 idle 세션보다 먼저 붙는다', () => {
  fakeSession({ pid: process.pid, sessionId: 'idle-1', name: 'idle', status: 'idle', updatedAt: 9 });
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'sessions');
  fs.writeFileSync(path.join(dir, 'other.json'), JSON.stringify({ pid: process.pid, sessionId: 'busy-1', cwd: 'C:\\proj\\app', name: 'busy', status: 'busy', updatedAt: 1 }), 'utf8');
  writeRegistry('work', [item({ bucket: 'work', project: 'C:\\proj\\app' })]);
  assert.equal(getState('2026-08-04').items[0].session.name, 'busy');
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `cd /c/Projects/samwise-tool && node --test test/api.test.mjs`
Expected: FAIL — `s.sessions` 가 undefined

- [ ] **Step 3: 구현한다**

`src/lib/api.mjs` 의 import 줄에 더한다:

```js
import { readSessions, lastWorkedAt, isUnder } from './sessions.mjs';
```

`getState` 를 아래로 바꾼다:

```js
// 항목마다 그 폴더에서 도는 세션과 마지막 작업 시각을 붙인다.
// 세션이 여럿이면 busy 를 먼저, 없으면 가장 최근 것을 고른다.
function withSession(items, sessions) {
  return items.map((i) => {
    if (!i.project) return { ...i, session: null, lastWorkedAt: null };
    const matched = sessions.filter((s) => isUnder(s.cwd, i.project));
    const session = matched.find((s) => s.status === 'busy') || matched[0] || null;
    return { ...i, session, lastWorkedAt: lastWorkedAt(i.project) };
  });
}

export function getState(today = localToday()) {
  const sessions = readSessions();
  const items = withSession(readAllItems(), sessions);
  return {
    today,
    items,
    sections: classifyItems(items, today),
    inbox: readInbox(),
    triageActive: triageActive(),
    sessions,
    rev: currentRev(),
  };
}
```

`classifyItems` 가 `withSession` 결과를 받으므로 섹션 안의 항목에도 세션 정보가 같이 들어간다
(같은 객체를 가리킨다 — 화면이 섹션만 보고도 배지를 그릴 수 있다).

- [ ] **Step 4: 통과를 확인한다**

Run: `cd /c/Projects/samwise-tool && node --test test/api.test.mjs`
Expected: PASS — 20 tests

- [ ] **Step 5: 전체 테스트**

Run: `cd /c/Projects/samwise-tool && npm test`
Expected: PASS

- [ ] **Step 6: 커밋**

```bash
git add src/lib/api.mjs test/api.test.mjs
git commit -m "feat: 항목에 세션 상태와 마지막 작업 시각 붙이기"
```

---

## Task 12: 세션 API 와 다른 사이트 요청 차단

**Files:**
- Modify: `src/commands/serve.mjs`

- [ ] **Step 1: 다른 사이트 요청을 막는다**

브라우저에서 여는 페이지가 생겼으므로, 사용자가 방문한 **다른 웹사이트가 `127.0.0.1` 로
요청을 보내는 것**을 막아야 한다. 터미널을 띄우는 API 가 생기면 특히 그렇다.

`serve.mjs` 의 `readBody` 위에 넣는다:

```js
// 다른 사이트가 이 서버로 요청을 보내는 것을 막는다.
// - 브라우저는 교차 출처 요청에 Origin 을 반드시 붙인다 → 우리 주소가 아니면 거절.
// - Origin 이 아예 없는 것은 브라우저가 아닌 요청(curl 등)이므로 통과시킨다.
function originOk(req, port) {
  const o = req.headers.origin;
  if (!o) return true;
  return o === `http://127.0.0.1:${port}` || o === `http://localhost:${port}`;
}

// 폼 전송으로 우회하는 길을 막는다 — 우리 화면은 항상 JSON 으로 보낸다.
function contentTypeOk(req) {
  return String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json');
}
```

- [ ] **Step 2: 세션 열기 함수를 넣는다**

`openBrowser` 함수 아래에 넣는다:

```js
const SESSION_ID = /^[0-9a-zA-Z-]{8,64}$/;

// 세션이 열린 터미널을 띄운다. 인자는 배열로 넘겨 셸을 거치지 않는다.
function openTerminal(cwd, sessionId) {
  const args = ['-d', cwd, 'cmd', '/k', 'claude', '-r', sessionId];
  const child = spawn('wt.exe', args, { detached: true, stdio: 'ignore' });
  child.on('error', () => {
    // Windows Terminal 이 없으면 기본 콘솔로 떨어진다.
    spawn('cmd', ['/c', 'start', '', 'cmd', '/k', `cd /d "${cwd}" && claude -r ${sessionId}`], {
      detached: true,
      stdio: 'ignore',
    }).unref();
  });
  child.unref();
}
```

- [ ] **Step 3: 라우팅에 넣는다**

`createServer()` 를 포트를 받도록 바꾸고(`export function createServer(port)`), 핸들러 맨 앞에
검사를 넣고, 라우트 3개를 더한다. `/api/state` 분기 **위에** 넣는다:

```js
      if (req.method !== 'GET') {
        if (!originOk(req, port)) return sendJson(res, 403, { ok: false, errors: ['bad-origin'] });
        if (!contentTypeOk(req)) return sendJson(res, 415, { ok: false, errors: ['bad-content-type'] });
      }
```

`/api/inbox` 분기 **아래에** 넣는다:

```js
      if (req.method === 'GET' && p === '/api/projects') {
        return sendJson(res, 200, { ok: true, projects: knownProjects() });
      }
      if (req.method === 'POST' && p === '/api/open-session') {
        const body = await readBody(req);
        const id = String(body.sessionId || '');
        // 살아 있는 세션 목록에 있는 ID 만 받는다. 폴더도 그 세션에 적힌 것을 쓴다 —
        // 사용자가 보낸 문자열로 명령을 조립하지 않는다.
        const s = readSessions().find((x) => x.sessionId === id);
        if (!s) return sendJson(res, 404, { ok: false, errors: ['session-not-found'] });
        if (!SESSION_ID.test(s.sessionId)) return sendJson(res, 400, { ok: false, errors: ['bad-session-id'] });
        openTerminal(s.cwd, s.sessionId);
        return sendJson(res, 200, { ok: true, opened: s.name });
      }
```

import 줄에 더한다:

```js
import { knownProjects, readSessions } from '../lib/sessions.mjs';
```

`runServe` 에서 `createServer()` 호출을 `createServer(port)` 로 바꾼다.

- [ ] **Step 4: 손으로 확인한다**

서버를 띄운 뒤:

```bash
# 다른 사이트인 척하면 막혀야 한다
curl -s -X POST http://127.0.0.1:4399/api/inbox -H 'content-type: application/json' \
  -H 'origin: https://evil.example.com' -d '{"text":"x"}' -w "\nhttp=%{http_code}\n"
```
Expected: `403` + `bad-origin`

```bash
# 폼 전송인 척해도 막혀야 한다
curl -s -X POST http://127.0.0.1:4399/api/inbox \
  -H 'content-type: application/x-www-form-urlencoded' -d 'text=x' -w "\nhttp=%{http_code}\n"
```
Expected: `415` + `bad-content-type`

```bash
# 없는 세션은 거절
curl -s -X POST http://127.0.0.1:4399/api/open-session -H 'content-type: application/json' \
  -d '{"sessionId":"없는거"}' -w "\nhttp=%{http_code}\n"
```
Expected: `404` + `session-not-found`

- [ ] **Step 5: 커밋**

```bash
git add src/commands/serve.mjs
git commit -m "feat: 세션 목록·진입 API + 다른 사이트 요청 차단"
```

---

## Task 13: 화면에 세션 붙이기

**Files:**
- Modify: `web/app.js`, `web/app.css`, `web/index.html`

- [ ] **Step 1: 세션 영역을 넣는다**

`web/index.html` 의 `#queued-area` 섹션 **아래에** 넣는다:

```html
  <section id="session-area" hidden>
    <h2>돌고 있는 세션 <span id="session-count"></span></h2>
    <ul id="session-list"></ul>
  </section>
```

- [ ] **Step 2: 스타일을 넣는다**

`web/app.css` 맨 아래에 넣는다:

```css
#session-area { margin-top: 16px; }
#session-list { list-style: none; margin: 0; padding: 0; }
#session-list li { display: flex; align-items: center; gap: 10px; background: var(--card);
  border: 1px solid var(--line); border-radius: 6px; padding: 8px 10px; margin-bottom: 6px; }
#session-list .nm { font-weight: 600; }
#session-list .cw { color: var(--muted); font-size: 12px; flex: 1; word-break: break-all; }
#session-list button { border: 1px solid var(--line); background: var(--bg); color: var(--fg);
  padding: 5px 10px; border-radius: 6px; cursor: pointer; white-space: nowrap; }

.badge { font-size: 11px; border-radius: 4px; padding: 0 5px; white-space: nowrap; }
.badge.busy { background: var(--p0); color: #fff; }
.badge.idle { background: var(--p2); color: #fff; }
.badge.past { color: var(--muted); border: 1px solid var(--line); }
```

- [ ] **Step 2b: INBOX 가 전체화면에서 가로로 늘어지지 않게 한다**

전체화면으로 쓰면 INBOX 한 줄이 화면 끝까지 늘어나 읽기 나쁘다. 여러 칸으로 나누고
긴 줄은 3줄에서 자른다(펼치려면 눌러서 승격 폼의 제목칸에서 전문을 본다).

`web/app.css` 의 `#inbox-list` 규칙 두 개를 아래로 **교체**한다:

```css
#inbox-list { list-style: none; margin: 0; padding: 0;
  display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 6px; }
#inbox-list li { background: var(--card); border: 1px solid var(--line); border-radius: 6px;
  padding: 8px 10px; margin: 0; cursor: pointer;
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
#inbox-list li:hover { border-color: var(--muted); }
```

`#promote` 폼도 전체화면에서 지나치게 넓어지지 않게 폭을 묶는다. 같은 파일 맨 아래에 넣는다:

```css
#promote { max-width: 480px; margin-top: 8px; }
```

- [ ] **Step 3: 카드 배지와 세션 목록을 그린다**

`web/app.js` 의 `makeCard` 안에서 `row.append(pr, bk);` 를 아래로 바꾼다:

```js
  row.append(pr, bk, makeBadge(i));
```

`makeCard` 함수 **위에** 넣는다:

```js
function ago(ms) {
  if (!ms) return null;
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}시간 전`;
  return `${Math.floor(h / 24)}일 전`;
}

function makeBadge(i) {
  const el = document.createElement('span');
  el.className = 'badge';
  if (i.session && i.session.status === 'busy') {
    el.classList.add('busy');
    el.textContent = '● 작업 중';
  } else if (i.session) {
    el.classList.add('idle');
    el.textContent = '○ 세션 열림';
  } else if (i.lastWorkedAt) {
    el.classList.add('past');
    el.textContent = ago(i.lastWorkedAt);
  } else {
    el.textContent = '';
  }
  return el;
}
```

`renderQueued` 함수 아래에 넣는다:

```js
function renderSessions() {
  const list = state.sessions || [];
  $('#session-area').hidden = list.length === 0;
  $('#session-count').textContent = `(${list.length})`;
  const ul = $('#session-list');
  ul.innerHTML = '';
  list.forEach((s) => {
    const li = document.createElement('li');

    const badge = document.createElement('span');
    badge.className = `badge ${s.status === 'busy' ? 'busy' : 'idle'}`;
    badge.textContent = s.status === 'busy' ? '작업 중' : '대기';

    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = s.name;

    const cw = document.createElement('span');
    cw.className = 'cw';
    cw.textContent = `${s.cwd}   ${ago(s.updatedAt) || ''}`;

    const btn = document.createElement('button');
    btn.textContent = '진입';
    btn.onclick = async () => {
      btn.disabled = true;
      await api('POST', '/api/open-session', { sessionId: s.sessionId });
      btn.disabled = false;
    };

    li.append(badge, nm, cw, btn);
    ul.appendChild(li);
  });
}
```

`render()` 함수에 한 줄을 더한다:

```js
function render() {
  renderInbox();
  renderBoard();
  renderQueued();
  renderSessions();
  renderPanel();
}
```

- [ ] **Step 4: 수정 패널에 폴더 선택을 넣는다**

`web/app.js` 맨 위 변수 선언 아래에 넣는다:

```js
let projects = null; // 드롭다운용 폴더 목록. 한 번만 받아온다.
```

`renderPanel` 의 form.innerHTML 에서 `<label>태그(쉼표)...` **위에** 넣는다:

```js
    <label>작업 폴더<select id="f-project"></select></label>
```

`$('#f-tags').value = ...` 줄 **아래에** 넣는다:

```js
  fillProjectSelect($('#f-project'), item.project);
```

`$('#f-save').onclick` 의 patch 객체에 한 줄을 더한다:

```js
    project: $('#f-project').value || null,
```

`splitTags` 함수 아래에 넣는다:

```js
async function loadProjects() {
  if (projects) return projects;
  try {
    const res = await fetch('/api/projects');
    const data = await res.json();
    projects = data.ok ? data.projects : [];
  } catch {
    projects = [];
  }
  return projects;
}

function fillProjectSelect(sel, current) {
  sel.innerHTML = '<option value="">(지정 안 함)</option>';
  const add = (cwd) => {
    const o = document.createElement('option');
    o.value = cwd;
    o.textContent = cwd;
    sel.appendChild(o);
  };
  // 지금 값이 목록에 없을 수도 있다 — 먼저 넣어 선택이 풀리지 않게 한다.
  if (current) add(current);
  loadProjects().then((list) => {
    list.forEach((p) => {
      if (p.cwd !== current) add(p.cwd);
    });
    sel.value = current || '';
  });
  sel.value = current || '';
}
```

- [ ] **Step 5: 커밋**

```bash
git add web/index.html web/app.css web/app.js
git commit -m "feat: 화면에 세션 배지·세션 목록·폴더 선택"
```

---

## Task 14: 손으로 확인하고 문서에 적는다

**Files:**
- Modify: `README.md`

- [ ] **Step 1: 실제 데이터로 확인한다**

Run: `cd /c/Projects/samwise-tool && node bin/samwise.mjs serve --open`

- "돌고 있는 세션" 목록에 실제 세션들이 이름·폴더·상태와 함께 보인다
- 아무 항목을 골라 작업 폴더를 `C:\Projects\demo_dashboard` 으로 지정하고 저장하면,
  그 카드에 배지가 붙는다
- 세션 목록의 `진입` 을 누르면 그 폴더에서 그 대화가 열린 터미널 창이 뜬다

- [ ] **Step 2: lint 로 데이터가 성한지 본다**

Run: `cd /c/Projects/samwise-tool && node bin/samwise.mjs lint`
Expected: `lint: OK`

- [ ] **Step 3: README 를 갱신한다**

`## 웹 보드` 절의 목록 맨 아래에 넣는다:

```markdown
- 항목에 **작업 폴더**를 지정해 두면, 그 폴더에서 Claude 세션이 돌고 있는지(`작업 중` / `세션 열림`)와
  마지막으로 작업한 때를 카드에서 볼 수 있다. 보드 아래 세션 목록의 `진입` 을 누르면 그 대화가 열린
  터미널이 뜬다(`claude -r <세션ID>`).
- 세션 정보는 `~/.claude` 를 **읽기만** 한다. 그쪽에 아무것도 쓰지 않는다.
```

- [ ] **Step 4: 전체 테스트**

Run: `cd /c/Projects/samwise-tool && npm test`
Expected: PASS

- [ ] **Step 5: 커밋**

```bash
git add README.md
git commit -m "docs: 세션 연결 사용법"
```

---

## 완료 후

`~/.claude/CLAUDE.md` 규칙에 따라 MR 생성 **직전에** `/dual-review mr main` 을 돌린다.
검증된 CRITICAL·HIGH 가 나오면 고쳐 커밋하고 클린해질 때까지 다시 돌린다.
