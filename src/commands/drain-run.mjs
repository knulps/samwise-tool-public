// src/commands/drain-run.mjs
// 자리 비운 사이 큐를 소진하는 러너. 항목마다 headless claude 를 제한된 도구로 띄운다.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { beginDrain, claimNext, markDone, markFail } from '../lib/drain.mjs';
import { readRegistry } from '../lib/store.mjs';
import { withLock } from '../lib/lock.mjs';
import { samwiseHome, bucketDir, BUCKETS } from '../lib/config.mjs';
import { syncStore } from '../lib/sync.mjs';

const MAX_ITEMS = 5;                    // 한 창구에서 처리할 최대 건수 (§7.2 내부 상한)
const ITEM_TIMEOUT_MS = 20 * 60 * 1000; // 항목당 시간 상한
const KILL_GRACE_MS = 30 * 1000;        // 끊기가 안 먹을 때 기다려 주는 시간
// 러너 기록의 유효 기간. 러너가 아무리 오래 걸려도 5건 × (20분 + 30초) ≈ 100분이므로
// 3시간이면 여유가 두 배다. 이 시간을 넘긴 기록은 pid 가 뭐라 하든 죽은 것으로 본다.
const RUNNER_STALE_MS = 3 * 60 * 60 * 1000;

const WIN = process.platform === 'win32';

// 항목이 아직 큐에 남아 있는가. 항목이 사라진 경우는 해제된 것으로 친다.
// 반환: true(남음) / false(풀림) / 'unknown'(registry 를 못 읽어 판정 불가).
// 못 읽은 것을 "풀림" 으로 접으면, 워커가 exit 0 이고 마침 IO·파싱 오류가 겹쳤을 때
// 실제로는 아무 일도 안 일어난 항목이 done·"조사 완료" 로 사람에게 보고된다.
// 조용한 오보고보다 시끄러운 실패가 낫다 — 판정 불가는 판정 불가로 남긴다.
function stillQueued(it) {
  try {
    const x = readRegistry(it.bucket).find((i) => i.slug === it.slug);
    return Boolean(x && x.queued);
  } catch {
    return 'unknown';
  }
}

// headless 가 부를 수 있는 samwise 진입점. 허용 목록에 그대로 들어가므로 경로가 정확해야 한다.
const BIN = fileURLToPath(new URL('../../bin/samwise.mjs', import.meta.url)).replace(/\\/g, '/');
const CLI = `node ${/^[\w./:-]+$/.test(BIN) ? BIN : `'${BIN.replaceAll("'", "'\\''")}'`}`;

// §7.3 무인 허용 범위 — 이 목록 밖 도구는 headless 가 쓸 수 없다.
// 파일 도구는 경로 패턴으로 묶는다. 워커의 cwd 는 해당 버킷의 store 폴더이고,
// 상대 패턴 `**` 는 세션 프로젝트 폴더(=cwd) 기준이라 store 밖은 허용되지 않는다.
// 사람이 지켜보지 않는 창구라, 항목 본문이나 웹 검색 결과에 심긴 지시(prompt injection)를
// 워커가 그대로 따르면 디스크 어디든 읽고 쓸 수 있게 된다 — 도구 자체를 좁혀 막는다.
// 실측(2026-08-05): 임시 폴더를 cwd 로 두고 `--allowedTools "Read(**)"` 로 cwd 밖 절대경로
// (C:\Windows\win.ini) 읽기를 시키면 거부됐고, 경로 없는 `Read` 로는 읽혔다.
// Bash 도 같은 이유로 좁힌다. `node <BIN> *` 로 CLI 전체를 열어 두면 심긴 지시 하나로
// sync(원격 push)·drain(러너 조작)까지 무인으로 돈다. SKILL 의 work-item 절차가 실제로 쓰는
// 창구는 셋뿐이다 — 세부 파일 찾기(item detail), 큐 해제(item queue), 마무리 확인(lint).
// sync 는 워커가 아니라 러너가 마지막에 한 번 돌린다.
// 남는 잔여 위험: `item queue --bucket <다른 버킷>` 으로 워커가 자기 항목이 아닌 다른 버킷
// 항목의 큐 표시를 뒤집을 수 있다. 영향은 큐 표시가 붙었다 떨어지는 수준이고(다음 요약에서
// 사람 눈에 띈다), 이 창구로는 원격 push 도 store 밖 파일 접근도 되지 않는다.
// 쓰기는 cwd 안에서도 한 겹 더 좁힌다. cwd 가 store 폴더라 `Write(**)`/`Edit(**)` 는
// registry(items.yaml)까지 사정권에 든다 — 심긴 지시가 항목 행을 지우거나 queued 를 지우면
// runDrain 의 stillQueued 검증이 그대로 통과해, 아무 일도 안 한 항목이 "조사 완료" 로
// 사람에게 보고된다(가짜 완료). 워커의 정당한 쓰기는 세부 파일(items/<slug>.md)과
// 프로토타입 폴더(prototypes/<slug>/)뿐이고 둘 다 이 범위 안이다.
// 큐 해제는 파일 편집이 아니라 `item queue` CLI 로 하므로 registry 쓰기는 필요 없다.
const READ_TOOLS = ['Read', 'Glob', 'Grep'];
const WRITE_TOOLS = ['Write', 'Edit'];
const WRITE_SCOPES = ['items/**', 'prototypes/**'];
const ALLOWED = [
  'WebSearch', 'WebFetch',
  ...READ_TOOLS.map((t) => `${t}(**)`),
  ...WRITE_SCOPES.flatMap((s) => WRITE_TOOLS.map((t) => `${t}(${s})`)),
  `Bash(${CLI} item detail *)`,
  `Bash(${CLI} item queue *)`,
  `Bash(${CLI} lint)`,
];

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM'; // 있는데 내 권한 밖 — 살아 있는 것으로 친다
  }
}

function runnerFile() {
  return path.join(samwiseHome(), 'drain.runner.json');
}

// 러너 기록이 살아 있는 러너를 가리키는가.
// pid 생존만 믿으면 영영 막힌다: 강제 종료로 기록이 남고 그 pid 를 다른 프로세스가
// 재사용하면(권한 밖 프로세스는 EPERM 이라 alive 가 true) 이후 모든 드레인이 조용히
// 차단된다. 러너가 살아 있을 수 없는 시간이 지났으면 pid 와 무관하게 죽은 것으로 본다.
function runnerAlive(now) {
  try {
    const o = JSON.parse(fs.readFileSync(runnerFile(), 'utf8'));
    const fresh = typeof o?.startedAt === 'number' && now - o.startedAt <= RUNNER_STALE_MS;
    return Boolean(o && typeof o.pid === 'number' && fresh && alive(o.pid));
  } catch {
    return false; // 없음/깨짐 → 안 도는 것
  }
}

// 보드가 "드레인 진행 중" 표시와 시작 버튼 상태에 쓴다. 읽기만이라 잠금 없이 본다 —
// 판정 규칙은 acquireRunner 와 같아야 한다(화면은 "안 돈다" 는데 시작이 거절되면 버튼이 거짓말이 된다).
export function runnerActive(now = Date.now()) {
  return runnerAlive(now);
}

// 읽고 쓰는 사이가 열려 있으면 둘이 동시에 "안 돌고 있다" 로 보고 둘 다 시작한다 — 잠금 안에서 한다.
function acquireRunner(now = Date.now()) {
  return withLock(runnerFile(), () => {
    if (runnerAlive(now)) return false;
    fs.mkdirSync(samwiseHome(), { recursive: true });
    fs.writeFileSync(runnerFile(), JSON.stringify({ pid: process.pid, startedAt: Date.now() }), 'utf8');
    return true;
  });
}

// 내 기록일 때만 지운다. 남의 기록을 지우면 아직 도는 러너의 자리가 비어 둘이 겹친다.
function releaseRunner() {
  try {
    withLock(runnerFile(), () => {
      try {
        const o = JSON.parse(fs.readFileSync(runnerFile(), 'utf8'));
        if (!o || o.pid !== process.pid) return;
        fs.unlinkSync(runnerFile());
      } catch {
        // 이미 없거나 깨짐
      }
    });
  } catch {
    // 잠금을 못 잡아도 러너를 끝내는 길은 막지 않는다 (죽은 기록은 다음 러너가 회수한다)
  }
}

// 기본은 claude. 테스트는 SAMWISE_DRAIN_CMD 로 가짜 워커를 끼운다 —
// 공백으로 쪼개는 단순 규약이라 주입 경로에 공백이 없어야 한다(기본값 경로에는 영향 없음).
function workerCmd() {
  const raw = process.env.SAMWISE_DRAIN_CMD || 'claude';
  const [cmd, ...pre] = raw.split(' ');
  return { cmd, pre };
}

// Windows 에서 claude 는 npm 이 만든 claude.cmd 다 — spawn 은 셸 없이 .cmd 를 못 띄운다(실측 ENOENT).
// 그렇다고 shell:true 를 주면 인자를 따옴표 없이 이어 붙여 프롬프트가 공백에서 쪼개진다(실측:
// "/samwise" "work-item" 으로 갈라짐). 그래서 cmd.exe 를 직접 부르되 따옴표는 우리가 붙인다.
// cmd.exe 안에서 큰따옴표는 백슬래시가 아니라 따옴표 두 번("")으로 escape 한다.
function winQuote(s) {
  return /[\s"&|<>^()]/.test(s) ? `"${String(s).replace(/"/g, '""')}"` : String(s);
}

function spawnWorker(cmd, args, cwd) {
  const opts = { cwd, stdio: 'ignore', windowsHide: true };
  if (!WIN) return spawn(cmd, args, opts);
  const line = [cmd, ...args].map(winQuote).join(' ');
  return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
    ...opts,
    windowsVerbatimArguments: true, // 위에서 붙인 따옴표를 Node 가 다시 건드리지 않게
  });
}

// 시간 상한에 걸린 자식을 끊는다. Windows 는 cmd.exe 를 거쳐 띄우므로 손자까지 같이 끊어야 한다.
// force 는 마지막 단계 — SIGTERM 을 무시하는 자식이 추적 없이 계속 도는 것을 막는다.
function killChild(c, force = false) {
  try {
    if (WIN && c.pid) spawn('taskkill', ['/pid', String(c.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
    else c.kill(force ? 'SIGKILL' : 'SIGTERM');
  } catch {
    // 이미 끝남
  }
}

function runOne(it, timeoutMs, killGraceMs) {
  return new Promise((resolve) => {
    const { cmd, pre } = workerCmd();
    const args = [
      ...pre, '-p', `/samwise work-item ${it.bucket}:${it.slug}`,
      '--append-system-prompt', `For the Samwise skill, replace the samwise command with this exact prefix: ${CLI}`,
      '--allowedTools', ...ALLOWED,
    ];
    // cwd 는 언제나 그 버킷의 store 폴더다 — 파일 도구의 `**` 가 여기 묶인다.
    // 폴더가 없을 때 홈으로 되돌리면 범위가 홈 전체로 넓어지므로, 호출 전에 runDrain 이 막는다.
    const c = spawnWorker(cmd, args, bucketDir(it.bucket));
    let timer = null;
    let hard = null;
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (hard) clearTimeout(hard);
      resolve(ok);
    };
    timer = setTimeout(() => {
      killChild(c);
      // 끊기가 먹지 않으면 close 가 영영 안 온다 — 그대로 두면 러너가 매달려
      // drain.runner.json 이 안 풀리고 다음 창구까지 전부 막힌다. 잠시 뒤엔 실패로 접는다.
      hard = setTimeout(() => {
        killChild(c, true); // 마지막 강제 종료 — 놓친 자식이 백그라운드에 남지 않게
        done(false);
      }, killGraceMs);
      hard.unref();
    }, timeoutMs);
    c.on('error', () => done(false));
    c.on('close', (code) => done(code === 0));
  });
}

export async function runDrain({ max = MAX_ITEMS, timeoutMs = ITEM_TIMEOUT_MS, killGraceMs = KILL_GRACE_MS } = {}) {
  if (!acquireRunner()) return 'already-running';
  try {
    beginDrain();
    for (let n = 0; n < max; n++) {
      const it = claimNext();
      if (!it) break;
      // 워커의 파일 도구는 cwd(=버킷 store 폴더) 안으로 묶인다. 그 폴더가 없다고 홈으로
      // 물러서면 무인 워커가 홈 전체(inbox.md·drain.yaml·다른 버킷)를 만질 수 있게 된다.
      // 띄울 자리가 없으면 안 띄우고 그 사실을 그대로 남긴다.
      if (!fs.existsSync(bucketDir(it.bucket))) {
        markFail(it.bucket, it.slug, 'no-store');
        continue;
      }
      const ok = await runOne(it, timeoutMs, killGraceMs);
      // exit 0 은 "절차를 수행했다"의 증거가 못 된다 — 워커가 대화만 하고 0 으로
      // 끝나는 실사례가 있었다(스킬이 옛 복사본일 때). 절차의 마지막이 큐 해제이므로,
      // 큐가 실제로 풀렸는지까지 봐야 성공이다. 그 확인 자체가 안 되면(registry 를 못 읽음)
      // done 도 no-effect 도 아니다 — 확인 못 했다는 사실을 그대로 남긴다.
      const q = ok ? stillQueued(it) : null;
      if (!ok) markFail(it.bucket, it.slug, 'headless-failed');
      else if (q === false) markDone(it.bucket, it.slug);
      else if (q === 'unknown') markFail(it.bucket, it.slug, 'verify-failed');
      else markFail(it.bucket, it.slug, 'no-effect');
    }
    // 처리 결과를 각 store 원격으로 (§7.1 마지막 줄). 실패는 비치명 — syncStore 가 삼킨다.
    for (const b of BUCKETS) syncStore(b);
    return 'done';
  } finally {
    releaseRunner();
  }
}

// /samwise 퇴근 이 부르는 진입점 — 러너를 백그라운드로 떼어 놓고 즉시 돌아온다.
export function kickoffDrain(binPath) {
  fs.mkdirSync(samwiseHome(), { recursive: true });
  const log = fs.openSync(path.join(samwiseHome(), 'drain.log'), 'a');
  try {
    const c = spawn(process.execPath, [binPath, 'drain', 'run'], {
      detached: true, stdio: ['ignore', log, log], windowsHide: true,
    });
    // spawn 실패(EMFILE 등)는 동기 throw 가 아니라 'error' 이벤트로 온다 — 리스너가 없으면
    // 이 함수를 HTTP 핸들러에서 부르는 장수 serve 프로세스가 uncaughtException 으로 통째로
    // 죽는다(serve.mjs 의 openFolder 가 같은 이유로 리스너를 단다). 러너가 못 떠도 큐는
    // 그대로 남으므로 다음 창구(퇴근/work/버튼 재시도)가 처리한다 — 기록만 남긴다.
    c.on('error', (e) => console.error(`samwise: 드레인 러너를 못 띄웠습니다 — ${e.message}`));
    c.unref();
  } finally {
    // spawn 이 자식 몫을 복제해 갔다(동기 throw 경로여도 열린 fd 는 남는다) — 부모 몫은 항상
    // 닫는다. 안 닫으면 요청마다 부르는 serve 에서 호출 1회당 fd 1개가 영영 샌다.
    fs.closeSync(log);
  }
}
