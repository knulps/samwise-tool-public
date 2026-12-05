// test/serve.test.mjs
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { createServer, applyArgs, cwdSafe, createApplyLog, applyLog } from '../src/commands/serve.mjs';
import { writeRegistry } from '../src/lib/store.mjs';
import { ensureDetail, readDetail } from '../src/lib/detail.mjs';
import { bucketDir } from '../src/lib/config.mjs';
import { beginDrain, claimNext, markDone, markReported, readDrain } from '../src/lib/drain.mjs';

beforeEach(() => {
  process.env.SAMWISE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-serve-'));
  // 실제 ~/.claude 를 안 보도록 격리한다
  process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-cc-'));
  // kickoff 성공 경로 테스트가 끼운 가짜 워커가 다른 테스트로 새지 않게 되돌린다
  delete process.env.SAMWISE_DRAIN_CMD;
});

// hostOk 는 createServer 에 넘긴 포트와 Host 헤더를 대조한다. 그래서 "0 으로 listen 한 뒤
// address().port 를 읽는" 방법은 못 쓴다 — 서버는 0 을, 요청은 실제 포트를 말하게 되어
// 모든 요청이 bad-host 로 막힌다. 빈 포트를 먼저 알아낸 뒤 그 번호로 만들어 띄운다.
function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

let servers = [];

async function start() {
  const port = await freePort();
  const server = createServer(port);
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}

afterEach(async () => {
  const open = servers;
  servers = [];
  await Promise.all(open.map((s) => new Promise((r) => s.close(r))));
});

const postJson = (base, body) =>
  fetch(`${base}/api/open-prototype`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const item = (over = {}) => ({
  title: 'A', slug: '2026-07-15-01', type: 'task', status: 'open',
  bucket: 'personal', created: '2026-07-15', priority: 'p1', due: null, queued: null, tags: [], ...over,
});

test('item-detail 은 세부 파일 본문을 준다', async () => {
  writeRegistry('personal', [item()]);
  const p = ensureDetail('personal', '2026-07-15-01', 'A');
  fs.appendFileSync(p, '\n## 조사 (2026-08-05)\n찾은 것\n');
  const base = await start();

  const res = await fetch(`${base}/api/item-detail/personal/2026-07-15-01`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.match(json.body, /## 조사 \(2026-08-05\)/);
  assert.equal(json.drain, null);
  assert.equal(json.prototypeDir, false);
});

test('item-detail 은 세부 파일이 없으면 body 가 null 이다', async () => {
  writeRegistry('personal', [item()]);
  const base = await start();

  const res = await fetch(`${base}/api/item-detail/personal/2026-07-15-01`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.body, null);
});

test('item-detail 은 레지스트리에 없는 slug 를 404 로 막는다', async () => {
  writeRegistry('personal', [item()]);
  const base = await start();

  const res = await fetch(`${base}/api/item-detail/personal/2026-07-15-99`);
  assert.equal(res.status, 404);
  assert.deepEqual((await res.json()).errors, ['not-found']);
});

test('item-detail 은 모르는 버킷을 404 로 막는다', async () => {
  writeRegistry('personal', [item()]);
  const base = await start();

  const res = await fetch(`${base}/api/item-detail/etc/2026-07-15-01`);
  assert.equal(res.status, 404);
  assert.deepEqual((await res.json()).errors, ['not-found']);
});

test('item-detail 은 같은 slug 라도 요청한 버킷의 항목만 본다', async () => {
  writeRegistry('personal', [item()]);
  writeRegistry('work', [item({ bucket: 'work', title: 'W' })]);
  ensureDetail('work', '2026-07-15-01', 'W');
  const base = await start();

  const res = await fetch(`${base}/api/item-detail/work/2026-07-15-01`);
  assert.equal((await res.json()).body, '# W\n');
});

test('item-detail 은 drain 행을 보고 여부와 무관하게 싣는다', async () => {
  writeRegistry('personal', [item({ queued: 'research' })]);
  beginDrain();
  claimNext();
  markDone('personal', '2026-07-15-01');
  markReported([{ bucket: 'personal', slug: '2026-07-15-01' }]);
  const base = await start();

  const json = await (await fetch(`${base}/api/item-detail/personal/2026-07-15-01`)).json();
  assert.equal(json.drain.status, 'done');
  assert.ok(json.drain.startedAt > 0);
  assert.ok(json.drain.finishedAt > 0);
  assert.equal(json.drain.note, null);
});

test('item-detail 은 프로토타입 폴더 유무를 알려준다', async () => {
  writeRegistry('personal', [item()]);
  fs.mkdirSync(path.join(bucketDir('personal'), 'prototypes', '2026-07-15-01'), { recursive: true });
  const base = await start();

  const json = await (await fetch(`${base}/api/item-detail/personal/2026-07-15-01`)).json();
  assert.equal(json.prototypeDir, true);
});

test('open-prototype 은 폴더가 없으면 404 no-prototype', async () => {
  writeRegistry('personal', [item()]);
  const base = await start();

  const res = await postJson(base, { bucket: 'personal', slug: '2026-07-15-01' });
  assert.equal(res.status, 404);
  assert.deepEqual((await res.json()).errors, ['no-prototype']);
});

test('open-prototype 은 레지스트리에 없는 항목을 404 not-found 로 막는다', async () => {
  writeRegistry('personal', [item()]);
  const base = await start();

  const res = await postJson(base, { bucket: 'personal', slug: '../../etc' });
  assert.equal(res.status, 404);
  assert.deepEqual((await res.json()).errors, ['not-found']);
});

test('open-prototype 은 모르는 버킷을 404 not-found 로 막는다', async () => {
  writeRegistry('personal', [item()]);
  const base = await start();

  const res = await postJson(base, { bucket: 'etc', slug: '2026-07-15-01' });
  assert.equal(res.status, 404);
  assert.deepEqual((await res.json()).errors, ['not-found']);
});

const queuePost = (base, body) =>
  fetch(`${base}/api/item-queue`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const getRev = async (base) => (await (await fetch(`${base}/api/state`)).json()).state.rev;

test('item-queue 는 큐 표시와 지시 append 를 한 번에 한다', async () => {
  writeRegistry('personal', [item()]);
  const base = await start();
  const rev = await getRev(base);

  const res = await queuePost(base, {
    bucket: 'personal', slug: '2026-07-15-01', kind: 'research', note: '가격 정책도 비교', rev,
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.noted, true);
  assert.equal(json.state.items.find((i) => i.slug === '2026-07-15-01').queued, 'research');
  assert.match(readDetail('personal', '2026-07-15-01').body, /## 추가 요청 \(\d{4}-\d{2}-\d{2}\)\n가격 정책도 비교/);
});

test('item-queue 는 done 항목을 open 으로 되돌린다 — 드레인이 done 을 집지 않으므로', async () => {
  writeRegistry('personal', [item({ status: 'done' })]);
  const base = await start();
  const rev = await getRev(base);

  const json = await (await queuePost(base, {
    bucket: 'personal', slug: '2026-07-15-01', kind: 'prototype', rev,
  })).json();
  const it = json.state.items.find((i) => i.slug === '2026-07-15-01');
  assert.equal(it.queued, 'prototype');
  assert.equal(it.status, 'open');
});

test('item-queue 는 지시가 없으면 세부 파일을 만들지 않는다', async () => {
  writeRegistry('personal', [item()]);
  const base = await start();
  const rev = await getRev(base);

  const json = await (await queuePost(base, {
    bucket: 'personal', slug: '2026-07-15-01', kind: 'research', note: '  ', rev,
  })).json();
  assert.equal(json.noted, false);
  assert.equal(readDetail('personal', '2026-07-15-01').body, null);
});

test('item-queue 는 워커가 붙잡은(running) 항목을 409 로 거절한다', async () => {
  writeRegistry('personal', [item({ queued: 'research' })]);
  beginDrain();
  claimNext(); // 행이 running 이 된다 — 워커가 도는 중과 같은 상태
  const base = await start();
  const rev = await getRev(base);

  const res = await queuePost(base, { bucket: 'personal', slug: '2026-07-15-01', kind: 'research', rev });
  assert.equal(res.status, 409);
  assert.deepEqual((await res.json()).errors, ['item-running']);
});

test('item-queue 는 낡은 rev 를 409 로 거절한다', async () => {
  writeRegistry('personal', [item()]);
  const base = await start();

  const res = await queuePost(base, { bucket: 'personal', slug: '2026-07-15-01', kind: 'research' });
  assert.equal(res.status, 409);
  assert.deepEqual((await res.json()).errors, ['stale-rev']);
});

test('item-queue 는 없는 항목을 404, 틀린 종류를 400 으로 막는다', async () => {
  writeRegistry('personal', [item()]);
  const base = await start();
  const rev = await getRev(base);

  const missing = await queuePost(base, { bucket: 'personal', slug: 'no-such', kind: 'research', rev });
  assert.equal(missing.status, 404);

  const badKind = await queuePost(base, { bucket: 'personal', slug: '2026-07-15-01', kind: 'none', rev });
  assert.equal(badKind.status, 400);
  assert.deepEqual((await badKind.json()).errors, ['queued:none']);
});

const kickoff = (base) =>
  fetch(`${base}/api/drain-kickoff`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });

test('drain-kickoff 는 빈 큐를 409 로 거절한다', async () => {
  writeRegistry('personal', [item()]);
  const base = await start();

  const res = await kickoff(base);
  assert.equal(res.status, 409);
  assert.deepEqual((await res.json()).errors, ['queue-empty']);
});

test('drain-kickoff 는 도는 러너가 있으면 409 로 거절한다', async () => {
  writeRegistry('personal', [item({ queued: 'research' })]);
  // 살아 있는 러너 흉내 — 이 테스트 프로세스의 pid 는 확실히 살아 있다
  fs.writeFileSync(
    path.join(process.env.SAMWISE_HOME, 'drain.runner.json'),
    JSON.stringify({ pid: process.pid, startedAt: Date.now() }),
    'utf8'
  );
  const base = await start();

  const res = await kickoff(base);
  assert.equal(res.status, 409);
  assert.deepEqual((await res.json()).errors, ['drain-running']);
});

test('drain-kickoff 는 스냅샷을 뜨고 건수와 갱신된 상태를 준다', async () => {
  // 뗀 러너가 진짜 claude 를 부르지 않게 가짜 워커를 끼운다 (drain-run.test 와 같은 규약).
  const fake = path.join(process.env.SAMWISE_HOME, 'fake-worker.mjs');
  fs.writeFileSync(fake, 'process.exit(0);\n', 'utf8');
  process.env.SAMWISE_DRAIN_CMD = `node ${fake}`;
  writeRegistry('personal', [item({ queued: 'research' })]);
  const base = await start();

  const res = await kickoff(base);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.started, 1);
  assert.ok(json.state);
  // 스냅샷(drain.yaml)은 응답 전에 동기로 쓰인다 — 백그라운드 러너의 진행과 무관하게 행이 있다.
  assert.ok(readDrain().some((r) => r.bucket === 'personal' && r.slug === '2026-07-15-01'));
});

test('getState 는 드레인 러너 가동 여부를 싣는다', async () => {
  writeRegistry('personal', [item()]);
  const base = await start();

  let state = (await (await fetch(`${base}/api/state`)).json()).state;
  assert.equal(state.drainRunner, false);

  fs.writeFileSync(
    path.join(process.env.SAMWISE_HOME, 'drain.runner.json'),
    JSON.stringify({ pid: process.pid, startedAt: Date.now() }),
    'utf8'
  );
  state = (await (await fetch(`${base}/api/state`)).json()).state;
  assert.equal(state.drainRunner, true);
});

// 폴더가 실제로 있는 성공 경로는 검증하지 않는다 — 통과하면 탐색기 창이 뜬다.
// 테스트를 위해 spawn 을 건너뛰는 우회 스위치(환경변수 등)를 넣으면, 정작 실제
// 사용에서 창이 안 뜨는 고장을 그 스위치가 가려 버린다. 여기서는 막는 쪽만 지킨다.

test('favicon.svg 는 올바른 타입으로 서빙된다', async () => {
  const base = await start();
  const res = await fetch(`${base}/favicon.svg`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/svg+xml');
  assert.match(await res.text(), /<svg/);
});

test('manifest 와 앱 아이콘이 올바른 타입으로 서빙된다', async () => {
  const base = await start();
  const mf = await fetch(`${base}/manifest.json`);
  assert.equal(mf.status, 200);
  assert.equal(mf.headers.get('content-type'), 'application/manifest+json');
  const icons = (await mf.json()).icons.map((i) => i.src);
  for (const src of icons) {
    const res = await fetch(`${base}${src}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
  }
});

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

// 살아 있는 세션 하나를 흉내 낸다 (api.test.mjs 의 같은 이름 헬퍼와 같은 규약).
// pid 가 살아 있어야 readSessions 가 세므로 이 프로세스의 pid 를 쓴다.
function fakeSession(over = {}) {
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const o = {
    pid: process.pid, sessionId: 'sid-1', cwd: 'C:\\proj\\app', name: 'app-1',
    status: 'busy', startedAt: 1, updatedAt: 2, ...over,
  };
  fs.writeFileSync(path.join(dir, `${o.name}.json`), JSON.stringify(o), 'utf8');
}

test('applyArgs 는 검증된 문자만으로 wt 인자를 만든다', () => {
  const args = applyArgs('C:\\proj\\x', 'personal', '2026-07-15-01');
  assert.deepEqual(args, [
    '-d', 'C:\\proj\\x', 'cmd', '/k', 'claude',
    '-n', 'personal:2026-07-15-01 반영',
    '/samwise apply personal:2026-07-15-01',
  ]);
});

test('cwdSafe 는 wt 명령줄에서 뜻을 갖는 폴더 이름을 막는다', () => {
  const root = os.tmpdir();
  assert.equal(cwdSafe(path.join(root, 'sample-project')), true);
  assert.equal(cwdSafe(path.join(root, 'R&D', 'sample-project')), true);
  // wt.exe 는 세미콜론을 하위 명령 구분자로 해석한다.
  assert.equal(cwdSafe(path.join(root, 'repo;sample')), false);
  assert.equal(cwdSafe(path.join(root, 'pro"j')), false);
  assert.equal(cwdSafe(path.join(root, 'proj\nx')), false);
  // NUL 도 Windows 파일 이름에 못 들어간다. spawn 까지는 못 가지만(statSync 가 먼저 던진다),
  // 여기서 안 막으면 "폴더가 없다" 는 엉뚱한 이유를 알려 주게 된다.
  assert.equal(cwdSafe(path.join(root, 'p\u0000x')), false);
  assert.equal(cwdSafe(''), false);
  // 상대경로는 statSync(서버 cwd 기준)와 wt 의 `-d`(wt 가 물려받은 cwd 기준)가 서로 다른
  // 폴더를 가리킨다 — 있는지 확인한 곳과 세션이 뜨는 곳이 달라진다.
  assert.equal(cwdSafe('proj\\x'), false);
  assert.equal(cwdSafe('.\\proj'), false);
  assert.equal(cwdSafe('C:proj'), false); // 드라이브 상대경로도 절대경로가 아니다
  assert.equal(cwdSafe('-d'), false);     // wt 가 폴더가 아니라 자기 플래그로 읽는다
});

// 반영 기록은 spawn 뒤에 적히므로 "적히는 순간" 은 요청으로 못 본다 — 거기까지 가면 진짜
// 창이 뜬다. 그래서 창·정규화·걷어내기는 applyArgs·cwdSafe 와 같은 규약으로 함수만 직접
// 시험하고, 라우트가 그 기록을 정말 보는지는 아래에서 미리 적어 두고 막히는 쪽으로 확인한다.
test('반영 기록은 방금 띄운 폴더를 막고, 창이 지나면 다시 받아 준다', () => {
  const log = createApplyLog(15_000);
  const t0 = 1_700_000_000_000;
  assert.equal(log.recent('C:\\proj\\x', t0), false); // 적은 적이 없으면 막지 않는다
  log.note('C:\\proj\\x', t0);
  assert.equal(log.recent('C:\\proj\\x', t0 + 14_999), true);
  assert.equal(log.recent('C:\\proj\\x', t0 + 15_000), false); // 창이 지나면 다시 띄울 수 있다
  assert.equal(log.recent('C:\\proj\\other', t0 + 1), false); // 다른 폴더는 남의 일이다
});

test('반영 기록은 철자만 다른 같은 폴더를 한자리로 본다', () => {
  const log = createApplyLog(15_000);
  const t0 = 1_700_000_000_000;
  log.note('C:\\Proj\\X', t0);
  // 구분자·끝 역슬래시·대소문자만 다른 값은 같은 폴더다 — 세션 확인(isUnder)과 같은 기준.
  assert.equal(log.recent('c:/proj/x', t0 + 1), true);
  assert.equal(log.recent('C:\\proj\\x\\', t0 + 1), true);
});

test('반영 기록은 위·아래로 겹치는 폴더도 한자리로 본다', () => {
  // 이 기록은 세션 확인(overlaps)을 몇 초 동안 대신 서는 자리다 — 열쇠가 딱 맞을 때만
  // 막으면 대신 서는 쪽이 원래 확인보다 헐거워져, 뿌리로 띄운 직후 하위 폴더 항목을
  // 누르면 아무것도 못 막는다(세션 파일도 아직 없다).
  const t0 = 1_700_000_000_000;
  const parent = createApplyLog(15_000);
  parent.note('C:\\repo', t0);
  assert.equal(parent.recent('C:\\repo\\server', t0 + 1), true); // 뿌리로 띄웠고 하위를 묻는다
  const child = createApplyLog(15_000);
  child.note('C:\\repo\\web', t0);
  assert.equal(child.recent('C:\\repo', t0 + 1), true); // 하위로 띄웠고 뿌리를 묻는다
  // 넓게 잡으면 멀쩡한 반영이 막힌다 — 겹치지 않는 폴더는 여전히 남의 일이다.
  assert.equal(child.recent('C:\\repo2', t0 + 1), false);
  assert.equal(child.recent('C:\\repo\\webhook', t0 + 1), false);
  // 겹치더라도 창이 지난 자리는 막지 않는다.
  assert.equal(parent.recent('C:\\repo\\server', t0 + 15_000), false);
});

test('반영 기록은 창이 지난 자리를 걷어낸다', () => {
  const log = createApplyLog(15_000);
  const t0 = 1_700_000_000_000;
  log.note('C:\\proj\\a', t0);
  log.note('C:\\proj\\b', t0 + 1);
  assert.equal(log.size(), 2);
  // 앞의 둘은 이미 창 밖이다 — 새로 적을 때 함께 걷어내야 Map 이 늘기만 하지 않는다.
  log.note('C:\\proj\\c', t0 + 20_000);
  assert.equal(log.size(), 1);
});

test('apply-item 은 레지스트리에 없는 항목을 404 로 막는다', async () => {
  writeRegistry('personal', [item()]);
  const base = await start();
  const res = await applyPost(base, { bucket: 'personal', slug: 'nope' });
  assert.equal(res.status, 404);
  assert.deepEqual((await res.json()).errors, ['not-found']);
});

test('apply-item 은 레지스트리에 적힌 이상한 slug 를 404 로 막는다', async () => {
  // 레지스트리 YAML 은 사람뿐 아니라 드레인 워커(LLM)도 쓰고, 그 slug 는 validateItem 을
  // 거치지 않은 채 여기까지 온다. 그런데 slug 는 그대로 wt 명령줄에 실린다 — `;` 는
  // cwdSafe 가 한 인자 앞에서 막는 바로 그 글자다(wt.exe 의 하위 명령 구분자).
  writeRegistry('personal', [item({ slug: 'a;sample', project: tmpProject() })]);
  const base = await start();
  const res = await applyPost(base, { bucket: 'personal', slug: 'a;sample' });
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

test('apply-item 은 wt 명령줄에서 뜻을 갖는 작업 폴더를 400 bad-project 로 막는다', async () => {
  // 라우트가 정말 cwdSafe 를 거치는지 못 박는다. `;` 는 폴더 이름에 쓸 수 있는 글자인데
  // wt.exe 는 자기 명령줄을 한 번 더 쪼개며 그것을 하위 명령 구분자로 읽는다 — 못 막으면
  // spawn 전에 경로 구분자를 거르므로 창은 안 뜬다.
  for (const project of [path.join(os.tmpdir(), 'repo;sample'), path.join(os.tmpdir(), 'pro"j')]) {
    writeRegistry('personal', [item({ project })]);
    const base = await start();
    const res = await applyPost(base, { bucket: 'personal', slug: '2026-07-15-01' });
    assert.equal(res.status, 400, project);
    assert.deepEqual((await res.json()).errors, ['bad-project'], project);
  }
});

test('apply-item 은 그 폴더에서 이미 도는 세션이 있으면 409 로 되묻게 한다', async () => {
  const proj = tmpProject();
  writeRegistry('personal', [item({ project: proj })]);
  const p = ensureDetail('personal', '2026-07-15-01', 'A');
  fs.appendFileSync(p, '\n## 조사 (2026-08-07)\n결과\n');
  // 하위 폴더에 떠 있는 세션도 같은 저장소를 고친다 — overlaps 로 잡는 쪽을 확인한다.
  fakeSession({ cwd: path.join(proj, 'server') });
  const base = await start();
  const res = await applyPost(base, { bucket: 'personal', slug: '2026-07-15-01' });
  assert.equal(res.status, 409);
  assert.deepEqual((await res.json()).errors, ['session-running']);
});

test('apply-item 은 방금 띄운 폴더면 세션 목록이 비어 있어도 409 로 되묻게 한다', async () => {
  const proj = tmpProject();
  writeRegistry('personal', [item({ project: proj })]);
  const p = ensureDetail('personal', '2026-07-15-01', 'A');
  fs.appendFileSync(p, '\n## 조사 (2026-08-07)\n결과\n');
  // 세션 파일을 만들지 않는다 — 방금 띄워 아직 목록에 안 잡힌 상태가 바로 이 모습이다.
  // 화면의 잠금(web/app.js)은 새로고침·새 탭이면 비므로, 막는 것은 서버의 기록뿐이다.
  applyLog.note(proj);
  const base = await start();
  const res = await applyPost(base, { bucket: 'personal', slug: '2026-07-15-01' });
  assert.equal(res.status, 409);
  assert.deepEqual((await res.json()).errors, ['session-running']);
});

test('apply-item 은 저장소 뿌리에 떠 있는 세션도 409 로 되묻게 한다', async () => {
  // 겹침에는 방향이 없다. 세션이 항목의 작업 폴더보다 **위**(저장소 뿌리)에 떠 있는 경우가
  // 한쪽만 보는 확인이 놓치던 자리인데, 드롭다운에 오르는 폴더 목록에는 저장소 뿌리와
  // 그 하위가 나란히 들어 있어서 실제로 흔한 모습이다. 시간 경쟁도 필요 없다.
  const root = tmpProject();
  const proj = path.join(root, 'web');
  fs.mkdirSync(proj);
  writeRegistry('personal', [item({ project: proj })]);
  const p = ensureDetail('personal', '2026-07-15-01', 'A');
  fs.appendFileSync(p, '\n## 조사 (2026-08-07)\n결과\n');
  fakeSession({ cwd: root });
  const base = await start();
  const res = await applyPost(base, { bucket: 'personal', slug: '2026-07-15-01' });
  assert.equal(res.status, 409);
  assert.deepEqual((await res.json()).errors, ['session-running']);
});

test('apply-item 은 뿌리로 방금 띄웠으면 하위 폴더 항목도 409 로 되묻게 한다', async () => {
  // 위 시험의 시간 경쟁 판 — 뿌리로 막 띄워 세션 파일이 아직 없는 몇 초 사이다.
  // 막는 것은 서버의 반영 기록뿐이고, 그 기록도 같은 겹침 기준을 써야 한다.
  // (겹치지 않는 폴더가 안 막히는 쪽은 createApplyLog 단위 시험에서 본다 — 통과하는
  //  경로를 라우트로 확인하면 진짜 창이 뜬다.)
  const root = tmpProject();
  const proj = path.join(root, 'web');
  fs.mkdirSync(proj);
  writeRegistry('personal', [item({ project: proj })]);
  const p = ensureDetail('personal', '2026-07-15-01', 'A');
  fs.appendFileSync(p, '\n## 조사 (2026-08-07)\n결과\n');
  applyLog.note(root);
  const base = await start();
  const res = await applyPost(base, { bucket: 'personal', slug: '2026-07-15-01' });
  assert.equal(res.status, 409);
  assert.deepEqual((await res.json()).errors, ['session-running']);
});

// force 로 넘기는 쪽과 sdk-cli 세션을 무시하는 쪽은 여기서 확인하지 않는다 —
// 둘 다 통과하면 그대로 창이 뜬다(다른 spawn 테스트와 같은 이유로 막는 쪽만 지킨다).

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

// ── 세션 시야 ────────────────────────────────────────────────
test('/board 는 보드 문서를 그대로 준다 — 시야만 다르고 문서는 하나다', async () => {
  const base = await start();
  const res = await fetch(`${base}/board`);
  const body = await res.text();
  assert.equal(res.status, 200);
  assert.match(body, /<title>samwise<\/title>/);
});

test('없는 세션은 고정할 수 없다 — 고정 파일에 쓰레기가 쌓이면 안 된다', async () => {
  const base = await start();
  const res = await fetch(`${base}/api/session-pin`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'no-such-session', pinned: true }),
  });
  assert.equal(res.status, 404);
});

test('살아 있는 세션은 고정했다가 풀 수 있다', async () => {
  fakeSession();
  const base = await start();
  const pin = (pinned) =>
    fetch(`${base}/api/session-pin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'sid-1', pinned }),
    }).then((r) => r.json());

  const on = await pin(true);
  assert.equal(on.ok, true);
  assert.equal(on.state.sessions.find((s) => s.sessionId === 'sid-1').pinned, true);

  const off = await pin(false);
  assert.equal(off.state.sessions.find((s) => s.sessionId === 'sid-1').pinned, false);
});
