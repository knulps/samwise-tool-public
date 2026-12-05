# samwise 큐·자리비움 드레인 (계획 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/samwise 퇴근`(백그라운드 소진)과 `/samwise work`(즉시 소진)를 만들어, queued 항목이 자리 비운 사이 처리되고 결과가 다음 첫 요약에 뜨게 한다.

**Architecture (스펙 열린 질문 #2 의 결정):**
- **항목 단위 진행 추적**은 `<SAMWISE_HOME>/drain.yaml` 상태 파일이 담당한다 — pending → running → done|failed, 보고 후 정리. 모든 전이는 `withLock` 안에서 일어나 중단·재개가 idempotent 하다.
- **백그라운드 실행**은 detached Node 러너(`samwise drain run`)가 항목마다 headless `claude -p "/samwise work-item <bucket>:<slug>"` 를 **허용 도구를 제한해** 띄우는 방식이다(스펙 §7.3 무인 권한 범위를 `--allowedTools` 로 강제). 세션 내 background task 는 세션이 닫히면 죽으므로 쓰지 않는다 — 웹 보드 서버에서 이미 검증된 detached 패턴을 쓴다.
- **결과 전달**은 요약이 담당: 미보고 done/failed 를 요약에 붙이고 보고 표시한다(스펙 §7.1).

**Tech Stack:** Node ESM, node:test, yaml(기존 의존성), 기존 lock/store/config 재사용. 새 의존성 없음.

**전제 (정찰로 확인됨):**
- `withLock(target, fn)` — 배타 잠금, 같은 프로세스 재진입 통과. 잠금 순서 규칙: inbox → registry. drain.yaml 잠금은 registry 잠금과 **중첩하지 않게** 짠다(교착 예방 — drain 전이 함수 안에서 registry 를 쓰지 않는다).
- `writeFileAtomic(file, data)`, `readAllItems()` 는 store.mjs 에 있다.
- config.mjs 에 SAMWISE_HOME 파생 경로 헬퍼들이 있다 — 홈 경로를 주는 함수 이름은 실제 파일에서 확인해 맞춘다.
- 계획 2 가 만든 것: `setQueued(slug, kind|null)`, `item detail` CLI, SKILL 의 research/prototype 절차 (드레인의 실제 일은 이 절차 재사용).
- 테스트 격리: `process.env.SAMWISE_HOME = fs.mkdtempSync(...)` 패턴.
- headless 플래그 실측: `claude -p "<prompt>"`, `--allowedTools <tools...>` 둘 다 존재.

**드레인 상태 파일 형식 (`drain.yaml`, 로컬 전용 — 어느 store 에도 안 들어가므로 push 안 됨):**
```yaml
- slug: 2026-08-01-saas
  bucket: personal
  kind: research          # 스냅샷 시점의 queued 값
  title: SaaS 하나 만들어보기
  status: pending         # pending | running | done | failed
  startedAt: 1785900000000   # running 진입 시각(ms)
  finishedAt: null
  note: null              # 실패 사유 등
  reported: false         # 요약에서 보고했는가
```

---

### Task 1: drain 상태 전이 — begin · claim · done · fail · report

**Files:**
- Create: `src/lib/drain.mjs`
- Test: `test/drain.test.mjs`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
// test/drain.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beginDrain, claimNext, markDone, markFail, takeReport, readDrain } from '../src/lib/drain.mjs';
import { writeRegistry } from '../src/lib/store.mjs';

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-drain-'));
});

function seedQueued(slug, kind, over = {}) {
  writeRegistry('personal', [
    { title: `t-${slug}`, slug, type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: kind, ...over },
  ]);
}

test('beginDrain 은 queued 항목을 pending 으로 스냅샷한다', () => {
  seedQueued('a', 'research');
  const pending = beginDrain();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].slug, 'a');
  assert.equal(pending[0].kind, 'research');
});

test('beginDrain 은 이미 추적 중인 항목을 중복 추가하지 않는다 (idempotent)', () => {
  seedQueued('a', 'research');
  beginDrain();
  const again = beginDrain();
  assert.equal(again.length, 1);
  assert.equal(readDrain().length, 1);
});

test('done 인 항목과 queued 없는 항목은 스냅샷에 안 들어간다', () => {
  writeRegistry('personal', [
    { title: 'A', slug: 'aa', type: 'idea', status: 'done', bucket: 'personal', created: '2026-08-01', queued: 'research' },
    { title: 'B', slug: 'bb', type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: null },
  ]);
  assert.equal(beginDrain().length, 0);
});

test('claimNext 는 pending 하나를 running 으로 바꿔 준다', () => {
  seedQueued('a', 'research');
  beginDrain();
  const it = claimNext(1000);
  assert.equal(it.slug, 'a');
  assert.equal(readDrain()[0].status, 'running');
  assert.equal(readDrain()[0].startedAt, 1000);
});

test('running 이 있으면 claimNext 는 null (한 번에 하나)', () => {
  writeRegistry('personal', [
    { title: 'A', slug: 'aa', type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: 'research' },
    { title: 'B', slug: 'bb', type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: 'research' },
  ]);
  beginDrain();
  claimNext(1000);
  assert.equal(claimNext(2000), null);
});

test('markDone/markFail 은 running 만 전이시킨다', () => {
  seedQueued('a', 'research');
  beginDrain();
  assert.equal(markDone('a', 5000).code, 1); // 아직 pending — 전이 불가
  claimNext(1000);
  assert.equal(markDone('a', 5000).code, 0);
  assert.equal(readDrain()[0].status, 'done');
  assert.equal(readDrain()[0].finishedAt, 5000);
});

test('오래 매달린 running 은 beginDrain 이 pending 으로 회수한다', () => {
  seedQueued('a', 'research');
  beginDrain();
  claimNext(1000);
  beginDrain(1000 + 46 * 60 * 1000); // 46분 뒤
  assert.equal(readDrain()[0].status, 'pending');
});

test('failed 는 여전히 queued 면 다음 beginDrain 에서 재시도된다', () => {
  seedQueued('a', 'research');
  beginDrain();
  claimNext(1000);
  markFail('a', 'timeout', 2000);
  const pending = beginDrain(3000);
  assert.equal(pending.length, 1);
  assert.equal(readDrain()[0].status, 'pending');
});

test('takeReport 는 미보고 done/failed 를 주고 보고 표시한다', () => {
  seedQueued('a', 'research');
  beginDrain();
  claimNext(1000);
  markDone('a', 2000);
  const rep = takeReport();
  assert.equal(rep.length, 1);
  assert.equal(rep[0].slug, 'a');
  assert.equal(takeReport().length, 0); // 두 번째는 빈 목록
});

test('보고 끝난 기록은 다음 beginDrain 이 정리한다', () => {
  seedQueued('a', 'research');
  beginDrain();
  claimNext(1000);
  markDone('a', 2000);
  takeReport();
  writeRegistry('personal', []); // 더는 queued 없음
  beginDrain(3000);
  assert.equal(readDrain().length, 0);
});
```

- [ ] **Step 2: 실패 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/drain.test.mjs`
Expected: FAIL — `Cannot find module '.../src/lib/drain.mjs'`

- [ ] **Step 3: 최소 구현**

```js
// src/lib/drain.mjs
// 자리 비운 사이 처리할 큐의 진행 상태. 모든 전이는 잠금 안에서 — 중단·재개 idempotent.
// 주의: 이 파일의 함수 안에서 registry 를 "쓰지" 않는다 (잠금 중첩 예방).
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { withLock } from './lock.mjs';
import { readAllItems, writeFileAtomic } from './store.mjs';
// SAMWISE_HOME 경로: config.mjs 의 실제 헬퍼 이름을 확인해 import (없으면 drain 파일 경로 함수를 여기서 만든다)

const STALE_MS = 45 * 60 * 1000; // 이보다 오래 running 이면 죽은 러너로 보고 회수

function drainFile() {
  return path.join(/* SAMWISE_HOME */, 'drain.yaml');
}

export function readDrain() {
  try {
    const v = YAML.parse(fs.readFileSync(drainFile(), 'utf8'));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function writeDrain(rows) {
  writeFileAtomic(drainFile(), YAML.stringify(rows));
}

// 스냅샷: queued 항목을 pending 으로 추가, 죽은 running 회수, failed 재시도, 보고 끝난 기록 정리.
// 반환: pending 목록.
export function beginDrain(now = Date.now()) {
  const queued = readAllItems().filter((i) => i.queued && i.status !== 'done'); // 잠금 밖에서 읽는다
  let out;
  withLock(drainFile(), () => {
    let rows = readDrain().filter((r) => !r.reported);
    for (const r of rows) {
      if (r.status === 'running' && now - (r.startedAt ?? 0) > STALE_MS) {
        r.status = 'pending';
        r.note = 'stale-recovered';
      }
      if (r.status === 'failed' && queued.some((i) => i.slug === r.slug)) {
        r.status = 'pending'; // 다음 창구에서 재시도
      }
    }
    for (const it of queued) {
      if (!rows.some((r) => r.slug === it.slug)) {
        rows.push({
          slug: it.slug, bucket: it.bucket, kind: it.queued, title: it.title,
          status: 'pending', startedAt: null, finishedAt: null, note: null, reported: false,
        });
      }
    }
    writeDrain(rows);
    out = rows.filter((r) => r.status === 'pending').map((r) => ({ ...r }));
  });
  return out;
}

// pending 하나를 집어 running 으로. running 이 이미 있으면 null (직렬 처리).
export function claimNext(now = Date.now()) {
  let out = null;
  withLock(drainFile(), () => {
    const rows = readDrain();
    if (rows.some((r) => r.status === 'running')) return;
    const r = rows.find((x) => x.status === 'pending');
    if (!r) return;
    r.status = 'running';
    r.startedAt = now;
    writeDrain(rows);
    out = { ...r };
  });
  return out;
}

function finish(slug, status, note, now) {
  let out = { code: 1, errors: [`not-running:${slug}`] };
  withLock(drainFile(), () => {
    const rows = readDrain();
    const r = rows.find((x) => x.slug === slug && x.status === 'running');
    if (!r) return;
    r.status = status;
    r.finishedAt = now;
    if (note) r.note = note;
    writeDrain(rows);
    out = { code: 0 };
  });
  return out;
}

export function markDone(slug, now = Date.now()) {
  return finish(slug, 'done', null, now);
}

export function markFail(slug, note, now = Date.now()) {
  return finish(slug, 'failed', note || 'failed', now);
}

// 미보고 done/failed 를 주고 보고 표시. 요약(첫 세션)이 부른다.
export function takeReport() {
  let out = [];
  withLock(drainFile(), () => {
    const rows = readDrain();
    const rep = rows.filter((r) => (r.status === 'done' || r.status === 'failed') && !r.reported);
    if (!rep.length) return;
    for (const r of rep) r.reported = true;
    writeDrain(rows);
    out = rep.map((r) => ({ ...r }));
  });
  return out;
}
```

주의: `withLock` 이 콜백 반환값을 그대로 돌려주는지 실제 코드에서 확인하고, 돌려준다면 바깥 변수 패턴 대신 반환값을 써도 된다.

- [ ] **Step 4: 통과 확인**

Run: `node --test test/drain.test.mjs`
Expected: PASS (10/10)

- [ ] **Step 5: 전체 테스트 + 커밋**

```bash
git add src/lib/drain.mjs test/drain.test.mjs
git commit -m "feat: 드레인 상태 전이 (begin/claim/done/fail/report)"
```

---

### Task 2: 요약에 "자리 비운 사이" 보고 싣기

**Files:**
- Modify: `src/commands/summary.mjs` — 드레인 보고 섹션
- Modify: `hooks/session-start.mjs` — 이미 buildSummary 를 부르므로 수정이 필요 없는지 확인만
- Test: `test/summary.test.mjs` 에 케이스 추가

- [ ] **Step 1: 실패하는 테스트 작성** — summary.test.mjs 의 기존 스타일(순수 함수 buildSummary 호출)을 먼저 확인하고 맞춘다. buildSummary 가 items 만 받는 순수 함수라면, 드레인 보고는 **두 번째 인자(옵션) 또는 별도 함수 `buildDrainReport(entries)`** 로 넣고 CLI/훅에서 이어 붙인다 — 순수성 유지를 위해 **별도 함수를 권장**한다.

```js
// test/summary.test.mjs 에 추가
import { buildDrainReport } from '../src/commands/summary.mjs';

test('buildDrainReport 는 완료·실패를 사람 말로 요약한다', () => {
  const txt = buildDrainReport([
    { slug: 'a', title: 'SaaS 조사', kind: 'research', status: 'done' },
    { slug: 'b', title: '뱃지 도구', kind: 'prototype', status: 'done' },
    { slug: 'c', title: '어려운 것', kind: 'research', status: 'failed', note: 'timeout' },
  ]);
  assert.match(txt, /자리 비운 사이/);
  assert.match(txt, /조사.*SaaS 조사/);
  assert.match(txt, /프로토타입.*뱃지 도구/);
  assert.match(txt, /실패.*어려운 것.*timeout/);
});

test('buildDrainReport 는 빈 목록이면 빈 문자열', () => {
  assert.equal(buildDrainReport([]), '');
});
```

- [ ] **Step 2: 실패 확인**

Run: `node --test test/summary.test.mjs`
Expected: FAIL — `buildDrainReport` export 없음

- [ ] **Step 3: 구현**

`src/commands/summary.mjs` 에 추가 (형식은 기존 섹션 스타일에 맞춘다):

```js
// 자리 비운 사이 드레인이 처리한 결과. 첫 요약에 한 번만 실린다.
export function buildDrainReport(entries) {
  if (!entries.length) return '';
  const label = { research: '조사', prototype: '프로토타입' };
  const lines = ['## 자리 비운 사이'];
  for (const e of entries) {
    if (e.status === 'done') lines.push(`  - ${label[e.kind] ?? e.kind} 완료: ${e.title}  ·${e.slug}`);
    else lines.push(`  - 실패: ${e.title}  ·${e.slug} (${e.note ?? '원인 미상'})`);
  }
  return lines.join('\n') + '\n';
}
```

그리고 summary 를 실제로 출력하는 곳(CLI `samwise summary` 경로와 `hooks/session-start.mjs`)에서 `takeReport()` 를 불러 `buildDrainReport(...)` 를 요약 뒤에 이어 붙인다. **훅에서는 기존 daymark 패턴과 같게 — 출력이 성공한 뒤에만 takeReport 를 호출하면 보고 유실이 없다.** 단 takeReport 는 호출 즉시 보고 표시하므로, "출력 → takeReport" 순서가 아니라 **"takeReport → 출력, 출력 실패 시 소실" 문제**가 있다. 이를 피하려면: 훅에서는 `readDrain()` 으로 미보고 항목을 **읽기만** 해서 출력하고, 출력 성공 뒤 `takeReport()` 로 표시한다 (daymark 의 markSummarized 와 같은 자리).

- [ ] **Step 4: 통과 확인 + 전체 테스트**

Run: `node --test`
Expected: PASS

- [ ] **Step 5: 커밋**

```bash
git add src/commands/summary.mjs hooks/session-start.mjs test/summary.test.mjs
git commit -m "feat: 요약에 자리 비운 사이 드레인 보고"
```

---

### Task 3: drain CLI — begin·claim·done·fail·status·report

**Files:**
- Create: `src/commands/drain-cli.mjs`
- Modify: `bin/samwise.mjs` — `case 'drain'` + usage
- Test: `test/cli.test.mjs` 에 추가

- [ ] **Step 1: 실패하는 테스트 작성** (기존 run 헬퍼 재사용)

```js
test('drain begin→claim→done 흐름이 CLI 로 돈다', () => {
  run(['item', 'add', '--title', '큐 항목', '--type', 'idea', '--queued', 'research']);
  const r1 = run(['drain', 'begin']);
  assert.equal(r1.status, 0);
  assert.match(r1.stdout, /pending: 1/);
  const r2 = run(['drain', 'claim']);
  assert.equal(r2.status, 0);
  const claimed = JSON.parse(r2.stdout); // {slug, bucket, kind, title}
  const r3 = run(['drain', 'done', '--slug', claimed.slug]);
  assert.equal(r3.status, 0);
});

test('claim 할 것이 없으면 출력 없이 status 3', () => {
  const r = run(['drain', 'claim']);
  assert.equal(r.status, 3);
  assert.equal(r.stdout.trim(), '');
});
```

- [ ] **Step 2: 실패 확인**

Run: `node --test test/cli.test.mjs` — Expected: FAIL (unknown command `drain`)

- [ ] **Step 3: 구현**

```js
// src/commands/drain-cli.mjs
// 드레인 상태를 셸/스킬에서 다루는 창구. claim 출력은 기계가 읽으므로 JSON 한 줄.
import { beginDrain, claimNext, markDone, markFail, takeReport, readDrain } from '../lib/drain.mjs';

export function runDrainCli(sub, opts) {
  if (sub === 'begin') {
    const pending = beginDrain();
    console.log(`pending: ${pending.length}`);
    for (const p of pending) console.log(`  - ${p.kind}: ${p.title}  ·${p.slug}`);
    return 0;
  }
  if (sub === 'claim') {
    const it = claimNext();
    if (!it) return 3; // 처리할 것 없음/이미 진행 중 — 러너 루프 종료 신호
    console.log(JSON.stringify({ slug: it.slug, bucket: it.bucket, kind: it.kind, title: it.title }));
    return 0;
  }
  if (sub === 'done' || sub === 'fail') {
    if (!opts.slug) { console.error('samwise: --slug 가 필요합니다'); return 1; }
    const r = sub === 'done' ? markDone(opts.slug) : markFail(opts.slug, opts.note);
    if (r.code !== 0) { console.error(`samwise: ${r.errors.join(', ')}`); return 1; }
    return 0;
  }
  if (sub === 'status') {
    const rows = readDrain();
    const by = (s) => rows.filter((r) => r.status === s).length;
    console.log(`pending ${by('pending')} · running ${by('running')} · done ${by('done')} · failed ${by('failed')}`);
    return 0;
  }
  if (sub === 'report') {
    for (const e of takeReport()) console.log(JSON.stringify(e));
    return 0;
  }
  console.error('samwise: drain begin|claim|done|fail|status|report');
  return 1;
}
```

`bin/samwise.mjs` 에 `case 'drain': code = runDrainCli(sub, flags); break;` + usage 갱신.

- [ ] **Step 4: 통과 확인 + 전체 테스트** — `node --test` PASS

- [ ] **Step 5: 커밋**

```bash
git add src/commands/drain-cli.mjs bin/samwise.mjs test/cli.test.mjs
git commit -m "feat: drain CLI (begin/claim/done/fail/status/report)"
```

---

### Task 4: 러너 — `drain run` (headless 소진) · `drain kickoff` (백그라운드 시작)

**Files:**
- Create: `src/commands/drain-run.mjs`
- Modify: `bin/samwise.mjs` — `drain run`·`drain kickoff` 분기
- Test: `test/drain-run.test.mjs`

**설계:**
- `drain run`: `beginDrain()` 후 루프 — `claimNext()` → 항목마다 headless 실행 → 성공 exit 0 이면 `markDone`, 아니면 `markFail`. **내부 상한: 한 번의 run 에서 최대 5건, 항목당 시간 상한 20분**(스펙 §7.2 "내부 기본 상한").
- headless 명령: `claude -p "/samwise work-item <bucket>:<slug>" --allowedTools <무인 허용 목록>` — cwd 는 그 버킷 store 디렉토리. 무인 허용 목록(스펙 §7.3 그대로):
  `WebSearch`, `WebFetch`, `Read`, `Write`, `Edit`, `Glob`, `Grep`, `Bash(node C:/Projects/samwise-tool/bin/samwise.mjs *)`
- **테스트 주입점**: 실행 파일과 인자를 env `SAMWISE_DRAIN_CMD` 로 덮을 수 있게 한다(기본 `claude`). 테스트는 가짜 스크립트(`node fake-worker.mjs`)로 대체해 spawn 로직을 검증한다 — 진짜 claude 를 띄우는 테스트는 만들지 않는다.
- **중복 러너 방지**: `<SAMWISE_HOME>/drain.runner.json` 에 `{pid, startedAt}` 기록. 시작 시 살아 있는 pid 면 그대로 종료(메시지). 프로세스 생존 확인은 `process.kill(pid, 0)` + EPERM 생존 취급 (sessions.mjs 의 alive 패턴).
- `drain kickoff`: `spawn(process.execPath, [bin, 'drain', 'run'], { detached: true, stdio: 'ignore' }).unref()` 후 즉시 종료 — `/samwise 퇴근` 이 부르는 진입점. 로그는 `<SAMWISE_HOME>/drain.log` 로 리다이렉트(`fs.openSync` 한 fd 를 stdio 로).

- [ ] **Step 1: 실패하는 테스트 작성**

```js
// test/drain-run.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runDrain } from '../src/commands/drain-run.mjs';
import { writeRegistry } from '../src/lib/store.mjs';
import { readDrain } from '../src/lib/drain.mjs';

let home;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-drun-'));
  process.env.SAMWISE_HOME = home;
});

function seedQueued(slug, kind) {
  writeRegistry('personal', [
    { title: `t-${slug}`, slug, type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: kind },
  ]);
}

// 인자를 파일로 남기고 성공/실패를 흉내 내는 가짜 워커
function fakeWorker(exitCode) {
  const p = path.join(home, 'fake-worker.mjs');
  fs.writeFileSync(p, `
    import fs from 'node:fs';
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
    process.exit(${exitCode});
  `, 'utf8');
  process.env.FAKE_LOG = path.join(home, 'calls.log');
  process.env.SAMWISE_DRAIN_CMD = `${process.execPath} ${p}`;
  return () => fs.readFileSync(process.env.FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
}

test('runDrain 은 항목마다 워커를 부르고 성공을 done 으로 남긴다', async () => {
  const calls = fakeWorker(0);
  seedQueued('a', 'research');
  await runDrain();
  assert.equal(readDrain()[0].status, 'done');
  const argv = calls()[0];
  assert.ok(argv.includes('-p'));
  assert.ok(argv.some((x) => x.includes('work-item personal:a')));
  assert.ok(argv.includes('--allowedTools'));
});

test('워커 실패는 failed 로 남는다', async () => {
  fakeWorker(1);
  seedQueued('a', 'research');
  await runDrain();
  assert.equal(readDrain()[0].status, 'failed');
});

test('상한을 넘는 항목은 남겨 둔다', async () => {
  fakeWorker(0);
  writeRegistry('personal', Array.from({ length: 7 }, (_, i) => (
    { title: `T${i}`, slug: `s-${i}`, type: 'idea', status: 'open', bucket: 'personal', created: '2026-08-01', queued: 'research' }
  )));
  await runDrain({ max: 5 });
  const rows = readDrain();
  assert.equal(rows.filter((r) => r.status === 'done').length, 5);
  assert.equal(rows.filter((r) => r.status === 'pending').length, 2);
});

test('러너가 이미 살아 있으면 시작하지 않는다', async () => {
  fakeWorker(0);
  seedQueued('a', 'research');
  fs.writeFileSync(path.join(home, 'drain.runner.json'),
    JSON.stringify({ pid: process.pid, startedAt: Date.now() }), 'utf8');
  const r = await runDrain();
  assert.equal(r, 'already-running');
  assert.equal(readDrain().length, 0);
});
```

- [ ] **Step 2: 실패 확인** — `node --test test/drain-run.test.mjs` → 모듈 없음 FAIL

- [ ] **Step 3: 구현**

```js
// src/commands/drain-run.mjs
// 자리 비운 사이 큐를 소진하는 러너. 항목마다 headless claude 를 제한된 도구로 띄운다.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { beginDrain, claimNext, markDone, markFail } from '../lib/drain.mjs';
// SAMWISE_HOME·버킷 경로 헬퍼는 config.mjs 실제 이름에 맞춰 import

const MAX_ITEMS = 5;             // 한 창구에서 처리할 최대 건수 (§7.2 내부 상한)
const ITEM_TIMEOUT_MS = 20 * 60 * 1000; // 항목당 시간 상한

// §7.3 무인 허용 범위 — 이 목록 밖 도구는 headless 가 쓸 수 없다.
const ALLOWED = [
  'WebSearch', 'WebFetch', 'Read', 'Write', 'Edit', 'Glob', 'Grep',
  'Bash(node C:/Projects/samwise-tool/bin/samwise.mjs *)',
];

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function runnerFile() { return path.join(/* SAMWISE_HOME */, 'drain.runner.json'); }

function acquireRunner() {
  try {
    const o = JSON.parse(fs.readFileSync(runnerFile(), 'utf8'));
    if (o && typeof o.pid === 'number' && alive(o.pid)) return false;
  } catch { /* 없음/깨짐 → 진행 */ }
  fs.writeFileSync(runnerFile(), JSON.stringify({ pid: process.pid, startedAt: Date.now() }), 'utf8');
  return true;
}

function releaseRunner() {
  try { fs.unlinkSync(runnerFile()); } catch { /* 이미 없음 */ }
}

function workerCmd() {
  const raw = process.env.SAMWISE_DRAIN_CMD || 'claude';
  const [cmd, ...pre] = raw.split(' ');
  return { cmd, pre };
}

function runOne(it) {
  return new Promise((resolve) => {
    const { cmd, pre } = workerCmd();
    const args = [...pre, '-p', `/samwise work-item ${it.bucket}:${it.slug}`, '--allowedTools', ...ALLOWED];
    const cwd = /* <SAMWISE_HOME>/<it.bucket> */;
    const c = spawn(cmd, args, { cwd, stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(() => { try { c.kill(); } catch { /* 이미 끝남 */ } }, ITEM_TIMEOUT_MS);
    c.on('error', () => { clearTimeout(timer); resolve(false); });
    c.on('close', (code) => { clearTimeout(timer); resolve(code === 0); });
  });
}

export async function runDrain({ max = MAX_ITEMS } = {}) {
  if (!acquireRunner()) return 'already-running';
  try {
    beginDrain();
    for (let n = 0; n < max; n++) {
      const it = claimNext();
      if (!it) break;
      const ok = await runOne(it);
      if (ok) markDone(it.slug);
      else markFail(it.slug, 'headless-failed');
    }
    return 'done';
  } finally {
    releaseRunner();
  }
}

// /samwise 퇴근 이 부르는 진입점 — 러너를 백그라운드로 떼어 놓고 즉시 돌아온다.
export function kickoffDrain(binPath) {
  const log = fs.openSync(path.join(/* SAMWISE_HOME */, 'drain.log'), 'a');
  spawn(process.execPath, [binPath, 'drain', 'run'], {
    detached: true, stdio: ['ignore', log, log], windowsHide: true,
  }).unref();
}
```

주의 — `SAMWISE_DRAIN_CMD` 를 공백으로 쪼개는 것은 테스트 주입용 단순 규약이다(경로에 공백 없는 테스트 환경 전제). 기본값 `claude` 실사용 경로에는 영향 없다.

`bin/samwise.mjs`: `drain run` → `await runDrain()` 결과 출력, `drain kickoff` → `kickoffDrain(자기 bin 경로)` 후 "드레인을 백그라운드로 시작했습니다" 출력. bin 이 async 를 지원하지 않으면 top-level await 또는 `.then` 으로 exit 코드 처리.

- [ ] **Step 4: 통과 확인 + 전체 테스트** — `node --test` PASS

- [ ] **Step 5: 커밋**

```bash
git add src/commands/drain-run.mjs bin/samwise.mjs test/drain-run.test.mjs
git commit -m "feat: 드레인 러너 (drain run·kickoff, headless 소진)"
```

---

### Task 5: SKILL.md — 퇴근 · work · work-item 절차

**Files:**
- Modify: `skills/samwise/SKILL.md`

- [ ] **Step 1: 인자 분기 갱신** — `work` · `퇴근` · `work-item <bucket>:<slug>` 를 지원 목록으로. "다음 단계" 안내 문구 삭제.

- [ ] **Step 2: `## 퇴근 (자리 비움)` 절 추가:**
  1. `node C:/Projects/samwise-tool/bin/samwise.mjs drain begin` 출력을 보여주고 (0건이면 "큐가 비어 있습니다" 후 종료),
  2. `node C:/Projects/samwise-tool/bin/samwise.mjs drain kickoff` 실행.
  3. "N건을 백그라운드로 처리합니다. 기계를 켜 두세요. 결과는 다음 첫 세션 요약에 실립니다." 보고. 세션은 닫아도 된다(러너는 detached).

- [ ] **Step 3: `## 즉시 소진 (work)` 절 추가:**
  1. `drain begin` → 0건이면 종료.
  2. 루프: `drain claim` → exit 3 이면 루프 종료. JSON 의 kind 에 따라 이 세션에서 research/prototype 절차(계획 2 의 절)를 직접 수행 → 성공하면 `drain done --slug <slug>`, 실패하면 `drain fail --slug <slug> --note "<사유>"`.
  3. 5건을 넘으면 멈추고 남은 건수를 보고한다 (상한은 러너와 같게).
  4. 끝나면 `drain status` 로 결과 보고.

- [ ] **Step 4: `## 단일 항목 처리 (work-item <bucket>:<slug>)` 절 추가** — headless 러너 전용 진입점임을 명시:
  1. 인자에서 bucket·slug 를 얻는다. `item detail --slug <slug>` 로 세부 파일 확보.
  2. 항목의 queued 값에 따라 research 또는 prototype 절차(계획 2 의 절)를 수행한다.
  3. 절차가 끝나면 `item queue --slug <slug> --set none`. **drain done/fail 은 부르지 않는다** — 그건 러너(부모 프로세스)가 exit code 를 보고 기록한다. 성공이면 exit 0, 실패면 지시 없이도 비정상 종료가 fail 로 남는다.
  4. 이 모드에서는 사용자에게 되묻지 않는다. 판단이 필요하면 보수적으로 접고, 세부 파일에 "확인 필요" 메모를 남긴 뒤 성공 종료한다.

- [ ] **Step 5: 커밋**

```bash
git add skills/samwise/SKILL.md
git commit -m "feat: SKILL 퇴근·work·work-item 절차"
```

---

## Self-Review 결과

- §7.1 신호 트리거·중단재개 idempotent → Task 1(상태 전이·stale 회수)·Task 4(러너 pid 방지). §7.2 즉시 모드·내부 상한 → Task 4 max=5 + Task 5 work 절. §7.3 무인 권한 → Task 4 ALLOWED 목록. "다음 날 첫 요약 보고" → Task 2.
- 2차 퇴근 라벨 구분은 스펙이 "동작은 같다"고 못박아 별도 구현 없음.
- store push(§7.1 마지막 줄 "bot이 커밋·push")는 계획 4 범위로 미룸.
- drain.yaml 은 SAMWISE_HOME 루트라 어느 store 에도 커밋되지 않음 (governance 안전).
