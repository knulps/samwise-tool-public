// test/drain-run.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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

// 인자를 파일로 남기고 성공/실패를 흉내 내는 가짜 워커.
// 실행 파일은 process.execPath 가 아니라 'node' 를 쓴다 — SAMWISE_DRAIN_CMD 는 공백으로 쪼개는
// 단순 규약이라, 공백이 든 설치 경로("C:\Program Files\nodejs\node.exe")를 넣으면 쪼개진다.
// 진짜 워커(work-item 절차)는 성공하면 큐를 해제하므로, 가짜도 기본으로 해제한다
// (clearQueued: false = 대화만 하고 아무 일도 안 한 워커 흉내).
// corruptRegistry: 큐를 풀지 않고 registry 를 깨뜨린다 — 성공한 워커 + 판정 불가 조합을 만든다.
function fakeWorker(exitCode, { clearQueued = true, corruptRegistry = false } = {}) {
  const p = path.join(home, 'fake-worker.mjs');
  const queueLib = new URL('../src/lib/queue.mjs', import.meta.url).href;
  fs.writeFileSync(p, `
    import fs from 'node:fs';
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
    ${corruptRegistry ? `
    fs.writeFileSync(${JSON.stringify(path.join(home, 'personal', 'items.yaml'))}, '[unclosed\\n', 'utf8');
    ` : ''}
    ${clearQueued ? `
    const prompt = process.argv[3] || '';
    // 프롬프트는 "/samwise work-item <bucket>:<slug>" 꼴 — 진짜 워커처럼 버킷까지 집어 해제한다
    const [bucket, slug] = prompt.split(' ').pop().split(':');
    const { setQueued } = await import(${JSON.stringify(queueLib)});
    if (slug) setQueued(slug, null, { bucket });
    ` : ''}
    process.exit(${exitCode});
  `, 'utf8');
  process.env.FAKE_LOG = path.join(home, 'calls.log');
  process.env.SAMWISE_DRAIN_CMD = `node ${p}`;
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
  // 무인 워커의 파일 도구는 세션 폴더(=store 버킷 = cwd) 안으로 묶는다. 항목 본문이나 웹 결과에
  // 심긴 지시로 디스크 어디든 읽고 쓰는 길을 막는다. 실측: cwd 를 임시 폴더로 두고
  // `--allowedTools "Read(**)"` 로 C:\Windows\win.ini 읽기를 시켰더니 거부됐고,
  // 같은 프롬프트를 경로 없는 `Read` 로 주면 파일을 읽어 왔다 — 패턴이 실제로 막는다.
  for (const t of ['Read(**)', 'Glob(**)', 'Grep(**)']) {
    assert.ok(argv.includes(t), `allowedTools 에 ${t} 가 없다`);
  }
  for (const t of ['Read', 'Write', 'Edit', 'Glob', 'Grep']) {
    assert.ok(!argv.includes(t), `경로 제한 없는 ${t} 가 그대로 열려 있다`);
  }
});

// 워커의 cwd 는 버킷 store 폴더고, 그 안에 registry(items.yaml)가 있다. 쓰기 도구를 `(**)` 로
// 열어 두면 심긴 지시가 registry 를 직접 고쳐 항목을 지우거나 queued 를 지울 수 있고,
// 그러면 runDrain 의 stillQueued 검증이 통과해 아무 일도 안 한 항목이 done 으로 보고된다.
// 워커의 정당한 쓰기는 세부 파일(items/<slug>.md)과 프로토타입 폴더뿐이다 —
// 큐 해제는 파일 편집이 아니라 `item queue` CLI 로 한다.
test('무인 워커의 쓰기 범위는 items/·prototypes/ 뿐 — registry 를 못 고친다', async () => {
  const calls = fakeWorker(0);
  seedQueued('a', 'research');
  await runDrain();
  const argv = calls()[0];
  for (const t of ['Write(**)', 'Edit(**)']) {
    assert.ok(!argv.includes(t), `쓰기 도구가 store 전체로 열려 있다: ${t}`);
  }
  for (const t of ['Write(items/**)', 'Edit(items/**)', 'Write(prototypes/**)', 'Edit(prototypes/**)']) {
    assert.ok(argv.includes(t), `allowedTools 에 ${t} 가 없다`);
  }
  // 어떤 형태로든 store 뿌리를 통째로 여는 쓰기 패턴이 남아 있으면 안 된다
  const wide = argv.filter((x) => /^(Write|Edit)\((\*\*|\*)?\)$/.test(x));
  assert.deepEqual(wide, [], `광역 쓰기 허용이 남아 있다: ${wide}`);
});

// 무인 창구라 항목 본문·웹 결과에 심긴 지시를 워커가 그대로 따를 수 있다. Bash 허용이
// samwise CLI 전체(`node <BIN> *`)면 그 지시로 sync(원격 push)·drain·다른 버킷 조작까지 돈다.
// SKILL 의 work-item 절차가 실제로 쓰는 창구는 item detail·item queue·lint 셋뿐이다(sync 는 러너가 한다).
test('무인 Bash 허용은 워커가 실제 쓰는 세 창구뿐이다', async () => {
  const calls = fakeWorker(0);
  seedQueued('a', 'research');
  await runDrain();
  const BIN = fileURLToPath(new URL('../bin/samwise.mjs', import.meta.url)).replace(/\\/g, '/');
  const cli = `node ${/^[\w./:-]+$/.test(BIN) ? BIN : `'${BIN.replaceAll("'", "'\\''")}'`}`;
  const argv = calls()[0];
  const promptIndex = argv.indexOf('--append-system-prompt');
  assert.ok(promptIndex >= 0);
  assert.ok(argv[promptIndex + 1].endsWith(cli));
  const bash = argv.filter((x) => x.startsWith('Bash('));
  assert.deepEqual(bash.sort(), [
    `Bash(${cli} item detail *)`,
    `Bash(${cli} item queue *)`,
    `Bash(${cli} lint)`,
  ].sort());
  // CLI 전체를 여는 광역 허용이 어떤 형태로도 남아 있으면 안 된다
  assert.ok(!bash.some((x) => /samwise\.mjs\s+\*\)$/.test(x)), `광역 허용이 남아 있다: ${bash}`);
});

test('워커 실패는 failed 로 남는다', async () => {
  fakeWorker(1);
  seedQueued('a', 'research');
  await runDrain();
  assert.equal(readDrain()[0].status, 'failed');
});

test('워커가 exit 0 이어도 큐가 안 풀렸으면 실패다 (가짜 성공 차단)', async () => {
  // 실사례: 스킬이 옛 복사본이라 워커가 "그런 명령 없음" 답만 하고 0 으로 종료 → done 오판.
  fakeWorker(0, { clearQueued: false });
  seedQueued('a', 'research');
  await runDrain();
  assert.equal(readDrain()[0].status, 'failed');
  assert.equal(readDrain()[0].note, 'no-effect');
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

test('러너 기록은 끝나면 지워진다 — 다음 러너가 막히지 않게', async () => {
  fakeWorker(0);
  seedQueued('a', 'research');
  await runDrain();
  assert.equal(fs.existsSync(path.join(home, 'drain.runner.json')), false);
});

test('시간 상한을 넘긴 워커는 끊고 failed 로 남긴다', async () => {
  // 끝나지 않는 워커 — 시간 상한이 실제로 끊어 주는지 본다.
  const p = path.join(home, 'hang-worker.mjs');
  fs.writeFileSync(p, 'setTimeout(() => {}, 60000);\n', 'utf8');
  process.env.SAMWISE_DRAIN_CMD = `node ${p}`;
  seedQueued('a', 'research');
  await runDrain({ timeoutMs: 300, killGraceMs: 5000 });
  assert.equal(readDrain()[0].status, 'failed');
  assert.equal(fs.existsSync(path.join(home, 'drain.runner.json')), false);
});

// bin 의 drain run 은 async 다 — await 를 빠뜨리면 러너가 끝나기 전에 프로세스가 죽는다.
test('CLI drain run 은 러너가 끝날 때까지 기다린다', () => {
  fakeWorker(0);
  seedQueued('a', 'research');
  const CLI = fileURLToPath(new URL('../bin/samwise.mjs', import.meta.url));
  const out = execFileSync('node', [CLI, 'drain', 'run'], { env: process.env, encoding: 'utf8' });
  assert.match(out, /드레인을 마쳤습니다/);
  assert.equal(readDrain()[0].status, 'done');
});

test('runDrain 은 끝나면 store 를 동기화한다', async () => {
  fakeWorker(0);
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

test('죽은 러너의 기록은 새 러너를 막지 않는다', async () => {
  fakeWorker(0);
  seedQueued('a', 'research');
  fs.writeFileSync(path.join(home, 'drain.runner.json'),
    JSON.stringify({ pid: 0x7fffffff, startedAt: Date.now() }), 'utf8');
  assert.equal(await runDrain(), 'done');
  assert.equal(readDrain()[0].status, 'done');
});

test('너무 오래된 러너 기록은 pid 가 살아 있어도 만료로 보고 차지한다', async () => {
  fakeWorker(0);
  seedQueued('a', 'research');
  // 강제 종료로 기록이 남고 그 pid 를 다른 프로세스가 재사용하면(특히 내 권한 밖 프로세스는
  // EPERM 이라 "살아 있음" 으로 읽힌다) 이후 드레인이 전부 조용히 영영 막힌다.
  // 살아 있는 pid(내 pid) + 오래된 startedAt 으로 그 상황을 그대로 만든다.
  fs.writeFileSync(path.join(home, 'drain.runner.json'),
    JSON.stringify({ pid: process.pid, startedAt: Date.now() - 4 * 60 * 60 * 1000 }), 'utf8');
  assert.equal(await runDrain(), 'done');
  assert.equal(readDrain()[0].status, 'done');
});

// cwd 를 SAMWISE_HOME 으로 되돌리면 워커의 파일 도구 범위가 버킷 하나에서 홈 전체로 넓어진다 —
// inbox.md·drain.yaml 은 물론 다른 버킷까지 읽고 쓸 수 있게 된다. 범위를 넓히느니 안 띄운다.
test('버킷 폴더가 없으면 워커를 띄우지 않고 no-store 로 남긴다', async () => {
  fakeWorker(0);
  // work 폴더가 없는데 드레인 행이 work 를 가리키는 상태. 여기서는 항목의 bucket 값이
  // 있는 곳(personal 레지스트리)과 어긋나게 만들어 재현한다 — 손편집·버킷 이동 실패로 나는
  // 어긋남이고, store 폴더가 드레인 도중 사라진 경우도 러너에게는 같은 상태로 보인다.
  writeRegistry('personal', [
    { title: 't-a', slug: 'a', type: 'idea', status: 'open', bucket: 'work', created: '2026-08-01', queued: 'research' },
  ]);
  assert.equal(fs.existsSync(path.join(home, 'work')), false);

  await runDrain();

  const row = readDrain()[0];
  assert.equal(row.bucket, 'work');
  assert.equal(row.status, 'failed');
  assert.equal(row.note, 'no-store');
  assert.equal(fs.existsSync(process.env.FAKE_LOG), false); // 워커를 아예 부르지 않았다
});

test('큐 해제를 확인하지 못하면 done 이 아니라 verify-failed 다', async () => {
  // 워커는 exit 0 인데 registry 를 못 읽는 상황. 예전에는 읽기 실패를 "해제됨" 으로 쳐서
  // 아무 일도 안 일어났는데 done·"조사 완료" 로 보고됐다 — 판정 불가는 실패로 남겨야 한다.
  fakeWorker(0, { clearQueued: false, corruptRegistry: true });
  seedQueued('a', 'research');
  await runDrain();
  assert.equal(readDrain()[0].status, 'failed');
  assert.equal(readDrain()[0].note, 'verify-failed');
});
