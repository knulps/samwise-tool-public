# samwise 에스컬레이션 (계획 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/samwise research <slug>` · `/samwise prototype <slug>` 즉시 실행과, 대화 중 조사·프로토타입 요청을 `queued` 로 표시하는 흐름을 완성한다.

**Architecture:** 결정적 부분(큐 필드 변경, 세부 파일 생성·경로)은 Node CLI 로 만들고, 지능(조사 내용·프로토타입 구현)은 SKILL.md 절차로 Claude 가 수행한다. 조사 결과는 `items/<slug>.md` 세부 파일에, 프로토타입은 `<bucket>/prototypes/<slug>/` 에 쌓인다. 스펙 §4·§6·§7 의 에스컬레이션 사다리 부분이다.

**Tech Stack:** Node ESM, node:test, 기존 store/schema/lock 재사용. 의존성 추가 없음.

**전제 (정찰로 확인됨):**
- 레지스트리 파일은 `<SAMWISE_HOME>/<bucket>/items.yaml` (스펙의 items.md 아님) — `readRegistry`/`writeRegistry` 로만 접근.
- `item add --queued research|prototype` 는 이미 있다. 없는 것: 기존 항목의 queued 변경, 세부 파일 헬퍼.
- `writeRegistry` 는 내부에서 `withLock` 을 잡고, 같은 프로세스 재진입은 통과된다.
- 테스트 격리: `beforeEach` 에서 `process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-<이름>-'))`.
- 요약(summary)·웹 보드의 큐 표시는 이미 있으므로 손대지 않는다.

---

### Task 1: setQueued — 기존 항목의 큐 표시 변경

**Files:**
- Create: `src/lib/queue.mjs`
- Test: `test/queue.test.mjs`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
// test/queue.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setQueued } from '../src/lib/queue.mjs';
import { readRegistry, writeRegistry } from '../src/lib/store.mjs';

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-queue-'));
});

function seed(bucket, slug, over = {}) {
  writeRegistry(bucket, [
    { title: '제목', slug, type: 'idea', status: 'open', bucket, created: '2026-08-01', queued: null, ...over },
  ]);
}

test('setQueued 는 personal 항목에 큐를 표시한다', () => {
  seed('personal', 'a-idea');
  const r = setQueued('a-idea', 'research');
  assert.equal(r.code, 0);
  assert.equal(r.bucket, 'personal');
  assert.equal(readRegistry('personal')[0].queued, 'research');
});

test('setQueued 는 work 버킷도 찾는다', () => {
  seed('work', 'b-task');
  const r = setQueued('b-task', 'prototype');
  assert.equal(r.code, 0);
  assert.equal(readRegistry('work')[0].queued, 'prototype');
});

test('setQueued 는 null 로 해제한다', () => {
  seed('personal', 'c-idea', { queued: 'research' });
  const r = setQueued('c-idea', null);
  assert.equal(r.code, 0);
  assert.equal(readRegistry('personal')[0].queued, null);
});

test('없는 slug 는 not-found 오류', () => {
  seed('personal', 'exists');
  const r = setQueued('ghost', 'research');
  assert.equal(r.code, 1);
  assert.deepEqual(r.errors, ['not-found:ghost']);
});

test('잘못된 kind 는 검증 오류 (레지스트리 안 건드림)', () => {
  seed('personal', 'd-idea');
  const r = setQueued('d-idea', 'banana');
  assert.equal(r.code, 1);
  assert.deepEqual(r.errors, ['queued:banana']);
  assert.equal(readRegistry('personal')[0].queued, null);
});

test('다른 항목은 건드리지 않는다', () => {
  writeRegistry('personal', [
    { title: 'A', slug: 'aa', type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: null },
    { title: 'B', slug: 'bb', type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: 'prototype' },
  ]);
  setQueued('aa', 'research');
  const items = readRegistry('personal');
  assert.equal(items.find((i) => i.slug === 'bb').queued, 'prototype');
});
```

- [ ] **Step 2: 실패 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/queue.test.mjs`
Expected: FAIL — `Cannot find module '.../src/lib/queue.mjs'`

- [ ] **Step 3: 최소 구현**

```js
// src/lib/queue.mjs
// 이미 등록된 항목의 queued 표시를 바꾼다. 추가 시점 지정은 item add --queued 가 담당.
import { readRegistry, writeRegistry } from './store.mjs';
import { QUEUED } from './schema.mjs';

// kind: 'research' | 'prototype' | null(해제)
export function setQueued(slug, kind) {
  if (kind !== null && !QUEUED.includes(kind)) return { code: 1, errors: [`queued:${kind}`] };
  for (const bucket of ['personal', 'work']) {
    const items = readRegistry(bucket);
    const it = items.find((i) => i.slug === slug);
    if (!it) continue;
    it.queued = kind;
    writeRegistry(bucket, items); // 내부에서 잠금
    return { code: 0, bucket, slug };
  }
  return { code: 1, errors: [`not-found:${slug}`] };
}
```

- [ ] **Step 4: 통과 확인**

Run: `node --test test/queue.test.mjs`
Expected: PASS (6/6)

- [ ] **Step 5: 전체 테스트 + 커밋**

Run: `node --test` — 전부 통과 확인 후:
```bash
git add src/lib/queue.mjs test/queue.test.mjs
git commit -m "feat: 기존 항목의 queued 표시 변경 (setQueued)"
```

---

### Task 2: 세부 파일 헬퍼 — detailPath · ensureDetail

**Files:**
- Create: `src/lib/detail.mjs`
- Test: `test/detail.test.mjs`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
// test/detail.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detailPath, ensureDetail } from '../src/lib/detail.mjs';
import { itemsDir } from '../src/lib/config.mjs';

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-detail-'));
});

test('detailPath 는 기본으로 items/<slug>.md', () => {
  assert.equal(detailPath('personal', 'my-idea'), path.join(itemsDir('personal'), 'my-idea.md'));
});

test('폴더형으로 승격된 항목은 items/<slug>/note.md', () => {
  const dir = path.join(itemsDir('personal'), 'grown');
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(detailPath('personal', 'grown'), path.join(dir, 'note.md'));
});

test('ensureDetail 은 없으면 제목 뼈대로 만들고 경로를 준다', () => {
  const p = ensureDetail('personal', 'fresh', '새 아이디어');
  assert.equal(p, detailPath('personal', 'fresh'));
  assert.equal(fs.readFileSync(p, 'utf8'), '# 새 아이디어\n');
});

test('ensureDetail 은 이미 있으면 내용을 건드리지 않는다', () => {
  const p = ensureDetail('personal', 'kept', '제목');
  fs.appendFileSync(p, '\n## 조사 (2026-08-04)\n내용\n');
  const before = fs.readFileSync(p, 'utf8');
  ensureDetail('personal', 'kept', '다른 제목');
  assert.equal(fs.readFileSync(p, 'utf8'), before);
});

test('폴더형에도 ensureDetail 이 note.md 를 만든다', () => {
  const dir = path.join(itemsDir('work'), 'folder-item');
  fs.mkdirSync(dir, { recursive: true });
  const p = ensureDetail('work', 'folder-item', '큰 항목');
  assert.equal(p, path.join(dir, 'note.md'));
  assert.ok(fs.existsSync(p));
});
```

- [ ] **Step 2: 실패 확인**

Run: `node --test test/detail.test.mjs`
Expected: FAIL — `Cannot find module '.../src/lib/detail.mjs'`

- [ ] **Step 3: 최소 구현**

```js
// src/lib/detail.mjs
// 세부 파일(항목 본문)의 위치 규칙 하나로 통일한다.
// 기본은 items/<slug>.md, 폴더로 승격된 항목(items/<slug>/)은 그 안의 note.md.
import fs from 'node:fs';
import path from 'node:path';
import { itemsDir } from './config.mjs';

export function detailPath(bucket, slug) {
  const dir = path.join(itemsDir(bucket), slug);
  try {
    if (fs.statSync(dir).isDirectory()) return path.join(dir, 'note.md');
  } catch {
    // 폴더 없음 — 파일형
  }
  return path.join(itemsDir(bucket), `${slug}.md`);
}

export function ensureDetail(bucket, slug, title) {
  const p = detailPath(bucket, slug);
  if (!fs.existsSync(p)) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, `# ${title}\n`, 'utf8');
  }
  return p;
}
```

- [ ] **Step 4: 통과 확인**

Run: `node --test test/detail.test.mjs`
Expected: PASS (5/5)

- [ ] **Step 5: 전체 테스트 + 커밋**

Run: `node --test` — 전부 통과 확인 후:
```bash
git add src/lib/detail.mjs test/detail.test.mjs
git commit -m "feat: 세부 파일 경로·생성 헬퍼 (detailPath/ensureDetail)"
```

---

### Task 3: CLI 배선 — `item queue` · `item detail`

**Files:**
- Create: `src/commands/queue-cli.mjs` (runItemQueue, runItemDetail)
- Modify: `bin/samwise.mjs` — `case 'item'` 분기와 usage 문자열
- Test: `test/cli.test.mjs` 에 케이스 추가 (기존 execFileSync 패턴 그대로)

- [ ] **Step 1: 실패하는 테스트 작성** — `test/cli.test.mjs` 끝에 추가. 파일 상단의 기존 헬퍼(CLI 경로 상수, env 주입 run 헬퍼)를 그대로 재사용한다. 기존 헬퍼 이름이 다르면 그 이름에 맞춘다.

```js
test('item queue 는 기존 항목에 큐를 표시하고 해제한다', () => {
  run(['item', 'add', '--title', '큐 대상', '--type', 'idea']);
  const slug = /* items.yaml 에서 방금 만든 slug 를 읽는다: readRegistry('personal')[0].slug 패턴 — 기존 테스트가 registry 를 읽는 방식을 따른다 */;
  const r1 = run(['item', 'queue', '--slug', slug, '--set', 'research']);
  assert.equal(r1.status, 0);
  // items.yaml 확인: queued === 'research'
  const r2 = run(['item', 'queue', '--slug', slug, '--set', 'none']);
  assert.equal(r2.status, 0);
  // items.yaml 확인: queued === null
});

test('item queue 는 없는 slug 면 실패한다', () => {
  const r = run(['item', 'queue', '--slug', 'ghost', '--set', 'research']);
  assert.notEqual(r.status, 0);
});

test('item detail 은 세부 파일을 만들고 절대경로를 출력한다', () => {
  run(['item', 'add', '--title', '세부 대상', '--type', 'idea']);
  const slug = /* 위와 동일하게 획득 */;
  const r = run(['item', 'detail', '--slug', slug]);
  assert.equal(r.status, 0);
  const p = r.stdout.trim();
  assert.ok(path.isAbsolute(p));
  assert.ok(fs.existsSync(p));
  assert.match(fs.readFileSync(p, 'utf8'), /^# 세부 대상/);
});

test('item detail 은 없는 slug 면 실패한다', () => {
  const r = run(['item', 'detail', '--slug', 'ghost']);
  assert.notEqual(r.status, 0);
});
```

(`run` 헬퍼가 없다면 기존 cli.test.mjs 의 execFileSync 호출 형태를 그대로 복사해 쓴다. stdout 캡처와 status 를 반환해야 한다.)

- [ ] **Step 2: 실패 확인**

Run: `node --test test/cli.test.mjs`
Expected: FAIL — `item queue` 가 usage 출력 후 exit 1 이므로 status 불일치로 실패

- [ ] **Step 3: 구현**

```js
// src/commands/queue-cli.mjs
// item queue / item detail — 스킬이 검증된 경로로만 파일을 다루게 하는 창구.
import { setQueued } from '../lib/queue.mjs';
import { readAllItems } from '../lib/store.mjs';
import { ensureDetail } from '../lib/detail.mjs';

// --set research|prototype|none
export function runItemQueue(opts) {
  const raw = opts.set;
  if (raw !== 'research' && raw !== 'prototype' && raw !== 'none') {
    console.error('samwise: --set 은 research|prototype|none 이어야 합니다');
    return 1;
  }
  if (!opts.slug) {
    console.error('samwise: --slug 가 필요합니다');
    return 1;
  }
  const r = setQueued(opts.slug, raw === 'none' ? null : raw);
  if (r.code !== 0) {
    console.error(`samwise: ${r.errors.join(', ')}`);
    return 1;
  }
  console.log(`queued: ${r.slug} → ${raw}`);
  return 0;
}

export function runItemDetail(opts) {
  if (!opts.slug) {
    console.error('samwise: --slug 가 필요합니다');
    return 1;
  }
  const it = readAllItems().find((i) => i.slug === opts.slug);
  if (!it) {
    console.error(`samwise: not-found:${opts.slug}`);
    return 1;
  }
  console.log(ensureDetail(it.bucket, it.slug, it.title));
  return 0;
}
```

`bin/samwise.mjs` 의 `case 'item'` 안에서 `sub === 'queue'` → `runItemQueue(flags)`, `sub === 'detail'` → `runItemDetail(flags)` 로 분기. usage 문자열에 두 줄 추가:
```
  samwise item queue --slug <slug> --set research|prototype|none
  samwise item detail --slug <slug>
```

- [ ] **Step 4: 통과 확인**

Run: `node --test test/cli.test.mjs`
Expected: PASS

- [ ] **Step 5: 전체 테스트 + 커밋**

Run: `node --test` — 전부 통과 확인 후:
```bash
git add src/commands/queue-cli.mjs bin/samwise.mjs test/cli.test.mjs
git commit -m "feat: item queue·item detail CLI"
```

---

### Task 4: SKILL.md — research·prototype·큐 표시 절차

**Files:**
- Modify: `skills/samwise/SKILL.md`

코드 없음 — 스킬 절차 문서다. 아래 내용을 반영한다:

- [ ] **Step 1: 인자 분기 갱신** — `research <slug>` · `prototype <slug>` 를 지원 목록으로 옮기고, `work`/`퇴근` 만 "다음 단계" 안내로 남긴다.

- [ ] **Step 2: `## 조사 (research <slug>)` 절 추가** — 절차:
  1. `node C:/Projects/samwise-tool/bin/samwise.mjs item detail --slug <slug>` 로 세부 파일 경로 확보 (실패하면 slug 오타 — 요약에서 slug 확인 유도).
  2. WebSearch/WebFetch 로 조사. 항목 제목·본문에서 조사 질문을 뽑는다.
  3. 세부 파일에 `## 조사 (YYYY-MM-DD)` 섹션을 append — 요지 몇 문단 + 출처 링크 목록. 기존 내용은 지우지 않는다.
  4. `item queue --slug <slug> --set none` 으로 큐 해제 (큐에 없던 항목이어도 무해).
  5. `samwise lint` 로 마무리.

- [ ] **Step 3: `## 프로토타입 (prototype <slug>)` 절 추가** — 절차:
  1. `item detail` 로 세부 파일 경로 확보.
  2. 프로토타입은 `<SAMWISE_HOME>/<bucket>/prototypes/<slug>/` 폴더에 만든다 (bucket 은 item detail 경로에서 알 수 있다). throwaway 성격 — `/prototype` 스킬이 쓸 수 있으면 활용하고, 없으면 최소 동작 예제를 직접 만든다.
  3. 세부 파일에 `## 프로토타입 (YYYY-MM-DD)` 섹션 append — 폴더 상대경로, 실행 방법 한 줄, 확인한 것/남은 것.
  4. `item queue --slug <slug> --set none` → `samwise lint`.

- [ ] **Step 4: 큐 표시 규칙 추가** — 정리(triage)·대화 중:
  - 새 캡처 정리 중 "조사해 줘/알아봐 줘" 말투면 `item add ... --queued research`, "만들어 봐/프로토타입" 말투면 `--queued prototype`.
  - 이미 등록된 항목을 다시 언급하며 조사/프로토타입을 원하면 `item queue --slug <slug> --set ...`.
  - 즉시 실행을 명시적으로 원할 때(`지금 조사해 줘`)만 그 자리에서 research/prototype 절차를 돈다. 아니면 큐 표시만 하고 "여유 창구(퇴근/work)에서 처리됩니다" 라고 알린다.

- [ ] **Step 5: 커밋**

```bash
git add skills/samwise/SKILL.md
git commit -m "feat: SKILL research·prototype 절차와 큐 표시 규칙"
```

---

## Self-Review 결과

- 스펙 §6 research/prototype 명령 → Task 3·4. §7 queued 표시 → Task 1·3·4. §5.1 폴더 승격 경로 규칙 → Task 2 (승격 자동화 자체는 스펙이 "커지면"으로 미룸 — 경로 규칙만 선반영, YAGNI).
- summary·웹 큐 표시는 기존 기능 재사용, 본 계획 범위 아님.
- Task 3 테스트의 slug 획득 부분은 기존 cli.test.mjs 패턴을 따르라는 지시로 대체 — 구현자가 파일을 열면 바로 보인다.
