# samwise 세션 화면 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 맨 아래 좁게 붙어 있던 세션 목록을 화면의 주인으로 올리고, 크기가 아니라 구역으로 나눠 보여 준다.

**Architecture:** 별도 앱으로 떼지 않는다. 같은 서버·같은 `/api/state` 를 쓰면서 주소만 둘로 나눈다(`/` 세션, `/board` 보드). 중요도는 사람이 찍는 고정(`session-pins.json`, 세션 제목 파일과 같은 잠금 규칙)으로 정한다. ctx·5h·7d 는 Claude Code 의 statusline 훅 JSON 에만 있으므로, statusline 이 `~/samwise/session-stats/<sessionId>.json` 으로 떨구고 samwise 가 읽는다.

**Tech Stack:** Node 내장 모듈만(의존성 0 유지), `node --test`, 브라우저는 순수 JS/CSS. 설계 문서: `docs/superpowers/specs/2026-08-14-samwise-session-board-design.md`

---

## 파일 구성

| 파일 | 책임 |
| --- | --- |
| `src/lib/pins.mjs` (신규) | 고정 읽기/쓰기. `titles.mjs` 와 같은 모양 |
| `src/lib/stats.mjs` (신규) | statusline 이 떨군 ctx·5h·7d 읽기 + 낡음 판정 |
| `src/lib/sessions.mjs` (수정) | 세션마다 `pinned`·`ctxPct` 를 싣는다 |
| `src/lib/api.mjs` (수정) | `getState()` 에 `rate` 추가 |
| `src/commands/serve.mjs` (수정) | `POST /api/session-pin`, `/board` 를 index.html 로 |
| `web/index.html` (수정) | 두 시야 뼈대 + 현황판 + 세션 구역 |
| `web/app.js` (수정) | 시야 전환, 세션 구역 그리기, 고정 단추 |
| `web/app.css` (수정) | 현황판·카드 격자 |
| `~/.claude/statusline-command.ps1` (수정) | 값을 파일로 떨군다 |

---

### Task 1: 고정 저장소 (`pins.mjs`)

**Files:**
- Create: `src/lib/pins.mjs`
- Test: `test/pins.test.mjs`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`test/pins.test.mjs` 를 새로 만든다:

```js
// test/pins.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPins, setPin, pinsPath } from '../src/lib/pins.mjs';

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-pin-'));
});

test('파일이 없으면 빈 것으로 본다', () => {
  assert.deepEqual(readPins(), {});
});

test('고정했다가 푼다', () => {
  assert.equal(setPin('sid-1', true).ok, true);
  assert.deepEqual(readPins(), { 'sid-1': true });
  setPin('sid-1', false);
  assert.deepEqual(readPins(), {});
});

test('세션 ID 가 없으면 거절한다', () => {
  const r = setPin('  ', true);
  assert.equal(r.ok, false);
  assert.equal(r.status, 400);
});

test('파일이 깨져 있어도 멈추지 않는다', () => {
  fs.mkdirSync(path.dirname(pinsPath()), { recursive: true });
  fs.writeFileSync(pinsPath(), '{ 망가진', 'utf8');
  assert.deepEqual(readPins(), {});
});

test('true 가 아닌 값은 고정으로 치지 않는다', () => {
  fs.mkdirSync(path.dirname(pinsPath()), { recursive: true });
  fs.writeFileSync(pinsPath(), '{"a":true,"b":false,"c":"yes"}', 'utf8');
  assert.deepEqual(readPins(), { a: true });
});

test('쓸 때 죽은 세션의 고정을 함께 지운다', () => {
  setPin('live-1', true);
  setPin('dead-1', true);
  setPin('live-2', true, ['live-1', 'live-2']);
  assert.deepEqual(readPins(), { 'live-1': true, 'live-2': true });
});

test('살아 있는 목록을 안 주면 아무것도 지우지 않는다', () => {
  setPin('a', true);
  setPin('b', true);
  assert.deepEqual(readPins(), { a: true, b: true });
});
```

- [ ] **Step 2: 실패하는지 확인한다**

Run: `node --test test/pins.test.mjs`
Expected: FAIL — `Cannot find module '../src/lib/pins.mjs'`

- [ ] **Step 3: 구현한다**

`src/lib/pins.mjs` 를 새로 만든다:

```js
// src/lib/pins.mjs
// 사람이 찍은 세션 고정. 기계는 무엇이 중요한지 모른다 —
// 멈춘 세션이 오히려 손봐야 할 것일 때가 많아 단계로는 중요도를 못 정한다.
// 저장 규칙은 session-titles.json 과 같다(사람이 그 세션에 직접 붙인 표식이라 성격이 같다).
import fs from 'node:fs';
import path from 'node:path';
import { samwiseHome } from './config.mjs';
import { withLock } from './lock.mjs';
import { writeFileAtomic } from './store.mjs';

export function pinsPath() {
  return path.join(samwiseHome(), 'session-pins.json');
}

// 파일이 없거나 깨졌으면 빈 것으로 본다 — 고정 하나 때문에 화면이 멈추면 안 된다.
export function readPins() {
  try {
    const raw = fs.readFileSync(pinsPath(), 'utf8').trim();
    if (!raw) return {};
    const o = JSON.parse(raw);
    if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
    // 손으로 고친 파일에 아무 값이나 들어와도 true 만 고정으로 친다.
    const out = {};
    for (const [k, v] of Object.entries(o)) if (v === true) out[k] = true;
    return out;
  } catch {
    return {};
  }
}

// liveIds 를 주면 그 안에 없는 고정을 같이 지운다. 세션이 사라져도 표식은 파일에 남기 때문이다.
// 정리를 **쓰기 시점에만** 하는 이유: 읽기 경로에서 지우면 세션 목록을 아직 못 읽은 순간
// (기록 폴더를 못 읽는 등)에 멀쩡한 고정이 통째로 날아간다.
export function setPin(sessionId, pinned, liveIds = null) {
  const id = String(sessionId ?? '').trim();
  if (!id) return { ok: false, status: 400, errors: ['empty-session-id'] };

  // 읽고-고치고-쓰기다. 두 탭이 거의 동시에 찍으면 나중 쓰기가 앞의 것을 지운다.
  withLock(pinsPath(), () => {
    const map = readPins();
    if (pinned) map[id] = true;
    else delete map[id];
    if (Array.isArray(liveIds)) {
      const live = new Set(liveIds);
      live.add(id); // 방금 찍은 것은 남긴다
      for (const k of Object.keys(map)) if (!live.has(k)) delete map[k];
    }
    fs.mkdirSync(samwiseHome(), { recursive: true });
    // 쓰다가 죽어 JSON 이 잘리면 readPins 가 조용히 {} 를 돌려줘서 고정이 전부 사라진다.
    writeFileAtomic(pinsPath(), `${JSON.stringify(map, null, 2)}\n`);
  });
  return { ok: true, pinned: Boolean(pinned) };
}
```

- [ ] **Step 4: 통과하는지 확인한다**

Run: `node --test test/pins.test.mjs`
Expected: PASS — 7 tests

- [ ] **Step 5: 커밋한다**

```bash
git add src/lib/pins.mjs test/pins.test.mjs
```
```bash
git commit -m "feat: 세션 고정 저장소 — 중요도는 사람이 찍는다"
```

---

### Task 2: statusline 이 떨군 값 읽기 (`stats.mjs`)

**Files:**
- Create: `src/lib/stats.mjs`
- Test: `test/stats.test.mjs`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`test/stats.test.mjs` 를 새로 만든다:

```js
// test/stats.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readStats, statsDir, CTX_STALE_MS, RATE_STALE_MS } from '../src/lib/stats.mjs';

const NOW = 1_700_000_000_000;

function put(sessionId, o) {
  fs.mkdirSync(statsDir(), { recursive: true });
  fs.writeFileSync(path.join(statsDir(), `${sessionId}.json`), JSON.stringify(o), 'utf8');
}

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-stats-'));
});

test('폴더가 없으면 빈 값이다', () => {
  assert.deepEqual(readStats(NOW), { bySession: {}, rate: null });
});

test('세션별 ctx 를 읽는다', () => {
  put('s1', { at: NOW - 1000, ctxPct: 66.4 });
  assert.equal(readStats(NOW).bySession.s1.ctxPct, 66);
});

test('낡은 ctx 는 null 로 준다 — 틀린 숫자보다 없는 편이 낫다', () => {
  put('s1', { at: NOW - CTX_STALE_MS - 1, ctxPct: 66 });
  assert.equal(readStats(NOW).bySession.s1.ctxPct, null);
});

test('5h·7d 는 가장 최근에 쓰인 파일에서 뽑는다 — 계정 단위 값이라 하나면 된다', () => {
  put('old', { at: NOW - 60_000, five: { pct: 10, resetsAt: 1 }, seven: { pct: 20, resetsAt: 2 } });
  put('new', { at: NOW - 1_000, five: { pct: 62, resetsAt: 3 }, seven: { pct: 38, resetsAt: 4 } });
  const r = readStats(NOW).rate;
  assert.equal(r.five.pct, 62);
  assert.equal(r.seven.pct, 38);
  assert.equal(r.stale, false);
});

test('5h·7d 가 오래됐으면 stale 로 표시한다', () => {
  put('s1', { at: NOW - RATE_STALE_MS - 1, five: { pct: 62, resetsAt: 3 } });
  assert.equal(readStats(NOW).rate.stale, true);
});

test('한도 값이 없는 파일뿐이면 rate 는 null 이다 — 빈 게이지를 보이지 않는다', () => {
  put('s1', { at: NOW - 1000, ctxPct: 40 });
  assert.equal(readStats(NOW).rate, null);
});

test('깨진 파일은 건너뛰고 나머지는 읽는다', () => {
  fs.mkdirSync(statsDir(), { recursive: true });
  fs.writeFileSync(path.join(statsDir(), 'bad.json'), '{ 망가진', 'utf8');
  put('s1', { at: NOW - 1000, ctxPct: 40 });
  const r = readStats(NOW);
  assert.equal(r.bySession.bad, undefined);
  assert.equal(r.bySession.s1.ctxPct, 40);
});

test('at 이 없는 파일은 무시한다 — 언제 값인지 모르면 쓸 수 없다', () => {
  put('s1', { ctxPct: 40 });
  assert.deepEqual(readStats(NOW).bySession, {});
});
```

- [ ] **Step 2: 실패하는지 확인한다**

Run: `node --test test/stats.test.mjs`
Expected: FAIL — `Cannot find module '../src/lib/stats.mjs'`

- [ ] **Step 3: 구현한다**

`src/lib/stats.mjs` 를 새로 만든다:

```js
// src/lib/stats.mjs
// ctx·5h·7d 는 세션 파일에도 대화 기록에도 없다 —
// Claude Code 가 statusline 훅에 넘겨주는 JSON 에만 있다.
// 그래서 statusline 이 이 폴더로 값을 떨구고 여기서 읽는다.
import fs from 'node:fs';
import path from 'node:path';
import { samwiseHome } from './config.mjs';

// statusline 은 그 세션이 화면을 다시 그릴 때만 돈다 — 멈춘 세션의 값은 낡는다.
export const CTX_STALE_MS = 10 * 60 * 1000;
export const RATE_STALE_MS = 30 * 60 * 1000;

export function statsDir() {
  return path.join(samwiseHome(), 'session-stats');
}

function readOne(file) {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8'));
    // at 이 없으면 언제 값인지 모른다 — 낡음 판정을 못 하므로 아예 안 쓴다.
    if (!o || typeof o !== 'object' || typeof o.at !== 'number') return null;
    return o;
  } catch {
    return null; // 쓰는 중이거나 깨진 파일 — 조용히 건너뛴다
  }
}

function pct(v) {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null;
}

export function readStats(now = Date.now()) {
  let files;
  try {
    files = fs.readdirSync(statsDir());
  } catch {
    return { bySession: {}, rate: null }; // 훅을 아직 안 붙였다
  }
  const bySession = {};
  let newest = null;
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const o = readOne(path.join(statsDir(), f));
    if (!o) continue;
    bySession[f.slice(0, -5)] = {
      ctxPct: now - o.at > CTX_STALE_MS ? null : pct(o.ctxPct),
      at: o.at,
    };
    // 5h·7d 는 계정 단위 값이라 어느 세션 것이든 같다 — 가장 최근 것 하나만 쓴다.
    if ((o.five || o.seven) && (!newest || o.at > newest.at)) newest = o;
  }
  const rate = newest
    ? {
        five: newest.five ? { pct: pct(newest.five.pct), resetsAt: newest.five.resetsAt ?? null } : null,
        seven: newest.seven ? { pct: pct(newest.seven.pct), resetsAt: newest.seven.resetsAt ?? null } : null,
        at: newest.at,
        stale: now - newest.at > RATE_STALE_MS,
      }
    : null;
  return { bySession, rate };
}
```

- [ ] **Step 4: 통과하는지 확인한다**

Run: `node --test test/stats.test.mjs`
Expected: PASS — 8 tests

- [ ] **Step 5: 커밋한다**

```bash
git add src/lib/stats.mjs test/stats.test.mjs
```
```bash
git commit -m "feat: statusline 이 떨군 ctx·5h·7d 읽기 — 낡으면 안 쓴다"
```

---

### Task 3: 세션 목록에 `pinned`·`ctxPct` 싣기

**Files:**
- Modify: `src/lib/sessions.mjs:172-215` (`readSessions`)
- Test: `test/sessions.test.mjs` (추가)

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`test/sessions.test.mjs` 맨 아래에 붙인다. 파일 맨 위 import 에 `readPins` 는 필요 없고, 아래 테스트에서 쓰는 것만 추가한다:

```js
// ── 고정·ctx 싣기 ────────────────────────────────────────────
// readSessions 는 살아 있는 프로세스만 담으므로, 지금 돌고 있는 이 테스트 프로세스를 세션으로 세운다.
test('고정과 ctx 가 세션에 실린다', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-sess-x-'));
  const claude = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-claude-x-'));
  process.env.SAMWISE_HOME = home;
  process.env.CLAUDE_CONFIG_DIR = claude;

  const sid = 'sess-x';
  fs.mkdirSync(path.join(claude, 'sessions'), { recursive: true });
  fs.writeFileSync(
    path.join(claude, 'sessions', `${sid}.json`),
    JSON.stringify({ pid: process.pid, sessionId: sid, cwd: home, status: 'idle', updatedAt: Date.now() }),
    'utf8',
  );

  const { setPin } = await import('../src/lib/pins.mjs');
  setPin(sid, true);

  fs.mkdirSync(path.join(home, 'session-stats'), { recursive: true });
  fs.writeFileSync(
    path.join(home, 'session-stats', `${sid}.json`),
    JSON.stringify({ at: Date.now(), ctxPct: 66 }),
    'utf8',
  );

  const { readSessions } = await import('../src/lib/sessions.mjs');
  const s = readSessions().find((x) => x.sessionId === sid);
  assert.ok(s, '세션이 목록에 있어야 한다');
  assert.equal(s.pinned, true);
  assert.equal(s.ctxPct, 66);
});

test('고정도 ctx 도 없으면 false·null 이다', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-sess-y-'));
  const claude = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-claude-y-'));
  process.env.SAMWISE_HOME = home;
  process.env.CLAUDE_CONFIG_DIR = claude;

  const sid = 'sess-y';
  fs.mkdirSync(path.join(claude, 'sessions'), { recursive: true });
  fs.writeFileSync(
    path.join(claude, 'sessions', `${sid}.json`),
    JSON.stringify({ pid: process.pid, sessionId: sid, cwd: home, status: 'idle', updatedAt: Date.now() }),
    'utf8',
  );

  const { readSessions } = await import('../src/lib/sessions.mjs');
  const s = readSessions().find((x) => x.sessionId === sid);
  assert.equal(s.pinned, false);
  assert.equal(s.ctxPct, null);
});
```

기존 `test/sessions.test.mjs` 맨 위에 `fs`·`os`·`path` import 가 없으면 추가한다:

```js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
```

- [ ] **Step 2: 실패하는지 확인한다**

Run: `node --test test/sessions.test.mjs`
Expected: FAIL — `s.pinned` 가 `undefined`

- [ ] **Step 3: 구현한다**

`src/lib/sessions.mjs` 맨 위 import 에 두 줄을 더한다:

```js
import { readPins } from './pins.mjs';
import { readStats } from './stats.mjs';
```

`tailInfo` 는 이미 기록 끝을 읽고 있다. **같은 읽기에서** 마지막 사람 입력도 같이 뽑는다 —
카드가 커진 만큼(최소 높이 229px) 제목만으로는 자리가 빈다.
`tailInfo` 의 `NO_TAIL` 상수를 바꾸고:

```js
const NO_TAIL = { title: null, pendingTool: null, lastPrompt: null };
```

`tailInfo` 안에서 기록을 거슬러 올라가는 반복문이 `pendingTool` 을 뽑는 자리 옆에서,
`o.type === 'user' && !o.isMeta` 인 첫 줄의 본문을 아래처럼 함께 담는다(이미 그 분기를 지나가고 있다):

```js
      // 마지막으로 사람이 넣은 말. 도구 결과(배열 안 tool_result)는 사람이 쓴 것이 아니라 거른다.
      const c = o.message && o.message.content;
      const text = typeof c === 'string'
        ? c
        : Array.isArray(c) ? (c.find((b) => b && b.type === 'text') || {}).text : null;
      if (text) lastPrompt = String(text).replace(/\s+/g, ' ').trim().slice(0, 200);
```

`tailInfo` 가 돌려주는 객체에 `lastPrompt` 를 더한다.

`readSessions()` 안, `const titles = readTitles();` 바로 아래에 두 줄을 더한다:

```js
  const pins = readPins(); // 세션마다 다시 읽지 않는다
  const { bySession: stats } = readStats();
```

`readSessions()` 안에서 `const pendingTool = tailInfo(o.cwd, o.sessionId).pendingTool;` 줄을 바꾼다:

```js
    const tail = tailInfo(o.cwd, o.sessionId);
    const pendingTool = tail.pendingTool;
```

같은 함수의 `out.push({ ... })` 안, `updatedAt: toMs(o.updatedAt),` 바로 아래에 세 줄을 더한다:

```js
      // 사람이 찍은 중요도. 죽은 세션의 고정은 여기서 걸러지고, 파일 정리는 쓰기 때만 한다.
      pinned: pins[o.sessionId] === true,
      // statusline 이 떨군 값. 훅을 안 붙였거나 낡았으면 null 이다.
      ctxPct: (stats[o.sessionId] || {}).ctxPct ?? null,
      lastPrompt: tail.lastPrompt,
```

- [ ] **Step 4: 통과하는지 확인한다**

Run: `node --test test/sessions.test.mjs`
Expected: PASS

- [ ] **Step 5: 커밋한다**

```bash
git add src/lib/sessions.mjs test/sessions.test.mjs
```
```bash
git commit -m "feat: 세션에 고정·ctx 를 싣는다"
```

---

### Task 4: `getState()` 에 `rate` 추가

**Files:**
- Modify: `src/lib/api.mjs:100-117`
- Test: `test/api.test.mjs` (추가)

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`test/api.test.mjs` 맨 아래에 붙인다:

```js
test('상태에 5h·7d 가 실린다', () => {
  const dir = path.join(process.env.SAMWISE_HOME, 'session-stats');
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

test('statusline 훅이 없으면 rate 는 null 이다', () => {
  assert.equal(getState().rate, null);
});
```

`test/api.test.mjs` 맨 위 import 에 `fs`·`path` 가 없으면 추가한다:

```js
import fs from 'node:fs';
import path from 'node:path';
```

- [ ] **Step 2: 실패하는지 확인한다**

Run: `node --test test/api.test.mjs`
Expected: FAIL — `st.rate` 가 `undefined`

- [ ] **Step 3: 구현한다**

`src/lib/api.mjs` 맨 위 import 에 한 줄을 더한다:

```js
import { readStats } from './stats.mjs';
```

`getState()` 의 반환 객체에서 `sessions,` 바로 아래에 두 줄을 더한다:

```js
    // 5h·7d 는 계정 단위 값이라 세션마다 싣지 않는다. 훅이 없으면 null 이고 화면은 그 자리를 감춘다.
    rate: readStats().rate,
```

- [ ] **Step 4: 통과하는지 확인한다**

Run: `node --test test/api.test.mjs`
Expected: PASS

- [ ] **Step 5: 커밋한다**

```bash
git add src/lib/api.mjs test/api.test.mjs
```
```bash
git commit -m "feat: 화면 상태에 5h·7d 를 싣는다"
```

---

### Task 5: `POST /api/session-pin` 과 `/board` 주소

**Files:**
- Modify: `src/commands/serve.mjs:94-109` (`serveStatic`), `:190-201` 다음 줄에 새 경로
- Test: `test/serve.test.mjs` (추가)

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`test/serve.test.mjs` 맨 아래에 붙인다. 이 파일에 이미 서버를 띄우고 요청하는 도우미가 있으면 그것을 쓰고, 없으면 아래 그대로 쓴다:

```js
test('/board 는 보드 문서를 그대로 준다 — 시야만 다르고 문서는 하나다', async () => {
  const srv = createServer(0);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const res = await fetch(`http://127.0.0.1:${port}/board`);
  const body = await res.text();
  assert.equal(res.status, 200);
  assert.match(body, /<title>samwise<\/title>/);
  srv.close();
});

test('없는 세션은 고정할 수 없다 — 고정 파일에 쓰레기가 쌓이면 안 된다', async () => {
  const srv = createServer(0);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const res = await fetch(`http://127.0.0.1:${port}/api/session-pin`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` },
    body: JSON.stringify({ sessionId: '없는-세션', pinned: true }),
  });
  assert.equal(res.status, 404);
  srv.close();
});
```

- [ ] **Step 2: 실패하는지 확인한다**

Run: `node --test test/serve.test.mjs`
Expected: FAIL — `/board` 가 404, `/api/session-pin` 이 404 아닌 다른 응답

- [ ] **Step 3: 구현한다**

`src/commands/serve.mjs` 맨 위 import 에 한 줄을 더한다:

```js
import { setPin } from '../lib/pins.mjs';
```

`serveStatic` 의 첫 줄을 바꾼다. 지금:

```js
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\//, '');
```

바꾼 뒤:

```js
  // 세션 시야(/)와 보드 시야(/board)는 **같은 문서**다 — 주소만 달라 새로고침·북마크·창 분리가 된다.
  const rel = urlPath === '/' || urlPath === '/board' ? 'index.html' : urlPath.replace(/^\//, '');
```

`POST /api/session-title` 블록(`:190-201`) 바로 아래에 새 경로를 더한다:

```js
      if (req.method === 'POST' && p === '/api/session-pin') {
        const body = await readBody(req);
        // 살아 있는 세션에만 붙인다 — session-title 과 같은 규칙이다.
        const live = readSessions();
        const known = live.some((x) => x.sessionId === String(body.sessionId || ''));
        if (!known) return sendJson(res, 404, { ok: false, errors: ['session-not-found'] });
        // 살아 있는 목록을 같이 넘겨 죽은 세션의 고정을 이 참에 지운다(정리는 쓰기 때만).
        const r = setPin(body.sessionId, body.pinned === true, live.map((x) => x.sessionId));
        if (!r.ok) return sendJson(res, r.status, { ok: false, errors: r.errors });
        return sendJson(res, 200, okWithState());
      }
```

- [ ] **Step 4: 통과하는지 확인한다**

Run: `node --test test/serve.test.mjs`
Expected: PASS

- [ ] **Step 5: 전체 테스트를 돌린다**

Run: `npm test`
Expected: 전부 PASS

- [ ] **Step 6: 커밋한다**

```bash
git add src/commands/serve.mjs test/serve.test.mjs
```
```bash
git commit -m "feat: 세션 고정 API 와 /board 주소"
```

---

### Task 6: statusline 이 ctx·5h·7d 를 떨구게 한다

**Files:**
- Modify: `~/.claude/statusline-command.ps1` (저장소 밖 — 사용자 전역 파일)

이 파일은 저장소 밖이라 커밋 대상이 아니다. **고치기 전에 사본을 남긴다.**

- [ ] **Step 1: 사본을 남긴다**

```bash
cp ~/.claude/statusline-command.ps1 ~/.claude/statusline-command.ps1.bak-session-board
```

- [ ] **Step 2: 값을 떨구는 블록을 더한다**

`~/.claude/statusline-command.ps1` 의 `$ctx_part = Format-PctPart "ctx" $json.context_window.used_percentage` 줄 **바로 위**에 아래를 넣는다:

```powershell
# samwise 세션 화면이 쓰는 값. ctx·5h·7d 는 이 JSON 에만 있어서(세션 파일에도 대화 기록에도 없다)
# 여기서 파일로 떨궈 준다. 무슨 일이 있어도 statusline 이 멈추면 안 되므로 전부 조용히 삼킨다.
try {
    $swHome = $env:SAMWISE_HOME
    if (-not $swHome) { $swHome = Join-Path $env:USERPROFILE 'samwise' }
    $statsDir = Join-Path $swHome 'session-stats'
    $sid = [System.IO.Path]::GetFileNameWithoutExtension($json.transcript_path)
    if ($sid) {
        if (-not (Test-Path -LiteralPath $statsDir)) {
            New-Item -ItemType Directory -Path $statsDir -Force | Out-Null
        }
        $payload = [ordered]@{
            at     = [long][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            ctxPct = $json.context_window.used_percentage
            five   = @{ pct = $json.rate_limits.five_hour.used_percentage; resetsAt = $json.rate_limits.five_hour.resets_at }
            seven  = @{ pct = $json.rate_limits.seven_day.used_percentage; resetsAt = $json.rate_limits.seven_day.resets_at }
        } | ConvertTo-Json -Compress
        # samwise 가 반쯤 쓰인 파일을 읽으면 안 된다 — 임시 파일에 쓰고 갈아끼운다.
        $tmpFile = Join-Path $statsDir "$sid.tmp"
        [System.IO.File]::WriteAllText($tmpFile, $payload, (New-Object System.Text.UTF8Encoding $false))
        Move-Item -LiteralPath $tmpFile -Destination (Join-Path $statsDir "$sid.json") -Force
    }
} catch { }
```

- [ ] **Step 3: 값이 실제로 떨어지는지 확인한다**

터미널에서 아무 Claude Code 세션이나 화면을 한 번 그리게 한 뒤(엔터 한 번이면 된다):

Run: `ls ~/samwise/session-stats/ && cat ~/samwise/session-stats/*.json | head -3`
Expected: `<sessionId>.json` 파일이 생기고 `{"at":...,"ctxPct":...,"five":{...},"seven":{...}}` 가 보인다

`.tmp` 파일이 남아 있으면 안 된다:

Run: `ls ~/samwise/session-stats/*.tmp 2>/dev/null || echo "임시 파일 없음 — 정상"`
Expected: `임시 파일 없음 — 정상`

- [ ] **Step 4: statusline 이 여전히 멀쩡한지 확인한다**

터미널 아래쪽 상태줄에 `ctx NN% | 5h NN% | 7d NN%` 가 **그대로** 보이는지 눈으로 확인한다.
안 보이면 Step 1 의 사본으로 되돌린다: `cp ~/.claude/statusline-command.ps1.bak-session-board ~/.claude/statusline-command.ps1`

---

### Task 7: 두 시야 뼈대 (`index.html`)

**Files:**
- Modify: `web/index.html`

- [ ] **Step 1: 머리글에 시야 전환을 넣는다**

`<h1>samwise</h1>` 바로 아래에 넣는다:

```html
    <div class="views">
      <button data-view="sessions" class="on" title="떠 있는 세션 — 기본 화면입니다">세션</button>
      <button data-view="board" title="INBOX·항목·큐 — 던져넣은 것을 정리하는 화면입니다">보드</button>
    </div>
```

- [ ] **Step 2: 보드 쪽 구획을 한 겹으로 묶는다**

지금 `<div id="error" hidden>` 아래에 흩어져 있는 `#inbox-area` · `#board` · `#queued-area` · `#tool-area` · `#done-area` 다섯 덩어리를 통째로 `<div id="board-view" hidden>` 로 감싼다. 안의 내용은 한 글자도 바꾸지 않는다.

```html
  <div id="board-view" hidden>
    <section id="inbox-area">
      ... (지금 내용 그대로)
    </section>
    <main id="board"></main>
    <section id="queued-area" hidden> ... </section>
    <section id="tool-area" hidden> ... </section>
    <section id="done-area" hidden> ... </section>
  </div>
```

- [ ] **Step 3: 세션 시야를 넣는다**

`#board-view` 바로 아래, 지금의 `<section id="session-area" hidden>` 을 통째로 아래로 **바꿔 넣는다**:

```html
  <div id="session-view">
    <div id="hud">
      <div class="gauges" id="gauges" hidden></div>
      <div class="counts" id="session-counts"></div>
    </div>
    <div id="session-bands"></div>
    <p id="session-empty" hidden>떠 있는 세션이 없습니다.</p>
  </div>
```

- [ ] **Step 4: 화면이 뜨는지 확인한다**

Run: `node bin/samwise.mjs serve`
브라우저에서 `http://127.0.0.1:4321/` 을 연다.
Expected: 머리글에 `[세션][보드]` 가 보이고, 아래는 아직 비어 있다(Task 8 에서 채운다). 콘솔에 오류가 없어야 한다.

- [ ] **Step 5: 커밋한다**

```bash
git add web/index.html
```
```bash
git commit -m "feat: 두 시야 뼈대 — 세션이 기본, 보드는 전환"
```

---

### Task 8: 시야 전환과 세션 구역 그리기 (`app.js`)

**Files:**
- Modify: `web/app.js` — `renderSessions()` (`:574-655`) 를 갈아끼우고, `render()` (`:1481-1497`) 에 한 줄 추가

- [ ] **Step 1: 시야 상태를 넣는다**

`web/app.js` 에서 `let bucketFilter` 를 선언한 자리 근처에 더한다:

```js
// 시야 — 주소로 정한다. 새로고침·북마크·창 분리가 그대로 되게 하려는 것이다.
let view = location.pathname === '/board' ? 'board' : 'sessions';

function applyView() {
  $('#board-view').hidden = view !== 'board';
  $('#session-view').hidden = view !== 'sessions';
  document.querySelectorAll('.views button').forEach((b) => {
    b.classList.toggle('on', b.dataset.view === view);
  });
}

document.querySelectorAll('.views button').forEach((b) => {
  b.onclick = () => {
    if (view === b.dataset.view) return;
    if (!confirmLeave()) return; // 고치던 폼이 있으면 먼저 묻는다
    view = b.dataset.view;
    history.pushState(null, '', view === 'board' ? '/board' : '/');
    applyView();
    render();
  };
});
// 뒤로 가기로도 시야가 바뀌어야 한다 — 주소로 정했으니 주소가 바뀌면 따라간다.
addEventListener('popstate', () => {
  view = location.pathname === '/board' ? 'board' : 'sessions';
  applyView();
  render();
});
applyView();
```

- [ ] **Step 2: 현황판과 구역 그리기를 넣는다**

`renderSessions()` 전체(`:574-655`)를 아래로 **갈아끼운다**. `focusBtn`·`forkBtn`·제목 고치기 동작은 지금 것을 그대로 옮겨 담는다:

```js
// 5h·7d 는 계정 단위 값이라 한 줄이면 된다. 훅을 안 붙였으면 rate 가 null 이고 자리를 통째로 감춘다.
function rateLevel(p) {
  return p >= 70 ? 'hot' : p >= 50 ? 'warn' : '';
}
function untilText(resetsAt) {
  if (!resetsAt) return '';
  const left = resetsAt * 1000 - Date.now();
  if (left <= 0) return '곧 초기화';
  const m = Math.floor(left / 60000);
  if (m < 60) return `${m}분 뒤 초기화`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}시간 ${m % 60}분 뒤 초기화`;
  return `${Math.floor(h / 24)}일 ${h % 24}시간 뒤 초기화`;
}

function renderHud() {
  // 서버가 죽으면 state 가 null 로 온다 — 현황판 하나 때문에 화면 전체가 멈추면 안 된다.
  const rate = state && state.rate;
  const box = $('#gauges');
  box.hidden = !rate;
  box.innerHTML = '';
  if (rate) {
    [['5h', rate.five], ['7d', rate.seven]].forEach(([key, r]) => {
      if (!r || r.pct == null) return;
      const g = document.createElement('div');
      g.className = `gauge ${rateLevel(r.pct)}`;
      const lab = document.createElement('div');
      lab.className = 'lab';
      const k = document.createElement('span');
      k.className = 'k';
      k.textContent = key;
      const v = document.createElement('span');
      v.className = 'v';
      v.textContent = `${r.pct}%`;
      const rs = document.createElement('span');
      rs.className = 'r';
      // 값이 낡았으면 그렇다고 알린다 — statusline 은 그 세션이 화면을 다시 그릴 때만 돈다.
      rs.textContent = rate.stale ? `${ago(rate.at)} 값` : untilText(r.resetsAt);
      lab.append(k, v, rs);
      const tr = document.createElement('div');
      tr.className = 'track';
      const fi = document.createElement('div');
      fi.className = 'fill';
      fi.style.width = `${Math.min(100, r.pct)}%`;
      tr.appendChild(fi);
      g.append(lab, tr);
      box.appendChild(g);
    });
  }

  const list = (state && state.sessions) || [];
  const c = { ask: 0, busy: 0, idle: 0 };
  list.forEach((s) => c[sessionPhase(s)]++);
  const cb = $('#session-counts');
  cb.innerHTML = '';
  [['ask', '답변 대기'], ['busy', '작업 중'], ['idle', '멈춤']].forEach(([p, label]) => {
    const d = document.createElement('div');
    d.className = `cnt ${p}`;
    const b = document.createElement('b');
    b.textContent = c[p];
    const sp = document.createElement('span');
    sp.textContent = label;
    d.append(b, sp);
    cb.appendChild(d);
  });
}

function sessionCard(s) {
  const phase = sessionPhase(s);
  const li = document.createElement('li');
  li.className = `scard ${phase}${s.pinned ? ' pinned' : ''}`;

  // 고정 — 기계가 못 정하는 중요도를 사람이 찍는다.
  const pin = document.createElement('button');
  pin.className = 'pin';
  pin.textContent = s.pinned ? '★' : '☆';
  pin.title = s.pinned ? '고정을 풉니다' : '중요한 것으로 고정해 맨 위에 둡니다';
  pin.setAttribute('aria-label', s.pinned ? '고정 풀기' : '고정하기');
  pin.onclick = async () => {
    pin.disabled = true;
    apply(await api('POST', '/api/session-pin', { sessionId: s.sessionId, pinned: !s.pinned }));
  };

  const head = document.createElement('div');
  head.className = 'head';
  const badge = document.createElement('span');
  badge.className = `badge ${phase}`;
  badge.textContent = phase === 'ask' ? '답변 대기' : phase === 'busy' ? '작업 중' : '멈춤';
  if (phase === 'ask') badge.title = '세션이 질문을 띄우고 답을 기다리고 있습니다';
  const ctxn = document.createElement('span');
  ctxn.className = 'ctxn';
  ctxn.textContent = s.ctxPct == null ? 'ctx –' : `ctx ${s.ctxPct}%`;
  ctxn.title = s.ctxPct == null
    ? '문맥 사용량을 아직 못 받았습니다 — statusline 이 그 세션에서 한 번 돌아야 합니다'
    : '그 세션이 쓰고 있는 문맥의 양';
  const when = document.createElement('span');
  when.className = 'bk';
  when.textContent = ago(s.updatedAt) || '';
  when.title = '마지막으로 입력한 때';
  head.append(badge, ctxn, when);

  const ttl = document.createElement('div');
  ttl.className = 'ttl';
  if (s.titleManual) ttl.classList.add('manual');
  ttl.textContent = s.title || '(제목 없음)';
  if (!s.title) ttl.style.color = 'var(--muted)';
  ttl.title = s.titleManual
    ? '직접 정한 제목입니다. 눌러서 고치세요 (비우면 자동 제목으로 돌아갑니다)'
    : '눌러서 제목을 직접 정할 수 있습니다';
  ttl.onclick = async () => {
    const next = prompt('세션 제목 (비우면 자동 제목으로 돌아갑니다)', s.titleManual ? s.title : '');
    if (next === null) return;
    apply(await api('POST', '/api/session-title', { sessionId: s.sessionId, title: next }));
  };

  const cw = document.createElement('div');
  cw.className = 'cw';
  cw.textContent = s.cwd;

  const acts = document.createElement('div');
  acts.className = 'acts';

  const focusBtn = document.createElement('button');
  focusBtn.append(icon('front'), document.createTextNode('창 앞으로'));
  focusBtn.title = '이미 열려 있는 그 터미널 자리를 앞으로 불러옵니다';
  focusBtn.onclick = async () => {
    focusBtn.disabled = true;
    const data = await apiQuiet('POST', '/api/focus-session', { sessionId: s.sessionId });
    focusBtn.disabled = false;
    if (data && data.ok) {
      clearError();
      return;
    }
    const err = data && data.errors && data.errors[0];
    // 가려진 탭은 밖에서 못 고른다. 헛걸음으로 끝내지 말고 바로 대안을 제안한다.
    if (err === 'window-not-found' || err === 'ambiguous' || err === 'no-title') {
      clearError();
      const msg = `${ERROR_TEXT[err]}\n\n대신 사본을 새 창으로 열까요?\n(지금까지의 대화를 가져오되 원래 창과는 따로 갑니다)`;
      if (confirm(msg)) await api('POST', '/api/open-session', { sessionId: s.sessionId });
      return;
    }
    showError(data ? data.errors : ['서버에 연결하지 못했습니다']);
  };

  const forkBtn = document.createElement('button');
  forkBtn.append(icon('copy'), document.createTextNode('사본 열기'));
  forkBtn.title = '지금까지의 대화를 가져와 새 창에서 이어갑니다 (원래 창과 따로 갑니다)';
  forkBtn.onclick = async () => {
    forkBtn.disabled = true;
    await api('POST', '/api/open-session', { sessionId: s.sessionId });
    forkBtn.disabled = false;
  };

  acts.append(focusBtn, forkBtn);

  li.append(pin, head, ttl, cw);

  // 마지막으로 넣은 말. 카드가 커진 만큼 제목만으로는 자리가 비어서, 남는 자리를 이것으로 채운다.
  if (s.lastPrompt) {
    const prev = document.createElement('div');
    prev.className = 'prev';
    prev.textContent = s.lastPrompt;
    prev.title = '그 세션에 마지막으로 넣은 말';
    li.appendChild(prev);
  }

  // ctx 띠 — 카드 맨 아래. 값이 없으면 아예 안 그린다(0% 로 그리면 "안 쓰는 중"으로 읽힌다).
  li.appendChild(acts);
  if (s.ctxPct != null) {
    const bar = document.createElement('div');
    bar.className = `ctxbar ${rateLevel(s.ctxPct)}`;
    const fill = document.createElement('i');
    fill.style.width = `${Math.min(100, s.ctxPct)}%`;
    bar.appendChild(fill);
    li.appendChild(bar);
  }
  return li;
}

// 크기가 아니라 자리로 나눈다 — 크기 가중치(메이슨리)는 프로토타입에서 탈락했다
// (personal/2026-08-05-09 참고: 카드 크기가 제각각이면 정리 안 된 화면으로 읽힌다).
function renderSessions() {
  renderHud();
  const list = state.sessions || [];
  $('#session-empty').hidden = list.length > 0;

  const box = $('#session-bands');
  box.innerHTML = '';

  const byRecent = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0);
  const pinned = list.filter((s) => s.pinned).sort(byRecent);
  const rest = list.filter((s) => !s.pinned);
  const bands = [
    ['고정해 둔 것', pinned],
    ['답을 기다리는 중 — 내가 가야 하는 것', rest.filter((s) => sessionPhase(s) === 'ask').sort(byRecent)],
    ['작업 중', rest.filter((s) => sessionPhase(s) === 'busy').sort(byRecent)],
    // 멈춘 것은 오래된 순 — 방치된 것이 위로 올라와야 눈에 걸린다.
    ['멈춤 — 손이 멎은 지 오래된 것부터',
      rest.filter((s) => sessionPhase(s) === 'idle').sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0))],
  ];

  bands.forEach(([label, arr]) => {
    if (!arr.length) return; // 빈 구역은 제목째 감춘다
    const h = document.createElement('h2');
    h.textContent = `${label} (${arr.length})`;
    const ul = document.createElement('ul');
    ul.className = 'sgrid';
    arr.forEach((s) => ul.appendChild(sessionCard(s)));
    box.append(h, ul);
  });
}
```

- [ ] **Step 3: 확인한다**

Run: `node bin/samwise.mjs serve`
브라우저에서 `http://127.0.0.1:4321/` 을 연다.
Expected:
- 구역이 나뉘어 보이고, 멈춤 구역이 오래된 순이다
- ☆ 를 누르면 그 카드가 "고정해 둔 것" 으로 올라간다 (누른 뒤 5초 안에 저절로 갱신돼도 고정이 유지된다)
- `[보드]` 를 누르면 주소가 `/board` 가 되고 INBOX·항목이 보인다. 새로고침해도 보드가 유지된다
- 브라우저 뒤로 가기로 세션 시야로 돌아온다

- [ ] **Step 4: 커밋한다**

```bash
git add web/app.js
```
```bash
git commit -m "feat: 세션 시야 — 구역으로 나누고 고정을 찍는다"
```

---

### Task 9: 모양 (`app.css`)

**Files:**
- Modify: `web/app.css`

- [ ] **Step 1: 옛 세션 목록 규칙을 지운다**

`#session-list` 로 시작하는 규칙 전부(`:213-246`, `:280`, `:322` 의 `#session-list li.busy` 포함)를 지운다. `.badge` 규칙은 그대로 둔다 — 새 카드도 그것을 쓴다.

- [ ] **Step 2: 새 규칙을 파일 맨 아래에 더한다**

```css
/* ── 시야 전환 ─────────────────────────────────────────────── */
header .views { display: flex; border: 1px solid var(--line); border-radius: 9px; overflow: hidden; }
header .views button {
  font: inherit; font-size: 14px; font-weight: 700; cursor: pointer;
  background: var(--card); color: var(--muted); border: 0; padding: 6px 16px;
}
header .views button.on { background: var(--fg); color: var(--bg); }

/* ── 현황판 — 5h·7d 가 가장 먼저 읽혀야 한다 ─────────────────── */
#hud { display: flex; align-items: center; gap: 26px; flex-wrap: wrap; margin-bottom: 16px; }
#hud .gauges { display: flex; gap: 22px; }
#hud .gauge { min-width: 210px; }
#hud .gauge .lab { display: flex; align-items: baseline; gap: 8px; }
#hud .gauge .lab .k { font-size: 15px; font-weight: 800; color: var(--muted); width: 26px; }
#hud .gauge .lab .v { font-size: 27px; font-weight: 800; letter-spacing: -1.2px; line-height: 1.1; }
#hud .gauge .lab .r { font-size: 13px; color: var(--muted); margin-left: auto; }
#hud .gauge .track { height: 8px; border-radius: 99px; background: var(--line); overflow: hidden; margin-top: 3px; }
#hud .gauge .fill { height: 100%; border-radius: 99px; background: var(--ok); }
#hud .gauge.warn .fill { background: var(--p1); }
#hud .gauge.warn .lab .v { color: var(--p1); }
#hud .gauge.hot .fill { background: var(--p0); }
#hud .gauge.hot .lab .v { color: var(--p0); }
#hud .counts { display: flex; gap: 16px; margin-left: auto; }
#hud .cnt { text-align: right; }
#hud .cnt b { display: block; font-size: 25px; font-weight: 800; letter-spacing: -1.1px; line-height: 1.1; }
#hud .cnt span { font-size: 12.5px; font-weight: 700; color: var(--muted); }
#hud .cnt.ask b { color: var(--p1); }
#hud .cnt.busy b { color: var(--ok); }

/* ── 세션 구역 ─────────────────────────────────────────────── */
#session-bands h2 {
  font-size: 13px; font-weight: 800; color: var(--muted);
  letter-spacing: 0.3px; margin: 24px 0 10px;
}
#session-bands h2:first-child { margin-top: 0; }
/* 카드 최소폭 440px — 화면 배율 80% 에서 한 줄에 7장이 되는 값이다. */
.sgrid {
  list-style: none; margin: 0; padding: 0; display: grid; gap: 11px;
  grid-template-columns: repeat(auto-fill, minmax(440px, 1fr));
}
@media (max-width: 520px) { .sgrid { grid-template-columns: 1fr; } }

.scard {
  position: relative; background: var(--card); border: 1px solid var(--line);
  border-radius: 13px; padding: 13px 15px 0; min-height: 229px;
  display: flex; flex-direction: column; gap: 7px; overflow: hidden;
}
.scard .pin {
  position: absolute; top: 8px; right: 9px; z-index: 2;
  font: inherit; font-size: 15px; line-height: 1; cursor: pointer;
  background: transparent; border: 0; padding: 3px; border-radius: 6px;
  color: var(--muted); opacity: 0.45;
}
.scard .pin:hover { opacity: 1; background: var(--surface); }
.scard .pin:disabled { cursor: default; }
.scard.pinned .pin { opacity: 1; color: var(--p1); }
.scard .head { display: flex; align-items: center; gap: 8px; flex: none; }
.scard .head .bk { margin-left: auto; margin-right: 20px; font-size: 12.5px; color: var(--muted); }
.scard .ctxn { font-size: 12.5px; font-weight: 800; color: var(--muted); flex: none; }
.scard .ttl {
  font-size: 18.5px; font-weight: 700; letter-spacing: -0.35px; line-height: 1.32;
  cursor: pointer; border-radius: 6px; margin: 0 -4px; padding: 0 4px;
  overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3;
}
.scard .ttl:hover { background: var(--surface); }
.scard .ttl.manual::before { content: '✎ '; color: var(--muted); font-weight: 400; }
.scard .cw {
  font-size: 12.5px; color: var(--muted); flex: none;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.scard .prev {
  font-size: 13px; line-height: 1.45; color: var(--muted);
  border-top: 1px dashed var(--line); padding-top: 7px;
  overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3;
}
.scard .acts { display: flex; gap: 6px; margin-top: auto; padding-bottom: 14px; flex: none; }
.scard .acts button {
  flex: 1; font: inherit; font-size: 13px; font-weight: 700; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  background: var(--surface); color: var(--fg); border: 1px solid var(--line);
  border-radius: 7px; padding: 5px 6px; white-space: nowrap;
}
.scard .acts button:hover { border-color: var(--muted); }
.scard .acts button:disabled { opacity: 0.5; cursor: default; }
.scard .ctxbar { position: absolute; left: 0; right: 0; bottom: 0; height: 4px; background: var(--line); }
.scard .ctxbar i { display: block; height: 100%; background: var(--ok); }
.scard .ctxbar.warn i { background: var(--p1); }
.scard .ctxbar.hot i { background: var(--p0); }

/* 답변 대기는 면 전체를 물들인다 — 그 화면에서 눈이 먼저 가야 하는 하나. */
.scard.ask { background: var(--p1); border-color: var(--p1); color: #fff; }
.scard.ask .cw, .scard.ask .head .bk, .scard.ask .ctxn, .scard.ask .prev { color: rgb(255 255 255 / 82%); }
.scard.ask .prev { border-top-color: rgb(255 255 255 / 30%); }
.scard.ask .ttl:hover { background: rgb(255 255 255 / 14%); }
.scard.ask .pin { color: #fff; }
.scard.ask .pin:hover { background: rgb(255 255 255 / 18%); }
.scard.ask .badge { background: #fff; color: var(--p1); }
.scard.ask .acts button {
  background: rgb(255 255 255 / 16%); color: #fff; border-color: rgb(255 255 255 / 38%);
}
.scard.ask .ctxbar { background: rgb(255 255 255 / 25%); }
.scard.ask .ctxbar i { background: #fff; }

.scard.busy { border-color: var(--ok); box-shadow: 0 0 0 1px var(--ok) inset; }
.scard.pinned { border-color: var(--p1); box-shadow: 0 0 0 1px var(--p1) inset; }
/* 멈춤을 흐리게 죽이지 않는다 — 다크모드에서 글자가 묻히고,
   오래 멈춰 있는 것이 오히려 손봐야 할 것일 수 있다. 구분은 배지로만 한다. */
```

- [ ] **Step 3: 눈으로 확인한다**

Run: `node bin/samwise.mjs serve`
Expected:
- 밝은 화면·어두운 화면 모두에서 **멈춤 카드의 글자가 작업 중 카드와 같은 진하기**로 읽힌다
- 창을 좁혀도 카드가 한 줄로 접히고 가로 스크롤이 생기지 않는다
- 답변 대기가 있으면 그 카드만 주황 면이다

- [ ] **Step 4: 커밋한다**

```bash
git add web/app.css
```
```bash
git commit -m "style: 세션 카드 격자와 현황판 — 멈춤도 대비를 그대로 둔다"
```

---

### Task 10: 프로토타입 치우고 문서 고치기

**Files:**
- Delete: `web/prototype-sessions.html`, `web/proto-stats.json`, `scripts/proto-session-stats.mjs`
- Modify: `README.md`, `web/app.js` (도움말 글)

- [ ] **Step 1: 프로토타입을 지운다**

```bash
git rm --cached -f web/proto-stats.json 2>/dev/null; rm -f web/prototype-sessions.html web/proto-stats.json scripts/proto-session-stats.mjs
```

- [ ] **Step 2: 도움말 글을 고친다**

`web/app.js` 의 도움말(`#help` 가 띄우는 글)에서 "돌고 있는 세션" 을 설명하는 대목을 찾아 아래로 바꾼다:

```
세션 — 이 화면이 기본입니다. 떠 있는 세션을 구역으로 나눠 보여 줍니다:
고정해 둔 것 / 답을 기다리는 중 / 작업 중 / 멈춤(오래된 것부터).
☆ 를 누르면 그 세션이 맨 위 구역으로 올라갑니다 — 무엇이 중요한지는 사람만 알기 때문입니다.
카드의 ctx 는 그 세션이 쓰고 있는 문맥의 양이고, 위의 5h·7d 는 사용 한도입니다.
이 숫자들은 statusline 이 알려 줍니다 — 안 보이면 아직 훅을 안 붙인 것입니다.
보드 — INBOX·항목·큐를 보는 화면입니다. 머리글의 [보드] 로 넘어갑니다.
던져넣기 칸은 두 화면 모두에 늘 있습니다.
```

- [ ] **Step 3: README 를 고친다**

`README.md` 에서 웹 보드를 설명하는 절에 아래를 더한다:

```markdown
### 화면 두 개

- `/` — **세션**. 떠 있는 세션을 구역으로 나눠 보여 준다(고정 / 답변 대기 / 작업 중 / 멈춤).
  카드의 ☆ 로 중요한 것을 맨 위에 고정한다.
- `/board` — **보드**. INBOX·항목·큐·완료.

던져넣기 칸은 두 화면 모두에 있다.

### ctx·5h·7d 를 보려면

이 숫자들은 Claude Code 가 statusline 훅에 넘겨주는 값에만 있다.
`~/.claude/statusline-command.ps1` 이 `~/samwise/session-stats/<sessionId>.json` 으로 값을 떨구게 하면
보드가 그것을 읽어 보여 준다. 안 붙여도 나머지 화면은 그대로 돈다 — 그 자리만 감춘다.
```

- [ ] **Step 4: 전체 테스트를 돌린다**

Run: `npm test`
Expected: 전부 PASS

- [ ] **Step 5: 커밋한다**

```bash
git add -A
```
```bash
git commit -m "docs: 세션·보드 두 화면 설명, 프로토타입 치움"
```

---

## 마무리

- [ ] `npm test` 전부 통과
- [ ] `node bin/samwise.mjs serve` 로 띄워 세션·보드 두 화면을 눈으로 확인
- [ ] 다크모드에서 멈춤 카드 글자가 묻히지 않는지 확인
- [ ] statusline 이 여전히 멀쩡한지 확인 (Task 6 Step 4)
- [ ] MR 만들기 **직전에** `/dual-review mr main` 을 돌린다 — 검증된 CRITICAL·HIGH 가 있으면 고치고 다시 돌린다

## 범위

**하는 것:** 세션 시야 신설, 구역 나누기, 고정, ctx·5h·7d 표시, statusline 훅 연결

**하지 않는 것:**
- 별도 앱·별도 서버로 분리 — 세션 정보 출처를 두 벌로 관리하게 된다
- 크기 가중치(메이슨리) — `personal/2026-08-05-09` 에서 탈락 판정
- 자동 중요도 판정 — 중요도는 사람이 ☆ 로만 정한다

## 주의

작업 폴더에 **이 계획과 무관한 미커밋 변경**이 있다(`web/app.js`·`app.css`·`index.html` 의 세션 알림 기능).
Task 7~9 가 같은 파일을 건드리므로, 커밋할 때 `git add -A` 대신 **바뀐 줄을 확인하고 파일 단위로** 담는다.
알림 기능 코드(`noteSessionPhases`·`showToast`·`#notify`)는 건드리지 않는다.
