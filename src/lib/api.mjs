// src/lib/api.mjs
import fs from 'node:fs';
import { readRegistry, writeRegistry, readAllItems, readInbox, appendInbox, removeInboxLine, readOverflow } from './store.mjs';
import { registryPath, inboxPath, inboxTriagePath, today as localToday, BUCKETS } from './config.mjs';
import { classifyItems } from './classify.mjs';
import { validateItem, QUEUED } from './schema.mjs';
import { runItemAdd } from '../commands/item.mjs';
import { runnerActive } from '../commands/drain-run.mjs';
import { readSessions, lastWorkedAt, isUnder } from './sessions.mjs';
import { readStats } from './stats.mjs';
import { parseInboxLine } from './inbox.mjs';
import { withLock } from './lock.mjs';
import { readDrain } from './drain.mjs';
import { detailSections, detailStamp, ensureDetail } from './detail.mjs';

// 화면에서 고칠 수 있는 필드. bucket·slug·type·created 는 여기 없다(설계 §9).
export const PATCHABLE = ['title', 'status', 'priority', 'due', 'tags', 'project'];

// 새 항목에서 사람이 정할 수 있는 것. slug·created 는 여기 없다 —
// 밖에서 slug 를 정하게 두면 같은 버킷에 중복 슬러그가 생기고, 그 뒤로 그 항목은
// 화면에서도 API 에서도 첫 번째 것만 잡혀 영영 고칠 수 없게 된다.
export const CREATABLE = ['title', 'type', 'bucket', 'priority', 'due', 'status', 'queued', 'tags', 'project'];

function pick(obj, allowed) {
  const out = {};
  for (const k of allowed) {
    if (obj[k] !== undefined) out[k] = obj[k];
  }
  return out;
}

function mtime(p) {
  try {
    return String(fs.statSync(p).mtimeMs);
  } catch {
    return '0';
  }
}

// 파일별 mtime 묶음. 변경 요청은 자기가 건드리는 파일의 값만 비교한다.
export function currentRev() {
  return {
    personal: mtime(registryPath('personal')),
    work: mtime(registryPath('work')),
    inbox: mtime(inboxPath()),
  };
}

export function triageActive() {
  return fs.existsSync(inboxTriagePath());
}

// 항목마다 그 폴더에서 도는 세션과 마지막 작업 시각을 붙인다.
// 세션이 여럿이면 답을 기다리는 것 > 작업 중 > 가장 최근 것 순으로 고른다 —
// 질문이 떠 있는 세션은 사람이 답해야 풀리므로 무엇보다 먼저 보여야 한다.
function withSession(items, sessions) {
  // 같은 폴더를 쓰는 항목이 여럿이면 lastWorkedAt 이 그 수만큼 반복된다.
  // 한 번의 getState 안에서는 폴더당 한 번만 본다(폴더마다 기록 파일 여러 개를 읽는 작업이다).
  const seen = new Map();
  const workedAt = (project) => {
    if (!seen.has(project)) seen.set(project, lastWorkedAt(project));
    return seen.get(project);
  };

  return items.map((i) => {
    if (!i.project) return { ...i, session: null, lastWorkedAt: null };
    // 도구(assistant) 항목은 세션을 붙이지 않는다 — 폴더가 samwise 자신인 경우가 대부분이라
    // 개발 세션이 돌 때마다 전부 "작업 중" 으로 켜져 오해만 만든다. 시각 정보는 남긴다.
    if (i.origin === 'assistant') return { ...i, session: null, lastWorkedAt: workedAt(i.project) };
    const matched = sessions.filter((s) => isUnder(s.cwd, i.project));
    const session =
      matched.find((s) => s.awaitingUser) ||
      matched.find((s) => s.status === 'busy') ||
      matched[0] ||
      null;
    return { ...i, session, lastWorkedAt: workedAt(i.project) };
  });
}

// 항목마다 큐 처리 진행(drain)과 이미 쌓인 결과(조사/프로토타입)를 붙인다.
// drain.yaml 은 getState 당 한 번만 읽는다 — 항목 수만큼 파일을 다시 열지 않는다.
function withProgress(items) {
  const rows = readDrain();
  return items.map((i) => {
    // 행 식별은 언제나 bucket+slug 쌍이다 — slug 는 버킷별 채번이라 전역 유일이 아니다.
    const row = rows.find((r) => r.bucket === i.bucket && r.slug === i.slug);
    // done 은 화면에서 완료 표식(researched/prototyped)이 이어받으므로 얹지 않는다 —
    // 보고 전까지 남는 done 행이 "처리 중" 류 배지로 오해되는 것을 막는다.
    const drainStatus = row && row.status !== 'done' ? row.status : null;
    return {
      ...i,
      drainStatus,
      drainNote: drainStatus === 'failed' ? (row.note ?? null) : null,
      ...detailSections(i.bucket, i.slug),
      // 플래그가 안 바뀌는 변화(두 번째 `## 반영` 등)도 보드가 알아채게 하는 표식.
      detailRev: detailStamp(i.bucket, i.slug),
    };
  });
}

export function getState(today = localToday()) {
  // 한 번만 읽어 세션 목록과 현황판이 나눠 쓴다 — 폴더를 두 번 훑지 않는다.
  const stats = readStats();
  const sessions = readSessions(stats);
  // classifyItems 가 같은 객체를 가리키므로 섹션 안 항목에도 세션·진행 정보가 실린다.
  const items = withSession(withProgress(readAllItems()), sessions);
  return {
    today,
    items,
    sections: classifyItems(items, today),
    inbox: readInbox().map(parseInboxLine),
    // 잠금을 못 잡아 따로 보관된 캡처. 알려주지 않으면 있는 줄도 모른다.
    overflow: readOverflow(),
    triageActive: triageActive(),
    // 드레인 러너 가동 여부 — 보드의 "지금 처리" 버튼과 진행 표시가 이 값으로 산다.
    drainRunner: runnerActive(),
    sessions,
    // 5h·7d 는 계정 단위 값이라 세션마다 싣지 않는다. 훅이 없으면 null 이고 화면은 그 자리를 감춘다.
    rate: stats.rate,
    rev: currentRev(),
  };
}

// 저장은 이미 끝난 뒤 화면 상태를 만든다. 그걸 못 만들었다고 실패로 돌려주면
// 사용자가 다시 시도해 같은 내용이 두 번 들어갈 수 있다.
// (레지스트리 YAML 이 손으로 망가진 경우 등 — samwise lint 로 확인해야 한다.)
export function okWithState(extra = {}) {
  try {
    return { ok: true, ...extra, state: getState() };
  } catch (e) {
    return { ok: true, ...extra, state: null, warn: e.message };
  }
}

// rev 가 없거나 하나라도 어긋나면 true. 없는 rev 는 불일치로 본다(덮어쓰기보다 거절이 낫다).
function isStale(rev, keys) {
  if (!rev) return true;
  const now = currentRev();
  return keys.some((k) => rev[k] !== now[k]);
}

export function patchItem(bucket, slug, patch, rev) {
  if (!BUCKETS.includes(bucket)) {
    return { ok: false, status: 400, errors: [`bucket:${bucket}`] };
  }
  const unknown = Object.keys(patch || {}).filter((k) => !PATCHABLE.includes(k));
  if (unknown.length) {
    return { ok: false, status: 400, errors: unknown.map((k) => `unknown-field:${k}`) };
  }
  // 검사·읽기·쓰기를 한 잠금 안에서 한다. 밖에서 검사하면 그 사이 터미널이 쓴 내용을
  // 통째로 덮어쓴다(읽어 둔 배열로 파일 전체를 다시 쓰기 때문).
  const res = withLock(registryPath(bucket), () => {
    if (isStale(rev, [bucket])) return { ok: false, status: 409, errors: ['stale-rev'] };

    const items = readRegistry(bucket);
    const idx = items.findIndex((i) => i.slug === slug);
    if (idx === -1) return { ok: false, status: 404, errors: ['not-found'] };

    const next = { ...items[idx], ...patch };
    const errors = validateItem(next);
    if (errors.length) return { ok: false, status: 400, errors };

    const updated = [...items];
    updated[idx] = next;
    writeRegistry(bucket, updated);
    return { ok: true };
  });

  if (!res.ok) return res;
  return okWithState();
}

// 드로어의 "추가 작업 → 대기 올리기". 완료 항목 결과를 이어받는 재큐 창구다.
// queued 설정과 done 복귀는 patchItem 처럼 한 잠금 안에서 한다.
export function queueItem(bucket, slug, kind, note, rev) {
  if (!BUCKETS.includes(bucket)) {
    return { ok: false, status: 400, errors: [`bucket:${bucket}`] };
  }
  if (!QUEUED.includes(kind)) {
    return { ok: false, status: 400, errors: [`queued:${kind}`] };
  }
  // 워커가 지금 붙잡고 있는 항목이면 거절 — 워커는 절차 마지막에 큐 표시를 무조건 지우므로
  // (item queue --set none) 방금 세운 표시·지시가 "완료" 로 조용히 삼켜진다. 끝난 뒤 올리게 한다.
  if (readDrain().some((r) => r.bucket === bucket && r.slug === slug && r.status === 'running')) {
    return { ok: false, status: 409, errors: ['item-running'] };
  }

  const res = withLock(registryPath(bucket), () => {
    if (isStale(rev, [bucket])) return { ok: false, status: 409, errors: ['stale-rev'] };

    const items = readRegistry(bucket);
    const idx = items.findIndex((i) => i.slug === slug);
    if (idx === -1) return { ok: false, status: 404, errors: ['not-found'] };

    const next = { ...items[idx], queued: kind };
    // 후속 작업이 걸린 항목은 더 이상 완료가 아니다 — 드레인은 done 을 집지 않으므로(beginDrain)
    // 여기서 되돌려 놓지 않으면 큐 표시만 붙고 영영 처리되지 않는다.
    if (next.status === 'done') next.status = 'open';
    const errors = validateItem(next);
    if (errors.length) return { ok: false, status: 400, errors };

    const updated = [...items];
    updated[idx] = next;
    writeRegistry(bucket, updated);
    return { ok: true, title: next.title };
  });
  if (!res.ok) return res;

  // 지시 텍스트는 세부 파일에 이력으로 쌓는다 — 조사/프로토타입 절차가 이 파일을 읽고 시작하므로
  // 별도 전달 경로 없이 다음 라운드에 반영된다. 큐 표시는 이미 됐으니 여기 실패는 ok 로 접되 알린다.
  const text = String(note ?? '').trim();
  let noted = false;
  if (text) {
    try {
      const p = ensureDetail(bucket, slug, res.title);
      fs.appendFileSync(p, `\n## 추가 요청 (${localToday()})\n${text}\n`, 'utf8');
      noted = true;
    } catch {
      // noted: false 로 내려간다 — 화면이 "지시 저장 실패" 를 알린다.
    }
  }
  return okWithState({ noted });
}

export function createItem(fields = {}, opts = {}, rev) {
  const bucket = fields.bucket || 'personal';
  if (!BUCKETS.includes(bucket)) {
    return { ok: false, status: 400, errors: [`bucket:${bucket}`] };
  }
  const fromInbox = opts.fromInbox;

  // 승격은 "항목 추가 + inbox 줄 제거" 가 한 몸이어야 한다.
  // triage 검사부터 줄 제거까지 inbox 잠금을 계속 쥔다 — 안 그러면 그 사이
  // `triage begin` 이 inbox 를 스냅샷으로 옮겨 가서, 항목은 생겼는데 줄은 그대로 남아
  // 다음 triage 가 같은 캡처를 또 등록한다.
  // 잠금 순서는 언제나 inbox → registry 다(반대로 잡는 곳이 없어야 교착이 없다).
  const run = () => {
    if (fromInbox && triageActive()) return { triage: true };

    const added = withLock(registryPath(bucket), () => {
      if (isStale(rev, fromInbox ? [bucket, 'inbox'] : [bucket])) return { stale: true };
      // 슬러그 채번(읽기)과 저장(쓰기)이 한 잠금 안에 있어야 한다 —
      // 그 사이 다른 쪽이 항목을 추가하면 같은 슬러그가 두 번 나온다.
      return runItemAdd({ ...pick(fields, CREATABLE), bucket });
    });

    if (added.stale || added.code !== 0) return added;
    return { ...added, inboxLineRemoved: fromInbox ? removeInboxLine(fromInbox) : false };
  };

  const res = fromInbox ? withLock(inboxPath(), run) : run();

  if (res.triage) return { ok: false, status: 409, errors: ['triage-active'] };
  if (res.stale) return { ok: false, status: 409, errors: ['stale-rev'] };
  if (res.code !== 0) return { ok: false, status: 400, errors: res.errors };

  // 줄이 이미 사라졌어도 항목 추가는 이미 성공했다 — 실패로 뒤집지 않고 결과만 알린다.
  return okWithState({ slug: res.slug, inboxLineRemoved: res.inboxLineRemoved });
}

// 승격과 마찬가지로 줄을 빼는 동작이라 triage 스냅샷과 부딪힌다.
export function deleteInboxLine(raw, rev) {
  const line = String(raw ?? '');
  if (!line) return { ok: false, status: 400, errors: ['empty'] };
  if (triageActive()) return { ok: false, status: 409, errors: ['triage-active'] };

  const res = withLock(inboxPath(), () => {
    if (isStale(rev, ['inbox'])) return { ok: false, status: 409, errors: ['stale-rev'] };
    if (!removeInboxLine(line)) return { ok: false, status: 404, errors: ['inbox-line-gone'] };
    return { ok: true };
  });

  if (!res.ok) return res;
  return okWithState();
}

export function appendToInbox(text) {
  const t = String(text ?? '').trim();
  if (!t) return { ok: false, status: 400, errors: ['empty'] };
  appendInbox(t);
  return okWithState();
}
