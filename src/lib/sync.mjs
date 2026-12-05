// src/lib/sync.mjs
// store 를 원격으로 미는 무인 동기화. 실패는 조용히 다음 기회로 —
// push 못 한 커밋은 로컬에 쌓였다가 다음 sync 가 같이 민다.
// 커밋 identity 는 git global 설정을 그대로 쓴다(임의 지정 금지 — 사용자 지침).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { bucketDir, nowStamp, BUCKETS } from './config.mjs';

function git(dir, args, opts = {}) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...opts,
  });
}

// 경로 두 개가 같은 폴더를 가리키는지 비교하려면 표기를 맞춰야 한다 —
// git 은 forward slash 로 답하고, Windows 는 대소문자·짧은 이름(8.3)까지 뒤섞인다.
function canonicalPath(p) {
  let real = p;
  try {
    real = fs.realpathSync(p);
  } catch {
    // 아직 없는 경로면 표기 정리만 하고 넘어간다
  }
  let out = path.resolve(real).replace(/\\/g, '/').replace(/\/+$/, '');
  if (process.platform === 'win32' || process.platform === 'darwin') out = out.toLowerCase();
  return out;
}

// 원자 쓰기 잔재(*.tmp)와 비밀 파일이 무필터 `add -A` 로 원격까지 따라 올라가는 걸 막는다.
const BASE_IGNORES = [
  'node_modules/',
  '.env',
  '.env.*',
  '*.pem',
  '*.key',
  '*.tmp',
  '*.lock',
  '*.lock.dead.*',
];
const SEED_HEADER = '# samwise 기본 보호';

// .gitignore 는 "아직 tracked 가 아닌" 파일만 막는다. store 에 `.env` 가 과거에 한 번
// 커밋돼 tracked 인 상태면, 값이 바뀔 때마다 `add -A` 가 그대로 스테이징해 무인 push 로
// 원격까지 나간다. 그래서 비밀 패턴은 tracked 여부와 무관한 pathspec 으로도 한 번 더 뺀다.
// node_modules/·*.tmp·*.lock 같은 비-비밀 항목은 위의 .gitignore 병합 방어로 충분하다 —
// 여기에는 새어 나가면 되돌릴 수 없는 것(비밀)만 둔다.
//
// 실측(2026-08-05, git 2.47.1 windows): glob magic 없는 `:(exclude).env` 는 최상위 `.env`
// 하나만 걸리고 `sub/.env` 는 그대로 스테이징된다. `:(exclude).env.*` 도 패턴이 경로 앞에
// 고정돼 최상위만 걸린다(반면 `:(exclude)*.pem` 은 앞이 `*` 라 하위까지 걸린다 — 형태마다
// 다르다). `**/` 가 0개 이상의 경로 조각에 맞는 `:(glob,exclude)**/...` 형태만 최상위와
// 하위 폴더를 한 가지 규칙으로 모두 덮으므로, 네 패턴 전부 이 형태로 통일한다.
// icase: pathspec glob 은 core.ignorecase 와 무관하게 대소문자를 가린다(실측) —
// `server.PEM`·`.ENV` 가 그대로 빠져나가므로 대소문자 무시를 명시한다.
const SECRET_GLOBS = ['**/.env', '**/.env.*', '**/*.pem', '**/*.key'];
const SECRET_PATHSPECS = SECRET_GLOBS.map((g) => `:(glob,icase,exclude)${g}`);
// reset 용 — 같은 패턴의 긍정형. 제외형은 add 에서, 긍정형은 index 내리기에서 쓴다.
const SECRET_UNSTAGE = SECRET_GLOBS.map((g) => `:(glob,icase)${g}`);

// "없을 때만 씨딩" 은 사용자가 이미 `.gitignore` 를 둔 store 를 무방비로 남긴다 —
// 그 파일이 `*.log` 한 줄뿐이어도 씨딩을 통째로 건너뛰어 .env 가 원격까지 올라간다.
// 그래서 기존 내용은 그대로 두고 기준 항목 중 빠진 줄만 덧붙인다(idempotent).
// 이미 다 있으면 파일을 건드리지 않는다 — 안 그러면 매 회차 자동 커밋이 쌓인다.
// 실패해도 동기화 자체를 멈추지 않는다(무인 러너).
function seedGitignore(dir) {
  const file = path.join(dir, '.gitignore');
  try {
    let cur = '';
    try {
      cur = fs.readFileSync(file, 'utf8');
    } catch {
      cur = ''; // 아직 없다 → 기준 항목 전체를 새로 쓴다
    }
    const have = new Set(cur.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
    const missing = BASE_IGNORES.filter((l) => !have.has(l));
    if (!missing.length) return;
    const pad = cur === '' || cur.endsWith('\n') ? '' : '\n';
    const header = have.has(SEED_HEADER) ? '' : `${SEED_HEADER}\n`;
    fs.writeFileSync(file, `${cur}${pad}${header}${missing.join('\n')}\n`, 'utf8');
  } catch {
    // 쓰기 실패는 조용히 넘긴다 — 다음 회차에 다시 시도된다
  }
}

export function syncStore(bucket) {
  // bucket 이름이 그대로 폴더 경로가 된다 — 목록 밖 값을 받으면 `..` 로 store 밖
  // 임의 저장소에서 add -A·commit·push 가 돈다. 모든 호출처의 공통 입구인 여기서 막는다.
  if (!BUCKETS.includes(bucket)) return { code: 1, bucket, skipped: 'unknown-bucket' };
  const dir = bucketDir(bucket);
  // `rev-parse --git-dir` 는 조상 폴더 어디든 repo 면 성공한다 — 버킷 폴더 자신이 repo 가
  // 아닌데 그대로 진행하면, pathspec 없는 `add -A` 가 조상 repo 워킹트리 전체(inbox.md·
  // drain.yaml 같은 개인 파일까지)를 무인 커밋·push 한다. toplevel 이 버킷 폴더와
  // 정확히 같을 때만 손댄다.
  let top;
  try {
    top = git(dir, ['rev-parse', '--show-toplevel']).trim();
  } catch {
    return { code: 0, bucket, skipped: 'no-repo' };
  }
  if (!top || canonicalPath(top) !== canonicalPath(dir)) {
    return { code: 0, bucket, skipped: 'no-repo' };
  }

  seedGitignore(dir);

  // identity 미설정·훅 거부·병합 충돌 등으로 커밋이 막혀도 여기서 죽지 않는다 —
  // 무인 러너가 이 한 줄 때문에 통째로 넘어가면 안 된다.
  let dirty = false;
  try {
    // 제외 pathspec 만 준 `add -A` 는 git 이 "나머지 전부" 를 대상으로 친다(실측 확인).
    git(dir, ['add', '-A', '--', ...SECRET_PATHSPECS]);
    // 제외는 "새 스테이징"만 막는다 — 수정 전 회차가 스테이징해 두고 commit 이 막혔던
    // 잔재(또는 사람이 add -f 한 것)가 index 에 남아 있으면 이번 커밋에 그대로 실린다.
    // 커밋 직전에 비밀 경로를 index 에서 내린다(워킹트리 파일은 그대로).
    // 실패하면 밖의 catch 로 떨어져 commit-failed — 새는 쪽이 아니라 멈추는 쪽으로.
    git(dir, ['reset', '-q', '--', ...SECRET_UNSTAGE]);
    // "워킹트리에 뭔가 있다" 가 아니라 "index 에 올라간 게 있다" 를 봐야 한다.
    // 제외한 비밀 파일은 add 뒤에도 워킹트리 변경(` M .env`)·미추적(`?? .env`)으로 남는데,
    // 그걸 dirty 로 읽으면 스테이징이 빈 채로 commit 을 불러 매 회차 commit-failed 가 난다.
    // porcelain 의 첫 칸이 index 상태다 — 공백(스테이징 없음)과 `?`(미추적)만 걸러 낸다.
    // HEAD 가 아직 없는 저장소에서도 그대로 동작한다(`diff --cached` 와 달리).
    dirty = git(dir, ['status', '--porcelain'])
      .split('\n')
      .some((l) => l.length > 0 && l[0] !== ' ' && l[0] !== '?');
    if (dirty) {
      git(dir, ['commit', '-q', '-m', `samwise: 자동 동기화 ${nowStamp()}`]);
    }
  } catch {
    return { code: 0, bucket, committed: false, pushed: false, reason: 'commit-failed' };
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
    // 알려진 한계: non-fast-forward(원격이 앞서 있는 경우)는 여기서 풀리지 않는다.
    // 계속 push-failed 로 돌아오고 커밋은 로컬에만 쌓인다. 원격이 앞서는 상황은 사실상
    // 두 기계가 같은 store 를 쓸 때만 생기는데, 두 기계 동기화는 스펙상 Non-Goal 이다
    // (초기 사용은 1대 전제). 다기계를 지원하게 되면 여기에 pull/rebase 경로가 필요하다 —
    // 자동 rebase 는 무인 러너에서 충돌을 만들 수 있어 그때 별도 설계가 있어야 한다.
    return { code: 0, bucket, committed: dirty, pushed: false, reason: 'push-failed' };
  }
}
