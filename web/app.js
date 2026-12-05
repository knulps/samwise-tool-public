// web/app.js
const $ = (sel) => document.querySelector(sel);

let state = null;
let bucketFilter = 'all';
// 시야 — 주소로 정한다. 새로고침·북마크·창 분리가 그대로 되게 하려는 것이다.
let view = location.pathname === '/board' ? 'board' : 'sessions';
let selected = null;   // { bucket, slug }
let promoting = null;  // inbox 원문 줄
let projects = null;   // 드롭다운용 폴더 목록. 한 번만 받아온다.

const ERROR_TEXT = {
  'stale-rev': '터미널에서 파일이 바뀌었습니다 — 새로고침한 뒤 다시 하세요.',
  'triage-active': 'triage 진행 중입니다 — 터미널에서 끝낸 뒤 다시 하세요.',
  'not-found': '항목을 찾을 수 없습니다.',
  'inbox-line-gone': '이미 지워진 캡처입니다 — 새로고침하세요.',
  'session-not-found': '그 세션이 이미 닫혔습니다 — 새로고침하세요.',
  'bad-session-cwd': '그 세션이 일하던 폴더 이름에 쓸 수 없는 글자(세미콜론·큰따옴표·줄바꿈)가 있어 창을 띄우지 않았습니다.',
  'no-title': '아직 제목이 정해지지 않은 세션이라 자리를 찾을 수 없습니다.',
  'too-long': '제목이 너무 깁니다 (120자까지).',
  'bad-host': '이 주소로는 받지 않습니다 — http://127.0.0.1 로 여세요.',
  'bad-origin': '다른 사이트에서 온 요청이라 막았습니다.',
  'bad-content-type': '요청 형식이 잘못됐습니다.',
  'empty-session-id': '세션을 지정하지 않았습니다.',
  'bucket-required': '버킷을 골라야 등록됩니다 — 회사 일이면 work, 개인이면 personal.',
  ambiguous: '같은 내용이 여러 곳에 보여 어느 자리인지 가릴 수 없습니다. 엉뚱한 세션을 앞으로 내지 않으려고 멈췄습니다.',
  'window-not-found':
    '그 세션의 자리를 못 찾았습니다. 화면에 제목이 안 남아 있으면(기록을 지웠거나 오래 놀려둔 경우) 밖에서 가려낼 수 없습니다.',
  'focus-blocked':
    '자리는 찾았는데 Windows 가 창 전환을 막았습니다. 작업 표시줄에서 깜빡이는 터미널을 눌러 주세요.',
  empty: '내용이 비어 있습니다.',
  'drain-running': '드레인이 이미 돌고 있습니다 — 끝나면 다시 시도하세요.',
  'queue-empty': '처리할 큐가 없습니다 — 새로고침하세요.',
  'item-running': '이 항목은 지금 처리 중입니다 — 끝난 뒤 다시 올리세요.',
};

// 검증 오류는 "missing:title" 같은 꼴로 온다. 필드 이름만 우리말로 바꿔 준다.
const FIELD_NAME = {
  title: '제목', status: '상태', priority: '우선순위', due: '기한',
  tags: '태그', project: '작업 폴더', type: '종류', bucket: '버킷', queued: '대기 종류',
};

// 알림 실패 배너를 저절로 걷는 예약. 배너를 새로 띄우거나 지울 때마다 취소한다 —
// 예약의 주인이 바뀌면 그 예약은 더 이상 유효하지 않다.
let focusFailTimer = null;
function cancelFocusFailTimer() {
  clearTimeout(focusFailTimer);
  focusFailTimer = null;
}

function errorText(code) {
  if (ERROR_TEXT[code]) return ERROR_TEXT[code];
  const lockJam = /^lock-timeout:(.+)$/.exec(code);
  if (lockJam) {
    return `잠금이 풀리지 않습니다. 이 파일을 지운 뒤 다시 하세요 — ${lockJam[1]}`;
  }
  const m = /^(missing|unknown-field):(.+)$/.exec(code);
  if (m) {
    const name = FIELD_NAME[m[2]] || m[2];
    return m[1] === 'missing' ? `${name}을(를) 비울 수 없습니다.` : `${name}은(는) 여기서 고칠 수 없습니다.`;
  }
  const v = /^([a-z]+):/.exec(code);
  if (v && FIELD_NAME[v[1]]) return `${FIELD_NAME[v[1]]} 값이 올바르지 않습니다.`;
  return code;
}

function showError(errors) {
  // 알림 실패 배너에 걸어 둔 자동 걷기 예약을 여기서 취소한다. 안 그러면 그 예약이
  // 나중에 깨어나 **남이 띄운** 오류(저장 실패 등)까지 지운다 — 사람이 못 본 채로 사라진다.
  cancelFocusFailTimer();
  const el = $('#error');
  el.textContent = (errors || ['알 수 없는 오류']).map(errorText).join(' / ');
  el.hidden = false;
}
function clearError() {
  cancelFocusFailTimer();
  const el = $('#error');
  el.hidden = true;
  el.textContent = '';
}

async function api(method, url, body) {
  let data;
  try {
    const res = await fetch(url, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    data = await res.json();
  } catch {
    showError(['서버에 연결하지 못했습니다']);
    return null;
  }
  if (!data.ok) {
    showError(data.errors);
    return null;
  }
  clearError();
  return data;
}

// 오류 배너를 띄우지 않고 결과만 돌려준다 — 부르는 쪽이 직접 판단할 때 쓴다.
async function apiQuiet(method, url, body) {
  try {
    const res = await fetch(url, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    return await res.json();
  } catch {
    return null;
  }
}

function apply(data) {
  if (!data) return;
  if (!data.state) {
    // 저장은 됐는데 화면 상태를 못 만든 경우(레지스트리 파일이 깨짐 등).
    // 다시 시도하게 두면 같은 내용이 두 번 들어가므로, 알리기만 하고 화면은 그대로 둔다.
    // 여기서 안 지우면 다음 render 때 "방금 저장한 칸" 목록이 남아,
    // 안내를 보고 다시 쳐 넣은 내용까지 되돌리지 못하고 버린다.
    justSaved = null;
    showError([`저장은 됐지만 화면을 갱신하지 못했습니다 — samwise lint 로 확인하세요. (${data.warn || ''})`]);
    return;
  }
  state = data.state;
  // 밀어 뒀던 옛 상태를 반드시 버린다. 안 그러면 저장 뒤 포커스가 빠질 때
  // 그 옛 스냅샷이 적용돼 방금 저장한 값이 사라진 것처럼 보이고, 보류 배너도 안 꺼진다.
  pendingState = null;
  showStale(false);
  render();
}

async function load() {
  apply(await api('GET', '/api/state'));
}

// ── 자동 갱신 ──────────────────────────────────────────────
// 5초마다 확인하되, 달라진 게 없으면 다시 그리지 않는다.
// 폼에 커서가 있으면 쓰던 내용이 날아가므로 미뤘다가 커서가 빠질 때 반영한다.
const POLL_MS = 5000;
let pendingState = null;

function signature(s) {
  return JSON.stringify([
    s.rev,
    // 날짜가 바뀌면 기한 칸이 달라진다. 파일이 그대로여도 다시 그려야 한다.
    s.today,
    s.triageActive,
    // 러너 시작·종료는 registry(rev) 밖의 일이다 — 여기 없으면 버튼·진행 표시가 안 따라온다.
    s.drainRunner,
    s.inbox,
    // 따로 보관된 캡처는 inbox.md 를 안 건드리므로 rev 로는 안 잡힌다.
    // 여기 없으면 배너가 안 뜨거나, 파일을 지운 뒤에도 계속 남는다.
    (s.overflow || []).length,
    // 5h·7d 는 registry(rev) 밖에서 statusline 이 바꾼다 — 여기 없으면 현황판이 열었을 때 값에 굳는다.
    // 단 **그리는 데 쓰는 값만** 넣는다. rate.at 은 statusline 이 돌 때마다(활성 세션이면 초 단위)
    // 바뀌므로 통째로 넣으면 서명이 늘 달라져, 던져넣기 칸에 커서만 둬도 "갱신을 미뤘습니다" 배너가
    // 상시 뜬다. 그 배너는 "지금 화면이 멈춰 있다" 는 신호인데 늘 켜지면 신호가 아니게 된다.
    // at 은 낡았을 때만 화면에 나오므로(renderHud) 그때만 서명에 싣는다.
    s.rate && [s.rate.five, s.rate.seven, s.rate.stale, s.rate.stale ? s.rate.at : 0],
    // ctx·고정·마지막 입력도 마찬가지다. 특히 ctx 는 **조용한 세션일수록** 문제가 된다 —
    // 멈춘 세션은 status·updatedAt 이 그대로라, 낡아서 null 이 되어도 서명이 같아 화면이 옛 %를 계속 보여준다.
    s.sessions.map((x) => [
      x.sessionId, x.status, x.pendingTool, x.updatedAt, x.title,
      x.pinned, x.ctxPct, x.lastPrompt,
      // 도구가 그대로여도 묻는 것은 바뀐다(답하자마자 다음 질문). 여기 없으면 알림이 앞 물음에 굳는다.
      x.askQuestion,
    ]),
    s.items.map((i) => [
      i.bucket, i.slug, i.lastWorkedAt, i.session && i.session.sessionId,
      // 드레인 진행·완료 표식은 registry(rev) 밖에서 바뀐다 — 여기 없으면 화면이 안 따라온다.
      i.queued, i.drainStatus, i.drainNote, i.researched, i.prototyped, i.applied,
      // 표식이 그대로인 세부 파일 변화(이미 반영된 항목에 두 번째 `## 반영` 등)는
      // 위 플래그로도 rev 로도 안 잡힌다 — 이 값이 없으면 서랍이 옛 본문에 굳는다.
      i.detailRev,
    ]),
  ]);
}

// 커서가 폼에 있는지만 보면 부족하다. 고치다가 빈 곳을 눌러 포커스가 빠지면
// 5초 뒤 갱신이 폼을 다시 그려 입력한 내용이 조용히 사라진다.
// 그래서 "고친 흔적(dirty)" 도 함께 본다.
let formDirty = false;

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el && el.closest && el.closest('#panel')) formDirty = true; // 승격 폼도 이제 패널 안이다
});

function editing() {
  // 고친 흔적이 있으면 창을 떠났어도 덮지 않는다 — 그게 이 관문의 본뜻이다.
  if (formDirty) return true;
  // 커서가 폼에 있는지는 **그 창을 보고 있을 때만** 따진다.
  // activeElement 는 창이 비활성이어도 마지막에 눌린 요소를 그대로 붙들고 있어서,
  // 던져넣기 칸을 한 번 누른 뒤 다른 창으로 넘어가면 보드가 영영 "고치는 중" 이 된다.
  // 그러면 갱신이 계속 미뤄지고, 알림을 띄우는 noteSessionPhases 가 render 안에 있어
  // **알림이 통째로 멈춘다**(고친 것도 없는데). 실제로 그렇게 놓쳤다.
  if (!document.hasFocus()) return false;
  const el = document.activeElement;
  if (!el || !el.closest) return false;
  return Boolean(el.closest('#panel') || el.closest('#capture'));
}

function applyPending() {
  if (!pendingState) return;
  if (editing()) {
    // 고치던 게 있으면 덮지 않는다. 대신 밀린 내용이 있다는 것을 알린다 —
    // 아무 표시 없이 멈춰 있으면 화면이 최신인 줄 알게 된다.
    showStale(true);
    return;
  }
  state = pendingState;
  pendingState = null;
  showStale(false);
  render();
}

function showStale(on) {
  const el = $('#stale-banner');
  if (el) el.hidden = !on;
}

async function poll() {
  let data;
  try {
    const res = await fetch('/api/state');
    data = await res.json();
  } catch {
    return; // 잠깐 끊긴 것뿐일 수 있다 — 조용히 넘어가고 다음 번에 다시 본다
  }
  if (!data.ok || !state) return;
  if (signature(data.state) === signature(state)) return;
  if (editing()) {
    pendingState = data.state;
    showStale(true);
    return;
  }
  state = data.state;
  pendingState = null;
  showStale(false);
  render();
}

document.addEventListener('focusout', () => setTimeout(applyPending, 0));

// 서랍 닫기 — 어두운 배경 클릭과 Esc. (X 버튼은 drawerHead 가 단다)
document.addEventListener('click', (e) => {
  if (e.target && e.target.id === 'backdrop') closePanel();
});
document.addEventListener('keydown', (e) => {
  // isComposing: 한글 조합 취소용 Esc(Firefox 는 key 가 그대로 'Escape')로 서랍이 닫히면 안 된다
  if (e.key === 'Escape' && !e.isComposing && (promoting || selected || helpOpen)) closePanel();
});

function visible(list) {
  return bucketFilter === 'all' ? list : list.filter((i) => i.bucket === bucketFilter);
}

// 인라인 SVG — 외부 파일이나 아이콘 글꼴을 끌어오지 않는다(의존성 0 유지).
// 색은 currentColor 라 버튼 글자색을 그대로 따라간다.
const ICONS = {
  trash:
    '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/>' +
    '<path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/>',
  copy:
    '<rect x="8" y="8" width="14" height="14" rx="2"/>' +
    '<path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"/>',
  front:
    '<rect x="8" y="8" width="8" height="8" rx="2"/>' +
    '<path d="M4 10a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2"/>' +
    '<path d="M14 20a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2"/>',
  // 압정. ★ 을 쓰면 옆의 ctx 링을 꾸미는 표식처럼 읽혀서 바꿨다.
  pin:
    '<path d="M12 17v5"/>' +
    '<path d="M9 10.8V4h6v6.8l2.6 3.2a1 1 0 0 1-.8 1.6H7.2a1 1 0 0 1-.8-1.6z"/>',
};

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'ico');
  svg.innerHTML = ICONS[name] || '';
  return svg;
}

function ago(ms) {
  if (!ms) return null;
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}시간 전`;
  return `${Math.floor(h / 24)}일 전`;
}

// 세 단계 — 질문이 떠 있으면 작업 중/멈춤보다 그것부터 알려야 한다.
function sessionPhase(s) {
  if (s.awaitingUser) return 'ask';
  return s.status === 'busy' ? 'busy' : 'idle';
}

// 폴더 맥락 한 줄 — 카드 "상태"가 아니라 "주변 정보" 자리(하단 메타)에 놓는다.
// 세션은 폴더 단위 신호라 상단 배지로 두면 "이 항목을 작업 중"으로 오해된다.
function folderContext(i) {
  const phase = i.session && sessionPhase(i.session);
  if (phase === 'ask') return { text: '⌂ 세션 답변 대기', cls: 'ask', title: '이 항목의 작업 폴더에서 세션이 질문을 띄우고 답을 기다립니다' };
  if (phase === 'busy') return { text: '⌂ 세션 작업 중', cls: '', title: '이 항목의 작업 폴더에서 세션이 돌고 있습니다 — 이 항목을 작업 중이라는 뜻은 아닙니다' };
  // 활동 없는 세션의 존재("세션 열림")는 항목 관점에서 정보가 아니다 — 시간 정보가 낫다.
  if (i.lastWorkedAt) return { text: `⌂ ${ago(i.lastWorkedAt)} 작업`, cls: '', at: i.lastWorkedAt, prefix: '⌂ ', suffix: ' 작업', title: '이 항목의 작업 폴더에서 마지막으로 작업한 때' };
  return null;
}

// 에스컬레이션 진행 배지 — 세션 배지와 별개의 축(그 항목의 조사·프로토타입이 어디까지 갔나).
// 지금 벌어지는 일(처리 중·실패)이 대기·완료 표식보다 먼저다.
const KIND_LABEL = { research: '조사', prototype: '프로토타입' };

function makeEscBadge(i) {
  const el = document.createElement('span');
  el.className = 'badge';
  if (i.drainStatus === 'running') {
    el.classList.add('esc-run');
    el.textContent = '⟳ 처리 중';
    el.title = '자리 비움 드레인이 지금 이 항목을 처리하고 있습니다';
  } else if (i.drainStatus === 'failed') {
    el.classList.add('esc-fail');
    el.textContent = '⚠ 처리 실패';
    el.title = `실패 사유: ${i.drainNote || '원인 미상'} — 다음 창구에서 다시 시도합니다`;
  } else if (i.queued) {
    el.classList.add('esc-wait');
    el.textContent = `${KIND_LABEL[i.queued] || i.queued} 대기`;
    el.title = '여유 창구(퇴근/work)에서 처리됩니다';
  } else if (i.applied) {
    el.classList.add('esc-done');
    el.textContent = '✓ 반영됨';
    el.title = '이 결과를 실제 프로젝트에 옮긴 기록이 있습니다 — 카드를 눌러 확인하세요';
  } else if (i.prototyped) {
    el.classList.add('esc-done');
    el.textContent = '✓ 프로토타입됨';
    el.title = '세부 파일에 프로토타입 기록이 있습니다 — 카드를 눌러 확인하세요';
  } else if (i.researched) {
    el.classList.add('esc-done');
    el.textContent = '✓ 조사됨';
    el.title = '세부 파일에 조사 결과가 있습니다 — 카드를 눌러 확인하세요';
  }
  return el;
}

function makeCard(i) {
  const el = document.createElement('div');
  el.className = 'card';
  if (selected && selected.bucket === i.bucket && selected.slug === i.slug) el.classList.add('sel');
  // 링은 항목 단위 진실만 — 드레인이 "이 항목을" 처리 중일 때(무채색).
  // 세션 busy 링은 폴더 단위 신호라 뺐다(항목을 작업 중인 것처럼 읽힘). 세션 링은 세션 목록에만.
  if (i.drainStatus === 'running') el.classList.add('running');

  const row = document.createElement('div');
  row.className = 'row';
  const pr = document.createElement('span');
  pr.className = `pr pr-${i.priority || 'none'}`;
  pr.textContent = i.priority || '--';
  const bk = document.createElement('span');
  bk.className = 'bk';
  bk.textContent = i.bucket;
  row.append(pr, bk, makeEscBadge(i)); // 상단 배지는 항목 자신의 상태(에스컬레이션)만

  const title = document.createElement('div');
  title.className = 'title';
  title.textContent = i.title;

  const meta = document.createElement('div');
  meta.className = 'meta';
  const bits = [];
  if (i.due) bits.push(`~${i.due}`);
  // 손으로 고친 YAML 이 tags 를 문자열로 만들 수 있다 — 여기서 터지면 보드가 통째로 빈다.
  const tags = Array.isArray(i.tags) ? i.tags : [];
  if (tags.length) bits.push(tags.map((t) => `#${t}`).join(' '));
  meta.textContent = bits.join('   ');

  el.append(row, title, meta);

  const ctx = folderContext(i);
  if (ctx) {
    const line = document.createElement('div');
    line.className = `ctx ${ctx.cls}`.trim();
    line.textContent = ctx.text;
    // 시간이 든 줄일 때만 ticker 가 고쳐 쓴다(세션 배지 줄은 시간과 무관하다).
    if (ctx.at) {
      line.dataset.ago = String(ctx.at);
      line.dataset.agoSuffix = ctx.suffix;
      line.dataset.agoPrefix = ctx.prefix;
    }
    line.title = ctx.title;
    el.appendChild(line);
  }
  el.onclick = () => {
    // 같은 카드 재클릭은 전환이 아니다 — grab/restore 가 입력을 지키므로 관문 불필요.
    const same = !promoting && selected && selected.bucket === i.bucket && selected.slug === i.slug;
    if (!same && !confirmLeave()) return;
    selected = { bucket: i.bucket, slug: i.slug };
    promoting = null;
    render();
  };
  return el;
}

function makeColumn(key, label, items) {
  const col = document.createElement('div');
  col.className = `col ${key}`;
  const h = document.createElement('h3');
  h.textContent = `${label} (${items.length})`;
  col.appendChild(h);
  if (!items.length) {
    const none = document.createElement('div');
    none.className = 'none';
    none.textContent = '없음';
    col.appendChild(none);
  }
  items.forEach((i) => col.appendChild(makeCard(i)));
  return col;
}

// 도구(Claude)가 스스로 등록한 유지보수 항목은 보드 칼럼에서 뺀다 —
// 사용자의 아이디어·플랜과 같은 무게로 보일 이유가 없다. 아래 접힌 구획이 받는다.
const isToolItem = (i) => i.origin === 'assistant';

function renderBoard() {
  const board = $('#board');
  board.innerHTML = '';
  const s = state.sections;
  const mine = (list) => visible(list).filter((i) => !isToolItem(i));
  board.append(
    makeColumn('overdue', '기한 지남', mine(s.overdue)),
    makeColumn('duesoon', '곧 기한', mine(s.dueSoon)),
    makeColumn('focus', '오늘 우선', mine(s.focus)),
    makeColumn('stale', '2주+ 방치', mine(s.stale)),
    makeColumn('rest', '그 밖', mine(s.rest || []))
  );
}

// 접힌 도구 항목 구획 — 평소엔 개수 한 줄, 펼치면 같은 카드로 보인다.
let toolsOpen = localStorage.getItem('samwise-tools-open') === '1';

function renderTools() {
  const items = visible(state.items).filter((i) => isToolItem(i) && i.status !== 'done');
  const area = $('#tool-area');
  area.hidden = items.length === 0;
  if (!items.length) return;
  // 접혀 있어도 급한 것이 숨지 않게 — 기한 지남 개수만 머리글에 흘린다.
  const overdue = visible(state.sections.overdue).filter(isToolItem).length;
  const btn = $('#tool-toggle');
  btn.textContent = `${toolsOpen ? '▾' : '▸'} 도구 항목 (${items.length})${overdue ? ` · 기한 지남 ${overdue}` : ''}`;
  btn.onclick = () => {
    toolsOpen = !toolsOpen;
    localStorage.setItem('samwise-tools-open', toolsOpen ? '1' : '0');
    render();
  };
  const list = $('#tool-list');
  list.hidden = !toolsOpen;
  list.innerHTML = '';
  if (toolsOpen) items.forEach((i) => list.appendChild(makeCard(i)));
}

// ── 완료 보관함 — 접힌 구획. 실수 완료를 되살리는 경로이자 완료 이력. ──────────
let doneOpen = localStorage.getItem('samwise-done-open') === '1';

function renderDone() {
  const items = visible(state.items).filter((i) => i.status === 'done');
  $('#done-area').hidden = items.length === 0;
  if (!items.length) return;
  const btn = $('#done-toggle');
  btn.textContent = `${doneOpen ? '▾' : '▸'} 완료 (${items.length})`;
  btn.onclick = () => {
    doneOpen = !doneOpen;
    localStorage.setItem('samwise-done-open', doneOpen ? '1' : '0');
    render();
  };
  const list = $('#done-list');
  list.hidden = !doneOpen;
  list.innerHTML = '';
  if (!doneOpen) return;
  // slug 채번이 날짜 기반이라 slug 내림차순이 곧 최근 등록순이다 (완료 시각은 기록하지 않는다)
  [...items]
    .sort((a, b) => (a.slug === b.slug ? (a.bucket < b.bucket ? 1 : -1) : a.slug < b.slug ? 1 : -1))
    .forEach((i) => {
      const el = makeCard(i);
      const acts = document.createElement('div');
      acts.className = 'acts';
      const revive = document.createElement('button');
      revive.textContent = '되살리기';
      revive.title = 'open 으로 되돌려 보드로 복귀시킵니다';
      revive.onclick = async (ev) => {
        ev.stopPropagation(); // 카드 클릭(서랍 열기)까지 같이 타지 않게
        revive.disabled = true;
        await save(i, { status: 'open' });
        revive.disabled = false; // 성공이면 카드가 이미 교체됐고, 거절이면 다시 누를 수 있어야 한다
      };
      acts.appendChild(revive);
      el.appendChild(acts);
      list.appendChild(el);
    });
}

// 시작 직후에는 러너가 기록 파일을 쓰기 전이라 상태에 아직 "안 돎" 으로 잡힌다 —
// 그 틈에 버튼이 되살아나 두 번 눌리지 않게, 잠깐은 시작한 것으로 친다.
let drainStartedAt = 0;
let drainBtnTimer = null;

function renderDrainBtn() {
  const btn = $('#drain-btn');
  const starting = Date.now() - drainStartedAt < 15000;
  if (state.drainRunner || starting) {
    btn.disabled = true;
    btn.textContent = '드레인 진행 중…';
    // 갱신은 signature 변화로만 온다 — 드레인이 15초 안에 다 끝나 더 바뀔 것이 없으면
    // 이 창이 닫혀도 다시 그릴 계기가 없어 버튼이 잠긴 채 굳는다. 만료 시점에 한 번 되그린다.
    if (starting && !state.drainRunner) {
      clearTimeout(drainBtnTimer);
      drainBtnTimer = setTimeout(() => {
        drainStartedAt = 0;
        // 입력 중 재렌더는 포커스와 조합 중인 한글을 깨뜨린다(다른 갱신 경로가 전부 editing()
        // 을 지키는 이유와 같다) — 그때는 건너뛰고 다음 자연 렌더가 버튼을 되살리게 둔다.
        if (!editing()) render();
      }, 15000 - (Date.now() - drainStartedAt) + 100);
    }
    return;
  }
  btn.disabled = false;
  btn.textContent = '지금 처리';
  btn.onclick = async () => {
    btn.disabled = true;
    const data = await api('POST', '/api/drain-kickoff', {});
    if (data) {
      drainStartedAt = Date.now();
      apply(data);
      return;
    }
    btn.disabled = false;
  };
}

function renderQueued() {
  // 도구(assistant) 항목은 기계가 실제로 붙잡고 있을 때(처리 중/실패)만 여기 보인다 —
  // 그냥 대기 중이면 접힌 도구 구획에만 있어야 "눈에 덜 띄게" 가 지켜진다.
  const items = visible(state.sections.queued).filter((i) => !isToolItem(i) || i.drainStatus);
  // 구획(과 그 안의 "지금 처리" 버튼)은 **전체 큐** 기준으로 보인다 — 버킷 필터나 도구 구획에
  // 목록이 다 가려져도, 처리할 큐가 있는 한 시작 버튼까지 같이 숨으면 안 된다.
  $('#queued-area').hidden = state.sections.queued.length === 0;
  renderDrainBtn();
  const ul = $('#queued-list');
  ul.innerHTML = '';
  if (!items.length && state.sections.queued.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = `지금 필터·도구 구획에 가려진 대기 ${state.sections.queued.length}건 — "지금 처리" 는 전체 큐를 처리합니다`;
    ul.appendChild(li);
  }
  // 실행 중인 항목은 영역을 옮기지 않고 이 목록 맨 위로만 올린다 —
  // 영역 사이를 오가면 5초 갱신마다 화면이 널뛴다. 상태가 같으면 원래 순서 유지.
  const rank = (i) => (i.drainStatus === 'running' ? 0 : i.drainStatus === 'failed' ? 1 : 2);
  items
    .map((i, idx) => ({ i, idx }))
    // 원래 인덱스를 승부수로 — sort 안정성이 엔진마다 다른 데에 기대지 않는다.
    .sort((a, b) => rank(a.i) - rank(b.i) || a.idx - b.idx)
    .forEach(({ i }) => {
    const li = document.createElement('li');
    li.className = 'qcard';
    if (i.drainStatus === 'running') li.classList.add('running');
    if (i.drainStatus === 'failed') li.classList.add('failed');

    const head = document.createElement('div');
    head.className = 'qhead';
    const kind = document.createElement('span');
    kind.className = 'qkind';
    kind.textContent = KIND_LABEL[i.queued] || i.queued;
    head.appendChild(kind);
    if (i.drainStatus === 'running') {
      const st = document.createElement('span');
      st.className = 'qstate';
      st.textContent = '처리 중';
      head.appendChild(st);
    } else if (i.drainStatus === 'failed') {
      const st = document.createElement('span');
      st.className = 'qstate fail';
      st.textContent = `실패 — ${i.drainNote || '원인 미상'}`;
      st.title = '다음 창구(퇴근/work)에서 다시 시도합니다';
      head.appendChild(st);
    }
    const bk = document.createElement('span');
    bk.className = 'bk';
    bk.textContent = i.bucket;
    head.appendChild(bk);

    const ttl = document.createElement('div');
    ttl.className = 'qtitle';
    ttl.textContent = i.title;

    li.append(head, ttl);
    li.onclick = () => {
      const same = !promoting && selected && selected.bucket === i.bucket && selected.slug === i.slug;
      if (!same && !confirmLeave()) return;
      selected = { bucket: i.bucket, slug: i.slug };
      promoting = null;
      render();
    };
    ul.appendChild(li);
  });
}

// ctx·5h·7d 는 statusline 이 알려 준다. 색 기준은 statusline 과 같게 맞춘다(50%/70%).
function rateLevel(p) {
  return p >= 70 ? 'hot' : p >= 50 ? 'warn' : '';
}

function untilText(resetsAt) {
  if (!resetsAt) return '';
  const left = resetsAt * 1000 - Date.now();
  if (left <= 0) return '곧 초기화';
  const m = Math.floor(left / 60000);
  if (m < 60) return `${m}분 뒤 초기화`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}시간 ${m % 60}분 뒤 초기화`;
  return `${Math.floor(h / 24)}일 ${h % 24}시간 뒤 초기화`;
}

function renderHud() {
  // 서버가 죽으면 state 가 null 로 온다 — 현황판 하나 때문에 화면 전체가 멈추면 안 된다.
  const rate = state && state.rate;
  const box = $('#gauges');
  box.innerHTML = '';
  // 훅을 안 붙였으면 값이 아예 없다. 빈 게이지를 보이느니 자리를 통째로 감춘다.
  box.hidden = !rate;
  if (rate) {
    [['5h', rate.five], ['7d', rate.seven]].forEach(([key, r]) => {
      if (!r || r.pct == null) return;
      const g = document.createElement('div');
      g.className = `gauge ${rateLevel(r.pct)}`;

      const lab = document.createElement('div');
      lab.className = 'lab';
      const k = document.createElement('span');
      k.className = 'k';
      k.textContent = key;
      const v = document.createElement('span');
      v.className = 'v';
      v.textContent = `${r.pct}%`;
      const rs = document.createElement('span');
      rs.className = 'r';
      // 값이 낡았으면 그렇다고 알린다 — statusline 은 그 세션이 화면을 다시 그릴 때만 돈다.
      rs.textContent = rate.stale ? `${ago(rate.at)} 값` : untilText(r.resetsAt);
      // 둘 다 시간만 흘러도 바뀐다 — ticker 가 제자리에서 고쳐 쓴다.
      if (rate.stale) {
        rs.dataset.ago = String(rate.at);
        rs.dataset.agoSuffix = ' 값';
      } else if (r.resetsAt) {
        rs.dataset.until = String(r.resetsAt);
      }
      lab.append(k, v, rs);

      const tr = document.createElement('div');
      tr.className = 'track';
      const fi = document.createElement('div');
      fi.className = 'fill';
      fi.style.width = `${Math.min(100, r.pct)}%`;
      tr.appendChild(fi);

      g.append(lab, tr);
      g.title = key === '5h' ? '5시간 사용 한도' : '7일 사용 한도';
      box.appendChild(g);
    });
  }

  const list = (state && state.sessions) || [];
  const c = { ask: 0, busy: 0, idle: 0 };
  list.forEach((s) => c[sessionPhase(s)]++);
  const cb = $('#session-counts');
  cb.innerHTML = '';
  [['ask', '답변 대기'], ['busy', '작업 중'], ['idle', '멈춤']].forEach(([p, label]) => {
    const d = document.createElement('div');
    d.className = `cnt ${p}`;
    const b = document.createElement('b');
    b.textContent = c[p];
    const sp = document.createElement('span');
    sp.textContent = label;
    d.append(b, sp);
    cb.appendChild(d);
  });
}

function sessionCard(s) {
  const phase = sessionPhase(s);
  const li = document.createElement('li');
  li.className = `scard ${phase}${s.pinned ? ' pinned' : ''}`;

  // 고정 — 기계가 못 정하는 중요도를 사람이 찍는다.
  const pin = document.createElement('button');
  pin.className = 'pin';
  pin.appendChild(icon('pin'));
  pin.title = s.pinned ? '고정을 풉니다' : '중요한 것으로 고정해 맨 위에 둡니다';
  pin.setAttribute('aria-label', s.pinned ? '고정 풀기' : '고정하기');
  pin.onclick = async () => {
    pin.disabled = true;
    try {
      apply(await api('POST', '/api/session-pin', { sessionId: s.sessionId, pinned: !s.pinned }));
    } finally {
      // 실패하면 apply 가 다시 안 그린다 — 여기서 풀지 않으면 별이 영영 눌린 채로 굳는다
      // (세션이 방금 닫혀 404 가 나는 경우가 실제로 있다). 창 앞으로·사본 열기와 같은 규칙이다.
      pin.disabled = false;
    }
  };

  const head = document.createElement('div');
  head.className = 'head';
  const badge = document.createElement('span');
  badge.className = `badge ${phase}`;
  badge.textContent = phase === 'ask' ? '답변 대기' : phase === 'busy' ? '작업 중' : '멈춤';
  if (phase === 'ask') badge.title = '세션이 질문을 띄우고 답을 기다리고 있습니다';
  const when = document.createElement('span');
  when.className = 'bk';
  when.textContent = ago(s.updatedAt) || '';
  // 시간만 흘러도 바뀌는 글이다 — ticker 가 이 표식을 보고 제자리에서 고쳐 쓴다.
  if (s.updatedAt) when.dataset.ago = String(s.updatedAt);
  when.title = '마지막으로 입력한 때';
  head.append(badge, when);
  // 오른쪽 끝. 값을 못 받았으면 아무것도 안 그린다 — 자리가 비면 그 자체로 "모름" 이다.
  if (s.ctxPct != null) head.appendChild(ctxRing(s.ctxPct, s.ctxAt));

  const ttl = document.createElement('div');
  ttl.className = 'ttl';
  if (s.titleManual) ttl.classList.add('manual');
  ttl.textContent = s.title || '(제목 없음)';
  if (!s.title) ttl.style.color = 'var(--muted)';
  ttl.title = s.titleManual
    ? '직접 정한 제목입니다. 눌러서 고치세요 (비우면 자동 제목으로 돌아갑니다)'
    : '눌러서 제목을 직접 정할 수 있습니다';
  ttl.onclick = async () => {
    const next = prompt('세션 제목 (비우면 자동 제목으로 돌아갑니다)', s.titleManual ? s.title : '');
    if (next === null) return;
    apply(await api('POST', '/api/session-title', { sessionId: s.sessionId, title: next }));
  };

  const cw = document.createElement('div');
  cw.className = 'cw';
  cw.textContent = s.cwd;

  const acts = document.createElement('div');
  acts.className = 'acts';

  const focusBtn = document.createElement('button');
  focusBtn.append(icon('front'), document.createTextNode('창 앞으로'));
  focusBtn.title = '이미 열려 있는 그 터미널 자리를 앞으로 불러옵니다';
  focusBtn.onclick = async () => {
    focusBtn.disabled = true;
    const data = await apiQuiet('POST', '/api/focus-session', { sessionId: s.sessionId });
    focusBtn.disabled = false;

    if (data && data.ok) {
      clearError();
      return;
    }
    const err = data && data.errors && data.errors[0];
    // 가려진 탭은 밖에서 못 고른다. 헛걸음으로 끝내지 말고 바로 대안을 제안한다.
    if (err === 'window-not-found' || err === 'ambiguous' || err === 'no-title') {
      clearError();
      const msg = `${ERROR_TEXT[err]}\n\n대신 사본을 새 창으로 열까요?\n(지금까지의 대화를 가져오되 원래 창과는 따로 갑니다)`;
      if (confirm(msg)) await api('POST', '/api/open-session', { sessionId: s.sessionId });
      return;
    }
    showError(data ? data.errors : ['서버에 연결하지 못했습니다']);
  };

  const forkBtn = document.createElement('button');
  forkBtn.append(icon('copy'), document.createTextNode('사본 열기'));
  forkBtn.title = '지금까지의 대화를 가져와 새 창에서 이어갑니다 (원래 창과 따로 갑니다)';
  forkBtn.onclick = async () => {
    forkBtn.disabled = true;
    await api('POST', '/api/open-session', { sessionId: s.sessionId });
    forkBtn.disabled = false;
  };

  acts.append(focusBtn, forkBtn);

  // 머리줄과 본문을 가르는 옅은 선 — ctx 를 굵은 띠로 긋던 자리를 이것이 대신한다.
  const rule = document.createElement('div');
  rule.className = 'rule';

  li.append(pin, head, rule, ttl, cw);

  // 마지막으로 넣은 말. 카드가 커진 만큼 제목만으로는 자리가 비어서, 남는 자리를 이것으로 채운다.
  if (s.lastPrompt) {
    const prev = document.createElement('div');
    prev.className = 'prev';
    prev.textContent = s.lastPrompt;
    prev.title = '그 세션에 마지막으로 넣은 말';
    li.appendChild(prev);
  }

  li.appendChild(acts);
  return li;
}

// 지금 그려져 있는 카드들. 모양이 그대로면 다시 만들지 않고 값만 고쳐 쓴다.
let sessionShape = null;
const sessionCards = new Map(); // sessionId -> li

// 카드를 다시 만들지 않고 바뀌는 값만 갈아 끼운다. 여기서 다루는 것은 시각과 ctx 둘뿐이고,
// 나머지가 바뀌면 renderSessions 가 모양이 달라진 것으로 보고 통째로 다시 그린다.
// 나이를 함께 밝힌다. ctx 는 시간으로 안 버리므로(멈춘 세션은 문맥이 안 바뀐다) 오래된 값도
// 그대로 뜨는데, 그게 언제 적힌 것인지는 알려 줘야 한다 — 드물게 죽은 세션이 산 것처럼
// 보이는 경우(PID 재사용)에 그 값만 유독 늙어 보여서 눈에 걸린다.
const CTX_TITLE = '그 세션이 쓰고 있는 문맥의 양';

function ctxTitle(at) {
  // 미래 시각이면 나이를 안 붙인다. ago() 는 음수를 '방금' 으로 돌려주는데, 그러면
  // 못 믿을 값이 가장 싱싱한 값처럼 보인다 — 이 표시가 노리는 것의 정반대다.
  // (시계가 앞섰다가 NTP 로 되돌아온 파일에서 실제로 나온다.)
  if (!at || at > Date.now()) return CTX_TITLE;
  return `${CTX_TITLE} (${ago(at)} 값)`;
}

function ctxRing(pct, at) {
  const r = document.createElement('span');
  r.className = `ctxring ${rateLevel(pct)}`.trim();
  r.style.setProperty('--ctx', Math.min(100, pct));
  r.title = ctxTitle(at);
  // 나이는 시간만 흘러도 늙는다. 도움말 글이라 textContent 를 고치는 ticker 가 못 잡으므로
  // 따로 표식을 둔다 — 조용한 보드에서는 다시 그릴 일이 없어 '방금 값' 이 몇 시간이고 박힌다.
  if (at) r.dataset.ctxAt = String(at);
  else delete r.dataset.ctxAt;
  const n = document.createElement('b');
  n.textContent = pct;
  r.appendChild(n);
  return r;
}

function patchSessionCard(el, s) {
  const when = el.querySelector('.bk');
  if (when) {
    when.textContent = ago(s.updatedAt) || '';
    if (s.updatedAt) when.dataset.ago = String(s.updatedAt);
    else delete when.dataset.ago;
  }

  const ring = el.querySelector('.ctxring');
  if (s.ctxPct == null) {
    if (ring) ring.remove(); // 캐시가 지워졌거나(이레) 훅이 안 붙은 세션 — 링을 걷는다
    return;
  }
  if (!ring) {
    el.querySelector('.head').appendChild(ctxRing(s.ctxPct, s.ctxAt)); // 머리줄 오른쪽 끝
    return;
  }
  ring.className = `ctxring ${rateLevel(s.ctxPct)}`.trim();
  ring.style.setProperty('--ctx', Math.min(100, s.ctxPct));
  ring.title = ctxTitle(s.ctxAt);
  if (s.ctxAt) ring.dataset.ctxAt = String(s.ctxAt);
  else delete ring.dataset.ctxAt;
  ring.firstChild.textContent = s.ctxPct;
}

// 크기가 아니라 자리로 나눈다 — 크기 가중치(메이슨리)는 프로토타입에서 탈락했다
// (personal/2026-08-05-09: 카드 크기가 제각각이면 정리 안 된 화면으로 읽힌다).
function renderSessions() {
  renderHud();
  const list = (state && state.sessions) || [];
  $('#session-empty').hidden = list.length > 0;

  const box = $('#session-bands');

  const byRecent = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0);
  // 고정은 **찍은 순**이다 — 최근 활동순으로 두면 별을 눌러 놓은 자리가 세션이 움직일 때마다 바뀐다.
  const pinned = list.filter((s) => s.pinned).sort((a, b) => (a.pinnedAt || 0) - (b.pinnedAt || 0));
  const rest = list.filter((s) => !s.pinned);
  // 멈춤도 최근 순이다. 한동안 오래된 순으로 뒀었는데 잘못 잡은 것이었다 —
  // 여기서 제일 자주 찾는 것은 방금 손을 뗀 세션(다시 들어갈 것)인데 그게 맨 아래 깔리고,
  // 며칠째 안 건드린 세션이 가장 큰 구역의 제일 좋은 자리를 차지했다.
  const bands = [
    ['고정', pinned],
    ['답을 기다리는 중', rest.filter((s) => sessionPhase(s) === 'ask').sort(byRecent)],
    ['작업 중', rest.filter((s) => sessionPhase(s) === 'busy').sort(byRecent)],
    ['멈춤', rest.filter((s) => sessionPhase(s) === 'idle').sort(byRecent)],
  ];

  // 자주 바뀌는 값(시각·ctx)은 이 열쇠에서 뺀다. 그 둘 때문에 카드를 다시 만들면
  // 작업 중 카드의 도는 빛이 2.4초 한 바퀴를 못 채우고 5초마다 처음으로 돌아간다 —
  // 화면에는 멈춰 있는 것처럼 보인다. 그 둘은 아래에서 제자리에서 고쳐 쓴다.
  // 단계(sessionPhase)를 반드시 넣는다. 구역 배치만으로는 못 잡는다 —
  // 고정 구역은 단계와 무관하게 묶이므로, 고정한 세션이 작업에 들어가도 자리가 그대로다.
  // 빠뜨리면 그 카드에 '작업 중' 표시(도는 빛)가 영영 안 붙는다.
  const shape = JSON.stringify(
    bands.map(([label, arr]) => [
      label,
      arr.map((s) => [
        s.sessionId, sessionPhase(s), s.title, s.titleManual, s.cwd, s.pinned, s.lastPrompt,
      ]),
    ]),
  );
  if (shape === sessionShape) {
    list.forEach((s) => {
      const el = sessionCards.get(s.sessionId);
      if (el) patchSessionCard(el, s);
    });
    return;
  }
  sessionShape = shape;
  sessionCards.clear();
  box.innerHTML = '';

  bands.forEach(([label, arr]) => {
    if (!arr.length) return; // 빈 구역은 제목째 감춘다
    const h = document.createElement('h2');
    h.textContent = `${label} (${arr.length})`;
    const ul = document.createElement('ul');
    ul.className = 'sgrid';
    arr.forEach((s) => {
      const el = sessionCard(s);
      sessionCards.set(s.sessionId, el);
      ul.appendChild(el);
    });
    box.append(h, ul);
  });
}

function renderInbox() {
  $('#inbox-count').textContent = `(${state.inbox.length})`;
  $('#triage-banner').hidden = !state.triageActive;

  const over = state.overflow || [];
  const ob = $('#overflow-banner');
  ob.hidden = over.length === 0;
  if (over.length) {
    ob.textContent =
      `잠금을 못 잡아 따로 보관된 캡처 ${over.length}건이 있습니다 — ` +
      'inbox.overflow.md 를 열어 inbox.md 로 옮긴 뒤 그 파일을 지우세요.';
  }

  const ul = $('#inbox-list');
  ul.innerHTML = '';
  state.inbox.forEach((e) => {
    const li = document.createElement('li');
    if (promoting === e.raw) li.classList.add('sel');

    const head = document.createElement('div');
    head.className = 'when';
    const when = document.createElement('span');
    when.textContent = e.when;
    const del = document.createElement('button');
    del.className = 'del';
    del.appendChild(icon('trash'));
    del.title = '이 캡처를 지웁니다';
    del.setAttribute('aria-label', '삭제');
    del.onclick = async (ev) => {
      ev.stopPropagation(); // 카드 클릭(승격 폼 열기)까지 같이 타지 않게
      if (!confirm(`지울까요?\n\n${e.summary || e.body}`)) return;
      del.disabled = true;
      const data = await api('DELETE', '/api/inbox', { raw: e.raw, rev: state.rev });
      if (data && data.state) {
        if (promoting === e.raw) promoting = null;
        apply(data);
      } else {
        // 실패했거나(null) 지우긴 했는데 화면을 못 만든 경우 — 버튼을 되살린다.
        if (data) apply(data); // 안내는 띄운다
        del.disabled = false;
      }
    };
    head.append(when, del);

    // 한눈에 훑도록 첫 마디를 제목처럼 위에 둔다. 원문은 그 아래 그대로.
    const sum = document.createElement('div');
    sum.className = 'sum';
    sum.textContent = e.summary || e.body;

    const body = document.createElement('div');
    body.className = 'body';
    body.textContent = e.body;
    // 제목이 본문을 다 덮으면 같은 말을 두 번 보일 필요가 없다.
    if (e.summary === e.body) body.hidden = true;

    li.append(head, sum, body);
    li.onclick = () => {
      // 같은 줄 재클릭(닫기)이든 다른 줄/카드에서의 전환이든 미저장 입력 관문을 지난다.
      if (!confirmLeave()) return;
      promoting = promoting === e.raw ? null : e.raw;
      selected = null;
      render();
    };
    ul.appendChild(li);
  });
}

// 방금 연 승격 폼에만 스크롤·포커스를 준다 — 5초 폴링 재렌더마다 튀면 입력을 방해한다.
let promoteShownFor = null;

// 승격 폼 — 오른쪽 패널에 그린다(편집과 같은 자리, "지금 고른 것의 작업 공간" 단일화).
// 원문과 폼이 떨어지므로 원문을 폼 위에 같이 보여준다.
function renderPromoteInto(panel) {
  promoteKey = promoting; // 지금 그리는 줄을 기록한다 — 되돌릴 때 이걸로 가린다
  const entry = state.inbox.find((e) => e.raw === promoting);

  const src = document.createElement('div');
  src.id = 'promote-src';
  const when = document.createElement('div');
  when.className = 'when';
  when.textContent = entry && entry.when ? `캡처 ${entry.when}` : '캡처 원문';
  const raw = document.createElement('div');
  raw.className = 'src';
  raw.textContent = entry ? entry.body : promoting;
  src.append(when, raw);
  panel.appendChild(src);

  // 이 화면이 뭘 하는지 한 줄로 — "항목으로 올리기"가 뭔지 몰라 눌렀다는 실사용 피드백.
  const desc = document.createElement('div');
  desc.className = 'pdesc';
  desc.textContent = '이 캡처를 다듬어 보드의 정식 항목으로 만듭니다. 등록하면 INBOX 에서 사라지고, 정리는 나중에 /samwise triage 로 해도 됩니다.';
  panel.appendChild(desc);

  const form = document.createElement('div');
  form.className = 'form';
  form.innerHTML = `
    <label>제목<textarea id="p-title" rows="4"></textarea></label>
    <label>종류<select id="p-type"><option value="task">task</option><option value="idea">idea</option></select></label>
    <label>버킷<select id="p-bucket">
      <option value="">(선택 — 회사 일이면 work, 개인이면 personal)</option>
      <option value="work">work</option><option value="personal">personal</option></select></label>
    <label>우선순위<select id="p-priority">
      <option value="">(없음)</option><option value="p0">p0</option><option value="p1">p1</option>
      <option value="p2" selected>p2</option><option value="p3">p3</option></select></label>
    <label>기한<input id="p-due" type="date"></label>
    <label>태그(쉼표)<input id="p-tags" type="text"></label>
    <div class="row"><button id="p-save">보드에 등록</button><button id="p-cancel">취소</button></div>`;
  panel.appendChild(form);

  // 서버가 갈라 놓은 본문을 제목 후보로 채운다. 나머지는 사람이 고친다.
  const ta = $('#p-title');
  ta.value = entry ? entry.body : promoting;
  autoGrow(ta);
  $('#p-save').disabled = state.triageActive;

  $('#p-save').onclick = async () => {
    // 버킷은 무심코 통과할 수 없다 — 기본값이 work 라서 "대충 던진 것"이
    // 클릭 한 번에 정식 업무 항목이 되던 실사고 재발 방지.
    if (!$('#p-bucket').value) {
      showError(['bucket-required']);
      return;
    }
    const fields = {
      title: $('#p-title').value.trim(),
      type: $('#p-type').value,
      bucket: $('#p-bucket').value,
      priority: $('#p-priority').value || null,
      due: $('#p-due').value || null,
      tags: splitTags($('#p-tags').value),
    };
    const data = await api('POST', '/api/item', { fields, fromInbox: promoting, rev: state.rev });
    if (data) {
      promoting = null;
      apply(data);
    }
  };
  $('#p-cancel').onclick = () => {
    promoting = null;
    render();
  };

  // 처음 열 때 한 번만 제목에 포커스 — 폴링 재렌더마다 튀면 입력을 방해한다.
  // (서랍은 화면을 덮으므로 스크롤 이동은 필요 없다.)
  if (promoteShownFor !== promoting) {
    promoteShownFor = promoting;
    ta.focus();
  }
}

function splitTags(raw) {
  return raw.split(',').map((t) => t.trim()).filter(Boolean);
}

// 긴 캡처가 두어 줄에 갇히지 않게 내용만큼 늘린다.
function autoGrow(ta) {
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(ta.scrollHeight + 2, 420)}px`;
}

async function loadProjects() {
  if (projects) return projects;
  try {
    const res = await fetch('/api/projects');
    const data = await res.json();
    projects = data.ok ? data.projects : [];
  } catch {
    projects = [];
  }
  return projects;
}

function fillProjectSelect(sel, current) {
  sel.innerHTML = '<option value="">(지정 안 함)</option>';
  const add = (cwd) => {
    const o = document.createElement('option');
    o.value = cwd;
    o.textContent = cwd;
    sel.appendChild(o);
  };
  // 지금 값이 목록에 없을 수도 있다 — 먼저 넣어 선택이 풀리지 않게 한다.
  if (current) add(current);
  sel.value = current || '';
  loadProjects().then((list) => {
    // 목록을 받아오는 사이 사용자가 이미 다른 걸 골랐을 수 있다.
    // 그때 원래 값으로 되돌리면, 바뀐 줄 알고 저장했다가 옛 값이 저장된다.
    const untouched = sel.value === (current || '');
    // 되돌리기가 임시로 넣어 둔 항목이 있을 수 있다 — 같은 경로를 두 번 보이지 않게 한다.
    const already = new Set([...sel.options].map((o) => o.value));
    list.forEach((p) => {
      if (!already.has(p.cwd)) add(p.cwd);
    });
    if (untouched) sel.value = current || '';
  });
}

// 미저장 입력을 두고 폼을 떠나는 **모든** 경로가 이 관문을 지난다 —
// 닫기(X·배경·Esc)뿐 아니라 다른 카드/INBOX 줄로의 전환도. 한 경로라도 빠지면 보호가 반쪽이 된다.
function confirmLeave() {
  return !formDirty || confirm('저장하지 않은 입력이 있습니다. 버리고 이동할까요?');
}

// 서랍 닫기 — X·배경 클릭·Esc 세 경로가 전부 여기로 온다.
function closePanel() {
  if (!confirmLeave()) return;
  selected = null;
  promoting = null;
  helpOpen = false;
  render();
}

// ── 도움말 — 서랍과 같은 패턴으로 열리는 사용법 안내 ──────────
let helpOpen = false;

const HELP_MD = `샘와이즈는 대충 던진 생각을 받아서 정리하고, 조사·프로토타입까지 대신 진행하는 개인 비서입니다.
흐름은 사다리 하나입니다: **캡처 → 정리 → 조사 → 프로토타입 → 반영**

## 1. 던져넣기 (캡처)
위 입력창이나 터미널 \`samwise add "..."\` 로 일단 적습니다 — INBOX 에 쌓입니다.
- INBOX 줄 클릭 → 보드 항목으로 등록(승격) / ✕ → 삭제
- 터미널 \`/samwise triage\` 는 INBOX 를 한꺼번에 정리합니다 (우선순위·기한을 말투에서 추정)

## 2. 보드 (현황판)
- 구획은 기한순: 기한 지남 → 곧 기한 → 오늘 → 일반. 위 필터로 work/personal 을 가립니다
- 카드 표식: **✓ 조사됨 / 프로토타입됨 / 반영됨** = 그 단계까지 갔음 · 테두리 빛 = 지금 처리 중 · 빨강 = 실패
- 항목에 **작업 폴더**를 지정하면 그 폴더에서 도는 Claude 세션(작업 중/답변 대기)이 카드에 붙습니다
- **도구 항목**: Claude 가 스스로 등록한 유지보수 건 — 평소엔 접혀 있습니다

## 3. 서랍 (카드 클릭)
- 제목·상태·우선순위·기한·작업 폴더·태그 편집, 완료 처리
- **작업물**: 조사 결과·프로토타입 기록·반영 기록을 여기서 읽습니다. 프로토타입 폴더 열기 버튼도 있습니다
- **프로젝트에 반영**: 결과가 마음에 들면 누릅니다 — 그 항목의 **작업 폴더에서 Claude 세션이 새로 뜨고**, 계획을 보여주고 승인받은 뒤 실제 저장소를 고칩니다. 끝나면 작업물에 반영 기록이 남고 카드에 ✓ 반영됨 이 붙습니다 (작업 폴더를 지정해야 버튼이 나옵니다)
- **추가 작업**: 결과를 읽고 이어서 시킬 지시를 적어 조사/프로토타입 **대기에 다시 올립니다** (완료된 항목은 open 으로 되돌아옵니다)

## 4. 큐 대기 & 처리
조사·프로토타입은 그 자리에서 돌지 않고 **대기 표시만** 됩니다. 처리 창구는 셋:
- 보드의 **"지금 처리"** 버튼 — 백그라운드로 즉시 시작 (기계는 켜 두세요)
- 터미널 \`/samwise 퇴근\` — 자리 비울 때 / \`/samwise work\` — 그 자리에서 몰아서
결과는 카드 표식·작업물에 쌓이고, 다음 첫 세션 요약("자리 비운 사이")으로도 보고됩니다.

## 5. 세션 (기본 화면)
떠 있는 세션을 **구역으로 나눠** 보여 줍니다: 고정 / 답을 기다리는 중 / 작업 중 / 멈춤.
- **카드 오른쪽 위의 압정을 누르면** 그 세션이 맨 위 구역으로 올라갑니다 — 무엇이 중요한지는
  사람만 알기 때문입니다. 꽂아 둔 것은 압정 속이 채워집니다.
  멈춘 세션이 오히려 손봐야 할 것일 때가 많아, 기계가 대신 정하지 않습니다
- 네 구역 모두 **최근에 손댄 것이 위**입니다. 멈춤 구역에서도 방금 손을 뗀 세션이 맨 위에 옵니다
- **창 앞으로**: 그 터미널 자리를 앞으로 / **사본 열기**: 지금까지의 대화를 가져와 새 창
- 연필(제목 클릭)로 세션 제목을 직접 정할 수 있습니다
- 카드 오른쪽 위의 **원형 링**은 그 세션이 쓰고 있는 문맥의 양(%)이고, 위의 **5h·7d** 는 사용 한도입니다.
  50%부터 주황, 70%부터 빨강입니다. 이 숫자는 statusline 이 알려 줍니다 —
  링이 안 보이거나 위 게이지가 없으면 아직 훅을 안 붙인 것입니다

## 6. 두 화면
머리글의 **[세션] [보드]** 로 오갑니다. 주소가 각각 \`/\` 와 \`/board\` 라 새로고침·북마크·창 분리가 됩니다.
**던져넣기 칸은 두 화면 모두에 있습니다** — 항상 던져넣되, 던져넣은 것을 항상 보고 있을 필요는 없으니까요.

## 7. 알림
머리글의 **알림** 단추로 켭니다. 세션이 답을 기다리기 시작하거나 일을 마치면 알립니다.

- **보드를 보고 있으면** 화면 오른쪽 아래에 알림이 뜹니다.
- **다른 창을 보고 있으면**(보조 화면에 띄워 둔 경우 포함) **윈도우 알림**으로 갑니다.
  탭이 보이는지가 아니라 그 창이 지금 활성 창인지로 가릅니다 — 보조 화면에 띄워 두면
  탭은 늘 보이는 상태라, 그것만 보면 알림이 전부 안 보이는 화면으로 갑니다.
- 윈도우 알림은 처음 켤 때 브라우저가 권한을 묻습니다. 허용하지 않으면 화면 안에서만 알립니다.
  윈도우의 **집중 지원**이 켜져 있으면 알림이 모여만 있고 안 뜰 수 있습니다.
- 알림을 누르면 그 세션의 터미널 창이 앞으로 나옵니다.

## 8. 기타
- 5초마다 자동 갱신 — 입력 중이면 미뤘다가 배너로 알립니다
- 테마·테두리 색은 위 버튼으로, 브라우저의 "앱 설치" 로 작업표시줄에 고정할 수 있습니다`;

function drawerHead(titleText) {
  const head = document.createElement('div');
  head.className = 'drawer-head';
  const h = document.createElement('h3');
  h.textContent = titleText;
  const x = document.createElement('button');
  x.className = 'close';
  x.textContent = '✕';
  x.title = '닫기 (Esc 또는 바깥 클릭)';
  x.onclick = closePanel;
  head.append(h, x);
  return head;
}

function renderPanel() {
  const panel = $('#panel');
  const backdrop = $('#backdrop');
  const setOpen = (on) => {
    panel.classList.toggle('open', on);
    backdrop.classList.toggle('open', on);
    // 서랍이 열려 있는 동안 뒤 화면 스크롤을 잠근다 — 서랍 안 스크롤이 끝에 닿으면
    // 보드가 따라 흐르는 간섭을 막는다 (배경 클릭으로 닫는 모달형 서랍의 표준 동작).
    document.body.classList.toggle('drawer-open', on);
  };
  // 카드·INBOX 를 고르면 도움말은 물러난다 — 각 클릭 핸들러를 고치는 대신 여기서 한 번에 접는다.
  if (helpOpen && (selected || promoting)) helpOpen = false;
  if (helpOpen) {
    // 다른 서랍 경로와 같은 뒷정리 — 안 하면 도움말을 경유한 뒤 승격 폼 자동 포커스가 사라진다.
    promoteKey = null;
    promoteShownFor = null;
    setOpen(true);
    // 이미 떠 있으면 다시 그리지 않는다 — 내용이 정적인데 5초 갱신마다 다시 만들면
    // 읽던 스크롤이 맨 위로 튄다.
    if (panelKey === '::help') return;
    panel.innerHTML = '';
    panelKey = '::help';
    panel.appendChild(drawerHead('사용법'));
    panel.appendChild(renderMarkdown(HELP_MD));
    return;
  }
  // 승격이 우선 — inbox 줄을 고른 상태면 패널은 승격 작업 공간이 된다.
  if (promoting) {
    panel.innerHTML = '';
    panelKey = null;
    setOpen(true);
    panel.appendChild(drawerHead('캡처 → 보드 등록'));
    renderPromoteInto(panel);
    return;
  }
  promoteKey = null;
  promoteShownFor = null; // 닫았다 다시 열면 포커스가 다시 동작해야 한다
  const item = selected && state.items.find((i) => i.bucket === selected.bucket && i.slug === selected.slug);
  if (!item) {
    selected = null;
    panelKey = null;
    // 내용은 지우지 않는다 — 미끄러져 나가는 동안(0.24s) 마지막 화면이 보여야 어색하지 않다.
    setOpen(false);
    return;
  }
  panel.innerHTML = '';
  setOpen(true);
  panel.appendChild(drawerHead('항목 편집'));
  panelKey = `${item.bucket}/${item.slug}`;

  const form = document.createElement('div');
  form.className = 'form';
  form.innerHTML = `
    <label>제목<textarea id="f-title" rows="4"></textarea></label>
    <label>상태<select id="f-status">
      <option value="open">open</option><option value="done">done</option><option value="someday">someday</option>
    </select></label>
    <label>우선순위<select id="f-priority">
      <option value="">(없음)</option><option value="p0">p0</option><option value="p1">p1</option>
      <option value="p2">p2</option><option value="p3">p3</option></select></label>
    <label>기한<input id="f-due" type="date"></label>
    <label>작업 폴더<select id="f-project"></select></label>
    <label>태그(쉼표)<input id="f-tags" type="text"></label>
    <div class="row"><button id="f-save">저장</button><button id="f-done">완료 처리</button></div>
    <div class="slugline"></div>`;
  panel.appendChild(form);

  $('#f-title').value = item.title;
  autoGrow($('#f-title'));
  $('#f-status').value = item.status;
  $('#f-priority').value = item.priority || '';
  $('#f-due').value = item.due || '';
  $('#f-tags').value = (Array.isArray(item.tags) ? item.tags : []).join(', ');
  fillProjectSelect($('#f-project'), item.project);
  form.querySelector('.slugline').textContent =
    `${item.bucket} · ${item.slug} · ${item.type} · 생성 ${item.created}`;

  $('#f-save').onclick = () => save(item, {
    title: $('#f-title').value.trim(),
    status: $('#f-status').value,
    priority: $('#f-priority').value || null,
    due: $('#f-due').value || null,
    project: $('#f-project').value || null,
    tags: splitTags($('#f-tags').value),
  });
  $('#f-done').onclick = () => {
    // 저장 버튼 바로 옆이라 오클릭이 실제로 있었다 — 한 번 묻는다. 되돌리기는 완료 구획에서.
    if (!confirm('완료 처리할까요? (완료 구획에서 되살릴 수 있습니다)')) return;
    save(item, { status: 'done' });
  };

  panel.appendChild(makeWorkView(item));
  panel.appendChild(makeRequeueView(item));
}

// ── 추가 작업(재큐) — 결과를 읽은 자리에서 다음 지시를 내리고 다시 대기에 올린다 ──
function makeRequeueView(item) {
  const box = document.createElement('div');
  box.id = 'requeue';
  const h = document.createElement('h3');
  h.textContent = '추가 작업';
  box.appendChild(h);

  const hints = [];
  if (item.queued) hints.push(`현재 ${KIND_LABEL[item.queued] || item.queued} 대기 중 — 다시 올리면 종류·지시가 갱신됩니다`);
  if (item.status === 'done') hints.push('완료 항목이라 올리면 open 으로 되돌아갑니다');
  if (hints.length) {
    const cur = document.createElement('div');
    cur.className = 'muted';
    cur.textContent = hints.join(' · ');
    box.appendChild(cur);
  }

  const form = document.createElement('div');
  form.className = 'form';
  form.innerHTML = `
    <label>지시 (선택)<textarea id="f-queue-note" rows="3"
      placeholder="다음에 할 일·조사 방향 — 처리(퇴근/work) 때 이 지시가 반영됩니다"></textarea></label>
    <label>종류<select id="f-queue-kind">
      <option value="research">조사</option><option value="prototype">프로토타입</option>
    </select></label>
    <div class="row"><button id="f-queue-send">${item.queued ? '대기 갱신' : '대기에 올리기'}</button></div>`;
  box.appendChild(form);

  form.querySelector('#f-queue-kind').value = item.queued || 'research';
  const btn = form.querySelector('#f-queue-send');
  // 워커가 이 항목을 붙잡고 있는 동안은 막는다 — 서버(item-running 409)와 같은 규칙.
  if (item.drainStatus === 'running') {
    btn.disabled = true;
    btn.textContent = '처리 중 — 끝난 뒤 올리세요';
    return box;
  }
  btn.onclick = async () => {
    btn.disabled = true;
    const note = $('#f-queue-note').value.trim();
    const data = await api('POST', '/api/item-queue', {
      bucket: item.bucket,
      slug: item.slug,
      kind: $('#f-queue-kind').value,
      note,
      rev: state.rev,
    });
    if (data) {
      // done 항목이었으면 status 도 저장된 칸에 넣는다: 서버가 status 를 open 으로 되돌리므로
      // (queueItem 의 done→open — 같은 조건으로만 좁힌다), 그랩한 옛 값(done)을 복원하면 새 값과
      // 달라 dirty 가 되살아나 닫을 때마다 "저장하지 않은 입력" 을 묻고, 화면도 done 으로 어긋난다.
      // done 이 아니면 서버가 status 를 안 바꾸므로 넣지 않는다 — 무조건 넣으면 저장 전에 고쳐 둔
      // status 편집이 말없이 사라진다.
      const saved = item.status === 'done' ? ['status'] : [];
      if (note && !data.noted) {
        // 큐 표시는 됐지만 지시가 파일에 못 갔다 — 입력을 비우면 지시가 통째로 사라진다.
        // 종류만 저장된 칸으로 표시해 textarea 는 되돌려 두고, 알린 뒤 다시 시도하게 한다.
        justSaved = ['queueKind', ...saved];
        showError(['대기 표시는 됐지만 지시 저장에 실패했습니다 — 내용을 남겨 뒀으니 다시 올려 보세요.']);
      } else {
        // 지시는 서버(세부 파일)로 갔다 — 되돌리기가 새 폼에 도로 채우지 않게 저장된 칸으로 표시한다.
        justSaved = ['queueNote', 'queueKind', ...saved];
      }
      apply(data);
      return;
    }
    btn.disabled = false;
    // 거절(409 등)이면 고치던 내용은 그대로 두고, 자동 갱신이 멈춰 있음을 알린다.
    if (pendingState) showStale(true);
  };
  return box;
}

// ── 작업물(세부 파일) 뷰 ──────────────────────────────────
// 패널은 5초마다 다시 그려진다. 같은 항목·같은 rev 면 재요청하지 않는다.
let detailCache = { key: null, rev: null, data: null };

function makeWorkView(item) {
  const box = document.createElement('div');
  box.id = 'workview';
  const h = document.createElement('h3');
  h.textContent = '작업물';
  box.appendChild(h);

  // 세부 파일·드레인은 registry(rev) 밖에서 바뀐다 — 진행 표식들을 키에 같이 넣어야
  // "배지는 조사됨인데 작업물은 없음" 같은 어긋남이 안 생긴다.
  // detailRev(세부 파일 mtime+크기)까지 넣는 이유: 플래그가 이미 true 인 채로 내용만 늘어나는
  // 변화(반영을 두 번 한 경우)는 위 넷 중 어느 것도 안 움직여, 서랍이 옛 본문을 계속 보여 준다.
  // 새로고침 버튼도 rev 가 그대로라 소용이 없었다.
  const key = `${item.bucket}/${item.slug}/${item.drainStatus}/${item.researched}/${item.prototyped}/${item.applied}/${item.detailRev}`;
  if (detailCache.key === key && detailCache.rev === state.rev && detailCache.data) {
    fillWorkView(box, item, detailCache.data);
    return box;
  }
  const note = document.createElement('div');
  note.className = 'muted';
  note.textContent = '불러오는 중…';
  box.appendChild(note);
  apiQuiet('GET', `/api/item-detail/${item.bucket}/${encodeURIComponent(item.slug)}`).then((data) => {
    if (!data || !data.ok) {
      note.textContent = '작업물을 불러오지 못했습니다.';
      return;
    }
    detailCache = { key, rev: state.rev, data };
    // 기다리는 사이 다른 카드를 골랐으면 그리지 않는다
    if (!selected || selected.bucket !== item.bucket || selected.slug !== item.slug) return;
    note.remove();
    fillWorkView(box, item, data);
  });
  return box;
}

function fillWorkView(box, item, data) {
  if (data.drain) {
    const d = document.createElement('div');
    d.className = 'drainline';
    const t = (ms) => (ms ? new Date(ms).toLocaleString('ko-KR', { hour12: false }) : null);
    const label = { pending: '대기', running: '처리 중', done: '완료', failed: '실패' };
    const bits = [`드레인 ${label[data.drain.status] || data.drain.status}`];
    if (data.drain.startedAt) bits.push(`시작 ${t(data.drain.startedAt)}`);
    if (data.drain.finishedAt) bits.push(`끝 ${t(data.drain.finishedAt)}`);
    if (data.drain.note) bits.push(`(${data.drain.note})`);
    d.textContent = bits.join(' · ');
    box.appendChild(d);
  }
  if (data.prototypeDir) {
    const b = document.createElement('button');
    b.textContent = '프로토타입 폴더 열기';
    b.onclick = async () => {
      b.disabled = true;
      await apiQuiet('POST', '/api/open-prototype', { bucket: item.bucket, slug: item.slug });
      b.disabled = false;
    };
    box.appendChild(b);
  }
  // 프로젝트에 반영 — 항목의 작업 폴더에서 새 세션을 띄운다.
  // 결과물이 없으면 옮길 게 없으니 버튼 자체를 만들지 않는다(서버도 400 으로 막는다).
  if (item.researched || item.prototyped) {
    if (!item.project) {
      const hint = document.createElement('div');
      hint.className = 'muted';
      hint.textContent = '작업 폴더를 지정하면 그 폴더에서 반영 세션을 띄울 수 있습니다.';
      box.appendChild(hint);
    } else {
      const b = document.createElement('button');
      b.textContent = item.applied ? '프로젝트에 다시 반영' : '프로젝트에 반영';
      b.title = `${item.project} 에서 새 Claude 세션을 띄워 이 결과를 반영합니다`;
      // 워커가 이 항목을 붙잡고 있는 동안은 막는다 — 서버(item-running 409)와 같은 규칙.
      // 그때 세부 파일은 쓰이는 중이라, 반영 세션이 찢긴 내용을 읽게 된다.
      if (item.drainStatus === 'running') {
        b.disabled = true;
        b.textContent = '처리 중 — 끝난 뒤 반영하세요';
        b.title = '워커가 이 항목을 처리하고 있습니다 — 끝난 뒤에 반영하세요';
      } else if (applyLocked(item)) {
        // 방금 띄운 세션이 아직 세션 목록에 안 잡혔다 — 그동안은 서버도 겹침을 못 보니 여기서 막는다.
        b.disabled = true;
        b.textContent = '세션을 띄웠습니다';
        b.title = '방금 띄운 세션이 자리를 잡는 동안 잠깐 잠급니다';
      } else {
        b.onclick = () => applyToProject(item, b);
      }
      box.appendChild(b);
    }
  }
  if (data.body) {
    box.appendChild(renderMarkdown(data.body));
  } else {
    const none = document.createElement('div');
    none.className = 'muted';
    none.textContent = '아직 기록된 작업물이 없습니다 — 조사·프로토타입이 끝나면 여기 쌓입니다.';
    box.appendChild(none);
  }
}

// 409 session-running 은 "막힘"이 아니라 "확인이 필요함"이다 — 오류 배너 대신 물어보고,
// 사람이 그러라고 하면 force 로 다시 보낸다. (`사본 열기` 가 쓰는 confirm 패턴과 같다.)
const APPLY_ERROR = {
  'no-project': '작업 폴더가 지정되지 않았습니다 — 위 폼에서 폴더를 먼저 정하세요.',
  // 세미콜론을 맨 앞에 둔다 — 셋 중 Windows 폴더 이름에 실제로 들어갈 수 있는 건 이것뿐이라,
  // 이 오류를 보는 사람의 경로에 든 글자는 사실상 언제나 `;` 다.
  'bad-project': '작업 폴더가 절대경로가 아니거나, 경로에 쓸 수 없는 글자(세미콜론·큰따옴표·줄바꿈)가 있습니다 — 경로를 고쳐야 합니다.',
  'project-missing': '작업 폴더가 없습니다 — 경로가 바뀌었는지 확인하세요.',
  'nothing-to-apply': '아직 옮길 결과가 없습니다 — 조사나 프로토타입이 끝난 뒤에 됩니다.',
  'item-running': '지금 이 항목을 워커가 처리하고 있습니다 — 끝난 뒤에 반영하세요.',
  'not-found': '항목을 찾지 못했습니다 — 새로고침해 보세요.',
};

// 세션이 뜬 뒤 세션 목록에 잡히기까지 몇 초 걸린다 — 그 틈에는 서버의 session-running 확인도
// 아직 그 세션을 못 본다. 그동안 버튼을 잠가 같은 저장소에 두 세션을 띄우는 길을 막는다.
// 잠금을 버튼 하나에만 걸면 안 된다 — 카드 재클릭·필터·5초 갱신 어느 재렌더든 새 버튼을
// 멀쩡한 상태로 다시 만들어 잠금이 그 자리에서 풀린다. 그래서 항목 단위로 들고 있는다
// (드레인의 drainStartedAt 이 모듈 수준에 있는 것과 같은 이유).
// 서버도 같은 창을 들고 같은 폴더를 되묻는다(src/commands/serve.mjs 의 APPLY_LOCK_MS).
// 여기만 고치면 두 창이 어긋난다 — 둘을 같이 고친다.
const APPLY_LOCK_MS = 15000;
const applyLocks = new Map(); // `${bucket}/${slug}` -> 띄운 시각(ms)

function applyLocked(item) {
  const at = applyLocks.get(`${item.bucket}/${item.slug}`);
  return Boolean(at) && Date.now() - at < APPLY_LOCK_MS;
}

// 잠금이 스스로 풀리게 한다. 갱신이 되돌려 주기를 기다릴 수 없다 — 세션이 안 떴으면
// (wt.exe 가 없어 조용히 실패한 경우 등) 화면에 바뀔 것이 없어 signature 가 영영 그대로다.
// 서버의 ok 는 "OS 에 부탁했다" 는 뜻이지 "세션이 떴다" 가 아니다.
function unlockApplyLater(item, btn, label) {
  const k = `${item.bucket}/${item.slug}`;
  const at = applyLocks.get(k);
  setTimeout(() => {
    if (applyLocks.get(k) !== at) return; // 그 사이 다시 눌러 새로 잠갔다 — 그쪽 타이머가 푼다
    applyLocks.delete(k);
    // 그 버튼이 아직 화면에 있으면 그것만 되살린다 — 패널을 통째로 다시 그리면 읽던 자리가 튄다.
    if (btn.isConnected) {
      btn.disabled = false;
      btn.textContent = label;
      return;
    }
    // 그 사이 갱신이 패널을 새로 만들었다면 지금 보이는 버튼은 다른 요소다. 다시 그려 되살린다.
    // (입력 중 재렌더는 조합 중인 한글을 깨뜨리므로 건너뛴다 — 잠금은 이미 풀렸으니
    //  다음 렌더 아무 때나 멀쩡한 버튼이 나온다.)
    if (!editing()) render();
  }, APPLY_LOCK_MS);
}

async function applyToProject(item, btn) {
  const label = btn.textContent;
  btn.disabled = true;
  const send = (force) =>
    apiQuiet('POST', '/api/apply-item', { bucket: item.bucket, slug: item.slug, force });

  let data = await send(false);
  const code = data && !data.ok ? (data.errors || [])[0] : null;
  if (code === 'session-running') {
    const ok = confirm(
      // "돌고 있다" 가 아니다 — 서버는 그 폴더에 세션이 **떠 있는지**만 본다(쉬는 세션도 잡힌다).
      // 쉬고 있어도 그 자리는 누군가의 자리라 막는 것이 맞고, 안내만 사실대로 적는다.
      // "겹치는" 이라고 적는 이유: 서버는 위·아래 어느 쪽으로든 겹치면 잡는다(overlaps).
      // 세션이 이 폴더의 상위(저장소 뿌리)나 하위에 있을 수도 있어서, 이 폴더 안에 있다고
      // 못 박으면 사람이 그 폴더를 뒤져 보고 아무것도 못 찾는다.
      `${item.project} 와(과) 겹치는 폴더에 이미 세션이 떠 있습니다.\n` +
      '하나 더 띄우면 같은 저장소를 두 세션이 동시에 고치게 됩니다. 그래도 띄울까요?'
    );
    if (!ok) {
      btn.disabled = false;
      return;
    }
    data = await send(true);
  }

  if (data && data.ok) {
    clearError();
    btn.textContent = '세션을 띄웠습니다';
    // 버튼을 누르면 그 버튼이 포커스를 갖는다. 버튼은 #panel 안이라 editing() 이 참이 되고,
    // 그때부터 5초 갱신이 전부 pendingState 로 밀린다 — 고친 것도 없는데 "갱신을 미뤘습니다"
    // 띠까지 뜬다. 포커스를 떼어 갱신 길을 되돌린다.
    btn.blur();
    applyLocks.set(`${item.bucket}/${item.slug}`, Date.now());
    unlockApplyLater(item, btn, label);
    return;
  }
  const c = data && !data.ok ? (data.errors || [])[0] : null;
  showError([APPLY_ERROR[c] || `반영 세션을 띄우지 못했습니다 (${c || '서버에 연결하지 못했습니다'})`]);
  btn.disabled = false;
}

// 세부 파일은 우리 스킬이 쓰는 좁은 마크다운만 쓴다 — 그 부분집합만 그린다.
// 본문은 항상 textContent/DOM 으로 넣는다(innerHTML 금지 — 조사 결과에 외부 웹 문자열이 섞인다).
function renderMarkdown(md) {
  const root = document.createElement('div');
  root.className = 'md';
  let list = null;
  let code = null;
  const flushList = () => {
    if (list) {
      root.appendChild(list);
      list = null;
    }
  };
  for (const line of md.split(/\r?\n/)) {
    if (code) {
      if (/^```/.test(line)) {
        root.appendChild(code);
        code = null;
      } else {
        code.textContent += line + '\n';
      }
      continue;
    }
    if (/^```/.test(line)) {
      flushList();
      code = document.createElement('pre');
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      flushList();
      const el = document.createElement(`h${Math.min(h[1].length + 2, 6)}`);
      mdInline(el, h[2]);
      root.appendChild(el);
      continue;
    }
    const li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (li) {
      if (!list) list = document.createElement('ul');
      const el = document.createElement('li');
      mdInline(el, li[1]);
      list.appendChild(el);
      continue;
    }
    const q = /^>\s?(.*)$/.exec(line);
    if (q) {
      flushList();
      const el = document.createElement('blockquote');
      mdInline(el, q[1]);
      root.appendChild(el);
      continue;
    }
    if (!line.trim()) {
      flushList();
      continue;
    }
    flushList();
    const p = document.createElement('p');
    mdInline(p, line);
    root.appendChild(p);
  }
  flushList();
  if (code) root.appendChild(code);
  return root;
}

// 줄 안의 [라벨](url)·맨 URL·**굵게** 만 DOM 요소로. 링크는 https?:// 만 인정한다.
function mdInline(el, text) {
  const re = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"']+)|\*\*([^*]+)\*\*|`([^`]+)`/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) el.appendChild(document.createTextNode(text.slice(last, m.index)));
    if (m[4] != null) {
      const b = document.createElement('strong');
      b.textContent = m[4];
      el.appendChild(b);
    } else if (m[5] != null) {
      const c = document.createElement('code');
      c.textContent = m[5];
      el.appendChild(c);
    } else {
      const a = document.createElement('a');
      a.href = m[2] || m[3];
      a.textContent = m[1] || m[3];
      a.target = '_blank';
      a.rel = 'noopener';
      el.appendChild(a);
    }
    last = re.lastIndex;
  }
  if (last < text.length) el.appendChild(document.createTextNode(text.slice(last)));
}

async function save(item, patch) {
  const url = `/api/item/${item.bucket}/${encodeURIComponent(item.slug)}`;
  const data = await api('PATCH', url, { patch, rev: state.rev });
  if (data) {
    // 방금 보낸 칸만 버린다. 전부 버리면 "완료 처리"(status 만 보냄)를 눌렀을 때
    // 고치던 제목까지 사라지고, 안 버리면 저장한 값이 옛 값으로 되돌아 보인다.
    // 단, 저장한 항목이 **서랍에 열려 있는 그 항목일 때만** — justSaved 는 필드 이름만 들고
    // 항목을 구분하지 못하므로, 다른 항목을 저장(완료 구획 '되살리기' 등)하면서 세우면
    // 서랍에서 고치던 같은 이름의 칸(status)이 말없이 버려진다.
    const samePanel = selected && selected.bucket === item.bucket && selected.slug === item.slug;
    justSaved = samePanel ? Object.keys(patch) : null;
    apply(data);
    return;
  }
  // 저장이 거절됐다(409 등). 고친 내용은 그대로 두되, 자동 갱신이 멈춰 있다는 것을 알린다.
  // 여기서 아무것도 안 하면 formDirty 가 안 풀려 보드가 조용히 굳는다.
  if (pendingState) showStale(true);
}

// 고치던 폼 값을 잠시 들고 있다가 다시 그린 뒤 되돌려 놓는다.
// 던져넣기·INBOX 삭제처럼 폼과 무관한 동작도 render() 를 부르는데,
// 그때 서버 값으로 덮어버리면 쓰던 내용이 말없이 사라진다.
const PANEL_FIELDS = ['#f-title', '#f-status', '#f-priority', '#f-due', '#f-project', '#f-tags', '#f-queue-note', '#f-queue-kind'];
const PROMOTE_FIELDS = ['#p-title', '#p-type', '#p-bucket', '#p-priority', '#p-due', '#p-tags'];

// 지금 패널에 그려져 있는 항목. 되돌릴 때 **같은 항목일 때만** 넣기 위해 쓴다 —
// 안 그러면 A 를 고치다 B 를 눌렀을 때 A 의 값이 B 폼에 들어가고, 저장하면 B 가 오염된다.
let panelKey = null;
// 승격 폼도 같은 이유로 "지금 그려져 있는 줄" 을 따로 들고 있어야 한다.
// 전역 promoting 은 카드 클릭 핸들러가 render() 전에 이미 새 줄로 바꿔 놓기 때문에,
// 그걸 키로 쓰면 grab 과 restore 가 같은 값을 비교해 검사가 통째로 무력해진다.
let promoteKey = null;

const FIELD_SELECTOR = {
  title: '#f-title', status: '#f-status', priority: '#f-priority',
  due: '#f-due', project: '#f-project', tags: '#f-tags',
  queueNote: '#f-queue-note', queueKind: '#f-queue-kind',
};

// 방금 저장한 칸은 서버 값이 옳으니 되돌리지 않는다. 나머지 고치던 칸은 그대로 지킨다.
let justSaved = null;

function grabFields(list) {
  const values = {};
  for (const sel of list) {
    const el = $(sel);
    if (el) values[sel] = el.value;
  }
  return Object.keys(values).length ? values : null;
}

function grabPanelEdits() {
  const skip = new Set((justSaved || []).map((n) => FIELD_SELECTOR[n]).filter(Boolean));
  justSaved = null;
  if (!formDirty) return null;
  const panelFields = PANEL_FIELDS.filter((s) => !skip.has(s));
  return {
    panel: panelKey ? { key: panelKey, values: grabFields(panelFields) } : null,
    // 승격 폼은 **그려져 있던** 줄을 기준으로 가린다(promoting 이 아니라 promoteKey).
    promote: promoteKey ? { key: promoteKey, values: grabFields(PROMOTE_FIELDS) } : null,
  };
}

// select 에 그 값이 아직 없으면(폴더 목록은 뒤늦게 채워진다) 값이 통째로 ''  로 떨어진다.
// 그대로 저장하면 원래 있던 폴더까지 지워지므로, 없으면 만들어 넣는다.
function setValueSafely(el, value) {
  if (el.tagName === 'SELECT' && value && ![...el.options].some((o) => o.value === value)) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = value;
    el.appendChild(o);
  }
  el.value = value;
}

function putFields(values) {
  let any = false;
  for (const [sel, value] of Object.entries(values || {})) {
    const el = $(sel);
    if (!el) continue;
    // 새로 그린 값과 같으면 넣은 것으로 치지 않는다 — 손대지 않은 칸까지 "고친 흔적"(formDirty)
    // 으로 되살리면, 저장을 마치고도 나갈 때마다 "저장하지 않은 입력" 을 묻게 된다.
    if (el.value === value) continue;
    setValueSafely(el, value);
    any = true;
  }
  return any;
}

function restorePanelEdits(kept) {
  if (!kept) return;
  let any = false;

  // 다시 그린 뒤에 부른다. 같은 항목·같은 INBOX 줄일 때만 넣는다 —
  // 다른 카드에 앞 카드의 값을 넣으면 저장 시 그 항목이 오염된다.
  if (kept.panel && kept.panel.key === panelKey && putFields(kept.panel.values)) {
    any = true;
    const ta = $('#f-title');
    if (ta) autoGrow(ta); // 되돌린 긴 글이 잘려 보이지 않게
  }
  if (kept.promote && kept.promote.key === promoteKey && putFields(kept.promote.values)) {
    any = true;
    const ta = $('#p-title');
    if (ta) autoGrow(ta);
  }

  if (any) formDirty = true; // 아직 저장 전이다 — 표시를 되살린다
}

function render() {
  // 첫 load 가 끝나기 전에도 그릴 일이 생긴다(시야 단추를 바로 누르는 경우) —
  // renderInbox 가 state.inbox 에서 먼저 터지므로 여기서 막는다.
  if (!state) return;
  const kept = grabPanelEdits();
  // 여기까지 왔다는 것은 사람이 뭔가를 눌렀거나(폼을 새로 그리는 게 맞다)
  // 고친 게 없어 갱신해도 되는 때다. 어느 쪽이든 흔적은 지운다.
  formDirty = false;
  renderInbox();
  renderBoard();
  renderQueued();
  renderTools();
  renderDone();
  renderSessions();
  renderPanel();
  restorePanelEdits(kept);
  // 화면을 그린 뒤에 본다 — 알림이 실패해도 보드는 이미 최신이어야 한다.
  // (여기 두는 이유: 상태가 바뀌는 길이 poll·apply·load 셋인데 모두 render 로 모인다.)
  noteSessionPhases(state.sessions || []);
}

document.querySelectorAll('.filters button').forEach((b) => {
  b.onclick = () => {
    bucketFilter = b.dataset.bucket;
    document.querySelectorAll('.filters button').forEach((x) => x.classList.toggle('on', x === b));
    render();
  };
});

// ── 시야 전환 ─────────────────────────────────────────────
// 던져넣기 칸·필터는 머리글에 있어 두 시야가 함께 쓴다 — 항상 던져넣을 수 있되,
// 던져넣은 것을 항상 보고 있을 필요는 없다는 것이 이 나눔의 이유다.
function applyView() {
  $('#board-view').hidden = view !== 'board';
  $('#session-view').hidden = view !== 'sessions';
  // 항목 필터는 보드에서만 뜻이 있다 — 세션 시야에서는 자리만 차지한다.
  document.querySelector('.filters').hidden = view !== 'board';
  document.querySelectorAll('.views button').forEach((b) => {
    b.classList.toggle('on', b.dataset.view === view);
  });
}

document.querySelectorAll('.views button').forEach((b) => {
  b.onclick = () => {
    if (view === b.dataset.view) return;
    // 여기서 confirmLeave 로 묻지 않는다 — 서랍(#panel)은 두 시야 **바깥**에 있어 시야를 바꿔도
    // 닫히지 않고 고치던 값도 그대로 남는다. 물으면 "버린다" 고 답해도 restorePanelEdits 가
    // 값을 도로 넣어, 버렸다고 생각한 것이 나중에 저장된다. 안 버리므로 안 묻는 것이 맞다.
    view = b.dataset.view;
    history.pushState(null, '', view === 'board' ? '/board' : '/');
    applyView();
    render();
  };
});

// 뒤로 가기로도 시야가 바뀌어야 한다 — 주소로 정했으니 주소가 바뀌면 따라간다.
addEventListener('popstate', () => {
  view = location.pathname === '/board' ? 'board' : 'sessions';
  applyView();
  render();
});
applyView();

$('#reload').onclick = load;

$('#help').onclick = () => {
  // 이미 열려 있으면 닫기(토글). 열 때는 다른 서랍과 같은 미저장 관문을 지난다.
  if (helpOpen) {
    closePanel();
    return;
  }
  if (!confirmLeave()) return;
  selected = null;
  promoting = null;
  helpOpen = true;
  render();
};

// 테마 — 자동(OS 따라감) → 라이트 → 다크 순환. 선택은 이 브라우저에 저장된다.
const THEMES = ['auto', 'light', 'dark'];
const THEME_LABEL = { auto: '자동', light: '라이트', dark: '다크' };
function applyTheme(t) {
  document.documentElement.classList.toggle('light', t === 'light');
  document.documentElement.classList.toggle('dark', t === 'dark');
  $('#theme').textContent = `테마: ${THEME_LABEL[t]}`;
  // 앱 창 제목줄(theme-color meta)도 강제 테마를 따라가야 한다 —
  // meta 의 media 는 OS 설정만 보므로, 강제 시엔 두 meta 를 같은 값으로 덮고
  // 자동으로 돌아오면 라이트/다크 원래 값으로 되돌린다. 값은 app.css 의 --surface 와 짝.
  const metas = document.querySelectorAll('meta[name="theme-color"]');
  const surface = { light: '#f6f6f9', dark: '#1b1b21' };
  metas.forEach((m) => {
    if (t === 'auto') m.content = m.media.includes('dark') ? surface.dark : surface.light;
    else m.content = surface[t];
  });
}
let theme = localStorage.getItem('samwise-theme');
if (!THEMES.includes(theme)) theme = 'auto';
applyTheme(theme);
$('#theme').onclick = () => {
  theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
  localStorage.setItem('samwise-theme', theme);
  applyTheme(theme);
};

// 작업 중 카드 테두리 빛 색 — 초록(기본) → 전기 → 무채색 순환. 브라우저에 저장된다.
const FXS = ['green', 'elec', 'mono'];
const FX_LABEL = { green: '초록', elec: '전기', mono: '무채색' };
function applyFx(f) {
  document.documentElement.classList.toggle('fx-elec', f === 'elec');
  document.documentElement.classList.toggle('fx-mono', f === 'mono');
  $('#fx').textContent = `테두리: ${FX_LABEL[f]}`;
}
let fx = localStorage.getItem('samwise-fx');
if (!FXS.includes(fx)) fx = 'green';
applyFx(fx);
$('#fx').onclick = () => {
  fx = FXS[(FXS.indexOf(fx) + 1) % FXS.length];
  localStorage.setItem('samwise-fx', fx);
  applyFx(fx);
};

// OS 가 "애니메이션 줄이기" 를 켜 두면 작업 중 표시(도는 빛)가 멈춘다. 그 설정을 따르는 게 맞지만,
// 뜻하지 않게 켜져 있어 신호가 통째로 죽는 일이 실제로 있었다(브라우저가 그렇게 보고하는데
// Windows 설정은 켜져 있던 경우). 그래서 왜 멈춰 있는지 알려 주고 직접 켤 길을 둔다.
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

function applyFxForce() {
  const forced = localStorage.getItem('samwise-fx-force') === 'on';
  document.documentElement.classList.toggle('fx-force', forced);

  // OS 가 줄이기를 요구할 때만 이 줄을 띄운다. 켜 둔 상태에서도 남겨 둬야 되돌릴 길이 있다 —
  // 안 그러면 한 번 누른 뒤에는 localStorage 를 손으로 지우는 수밖에 없다.
  const box = $('#fx-notice');
  box.hidden = !reduceMotion.matches;
  if (box.hidden) return;
  box.innerHTML = '';
  const t = document.createElement('span');
  t.textContent = forced
    ? '이 기기는 "애니메이션 줄이기" 로 설정돼 있지만, 이 보드에서는 작업 중 표시를 켜 뒀습니다.'
    : '이 기기가 "애니메이션 줄이기" 로 설정돼 있어 작업 중 카드의 도는 빛이 멈춰 있습니다.';
  const b = document.createElement('button');
  b.textContent = forced ? '다시 OS 설정 따르기' : '그래도 켜기';
  b.title = '이 보드에서만 정합니다 — 다른 프로그램에는 영향이 없습니다';
  b.onclick = () => {
    if (forced) localStorage.removeItem('samwise-fx-force');
    else localStorage.setItem('samwise-fx-force', 'on');
    applyFxForce();
  };
  box.append(t, b);
}
applyFxForce();
// 설정이 도중에 바뀌면 따라간다.
if (reduceMotion.addEventListener) reduceMotion.addEventListener('change', applyFxForce);

// ── 세션 알림 ──────────────────────────────────────────────
// 세션 단계가 바뀌는 순간(답을 기다리기 시작함 / 일을 마침)을 알린다.
// PowerShell 훅의 고정 문구('Claude Code','입력 대기 중')와 달리 **어느 세션인지** 를 담는다.
//
// 서버는 손대지 않는다 — 화면이 5초마다 받아 오는 상태(state.sessions)에 단계·제목·폴더가
// 이미 다 들어 있다. 알림은 보드가 열려 있는 동안만 뜨는 기능이라, 그것만을 위해
// SSE endpoint 나 데스크톱 toast 라이브러리를 들이지 않는다(의존성 0 유지).
// 답을 기다리는 것도 두 가지다 — 한 줄 답하면 끝나는 질문과, 읽고 판단해야 하는 계획 승인은
// 마음가짐이 다르다. 어느 쪽인지 알림에서 갈려야 지금 갈지 이따 갈지 정할 수 있다.
const ASK_LABEL = { AskUserQuestion: '답변 대기', ExitPlanMode: '계획 승인 대기' };
const NOTIFY_LABEL = { ask: '답변 대기', idle: '작업 완료' };

// 작업 중으로 들어선 때. 완료 알림에 "얼마나 걸렸는지" 를 담으려고 적어 둔다 —
// 방금 시킨 것이 끝난 건지 아까 걸어 둔 것이 끝난 건지가 갈린다.
const busySince = new Map();

function tookText(startedAt) {
  if (!startedAt) return null;
  const sec = Math.round((Date.now() - startedAt) / 1000);
  if (sec < 60) return `${sec}초 걸림`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}분 걸림`;
  return `${Math.floor(m / 60)}시간 ${m % 60}분 걸림`;
}
// 8초는 옆 화면에 띄워 둔 채로 놓치기 쉬웠다. 답을 기다리는 쪽은 사람이 가야 끝나는 일이라
// 더 오래 남긴다 — 쌓이는 것은 TOAST_MAX 가 막는다.
const TOAST_MS = { ask: 30000, idle: 15000 };
const TOAST_MAX = 3;

let notifyOn = localStorage.getItem('samwise-notify') === 'on';

// sessionId -> 마지막으로 본 단계. null 은 "아직 기준을 안 잡았다" 는 뜻이다 —
// 보드를 막 열었을 때 이미 답변 대기인 세션들이 무더기로 뜨는 것을 막는다.
let lastPhases = null;

function folderName(cwd) {
  const parts = String(cwd || '').split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cwd || '';
}

// 알림을 누르면 그 세션의 터미널을 앞으로 부른다 — 알림의 목적이 "가서 답하라" 이므로
// 한 번 더 찾아가게 두지 않는다.
//
// 예전에는 실패해도 조용히 넘겼다("사람이 화면을 보고 있지 않을 수 있다"는 이유였다).
// 그런데 알림을 **누른** 순간은 사람이 분명히 보고 있는 때라, 아무 일도 안 일어나면
// 왜 안 갔는지 알 길이 없다(창을 못 찾는 경우가 실제로 있다 — 가려진 탭, 겹치는 제목).
// 그래서 지금은 실패를 알린다. 저절로 사라지는 배너라 다음 동작을 막지도 않는다.
async function focusSessionById(sessionId) {
  const data = await apiQuiet('POST', '/api/focus-session', { sessionId });
  return Boolean(data && data.ok);
}

// 알림을 눌렀는데 그 창을 못 찾았을 때. 누른 사람은 지금 화면을 보고 있으므로 조용히 넘기지 않는다.
// (알림이 저절로 사라질 때와 달리 여기서는 사람이 방금 손을 댔다.)
// 세션마다 지금 떠 있는 OS 알림. 새로 띄우기 전에 앞의 것을 닫는 데 쓴다(tag 대신).
const osNotifications = new Map();

const FOCUS_FAIL_MS = 10000;

function focusFailed() {
  window.focus(); // 그 세션으로 못 갔으면 보드라도 앞으로 — 아무 일도 안 일어난 것처럼 두지 않는다
  showError(['그 세션 창을 찾지 못했습니다 — 카드의 `창 앞으로` 를 누르면 사본을 열지 물어봅니다.']);
  // 저절로 걷는다. 이 배너는 화면 맨 위에 붙는 빨간 띠라, 다음 성공 요청이 있을 때까지
  // 남겨 두면 이미 읽고 지나간 뒤에도 계속 자리를 차지한다.
  // showError 가 방금 앞선 예약을 취소했으므로 여기서는 새로 걸기만 하면 된다 —
  // 그 뒤에 다른 오류가 뜨면 그쪽 showError 가 이 예약을 다시 취소한다.
  focusFailTimer = setTimeout(clearError, FOCUS_FAIL_MS);
}

// 머리줄은 보드 카드와 같은 짜임이다(배지, 폴더, 시간). 알림과 카드를 오갈 때 눈이 다시 배우지 않는다.
function showToast(label, phase, title, folder, took, prev, sessionId) {
  const box = $('#toasts');
  if (!box) return;
  while (box.children.length >= TOAST_MAX) box.removeChild(box.firstChild);

  const el = document.createElement('div');
  // 답변 대기는 면 전체가 주황이 된다(보드의 답변 대기 카드와 같은 어법) —
  // 글을 읽기 전에 "가야 하나 / 안 가도 되나" 가 먼저 잡힌다.
  el.className = `toast ${phase || ''}`.trim();

  const head = document.createElement('div');
  head.className = 'head';
  const badge = document.createElement('span');
  badge.className = `badge ${phase || ''}`.trim();
  badge.textContent = label;
  const fd = document.createElement('span');
  fd.className = 'fd';
  fd.textContent = folder;
  head.append(badge, fd);
  if (took) {
    const tk = document.createElement('span');
    tk.className = 'took';
    tk.textContent = took;
    head.appendChild(tk);
  }

  const h = document.createElement('div');
  h.className = 'ttl';
  h.textContent = title;
  el.append(head, h);

  // 마지막으로 시킨 말 — 자동 제목이 뭉뚱그려질 때 "무슨 일을 시켰던 세션인지" 를 되살린다.
  if (prev) {
    const p = document.createElement('div');
    p.className = 'prev';
    p.textContent = prev;
    el.appendChild(p);
  }
  el.title = '누르면 그 터미널 자리를 앞으로 불러옵니다';
  const close = () => el.remove();
  el.onclick = () => {
    close();
    focusSessionById(sessionId).then((ok) => {
      if (!ok) focusFailed();
    });
  };
  box.appendChild(el);
  setTimeout(close, TOAST_MS[phase] || TOAST_MS.idle);
}

function notifySession(s, phase, startedAt) {
  // 답변 대기는 기다리는 도구에 따라 갈린다(질문 / 계획 승인). 완료는 한 가지다.
  const label = phase === 'ask' ? ASK_LABEL[s.pendingTool] || NOTIFY_LABEL.ask : NOTIFY_LABEL[phase];
  const title = s.title || s.name;
  const folder = folderName(s.cwd);
  // 완료 알림에만 걸린 시간을 붙인다 — 답변 대기는 "얼마나 돌았나" 가 판단에 안 쓰인다.
  const took = phase === 'idle' ? tookText(startedAt) : null;
  // 답을 기다리는 알림에서 알고 싶은 것은 내가 뭐라고 시켰는지가 아니라 **저쪽이 뭘 묻는지** 다 —
  // 그게 지금 자리를 뜰지 말지를 가른다. 그래서 물음이 있으면 마지막 입력보다 앞세운다.
  // 완료 알림에는 물음이 없으므로(기다리는 게 없다) 그대로 마지막 입력을 쓴다.
  const prev = (phase === 'ask' && s.askQuestion) || s.lastPrompt || '';

  // "보이는가" 가 아니라 "보고 있는가" 로 가른다.
  // 탭이 보이기만 하면 화면 안 토스트로 보내던 때는, 보드를 보조 화면에 띄워 두면 탭이 늘
  // 보이는 상태라 알림이 전부 그쪽으로 갔다 — 눈은 주 화면에 있는데. 그래서 놓쳤다.
  // hasFocus() 는 그 창이 지금 활성 창일 때만 참이라 이 경우를 정확히 가른다.
  const canOs = window.Notification && Notification.permission === 'granted';
  const watching = document.visibilityState === 'visible' && document.hasFocus();
  if (watching || !canOs) {
    showToast(label, phase, title, folder, took, prev, s.sessionId);
    return;
  }
  // OS 알림은 제목·본문 두 칸뿐이라 배지를 대괄호로 붙이고 나머지는 본문에 줄로 담는다.
  const osTitle = `[${label}] ${title}`;
  const body = [took ? `${folder}  ${took}` : folder, prev].filter(Boolean).join('\n');
  try {
    // 같은 tag 로 덮으면 알림 센터에는 쌓이는데 **배너가 안 뜬다.** 규격상 renotify 로 다시
    // 알리게 할 수 있지만 윈도우 네이티브 알림에서는 그게 안 먹었다(실측: 센터에만 쌓임).
    // 그래서 tag 에 기대지 않는다 — 앞의 것을 직접 닫고 매번 새 알림으로 띄운다.
    // 닫아 주므로 알림 그림자가 쌓이지 않는 것은 그대로다.
    const prev = osNotifications.get(s.sessionId);
    if (prev) {
      try {
        prev.close();
      } catch {
        // 이미 닫혔거나 사라진 알림 — 그냥 넘어간다
      }
    }
    const n = new Notification(osTitle, { body, icon: '/icon-192.png' });
    osNotifications.set(s.sessionId, n);
    n.onclick = async () => {
      n.close();
      // window.focus() 를 먼저 부르지 않는다. 알림을 누른 뜻은 "그 세션으로 가겠다" 이지
      // "보드를 보겠다" 가 아닌데, 브라우저를 앞으로 당겨 두면 뒤늦게 오는 터미널 포커스가
      // 그 뒤에 가리거나 아예 밀린다 — 화면에는 보드만 뜬 것처럼 보인다.
      if (await focusSessionById(s.sessionId)) return;
      focusFailed();
    };
  } catch {
    // 알림을 못 띄워도 보드는 그대로 돌아야 한다. 탭을 다시 보면 토스트로 남아 있게 한다.
    showToast(label, phase, title, folder, took, prev, s.sessionId);
  }
}

// 단계가 **바뀐** 세션만 고른다. 매번 같은 상태를 다시 알리지 않기 위해서다.
// 기준은 알림이 꺼져 있어도 계속 갱신한다 — 안 그러면 켠 직후에 그동안 쌓인 변화가 한꺼번에 나온다.
function noteSessionPhases(list) {
  const now = new Map(list.map((s) => [s.sessionId, sessionPhase(s)]));
  const before = lastPhases;
  lastPhases = now;

  // 작업 중으로 **들어서는 순간**만 시각을 적는다. 알림이 꺼져 있어도 적어 둔다 —
  // 안 그러면 켠 직후 첫 완료에 시간이 안 나온다.
  //
  // 처음 보는 세션(was === undefined)은 화면이 못 본 사이에 작업에 들어간 것이다.
  // 방금 뜬 세션일 수도 있고, 세션 파일을 쓰는 중이라 한 번 걸러졌다 돌아온 것일 수도 있다
  // (readSessions 가 그렇게 한다). 어느 쪽이든 지금을 시작으로 적으면 안 된다 —
  // 40분째 돌던 작업이 "3분 걸림" 으로 찍힌다.
  // 그래서 세션 파일이 알려 주는 statusUpdatedAt(상태가 바뀐 때)을 쓴다. 그게 곧 작업이 시작된 때다.
  // 보드를 막 열었을 때(before === null)는 아예 적지 않는다 — 그때는 전부 처음 보는 세션이라
  // 그동안 쌓인 것을 한꺼번에 알리지 않는 규칙과 맞춘다.
  if (before !== null) {
    const stamp = Date.now();
    for (const s of list) {
      if (now.get(s.sessionId) !== 'busy') continue;
      const was = before.get(s.sessionId);
      if (was === 'busy') continue; // 이미 세고 있다
      if (was !== undefined) {
        busySince.set(s.sessionId, stamp); // 바뀌는 순간을 직접 봤다
        continue;
      }
      // 없거나 미래면 모르는 것으로 둔다 — 시간 없이 알리는 편이 거짓 시간보다 낫다.
      const at = s.statusUpdatedAt;
      if (at && stamp - at >= 0) busySince.set(s.sessionId, at);
    }
  }

  if (notifyOn && before !== null) {
    for (const s of list) {
      const was = before.get(s.sessionId);
      // 처음 보는 세션은 기준만 잡는다 — 보드를 열자마자, 또는 세션이 뜨자마자 알리지 않는다.
      if (was === undefined) continue;
      const is = now.get(s.sessionId);
      if (was === is) continue;
      if (is === 'ask') notifySession(s, 'ask');
      else if (is === 'idle' && was === 'busy') notifySession(s, 'idle', busySince.get(s.sessionId));
    }
  }

  // 알림이 시각을 다 쓴 뒤에 치운다. 사라진 세션도 여기서 함께 빠진다(무한정 쌓이지 않게).
  for (const id of [...busySince.keys()]) {
    if (now.get(id) !== 'busy') busySince.delete(id);
  }
}

function applyNotify() {
  $('#notify').textContent = `알림: ${notifyOn ? '켬' : '끔'}`;
  $('#notify').classList.toggle('on', notifyOn);
}
applyNotify();
$('#notify').onclick = async () => {
  if (notifyOn) {
    notifyOn = false;
    localStorage.setItem('samwise-notify', 'off');
    applyNotify();
    return;
  }
  // 권한 요청은 **이 클릭 안에서** 불러야 한다 — 사용자 동작 밖의 요청은 브라우저가 무시한다.
  // (localhost 는 http 여도 신뢰 origin 이라 여기서 그대로 쓸 수 있다.)
  if (window.Notification && Notification.permission === 'default') {
    try {
      await Notification.requestPermission();
    } catch {
      // 옛 브라우저는 Promise 가 아니라 콜백식이다 — 권한이 안 잡히면 화면 토스트로만 알린다.
    }
  }
  notifyOn = true;
  localStorage.setItem('samwise-notify', 'on');
  applyNotify();
  if (window.Notification && Notification.permission === 'denied') {
    showError([
      '브라우저가 알림 권한을 막아 뒀습니다 — 주소창의 자물쇠에서 허용하면 탭이 가려져 있을 때도 알립니다. 그때까지는 보드 화면 안에서만 알립니다.',
    ]);
    return;
  }
  // 켜자마자 견본을 하나 띄운다. 이게 없으면 "켰는데 안 온다" 를 확인하려고 세션이 끝나기를
  // 기다려야 하고, 안 왔을 때 권한·창 종류·OS 설정 중 어디서 막혔는지 가릴 수가 없다.
  // 일부러 OS 알림으로 보낸다(보고 있는 중이어도) — 확인하려는 것이 그 경로이기 때문이다.
  if (window.Notification && Notification.permission === 'granted') {
    try {
      const n = new Notification('samwise 알림을 켰습니다', {
        body: '이렇게 뜹니다. 세션이 답을 기다리거나 일을 마치면 알려 드립니다.',
        tag: 'samwise-notify-test',
        icon: '/icon-192.png',
      });
      n.onclick = () => n.close();
    } catch {
      showError([
        '이 창에서는 윈도우 알림을 띄우지 못했습니다 — 보드 화면 안에서만 알립니다.',
      ]);
    }
  } else {
    showError([
      '알림 권한이 아직 없어 보드 화면 안에서만 알립니다 — 주소창의 자물쇠에서 허용해 주세요.',
    ]);
  }
};

$('#capture').onsubmit = async (e) => {
  e.preventDefault();
  const input = $('#capture-text');
  const text = input.value.trim();
  if (!text) return;
  const data = await api('POST', '/api/inbox', { text });
  if (data) {
    input.value = '';
    apply(data);
  }
};

load();
setInterval(poll, POLL_MS);

// 서명은 **자료가 바뀔 때만** 다시 그린다. 그런데 화면에는 시간이 흐르기만 해도 바뀌어야 하는 글이
// 있다 — 카드의 "N분 전"(ago), 게이지의 "3시간 뒤 초기화"(untilText). 서명에 시간 의존 값이
// 하나도 없으므로 조용한 세션의 "5분 전" 은 그 세션에 실제 변화가 생길 때까지 그대로 굳는다.
// (예전에는 rate.at 이 폴링마다 달라져 우연히 이 몫을 했는데, 그것이 상시 배너의 원인이라 뺐다.)
//
// 그래서 시간 경과 전용으로 따로 두되, **render() 를 부르지 않는다.** 화면을 다시 만들면
// 서랍에서 읽던 자리가 맨 위로 튀고(도움말 서랍이 같은 이유로 이미 다시 그리기를 막고 있다),
// 작업 중 카드의 테두리 빛이 처음 각도로 되돌아가고, 드래그해 골라 둔 글자와 키보드 포커스가
// 사라진다. 시간 글자만 제자리에서 고쳐 쓴다.
const RELATIVE_TICK_MS = 60_000;

// 갱신을 미뤄 둔 동안(pendingState)에도 그대로 센다. 표식에 든 것은 **절대 시각**이라
// 스냅샷이 낡아도 "몇 분 전인가" 는 스스로 옳다 — 낡은 것은 어느 사건을 가리키느냐뿐이다.
// 여기서 멈추면 오히려 틀려진다: 게이지의 "3시간 뒤 초기화" 는 밀린 갱신과 아무 상관없는
// 값인데 세 시간 뒤에도 그대로 남고, 던져넣기 칸에 커서를 둔 채 자리를 비우면
// (editing() 이 계속 참이라 pendingState 가 안 풀린다) 보드 전체의 시계가 무한정 멎는다.
function tickRelativeTimes() {
  // 값이 그대로면 손대지 않는다. textContent 는 같은 글자를 넣어도 텍스트 노드를 갈아치워서,
  // 그것만으로 드래그해 골라 둔 글자가 풀린다("3일 전" 은 하루 내내 같은 값이다).
  const put = (el, next) => {
    if (el.textContent !== next) el.textContent = next;
  };
  document.querySelectorAll('[data-ago]').forEach((el) => {
    const ms = Number(el.dataset.ago);
    if (!ms) return;
    put(el, `${el.dataset.agoPrefix || ''}${ago(ms) || ''}${el.dataset.agoSuffix || ''}`);
  });
  document.querySelectorAll('[data-until]').forEach((el) => {
    const sec = Number(el.dataset.until);
    if (sec) put(el, untilText(sec));
  });
  // 글이 아니라 도움말에 붙는 나이(ctx 링). put 을 못 쓰므로 따로 다룬다.
  document.querySelectorAll('[data-ctx-at]').forEach((el) => {
    const at = Number(el.dataset.ctxAt);
    if (!at) return;
    const next = ctxTitle(at);
    if (el.title !== next) el.title = next;
  });
}
setInterval(tickRelativeTimes, RELATIVE_TICK_MS);
