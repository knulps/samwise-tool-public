# samwise git 동기화 (계획 4) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) 문법.

**Goal:** 버킷 store 의 변경을 무인으로 커밋·push 하는 `samwise sync` 를 만들고, 드레인·조사·프로토타입의 마무리에 끼운다.

**Architecture:** store 별로 "repo 면 add→commit→push, 아니면 조용히 건너뜀"을 수행하는 `syncStore(bucket)` 하나가 핵심이다. push 실패(오프라인·원격 없음)는 비치명 — 다음 sync 가 밀린 커밋까지 같이 민다. 커밋 identity 는 **git global 설정을 그대로 쓴다**(임의 지정 금지 — 사용자 지침).

**Tech Stack:** Node ESM, `node:child_process.execFileSync`(git 호출, 셸 미경유), node:test. 새 의존성 없음.

**검증 예시:**
- `~/samwise/personal` 을 Git 저장소로 두고 원격은 `https://git.example.com/demo/personal-notes.git`처럼 별도로 설정한다. 이 주소는 설명용이다.
- `~/samwise/work` 는 Git 저장소만 만들 수 있다. **원격 없으면 로컬 커밋만** 한다.
- `inbox.md`·`drain.yaml` 은 SAMWISE_HOME 루트라 어느 store 에도 안 들어간다 (governance 안전).
- config.mjs 의 버킷 경로 헬퍼 이름은 실제 파일에서 확인해 맞춘다 (`BUCKETS` 상수 존재).

---

### Task 1: syncStore — repo 감지 · 커밋 · push

**Files:**
- Create: `src/lib/sync.mjs`
- Test: `test/sync.test.mjs`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
// test/sync.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { syncStore } from '../src/lib/sync.mjs';

let home;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-sync-'));
  process.env.SAMWISE_HOME = home;
});

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });

// 테스트 전용 저장소 — identity 는 테스트 픽스처로 로컬에만 박는다
function makeStore(bucket, { remote = false } = {}) {
  const dir = path.join(home, bucket);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 'test@samwise.local');
  git(dir, 'config', 'user.name', 'samwise-test');
  fs.writeFileSync(path.join(dir, 'items.yaml'), '[]\n', 'utf8');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  let bare = null;
  if (remote) {
    bare = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-bare-'));
    execFileSync('git', ['init', '-q', '--bare', bare]);
    git(dir, 'remote', 'add', 'origin', bare);
    git(dir, 'push', '-q', 'origin', 'HEAD');
  }
  return { dir, bare };
}

test('변경이 있으면 커밋하고 push 한다', () => {
  const { dir, bare } = makeStore('personal', { remote: true });
  fs.writeFileSync(path.join(dir, 'items.yaml'), '- title: 새 항목\n', 'utf8');
  const r = syncStore('personal');
  assert.equal(r.code, 0);
  assert.equal(r.committed, true);
  assert.equal(r.pushed, true);
  const remoteLog = execFileSync('git', ['-C', bare, 'log', '--oneline'], { encoding: 'utf8' });
  assert.match(remoteLog, /samwise: 자동 동기화/);
});

test('변경이 없으면 아무것도 안 한다', () => {
  makeStore('personal', { remote: true });
  const r = syncStore('personal');
  assert.equal(r.code, 0);
  assert.equal(r.committed, false);
});

test('원격이 없으면 커밋만 하고 push 는 건너뛴다', () => {
  const { dir } = makeStore('personal');
  fs.writeFileSync(path.join(dir, 'items.yaml'), '- title: x\n', 'utf8');
  const r = syncStore('personal');
  assert.equal(r.code, 0);
  assert.equal(r.committed, true);
  assert.equal(r.pushed, false);
  assert.equal(r.reason, 'no-remote');
  assert.match(git(dir, 'log', '--oneline'), /samwise: 자동 동기화/);
});

test('repo 가 아니면 조용히 건너뛴다', () => {
  fs.mkdirSync(path.join(home, 'personal'), { recursive: true });
  const r = syncStore('personal');
  assert.equal(r.code, 0);
  assert.equal(r.skipped, 'no-repo');
});

test('push 실패는 비치명 — 커밋은 남는다', () => {
  const { dir } = makeStore('personal', { remote: true });
  // 원격을 존재하지 않는 경로로 바꿔 push 를 실패시킨다
  git(dir, 'remote', 'set-url', 'origin', path.join(home, 'no-such-remote'));
  fs.writeFileSync(path.join(dir, 'items.yaml'), '- title: y\n', 'utf8');
  const r = syncStore('personal');
  assert.equal(r.code, 0);
  assert.equal(r.committed, true);
  assert.equal(r.pushed, false);
  assert.equal(r.reason, 'push-failed');
});
```

- [ ] **Step 2: 실패 확인**

Run: `cd /c/Projects/samwise-tool && node --test test/sync.test.mjs`
Expected: FAIL — `Cannot find module '.../src/lib/sync.mjs'`

- [ ] **Step 3: 최소 구현**

```js
// src/lib/sync.mjs
// store 를 원격으로 미는 무인 동기화. 실패는 조용히 다음 기회로 —
// push 못 한 커밋은 로컬에 쌓였다가 다음 sync 가 같이 민다.
// 커밋 identity 는 git global 설정을 그대로 쓴다(임의 지정 금지 — 사용자 지침).
import { execFileSync } from 'node:child_process';
// 버킷 경로 헬퍼는 config.mjs 실제 이름에 맞춰 import

function git(dir, args, opts = {}) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...opts,
  });
}

export function syncStore(bucket) {
  const dir = /* <SAMWISE_HOME>/<bucket> */;
  try {
    git(dir, ['rev-parse', '--git-dir']);
  } catch {
    return { code: 0, bucket, skipped: 'no-repo' };
  }

  git(dir, ['add', '-A']);
  const dirty = git(dir, ['status', '--porcelain']).trim() !== '';
  if (dirty) {
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    git(dir, ['commit', '-q', '-m', `samwise: 자동 동기화 ${stamp}`]);
  }

  // push 는 커밋이 없어도 시도할 가치가 있다(전에 밀린 커밋이 있을 수 있다).
  let hasRemote = false;
  try {
    hasRemote = git(dir, ['remote']).trim() !== '';
  } catch {
    hasRemote = false;
  }
  if (!hasRemote) return { code: 0, bucket, committed: dirty, pushed: false, reason: 'no-remote' };

  try {
    git(dir, ['push', '-q', 'origin', 'HEAD']);
    return { code: 0, bucket, committed: dirty, pushed: true };
  } catch {
    return { code: 0, bucket, committed: dirty, pushed: false, reason: 'push-failed' };
  }
}
```

주의: `new Date()` 인자 없는 호출이 든 stamp 는 테스트하지 않는 표시용 문자열이므로 그대로 둔다. 테스트가 시간을 고정할 필요는 없다.

- [ ] **Step 4: 통과 확인** — `node --test test/sync.test.mjs` PASS (5/5)

- [ ] **Step 5: 전체 테스트 + 커밋**

```bash
git add src/lib/sync.mjs test/sync.test.mjs
git commit -m "feat: store 무인 동기화 (syncStore)"
```

---

### Task 2: CLI `samwise sync` + 드레인 마무리에 연결

**Files:**
- Create: `src/commands/sync-cli.mjs`
- Modify: `bin/samwise.mjs` — `case 'sync'` + usage
- Modify: `src/commands/drain-run.mjs` — `runDrain` 이 끝날 때 두 버킷 sync
- Test: `test/cli.test.mjs`·`test/drain-run.test.mjs` 에 추가

- [ ] **Step 1: 실패하는 테스트 작성**

`test/cli.test.mjs` (기존 run 헬퍼 재사용):
```js
test('sync 는 repo 없는 버킷을 조용히 건너뛴다', () => {
  const r = run(['sync']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /personal.*건너뜀/);
  assert.match(r.stdout, /work.*건너뜀/);
});
```

`test/drain-run.test.mjs` (기존 fakeWorker 픽스처 재사용):
```js
test('runDrain 은 끝나면 store 를 동기화한다', async () => {
  const calls = fakeWorker(0);
  seedQueued('a', 'research');
  // personal 을 진짜 repo 로 만들어 sync 가 커밋을 남기는지 본다
  const dir = path.join(home, 'personal');
  execFileSync('git', ['-C', dir, 'init', '-q']);
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@samwise.local']);
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'samwise-test']);
  await runDrain();
  const log = execFileSync('git', ['-C', dir, 'log', '--oneline'], { encoding: 'utf8' });
  assert.match(log, /samwise: 자동 동기화/);
});
```
(import 에 `execFileSync` 추가 필요.)

- [ ] **Step 2: 실패 확인** — `node --test test/cli.test.mjs test/drain-run.test.mjs` FAIL

- [ ] **Step 3: 구현**

```js
// src/commands/sync-cli.mjs
import { syncStore } from '../lib/sync.mjs';
// BUCKETS 는 config.mjs 에서

export function runSync(opts) {
  const buckets = opts.bucket ? [opts.bucket] : BUCKETS;
  for (const b of buckets) {
    const r = syncStore(b);
    if (r.skipped) console.log(`${b}: 건너뜀 (${r.skipped})`);
    else if (r.pushed) console.log(`${b}: ${r.committed ? '커밋·push 완료' : '밀린 커밋 push 완료'}`);
    else console.log(`${b}: 커밋만 완료 (${r.reason})`);
  }
  return 0;
}
```

`bin/samwise.mjs`: `case 'sync': code = runSync(flags); break;` + usage.

`drain-run.mjs` 의 `runDrain` — 루프 뒤 `finally` 앞에:
```js
    // 처리 결과를 각 store 원격으로 (§7.1 마지막 줄). 실패는 비치명.
    syncStore('personal');
    syncStore('work');
```
(import 추가. BUCKETS 순회로 써도 된다 — 실제 코드에 맞춰라.)

- [ ] **Step 4: 통과 확인 + 전체 테스트** — `node --test` PASS

- [ ] **Step 5: 커밋**

```bash
git add src/commands/sync-cli.mjs bin/samwise.mjs src/commands/drain-run.mjs test/cli.test.mjs test/drain-run.test.mjs
git commit -m "feat: samwise sync CLI + 드레인 마무리 동기화"
```

---

### Task 3: SKILL.md — 대화 절차 마무리에 sync

**Files:**
- Modify: `skills/samwise/SKILL.md`

- [ ] **Step 1:** 조사(research)·프로토타입(prototype)·정리(triage) 절차의 마지막 단계(lint 다음)에 한 줄 추가:
   `node C:/Projects/samwise-tool/bin/samwise.mjs sync` — 출력을 사용자에게 한 줄로 전달.
   work 버킷이 "커밋만 완료 (no-remote)" 로 나오면 원격이 연결되지 않아 로컬 커밋만 생성됐다고 안내한다.

- [ ] **Step 2: 커밋**

```bash
git add skills/samwise/SKILL.md
git commit -m "feat: SKILL 절차 마무리에 store 동기화"
```

---

## Self-Review 결과

- 스펙 §7.1의 큐 처리 후 동기화는 Task 1·2에서 다룬다. `syncStore`는 버킷별로 동작하고 `inbox.md`와 `drain.yaml`은 버킷 밖에 둔다. Git에 설정된 작성자와 인증을 사용한다. 원격을 연결하기 전에는 로컬 커밋만 만든다.
- push 재시도 설계: 실패를 삼키고 다음 sync 가 밀린 커밋까지 미는 방식이라 별도 재시도 큐 불필요.
