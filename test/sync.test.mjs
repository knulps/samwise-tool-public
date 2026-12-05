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
  // 첫 회차는 기본 .gitignore 씨딩이 실제 변경이라 커밋이 난다 — 그 뒤가 정상 상태다
  syncStore('personal');
  const r = syncStore('personal');
  assert.equal(r.code, 0);
  assert.equal(r.committed, false); // 씨딩이 매 회차 커밋을 만들면 안 된다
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

test('커밋이 막혀도 예외 없이 돌아온다 — 무인 러너가 통째로 죽지 않게', () => {
  const { dir } = makeStore('personal');
  // 훅으로 커밋을 막는다 (identity 미설정·병합 충돌 등과 같은 자리에서 나는 실패)
  const hooks = path.join(home, 'hooks');
  fs.mkdirSync(hooks, { recursive: true });
  fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', 'utf8');
  fs.chmodSync(path.join(hooks, 'pre-commit'), 0o755);
  git(dir, 'config', 'core.hooksPath', hooks.replace(/\\/g, '/'));
  fs.writeFileSync(path.join(dir, 'items.yaml'), '- title: z\n', 'utf8');
  const r = syncStore('personal');
  assert.equal(r.code, 0);
  assert.equal(r.committed, false);
  assert.equal(r.pushed, false);
  assert.equal(r.reason, 'commit-failed');
});

// bucket 이름이 그대로 폴더 경로가 된다 — 목록 밖 값을 흘려보내면 `..` 로
// store 밖 임의 저장소에서 add -A·commit·push 가 돈다. 입구에서 막혀야 한다.
test('목록 밖 bucket 은 git 명령 없이 거부된다 (`..` 탈출 차단)', () => {
  const victim = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-victim-'));
  execFileSync('git', ['init', '-q', victim]);
  git(victim, 'config', 'user.email', 'test@samwise.local');
  git(victim, 'config', 'user.name', 'samwise-test');
  fs.writeFileSync(path.join(victim, 'secret.txt'), 'x', 'utf8');

  const escape = path.relative(home, victim).split(path.sep).join('/');
  const r = syncStore(escape);
  assert.equal(r.code, 1);
  assert.equal(r.skipped, 'unknown-bucket');
  // 피해자 저장소는 그대로다 — 스테이징도 커밋도 없다
  assert.match(git(victim, 'status', '--porcelain'), /^\?\? secret\.txt/m);
});

// bucketDir 자신이 repo 가 아니어도 조상 폴더가 repo 면 `rev-parse --git-dir` 는 성공한다.
// 그 상태로 pathspec 없는 `git add -A` 를 돌리면 조상 repo 워킹트리 전체(inbox.md·drain.yaml
// 같은 개인 파일까지)가 무인 커밋·push 된다. toplevel 이 bucketDir 과 같을 때만 손대야 한다.
test('조상 폴더가 repo 여도 버킷 폴더가 repo 가 아니면 건너뛴다', () => {
  // SAMWISE_HOME 자체를 repo 로 만든다 — 버킷 폴더는 repo 가 아니다
  execFileSync('git', ['init', '-q', home]);
  git(home, 'config', 'user.email', 'test@samwise.local');
  git(home, 'config', 'user.name', 'samwise-test');
  fs.writeFileSync(path.join(home, 'seed.txt'), 'seed\n', 'utf8');
  git(home, 'add', '-A');
  git(home, 'commit', '-q', '-m', 'ancestor init');
  const before = git(home, 'rev-parse', 'HEAD').trim();

  fs.mkdirSync(path.join(home, 'personal'), { recursive: true });
  fs.writeFileSync(path.join(home, 'inbox.md'), '개인 메모\n', 'utf8');

  const r = syncStore('personal');
  assert.equal(r.code, 0);
  assert.equal(r.skipped, 'no-repo');
  // 조상 repo 는 그대로 — 새 커밋도, 스테이징도 없다
  assert.equal(git(home, 'rev-parse', 'HEAD').trim(), before);
  assert.match(git(home, 'status', '--porcelain'), /^\?\? inbox\.md/m);
});

test('runSync 도 목록 밖 bucket 을 오류로 끝낸다', async () => {
  const { runSync } = await import('../src/commands/sync-cli.mjs');
  assert.equal(runSync({ bucket: '../evil' }), 1);
});

// 프로토타입 기능이 store 안에 파일을 만들도록 부추기므로, 무필터 `add -A` 는
// .env 같은 비밀과 원자 쓰기 잔재(*.tmp)를 그대로 원격에 올린다. 기본 .gitignore 를 씨딩한다.
test('.gitignore 가 없으면 기본값을 만들고 비밀·잔재 파일은 커밋에서 빠진다', () => {
  const { dir } = makeStore('personal');
  fs.writeFileSync(path.join(dir, '.env'), 'TOKEN=secret\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'items.yaml.tmp'), 'partial\n', 'utf8');
  fs.mkdirSync(path.join(dir, 'node_modules', 'left-pad'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', 'left-pad', 'index.js'), 'x\n', 'utf8');
  // 잠금 파일·회수 잔해 — sync 는 잠금을 안 잡으므로 다른 프로세스가 잠금을 쥔 순간과
  // 겹칠 수 있다. 이게 원격에 올라가면 다른 기계에서 남의 PID 표식이 실체화되어,
  // 그 번호가 거기서 살아 있는 동안 그 버킷의 모든 쓰기가 lock-timeout 으로 막힌다.
  fs.writeFileSync(path.join(dir, 'items.yaml.lock'), '9999:0:0', 'utf8');
  fs.writeFileSync(path.join(dir, 'items.yaml.lock.dead.4242.7'), '4242:7:0', 'utf8');

  const r = syncStore('personal');
  assert.equal(r.code, 0);
  assert.equal(r.committed, true);

  const tracked = git(dir, 'ls-files').split('\n').map((s) => s.trim()).filter(Boolean);
  assert.ok(tracked.includes('.gitignore'), `.gitignore 가 커밋돼야 한다: ${tracked}`);
  assert.ok(!tracked.includes('.env'), `.env 는 커밋되면 안 된다: ${tracked}`);
  assert.ok(!tracked.some((f) => f.endsWith('.tmp')), `*.tmp 는 커밋되면 안 된다: ${tracked}`);
  assert.ok(!tracked.some((f) => f.startsWith('node_modules/')), `node_modules 는 커밋되면 안 된다: ${tracked}`);
  assert.ok(!tracked.some((f) => f.includes('.lock')), `잠금 파일·잔해는 커밋되면 안 된다: ${tracked}`);
});

// 사용자가 이미 둔 .gitignore 를 존중해 씨딩을 통째로 건너뛰면, 그 파일이 `*.log` 한 줄뿐일 때
// .env 가 그대로 원격까지 올라간다. 기존 내용은 보존하되 빠진 기준 줄만 덧붙인다.
test('기존 .gitignore 는 보존하고 빠진 보호 줄만 덧붙인다', () => {
  const { dir } = makeStore('personal');
  fs.writeFileSync(path.join(dir, '.gitignore'), '# 내 규칙\n*.log\n', 'utf8');
  fs.writeFileSync(path.join(dir, '.env'), 'TOKEN=secret\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'items.yaml.tmp'), 'partial\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'debug.log'), 'noise\n', 'utf8');

  const r = syncStore('personal');
  assert.equal(r.code, 0);

  const ignore = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8');
  assert.match(ignore, /^# 내 규칙$/m); // 사용자 주석 보존
  assert.match(ignore, /^\*\.log$/m);   // 사용자 규칙 보존
  assert.match(ignore, /^# samwise 기본 보호$/m);
  const tracked = git(dir, 'ls-files').split('\n').map((s) => s.trim()).filter(Boolean);
  assert.ok(!tracked.includes('.env'), `.env 는 커밋되면 안 된다: ${tracked}`);
  assert.ok(!tracked.some((f) => f.endsWith('.tmp')), `*.tmp 는 커밋되면 안 된다: ${tracked}`);
  assert.ok(!tracked.includes('debug.log'), `사용자 규칙도 그대로 살아야 한다: ${tracked}`);
});

test('기준 줄이 이미 다 있으면 .gitignore 를 건드리지 않는다', () => {
  const { dir } = makeStore('personal');
  syncStore('personal'); // 첫 회차가 씨딩
  const seeded = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8');
  const r = syncStore('personal');
  assert.equal(r.committed, false); // 매 회차 커밋 churn 이 나면 안 된다
  assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), seeded);
});

// .gitignore 는 "아직 tracked 가 아닌" 파일만 막는다. 과거에 한 번 커밋돼 tracked 가 된
// .env 는 값이 바뀔 때마다 `add -A` 가 그대로 스테이징해 무인 push 로 원격까지 나간다.
// 실측(2026-08-05, git 2.47.1): `:(exclude).env` 는 최상위만, `:(exclude).env.*` 도 최상위만
// 걸린다(패턴이 경로 앞에 고정된다). `:(glob,exclude)**/.env` 형태는 최상위와 하위 폴더를
// 모두 덮는다 — `**/` 가 0개 이상의 경로 조각에 맞는다.
test('이미 tracked 인 비밀 파일은 값이 바뀌어도 스테이징되지 않는다', () => {
  const { dir } = makeStore('personal');
  fs.mkdirSync(path.join(dir, 'items', 'deep'), { recursive: true });
  const secrets = [
    '.env',
    '.env.production',
    'server.pem',
    'id.key',
    'items/.env',
    'items/deep/.env',
    'items/deep/.env.local',
    'items/deep/server.pem',
    'items/deep/id.key',
  ];
  // 과거에 커밋돼 tracked 가 된 상태를 만든다 (-f 로 .gitignore 를 무시하고 넣는다)
  for (const f of secrets) fs.writeFileSync(path.join(dir, f), 'TOKEN=old\n', 'utf8');
  git(dir, 'add', '-A', '-f');
  git(dir, 'commit', '-q', '-m', '과거에 실수로 커밋된 비밀');

  // 값이 바뀌고, 같은 회차에 정상 파일도 바뀐다
  for (const f of secrets) fs.writeFileSync(path.join(dir, f), 'TOKEN=new\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'items', 'a.md'), '# 새 세부 파일\n', 'utf8');

  const r = syncStore('personal');
  assert.equal(r.code, 0);
  assert.equal(r.committed, true);

  const changed = git(dir, 'show', '--pretty=format:', '--name-only', 'HEAD')
    .split('\n').map((s) => s.trim()).filter(Boolean);
  for (const f of secrets) {
    assert.ok(!changed.includes(f), `${f} 변경이 자동 커밋에 들어갔다: ${changed}`);
  }
  assert.ok(changed.includes('items/a.md'), `정상 파일은 커밋돼야 한다: ${changed}`);
  // 비밀은 워킹트리에 손대지 않은 채 남는다 (지우거나 되돌리지 않는다)
  assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), 'TOKEN=new\n');
});

// 제외 pathspec 은 "새 스테이징"만 막는다. 수정 전 회차가 스테이징해 두고 commit 이
// 막혔던 잔재(또는 사람이 add -f 한 것)가 index 에 남아 있으면 다음 커밋에 그대로 실린다.
test('이미 스테이징돼 있던 비밀 파일은 커밋 전에 index 에서 내린다', () => {
  const { dir, bare } = makeStore('personal', { remote: true });
  fs.writeFileSync(path.join(dir, '.env'), 'TOKEN=secret\n', 'utf8');
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sub', 'api.key'), 'k\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'server.PEM'), 'p\n', 'utf8'); // 대소문자 우회 검증
  git(dir, 'add', '-f', '.env', 'sub/api.key', 'server.PEM'); // 잔재를 흉내
  fs.writeFileSync(path.join(dir, 'items.yaml'), '- title: 새 항목\n', 'utf8');

  const r = syncStore('personal');
  assert.equal(r.code, 0);
  assert.equal(r.committed, true);
  assert.equal(r.pushed, true);

  const tracked = git(dir, 'ls-files').split('\n').map((s) => s.trim()).filter(Boolean);
  assert.ok(!tracked.includes('.env'), `.env 는 커밋되면 안 된다: ${tracked}`);
  assert.ok(!tracked.some((f) => f.endsWith('.key')), `*.key 는 커밋되면 안 된다: ${tracked}`);
  assert.ok(!tracked.some((f) => f.toLowerCase().endsWith('.pem')), `*.PEM 도 커밋되면 안 된다: ${tracked}`);
  // 파일 자체는 워킹트리에 남는다 — 지우는 게 아니라 index 에서만 내린다
  assert.ok(fs.existsSync(path.join(dir, '.env')));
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
