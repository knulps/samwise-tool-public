# samwise 큐 진행상황 표시 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) 문법.

**Goal:** triage 로 등록한 항목의 에스컬레이션 진행(큐 대기 → 처리 중 → 조사됨/프로토타입됨/실패)을 웹 보드에서 한눈에 보이게 한다. 실행 중 항목은 큐 대기 영역에 그대로 두되(영역 분리 없음 — 이동으로 인한 화면 널뛰기 방지) 맨 위로 올리고 **무채색 테두리 애니메이션**으로 구분한다.

**Architecture:** 서버는 항목마다 세 신호를 얹는다 — `drainStatus`(drain.yaml 을 bucket+slug 로 매칭), `researched`/`prototyped`(세부 파일의 `## 조사`/`## 프로토타입` 섹션 유무, mtime 캐시). 웹은 항목 카드에 에스컬레이션 배지 하나를 더 붙이고, 큐 대기 영역을 카드형으로 승격해 실행 중 항목에 기존 테두리 빛 keyframes 를 재사용한다(색은 li 지역 CSS 변수로 무채색 고정 — 루트의 fx 색 옵션과 무관).

**전제 (정찰로 확인됨):**
- 테두리 빛: `#session-list li.busy` (app.css:229-238) + `@keyframes fx-sweep/fx-pulse` + `@property --sweep`(200행). 색은 `--fx-a/b/c/glow` 변수 — 무채색 값은 `:root.fx-mono`(221-226행)의 color-mix 식.
- 큐 영역: `#queued-area`/`#queued-list`(index.html:39-42), `renderQueued()`(app.js:337-347)는 `state.sections.queued` 를 텍스트 li 로만 그림.
- `getState`(api.mjs:73-88) 반환 키에 drain 정보 없음. `readDrain()` 행: `{slug, bucket, kind, title, status, startedAt, finishedAt, note, reported}`.
- `detail.mjs` 는 `detailPath`/`ensureDetail` 뿐 — 섹션 판정 코드 없음.
- `signature()`(app.js:127-140)의 items 투영에 `queued` 없음 — drain.yaml 만 바뀌는 변화는 추가하지 않으면 다시 안 그려짐.
- 배지 자리: `makeCard` 의 `row.append(pr, bk, makeBadge(i))`(app.js:284행). `.badge` 다크 글자색 보정은 app.css:256·258.

---

### Task 1 (백엔드): detailSections + getState 확장

**Files:**
- Modify: `src/lib/detail.mjs` — `detailSections(bucket, slug)` 추가
- Modify: `src/lib/api.mjs` — 항목에 `drainStatus`·`drainNote`·`researched`·`prototyped` 부착
- Test: `test/detail.test.mjs`, `test/api.test.mjs`

- [ ] **Step 1: 실패하는 테스트 작성**

`test/detail.test.mjs` 에 추가:

```js
import { detailSections } from '../src/lib/detail.mjs';

test('detailSections 는 조사·프로토타입 섹션 유무를 알려준다', () => {
  const p = ensureDetail('personal', 'sec-item', '제목');
  fs.appendFileSync(p, '\n## 조사 (2026-08-05)\n내용\n');
  assert.deepEqual(detailSections('personal', 'sec-item'), { researched: true, prototyped: false });
  fs.appendFileSync(p, '\n## 프로토타입 (2026-08-05)\n- 위치: prototypes/sec-item/\n');
  assert.deepEqual(detailSections('personal', 'sec-item'), { researched: true, prototyped: true });
});

test('detailSections 는 세부 파일이 없으면 둘 다 false', () => {
  assert.deepEqual(detailSections('personal', 'ghost'), { researched: false, prototyped: false });
});

test('detailSections 는 본문 중간 언급에 속지 않는다', () => {
  const p = ensureDetail('personal', 'mention', '제목');
  fs.appendFileSync(p, '\n조사 예정이라는 말과 ## 조사같은건아님 이라는 제목 비슷한 줄\n');
  assert.deepEqual(detailSections('personal', 'mention'), { researched: false, prototyped: false });
});
```

`test/api.test.mjs` 에 추가 (기존 item 팩토리·beforeEach 재사용):

```js
import { beginDrain, claimNext } from '../src/lib/drain.mjs';
import { ensureDetail } from '../src/lib/detail.mjs';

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

test('드레인 실패는 사유와 함께 실린다', () => {
  writeRegistry('personal', [item({ slug: 'f1', queued: 'research' })]);
  beginDrain();
  claimNext(1000);
  markFail('personal', 'f1', 'no-effect', 2000); // import 추가
  const it = getState('2026-08-05').items.find((x) => x.slug === 'f1');
  assert.equal(it.drainStatus, 'failed');
  assert.equal(it.drainNote, 'no-effect');
});
```

(`item` 팩토리에 slug 지정이 안 되면 팩토리 형태에 맞춘다. drain 행은 bucket+slug 로 매칭해야 한다 — 같은 slug 다른 bucket 테스트 1건 추가: work 에 같은 slug 항목을 두고 personal 만 running 인지.)

- [ ] **Step 2: 실패 확인** — `node --test test/detail.test.mjs test/api.test.mjs` FAIL (export 없음 / 필드 undefined)

- [ ] **Step 3: 구현**

`src/lib/detail.mjs`:

```js
// 세부 파일에 조사/프로토타입 결과가 이미 쌓였는지. 웹 보드가 5초마다 물으므로
// mtime 이 그대로면 다시 읽지 않는다.
const sectionCache = new Map(); // path -> { mtimeMs, size, flags }

export function detailSections(bucket, slug) {
  const p = detailPath(bucket, slug);
  let st;
  try {
    st = fs.statSync(p);
  } catch {
    return { researched: false, prototyped: false };
  }
  const hit = sectionCache.get(p);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.flags;
  let flags = { researched: false, prototyped: false };
  try {
    const text = fs.readFileSync(p, 'utf8');
    // 줄 머리의 마크다운 헤더만 인정 — 본문에 스친 언급은 세지 않는다.
    flags = {
      researched: /^## 조사(\s|\()/m.test(text),
      prototyped: /^## 프로토타입(\s|\()/m.test(text),
    };
  } catch {
    // 읽기 실패 — false 유지
  }
  sectionCache.set(p, { mtimeMs: st.mtimeMs, size: st.size, flags });
  return flags;
}
```

`src/lib/api.mjs` — `withSession` 이 항목을 map 하는 자리(또는 그 직후)에 부착. drain 행은 getState 당 한 번만 읽는다:

```js
import { readDrain } from './drain.mjs';
import { detailSections } from './detail.mjs';

// getState 안에서:
const drainRows = readDrain();
// 항목 map 에서:
const row = drainRows.find((r) => r.bucket === i.bucket && r.slug === i.slug);
// done 은 화면에서 "완료 표식(researched/prototyped)" 이 이어받으므로 얹지 않는다 —
// 보고 전까지 남는 done 행이 "처리 중" 류 배지로 오해되는 것을 막는다.
const drainStatus = row && row.status !== 'done' ? row.status : null;
const flags = detailSections(i.bucket, i.slug);
return { ...i, drainStatus, drainNote: drainStatus === 'failed' ? row.note : null, ...flags };
```

- [ ] **Step 4: 통과 확인 + 전체 테스트** — `node --test` PASS

- [ ] **Step 5: 커밋**

```bash
git add src/lib/detail.mjs src/lib/api.mjs test/detail.test.mjs test/api.test.mjs
git commit -m "feat: 항목에 드레인 상태·조사/프로토타입 완료 표식 (getState)"
```

---

### Task 2 (프런트): 카드 배지 + 큐 대기 영역 승격 (관제가 직접 구현)

**Files:** `web/app.js`, `web/app.css`, `web/index.html`(변경 없을 수도)

- [ ] 항목 카드: `makeEscBadge(i)` — 우선순위: `drainStatus==='running'` → `⟳ 처리 중` / `'failed'` → `⚠ 처리 실패`(title=drainNote) / `queued` → `조사 대기`·`프로토타입 대기` / `prototyped` → `프로토타입됨` / `researched` → `조사됨` / 없으면 빈 span. `row.append` 끝에 추가.
- [ ] CSS 배지 변형: `.badge.esc-run`(무채색 강조), `.badge.esc-fail`(danger), `.badge.esc-wait`(outline muted), `.badge.esc-done`(outline + fg). 다크 글자색 보정 규칙에 합류.
- [ ] `renderQueued()` 승격: 카드형 li (`.qcard`) — 첫 줄 `kind 라벨 + 상태`, 둘째 줄 제목. 정렬: running 먼저, 다음 failed, 다음 대기. running li 에 class `running`, failed 에 `failed`.
- [ ] CSS: `#queued-list li.running` — 세션 카드 busy 와 같은 conic-gradient 테두리·`fx-sweep`/`fx-pulse` 재사용하되 **li 지역 변수로 무채색 고정**(`:root.fx-mono` 의 color-mix 식 복사). `prefers-reduced-motion` 규칙에 selector 추가. 다크에서도 동작(변수가 `--fg` 기반이라 자동).
- [ ] `signature()` items 투영에 `i.queued, i.drainStatus, i.researched, i.prototyped` 추가.
- [ ] 수동 검증: 서버 재시작 → 실제 큐 항목으로 대기/처리 중/완료 화면 확인.
- [ ] 커밋: `feat: 큐 진행상황 표시 — 카드 배지 + 큐 영역 무채색 처리 중 애니메이션`

---

## Self-Review

- 사용자 결정 반영: 실행 중 항목은 큐 영역 유지 + 맨 위 + 무채색 애니메이션 (별도 영역 없음).
- done 드레인 행을 배지에 안 쓰는 이유 명시 (완료는 researched/prototyped 가 담당).
- drain.yaml 변화 감지는 signature 확장으로 해결.
