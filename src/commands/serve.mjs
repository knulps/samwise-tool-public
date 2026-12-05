// src/commands/serve.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getState, patchItem, createItem, queueItem, appendToInbox, deleteInboxLine, okWithState } from '../lib/api.mjs';
import { knownProjects, readSessions, overlaps, normPath } from '../lib/sessions.mjs';
import { setTitle } from '../lib/titles.mjs';
import { setPin } from '../lib/pins.mjs';
import { readDetail, detailSections } from '../lib/detail.mjs';
import { readDrain, beginDrain } from '../lib/drain.mjs';
import { kickoffDrain, runnerActive } from './drain-run.mjs';
import { readAllItems } from '../lib/store.mjs';
import { BUCKETS, bucketDir } from '../lib/config.mjs';
import { SLUG } from '../lib/schema.mjs';

const WEB_DIR = fileURLToPath(new URL('../../web/', import.meta.url));
// kickoffDrain 이 백그라운드 러너로 띄울 CLI 진입점 — bin 이 스스로 부를 때와 같은 파일이다.
const BIN_PATH = fileURLToPath(new URL('../../bin/samwise.mjs', import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml', // favicon — 타입이 틀리면 브라우저가 아이콘으로 안 쓴다
  '.png': 'image/png', // 앱 설치 아이콘
  '.json': 'application/manifest+json', // web/ 의 json 은 manifest 뿐 — 설치 가능 판정에 타입이 쓰인다
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function reply(res, result) {
  if (result.ok) return sendJson(res, 200, result);
  return sendJson(res, result.status, { ok: false, errors: result.errors });
}

// 다른 사이트가 이 서버로 요청을 보내는 것을 막는다.
// - 브라우저는 교차 출처 요청에 Origin 을 반드시 붙인다 → 우리 주소가 아니면 거절.
// - Origin 이 아예 없는 것은 브라우저가 아닌 요청(curl 등)이므로 통과시킨다.
function originOk(req, port) {
  const o = req.headers.origin;
  if (!o) return true;
  // Host 와 마찬가지로 기본 포트(80)는 생략된 형태로 온다 — 짝을 맞춰야 --port 80 에서 안 막힌다.
  const names = ['http://127.0.0.1', 'http://localhost'];
  return names.some((n) => o === `${n}:${port}` || (port === 80 && o === n));
}

// Host 헤더는 **읽기(GET) 를 포함한 모든 요청**에서 본다.
// 127.0.0.1 바인딩만으로는 부족하다 — 공격자가 자기 도메인의 DNS 를 127.0.0.1 로
// 돌려놓으면(DNS rebinding) 브라우저는 그 페이지를 우리와 같은 출처로 여겨
// Origin 없이 GET 을 보내고 응답을 읽는다. 그러면 work 항목·inbox 원문·세션 폴더 경로가
// 통째로 새 나간다. Host 가 우리 주소가 아니면 그 요청은 우리 것이 아니다.
function hostOk(req, port) {
  const h = String(req.headers.host || '').toLowerCase();
  // 브라우저는 기본 포트(80)를 Host 에서 생략한다 — --port 80 으로 띄우면 포트가 없다.
  const names = ['127.0.0.1', 'localhost', '[::1]'];
  return names.some((n) => h === `${n}:${port}` || (port === 80 && h === n));
}

// 폼 전송으로 우회하는 길을 막는다 — 우리 화면은 항상 JSON 으로 보낸다.
function contentTypeOk(req) {
  return String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    // 덩어리마다 문자열로 바꾸면 한글이 덩어리 경계에 걸릴 때 깨진다 — 다 모아서 한 번에 해석한다.
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) {
        req.destroy();
        reject(new Error('body-too-large'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('bad-json'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(res, urlPath) {
  // 세션 시야(/)와 보드 시야(/board)는 **같은 문서**다 — 주소만 달라 새로고침·북마크·창 분리가 된다.
  const rel = urlPath === '/' || urlPath === '/board' ? 'index.html' : urlPath.replace(/^\//, '');
  const full = path.join(WEB_DIR, rel);
  if (!full.startsWith(WEB_DIR) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }
  res.writeHead(200, {
    'content-type': MIME[path.extname(full)] || 'application/octet-stream',
    // 브라우저가 옛 app.js/css 를 물고 있으면 새 기능이 새로고침으로도 안 보인다.
    // 매번 재검증하게 한다 — 로컬 서버라 비용이 없다. 글꼴만 무겁고 안 바뀌므로 예외.
    'cache-control': full.endsWith('.woff2') ? 'public, max-age=86400' : 'no-cache',
  });
  res.end(fs.readFileSync(full));
}

// 조회 대상은 레지스트리에 실제 있는 항목으로만 좁힌다. 아래 경로 조립에는 여기서
// 찾은 항목의 bucket·slug 를 쓴다 — 사용자가 보낸 문자열은 대조에만 쓰고 경로가 되지 않는다
// (/api/open-session 이 세션 목록에서 찾은 cwd 를 쓰는 것과 같은 규칙).
//
// bucket 뿐 아니라 slug 도 여기서 대조한다. "레지스트리에 있으니 검증된 값" 이 아니기
// 때문이다 — validateItem 은 lint·item add·patchItem 에서만 돌고 slug 는 patch 로 고칠 수
// 있는 값도 아니라, YAML 에 손으로(또는 드레인 워커가) 적힌 값은 아무도 안 본 채로 지나간다.
// 그 값은 prototypes/<slug> 경로가 되고 apply 세션의 명령줄에도 실린다(claudeApplyArgs).
// 작업 폴더를 cwdSafe 로 거르는 것과 같은 자리다.
function findItem(bucket, slug) {
  if (!BUCKETS.includes(bucket)) return null;
  if (typeof slug !== 'string' || !SLUG.test(slug)) return null;
  return readAllItems().find((i) => i.bucket === bucket && i.slug === slug) || null;
}

function prototypeDir(bucket, slug) {
  return path.join(bucketDir(bucket), 'prototypes', slug);
}

function hasPrototypeDir(bucket, slug) {
  try {
    return fs.statSync(prototypeDir(bucket, slug)).isDirectory();
  } catch {
    return false;
  }
}

// 이력 표시용이라 reported 여부를 가리지 않는다 — 보고가 끝난 결과도 화면에는 남아야 한다.
function drainOf(bucket, slug) {
  const r = readDrain().find((x) => x.bucket === bucket && x.slug === slug);
  if (!r) return null;
  return {
    status: r.status,
    startedAt: r.startedAt ?? null,
    finishedAt: r.finishedAt ?? null,
    note: r.note ?? null,
  };
}

export function createServer(port) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    try {
      if (!hostOk(req, port)) return sendJson(res, 403, { ok: false, errors: ['bad-host'] });
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        if (!originOk(req, port)) return sendJson(res, 403, { ok: false, errors: ['bad-origin'] });
        if (!contentTypeOk(req)) return sendJson(res, 415, { ok: false, errors: ['bad-content-type'] });
      }
      if (req.method === 'GET' && p === '/api/state') {
        return sendJson(res, 200, { ok: true, state: getState() });
      }
      if (req.method === 'PATCH' && p.startsWith('/api/item/')) {
        const parts = p.split('/');
        const bucket = parts[3] || '';
        const slug = decodeURIComponent(parts[4] || '');
        const body = await readBody(req);
        return reply(res, patchItem(bucket, slug, body.patch || {}, body.rev));
      }
      if (req.method === 'POST' && p === '/api/item') {
        const body = await readBody(req);
        return reply(res, createItem(body.fields || {}, { fromInbox: body.fromInbox }, body.rev));
      }
      if (req.method === 'POST' && p === '/api/inbox') {
        const body = await readBody(req);
        return reply(res, appendToInbox(body.text));
      }
      if (req.method === 'DELETE' && p === '/api/inbox') {
        const body = await readBody(req);
        return reply(res, deleteInboxLine(body.raw, body.rev));
      }
      if (req.method === 'POST' && p === '/api/focus-session') {
        const body = await readBody(req);
        const s = readSessions().find((x) => x.sessionId === String(body.sessionId || ''));
        if (!s) return sendJson(res, 404, { ok: false, errors: ['session-not-found'] });
        const r = await focusSession(s);
        if (r.ok) return sendJson(res, 200, { ok: true, focused: s.name, how: r.how });
        return sendJson(res, 404, { ok: false, errors: [r.reason] });
      }
      if (req.method === 'POST' && p === '/api/session-title') {
        const body = await readBody(req);
        // 살아 있는 세션에만 붙인다 — 아무 문자열이나 받으면 제목 파일에 쓰레기가 쌓이고,
        // 그 파일은 statusline 이 매번 읽는다.
        const known = readSessions().some((x) => x.sessionId === String(body.sessionId || ''));
        if (!known) return sendJson(res, 404, { ok: false, errors: ['session-not-found'] });
        const r = setTitle(body.sessionId, body.title);
        if (!r.ok) return sendJson(res, r.status, { ok: false, errors: r.errors });
        // 제목은 이미 파일에 썼다. 화면 상태를 못 만들었다고 실패로 돌려주면
        // 보드는 옛 제목, statusline 은 새 제목이 되어 서로 어긋난다.
        return sendJson(res, 200, okWithState());
      }
      if (req.method === 'POST' && p === '/api/session-pin') {
        const body = await readBody(req);
        // 살아 있는 세션에만 붙인다 — session-title 과 같은 규칙이다.
        const known = readSessions().some((x) => x.sessionId === String(body.sessionId || ''));
        if (!known) return sendJson(res, 404, { ok: false, errors: ['session-not-found'] });
        const r = setPin(body.sessionId, body.pinned === true);
        if (!r.ok) return sendJson(res, r.status, { ok: false, errors: r.errors });
        return sendJson(res, 200, okWithState());
      }
      if (req.method === 'GET' && p.startsWith('/api/item-detail/')) {
        const parts = p.split('/');
        const it = findItem(parts[3] || '', decodeURIComponent(parts[4] || ''));
        if (!it) return sendJson(res, 404, { ok: false, errors: ['not-found'] });
        return sendJson(res, 200, {
          ok: true,
          body: readDetail(it.bucket, it.slug).body,
          drain: drainOf(it.bucket, it.slug),
          prototypeDir: hasPrototypeDir(it.bucket, it.slug),
        });
      }
      if (req.method === 'POST' && p === '/api/open-prototype') {
        const body = await readBody(req);
        const it = findItem(String(body.bucket || ''), String(body.slug || ''));
        if (!it) return sendJson(res, 404, { ok: false, errors: ['not-found'] });
        if (!hasPrototypeDir(it.bucket, it.slug)) {
          return sendJson(res, 404, { ok: false, errors: ['no-prototype'] });
        }
        openFolder(prototypeDir(it.bucket, it.slug));
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && p === '/api/item-queue') {
        const body = await readBody(req);
        return reply(
          res,
          queueItem(String(body.bucket || ''), String(body.slug || ''), body.kind, body.note, body.rev)
        );
      }
      if (req.method === 'POST' && p === '/api/drain-kickoff') {
        await readBody(req); // 본문은 안 쓰지만 다른 POST 와 같은 형식 검사(JSON)를 거치게 한다
        if (runnerActive()) return sendJson(res, 409, { ok: false, errors: ['drain-running'] });
        // 스냅샷을 여기서 떠 건수를 바로 알려준다 — 빈 큐면 러너를 띄우지 않는다.
        // (이 확인과 kickoff 사이에 다른 러너가 끼어들어도 acquireRunner 가 한쪽을 접는다.)
        const pending = beginDrain();
        if (!pending.length) return sendJson(res, 409, { ok: false, errors: ['queue-empty'] });
        kickoffDrain(BIN_PATH);
        return sendJson(res, 200, okWithState({ started: pending.length }));
      }
      if (req.method === 'GET' && p === '/api/projects') {
        return sendJson(res, 200, { ok: true, projects: knownProjects() });
      }
      if (req.method === 'POST' && p === '/api/open-session') {
        const body = await readBody(req);
        const id = String(body.sessionId || '');
        // 살아 있는 세션 목록에 있는 ID 만 받는다. 폴더도 그 세션에 적힌 것을 쓴다 —
        // 사용자가 보낸 문자열로 명령을 조립하지 않는다.
        const s = readSessions().find((x) => x.sessionId === id);
        if (!s) return sendJson(res, 404, { ok: false, errors: ['session-not-found'] });
        if (!SESSION_ID.test(s.sessionId)) return sendJson(res, 400, { ok: false, errors: ['bad-session-id'] });
        // 세션 폴더도 apply-item 과 똑같이 wt.exe 의 `-d` 로 실린다 — `;` 가 든 폴더에서
        // 일하던 세션이면 그 뒤가 새 하위 명령이 된다. 우리가 고른 값이 아니라 세션 파일에
        // 적힌 값이므로 여기서도 대조한다.
        if (!cwdSafe(s.cwd)) return sendJson(res, 400, { ok: false, errors: ['bad-session-cwd'] });
        openTerminal(s.cwd, s.sessionId);
        return sendJson(res, 200, { ok: true, opened: s.name });
      }
      if (req.method === 'POST' && p === '/api/apply-item') {
        const body = await readBody(req);
        const it = findItem(String(body.bucket || ''), String(body.slug || ''));
        if (!it) return sendJson(res, 404, { ok: false, errors: ['not-found'] });
        // 아래 순서에는 뜻이 있다. 기다린다고 달라지지 않는 사실(작업 폴더가 없다·이름이
        // 이상하다·폴더가 사라졌다)을 먼저 알린다. 워커가 잡고 있는지(item-running)는
        // 잠깐 뒤면 풀리는 상태라 뒤로 뺀다 — 앞에 두면 작업 폴더가 없는 항목이 하필
        // 드레인 중일 때 "처리 중입니다" 만 보고, 기다렸다 다시 눌러 본 뒤에야
        // 애초에 폴더가 없었다는 걸 알게 된다.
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
        // 워커가 지금 이 항목의 세부 파일을 쓰고 있는 중이면 반영 세션이 읽는 내용이
        // 중간 상태가 된다 — item-queue 와 같은 규칙으로 막는다. 바로 아래 nothing-to-apply
        // 가 그 파일을 읽으므로, 이 자리가 실제로 지켜 주는 자리다(찢긴 상태를 보고
        // "옮길 결과가 없다" 고 잘못 답하지 않게 한다).
        const d = drainOf(it.bucket, it.slug);
        if (d && d.status === 'running') return sendJson(res, 409, { ok: false, errors: ['item-running'] });
        // 옮길 결과가 없으면 새 세션이 읽을 게 없다.
        const sec = detailSections(it.bucket, it.slug);
        if (!sec.researched && !sec.prototyped) {
          return sendJson(res, 400, { ok: false, errors: ['nothing-to-apply'] });
        }
        // 그 폴더에 이미 세션이 떠 있으면(쉬는 세션도 포함이다) 잠자코 하나 더 띄우지 않는다 —
        // 같은 저장소를 두 세션이 동시에 고치게 된다. 사람이 확인하면(force) 그때 띄운다.
        // 겹침은 방향이 없다(overlaps) — 세션이 하위 폴더에 있든 저장소 뿌리에 있든 같은
        // 저장소다. 뿌리에 떠 있는 세션은 한쪽만 보는 확인으로는 안 잡힌다.
        // 방금 띄운 세션은 세션 파일이 아직 없어 readSessions 가 못 본다 — 그 틈은 applyLog 가
        // 메운다. 그쪽도 같은 겹침 기준을 쓴다.
        if (
          !body.force &&
          (readSessions().some((s) => overlaps(s.cwd, it.project)) || applyLog.recent(it.project))
        ) {
          return sendJson(res, 409, { ok: false, errors: ['session-running'] });
        }
        openApplySession(it.project, it.bucket, it.slug);
        // 정말 띄운 뒤에만 적는다 — 위에서 막힌 요청은 자리를 잡지 않는다.
        applyLog.note(it.project);
        return sendJson(res, 200, { ok: true, opened: it.project });
      }
      if (req.method === 'GET') return serveStatic(res, p);
      sendJson(res, 405, { ok: false, errors: ['method-not-allowed'] });
    } catch (e) {
      sendJson(res, 400, { ok: false, errors: [e.message] });
    }
  });
}

function openBrowser(url) {
  try {
    // quiet() 로 감싼다 — 'error' 리스너가 없으면 xdg-open 이 없는 환경에서 서버가
    // 시작하자마자 통째로 죽는다(아래 openFolder·openTerminal 과 같은 이유).
    if (process.platform === 'win32') {
      quiet(spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }));
    } else if (process.platform === 'darwin') {
      quiet(spawn('open', [url], { detached: true, stdio: 'ignore' }));
    } else {
      quiet(spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }));
    }
  } catch {
    // 브라우저를 못 열어도 서버는 계속 돈다 — 주소는 이미 콘솔에 찍혔다.
  }
}

// spawn 실패는 동기 throw 가 아니라 'error' 이벤트로 온다 — 리스너가 없으면
// 실행 파일이 없는 환경(xdg-open 미설치, win32 아닌 곳의 cmd 등)이나 폴더가 그 사이
// 사라진 경우에 서버가 통째로 죽는다. 게다가 그 throw 는 콜백 안에서 비동기로 나므로
// createServer 의 try/catch 가 잡지 못한다. 창 하나 못 여는 편이 서버가 죽는 것보다 낫다.
function quiet(c) {
  c.on('error', () => {});
  c.unref();
  return c;
}

// 폴더를 파일 탐색기로 연다. 인자는 배열로 넘겨 셸을 거치지 않는다.
function openFolder(dir) {
  try {
    if (process.platform === 'win32') {
      quiet(spawn('explorer', [dir], { detached: true, stdio: 'ignore' }));
    } else if (process.platform === 'darwin') {
      quiet(spawn('open', [dir], { detached: true, stdio: 'ignore' }));
    } else {
      quiet(spawn('xdg-open', [dir], { detached: true, stdio: 'ignore' }));
    }
  } catch {
    // 인자 검증 등 동기 오류도 같은 이유로 삼킨다.
  }
}

const SCRIPT_DIR = fileURLToPath(new URL('../../scripts/', import.meta.url));

const PS_TIMEOUT_MS = 15_000;

// null = 실행 자체가 안 됨(다른 실행기로 넘어가야 함), 문자열 = 스크립트 출력.
function runPowerShell(exe, args) {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(v);
    };

    // stderr 를 버리면 파이프 버퍼(64KB)가 차서 자식이 영영 멈춘다. 무시하도록 아예 열지 않는다.
    const c = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });

    // 응답 없는 창을 훑다 멈추면 요청이 무한정 매달린다. 시간을 끊는다.
    const timer = setTimeout(() => {
      try {
        c.kill();
      } catch {
        // 이미 끝남
      }
      finish('TIMEOUT');
    }, PS_TIMEOUT_MS);

    c.stdout.on('data', (d) => {
      out += d;
    });
    c.on('error', () => finish(null));
    c.on('close', () => finish(out.trim()));
  });
}

// 스크립트 인자는 base64 로 넘긴다 — 콘솔 코드페이지 때문에 한글이 깨지는 길을 막는다.
async function runScript(file, flag, value) {
  const args = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    path.join(SCRIPT_DIR, file),
    flag,
    Buffer.from(value, 'utf8').toString('base64'),
  ];
  // 스크립트가 내놓기로 한 값이 아니면(빈 출력·시간 초과·모듈 적재 실패 등)
  // 다른 실행기로 한 번 더 해 본다. 조용히 한 단계가 통째로 사라지는 것을 막는다.
  const VALID = new Set(['OK', 'NOTFOUND', 'AMBIGUOUS', 'NOFOCUS']);
  const first = await runPowerShell('pwsh', args);
  if (VALID.has(first)) return first;
  const second = await runPowerShell('powershell', args);
  if (VALID.has(second)) return second;
  return first === 'TIMEOUT' || second === 'TIMEOUT' ? 'TIMEOUT' : null;
}

// 세션이 든 자리를 찾아 앞으로 불러온다.
//
// 1) pane 먼저. 세션은 보통 탭이 아니라 분할 창(pane)에 들어 있고, 접근성 API 로
//    pane 하나하나를 골라 포커스할 수 있다. 어느 pane 인지는 화면에 찍힌 statusline
//    으로 가린다(pane 이름은 프로필명뿐이라 쓸모가 없다).
// 2) 그래도 못 찾으면 창 제목으로. 이건 보이는 pane 만 잡힌다.
async function focusSession(session) {
  if (!session.title) return { ok: false, reason: 'no-title' };

  const pane = await runScript('focus-pane.ps1', '-NeedleB64', session.title);
  if (pane === 'OK') return { ok: true, how: 'pane' };
  // 같은 글이 여러 pane 에 보이면 찍지 않는다 — 엉뚱한 세션을 앞으로 내는 것보다 낫다.
  if (pane === 'AMBIGUOUS') return { ok: false, reason: 'ambiguous' };
  // 자리는 찾았는데 OS 가 창 전환을 끝내 거부한 경우다. 창 제목으로 다시 찾아 봐야
  // 같은 창에 같은 방식으로 막히므로, 헛걸음 대신 사실대로 알린다.
  if (pane === 'NOFOCUS') return { ok: false, reason: 'focus-blocked' };

  const win = await runScript('focus-window.ps1', '-TitleB64', session.title);
  if (win === 'OK') return { ok: true, how: 'window' };
  if (win === 'NOFOCUS') return { ok: false, reason: 'focus-blocked' };
  return { ok: false, reason: 'window-not-found' };
}

const SESSION_ID = /^[0-9a-zA-Z-]{8,64}$/;

// wt.exe 에 넘길 인자. **사용자 자유 입력이 명령 문자열이 되지 않게** 검증된 값만 쓴다 —
// bucket 은 BUCKETS 화이트리스트를, slug 는 schema 의 SLUG 정규식을 findItem 에서 통과한 값이고
// (레지스트리에 적혀 있다는 것만으로는 검증된 값이 아니다 — findItem 의 설명 참고),
// 세션 제목도 그 둘로만 만든다(항목 제목은 자유 문자열이라 쓰지 않는다 — 세션 안에서
// ai-title 이 알아서 잡고, 사람이 `samwise title` 로 바꿀 수 있다).
// 두 경로(wt.exe / 되돌림 콘솔)가 같은 프롬프트를 쓰도록 한 곳에서 만든다. 시험이 닿는
// 것은 wt 쪽뿐이라, 따로 적어 두면 프롬프트를 고쳤을 때 되돌림 경로만 옛 문구로 남는다.
function claudeApplyArgs(bucket, slug) {
  const ref = `${bucket}:${slug}`;
  return ['claude', '-n', `${ref} 반영`, `/samwise apply ${ref}`];
}

export function applyArgs(cwd, bucket, slug) {
  return ['-d', cwd, 'cmd', '/k', ...claudeApplyArgs(bucket, slug)];
}

// 작업 폴더는 사람이 보드에서 자유롭게 치는 값이고(PATCHABLE 에 project 가 있다),
// 그 값은 레지스트리 YAML 에도 남는다 — 드레인 워커(LLM)가 조사한 내용을 보고 쓰는
// 파일이라, 사람 손만 거친 값이라고 볼 수 없다.
//
// `;` 를 막는 이유: wt.exe 는 OS 가 CommandLineToArgvW 로 나눠 준 인자를 그대로 쓰지 않고
// 자기 명령줄을 한 번 더 쪼갠다. 거기서 `;` 는 하위 명령 구분자다. node 는 공백·탭·
// 따옴표가 있을 때만 인자를 따옴표로 감싸므로, 경로 안의 구분자를 검증 단계에서 차단한다.
// 대가로 `C:\a;b\proj` 는 작업 폴더로 못 쓴다. `\;` 로 escape 하는 길도 있지만, 명령 문자열
// 조립을 방금 걷어낸 자리에 escape 계층을 다시 들이느니 막는 편이 낫다.
//
// `&` 같은 cmd 메타문자는 막지 않는다 — 폴더 이름이 cmd 명령 문자열이 되는 자리는 이제
// 없고, `C:\R&D\proj` 는 실제로 쓰는 폴더 이름이다.
// `"`·개행·NUL 은 Windows 파일 이름에 아예 못 들어간다 — 여기까지 온다면 레지스트리 값이
// 망가진 것이므로 이중 안전장치로 함께 막는다.
// NUL 은 구멍은 아니다 — 어차피 spawn 까지 못 간다(statSync 가 먼저 던져 라우트가
// project-missing 으로 답한다). 다만 그러면 "폴더가 없다" 는 엉뚱한 이유를 알려 주게 되고,
// 사람은 멀쩡히 있는 폴더를 두고 헤맨다. 여기서 막아야 bad-project 라는 사실이 나간다.
// (빈 값은 라우트가 한 줄 앞에서 no-project 로 이미 걸러낸다.)
//
// 절대경로만 받는 이유: 상대경로 `proj` 는 statSync 에는 **서버의 cwd** 기준으로 풀리는데
// wt 의 `-d` 에는 wt 가 물려받은 cwd 기준으로 풀린다 — "폴더가 있다" 를 확인한 곳과 세션이
// 뜨는 곳이 달라진다. 게다가 `-flag` 로 시작하는 값은 wt 가 폴더가 아니라 자기 플래그로 읽는다.
export function cwdSafe(cwd) {
  return typeof cwd === 'string' && cwd.length > 0 && path.isAbsolute(cwd) && !/[";\r\n\0]/.test(cwd);
}

// 세션이 목록에 잡히기까지 기다리는 시간. **web/app.js 의 APPLY_LOCK_MS 와 같은 값이어야 한다** —
// 화면은 이 시간 동안 버튼을 잠그고, 서버는 이 시간 동안 같은 폴더를 되묻는다. 한쪽만 고치면
// 잠금이 먼저 풀려 멀쩡해 보이는 버튼이 409 로 되묻거나(서버가 더 길 때), 잠금이 풀린 뒤에도
// 서버가 잠자코 하나 더 띄운다(서버가 더 짧을 때). 하나를 고치면 다른 하나도 같이 고친다.
const APPLY_LOCK_MS = 15_000;

// 방금 띄운 세션은 `<CLAUDE_CONFIG_DIR>/sessions/` 에 파일이 아직 없어 readSessions 에
// 안 잡힌다. 그 몇 초 동안은 위의 session-running 확인이 "떠 있는 세션 없음" 이라고 답하므로,
// 서버가 방금 띄운 폴더를 스스로 기억해야 한다. 화면(web/app.js 의 applyLocks)만으로는
// 모자란다 — 그 Map 은 그 탭 안에만 있어서, 새로고침하거나 보드를 다른 탭에서 열면
// 통째로 비고, 거의 동시에 들어온 두 요청도 둘 다 통과한다(둘 다 리뷰에서 재현됐다).
//
// 열쇠는 항목(bucket:slug)이 아니라 **작업 폴더** 다 — 위의 확인이 폴더 단위이고(overlaps),
// 서로 다른 항목이 같은 폴더를 가리킬 수 있다. 철자만 다른 같은 폴더가 서로 다른 자리가
// 되지 않게 세션 확인과 같은 방식으로 정규화한다(normPath).
//
// 찾을 때는 열쇠가 딱 맞는지가 아니라 **겹치는지** 를 본다(overlaps). 이 기록은 세션 확인을
// 대신 서는 자리인데, 열쇠가 딱 맞을 때만 막으면 대신 서는 쪽이 원래 확인보다 헐거워진다 —
// `C:\repo` 로 방금 띄운 직후 `C:\repo\web` 항목을 누르면 세션 파일도 아직 없어서 아무것도
// 못 막는다. 창 안에 남는 자리는 많아야 몇 개라 훑어도 된다.
//
// 서버를 다시 띄우면 기억이 비지만, 창이 15초라 그사이 겹칠 일은 사실상 없다.
export function createApplyLog(windowMs = APPLY_LOCK_MS) {
  const at = new Map(); // 정규화한 작업 폴더 -> 띄운 시각(ms)
  return {
    recent(cwd, now = Date.now()) {
      for (const [k, t] of at) {
        if (now - t < windowMs && overlaps(k, cwd)) return true;
      }
      return false;
    },
    note(cwd, now = Date.now()) {
      // 지난 자리는 여기서 걷어낸다 — 안 그러면 폴더를 볼 때마다 Map 이 늘기만 한다.
      for (const [k, t] of at) if (now - t >= windowMs) at.delete(k);
      at.set(normPath(cwd), now);
    },
    // 걷어내기가 실제로 도는지 보려고 시험이 읽는다.
    size() {
      return at.size;
    },
  };
}

// 내보내는 이유는 시험 때문이다 — 라우트가 이 기록을 정말 보는지는 "방금 띄운 것으로 적어 두고
// 막히는지" 로만 확인할 수 있다. 통과하는 쪽은 진짜 창이 뜨므로 시험하지 않는다.
export const applyLog = createApplyLog();

// 항목의 작업 폴더에서 **대화형** 세션을 새로 띄운다. 드레인 워커(headless)와 달리
// 여기는 진짜 저장소를 고치므로 사람이 계획을 보고 통과시키는 자리여야 한다 —
// `-p` 도 `--allowedTools` 도 쓰지 않는다.
function openApplySession(cwd, bucket, slug) {
  const args = applyArgs(cwd, bucket, slug);
  const child = spawn('wt.exe', args, { detached: true, stdio: 'ignore' });
  child.on('error', () => {
    // Windows Terminal 이 없으면 기본 콘솔로 떨어진다.
    // 여기서 `cd /d "<폴더>" && ...` 처럼 한 줄로 조립하지 않는다 — 그렇게 하면
    // 폴더 이름이 cmd 문법을 타게 되고, 게다가 node 가 그 큰따옴표를 `\"` 로 escape 해
    // cmd 에 망가진 채 도착한다(측정함). 폴더는 spawn 의 cwd 로 넘기고 — start 로 뜨는
    // 창이 그 폴더를 물려받는다 — 나머지는 배열 인자로 둔다. 문자열 조립이 없으니
    // 사람이 친 폴더 이름이 명령이 될 길도 없다.
    try {
      quiet(spawn('cmd', ['/c', 'start', '', 'cmd', '/k', ...claudeApplyArgs(bucket, slug)], {
        cwd,
        detached: true,
        stdio: 'ignore',
      }));
    } catch {
      // 인자 검증 등 동기 오류도 삼킨다 — 창을 못 열어도 서버는 계속 돌아야 한다.
    }
  });
  child.unref();
}

// 세션이 열린 터미널을 띄운다. 인자는 배열로 넘겨 셸을 거치지 않는다.
//
// --fork-session 을 쓰는 이유: 목록에 뜨는 세션은 이미 다른 창에 열려 있다.
// 같은 세션 ID 로 또 열면 두 창이 같은 대화 기록 파일에 쓰게 된다.
// fork 는 그동안의 내용을 그대로 가져오되 새 세션 ID 로 갈라져서 서로 부딪히지 않는다.
// (Windows Terminal 의 특정 탭을 밖에서 지정해 앞으로 불러오는 방법은 없어서,
//  "기존 창으로 전환" 은 만들 수 없다 — claude.exe 는 창을 갖고 있지 않다.)
function openTerminal(cwd, sessionId) {
  const args = ['-d', cwd, 'cmd', '/k', 'claude', '-r', sessionId, '--fork-session'];
  const child = spawn('wt.exe', args, { detached: true, stdio: 'ignore' });
  child.on('error', () => {
    // Windows Terminal 이 없으면 기본 콘솔로 떨어진다.
    // 폴더 이름을 `cd /d "<폴더>" && ...` 로 한 줄에 조립하지 않는다 — node 가 그
    // 큰따옴표를 `\"` 로 escape 하는데 cmd 는 역슬래시를 되돌리지 않아, 따옴표가 열고
    // 닫는 자리가 뒤집힌다. 그러면 폴더 이름 안의 `&` 가 명령 구분자가 되어 거기 적힌
    // 것이 셸 명령으로 해석될 수 있다.
    // 폴더는 spawn 의 cwd 로 넘긴다. start 로 뜨는 창이 그 폴더를 물려받으므로 cd 가
    // 필요 없고, 폴더 이름이 cmd 문법을 타는 자리도 사라진다.
    try {
      quiet(spawn('cmd', ['/c', 'start', '', 'cmd', '/k', 'claude', '-r', sessionId, '--fork-session'], {
        cwd,
        detached: true,
        stdio: 'ignore',
      }));
    } catch {
      // 인자 검증 등 동기 오류도 삼킨다 — 창을 못 열어도 서버는 계속 돌아야 한다.
    }
  });
  child.unref();
}

export function runServe(opts = {}) {
  // `--port abc` 를 조용히 기본값으로 흘려보내면, 오타 난 채 다른 주소를 열게 된다.
  // (--port 만 쓰면 플래그 파서가 'true' 를 넣으므로 그것도 걸러진다.)
  const given = opts.port;
  const port = given === undefined ? 4321 : Number(given);
  // listen() 은 범위 밖 포트에서 error 이벤트가 아니라 그 자리에서 던진다 — 스택이 그대로 튄다.
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`samwise: 포트가 올바르지 않습니다 — ${given} (1~65535)`);
    process.exit(1);
  }
  const server = createServer(port);
  server.on('error', (e) => {
    console.error(
      e.code === 'EADDRINUSE'
        ? `samwise: 포트 ${port} 가 이미 사용 중입니다 — samwise serve --port <다른 포트>`
        : `samwise: 서버 오류 — ${e.message}`
    );
    process.exit(1);
  });
  // 로컬 전용. 호스트를 인자로 받지 않는다 — 실수로 0.0.0.0 이 되는 길을 없앤다.
  server.listen(port, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${port}/`;
    console.log(`samwise serve — ${url}  (Ctrl+C 로 종료)`);
    if (opts.open) openBrowser(url);
  });
  return server;
}
