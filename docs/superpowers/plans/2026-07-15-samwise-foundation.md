# Samwise 기반(Foundation) 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 아이디어를 세션 안팎 어디서든 무마찰로 캡처하고(`samwise add`), 말투 기반으로 정리(triage)하고, 매일 첫 세션에 방치 항목까지 먼저 상기해주는 완결된 도구를 만든다.

**Architecture:** Node.js 헬퍼(CLI + SessionStart hook) + 로컬 파일 데이터. 지능이 필요한 정리·상기 판단은 `/samwise` 스킬(Claude)이 담당하고, 결정적(파싱·필터·정렬·검증) 작업은 Node 코드가 담당한다. 데이터는 도구 repo와 분리된 전용 폴더에 두고, 개인/업무 버킷을 물리적으로 나눈다.

**Tech Stack:** Node.js (ESM, `node:test` 내장 테스트 러너), `yaml` 패키지. 외부 의존성 최소.

**경로 규약:**
- 도구 코드 repo: `C:\Projects\samwise-tool` (POSIX 표기 `/c/Projects/samwise-tool`)
- 데이터 폴더: `SAMWISE_HOME` 환경변수, 기본값 `~/samwise` (= `C:\Users\demo-user\samwise`)
- 데이터 구조: `inbox.md`(로컬 전용) · `personal/items.yaml` + `personal/items/<slug>.md` · `work/…`(나중)

**이 계획의 범위(기반):** 캡처 · 정리(triage) · 상기(summary/SessionStart) · 스키마 검증(lint).
**범위 밖(다음 계획):** 조사·프로토타입, 큐 드레인·퇴근 신호, git bot push·GitLab work 버킷.

---

## 파일 구조

**도구 repo (`/c/Projects/samwise-tool`)**
- `package.json` — ESM, `yaml` 의존성, `bin` 등록, test 스크립트
- `bin/samwise.mjs` — CLI 디스패처 (`add` / `item` / `summary` / `lint`)
- `src/lib/config.mjs` — `SAMWISE_HOME` 및 경로 해석
- `src/lib/schema.mjs` — enum 상수 + `validateItem`
- `src/lib/store.mjs` — inbox·레지스트리 읽기/쓰기
- `src/lib/slug.mjs` — `날짜-일련번호` slug 생성
- `src/commands/add.mjs` — 캡처: inbox append
- `src/commands/item.mjs` — 레지스트리에 검증된 항목 추가(triage가 호출)
- `src/commands/summary.mjs` — 결정적 상기 다이제스트 생성
- `src/commands/lint.mjs` — 스키마·목록↔세부 대응 검증
- `hooks/session-start.mjs` — 하루 첫 세션 감지 + 다이제스트 출력
- `skills/samwise/SKILL.md` — `/samwise` 스킬 본문 (triage/summary/help)
- `test/*.test.mjs` — 각 모듈 테스트

**전역 설정**
- `C:\Users\demo-user\.claude\settings.json` — SessionStart hook 등록
- `C:\Users\demo-user\.claude\skills\samwise\SKILL.md` — 스킬 설치 사본

---

## Task 0: 프로젝트 스캐폴드

**Files:**
- Create: `/c/Projects/samwise-tool/package.json`
- Create: `/c/Projects/samwise-tool/.gitignore`

- [ ] **Step 1: package.json 작성**

```json
{
  "name": "samwise",
  "version": "0.1.0",
  "type": "module",
  "bin": {
    "samwise": "bin/samwise.mjs"
  },
  "scripts": {
    "test": "node --test"
  },
  "dependencies": {
    "yaml": "^2.5.0"
  }
}
```

- [ ] **Step 2: .gitignore 작성**

```
node_modules/
```

- [ ] **Step 3: 의존성 설치**

Run: `cd /c/Projects/samwise-tool && npm install`
Expected: `node_modules/` 생성, `yaml` 설치, 에러 없음.

- [ ] **Step 4: 커밋**

```bash
cd /c/Projects/samwise-tool
git add package.json package-lock.json .gitignore
git commit -m "chore: Node 프로젝트 스캐폴드 (ESM, yaml)"
```

---

## Task 1: config 모듈 — 경로 해석

**Files:**
- Create: `/c/Projects/samwise-tool/src/lib/config.mjs`
- Test: `/c/Projects/samwise-tool/test/config.test.mjs`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
// test/config.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { samwiseHome, inboxPath, inboxTriagePath, registryPath, bucketDir, itemsDir, BUCKETS, today, nowStamp } from '../src/lib/config.mjs';

test('samwiseHome honors SAMWISE_HOME', () => {
  process.env.SAMWISE_HOME = '/tmp/sw-test';
  assert.equal(samwiseHome(), '/tmp/sw-test');
});

test('path helpers derive from home', () => {
  process.env.SAMWISE_HOME = '/tmp/sw-test';
  assert.equal(inboxPath(), path.join('/tmp/sw-test', 'inbox.md'));
  assert.equal(inboxTriagePath(), path.join('/tmp/sw-test', 'inbox.triage'));
  assert.equal(bucketDir('personal'), path.join('/tmp/sw-test', 'personal'));
  assert.equal(registryPath('personal'), path.join('/tmp/sw-test', 'personal', 'items.yaml'));
  assert.equal(itemsDir('personal'), path.join('/tmp/sw-test', 'personal', 'items'));
});

test('BUCKETS lists personal and work', () => {
  assert.deepEqual(BUCKETS, ['personal', 'work']);
});

test('today() returns local YYYY-MM-DD (not UTC)', () => {
  assert.match(today(), /^\d{4}-\d{2}-\d{2}$/);
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  assert.equal(today(), `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`);
});

test('nowStamp() returns local YYYY-MM-DD HH:MM', () => {
  assert.match(nowStamp(), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});
```

- [ ] **Step 2: 테스트 실패 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/config.test.mjs`
Expected: FAIL — `Cannot find module '../src/lib/config.mjs'`.

- [ ] **Step 3: 구현**

```js
// src/lib/config.mjs
import os from 'node:os';
import path from 'node:path';

export const BUCKETS = ['personal', 'work'];

export function samwiseHome() {
  return process.env.SAMWISE_HOME || path.join(os.homedir(), 'samwise');
}
export function inboxPath() {
  return path.join(samwiseHome(), 'inbox.md');
}
export function inboxTriagePath() {
  return path.join(samwiseHome(), 'inbox.triage');
}
export function bucketDir(bucket) {
  return path.join(samwiseHome(), bucket);
}
export function registryPath(bucket) {
  return path.join(bucketDir(bucket), 'items.yaml');
}
export function itemsDir(bucket) {
  return path.join(bucketDir(bucket), 'items');
}

// 로컬(시스템 타임존) 기준 날짜/시각 — UTC(toISOString) 를 쓰면 KST 새벽에 하루가 밀린다.
export function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function nowStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${today()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
```

- [ ] **Step 4: 테스트 통과 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/config.test.mjs`
Expected: PASS (5 tests).

- [ ] **Step 5: 커밋**

```bash
cd /c/Projects/samwise-tool
git add src/lib/config.mjs test/config.test.mjs
git commit -m "feat: config 경로 해석 모듈"
```

---

## Task 2: schema 모듈 — 항목 검증

**Files:**
- Create: `/c/Projects/samwise-tool/src/lib/schema.mjs`
- Test: `/c/Projects/samwise-tool/test/schema.test.mjs`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
// test/schema.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateItem, TYPES, STATUSES, PRIORITIES } from '../src/lib/schema.mjs';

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
```

- [ ] **Step 2: 테스트 실패 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/schema.test.mjs`
Expected: FAIL — 모듈 없음.

- [ ] **Step 3: 구현**

```js
// src/lib/schema.mjs
export const TYPES = ['idea', 'task'];
export const STATUSES = ['open', 'done', 'someday'];
export const PRIORITIES = ['p0', 'p1', 'p2', 'p3'];
export const QUEUED = ['research', 'prototype'];
export const REQUIRED = ['title', 'slug', 'type', 'status', 'bucket', 'created'];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SLUG = /^[a-z0-9][a-z0-9-]*$/;

export function validateItem(item) {
  const errors = [];
  for (const f of REQUIRED) {
    const v = item[f];
    if (v === undefined || v === null || v === '') errors.push(`missing:${f}`);
  }
  if (item.type && !TYPES.includes(item.type)) errors.push(`type:${item.type}`);
  if (item.status && !STATUSES.includes(item.status)) errors.push(`status:${item.status}`);
  if (item.bucket && !['personal', 'work'].includes(item.bucket)) errors.push(`bucket:${item.bucket}`);
  if (item.priority != null && !PRIORITIES.includes(item.priority)) errors.push(`priority:${item.priority}`);
  if (item.queued != null && !QUEUED.includes(item.queued)) errors.push(`queued:${item.queued}`);
  if (item.due != null && !DATE.test(item.due)) errors.push(`due:${item.due}`);
  if (item.created != null && !DATE.test(item.created)) errors.push(`created:${item.created}`);
  if (item.slug && !SLUG.test(item.slug)) errors.push(`slug:${item.slug}`);
  return errors;
}
```

- [ ] **Step 4: 테스트 통과 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/schema.test.mjs`
Expected: PASS (7 tests).

- [ ] **Step 5: 커밋**

```bash
cd /c/Projects/samwise-tool
git add src/lib/schema.mjs test/schema.test.mjs
git commit -m "feat: 항목 스키마 검증"
```

---

## Task 3: store 모듈 — inbox·레지스트리 읽기/쓰기

**Files:**
- Create: `/c/Projects/samwise-tool/src/lib/store.mjs`
- Test: `/c/Projects/samwise-tool/test/store.test.mjs`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
// test/store.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readRegistry, writeRegistry, readAllItems, appendInbox, readInbox, clearInbox, beginTriageSnapshot, resolveTriageLine, endTriageSnapshot } from '../src/lib/store.mjs';
import { registryPath } from '../src/lib/config.mjs';

let home;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-store-'));
  process.env.SAMWISE_HOME = home;
});

test('empty registry reads as []', () => {
  assert.deepEqual(readRegistry('personal'), []);
});

test('writeRegistry then readRegistry round-trips', () => {
  const items = [{ title: 'A', slug: '2026-07-15-01', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-15' }];
  writeRegistry('personal', items);
  assert.deepEqual(readRegistry('personal'), items);
});

test('readAllItems merges buckets and fills bucket field', () => {
  writeRegistry('personal', [{ title: 'P', slug: '2026-07-15-01', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-15' }]);
  writeRegistry('work', [{ title: 'W', slug: '2026-07-15-01', type: 'task', status: 'open', bucket: 'work', created: '2026-07-15' }]);
  const all = readAllItems();
  assert.equal(all.length, 2);
  assert.deepEqual(all.map(i => i.title).sort(), ['P', 'W']);
});

test('inbox append/read/clear', () => {
  assert.deepEqual(readInbox(), []);
  appendInbox('첫 아이디어');
  appendInbox('둘째');
  const lines = readInbox();
  assert.equal(lines.length, 2);
  assert.match(lines[0], /첫 아이디어$/);
  clearInbox();
  assert.deepEqual(readInbox(), []);
});

test('snapshot: resolve removes processed line; end returns leftovers to inbox', () => {
  appendInbox('A');
  appendInbox('B');
  const snap = beginTriageSnapshot();
  assert.equal(snap.length, 2);              // 스냅샷에 A,B
  assert.deepEqual(readInbox(), []);          // inbox.md 는 rename 되어 없음
  resolveTriageLine(snap.find((l) => /A$/.test(l)));  // A 처리 완료 → 스냅샷에서 제거
  appendInbox('C');                           // triage 도중 새 캡처 → 새 inbox.md
  endTriageSnapshot();                        // 남은 B 를 inbox 로 되돌리고 스냅샷 삭제
  const left = readInbox();
  assert.equal(left.length, 2);               // C(새 캡처) + B(미처리 되돌림), A 는 없음
  assert.ok(left.some((l) => /B$/.test(l)));
  assert.ok(left.some((l) => /C$/.test(l)));
  assert.ok(!left.some((l) => /A$/.test(l)));
});

test('snapshot resume returns only unprocessed lines (idempotent — no duplicate re-add)', () => {
  appendInbox('A');
  appendInbox('B');
  const snap = beginTriageSnapshot();
  resolveTriageLine(snap.find((l) => /A$/.test(l))); // A 처리 후 크래시 가정(end 미호출)
  const again = beginTriageSnapshot();               // 재개
  assert.equal(again.length, 1);                     // 미처리 B 만
  assert.ok(/B$/.test(again[0]));                    // 처리된 A 는 다시 안 나옴
});

test('beginTriageSnapshot on empty inbox returns []', () => {
  assert.deepEqual(beginTriageSnapshot(), []);
});

test('readRegistry throws on non-array top-level (not silently [])', () => {
  fs.mkdirSync(path.dirname(registryPath('personal')), { recursive: true });
  fs.writeFileSync(registryPath('personal'), 'title: A\nstatus: open\n', 'utf8');
  assert.throws(() => readRegistry('personal'), /not a list/);
});
```

- [ ] **Step 2: 테스트 실패 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/store.test.mjs`
Expected: FAIL — 모듈 없음.

- [ ] **Step 3: 구현**

```js
// src/lib/store.mjs
import fs from 'node:fs';
import { parse, stringify } from 'yaml';
import { registryPath, bucketDir, inboxPath, inboxTriagePath, samwiseHome, nowStamp, BUCKETS } from './config.mjs';

// 정상 경로: 배열을 반환. 파싱 실패나 비-배열(맵 등)은 던져서 lint 가 조용히 삼키지 않게 한다.
export function readRegistry(bucket) {
  const p = registryPath(bucket);
  if (!fs.existsSync(p)) return [];
  const raw = fs.readFileSync(p, 'utf8').trim();
  if (!raw) return [];
  let data;
  try {
    data = parse(raw);
  } catch (e) {
    throw new Error(`registry parse failed [${bucket}]: ${e.message}`);
  }
  if (!Array.isArray(data)) {
    throw new Error(`registry not a list [${bucket}]: top-level must be a YAML sequence`);
  }
  return data;
}

export function writeRegistry(bucket, items) {
  fs.mkdirSync(bucketDir(bucket), { recursive: true });
  fs.writeFileSync(registryPath(bucket), stringify(items), 'utf8');
}

export function readAllItems() {
  return BUCKETS.flatMap((b) =>
    readRegistry(b).map((it) => ({ ...it, bucket: it.bucket || b }))
  );
}

export function appendInbox(text) {
  fs.mkdirSync(samwiseHome(), { recursive: true });
  fs.appendFileSync(inboxPath(), `- [${nowStamp()}] ${text}\n`, 'utf8');
}

export function readInbox() {
  const p = inboxPath();
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim());
}

export function clearInbox() {
  const p = inboxPath();
  if (fs.existsSync(p)) fs.writeFileSync(p, '', 'utf8');
}

// triage 안전 스냅샷: inbox.md 를 원자적으로 inbox.triage 로 rename 한다.
// rename 이후 들어오는 캡처는 새 inbox.md 로 가므로 triage 가 절대 덮어쓰지 않는다(같은-분 중복 삭제 불가).
// 이미 inbox.triage 가 있으면(직전 triage 중단) 그걸 이어받는다 — 처리된 줄은 아래 resolveTriageLine 으로
// 이미 제거돼 있어 미처리 줄만 남으므로, 재개해도 중복 등록되지 않는다(idempotent).
export function beginTriageSnapshot() {
  const snap = inboxTriagePath();
  if (!fs.existsSync(snap)) {
    const inbox = inboxPath();
    if (!fs.existsSync(inbox)) return [];
    if (!fs.readFileSync(inbox, 'utf8').trim()) return [];
    fs.renameSync(inbox, snap);
  }
  return fs.readFileSync(snap, 'utf8').split('\n').filter((l) => l.trim());
}

function snapshotLines() {
  const snap = inboxTriagePath();
  if (!fs.existsSync(snap)) return [];
  return fs.readFileSync(snap, 'utf8').split('\n').filter((l) => l.trim());
}

// 처리에 성공한 줄을 스냅샷에서 즉시 제거한다 → 중단·재개 시 미처리 줄만 남는다.
// (스냅샷은 고정 사본이라 그 사이 새 캡처가 섞이지 않으므로 내용 매칭이 안전하다.)
export function resolveTriageLine(line) {
  const snap = inboxTriagePath();
  if (!fs.existsSync(snap)) return false;
  const lines = snapshotLines();
  const idx = lines.indexOf(line);
  if (idx === -1) return false;
  lines.splice(idx, 1);
  fs.writeFileSync(snap, lines.length ? lines.join('\n') + '\n' : '', 'utf8');
  return true;
}

// 스냅샷에 남은 미처리 줄을 inbox.md 로 되돌린 뒤(유실 방지) 스냅샷을 삭제한다.
export function endTriageSnapshot() {
  const snap = inboxTriagePath();
  if (!fs.existsSync(snap)) return;
  const leftover = snapshotLines();
  if (leftover.length) {
    fs.mkdirSync(samwiseHome(), { recursive: true });
    fs.appendFileSync(inboxPath(), leftover.join('\n') + '\n', 'utf8');
  }
  fs.unlinkSync(snap);
}
```

- [ ] **Step 4: 테스트 통과 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/store.test.mjs`
Expected: PASS (8 tests).

- [ ] **Step 5: 커밋**

```bash
cd /c/Projects/samwise-tool
git add src/lib/store.mjs test/store.test.mjs
git commit -m "feat: inbox·레지스트리 store 모듈"
```

---

## Task 4: slug 생성 — 날짜-일련번호

**Files:**
- Create: `/c/Projects/samwise-tool/src/lib/slug.mjs`
- Test: `/c/Projects/samwise-tool/test/slug.test.mjs`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
// test/slug.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextSlug } from '../src/lib/slug.mjs';

test('first slug of a day is -01', () => {
  assert.equal(nextSlug('2026-07-15', []), '2026-07-15-01');
});

test('increments past existing same-day slugs', () => {
  const existing = [{ slug: '2026-07-15-01' }, { slug: '2026-07-15-02' }, { slug: '2026-07-14-09' }];
  assert.equal(nextSlug('2026-07-15', existing), '2026-07-15-03');
});

test('ignores unrelated dates', () => {
  assert.equal(nextSlug('2026-07-16', [{ slug: '2026-07-15-05' }]), '2026-07-16-01');
});
```

- [ ] **Step 2: 테스트 실패 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/slug.test.mjs`
Expected: FAIL — 모듈 없음.

- [ ] **Step 3: 구현**

```js
// src/lib/slug.mjs
export function nextSlug(date, existingItems) {
  const prefix = `${date}-`;
  let max = 0;
  for (const it of existingItems) {
    if (typeof it.slug === 'string' && it.slug.startsWith(prefix)) {
      const n = parseInt(it.slug.slice(prefix.length), 10);
      if (Number.isInteger(n) && n > max) max = n;
    }
  }
  return `${prefix}${String(max + 1).padStart(2, '0')}`;
}
```

- [ ] **Step 4: 테스트 통과 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/slug.test.mjs`
Expected: PASS (3 tests).

- [ ] **Step 5: 커밋**

```bash
cd /c/Projects/samwise-tool
git add src/lib/slug.mjs test/slug.test.mjs
git commit -m "feat: 날짜-일련번호 slug 생성"
```

---

## Task 5: add 명령 — 무마찰 캡처

**Files:**
- Create: `/c/Projects/samwise-tool/src/commands/add.mjs`
- Test: `/c/Projects/samwise-tool/test/add.test.mjs`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
// test/add.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runAdd } from '../src/commands/add.mjs';
import { readInbox } from '../src/lib/store.mjs';

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-add-'));
});

test('runAdd joins args and appends one inbox line', () => {
  const code = runAdd(['SaaS', '하나', '만들어보고', '싶다']);
  assert.equal(code, 0);
  const lines = readInbox();
  assert.equal(lines.length, 1);
  assert.match(lines[0], /SaaS 하나 만들어보고 싶다$/);
});

test('runAdd with no text returns non-zero and writes nothing', () => {
  const code = runAdd([]);
  assert.equal(code, 1);
  assert.deepEqual(readInbox(), []);
});
```

- [ ] **Step 2: 테스트 실패 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/add.test.mjs`
Expected: FAIL — 모듈 없음.

- [ ] **Step 3: 구현**

```js
// src/commands/add.mjs
import { appendInbox } from '../lib/store.mjs';

export function runAdd(args) {
  const text = args.join(' ').trim();
  if (!text) {
    console.error('usage: samwise add "<텍스트>"');
    return 1;
  }
  appendInbox(text);
  console.log(`captured: ${text}`);
  return 0;
}
```

- [ ] **Step 4: 테스트 통과 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/add.test.mjs`
Expected: PASS (2 tests).

- [ ] **Step 5: 커밋**

```bash
cd /c/Projects/samwise-tool
git add src/commands/add.mjs test/add.test.mjs
git commit -m "feat: add 캡처 명령"
```

---

## Task 6: item 명령 — 검증된 레지스트리 추가 (triage 쓰기 경로)

**Files:**
- Create: `/c/Projects/samwise-tool/src/commands/item.mjs`
- Test: `/c/Projects/samwise-tool/test/item.test.mjs`

`runItemAdd(opts)` 는 옵션 객체를 받아 slug 생성 → 항목 조립 → 검증 → 해당 버킷 레지스트리에 append 한다. triage 스킬이 각 inbox 줄에서 뽑은 필드를 이 함수로 넘긴다.

- [ ] **Step 1: 실패하는 테스트 작성**

```js
// test/item.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runItemAdd } from '../src/commands/item.mjs';
import { readRegistry } from '../src/lib/store.mjs';

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-item-'));
});

test('adds a validated item with generated slug', () => {
  const res = runItemAdd({ title: 'SaaS 하나', type: 'idea', bucket: 'personal', priority: 'p2', today: '2026-07-15' });
  assert.equal(res.code, 0);
  assert.equal(res.slug, '2026-07-15-01');
  const items = readRegistry('personal');
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'SaaS 하나');
  assert.equal(items[0].status, 'open');
  assert.equal(items[0].created, '2026-07-15');
});

test('second item same day increments slug', () => {
  runItemAdd({ title: 'A', type: 'idea', bucket: 'personal', today: '2026-07-15' });
  const res = runItemAdd({ title: 'B', type: 'task', bucket: 'personal', today: '2026-07-15' });
  assert.equal(res.slug, '2026-07-15-02');
});

test('invalid field is rejected without writing', () => {
  const res = runItemAdd({ title: 'X', type: 'bogus', bucket: 'personal', today: '2026-07-15' });
  assert.equal(res.code, 1);
  assert.ok(res.errors.includes('type:bogus'));
  assert.deepEqual(readRegistry('personal'), []);
});

test('missing title is rejected', () => {
  const res = runItemAdd({ type: 'idea', bucket: 'personal', today: '2026-07-15' });
  assert.equal(res.code, 1);
  assert.ok(res.errors.includes('missing:title'));
});
```

- [ ] **Step 2: 테스트 실패 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/item.test.mjs`
Expected: FAIL — 모듈 없음.

- [ ] **Step 3: 구현**

```js
// src/commands/item.mjs
import { readRegistry, writeRegistry } from '../lib/store.mjs';
import { today as localToday } from '../lib/config.mjs';
import { nextSlug } from '../lib/slug.mjs';
import { validateItem } from '../lib/schema.mjs';

export function runItemAdd(opts) {
  const today = opts.today || localToday();
  const bucket = opts.bucket || 'personal';
  const existing = readRegistry(bucket);
  const item = {
    title: opts.title,
    slug: opts.slug || nextSlug(today, existing),
    type: opts.type,
    status: opts.status || 'open',
    priority: opts.priority ?? null,
    due: opts.due ?? null,
    bucket,
    queued: opts.queued ?? null,
    created: today,
    tags: opts.tags || [],
  };
  const errors = validateItem(item);
  if (errors.length) {
    console.error(`invalid item: ${errors.join(', ')}`);
    return { code: 1, errors };
  }
  writeRegistry(bucket, [...existing, item]);
  console.log(`added: ${item.slug} ${item.title}`);
  return { code: 0, slug: item.slug, errors: [] };
}
```

- [ ] **Step 4: 테스트 통과 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/item.test.mjs`
Expected: PASS (4 tests).

- [ ] **Step 5: 커밋**

```bash
cd /c/Projects/samwise-tool
git add src/commands/item.mjs test/item.test.mjs
git commit -m "feat: item 레지스트리 추가 명령"
```

---

## Task 7: summary 명령 — 결정적 상기 다이제스트

**Files:**
- Create: `/c/Projects/samwise-tool/src/commands/summary.mjs`
- Test: `/c/Projects/samwise-tool/test/summary.test.mjs`

핵심은 순수 함수 `buildSummary(items, today)`. 오늘/기한 임박, 기한 지남, p0·p1 우선, **2주+ 방치 open 항목**, 큐 대기를 구획한다. Date 의존이 없어 테스트가 결정적이다.

- [ ] **Step 1: 실패하는 테스트 작성**

```js
// test/summary.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSummary } from '../src/commands/summary.mjs';

const items = [
  { title: '지남건', slug: 's1', type: 'task', status: 'open', bucket: 'personal', created: '2026-07-01', priority: 'p1', due: '2026-07-10' },
  { title: '곧건', slug: 's2', type: 'task', status: 'open', bucket: 'personal', created: '2026-07-14', priority: 'p2', due: '2026-07-16' },
  { title: '방치건', slug: 's3', type: 'idea', status: 'open', bucket: 'personal', created: '2026-06-20', priority: null, due: null },
  { title: '최근건', slug: 's4', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-14', priority: null, due: null },
  { title: '큐건', slug: 's5', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-13', priority: null, due: null, queued: 'research' },
  { title: '완료건', slug: 's6', type: 'task', status: 'done', bucket: 'personal', created: '2026-06-01' },
  { title: '완료큐건', slug: 's7', type: 'idea', status: 'done', bucket: 'personal', created: '2026-07-01', queued: 'research' },
];

test('overdue section lists past-due open items', () => {
  const out = buildSummary(items, '2026-07-15');
  assert.match(out, /기한 지남/);
  assert.match(out, /지남건/);
});

test('due-soon lists items due within 3 days', () => {
  const out = buildSummary(items, '2026-07-15');
  assert.match(out, /곧 기한/);
  assert.match(out, /곧건/);
});

test('stale section surfaces open items older than 14 days with no due', () => {
  const out = buildSummary(items, '2026-07-15');
  assert.match(out, /2주\+ 방치/);
  assert.match(out, /방치건/);
});

test('recent no-due item is NOT stale', () => {
  const out = buildSummary(items, '2026-07-15');
  assert.doesNotMatch(out, /최근건/);
});

test('queue section shows queued items', () => {
  const out = buildSummary(items, '2026-07-15');
  assert.match(out, /큐 대기/);
  assert.match(out, /큐건/);
});

test('done items never surface', () => {
  const out = buildSummary(items, '2026-07-15');
  assert.doesNotMatch(out, /완료건/);
});

test('done item is excluded from queue section even if queued', () => {
  const out = buildSummary(items, '2026-07-15');
  assert.doesNotMatch(out, /완료큐건/);
});

test('empty input yields friendly message', () => {
  const out = buildSummary([], '2026-07-15');
  assert.match(out, /samwise add/);
});
```

- [ ] **Step 2: 테스트 실패 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/summary.test.mjs`
Expected: FAIL — 모듈 없음.

- [ ] **Step 3: 구현**

```js
// src/commands/summary.mjs
import { readAllItems } from '../lib/store.mjs';
import { today as localToday } from '../lib/config.mjs';

const RANK = { p0: 0, p1: 1, p2: 2, p3: 3 };
const STALE_DAYS = 14;
const SOON_DAYS = 3;

function days(a, b) {
  return Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
}
function byPriority(a, b) {
  return (RANK[a.priority] ?? 9) - (RANK[b.priority] ?? 9);
}
function line(i) {
  const pr = i.priority ?? '--';
  const due = i.due ? ` (~${i.due})` : '';
  return `  - [${pr}] ${i.title}${due}  ·${i.slug}`;
}

export function buildSummary(items, today) {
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

- [ ] **Step 4: 테스트 통과 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/summary.test.mjs`
Expected: PASS (8 tests).

- [ ] **Step 5: 커밋**

```bash
cd /c/Projects/samwise-tool
git add src/commands/summary.mjs test/summary.test.mjs
git commit -m "feat: summary 상기 다이제스트"
```

---

## Task 8: lint 명령 — 스키마·목록↔세부 대응 검증

**Files:**
- Create: `/c/Projects/samwise-tool/src/commands/lint.mjs`
- Test: `/c/Projects/samwise-tool/test/lint.test.mjs`

`lintStores()` 는 각 버킷 레지스트리 항목을 검증하고, slug 중복과 "세부 파일이 있는데 레지스트리에 없는 slug"를 찾아 문제 목록을 반환한다. (레지스트리 항목이 세부 파일을 안 가진 건 정상 — 세부는 선택.)

- [ ] **Step 1: 실패하는 테스트 작성**

```js
// test/lint.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lintStores } from '../src/commands/lint.mjs';
import { writeRegistry } from '../src/lib/store.mjs';
import { itemsDir, registryPath } from '../src/lib/config.mjs';

let home;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-lint-'));
  process.env.SAMWISE_HOME = home;
});

test('clean stores produce no problems', () => {
  writeRegistry('personal', [{ title: 'A', slug: '2026-07-15-01', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-15' }]);
  assert.deepEqual(lintStores(), []);
});

test('invalid item is reported', () => {
  writeRegistry('personal', [{ title: 'A', slug: '2026-07-15-01', type: 'bad', status: 'open', bucket: 'personal', created: '2026-07-15' }]);
  const problems = lintStores();
  assert.ok(problems.some((p) => p.includes('type:bad')));
});

test('duplicate slug within a bucket is reported', () => {
  writeRegistry('personal', [
    { title: 'A', slug: '2026-07-15-01', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-15' },
    { title: 'B', slug: '2026-07-15-01', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-15' },
  ]);
  assert.ok(lintStores().some((p) => p.includes('duplicate slug')));
});

test('orphan detail file (no registry entry) is reported', () => {
  writeRegistry('personal', []);
  fs.mkdirSync(itemsDir('personal'), { recursive: true });
  fs.writeFileSync(path.join(itemsDir('personal'), '2026-07-15-99.md'), '# orphan', 'utf8');
  assert.ok(lintStores().some((p) => p.includes('orphan detail')));
});

test('registry entry without a detail file is fine', () => {
  writeRegistry('personal', [{ title: 'A', slug: '2026-07-15-01', type: 'idea', status: 'open', bucket: 'personal', created: '2026-07-15' }]);
  assert.deepEqual(lintStores(), []);
});

test('malformed registry (non-array) is reported, not silently OK', () => {
  fs.mkdirSync(path.dirname(registryPath('personal')), { recursive: true });
  fs.writeFileSync(registryPath('personal'), 'title: A\nstatus: open\n', 'utf8');
  assert.ok(lintStores().some((p) => p.includes('not a list')));
});
```

- [ ] **Step 2: 테스트 실패 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/lint.test.mjs`
Expected: FAIL — 모듈 없음.

- [ ] **Step 3: 구현**

```js
// src/commands/lint.mjs
import fs from 'node:fs';
import path from 'node:path';
import { BUCKETS, itemsDir } from '../lib/config.mjs';
import { readRegistry } from '../lib/store.mjs';
import { validateItem } from '../lib/schema.mjs';

export function lintStores() {
  const problems = [];
  for (const bucket of BUCKETS) {
    let items;
    try {
      items = readRegistry(bucket); // 비-배열/파싱 오류는 던진다 → 조용한 거짓 OK 방지
    } catch (e) {
      problems.push(`[${bucket}] ${e.message}`);
      continue;
    }
    const seen = new Set();
    for (const it of items) {
      for (const e of validateItem(it)) problems.push(`[${bucket}] ${it.slug || '(no slug)'}: ${e}`);
      if (it.slug) {
        if (seen.has(it.slug)) problems.push(`[${bucket}] duplicate slug: ${it.slug}`);
        seen.add(it.slug);
      }
    }
    const dir = itemsDir(bucket);
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.md')) continue;
        const slug = path.basename(f, '.md');
        if (!seen.has(slug)) problems.push(`[${bucket}] orphan detail file (no registry entry): ${f}`);
      }
    }
  }
  return problems;
}

export function runLint() {
  const problems = lintStores();
  if (problems.length === 0) {
    console.log('lint: OK');
    return 0;
  }
  for (const p of problems) console.error(p);
  return 1;
}
```

- [ ] **Step 4: 테스트 통과 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/lint.test.mjs`
Expected: PASS (6 tests).

- [ ] **Step 5: 커밋**

```bash
cd /c/Projects/samwise-tool
git add src/commands/lint.mjs test/lint.test.mjs
git commit -m "feat: lint 스키마·대응 검증"
```

---

## Task 9: CLI 디스패처 + npm link

**Files:**
- Create: `/c/Projects/samwise-tool/bin/samwise.mjs`
- Test: `/c/Projects/samwise-tool/test/cli.test.mjs`

`add` 는 CLI 인자를 그대로 넘기고, `summary`·`lint` 는 각 명령 함수를 호출한다. (`item` 은 triage 스킬이 부르는 내부 경로 — CLI 파싱은 이 계획 범위에서 `--flag` 기본만 지원.)

- [ ] **Step 1: 실패하는 테스트 작성 (CLI를 자식 프로세스로 실행)**

```js
// test/cli.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../bin/samwise.mjs', import.meta.url));
let env;
beforeEach(() => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-cli-'));
  env = { ...process.env, SAMWISE_HOME: home };
});
function run(args) {
  return execFileSync('node', [CLI, ...args], { env, encoding: 'utf8' });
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
```

- [ ] **Step 2: 테스트 실패 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/cli.test.mjs`
Expected: FAIL — `bin/samwise.mjs` 없음.

- [ ] **Step 3: 구현**

> 주의: `#!/usr/bin/env node` shebang 은 **반드시 파일의 1번째 줄**이어야 한다(그래야 Node 가 제거). `// 파일명` 라벨 주석을 위에 두면 shebang 이 JS 로 파싱돼 SyntaxError 가 난다. 아래 순서 그대로 옮길 것.

```js
#!/usr/bin/env node
// bin/samwise.mjs
import { runAdd } from '../src/commands/add.mjs';
import { runItemAdd } from '../src/commands/item.mjs';
import { runSummary } from '../src/commands/summary.mjs';
import { runLint } from '../src/commands/lint.mjs';
import { beginTriageSnapshot, resolveTriageLine, endTriageSnapshot } from '../src/lib/store.mjs';

function parseFlags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const hasVal = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--');
    out[key] = hasVal ? argv[++i] : 'true';
  }
  return out;
}

const [cmd, sub, ...rest] = process.argv.slice(2);

let code;
switch (cmd) {
  case 'add':
    code = runAdd([sub, ...rest].filter((x) => x !== undefined));
    break;
  case 'item':
    if (sub !== 'add') {
      console.error('usage: samwise item add --title "..." --type <idea|task> [--bucket personal|work] [--priority p0..p3] [--due YYYY-MM-DD] [--status open|done|someday] [--queued research|prototype] [--tags a,b]');
      code = 1;
      break;
    } else {
      const f = parseFlags(rest);
      const res = runItemAdd({
        title: f.title,
        type: f.type,
        bucket: f.bucket,
        status: f.status,
        priority: f.priority,
        due: f.due,
        queued: f.queued,
        tags: f.tags ? f.tags.split(',').map((t) => t.trim()).filter(Boolean) : undefined,
      });
      code = res.code;
    }
    break;
  case 'triage':
    if (sub === 'begin') {
      const lines = beginTriageSnapshot();
      if (lines.length) console.log(lines.join('\n'));
      code = 0;
    } else if (sub === 'resolve') {
      resolveTriageLine(rest.join(' '));
      code = 0;
    } else if (sub === 'end') {
      endTriageSnapshot();
      code = 0;
    } else {
      console.error('usage: samwise triage <begin | resolve "<line>" | end>');
      code = 1;
    }
    break;
  case 'summary':
  case undefined:
    code = runSummary();
    break;
  case 'lint':
    code = runLint();
    break;
  default:
    console.error(`unknown command: ${cmd}\nusage: samwise <add|item|triage|summary|lint>`);
    code = 1;
}
process.exit(code);
```

- [ ] **Step 4: 테스트 통과 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/cli.test.mjs`
Expected: PASS (6 tests).

- [ ] **Step 5: 전역 링크 후 세션 밖 캡처 확인**

Run:
```bash
cd /c/Projects/samwise-tool && npm link
SAMWISE_HOME=/tmp/sw-smoke samwise add "링크 확인 아이디어"
cat /tmp/sw-smoke/inbox.md
```
Expected: `inbox.md` 에 `- [YYYY-MM-DD HH:MM] 링크 확인 아이디어` 한 줄.

- [ ] **Step 6: 커밋**

```bash
cd /c/Projects/samwise-tool
git add bin/samwise.mjs test/cli.test.mjs
git commit -m "feat: samwise CLI 디스패처"
```

---

## Task 10: SessionStart hook — 하루 첫 세션 상기

**Files:**
- Create: `/c/Projects/samwise-tool/hooks/session-start.mjs`
- Create: `/c/Projects/samwise-tool/src/lib/daymark.mjs`
- Test: `/c/Projects/samwise-tool/test/daymark.test.mjs`

hook 은 오늘 이미 상기했으면 조용히 넘어가고, 처음이면 다이제스트를 stdout 으로 출력한다. "하루 첫 세션" 판정은 `<home>/.last-summary-date` 마커 파일로 한다(항목 파일과 분리 → 드레인과 충돌 없음).

- [ ] **Step 1: daymark 실패하는 테스트 작성**

```js
// test/daymark.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isFirstRunToday, markSummarized } from '../src/lib/daymark.mjs';

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-day-'));
});

test('isFirstRunToday stays true until markSummarized (check does not mark)', () => {
  assert.equal(isFirstRunToday('2026-07-15'), true);
  assert.equal(isFirstRunToday('2026-07-15'), true); // 확인만으로는 마킹되지 않음
  markSummarized('2026-07-15');
  assert.equal(isFirstRunToday('2026-07-15'), false);
});

test('new day is first-run again', () => {
  markSummarized('2026-07-15');
  assert.equal(isFirstRunToday('2026-07-16'), true);
});
```

- [ ] **Step 2: 테스트 실패 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/daymark.test.mjs`
Expected: FAIL — 모듈 없음.

- [ ] **Step 3: daymark 구현**

```js
// src/lib/daymark.mjs
import fs from 'node:fs';
import path from 'node:path';
import { samwiseHome } from './config.mjs';

function markPath() {
  return path.join(samwiseHome(), '.last-summary-date');
}

// 확인과 마킹을 분리한다 — hook 이 "요약을 성공적으로 출력한 뒤에만" 마킹하도록.
export function isFirstRunToday(today) {
  const p = markPath();
  return !(fs.existsSync(p) && fs.readFileSync(p, 'utf8').trim() === today);
}

export function markSummarized(today) {
  fs.mkdirSync(samwiseHome(), { recursive: true });
  fs.writeFileSync(markPath(), today, 'utf8');
}
```

- [ ] **Step 4: daymark 테스트 통과 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/daymark.test.mjs`
Expected: PASS (2 tests).

- [ ] **Step 5: hook 스크립트 작성**

> hook 은 항상 `node hooks/session-start.mjs` 로 실행되므로 shebang 이 필요 없다. 로컬 날짜(`today()`)를 써서 KST 하루 경계가 자정에 맞는다.

```js
// hooks/session-start.mjs
import { isFirstRunToday, markSummarized } from '../src/lib/daymark.mjs';
import { buildSummary } from '../src/commands/summary.mjs';
import { readAllItems } from '../src/lib/store.mjs';
import { today } from '../src/lib/config.mjs';

const d = today();
if (isFirstRunToday(d)) {
  try {
    console.log(buildSummary(readAllItems(), d));
    markSummarized(d); // 성공 출력 뒤에만 마킹 → 레지스트리 오류로 실패하면 다음 세션에서 재시도
  } catch (e) {
    // SessionStart hook 은 세션을 방해하면 안 된다: 크래시 대신 안내만 하고 마킹하지 않는다.
    console.error(`samwise: 요약 생성 실패 — ${e.message} (samwise lint 로 확인). 다음 세션에서 다시 시도합니다.`);
  }
}
```

- [ ] **Step 6: hook 수동 확인**

Run:
```bash
rm -rf /tmp/sw-hook && SAMWISE_HOME=/tmp/sw-hook node /c/Projects/samwise-tool/hooks/session-start.mjs
SAMWISE_HOME=/tmp/sw-hook node /c/Projects/samwise-tool/hooks/session-start.mjs
```
Expected: 첫 실행은 `# Samwise — …` 다이제스트 출력, 둘째 실행은 아무 출력 없음(같은 날 재실행).

- [ ] **Step 7: 커밋**

```bash
cd /c/Projects/samwise-tool
git add hooks/session-start.mjs src/lib/daymark.mjs test/daymark.test.mjs
git commit -m "feat: SessionStart 하루 첫 상기 hook"
```

---

## Task 11: `/samwise` 스킬 작성·설치

**Files:**
- Create: `/c/Projects/samwise-tool/skills/samwise/SKILL.md`
- Create: `C:\Users\demo-user\.claude\skills\samwise\SKILL.md` (설치 사본)

스킬은 인자로 분기한다: `triage`(정리) / (인자 없음 또는 `summary`)(상기) / `help`. triage 는 inbox 를 읽어 각 줄에서 필드를 추론하고 `runItemAdd` 경로로 기록한다. 조사·프로토타입·큐는 이 계획 범위 밖 — "다음 단계에서 제공"으로 안내.

- [ ] **Step 1: 스킬 본문 작성**

````markdown
---
name: samwise
description: 개인 아이디어·플랜 비서. "대충 던진" 입력을 무마찰 캡처하고, 말투에서 우선순위·기한을 뽑아 정리하고, 방치된 중장기 항목까지 먼저 상기한다. `/samwise`(상기), `/samwise triage`(정리), `/samwise add "..."`(캡처) 로 쓴다.
---

# Samwise — 개인 아이디어·플랜 비서

데이터 폴더는 `SAMWISE_HOME`(기본 `~/samwise`). 도구 코드는 `C:\Projects\samwise-tool`.
결정적 작업(파싱·정렬·검증)은 아래 Node CLI 에 위임하고, 당신은 분류·판단만 한다.

## 인자 분기

- 인자 없음 또는 `summary` → **상기**
- `triage` → **정리**
- `add "<텍스트>"` → **캡처** (보통은 터미널에서 `samwise add` 로 직접 실행)
- 그 밖(`research`/`prototype`/`work`/`퇴근`) → "이 기능은 다음 단계 계획에서 제공됩니다" 안내 후 종료

## 상기 (summary)

1. `node C:/Projects/samwise-tool/bin/samwise.mjs summary` 실행.
2. 출력(기한 지남·곧 기한·오늘 우선·2주+ 방치·큐)을 사용자에게 그대로 보여준다.
3. **2주+ 방치** 항목이 있으면 각각에 대해 한 줄로 물어 done/someday/유지/폐기를 유도한다.
   답을 받으면 해당 항목의 `status` 를 바꾼다(레지스트리 파일 직접 편집 후 아래 lint).

## 정리 (triage)

1. 스냅샷을 뜬다: `node C:/Projects/samwise-tool/bin/samwise.mjs triage begin`.
   - 출력이 없으면(빈 inbox) "정리할 게 없습니다" 후 종료.
   - 출력된 각 줄(`- [시각] 원본텍스트`)이 처리 대상이다. **이 시점 이후의 새 캡처는 새 inbox.md 로 가므로 건드리지 않는다**(같은-분 중복·처리 중 유실 방지).
2. 각 줄에서 다음을 **추론**한다:
   - `title`: 원본을 짧은 제목으로.
   - `type`: 구체적 실행 할 일이면 `task`, 바람·구상이면 `idea`.
   - `priority`: 말투에서. "지금 당장/급함"→`p0`, "빨리/중요"→`p1`, 기본 `p2`, "급한 거 아님/언젠가"→`p3`(또는 status `someday`).
   - `due`: "금요일까지/○일까지/내일" 같은 신호를 `YYYY-MM-DD` 로. 없으면 생략.
   - `bucket`: 업무 관련이면 `work`, 개인이면 `personal`. **판단이 애매한 줄만** 사용자에게 한 번 묻는다.
   - `tags`: 눈에 띄는 주제어 몇 개(선택).
3. 각 줄을 **검증된 CLI 로** 기록한다 (YAML 직접 편집 금지 — slug·created·검증을 CLI 가 책임진다):
   ```
   node C:/Projects/samwise-tool/bin/samwise.mjs item add \
     --title "<제목>" --type <idea|task> --bucket <personal|work> \
     [--priority p0|p1|p2|p3] [--due YYYY-MM-DD] [--status open|someday] [--tags a,b]
   ```
   - 종료코드가 0 이 아니면(검증 실패) 오류 메시지를 보고 인자를 고쳐 다시 실행한다.
   - **item add 가 성공한 줄은 곧바로** `node C:/Projects/samwise-tool/bin/samwise.mjs triage resolve "<그 줄 원문 그대로>"` **로 스냅샷에서 제거한다.** (이래야 중단·재개 시 이미 처리한 줄이 다른 slug 로 중복 등록되지 않는다 — idempotent.)
   - 도저히 분류 못 할 줄은 resolve 하지 않고 그대로 둔다 → 아래 `end` 가 inbox 로 되돌려 다음 정리로 미룬다.
4. 스냅샷을 닫는다: `node C:/Projects/samwise-tool/bin/samwise.mjs triage end`.
   - 스냅샷에 남은(미처리) 줄을 inbox.md 로 되돌린 뒤 스냅샷 파일(inbox.triage)을 삭제한다. 그 사이 들어온 새 캡처는 그대로 보존된다.
   - (중단돼 `end` 를 못 불렀으면, 다음 `triage begin` 이 미처리 줄만 이어받는다 — 처리된 줄은 이미 resolve 로 빠져 중복이 없다.)
5. `node C:/Projects/samwise-tool/bin/samwise.mjs lint` 를 돌려 스키마·대응을 확인한다.
   문제가 나오면 고친 뒤 다시 lint. `lint: OK` 여야 정리 완료.
6. 요약: "정리 N건 (personal M, work K). 애매해서 물은 것 X건." 을 보고한다.

## help

위 인자 분기를 짧게 안내한다.

## 규칙

- 캡처는 절대 느려지면 안 된다 — triage 로 미루고 add 는 항상 즉시.
- 사용자에게 되묻기는 **버킷이 애매한 줄만**. 나머지는 알아서 판정.
- 항목 추가는 반드시 `item add` CLI 로(직접 YAML 편집 금지). 상기에서 status 변경 등 부득이 레지스트리를 손으로 편집한 뒤에는 항상 lint 로 마무리.
````

- [ ] **Step 2: 전역 스킬 디렉토리에 설치(사본)**

Run:
```bash
mkdir -p "/c/Users/demo-user/.claude/skills/samwise"
cp /c/Projects/samwise-tool/skills/samwise/SKILL.md "/c/Users/demo-user/.claude/skills/samwise/SKILL.md"
```
Expected: 사본 생성. (이후 스킬 수정 시 재복사. 심볼릭 링크는 Windows 권한 이슈로 사본 사용.)

- [ ] **Step 3: 커밋**

```bash
cd /c/Projects/samwise-tool
git add skills/samwise/SKILL.md
git commit -m "feat: /samwise 스킬 (triage·summary·help)"
```

---

## Task 12: 데이터 폴더 초기화 + README + 전체 검증

**Files:**
- Create: `/c/Projects/samwise-tool/README.md`

- [ ] **Step 1: 데이터 폴더 초기화**

Run (**비파괴 — 이미 있는 파일은 절대 덮어쓰지 않는다**):
```bash
H="/c/Users/demo-user/samwise"
mkdir -p "$H/personal/items" "$H/work/items"
[ -f "$H/inbox.md" ] || printf '' > "$H/inbox.md"
[ -f "$H/personal/items.yaml" ] || printf '[]\n' > "$H/personal/items.yaml"
[ -f "$H/work/items.yaml" ] || printf '[]\n' > "$H/work/items.yaml"
```
Expected: 없던 파일만 생성, 기존 캡처·레지스트리는 보존.

- [ ] **Step 2: README 작성**

```markdown
# Samwise

개인 아이디어·플랜 비서. 대충 던지면 기록·정리하고, 방치된 중장기 항목을 매일 먼저 상기한다.

## 설치

```
cd C:\Projects\samwise-tool
npm install
npm link            # 전역 `samwise` 명령
```

데이터 폴더: `SAMWISE_HOME`(기본 `~/samwise` = `C:\Users\demo-user\samwise`).

## 쓰기

- 캡처(어디서든): `samwise add "내년에 SaaS 하나 만들어보고 싶다. 급한 건 아님."`
- 정리: Claude Code 에서 `/samwise triage`
- 상기: `/samwise` 또는 `samwise summary` (매일 첫 세션엔 자동 — SessionStart hook)

## 범위

기반(캡처·정리·상기·lint)만 구현됨. 조사·프로토타입·큐 드레인·git push 는 후속 계획.

## 개발

`npm test` — 전체 테스트.
```

- [ ] **Step 3: SessionStart hook 전역 등록 (기존 hooks 덮어쓰기 금지)**

`C:\Users\demo-user\.claude\settings.json` 에는 이미 pre-commit 등 다른 hook 이 있을 수 있다. **전체 블록으로 교체하지 말고**, `hooks.SessionStart` **배열에 원소 하나를 append** 한다.

이 `settings.json` 의 `hooks` 는 **이벤트명으로 키잉된 객체**이고, 각 이벤트 배열의 원소는 `{ "hooks": [ { "type", "command" } ] }` **그룹 객체**다(기존 PreToolUse·Stop 등과 같은 형태). 배열이 아니다.

절차:
1. `settings.json` 을 읽는다. `hooks`(객체) 키가 없으면 `{}`, `hooks.SessionStart`(배열) 가 없으면 `[]` 로 만든다. **다른 이벤트 키(PreToolUse, Stop 등)와 기존 SessionStart 원소는 절대 건드리지 않는다.**
2. 기존 `hooks.SessionStart` 배열 원소들 중 이미 아래 command 를 가진 게 있으면 중복 추가하지 않는다.
3. 없으면 아래 **그룹 객체 하나만** `hooks.SessionStart` 배열 끝에 append 한다:

```json
{
  "hooks": [
    { "type": "command", "command": "node C:/Projects/samwise-tool/hooks/session-start.mjs" }
  ]
}
```

   즉 최종 형태는 다음과 같다(기존 항목은 생략):

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [ { "type": "command", "command": "node C:/Projects/samwise-tool/hooks/session-start.mjs" } ] }
    ]
  }
}
```

4. 저장 후 JSON 유효성 확인: `node -e "JSON.parse(require('fs').readFileSync(process.env.USERPROFILE + '/.claude/settings.json','utf8')); console.log('settings.json OK')"`

(설정 편집은 `update-config` 스킬을 써도 된다 — 그 경우에도 "SessionStart 배열에 **그룹 객체** append, 다른 키 보존" 규칙은 동일.)

- [ ] **Step 4: 전체 테스트 통과 확인**

Run: `cd /c/Projects/samwise-tool && npm test`
Expected: 모든 테스트 PASS (config·schema·store·slug·add·item·summary·lint·cli·daymark).

- [ ] **Step 5: 엔드투엔드 스모크**

Run:
```bash
samwise add "내년에 SaaS 하나 만들어보고 싶다. 급한 건 아님."
cat "/c/Users/demo-user/samwise/inbox.md"
samwise summary
samwise lint
```
Expected: inbox 에 한 줄 기록됨. summary 는 아직 비어 있으니 안내 메시지. lint OK.
(triage 는 Claude Code 에서 `/samwise triage` 로 별도 확인 — inbox 줄이 personal/items.yaml 로 이동하고 lint OK.)

- [ ] **Step 6: 커밋**

```bash
cd /c/Projects/samwise-tool
git add README.md
git commit -m "docs: README + 데이터 폴더 초기화"
```

---

## 후속 계획 (이 계획 범위 밖)

- **계획 2 — 에스컬레이션:** `/samwise research <slug>`(WebSearch → 세부 파일에 요약·출처), `/samwise prototype <slug>`(기존 `/prototype` 스킬 → `items/<slug>/prototype/`), 세부 파일 파일→폴더 자동 승격.
- **계획 3 — 큐·자리 비움 드레인:** `queued` 큐 모델, `/samwise work`(즉시 소진), `/samwise 퇴근`(백그라운드·재개 가능 idempotent 드레인), 다음 날 요약의 처리 결과 보고.
- **계획 4 — git 동기화:** personal→GitHub·work→업무용 Git 저장소, bot 무인 커밋·push, 무인 실행 권한 범위.

## 자체 점검 결과 (작성자)

- **스펙 커버리지:** 캡처(Task 5·9)·정리(Task 11)·상기+2주 방치(Task 7·10·11)·버킷 분리(Task 1·3·6)·스키마+lint(Task 2·8)·SessionStart(Task 10·12) 모두 태스크 존재. 조사·프로토타입·큐·push 는 의도적으로 후속 계획으로 분리(스펙 10절 MVP 경계와 일치).
- **placeholder:** 각 코드 스텝에 실제 코드 포함, "적절히 처리" 류 없음.
- **타입 일관성:** `runItemAdd`(item.mjs)·`buildSummary`(summary.mjs)·`lintStores`(lint.mjs)·`isFirstRunToday`/`markSummarized`(daymark.mjs)·`beginTriageSnapshot`/`resolveTriageLine`/`endTriageSnapshot`(store.mjs)·`nextSlug`(slug.mjs) 시그니처가 호출부(hook·cli·skill)와 일치. 레지스트리 항목 필드명이 schema·store·summary·lint 전반에서 동일.
- **알려진 한계(의도적):** 레지스트리 쓰기는 read-modify-write 이며 파일 잠금이 없다. 단일 사용자·단일 기계 MVP 라 동시 쓰기 경합 위험은 낮게 본다. 다중 기계·무인 드레인이 들어오는 후속 계획(git 동기화·큐)에서 원자적 쓰기/잠금을 다룬다.

## dual-review 반영 (2026-07-15, codex × claude)

- **[HIGH] shebang 첫 줄** — Task 9(bin)·Task 10(hook): shebang 을 1번째 줄로, hook 은 shebang 제거. (해결)
- **[HIGH] UTC→로컬 날짜** — Task 1 에 `today()`/`nowStamp()` 추가, `appendInbox`·`runItemAdd`·`runSummary`·hook 이 로컬 날짜 사용. KST 하루 경계가 자정에 정렬. (해결)
- **[HIGH] triage 가 검증 경로 우회** — Task 9 CLI 에 `item add` 서브명령 추가, Task 11 triage 가 이를 호출(YAML 직접 편집 금지). (해결)
- **[MEDIUM] readRegistry 가 비-배열/파싱오류를 조용히 삼킴** — 던지도록 바꾸고 lint 가 잡아 보고. (해결)
- **[MEDIUM] clearInbox 전체 truncate 로 캡처 유실** — (1차) `writeInbox(lines)` 로 처리한 줄만 제거. **→ 2차에서 스냅샷 방식으로 대체(아래 참조).**
- **[MEDIUM] settings.json 병합 모호** — Task 12 Step 3 을 "SessionStart 배열에 원소 append, 기존 보존"으로 구체화. (해결)
- **[MEDIUM] done+queued 항목 재노출** — `buildSummary` 의 큐 필터에 `status !== 'done'` 추가. (해결)
- **[MEDIUM] runItemAdd 동시 경합** — 단일 사용자 MVP 로 수용, 위 "알려진 한계"에 명시. (수용)

## dual-review 2차 반영 (2026-07-15, codex × claude)

1차 수정본을 재검토해 아래를 추가로 고쳤다.

- **[HIGH] settings.json 예시 JSON 스키마 오류(1차 수정이 만든 regression)** — 실제 `hooks` 는 이벤트 키 객체 + 그룹 객체 원소다. Task 12 Step 3 을 그룹 객체 append 로 정정하고 최종 형태까지 명시. (해결)
- **[HIGH] 데이터 초기화가 기존 파일 truncate** — Task 12 Step 1 을 `[ -f ] ||` 비파괴 생성으로. (해결)
- **[HIGH/MEDIUM] hook 이 요약 실패 전에 마킹 + readRegistry throw 가 런타임 read 크래시** — daymark 를 `isFirstRunToday`(확인) + `markSummarized`(성공 후 마킹)로 분리, hook·runSummary 를 try/catch 로 방어(hook 은 세션 방해 없이 안내만, 실패 시 마킹 안 함 → 다음 세션 재시도). (해결)
- **[HIGH] inbox 같은-분 동일 문구 중복 삭제** — 내용 매칭 제거 방식을 폐기하고, `triage begin/end`(원자적 rename 스냅샷)으로 교체. rename 이후 캡처는 새 inbox 로 가 삭제 대상이 될 수 없음. `writeInbox` 는 제거. (해결)
- **[NIT] overdue p1 이 "기한 지남"·"오늘 우선" 중복 노출** — `focus` 가 overdue·dueSoon 을 제외. (해결)

## dual-review 3차 반영 (2026-07-15, codex × claude)

2차 수정본 재검토: claude 는 나머지 전부 LGTM, 아래 한 건만 갈렸다(codex HIGH / claude LOW). 같은 결함을 둘 다 지목해 수정.

- **[HIGH/LOW] triage 스냅샷 재개가 idempotent 하지 않아 중단 후 재실행 시 중복 등록** — 처리 성공 줄을 `resolveTriageLine`(CLI `triage resolve`)로 스냅샷에서 즉시 제거하고, `endTriageSnapshot`은 남은 미처리 줄을 inbox 로 되돌린 뒤 삭제하도록 변경. 재개 시 미처리 줄만 남아 진짜 idempotent. (해결)
- **[NIT] cli.test 이름이 동작과 불일치** — 테스트명 정정. (해결)
