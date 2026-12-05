# samwise 로컬 웹 보드 (samwise serve) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** samwise 항목을 브라우저 보드에서 보고 고칠 수 있게 하는 로컬 전용 `samwise serve` 를 만든다.

**Architecture:** 분류 규칙을 `classify.mjs` 로 떼어내 CLI 와 웹이 같은 규칙을 쓰게 하고, HTTP 를 모르는 순수 함수 계층 `api.mjs` 에 읽기/변경을 모은다. `serve.mjs` 는 라우팅과 정적 서빙만 담고 `127.0.0.1` 에만 바인딩한다. 프런트는 빌드 없는 HTML/CSS/JS 세 파일.

**Tech Stack:** Node 내장 `http`·`fs`, 기존 의존성 `yaml` (새 의존성 추가 없음), 테스트는 `node --test`.

**설계 문서:** `docs/superpowers/specs/2026-08-04-samwise-web-viewer-design.md`

---

## File Structure

| 파일 | 책임 |
|---|---|
| `src/lib/classify.mjs` | 신규 — 항목을 섹션으로 나누는 규칙만 |
| `src/commands/summary.mjs` | 수정 — 분류를 위 모듈에 위임, 문자열 만들기만 담당 |
| `src/lib/store.mjs` | 수정 — `removeInboxLine()` 추가 |
| `src/lib/api.mjs` | 신규 — 읽기/변경 순수 함수. HTTP 를 모른다 |
| `src/commands/serve.mjs` | 신규 — HTTP 라우팅·정적 서빙·포트 처리만 |
| `bin/samwise.mjs` | 수정 — `serve` 분기 |
| `web/index.html`, `web/app.css`, `web/app.js` | 신규 — 화면 |
| `test/classify.test.mjs`, `test/api.test.mjs` | 신규 — 분류 규칙과 데이터 계층 |

---

## Task 1: 분류 규칙 추출

지금 `summary.mjs` 는 분류와 문자열 만들기가 한 함수에 섞여 있다. 분류만 떼어내 웹과 CLI 가 같은 규칙을 쓰게 한다. 동작은 바뀌지 않아야 한다 — 기존 `test/summary.test.mjs` 가 그대로 통과해야 한다.

**Files:**
- Create: `src/lib/classify.mjs`
- Create: `test/classify.test.mjs`
- Modify: `src/commands/summary.mjs`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`test/classify.test.mjs` 를 만든다:

```js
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
  assert.deepEqual(s, { overdue: [], dueSoon: [], focus: [], stale: [], queued: [] });
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `cd /c/Projects/samwise-tool && node --test test/classify.test.mjs`
Expected: FAIL — `Cannot find module '.../src/lib/classify.mjs'`

- [ ] **Step 3: `classify.mjs` 를 만든다**

값은 지금 `summary.mjs` 에 있는 것을 그대로 옮긴다.

```js
// src/lib/classify.mjs
export const STALE_DAYS = 14;
export const SOON_DAYS = 3;

const RANK = { p0: 0, p1: 1, p2: 2, p3: 3 };

function days(a, b) {
  return Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
}

export function byPriority(a, b) {
  return (RANK[a.priority] ?? 9) - (RANK[b.priority] ?? 9);
}

export function classifyItems(items, today) {
  const open = items.filter((i) => i.status === 'open');
  const overdue = open.filter((i) => i.due && i.due < today).sort(byPriority);
  const dueSoon = open
    .filter((i) => i.due && i.due >= today && days(i.due, today) <= SOON_DAYS)
    .sort(byPriority);
  const shown = new Set([...overdue, ...dueSoon]);
  const focus = open
    .filter((i) => (i.priority === 'p0' || i.priority === 'p1') && !shown.has(i))
    .sort(byPriority);
  const stale = open.filter((i) => !i.due && days(today, i.created) >= STALE_DAYS);
  const queued = items.filter((i) => i.queued && i.status !== 'done');
  return { overdue, dueSoon, focus, stale, queued };
}
```

- [ ] **Step 4: 테스트 통과를 확인한다**

Run: `cd /c/Projects/samwise-tool && node --test test/classify.test.mjs`
Expected: PASS — 7 tests

- [ ] **Step 5: `summary.mjs` 가 이 모듈을 쓰게 바꾼다**

파일 전체를 아래로 교체한다:

```js
// src/commands/summary.mjs
import { readAllItems } from '../lib/store.mjs';
import { today as localToday } from '../lib/config.mjs';
import { classifyItems } from '../lib/classify.mjs';

function line(i) {
  const pr = i.priority ?? '--';
  const due = i.due ? ` (~${i.due})` : '';
  return `  - [${pr}] ${i.title}${due}  ·${i.slug}`;
}

export function buildSummary(items, today) {
  const { overdue, dueSoon, focus, stale, queued } = classifyItems(items, today);

  const out = [`# Samwise — ${today}`];
  if (overdue.length) out.push('\n## 기한 지남', ...overdue.map(line));
  if (dueSoon.length) out.push('\n## 곧 기한', ...dueSoon.map(line));
  if (focus.length) out.push('\n## 오늘 우선 (p0·p1)', ...focus.map(line));
  if (stale.length) out.push('\n## 2주+ 방치 — 정리 필요 (done/someday/폐기?)', ...stale.map(line));
  if (queued.length) out.push('\n## 큐 대기', ...queued.map((i) => `  - ${i.queued}: ${i.title}  ·${i.slug}`));
  if (out.length === 1) out.push('\n비어 있음. 던질 게 있으면 `samwise add "..."`.');
  return out.join('\n');
}

export function runSummary() {
  try {
    console.log(buildSummary(readAllItems(), localToday()));
    return 0;
  } catch (e) {
    console.error(`samwise: 요약 생성 실패 — ${e.message} (samwise lint 로 확인)`);
    return 1;
  }
}
```

- [ ] **Step 6: 기존 테스트가 전부 통과하는지 확인한다**

Run: `cd /c/Projects/samwise-tool && npm test`
Expected: PASS — 기존 `test/summary.test.mjs` 8개 포함 전부 통과. 하나라도 깨지면 분류 규칙을 옮기는 과정에서 값이 바뀐 것이므로 되돌려 확인한다.

- [ ] **Step 7: 커밋**

```bash
git add src/lib/classify.mjs src/commands/summary.mjs test/classify.test.mjs
git commit -m "refactor: 섹션 분류 규칙을 classify.mjs 로 분리"
```

---

## Task 2: inbox 줄 삭제 함수

웹에서 inbox 줄을 항목으로 승격할 때, 그 줄을 `inbox.md` 에서 뺀다. triage 스냅샷(`inbox.triage`) 은 건드리지 않는다 — 스냅샷이 살아 있을 때의 승격은 Task 4 에서 아예 막는다.

**Files:**
- Modify: `src/lib/store.mjs`
- Modify: `test/store.test.mjs`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`test/store.test.mjs` 의 import 줄에 `removeInboxLine` 을 넣는다:

```js
import { readRegistry, writeRegistry, readAllItems, appendInbox, readInbox, clearInbox, beginTriageSnapshot, resolveTriageLine, endTriageSnapshot, removeInboxLine } from '../src/lib/store.mjs';
```

파일 맨 아래에 테스트를 덧붙인다:

```js
test('removeInboxLine 은 그 줄만 지운다', () => {
  appendInbox('A');
  appendInbox('B');
  const lines = readInbox();
  assert.equal(removeInboxLine(lines.find((l) => /A$/.test(l))), true);
  const left = readInbox();
  assert.equal(left.length, 1);
  assert.ok(/B$/.test(left[0]));
});

test('removeInboxLine 은 없는 줄이면 false 이고 아무것도 안 지운다', () => {
  appendInbox('A');
  assert.equal(removeInboxLine('- [2026-01-01 00:00] 없는줄'), false);
  assert.equal(readInbox().length, 1);
});

test('removeInboxLine 은 inbox 가 없으면 false', () => {
  assert.equal(removeInboxLine('아무거나'), false);
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `cd /c/Projects/samwise-tool && node --test test/store.test.mjs`
Expected: FAIL — `removeInboxLine is not a function`

- [ ] **Step 3: 구현한다**

`src/lib/store.mjs` 의 `clearInbox()` 함수 바로 아래에 넣는다:

```js
// 웹에서 승격 처리한 inbox 줄을 제거한다. triage 스냅샷(inbox.triage)은 건드리지 않는다.
export function removeInboxLine(line) {
  const p = inboxPath();
  if (!fs.existsSync(p)) return false;
  const lines = readInbox();
  const idx = lines.indexOf(line);
  if (idx === -1) return false;
  lines.splice(idx, 1);
  fs.writeFileSync(p, lines.length ? lines.join('\n') + '\n' : '', 'utf8');
  return true;
}
```

- [ ] **Step 4: 통과를 확인한다**

Run: `cd /c/Projects/samwise-tool && node --test test/store.test.mjs`
Expected: PASS

- [ ] **Step 5: 커밋**

```bash
git add src/lib/store.mjs test/store.test.mjs
git commit -m "feat: inbox 특정 줄 삭제 함수 추가"
```

---

## Task 3: 데이터 계층 — 상태 읽기

**Files:**
- Create: `src/lib/api.mjs`
- Create: `test/api.test.mjs`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```js
// test/api.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeRegistry, appendInbox, beginTriageSnapshot } from '../src/lib/store.mjs';
import { getState, currentRev } from '../src/lib/api.mjs';

let home;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-api-'));
  process.env.SAMWISE_HOME = home;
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
```

- [ ] **Step 2: 실패를 확인한다**

Run: `cd /c/Projects/samwise-tool && node --test test/api.test.mjs`
Expected: FAIL — `Cannot find module '.../src/lib/api.mjs'`

- [ ] **Step 3: `api.mjs` 를 만든다**

```js
// src/lib/api.mjs
import fs from 'node:fs';
import { readRegistry, writeRegistry, readAllItems, readInbox, appendInbox, removeInboxLine } from './store.mjs';
import { registryPath, inboxPath, inboxTriagePath, today as localToday, BUCKETS } from './config.mjs';
import { classifyItems } from './classify.mjs';
import { validateItem } from './schema.mjs';
import { runItemAdd } from '../commands/item.mjs';

// 화면에서 고칠 수 있는 필드. bucket·slug·type·created 는 여기 없다(설계 §9).
export const PATCHABLE = ['title', 'status', 'priority', 'due', 'tags'];

function mtime(p) {
  try {
    return String(fs.statSync(p).mtimeMs);
  } catch {
    return '0';
  }
}

// 파일별 mtime 묶음. 변경 요청은 자기가 건드리는 파일의 값만 비교한다.
export function currentRev() {
  return {
    personal: mtime(registryPath('personal')),
    work: mtime(registryPath('work')),
    inbox: mtime(inboxPath()),
  };
}

export function triageActive() {
  return fs.existsSync(inboxTriagePath());
}

export function getState(today = localToday()) {
  const items = readAllItems();
  return {
    today,
    items,
    sections: classifyItems(items, today),
    inbox: readInbox(),
    triageActive: triageActive(),
    rev: currentRev(),
  };
}

// rev 가 없거나 하나라도 어긋나면 true. 없는 rev 는 불일치로 본다(덮어쓰기보다 거절이 낫다).
function isStale(rev, keys) {
  if (!rev) return true;
  const now = currentRev();
  return keys.some((k) => rev[k] !== now[k]);
}
```

- [ ] **Step 4: 통과를 확인한다**

Run: `cd /c/Projects/samwise-tool && node --test test/api.test.mjs`
Expected: PASS — 3 tests

- [ ] **Step 5: 커밋**

```bash
git add src/lib/api.mjs test/api.test.mjs
git commit -m "feat: 웹 데이터 계층 - 상태 읽기와 rev"
```

---

## Task 4: 데이터 계층 — 변경

**Files:**
- Modify: `src/lib/api.mjs`
- Modify: `test/api.test.mjs`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`test/api.test.mjs` 의 import 를 바꾸고:

```js
import { getState, currentRev, patchItem, createItem, appendToInbox } from '../src/lib/api.mjs';
```

파일 맨 아래에 덧붙인다:

```js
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
  const line = getState('2026-07-15').inbox[0];
  const res = createItem({ title: '승격', type: 'idea', bucket: 'personal' }, { fromInbox: line }, currentRev());
  assert.equal(res.ok, true);
  assert.equal(res.inboxLineRemoved, true);
  assert.equal(res.state.inbox.length, 0);
});

test('createItem 은 triage 중이면 승격을 막는다', () => {
  appendInbox('던진 것');
  const line = getState('2026-07-15').inbox[0];
  beginTriageSnapshot();
  const res = createItem({ title: '승격', type: 'idea', bucket: 'personal' }, { fromInbox: line }, currentRev());
  assert.equal(res.ok, false);
  assert.equal(res.status, 409);
  assert.ok(res.errors.includes('triage-active'));
  assert.equal(getState('2026-07-15').items.length, 0);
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
  assert.match(res.state.inbox[0], /triage 중에 던진 것$/);
});

test('appendToInbox 는 빈 텍스트를 거절한다', () => {
  const res = appendToInbox('   ');
  assert.equal(res.ok, false);
  assert.equal(res.status, 400);
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `cd /c/Projects/samwise-tool && node --test test/api.test.mjs`
Expected: FAIL — `patchItem is not a function`

- [ ] **Step 3: 구현한다**

`src/lib/api.mjs` 의 `isStale()` 아래에 이어 붙인다:

```js
export function patchItem(bucket, slug, patch, rev) {
  if (!BUCKETS.includes(bucket)) {
    return { ok: false, status: 400, errors: [`bucket:${bucket}`] };
  }
  const unknown = Object.keys(patch || {}).filter((k) => !PATCHABLE.includes(k));
  if (unknown.length) {
    return { ok: false, status: 400, errors: unknown.map((k) => `unknown-field:${k}`) };
  }
  if (isStale(rev, [bucket])) {
    return { ok: false, status: 409, errors: ['stale-rev'] };
  }

  const items = readRegistry(bucket);
  const idx = items.findIndex((i) => i.slug === slug);
  if (idx === -1) return { ok: false, status: 404, errors: ['not-found'] };

  const next = { ...items[idx], ...patch };
  const errors = validateItem(next);
  if (errors.length) return { ok: false, status: 400, errors };

  const updated = [...items];
  updated[idx] = next;
  writeRegistry(bucket, updated);
  return { ok: true, state: getState() };
}

export function createItem(fields = {}, opts = {}, rev) {
  const bucket = fields.bucket || 'personal';
  if (!BUCKETS.includes(bucket)) {
    return { ok: false, status: 400, errors: [`bucket:${bucket}`] };
  }
  const fromInbox = opts.fromInbox;

  // 승격은 스냅샷에서 줄을 빼는 동작이라 triage 와 부딪힌다. 던져넣기는 막지 않는다.
  if (fromInbox && triageActive()) {
    return { ok: false, status: 409, errors: ['triage-active'] };
  }
  if (isStale(rev, fromInbox ? [bucket, 'inbox'] : [bucket])) {
    return { ok: false, status: 409, errors: ['stale-rev'] };
  }

  const res = runItemAdd({ ...fields, bucket });
  if (res.code !== 0) return { ok: false, status: 400, errors: res.errors };

  // 줄이 이미 사라졌어도 항목 추가는 이미 성공했다 — 실패로 뒤집지 않고 결과만 알린다.
  const inboxLineRemoved = fromInbox ? removeInboxLine(fromInbox) : false;
  return { ok: true, slug: res.slug, inboxLineRemoved, state: getState() };
}

export function appendToInbox(text) {
  const t = String(text ?? '').trim();
  if (!t) return { ok: false, status: 400, errors: ['empty'] };
  appendInbox(t);
  return { ok: true, state: getState() };
}
```

- [ ] **Step 4: 통과를 확인한다**

Run: `cd /c/Projects/samwise-tool && node --test test/api.test.mjs`
Expected: PASS — 15 tests

- [ ] **Step 5: 전체 테스트를 돌린다**

Run: `cd /c/Projects/samwise-tool && npm test`
Expected: PASS — 전부 통과

- [ ] **Step 6: 커밋**

```bash
git add src/lib/api.mjs test/api.test.mjs
git commit -m "feat: 웹 데이터 계층 - 항목 변경·생성·던져넣기"
```

---

## Task 5: HTTP 계층

라우팅·정적 서빙·포트 처리만 담는다. 업무 규칙은 전부 `api.mjs` 에 있다.

**Files:**
- Create: `src/commands/serve.mjs`
- Modify: `bin/samwise.mjs`

- [ ] **Step 1: `serve.mjs` 를 만든다**

```js
// src/commands/serve.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getState, patchItem, createItem, appendToInbox } from '../lib/api.mjs';

const WEB_DIR = fileURLToPath(new URL('../../web/', import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function reply(res, result) {
  if (result.ok) return sendJson(res, 200, result);
  return sendJson(res, result.status, { ok: false, errors: result.errors });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 1_000_000) {
        req.destroy();
        reject(new Error('body-too-large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('bad-json'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(res, urlPath) {
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\//, '');
  const full = path.join(WEB_DIR, rel);
  if (!full.startsWith(WEB_DIR) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(full)] || 'application/octet-stream' });
  res.end(fs.readFileSync(full));
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    try {
      if (req.method === 'GET' && p === '/api/state') {
        return sendJson(res, 200, { ok: true, state: getState() });
      }
      if (req.method === 'PATCH' && p.startsWith('/api/item/')) {
        const parts = p.split('/');
        const bucket = parts[3] || '';
        const slug = decodeURIComponent(parts[4] || '');
        const body = await readBody(req);
        return reply(res, patchItem(bucket, slug, body.patch || {}, body.rev));
      }
      if (req.method === 'POST' && p === '/api/item') {
        const body = await readBody(req);
        return reply(res, createItem(body.fields || {}, { fromInbox: body.fromInbox }, body.rev));
      }
      if (req.method === 'POST' && p === '/api/inbox') {
        const body = await readBody(req);
        return reply(res, appendToInbox(body.text));
      }
      if (req.method === 'GET') return serveStatic(res, p);
      sendJson(res, 405, { ok: false, errors: ['method-not-allowed'] });
    } catch (e) {
      sendJson(res, 400, { ok: false, errors: [e.message] });
    }
  });
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // 브라우저를 못 열어도 서버는 계속 돈다 — 주소는 이미 콘솔에 찍혔다.
  }
}

export function runServe(opts = {}) {
  const port = Number(opts.port) || 4321;
  const server = createServer();
  server.on('error', (e) => {
    console.error(
      e.code === 'EADDRINUSE'
        ? `samwise: 포트 ${port} 가 이미 사용 중입니다 — samwise serve --port <다른 포트>`
        : `samwise: 서버 오류 — ${e.message}`
    );
    process.exit(1);
  });
  // 로컬 전용. 호스트를 인자로 받지 않는다 — 실수로 0.0.0.0 이 되는 길을 없앤다.
  server.listen(port, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${port}/`;
    console.log(`samwise serve — ${url}  (Ctrl+C 로 종료)`);
    if (opts.open) openBrowser(url);
  });
  return server;
}
```

- [ ] **Step 2: `bin/samwise.mjs` 에 분기를 넣는다**

`runLint` import 줄 아래에 추가한다:

```js
import { runServe } from '../src/commands/serve.mjs';
```

`case 'lint':` 블록 **위에** 넣는다:

```js
  case 'serve': {
    const f = parseFlags([sub, ...rest].filter((x) => x !== undefined));
    runServe({ port: f.port, open: f.open === 'true' });
    code = null; // 서버는 계속 돈다 — 아래 process.exit 를 건너뛴다
    break;
  }
```

파일 마지막 줄을 바꾼다:

```js
if (code !== null) process.exit(code);
```

- [ ] **Step 3: 서버가 뜨는지 확인한다**

Run: `cd /c/Projects/samwise-tool && node bin/samwise.mjs serve --port 4399 &` 로 띄운 뒤
`curl -s http://127.0.0.1:4399/api/state`

Expected: `{"ok":true,"state":{...}}` JSON 이 나온다. 확인 후 프로세스를 종료한다.

- [ ] **Step 4: 외부에서 안 열리는지 확인한다**

Run: `curl -s -m 3 http://$(hostname -I 2>/dev/null | awk '{print $1}'):4399/api/state ; echo "exit=$?"`
(Windows 에서는 `curl -s -m 3 http://<본인 IP>:4399/api/state`)
Expected: 연결 실패. `127.0.0.1` 바인딩이 제대로 걸렸다는 뜻이다.

- [ ] **Step 5: 전체 테스트를 돌린다**

Run: `cd /c/Projects/samwise-tool && npm test`
Expected: PASS

- [ ] **Step 6: 커밋**

```bash
git add src/commands/serve.mjs bin/samwise.mjs
git commit -m "feat: samwise serve - 로컬 전용 HTTP 계층"
```

---

## Task 6: 화면 뼈대와 스타일

**Files:**
- Create: `web/index.html`
- Create: `web/app.css`

- [ ] **Step 1: `web/index.html` 을 만든다**

```html
<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>samwise</title>
  <link rel="stylesheet" href="/app.css">
</head>
<body>
  <header>
    <h1>samwise</h1>
    <div class="filters">
      <button data-bucket="all" class="on">전체</button>
      <button data-bucket="work">work</button>
      <button data-bucket="personal">personal</button>
    </div>
    <form id="capture">
      <input id="capture-text" type="text" placeholder="던져넣기 — 대충 적어도 됩니다" autocomplete="off">
      <button type="submit">추가</button>
    </form>
    <button id="reload" title="파일에서 다시 읽기">새로고침</button>
  </header>

  <div id="error" hidden></div>
  <div id="triage-banner" hidden>터미널에서 <code>/samwise triage</code> 가 진행 중입니다 — 승격은 끝난 뒤에 하세요.</div>

  <section id="inbox-area">
    <h2>INBOX <span id="inbox-count"></span></h2>
    <ul id="inbox-list"></ul>
    <div id="promote" hidden></div>
  </section>

  <main id="board"></main>

  <section id="queued-area" hidden>
    <h2>큐 대기</h2>
    <ul id="queued-list"></ul>
  </section>

  <aside id="panel">카드를 고르면 여기서 고칠 수 있습니다.</aside>

  <script src="/app.js"></script>
</body>
</html>
```

- [ ] **Step 2: `web/app.css` 를 만든다**

```css
:root {
  --bg: #f7f7f8;
  --fg: #1b1b1d;
  --muted: #6b6b73;
  --line: #dcdce2;
  --card: #fff;
  --p0: #c0392b;
  --p1: #d97706;
  --p2: #2563eb;
  --p3: #6b7280;
  --danger: #c0392b;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #17171a; --fg: #e9e9ec; --muted: #9a9aa4; --line: #33333a; --card: #212127;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0; padding: 16px 16px 48px;
  font: 14px/1.5 "Malgun Gothic", system-ui, sans-serif;
  background: var(--bg); color: var(--fg);
}
h1 { font-size: 18px; margin: 0 12px 0 0; }
h2 { font-size: 14px; margin: 0 0 8px; color: var(--muted); }

header { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.filters button, header button { border: 1px solid var(--line); background: var(--card); color: var(--fg);
  padding: 5px 10px; border-radius: 6px; cursor: pointer; }
.filters button.on { background: var(--fg); color: var(--bg); border-color: var(--fg); }
#capture { display: flex; gap: 6px; flex: 1; min-width: 260px; }
#capture input { flex: 1; padding: 6px 10px; border: 1px solid var(--line); border-radius: 6px;
  background: var(--card); color: var(--fg); }

#error { background: var(--danger); color: #fff; padding: 8px 12px; border-radius: 6px; margin-bottom: 10px; }
#triage-banner { background: #fde68a; color: #4a3600; padding: 8px 12px; border-radius: 6px; margin-bottom: 10px; }

#inbox-area { margin-bottom: 16px; }
#inbox-list { list-style: none; margin: 0; padding: 0; }
#inbox-list li { background: var(--card); border: 1px solid var(--line); border-radius: 6px;
  padding: 8px 10px; margin-bottom: 6px; cursor: pointer; }
#inbox-list li:hover { border-color: var(--muted); }

#board { display: grid; grid-template-columns: repeat(4, minmax(180px, 1fr)); gap: 10px; }
@media (max-width: 900px) { #board { grid-template-columns: 1fr 1fr; } }
.col { background: transparent; }
.col > h3 { font-size: 13px; margin: 0 0 8px; color: var(--muted); }
.col.overdue > h3 { color: var(--p0); }

.card { background: var(--card); border: 1px solid var(--line); border-left-width: 3px;
  border-radius: 6px; padding: 8px 10px; margin-bottom: 8px; cursor: pointer; }
.card.sel { border-color: var(--fg); }
.card .row { display: flex; gap: 6px; align-items: center; margin-bottom: 4px; }
.card .title { word-break: break-word; }
.card .meta { color: var(--muted); font-size: 12px; margin-top: 4px; }
.pr { font-size: 11px; font-weight: 700; }
.pr-p0 { color: var(--p0); } .pr-p1 { color: var(--p1); }
.pr-p2 { color: var(--p2); } .pr-p3, .pr-none { color: var(--p3); }
.bk { font-size: 11px; color: var(--muted); border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; }

#queued-area { margin-top: 16px; }
#queued-list { list-style: none; margin: 0; padding: 0; color: var(--muted); }

#panel { position: fixed; right: 0; top: 0; width: 320px; height: 100%; overflow: auto;
  background: var(--card); border-left: 1px solid var(--line); padding: 16px; }
body { padding-right: 352px; }
@media (max-width: 1100px) { #panel { position: static; width: auto; height: auto; border-left: 0;
  border-top: 1px solid var(--line); margin-top: 16px; } body { padding-right: 16px; } }
.form label { display: block; margin-bottom: 10px; font-size: 12px; color: var(--muted); }
.form input, .form select, .form textarea { width: 100%; padding: 6px 8px; margin-top: 4px;
  border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--fg);
  font: inherit; }
.form .row { display: flex; gap: 6px; }
.form button { flex: 1; padding: 7px; border: 1px solid var(--line); border-radius: 6px;
  background: var(--bg); color: var(--fg); cursor: pointer; }
.slugline { margin-top: 10px; font-size: 11px; color: var(--muted); word-break: break-all; }
```

- [ ] **Step 3: 커밋**

```bash
git add web/index.html web/app.css
git commit -m "feat: 웹 보드 화면 뼈대와 스타일"
```

---

## Task 7: 화면 동작

**Files:**
- Create: `web/app.js`

- [ ] **Step 1: `web/app.js` 를 만든다**

```js
// web/app.js
const $ = (sel) => document.querySelector(sel);

let state = null;
let bucketFilter = 'all';
let selected = null;   // { bucket, slug }
let promoting = null;  // inbox 원문 줄

const ERROR_TEXT = {
  'stale-rev': '터미널에서 파일이 바뀌었습니다 — 새로고침한 뒤 다시 하세요.',
  'triage-active': 'triage 진행 중입니다 — 터미널에서 끝낸 뒤 다시 하세요.',
  'not-found': '항목을 찾을 수 없습니다.',
  empty: '내용이 비어 있습니다.',
};

function showError(errors) {
  const el = $('#error');
  el.textContent = (errors || ['알 수 없는 오류']).map((e) => ERROR_TEXT[e] || e).join(' / ');
  el.hidden = false;
}
function clearError() {
  const el = $('#error');
  el.hidden = true;
  el.textContent = '';
}

async function api(method, url, body) {
  let data;
  try {
    const res = await fetch(url, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    data = await res.json();
  } catch {
    showError(['서버에 연결하지 못했습니다']);
    return null;
  }
  if (!data.ok) {
    showError(data.errors);
    return null;
  }
  clearError();
  return data;
}

function apply(data) {
  if (!data) return;
  state = data.state;
  render();
}

async function load() {
  apply(await api('GET', '/api/state'));
}

function visible(list) {
  return bucketFilter === 'all' ? list : list.filter((i) => i.bucket === bucketFilter);
}

function makeCard(i) {
  const el = document.createElement('div');
  el.className = 'card';
  if (selected && selected.bucket === i.bucket && selected.slug === i.slug) el.classList.add('sel');

  const row = document.createElement('div');
  row.className = 'row';
  const pr = document.createElement('span');
  pr.className = `pr pr-${i.priority || 'none'}`;
  pr.textContent = i.priority || '--';
  const bk = document.createElement('span');
  bk.className = 'bk';
  bk.textContent = i.bucket;
  row.append(pr, bk);

  const title = document.createElement('div');
  title.className = 'title';
  title.textContent = i.title;

  const meta = document.createElement('div');
  meta.className = 'meta';
  const bits = [];
  if (i.due) bits.push(`~${i.due}`);
  if (i.tags && i.tags.length) bits.push(i.tags.map((t) => `#${t}`).join(' '));
  meta.textContent = bits.join('   ');

  el.append(row, title, meta);
  el.onclick = () => {
    selected = { bucket: i.bucket, slug: i.slug };
    promoting = null;
    render();
  };
  return el;
}

function makeColumn(key, label, items) {
  const col = document.createElement('div');
  col.className = `col ${key}`;
  const h = document.createElement('h3');
  h.textContent = `${label} (${items.length})`;
  col.appendChild(h);
  items.forEach((i) => col.appendChild(makeCard(i)));
  return col;
}

function renderBoard() {
  const board = $('#board');
  board.innerHTML = '';
  const s = state.sections;
  board.append(
    makeColumn('overdue', '기한 지남', visible(s.overdue)),
    makeColumn('duesoon', '곧 기한', visible(s.dueSoon)),
    makeColumn('focus', '오늘 우선', visible(s.focus)),
    makeColumn('stale', '2주+ 방치', visible(s.stale))
  );
}

function renderQueued() {
  const items = visible(state.sections.queued);
  $('#queued-area').hidden = items.length === 0;
  const ul = $('#queued-list');
  ul.innerHTML = '';
  items.forEach((i) => {
    const li = document.createElement('li');
    li.textContent = `${i.queued} · ${i.title}`;
    ul.appendChild(li);
  });
}

function renderInbox() {
  $('#inbox-count').textContent = `(${state.inbox.length})`;
  $('#triage-banner').hidden = !state.triageActive;

  const ul = $('#inbox-list');
  ul.innerHTML = '';
  state.inbox.forEach((line) => {
    const li = document.createElement('li');
    li.textContent = line;
    li.onclick = () => {
      promoting = promoting === line ? null : line;
      selected = null;
      render();
    };
    ul.appendChild(li);
  });
  renderPromote();
}

function renderPromote() {
  const box = $('#promote');
  box.innerHTML = '';
  box.hidden = !promoting;
  if (!promoting) return;

  const form = document.createElement('div');
  form.className = 'form';
  form.innerHTML = `
    <label>제목<textarea id="p-title" rows="2"></textarea></label>
    <label>종류<select id="p-type"><option value="task">task</option><option value="idea">idea</option></select></label>
    <label>버킷<select id="p-bucket"><option value="work">work</option><option value="personal">personal</option></select></label>
    <label>우선순위<select id="p-priority">
      <option value="">(없음)</option><option value="p0">p0</option><option value="p1">p1</option>
      <option value="p2" selected>p2</option><option value="p3">p3</option></select></label>
    <label>기한<input id="p-due" type="date"></label>
    <label>태그(쉼표)<input id="p-tags" type="text"></label>
    <div class="row"><button id="p-save">항목으로 올리기</button><button id="p-cancel">취소</button></div>`;
  box.appendChild(form);

  // 원문에서 "- [시각] " 을 떼고 제목 후보로 채운다. 나머지는 사람이 고친다.
  $('#p-title').value = promoting.replace(/^-\s*\[[^\]]*\]\s*/, '');
  $('#p-save').disabled = state.triageActive;

  $('#p-save').onclick = async () => {
    const fields = {
      title: $('#p-title').value.trim(),
      type: $('#p-type').value,
      bucket: $('#p-bucket').value,
      priority: $('#p-priority').value || null,
      due: $('#p-due').value || null,
      tags: splitTags($('#p-tags').value),
    };
    const data = await api('POST', '/api/item', { fields, fromInbox: promoting, rev: state.rev });
    if (data) {
      promoting = null;
      apply(data);
    }
  };
  $('#p-cancel').onclick = () => {
    promoting = null;
    render();
  };
}

function splitTags(raw) {
  return raw.split(',').map((t) => t.trim()).filter(Boolean);
}

function renderPanel() {
  const panel = $('#panel');
  panel.innerHTML = '';
  const item = selected && state.items.find((i) => i.bucket === selected.bucket && i.slug === selected.slug);
  if (!item) {
    selected = null;
    panel.textContent = '카드를 고르면 여기서 고칠 수 있습니다.';
    return;
  }

  const form = document.createElement('div');
  form.className = 'form';
  form.innerHTML = `
    <label>제목<textarea id="f-title" rows="4"></textarea></label>
    <label>상태<select id="f-status">
      <option value="open">open</option><option value="done">done</option><option value="someday">someday</option>
    </select></label>
    <label>우선순위<select id="f-priority">
      <option value="">(없음)</option><option value="p0">p0</option><option value="p1">p1</option>
      <option value="p2">p2</option><option value="p3">p3</option></select></label>
    <label>기한<input id="f-due" type="date"></label>
    <label>태그(쉼표)<input id="f-tags" type="text"></label>
    <div class="row"><button id="f-save">저장</button><button id="f-done">완료 처리</button></div>
    <div class="slugline"></div>`;
  panel.appendChild(form);

  $('#f-title').value = item.title;
  $('#f-status').value = item.status;
  $('#f-priority').value = item.priority || '';
  $('#f-due').value = item.due || '';
  $('#f-tags').value = (item.tags || []).join(', ');
  form.querySelector('.slugline').textContent =
    `${item.bucket} · ${item.slug} · ${item.type} · 생성 ${item.created}`;

  $('#f-save').onclick = () => save(item, {
    title: $('#f-title').value.trim(),
    status: $('#f-status').value,
    priority: $('#f-priority').value || null,
    due: $('#f-due').value || null,
    tags: splitTags($('#f-tags').value),
  });
  $('#f-done').onclick = () => save(item, { status: 'done' });
}

async function save(item, patch) {
  const url = `/api/item/${item.bucket}/${encodeURIComponent(item.slug)}`;
  apply(await api('PATCH', url, { patch, rev: state.rev }));
}

function render() {
  renderInbox();
  renderBoard();
  renderQueued();
  renderPanel();
}

document.querySelectorAll('.filters button').forEach((b) => {
  b.onclick = () => {
    bucketFilter = b.dataset.bucket;
    document.querySelectorAll('.filters button').forEach((x) => x.classList.toggle('on', x === b));
    render();
  };
});

$('#reload').onclick = load;

$('#capture').onsubmit = async (e) => {
  e.preventDefault();
  const input = $('#capture-text');
  const text = input.value.trim();
  if (!text) return;
  const data = await api('POST', '/api/inbox', { text });
  if (data) {
    input.value = '';
    apply(data);
  }
};

load();
```

- [ ] **Step 2: 커밋**

```bash
git add web/app.js
git commit -m "feat: 웹 보드 동작 - 보드·수정 패널·던져넣기·승격"
```

---

## Task 8: 손으로 확인하고 문서에 적는다

**Files:**
- Modify: `README.md`

- [ ] **Step 1: 샘플 데이터로 띄워 본다**

저장소 루트의 Git Bash에서 샘플을 임시 폴더로 복사한 뒤 서버를 띄운다. 이후 단계에도 같은 환경 변수를 사용한다.

```sh
export SAMWISE_HOME="$(mktemp -d)"
export CLAUDE_CONFIG_DIR="$SAMWISE_HOME/.claude"
cp -R examples/demo/. "$SAMWISE_HOME/"
node bin/samwise.mjs serve &
```

브라우저에서 `http://127.0.0.1:4321/board`를 연다.

- 샘플 기한이 지난 뒤에는 기한 지남 칸에 `샘플 로그를 로컬 파일로 내보내기`가 보인다 (기한 2026-07-31)
- 2주+ 방치 칸에 `가상 팀의 문서 카탈로그 정리` 가 보인다
- INBOX 에 4줄이 보인다
- `work` / `personal` / `전체` 필터가 목록을 바꾼다

- [ ] **Step 2: 터미널 출력과 화면이 같은지 대조한다**

Run: `cd /c/Projects/samwise-tool && node bin/samwise.mjs summary`
Expected: 섹션별 항목이 화면과 정확히 같다. 다르면 Task 1 의 분류 추출이 틀린 것이다.

- [ ] **Step 3: 저장이 실제로 파일에 닿는지 확인한다**

화면에서 아무 항목의 우선순위를 바꾸고 저장한 뒤:

Run: `node bin/samwise.mjs lint && cat "$SAMWISE_HOME/work/items.yaml"`
Expected: `lint: OK` 이고 바꾼 값이 파일에 들어 있다. 확인 후 원래 값으로 되돌린다.

- [ ] **Step 4: 동시 수정 거절을 확인한다**

브라우저를 열어둔 채 터미널에서:

Run: `cd /c/Projects/samwise-tool && node bin/samwise.mjs item add --title "충돌 시험" --type task --bucket personal`

그 다음 브라우저에서 (새로고침 없이) 아무 personal 항목을 저장한다.
Expected: "터미널에서 파일이 바뀌었습니다 — 새로고침한 뒤 다시 하세요." 가 뜨고 저장되지 않는다.

확인 후 시험 항목을 지운다: `$SAMWISE_HOME/personal/items.yaml` 에서 해당 항목을 빼고 `node bin/samwise.mjs lint` 로 확인.

- [ ] **Step 5: triage 충돌 차단을 확인한다**

Run: `cd /c/Projects/samwise-tool && node bin/samwise.mjs triage begin`

브라우저를 새로고침한다.
Expected: 노란 띠("triage 진행 중")가 보이고, INBOX 줄을 눌러도 "항목으로 올리기" 버튼이 비활성이다.
던져넣기 입력칸은 **여전히 동작해야 한다.**

확인 후 되돌린다: `node bin/samwise.mjs triage end && node bin/samwise.mjs lint`

- [ ] **Step 6: README 에 사용법을 적는다**

`README.md` 맨 아래에 덧붙인다:

```markdown
## 웹 보드

    samwise serve [--port 4321] [--open]

브라우저에서 항목을 보고 고친다. 우선순위·기한·상태·태그 수정, 새 항목 추가,
INBOX 던져넣기와 수동 승격이 된다.

- **로컬 전용이다.** `127.0.0.1`에 바인딩한다. 실제 설정에서는 개인·업무 데이터가 함께 표시될 수 있다.
- 섹션 분류 규칙은 `samwise summary` 와 같다(`src/lib/classify.mjs` 를 공유한다).
- 저장은 파일까지만 한다. **git 커밋은 하지 않는다.**
- 터미널에서 파일이 바뀐 뒤 저장을 시도하면 거절하고 새로고침을 요구한다.
- `/samwise triage` 진행 중에는 승격만 막는다. 던져넣기는 언제든 된다.
```

- [ ] **Step 7: 전체 테스트를 돌린다**

Run: `cd /c/Projects/samwise-tool && npm test`
Expected: PASS — 전부 통과

- [ ] **Step 8: 커밋**

```bash
git add README.md
git commit -m "docs: samwise serve 사용법"
```

---

## 완료 후

`~/.claude/CLAUDE.md` 규칙에 따라 MR 생성 **직전에** `/dual-review mr main` 을 돌린다.
검증된 CRITICAL·HIGH 가 나오면 고쳐 커밋하고 클린해질 때까지 다시 돌린다.
