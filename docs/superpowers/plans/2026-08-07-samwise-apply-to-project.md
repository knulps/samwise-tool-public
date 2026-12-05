# samwise 프로젝트 반영(인계 세션) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) 문법.

**Goal:** 조사·프로토타입이 끝난 항목의 결과를 **그 항목의 작업 폴더에서 새로 띄운 Claude 세션**이 실제 프로젝트에 반영하게 한다. 보드 작업물 뷰의 `프로젝트에 반영` 버튼 한 번으로 세션이 뜨고, 반영이 끝나면 세부 파일에 `## 반영` 이 남아 카드에 `✓ 반영됨` 배지가 붙는다.

**Architecture:** 보드는 명령을 조립해 `wt.exe -d <작업 폴더> cmd /k claude -n "<bucket>:<slug> 반영" "/samwise apply <bucket>:<slug>"` 로 **대화형** 세션 하나를 띄우는 데까지만 관여한다. 실제 반영 절차(세부 파일·프로토타입 폴더 읽기 → 계획 승인 → 코드 반영 → `## 반영` 기록)는 SKILL.md 의 새 모드 `apply` 가 그 세션 안에서 사람 감독 아래 수행한다. 긴 인계문을 인자로 넘기지 않는 이유는 cmd.exe 따옴표 규칙 때문이다(`drain-run.mjs` 의 `winQuote`·`windowsVerbatimArguments` 로 이미 한 번 겪은 문제) — 넘기는 건 검증된 문자만 든 짧은 한 줄이고, 인계할 내용은 스킬 문서가 들고 있다.

**Tech Stack:** Node 20 (ESM, 의존성 없음), `node:test` + `node:assert/strict`, 브라우저 표준 DOM(빌드 도구 없음).

**전제 (정찰로 확인됨):**
- `detailSections`(`src/lib/detail.mjs:26-49`)는 `RESEARCHED`/`PROTOTYPED` 정규식으로 `{researched, prototyped}` 를 돌려주고 mtime+size 캐시를 쓴다. 캐시 값은 객체째 저장되므로 키를 늘리면 그대로 따라온다.
- `withProgress`(`src/lib/api.mjs:80-97`)가 `...detailSections(i.bucket, i.slug)` 로 펼쳐 얹는다 — **detail.mjs 에 키를 하나 더하면 API 항목에 자동으로 실린다.**
- 항목에는 이미 `project`(작업 폴더, `PATCHABLE` 에 있는 **사용자 자유 입력 필드**)와 `session`(그 폴더에서 도는 세션, `withSession` — `src/lib/api.mjs:52-78`)이 붙어 있다.
- `findItem`(`src/commands/serve.mjs:110-113`)은 레지스트리에 실제 있는 항목만 돌려준다. 경로·명령 조립에는 **찾은 항목의 값**을 쓰고 요청 문자열은 대조에만 쓴다는 규칙이 이 파일 전체에 깔려 있다.
- `openTerminal`(`src/commands/serve.mjs:381-392`)이 `wt.exe` 를 배열 인자로 띄우고, 실패하면 `child.on('error')` 에서 `cmd /c start` 문자열 조립으로 물러선다. 새 세션 띄우기는 이 함수와 같은 모양을 따른다.
- `test/serve.test.mjs:320-322` 에 명시된 기존 결정: **spawn 을 건너뛰는 환경변수 스위치는 넣지 않는다**(실제 창이 안 뜨는 고장을 스위치가 가린다). 그래서 이 계획은 인자 조립을 순수 함수로 빼서 단위 테스트하고, spawn 자체는 `open-prototype` 과 마찬가지로 막는 쪽(거절 경로)만 검증한다.
- 작업물 뷰는 `fillWorkView`(`web/app.js:1064-1097`)이고 `#workview > button`(`web/app.css:346-349`)이 직계 자식 버튼을 이미 꾸민다. `프로토타입 폴더 열기` 버튼이 그 자리에 있다.
- 배지는 `makeEscBadge`(`web/app.js:288-311`), 완료 표식은 `.badge.esc-done`(`web/app.css:326`).
- 갱신 감지는 `signature()`(`web/app.js:131-150`)의 items 투영과 `makeWorkView` 의 `detailCache` 키(`web/app.js:1050`)에 걸려 있다. **registry(rev) 밖에서 바뀌는 새 표식은 두 곳에 다 넣어야 화면이 따라온다.**
- 세션 목록 항목의 모양(`readSessions`, `src/lib/sessions.mjs:159-202`): `{sessionId, pid, cwd, name, title, status, awaitingUser, ...}`. `isUnder(cwd, root)`(`src/lib/sessions.mjs:30`)로 하위 폴더까지 잡는다.
- 테스트 격리 규약(`test/serve.test.mjs:14-20`): `SAMWISE_HOME`·`CLAUDE_CONFIG_DIR` 를 임시 폴더로 돌린다. `freePort()` → `createServer(port)` → `listen` 순서를 지켜야 `hostOk` 를 통과한다.

---

### Task 1 (백엔드): `detailSections` 에 `applied` 추가

**Files:**
- Modify: `src/lib/detail.mjs:23-24, 33, 41`
- Test: `test/detail.test.mjs`

- [ ] **Step 1: 실패하는 테스트 작성**

`test/detail.test.mjs` 끝에 추가:

```js
test('detailSections 는 반영 구획을 알려준다', () => {
  const p = ensureDetail('personal', 'applied-item', '제목');
  fs.appendFileSync(p, '\n## 반영 (2026-08-07)\n- 대상: C:\\proj\\x\n');
  assert.deepEqual(detailSections('personal', 'applied-item'), {
    researched: false, prototyped: false, applied: true,
  });
});

test('detailSections 는 본문에 스친 반영 언급에 속지 않는다', () => {
  const p = ensureDetail('personal', 'applied-mention', '제목');
  fs.appendFileSync(p, '\n반영은 나중에 한다. ## 반영예정 이라는 줄\n');
  assert.equal(detailSections('personal', 'applied-mention').applied, false);
});
```

- [ ] **Step 2: 테스트를 돌려 실패를 확인**

Run: `node --test test/detail.test.mjs`
Expected: FAIL — 반환 객체에 `applied` 키가 없어 `deepEqual` 이 어긋난다.

기존 `detailSections` 테스트도 `{researched, prototyped}` 만으로 `deepEqual` 하고 있어 같이 깨진다. 다음 단계에서 함께 고친다.

- [ ] **Step 3: 구현**

`src/lib/detail.mjs` 의 정규식 옆에 한 줄 추가:

```js
const RESEARCHED = /^## 조사(\s|\(|$)/m;
const PROTOTYPED = /^## 프로토타입(\s|\(|$)/m;
// 반영: 그 결과를 실제 프로젝트에 옮긴 기록. 카드의 `✓ 반영됨` 배지가 이걸 본다.
const APPLIED = /^## 반영(\s|\(|$)/m;
```

두 곳의 반환값에 키를 더한다:

```js
  } catch {
    return { researched: false, prototyped: false, applied: false };
  }
```

```js
  let flags = { researched: false, prototyped: false, applied: false };
  try {
    const text = fs.readFileSync(p, 'utf8');
    flags = {
      researched: RESEARCHED.test(text),
      prototyped: PROTOTYPED.test(text),
      applied: APPLIED.test(text),
    };
  } catch {
```

- [ ] **Step 4: 기존 테스트의 기대값도 새 모양에 맞춘다**

`test/detail.test.mjs` 의 기존 `deepEqual` **네 곳**(49·51·55·61행)에 `applied: false` 를 더한다 — 예: `{ researched: true, prototyped: false }` → `{ researched: true, prototyped: false, applied: false }`. `test/api.test.mjs` 는 `it.researched` 처럼 개별 키만 보므로 손댈 곳이 없다.

- [ ] **Step 5: 테스트 통과 확인**

Run: `node --test test/detail.test.mjs test/api.test.mjs`
Expected: PASS

- [ ] **Step 6: 커밋**

```bash
git add src/lib/detail.mjs test/detail.test.mjs
```

```bash
git commit -m "feat: 세부 파일의 '## 반영' 구획을 진행 표식으로 인식"
```

---

### Task 2 (백엔드): `/api/apply-item` — 작업 폴더에 반영 세션 띄우기

**Files:**
- Modify: `src/commands/serve.mjs` (import 줄, 라우트 추가, `applyArgs`·`cwdSafe`·`openApplySession` 추가)
- Test: `test/serve.test.mjs`

`openTerminal` 과 같은 자리(파일 아래쪽 spawn 유틸 구역)에 둔다.

- [ ] **Step 1: 실패하는 테스트 작성**

`test/serve.test.mjs` 상단 import 에 `applyArgs`·`cwdSafe` 를 더한다:

```js
import { createServer, applyArgs, cwdSafe } from '../src/commands/serve.mjs';
```

파일 끝에 추가:

```js
const applyPost = (base, body) =>
  fetch(`${base}/api/apply-item`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

// 프로젝트 폴더로 쓸 수 있는 임시 폴더 (SAMWISE_HOME 과 겹치지 않게 따로 만든다)
function tmpProject() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sw-proj-'));
}

test('applyArgs 는 검증된 문자만으로 wt 인자를 만든다', () => {
  const args = applyArgs('C:\\proj\\x', 'personal', '2026-07-15-01');
  assert.deepEqual(args, [
    '-d', 'C:\\proj\\x', 'cmd', '/k', 'claude',
    '-n', 'personal:2026-07-15-01 반영',
    '/samwise apply personal:2026-07-15-01',
  ]);
});

test('cwdSafe 는 명령 조립을 깨뜨리는 폴더 이름을 막는다', () => {
  assert.equal(cwdSafe('C:\\proj\\x'), true);
  assert.equal(cwdSafe('C:\\pro"j'), false);   // 되돌림 경로의 따옴표 조립을 깬다
  assert.equal(cwdSafe('C:\\proj\nx'), false);
  assert.equal(cwdSafe(''), false);
});

test('apply-item 은 레지스트리에 없는 항목을 404 로 막는다', async () => {
  writeRegistry('personal', [item()]);
  const base = await start();
  const res = await applyPost(base, { bucket: 'personal', slug: 'nope' });
  assert.equal(res.status, 404);
  assert.deepEqual((await res.json()).errors, ['not-found']);
});

test('apply-item 은 작업 폴더가 없는 항목을 400 no-project 로 막는다', async () => {
  writeRegistry('personal', [item({ project: null })]);
  const base = await start();
  const res = await applyPost(base, { bucket: 'personal', slug: '2026-07-15-01' });
  assert.equal(res.status, 400);
  assert.deepEqual((await res.json()).errors, ['no-project']);
});

test('apply-item 은 사라진 작업 폴더를 400 project-missing 으로 막는다', async () => {
  writeRegistry('personal', [item({ project: path.join(os.tmpdir(), 'sw-no-such-dir-xyz') })]);
  const base = await start();
  const res = await applyPost(base, { bucket: 'personal', slug: '2026-07-15-01' });
  assert.equal(res.status, 400);
  assert.deepEqual((await res.json()).errors, ['project-missing']);
});

test('apply-item 은 옮길 결과가 없는 항목을 400 nothing-to-apply 로 막는다', async () => {
  writeRegistry('personal', [item({ project: tmpProject() })]);
  const base = await start();
  const res = await applyPost(base, { bucket: 'personal', slug: '2026-07-15-01' });
  assert.equal(res.status, 400);
  assert.deepEqual((await res.json()).errors, ['nothing-to-apply']);
});

test('apply-item 은 워커가 붙잡은(running) 항목을 409 로 거절한다', async () => {
  const proj = tmpProject();
  writeRegistry('personal', [item({ project: proj, queued: 'research' })]);
  const p = ensureDetail('personal', '2026-07-15-01', 'A');
  fs.appendFileSync(p, '\n## 조사 (2026-08-07)\n결과\n');
  beginDrain();
  claimNext(1000); // running 으로
  const base = await start();
  const res = await applyPost(base, { bucket: 'personal', slug: '2026-07-15-01' });
  assert.equal(res.status, 409);
  assert.deepEqual((await res.json()).errors, ['item-running']);
});
```

> 성공 경로(실제로 창이 뜨는 경로)는 검증하지 않는다 — `open-prototype` 과 같은 이유다(`test/serve.test.mjs:320-322`). spawn 을 건너뛰는 스위치를 넣으면 정작 창이 안 뜨는 고장을 그 스위치가 가린다. 위험한 부분인 **인자 조립**은 `applyArgs`·`cwdSafe` 로 빼서 직접 검증한다.

- [ ] **Step 2: 테스트를 돌려 실패를 확인**

Run: `node --test test/serve.test.mjs`
Expected: FAIL — `applyArgs`/`cwdSafe` 가 export 되지 않아 import 단계에서 `SyntaxError` 로 죽는다.

- [ ] **Step 3: 순수 함수 두 개를 구현**

`src/commands/serve.mjs` 의 `openTerminal` 바로 위에 넣는다:

```js
// wt.exe 에 넘길 인자. **사용자 자유 입력이 명령 문자열이 되지 않게** 검증된 값만 쓴다 —
// bucket 은 BUCKETS 화이트리스트, slug 는 schema 의 SLUG 정규식을 통과한 값이고,
// 세션 제목도 그 둘로만 만든다(항목 제목은 자유 문자열이라 쓰지 않는다 — 세션 안에서
// ai-title 이 알아서 잡고, 사람이 `samwise title` 로 바꿀 수 있다).
export function applyArgs(cwd, bucket, slug) {
  const ref = `${bucket}:${slug}`;
  return ['-d', cwd, 'cmd', '/k', 'claude', '-n', `${ref} 반영`, `/samwise apply ${ref}`];
}

// 작업 폴더는 사람이 보드에서 자유롭게 치는 값이다(PATCHABLE 에 project 가 있다).
// wt.exe 경로는 배열 인자라 안전하지만, wt 가 없을 때의 되돌림 경로는 cmd 문자열을
// 조립한다 — 큰따옴표나 개행이 섞이면 그 줄이 통째로 다른 명령이 된다.
// 실제 Windows 경로에는 이 글자들이 못 들어가므로, 막아도 잃는 게 없다.
export function cwdSafe(cwd) {
  return typeof cwd === 'string' && cwd.length > 0 && !/["\r\n]/.test(cwd);
}
```

- [ ] **Step 4: 세션 띄우기 함수를 구현**

바로 아래, `openTerminal` 옆에 넣는다:

```js
// 항목의 작업 폴더에서 **대화형** 세션을 새로 띄운다. 드레인 워커(headless)와 달리
// 여기는 진짜 저장소를 고치므로 사람이 계획을 보고 통과시키는 자리여야 한다 —
// `-p` 도 `--allowedTools` 도 쓰지 않는다.
function openApplySession(cwd, bucket, slug) {
  const args = applyArgs(cwd, bucket, slug);
  const child = spawn('wt.exe', args, { detached: true, stdio: 'ignore' });
  child.on('error', () => {
    // Windows Terminal 이 없으면 기본 콘솔로 떨어진다. cwd 는 cwdSafe 를 지났다.
    const ref = `${bucket}:${slug}`;
    spawn('cmd', ['/c', 'start', '', 'cmd', '/k',
      `cd /d "${cwd}" && claude -n "${ref} 반영" "/samwise apply ${ref}"`], {
      detached: true,
      stdio: 'ignore',
    }).unref();
  });
  child.unref();
}
```

- [ ] **Step 5: 라우트를 구현**

`src/commands/serve.mjs` 의 import 에 `detailSections` 와 `isUnder` 를 더한다:

```js
import { readDetail, detailSections } from '../lib/detail.mjs';
import { knownProjects, readSessions, isUnder } from '../lib/sessions.mjs';
```

`/api/open-session` 라우트 **뒤**, `if (req.method === 'GET') return serveStatic(...)` **앞**에 넣는다:

```js
      if (req.method === 'POST' && p === '/api/apply-item') {
        const body = await readBody(req);
        const it = findItem(String(body.bucket || ''), String(body.slug || ''));
        if (!it) return sendJson(res, 404, { ok: false, errors: ['not-found'] });
        // 워커가 지금 이 항목의 세부 파일을 쓰고 있는 중이면 반영 세션이 읽는 내용이
        // 중간 상태가 된다 — item-queue 와 같은 규칙으로 막는다.
        const d = drainOf(it.bucket, it.slug);
        if (d && d.status === 'running') return sendJson(res, 409, { ok: false, errors: ['item-running'] });
        if (!it.project) return sendJson(res, 400, { ok: false, errors: ['no-project'] });
        if (!cwdSafe(it.project)) return sendJson(res, 400, { ok: false, errors: ['bad-project'] });
        // 없는 폴더로 wt 를 띄우면 창만 뜨고 세션은 안 붙는다 — 여기서 사실대로 알린다.
        let dir = false;
        try {
          dir = fs.statSync(it.project).isDirectory();
        } catch {
          dir = false;
        }
        if (!dir) return sendJson(res, 400, { ok: false, errors: ['project-missing'] });
        // 옮길 결과가 없으면 새 세션이 읽을 게 없다.
        const sec = detailSections(it.bucket, it.slug);
        if (!sec.researched && !sec.prototyped) {
          return sendJson(res, 400, { ok: false, errors: ['nothing-to-apply'] });
        }
        // 그 폴더에 이미 세션이 돌고 있으면 잠자코 하나 더 띄우지 않는다 —
        // 같은 저장소를 두 세션이 동시에 고치게 된다. 사람이 확인하면(force) 그때 띄운다.
        if (!body.force && readSessions().some((s) => isUnder(s.cwd, it.project))) {
          return sendJson(res, 409, { ok: false, errors: ['session-running'] });
        }
        openApplySession(it.project, it.bucket, it.slug);
        return sendJson(res, 200, { ok: true, opened: it.project });
      }
```

- [ ] **Step 6: 테스트 통과 확인**

Run: `node --test test/serve.test.mjs`
Expected: PASS (새 테스트 7건 포함)

- [ ] **Step 7: 전체 테스트**

Run: `npm test`
Expected: 전부 PASS

- [ ] **Step 8: 커밋**

```bash
git add src/commands/serve.mjs test/serve.test.mjs
```

```bash
git commit -m "feat: /api/apply-item — 항목의 작업 폴더에 반영 세션을 띄운다"
```

---

### Task 3 (프런트): 작업물 뷰의 `프로젝트에 반영` 버튼

**Files:**
- Modify: `web/app.js:1050`(detailCache 키), `web/app.js:1078-1088`(fillWorkView 버튼 자리), `web/app.js:144-149`(signature)

프런트에는 테스트 장치가 없다(브라우저 DOM, 빌드 도구 없음). 이 태스크는 **손으로 확인하는 단계**를 대신 둔다.

- [ ] **Step 1: 갱신 감지에 `applied` 를 더한다**

`signature()` 의 items 투영(`web/app.js:144-149`):

```js
    s.items.map((i) => [
      i.bucket, i.slug, i.lastWorkedAt, i.session && i.session.sessionId,
      // 드레인 진행·완료 표식은 registry(rev) 밖에서 바뀐다 — 여기 없으면 화면이 안 따라온다.
      i.queued, i.drainStatus, i.drainNote, i.researched, i.prototyped, i.applied,
    ]),
```

`makeWorkView` 의 캐시 키(`web/app.js:1050`):

```js
  const key = `${item.bucket}/${item.slug}/${item.drainStatus}/${item.researched}/${item.prototyped}/${item.applied}`;
```

두 곳 다 안 고치면 반영이 끝나 세부 파일이 바뀌어도 화면이 옛 내용을 계속 보여준다.

- [ ] **Step 2: 버튼을 그린다**

`fillWorkView`(`web/app.js:1078`)의 `if (data.prototypeDir) { ... }` 블록 **바로 뒤**에 넣는다:

```js
  // 프로젝트에 반영 — 항목의 작업 폴더에서 새 세션을 띄운다.
  // 결과물이 없으면 옮길 게 없으니 버튼 자체를 만들지 않는다(서버도 400 으로 막는다).
  if (item.researched || item.prototyped) {
    if (!item.project) {
      const hint = document.createElement('div');
      hint.className = 'muted';
      hint.textContent = '작업 폴더를 지정하면 그 폴더에서 반영 세션을 띄울 수 있습니다.';
      box.appendChild(hint);
    } else {
      const b = document.createElement('button');
      b.textContent = item.applied ? '프로젝트에 다시 반영' : '프로젝트에 반영';
      b.title = `${item.project} 에서 새 Claude 세션을 띄워 이 결과를 반영합니다`;
      b.onclick = () => applyToProject(item, b);
      box.appendChild(b);
    }
  }
```

- [ ] **Step 3: 누르는 동작을 구현**

`fillWorkView` 함수 **뒤**에 새 함수로 넣는다 (`renderMarkdown` 앞):

```js
// 409 session-running 은 "막힘"이 아니라 "확인이 필요함"이다 — 오류 배너 대신 물어보고,
// 사람이 그러라고 하면 force 로 다시 보낸다. (`사본 열기` 가 쓰는 confirm 패턴과 같다.)
const APPLY_ERROR = {
  'no-project': '작업 폴더가 지정되지 않았습니다 — 위 폼에서 폴더를 먼저 정하세요.',
  'bad-project': '작업 폴더 이름에 쓸 수 없는 글자(따옴표·줄바꿈)가 있습니다.',
  'project-missing': '작업 폴더가 없습니다 — 경로가 바뀌었는지 확인하세요.',
  'nothing-to-apply': '아직 옮길 결과가 없습니다 — 조사나 프로토타입이 끝난 뒤에 됩니다.',
  'item-running': '지금 이 항목을 워커가 처리하고 있습니다 — 끝난 뒤에 반영하세요.',
  'not-found': '항목을 찾지 못했습니다 — 새로고침해 보세요.',
};

async function applyToProject(item, btn) {
  btn.disabled = true;
  const send = (force) =>
    apiQuiet('POST', '/api/apply-item', { bucket: item.bucket, slug: item.slug, force });

  let data = await send(false);
  const code = data && !data.ok ? (data.errors || [])[0] : null;
  if (code === 'session-running') {
    const ok = confirm(
      `${item.project} 에서 이미 세션이 돌고 있습니다.\n` +
      '하나 더 띄우면 같은 저장소를 두 세션이 동시에 고치게 됩니다. 그래도 띄울까요?'
    );
    if (!ok) {
      btn.disabled = false;
      return;
    }
    data = await send(true);
  }

  if (data && data.ok) {
    clearError();
    btn.textContent = '세션을 띄웠습니다';
    return; // 다시 못 누르게 둔다 — 5초 뒤 갱신이 원래 버튼으로 되돌린다
  }
  const c = data && !data.ok ? (data.errors || [])[0] : null;
  showError([APPLY_ERROR[c] || `반영 세션을 띄우지 못했습니다 (${c || '서버에 연결하지 못했습니다'})`]);
  btn.disabled = false;
}
```

- [ ] **Step 4: 손으로 확인**

Run: `node bin/samwise.mjs serve --open`

확인할 것:
1. 조사·프로토타입 결과가 있고 작업 폴더가 **비어 있는** 항목 → 버튼 대신 "작업 폴더를 지정하면…" 안내가 보인다.
2. 결과가 없는 항목 → 버튼도 안내도 없다.
3. 결과가 있고 작업 폴더가 있는 항목 → `프로젝트에 반영` 이 보이고, 누르면 그 폴더에서 새 터미널이 뜨며 `/samwise apply <bucket>:<slug>` 가 첫 프롬프트로 들어간다.
4. 그 폴더에 세션이 이미 도는 상태에서 누르면 확인 창이 뜬다. `취소` 하면 아무 창도 안 뜬다.
5. 작업 폴더에 없는 경로를 넣고 누르면 "작업 폴더가 없습니다" 배너가 뜬다.

- [ ] **Step 5: 커밋**

```bash
git add web/app.js
```

```bash
git commit -m "feat: 작업물 뷰에 '프로젝트에 반영' — 작업 폴더에서 새 세션 띄우기"
```

---

### Task 4 (프런트): `✓ 반영됨` 배지

**Files:**
- Modify: `web/app.js:288-311`(makeEscBadge)

- [ ] **Step 1: 배지 분기를 더한다**

`makeEscBadge` 의 `} else if (i.prototyped) {` **앞**에 넣는다 — 반영은 조사·프로토타입보다 뒤 단계라 먼저 보여야 한다:

```js
  } else if (i.applied) {
    el.classList.add('esc-done');
    el.textContent = '✓ 반영됨';
    el.title = '이 결과를 실제 프로젝트에 옮긴 기록이 있습니다 — 카드를 눌러 확인하세요';
  } else if (i.prototyped) {
```

CSS 는 손대지 않는다 — `.esc-done`(`web/app.css:326`)을 그대로 쓴다.

- [ ] **Step 2: 손으로 확인**

세부 파일에 `## 반영 (2026-08-07)` 을 손으로 붙여 본다:

```bash
node -e "require('fs').appendFileSync(process.argv[1], '\n## 반영 (2026-08-07)\n- 대상: C:\\\\proj\\\\x\n')" "$(node bin/samwise.mjs item detail --bucket personal --slug <slug>)"
```

보드에서 5초 안에 그 항목 카드의 배지가 `✓ 조사됨`/`✓ 프로토타입됨` 에서 `✓ 반영됨` 으로 바뀌면 된다. 안 바뀌면 Task 3 Step 1(signature)을 빠뜨린 것이다. 확인 뒤 붙인 줄은 지운다.

- [ ] **Step 3: 커밋**

```bash
git add web/app.js
```

```bash
git commit -m "feat: 카드에 '반영됨' 배지 — 조사·프로토타입보다 뒤 단계로 표시"
```

---

### Task 5 (스킬): `apply <bucket>:<slug>` 모드

**Files:**
- Modify: `skills/samwise/SKILL.md:20`(인자 분기), `skills/samwise/SKILL.md:156` 뒤(새 절)

이 태스크가 실제 반영 절차의 본체다. 앞의 셋은 이 모드를 띄우는 장치일 뿐이다.

- [ ] **Step 1: 인자 분기에 한 줄 추가**

`skills/samwise/SKILL.md:20` 뒤:

```markdown
- `work-item <bucket>:<slug>` → **단일 항목 처리** (드레인 러너 전용)
- `apply <bucket>:<slug>` → **프로젝트 반영** (보드가 띄운 세션 전용)
```

- [ ] **Step 2: `## 단일 항목 처리` 절 뒤, `## help` 앞에 새 절을 넣는다**

```markdown
## 프로젝트 반영 (apply <bucket>:<slug>)

**보드의 `프로젝트에 반영` 이 띄운 세션의 진입점** — 조사·프로토타입 결과를 실제 저장소로 옮긴다.
지금 폴더(cwd)가 그 항목의 작업 폴더이고, **여기서부터는 진짜 코드를 고친다.** 사람이 보고 있는
대화형 세션이다 — 되묻는 것을 아끼지 않는다(work-item 모드와 정반대다).

1. 인자에서 bucket 과 slug 를 얻는다. `node C:/Projects/samwise-tool/bin/samwise.mjs item detail
   --bucket <bucket> --slug <slug>` 로 세부 파일 절대경로를 얻어 **전문을 읽는다.**
2. `<SAMWISE_HOME>/<bucket>/prototypes/<slug>/` 가 있으면 그 안도 읽는다. samwise 저장소 밖에서
   여는 파일이라 허용을 한 번 물을 수 있다 — 정상이다.
3. **지금 폴더를 먼저 파악한다.** 반영 대상이 이 저장소의 어디인지, 기존 방식과 어긋나지 않는지
   본다. 프로토타입은 throwaway 구현이다 — **그대로 복사해 넣지 않는다.** 확인된 설계만 가져오고
   코드는 이 저장소의 규약에 맞춰 다시 쓴다.
4. **반영 계획을 사람에게 보이고 승인받은 뒤에 고친다.** 무엇을 어느 파일에 넣을지, 무엇은 안 넣을지
   먼저 말한다. 승인 없이 파일을 고치지 않는다.
5. 커밋·푸시는 **사용자가 요청할 때만** 한다. 요청받으면 이 저장소의 규칙(브랜치·리뷰)을 따른다.
   반영 자체와 커밋은 별개의 결정이다.
6. 반영이 끝나면 세부 파일에 append 한다 (기존 내용은 지우지 않는다):
   ```markdown
   ## 반영 (YYYY-MM-DD)
   - 대상: <이 저장소 절대경로>
   - 한 것: <무엇을 어디에 넣었나, 한두 줄>
   - 안 한 것: <프로토타입에 있었지만 뺀 것과 그 이유>
   - 남은 것: <있으면>
   ```
   이 구획이 보드 카드의 `✓ 반영됨` 배지가 보는 표식이다. 안 남기면 다음에 또 반영하게 된다.
7. `node C:/Projects/samwise-tool/bin/samwise.mjs lint` → `node C:/Projects/samwise-tool/bin/samwise.mjs sync`
   로 마무리한다. sync 는 **samwise store 만** 민다 — 이 프로젝트 저장소와는 무관하다.
8. 항목을 완료로 볼지 물어본다. "이 항목은 이제 완료인가요?" — 그렇다면 보드에서 상태를 done 으로
   바꾸도록 안내한다(이 세션이 레지스트리를 직접 고치지 않는다).
```

- [ ] **Step 3: 문서 규칙 확인**

`## 규칙`(`skills/samwise/SKILL.md:161-165`)에 한 줄 더한다:

```markdown
- 반영(apply)은 사람이 보는 자리에서만 한다 — 드레인 워커는 store 밖을 고치지 않는다.
```

- [ ] **Step 4: 전역 스킬 사본 확인**

스킬은 junction 으로 연결돼 있다. 다음이 방금 고친 파일과 같은 내용인지 확인한다:

Run: `node -e "console.log(require('fs').readFileSync(require('os').homedir()+'/.claude/skills/samwise/SKILL.md','utf8').includes('프로젝트 반영 (apply'))"`
Expected: `true` — `false` 면 junction 이 아니라 사본이라는 뜻이므로 복사해 맞춘다.

- [ ] **Step 5: 커밋**

```bash
git add skills/samwise/SKILL.md
```

```bash
git commit -m "feat: SKILL apply 모드 — 조사·프로토타입 결과를 실제 프로젝트에 반영"
```

---

### Task 6 (문서): README

**Files:**
- Modify: `README.md`(`### 세션 연결` 절 뒤에 새 절)

- [ ] **Step 1: `### 세션 제목 직접 정하기` 절 앞에 새 절을 넣는다**

```markdown
### 프로젝트에 반영

조사·프로토타입 결과가 마음에 들면 카드를 열고 **`프로젝트에 반영`** 을 누른다.
그 항목의 **작업 폴더에서 Claude 세션이 새로 뜨고**, `/samwise apply <bucket>:<slug>` 가
첫 프롬프트로 들어간다. 그 세션이 세부 파일과 `prototypes/<slug>/` 를 읽어 이 저장소에
맞춰 옮긴다 — 계획을 먼저 보여주고 승인을 받은 뒤에 고친다.

- **돌고 있는 세션에 끼워 넣지 않는다.** 밖에서 세션에 글을 넣으려면 화면에 그려진
  statusline 으로 pane 을 찍어 키를 보내는 수밖에 없는데, 그 대조는 이미 여러 pane 에
  걸려 멈추는 일이 있다(`창 앞으로` 참고). 포커스가 빗나가는 것은 헛걸음이지만 **글을 찍는
  것이 빗나가면 남의 프로젝트 세션에 지시가 들어간다.** 그래서 언제나 새 세션이다.
- 같은 폴더에 세션이 이미 돌고 있으면 **묻고 나서** 띄운다. 두 세션이 같은 저장소를
  동시에 고치는 것을 말없이 시작하지 않는다.
- 프로토타입은 throwaway 구현이다 — 그대로 복사해 넣지 않고, 확인된 설계만 가져와
  이 저장소의 규약으로 다시 쓴다.
- **커밋·푸시는 사용자가 말할 때만** 한다. 보드는 반영 세션을 띄우는 데까지만 관여한다.
- 반영이 끝나면 세부 파일에 `## 반영` 이 남고 카드에 `✓ 반영됨` 배지가 붙는다.
  이 표식이 없으면 다음에 또 반영하게 된다.
- 결과물이 없거나 작업 폴더가 비어 있으면 버튼이 나오지 않는다. 워커가 그 항목을
  처리하는 중에도 막는다 — 읽는 내용이 중간 상태가 되기 때문이다.
```

- [ ] **Step 2: `## 범위` 절을 현재에 맞춘다**

`README.md` 의 마지막 절이 아직 "큐 드레인·git push 는 후속 계획" 이라고 적고 있는데 둘 다 이미 들어왔다. 다음으로 바꾼다:

```markdown
## 범위

기반(캡처·정리·상기·lint), 웹 보드, 큐 드레인, git sync, 프로젝트 반영까지 구현됨.
```

- [ ] **Step 3: 커밋**

```bash
git add README.md
```

```bash
git commit -m "docs: 프로젝트 반영 절 추가, 범위 절을 현재 상태로 갱신"
```

---

## 마무리

- [ ] **전체 테스트**

Run: `npm test`
Expected: 전부 PASS

- [ ] **MR 전 이중 리뷰**

`/dual-review mr main` 을 돌린다. 검증된 CRITICAL/HIGH 가 있으면 고치고 다시 돌린다.
클린해진 뒤에 MR 을 만들고, 본문에 리뷰 상태를 한 줄 적는다.
