// src/lib/sessions.mjs
// Claude Code 가 남기는 기록을 읽기만 한다. 절대 쓰지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readTitles } from './titles.mjs';
import { readPins } from './pins.mjs';
import { readStats } from './stats.mjs';

export function claudeHome() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

// 프로세스 생존 확인. 신호 0 은 아무 일도 하지 않고 존재만 본다.
// EPERM 은 "있는데 내 권한 밖" 이므로 살아 있는 것으로 친다.
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// C:\Projects\demo_dashboard -> C--Projects-demo-dashboard
export function encodeProjectDir(cwd) {
  return String(cwd).replace(/[:\\/._]/g, '-');
}

// 같은 폴더를 가리키는 서로 다른 철자(구분자·끝 역슬래시·대소문자)를 한 모양으로 모은다.
// isUnder 가 쓰고, serve.mjs 의 반영 기록도 같은 것을 써야 한다 — 폴더를 열쇠로 삼는 쪽이
// 여기와 다른 방식으로 정규화하면 `C:\proj` 와 `c:/proj/` 가 서로 다른 자리가 된다.
export const normPath = (p) => String(p).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

export function isUnder(cwd, root) {
  const a = normPath(cwd);
  const b = normPath(root);
  return a === b || a.startsWith(b + '\\');
}

// 두 폴더가 같은 저장소를 건드리는가 — 어느 쪽이 어느 쪽을 품든 겹친 것이다.
// "두 세션이 같은 저장소를 동시에 고친다" 는 방향이 없는 관계인데 isUnder 는 한쪽만 본다.
// 저장소 뿌리(`C:\repo`)에 세션이 떠 있고 항목의 작업 폴더가 그 하위(`C:\repo\web`)면
// isUnder(뿌리, 하위) 가 거짓이라 잠자코 둘째 세션이 뜬다 — 그런데 드롭다운에 오르는
// 폴더 목록(knownProjects)에는 바로 그런 하위 폴더가 그대로 들어 있다.
// 겹치지 않는 남남(`C:\a` 와 `C:\b`)은 여전히 거짓이다 — 넓게 잡으면 멀쩡한 반영이 막힌다.
export function overlaps(a, b) {
  return isUnder(a, b) || isUnder(b, a);
}

// 세션이 지금 무슨 일을 하고 있는지 한 줄. statusline 과 같은 값을 쓴다 —
// Claude Code 가 세션마다 만드는 ai-title 을 먼저 보고, 없으면 마지막 사용자 입력.
// 기록은 계속 덧붙으므로 파일 끝쪽만 읽는다.
const TAIL_BYTES = 256 * 1024;

export function sessionTitle(cwd, sessionId, titles = readTitles()) {
  const manual = titles[sessionId];
  if (manual) return String(manual).trim();
  return tailInfo(cwd, sessionId).title;
}

// 5초마다 다시 읽힌다. 파일이 안 바뀌었으면 최대 256KB 를 다시 읽을 이유가 없다.
const titleCache = new Map(); // file -> { mtimeMs, size, title, pendingTool, askQuestion, lastPrompt }

const NO_TAIL = { title: null, pendingTool: null, askQuestion: null, lastPrompt: null };

// 기록 끝에서 뽑는 것 넷 — 제목, "답을 기다리는 tool_use" 와 그 물음, 마지막 사람 입력.
// 한 번 읽어 같이 뽑는다.
function tailInfo(cwd, sessionId) {
  const file = path.join(claudeHome(), 'projects', encodeProjectDir(cwd), `${sessionId}.jsonl`);
  try {
    const st = fs.statSync(file);
    const hit = titleCache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit;
    const lines = readTailLines(file);
    let info = NO_TAIL;
    if (lines) {
      const pending = pendingFrom(lines);
      const lastPrompt = lastPromptFrom(lines);
      info = {
        title: titleFrom(lines),
        pendingTool: pending.tool,
        askQuestion: pending.question,
        // "1" 로만 답한 것은 그 자체로는 아무것도 안 알려 준다 — 무엇을 골랐는지까지 붙인다.
        lastPrompt: resolvePick(lines, lastPrompt),
      };
    }
    titleCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, ...info });
    return info;
  } catch {
    return NO_TAIL;
  }
}

function readTailLines(file) {
  let text;
  let truncated = false;
  let fd;
  try {
    const size = fs.statSync(file).size;
    const start = Math.max(0, size - TAIL_BYTES);
    truncated = start > 0;
    const len = size - start;
    if (len <= 0) return null;
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(len);
    const n = fs.readSync(fd, buf, 0, len, start);
    text = buf.subarray(0, n).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // 이미 닫힘
      }
    }
  }

  // 파일 앞부분부터 읽었으면 첫 줄도 온전하다. 뒤에서 잘라 읽었을 때만 버린다.
  const all = text.split('\n');
  return truncated ? all.slice(1) : all;
}

function titleFrom(lines) {
  let lastPrompt = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || !line.includes('"ai-title"') && !line.includes('"last-prompt"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o.type === 'ai-title' && o.aiTitle) return String(o.aiTitle).replace(/\s+/g, ' ').trim();
    if (o.type === 'last-prompt' && !lastPrompt && o.lastPrompt) {
      lastPrompt = String(o.lastPrompt).replace(/\s+/g, ' ').trim();
    }
  }
  return lastPrompt || null;
}

// 마지막으로 사람이 넣은 말. 카드가 커진 만큼 제목만으로는 자리가 비어서, 남는 자리를 이것으로 채운다.
// titleFrom 과 같은 'last-prompt' 기록을 보지만 쓰임이 다르다 — 저기서는 제목이 없을 때의 대타이고,
// 여기서는 제목과 별개로 보여 줄 본문이다(그래서 제목과 같으면 readSessions 가 버린다).
function lastPromptFrom(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || !line.includes('"last-prompt"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o.type === 'last-prompt' && o.lastPrompt) {
      // 카드에 3줄만 보이므로 길게 실어 나를 이유가 없다.
      return String(o.lastPrompt).replace(/\s+/g, ' ').trim().slice(0, 200);
    }
  }
  return null;
}

// 제목이 곧 마지막 입력이면(자동 제목이 없어 대타로 쓰인 경우) 같은 말을 두 번 보일 이유가 없다.
// titleFrom 은 안 자르고 lastPromptFrom 은 200자에서 자르므로 그냥 비교하면 긴 입력이 안 걸린다 —
// 자른 쪽으로 시작하는지를 본다. 다만 짧은 입력에 startsWith 를 쓰면 반대로 오탐이 난다
// ("계속" 입력 + "계속 진행: …" 제목). 그래서 짧을 때는 정확히 같을 때만 버린다.
const PREFIX_MIN = 8;

function dedupePrompt(lastPrompt, title) {
  if (!lastPrompt) return null;
  if (!title) return lastPrompt;
  if (lastPrompt.length < PREFIX_MIN) return title === lastPrompt ? null : lastPrompt;
  return title.startsWith(lastPrompt) ? null : lastPrompt;
}

// 화면에 떠 있는 물음을 한 줄로. 답을 기다리는 순간에 알고 싶은 것은 내가 뭐라고 했는지가
// 아니라 **저쪽이 뭘 묻는지** 다 — 그게 지금 가야 하는지 마는지를 가른다.
const QUESTION_MAX = 200;

// 굵게(`**`)·감싸는 백틱·머리표(`#`, `-`)는 화면에서 꾸밈으로 읽히지만
// 한 줄짜리 알림으로 옮기면 글자만 어지럽힌다.
function stripMarkup(s) {
  return String(s)
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .trim();
}

function clip(s, max = QUESTION_MAX) {
  const t = String(s).replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  // 잘렸다는 것을 밝힌다 — 물음이 잘린 채 온전한 문장처럼 읽히면 딴 뜻으로 읽힌다
  // ("…를 지울까요, 아니면 남길까요?" 가 "…를 지울까요" 로 보이는 식).
  // 짝으로 한 글자를 이루는 자리(이모지 등)에서 앞짝만 남으면 깨진 글자가 되므로 한 칸 더 뗀다.
  const code = t.charCodeAt(max - 1);
  const end = code >= 0xd800 && code <= 0xdbff ? max - 1 : max;
  return t.slice(0, end) + '…';
}

// 도구 입력이 통째로 안 읽힌 채 원문 문자열로만 남는 일이 있다(실측: AskUserQuestion 117건 중 4건).
// 물음은 그 안에 그대로 들어 있으므로 건져 낸다 — 안 그러면 하필 그때만 알림이 빈손이 된다.
// 원문이 중간에 잘려 통째로는 못 읽히는 경우까지 있어, 실패하면 첫 물음만 집어 온다.
function rescueInput(input) {
  const raw = input && input.__unparsedToolInput && input.__unparsedToolInput.raw;
  if (typeof raw !== 'string') return null;
  try {
    const o = JSON.parse(raw);
    if (o && typeof o === 'object') return o;
  } catch {
    // 아래에서 첫 물음만 건진다
  }
  const hit = /"question"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(raw);
  if (!hit) return null;
  try {
    return { questions: [{ question: JSON.parse(hit[1]) }] };
  } catch {
    return null;
  }
}

function questionFrom(tool) {
  let input = tool && tool.input;
  if (!input || typeof input !== 'object') return null;
  if (input.__unparsedToolInput) input = rescueInput(input) || input;
  if (tool.name === 'AskUserQuestion') {
    // 도구 입력이 깨진 채 남는 일이 있어 물음 자리에 글 아닌 것이 올 수 있다.
    // 그대로 찍으면 알림 본문이 "[object Object]" 가 된다.
    const qs = (Array.isArray(input.questions) ? input.questions : []).filter((q) => q && typeof q.question === 'string');
    if (!qs.length) return null;
    const head = clip(qs[0].question);
    if (!head) return null;
    // 한 번에 여러 개를 묻는 일이 흔하다. 첫 물음만 싣되 몇 개가 더 있는지는 밝힌다 —
    // 한 번만 답하면 되는 줄 알고 갔다가 되돌아오는 일을 막는다.
    return qs.length > 1 ? `${head} (외 ${qs.length - 1}개)` : head;
  }
  if (tool.name === 'ExitPlanMode') {
    // 계획 승인은 물음이 따로 없다 — 계획 자체가 물음이라 그 첫 줄(대개 제목)을 쓴다.
    if (typeof input.plan !== 'string') return null;
    const first = input.plan.split('\n').map((l) => l.trim()).find(Boolean);
    return first ? clip(stripMarkup(first)) || null : null;
  }
  return null;
}

const NO_PENDING = Object.freeze({ tool: null, question: null });

// 세션이 사용자의 답을 기다리며 멈춰 있는가 — 기록 끝을 거슬러 올라가며 본다.
//  - 마지막 알맹이가 assistant 의 tool_use 인데 짝이 되는 tool_result 가 아직 없다
//    → 그 도구 이름과 물음을 돌려준다 (AskUserQuestion 이면 화면에 질문이 떠 있는 것).
//  - 텍스트로 끝났거나 사용자 기록(입력·도구 결과)이 마지막이면 기다리는 게 없다.
//  - 곁가지(sidechain·서브에이전트) 기록은 본 세션의 상태가 아니다.
function pendingFrom(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || !line.includes('"assistant"') && !line.includes('"user"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o.isSidechain) continue;
    if (o.type === 'assistant') {
      const c = o.message && o.message.content;
      if (!Array.isArray(c)) continue;
      const tools = c.filter((b) => b && b.type === 'tool_use');
      if (tools.length) {
        const tool = tools[tools.length - 1];
        return { tool: tool.name || null, question: questionFrom(tool) };
      }
      if (c.some((b) => b && b.type === 'text')) return NO_PENDING;
      // thinking 뿐인 줄 — 더 거슬러 올라간다.
    } else if (o.type === 'user' && !o.isMeta) {
      return NO_PENDING;
    }
  }
  return NO_PENDING;
}

// ---- 번호로만 답했을 때, 그 번호가 고른 것 ----
// "1" 만 남으면 미리보기가 아무것도 안 알려 준다. 그 번호가 무엇을 골랐는지는
// 바로 앞 차례에 저쪽이 늘어놓은 목록에 있다.

// 한 글자 또는 두 자리 수. "316"(진짜 답)이나 "ok"(진짜 답)까지 번호로 보지 않으려는 선이다.
const PICK_TOKEN = /^(?:[0-9]{1,2}|[A-Za-z])$/;
// 앞 차례를 얼마나 거슬러 올라갈지. 실측으로 중앙값 4줄, 최대 10줄이라 넉넉한 값이다.
const PICK_LOOKBACK = 40;
const LABEL_MAX = 40;

function pickTokens(value) {
  const parts = String(value).split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.length || parts.length > 4) return null;
  return parts.every((p) => PICK_TOKEN.test(p)) ? parts : null;
}

// 선택지를 늘어놓는 꼴은 셋이다 — 어느 하나만 보면 그 꼴을 안 쓴 날 미리보기가 빈손이 된다.
//   "1. **완전 삭제** — 권장…" / "- **A. 기존 지표의 추이만** — …"   목록
//   "## (B) `opacity:0` 으로 재시도 — …"                            머리글
//   "| **A** | 지금 develop 것만 | 낮음 |"                           표
const MARKERS = [
  ['list', /^([ \t]*)(?:[-*+][ \t]+)?(?:\*\*)?([0-9]{1,2}|[A-Za-z])(?:\*\*)?[.)][ \t]+(.+)$/],
  ['paren', /^([ \t]*)(?:#{1,6}[ \t]+)?\(([0-9]{1,2}|[A-Za-z])\)[ \t]*(.+)$/],
  // 칸 안쪽은 탐욕으로 한 번에 먹는다. 게으른 `[^|]+?` 뒤에 `[ \t]*` 를 두면 둘 다 공백을 먹어
  // 어디서 끊을지가 모호해지고, 닫는 세로줄이 없는 줄에서 되짚기가 폭발한다
  // (실측: 공백 6천 칸 한 줄에 40초. readSessions 는 한 줄로 도는 코드라 보드가 통째로 선다).
  // 앞뒤 공백은 cleanLabel 이 어차피 떼므로 캡처에 붙어 와도 결과는 같다.
  ['table', /^([ \t]*)\|[ \t]*(?:\*\*)?([0-9]{1,2}|[A-Za-z])(?:\*\*)?[ \t]*\|([^|]+)\|/],
];

function markerOf(line) {
  for (const [kind, re] of MARKERS) {
    const m = re.exec(line);
    if (m) return { kind, indent: m[1].length, token: m[2], label: m[3] };
  }
  return null;
}

// 줄 하나씩 보면 안 된다. 한 글 안에 번호줄은 여기저기 나온다 — 코드펜스 안 예시, 선택지 설명에
// 딸린 하위 단계, 목록 뒤 "참고:" 한 줄. 이것들은 구조상 고를 수 있는 것이 아닌데 생김새가 같다.
// 그래서 **덩어리** 로 묶어 놓고 고른다.
//  - 코드펜스 안은 아예 들어낸다.
//  - 같은 번호가 다시 나오면 거기서 새 덩어리가 시작된 것이다.
//
// 깊이 들여쓴 줄이 앞 항목의 하위인지 새 물음인지는 **부모가 뒤에서 이어지는가** 로 가른다.
// 사이에 설명이 몇 줄 끼든 뒤에 부모가 같은 자리에서 이어지면 그 사이 것은 부모의 일부이고,
// 안 이어지면 앞 목록은 거기서 끝난 것이라 들여쓴 쪽이 물음이다.
// (거리로 재던 때는 둘 다 틀렸다 — 설명이 긴 하위 목록을 새 선택지로 올리거나, 코드펜스를
//  사이에 두면 거리가 0 으로 남아 새 물음을 하위로 삼켰다.)
function optionBlocks(text) {
  const marks = [];
  let inFence = false;
  for (const line of text.split('\n')) {
    if (/^[ \t]*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const mk = markerOf(line);
    if (mk) marks.push(mk);
  }

  // "부모가 뒤에서 이어지는가" 는 자리마다 뒤를 다시 훑으면 마커 수의 제곱으로 불어난다.
  // 꼴·들여쓰기별로 **번호마다 마지막 자리**만 적어 둔다 — 뒤에 안 쓴 번호가 하나라도 있으면
  // 그 번호의 마지막 자리는 반드시 지금 자리 뒤이므로, 이것만 봐도 판정이 같다.
  // 훑는 길이가 서로 다른 번호 수(최대 162 — 한 자리 10 + 두 자리 100 + 영문자 52)로 갇힌다.
  const atKey = new Map(); // "꼴|들여쓰기" -> Map(번호 -> 마지막 자리)
  marks.forEach((m, i) => {
    const k = `${m.kind}|${m.indent}`;
    let byToken = atKey.get(k);
    if (!byToken) atKey.set(k, (byToken = new Map()));
    byToken.set(m.token, i);
  });

  const blocks = [];
  let cur = null;
  for (let i = 0; i < marks.length; i++) {
    const mk = marks[i];
    if (cur && mk.indent > cur.indent) {
      // 이어진다는 것은 **아직 안 쓴 번호로** 이어진다는 뜻이다. 글 끝에 관계없는 목록이
      // 하나만 더 있어도 그걸 부모로 치면 사이의 진짜 물음이 통째로 삼켜진다.
      const byToken = atKey.get(`${cur.kind}|${cur.indent}`);
      let resumes = false;
      if (byToken) {
        for (const [token, at] of byToken) {
          if (at > i && !cur.map.has(token)) {
            resumes = true;
            break;
          }
        }
      }
      if (resumes) continue; // 부모가 이어진다 — 그 항목의 하위다
    }
    const goesOn = cur && mk.kind === cur.kind && mk.indent === cur.indent && !cur.map.has(mk.token);
    if (!goesOn) {
      cur = { kind: mk.kind, indent: mk.indent, map: new Map() };
      blocks.push(cur);
    }
    cur.map.set(mk.token, mk.label);
  }
  return blocks;
}

// 이름 뒤에 붙는 설명은 뗀다 — 알림 한 줄에 담을 것은 "무엇을 골랐나" 까지다.
function cleanLabel(raw) {
  // 공백을 먼저 한 칸으로 눌러 놓고 가른다. 안 그러면 아래 정규식의 `\s+` 두 개가 같은 공백
  // 덩어리를 두고 다퉈, 공백이 길게 이어질 때 되짚기가 폭발한다(실측: 6만 칸에 2.5초).
  // clip 이 어차피 눌러 버리므로 결과는 같다.
  const flat = stripMarkup(raw).replace(/\s+/g, ' ');
  const label = flat.split(/ [—–] | --? /)[0].trim();
  return label ? clip(label, LABEL_MAX) : null;
}

// 선택지를 골라 주면 사람이 친 입력이 아니라 도구 결과로 남아 여기까지 오지 않는다(실측 11건 중 0건).
// 다만 화면의 목록을 보고 번호를 손으로 쳐 넣으면 이 길로 온다. AskUserQuestion 은 선택지를
// 1번부터 차례로 보여 주므로 그 자리 번호로 이름을 찾는다 — 글에서 긁어내는 것보다 정확하다.
// 도구 입력을 한 모양으로 꺼낸다 — 원문만 남은 경우까지 같은 자리에서 건진다.
function askInput(tool) {
  if (!tool || tool.name !== 'AskUserQuestion') return null;
  const input = tool.input;
  if (!input || typeof input !== 'object') return null;
  return input.__unparsedToolInput ? rescueInput(input) || input : input;
}

// 그 물음이 **고를 것을 내놓았나**. 선택지 없이 그냥 묻기도 한다(자유 응답) — 그때 온 숫자는
// 고른 번호가 아니라 진짜 답이라, 못 읽었다고 비우면 멀쩡한 입력을 잃는다.
function offeredOptions(tool) {
  const input = askInput(tool);
  const qs = input && Array.isArray(input.questions) ? input.questions : [];
  return qs.some((q) => q && Array.isArray(q.options) && q.options.length >= 2);
}

function optionLabelsFrom(tool, picks) {
  const input = askInput(tool);
  if (!input) return null;
  const qs = (Array.isArray(input.questions) ? input.questions : []).filter((q) => q && q.question);
  // 한 번에 여러 개를 물었으면 그 번호가 어느 물음 것인지 알 수 없다 — 지어내느니 비운다.
  if (qs.length !== 1 || !Array.isArray(qs[0].options) || qs[0].options.length < 2) return null;
  const opts = qs[0].options;
  const labels = picks.map((p) => {
    const n = Number(p);
    const o = Number.isInteger(n) && n >= 1 && n <= opts.length ? opts[n - 1] : null;
    return o && o.label ? cleanLabel(String(o.label)) : null;
  });
  return labels.every(Boolean) ? labels : null;
}

// 사람이 답한 것은 **글 끝에 놓인** 목록이다(실측: 목록을 담은 글 220건 중 12건이 목록을 둘 이상
// 담는데, "지금까지 한 것" 을 늘어놓고 나서 물어보는 꼴이라 뒤엣것이 물음이다). 그래서 뒤에서부터
// 본다. 고른 번호가 **한 덩어리 안에 다 있어야** 한다 — 덩어리를 넘나들며 짜맞추면 실제로 있은
// 적 없는 짝이 나온다.
//
// 여기까지가 생김새로 할 수 있는 전부다. 남는 한계 — 늘어놓은 목록이 고르라는 것인지 그냥
// 적어 둔 것인지는 글의 뜻을 읽어야 갈린다. "1. 스키마 변경 / 2. 테스트 추가" 를 한 일로 적고
// "남은 오류는 몇 개인가요?" 를 물었는데 사람이 "1" 이라 답하면 `1 → 스키마 변경` 이 된다.
// 실제 기록에서는 0건이고(번호꼴 답 11건 모두 진짜 선택지가 앞에 있었다), 목록이 아예 없는
// 경우는 위에서 그대로 두므로 남는 것은 이 한 갈래뿐이다.
//
// 들여쓰기도 마찬가지다 — "항목에 딸린 하위 단계" 와 "들여쓴 새 물음" 은 생김새가 같다.
// 앞 항목들이 번호를 다 써버린 뒤의 하위 목록은 새 물음으로 오르고("1./2./3. 셋째" 밑의 들여쓴
// 목록), 반대로 부모가 안 쓴 번호로 이어지면 하위로 내려간다. 어느 쪽으로 맞춰도 반대편이
// 틀리며 실측은 양쪽 다 0건이다(글 11,436건 전수에서 판정이 갈린 것 0건).
function labelsFor(blocks, picks) {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    const has = picks.filter((p) => b.map.has(p)).length;
    // 고른 번호 일부만 있는 덩어리에 닿았다면 사람이 답한 것은 바로 이 덩어리인데 우리가
    // 다 못 읽은 것이다. 더 앞으로 가면 다른 목록에서 끌어와 있은 적 없는 짝을 짜맞추게 된다.
    if (has && has < picks.length) return null;
    // 고를 것이 하나뿐인 목록은 선택지가 아니다 — 각주·덧붙임이 그렇게 생겼다.
    if (!has || b.map.size < 2) continue;
    const labels = picks.map((p) => cleanLabel(b.map.get(p)));
    if (labels.every(Boolean)) return labels;
  }
  return null;
}

// 그 번호를 고를 수 있는 목록이 그 글에 있었나. "못 읽었다" 와 "애초에 고른 게 아니다" 를 가른다.
function hasOptionList(blocks, picks) {
  return blocks.some((b) => b.map.size >= 2 && picks.some((p) => b.map.has(p)));
}

// 한때는 되찾은 것을 파일마다 기억해 뒀다가, 사람이 친 줄이 꼬리 밖으로 밀려난 뒤에도 그걸 계속
// 보여 줬다(그렇게 하면 미리보기가 번호가 되는 시점의 58.6% 를 더 살릴 수 있었다).
// 그런데 같은 세션에서 **다른 물음에 같은 번호로** 답하는 일이 실제로 있다(실측: 한 세션에서
// "1" 을 세 번 쳤고 뜻은 셋 다 달랐다). 그 새 답의 줄은 꼬리 안에 12~44분만 머문다.
// 보드를 닫아 뒀거나 PC 가 자느라 그 사이 한 번도 안 읽으면, 새 답을 못 본 채 옛 이름을 내놓는다.
// 안 보고 지나간 사이에 무슨 일이 있었는지는 기록만으로 알 길이 없다 — 기억해 두는 방식으로는
// 못 막는다. 그래서 안 들고 있는다. 되살리는 몫을 잃는 대신 없던 선택을 지어내지 않는다.
//
// 돌려주는 값 셋 — 되찾은 이름(문자열), 있는 그대로 두라는 표(KEEP_RAW), 비우라는 null.
const KEEP_RAW = Symbol('keep-raw');

function resolvePick(lines, lastPrompt) {
  if (!lastPrompt || !pickTokens(lastPrompt)) return lastPrompt; // 번호 답이 아니면 손대지 않는다
  const got = chosenOptionFrom(lines, lastPrompt);
  if (got === KEEP_RAW) return lastPrompt;
  // 고른 번호인 줄은 아는데 무엇을 골랐는지 끝내 모르겠으면 "1" 을 그대로 두지 않는다 —
  // 그 한 글자는 알려 주는 게 없는데, "무슨 일을 시킨 세션인가" 를 되살리라고 만든 줄을 차지한다.
  return got;
}

function chosenOptionFrom(lines, value) {
  const picks = pickTokens(value);
  if (!picks) return null;

  // 사람이 그 번호를 친 줄에 자리를 잡는다. last-prompt 기록은 답한 뒤에도 계속 다시 적혀서,
  // 그 자리에서 거슬러 올라가면 한참 뒤 도구를 돌리던 대목에 닿아 엉뚱한 것을 집는다.
  // 닫는 따옴표는 일부러 뺀다. 걸러내는 문자열이 아래 견줌(공백을 봐준다)보다 빡빡하면
  // 답 끝에 공백 한 칸만 붙어도 그 줄을 통째로 못 보고 "밀려났다" 로 잘못 읽는다 —
  // 그러면 기억해 둔 옛 답이 되살아난다. 넓게 걸러 두고 아래에서 정확히 가린다.
  const needle = `"content":${JSON.stringify(String(value)).slice(0, -1)}`;
  let anchor = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || !line.includes(needle)) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o.isSidechain || o.type !== 'user' || o.isMeta) continue;
    const c = o.message && o.message.content;
    if (typeof c !== 'string' || c.trim() !== String(value).trim()) continue;
    anchor = i;
    break;
  }
  if (anchor < 0) return null;

  // 그 바로 앞 차례에 저쪽이 늘어놓은 목록. 도구를 돌리던 중이면 물어본 것이 아니다.
  for (let i = anchor - 1; i >= 0 && i >= anchor - PICK_LOOKBACK; i--) {
    const line = lines[i];
    if (!line || !line.includes('"assistant"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o.isSidechain || o.type !== 'assistant') continue;
    const c = o.message && o.message.content;
    if (!Array.isArray(c)) continue;
    const text = c.filter((b) => b && b.type === 'text' && b.text).map((b) => b.text).join('\n');
    const tools = c.filter((b) => b && b.type === 'tool_use');
    const tool = tools.length ? tools[tools.length - 1] : null;
    if (!tool && !text.trim()) continue; // thinking 뿐인 줄

    // 선택지가 도구 안에 있으면 그것이 정본이다 — 한 차례에 글과 도구가 함께 실릴 수 있어서
    // 글을 먼저 보면 목록이 없다고 읽고 번호만 남긴다.
    const picked = optionLabelsFrom(tool, picks);
    if (picked) return `${value} → ${picked.join(' + ')}`;
    // 고를 것을 내놓은 자리였으면 고른 번호인 것은 분명한데 못 읽은 것이라 비운다.
    // 선택지 없이 그냥 물었으면(자유 응답) 그 답은 고른 번호가 아니라 진짜 답이라 그대로 둔다.
    const asked = offeredOptions(tool);
    if (!text.trim()) {
      // 물어본 것이 아니라 도구를 돌리던 중이었다면 이 값은 고른 번호가 아니라 사람이 그냥 한 말이다.
      return asked ? null : KEEP_RAW;
    }
    // 덩어리 나누기는 한 번만 한다 — 되찾기와 "목록이 있었나" 가 같은 것을 본다.
    const blocks = optionBlocks(text);
    // 하나라도 못 찾으면 통째로 접는다 — 고른 것 일부만 보이면 안 보이느니만 못하다.
    const labels = labelsFor(blocks, picks);
    if (labels) return `${value} → ${labels.join(' + ')}`;
    // 고를 목록이 아예 없었으면 애초에 번호를 고른 것이 아니다 — 개수를 묻고 "3" 이라 답한 것이다.
    // 사람이 실제로 넣은 말이므로 비우지 않는다. 목록은 있는데 못 읽은 경우만 비운다.
    return asked || hasOptionList(blocks, picks) ? null : KEEP_RAW;
  }
  return null;
}

function toMs(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    if (!Number.isNaN(t)) return t;
  }
  return null;
}

// stats 를 인자로 받는 이유: getState 가 rate 를 쓰려고 이미 한 번 읽는다.
// 안 넘기면 5초마다 도는 폴링이 같은 폴더를 두 번 훑고 파일마다 JSON.parse 를 두 번 한다.
export function readSessions(stats = readStats()) {
  const dir = path.join(claudeHome(), 'sessions');
  let files;
  try {
    files = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const titles = readTitles(); // 세션마다 다시 읽지 않는다
  const pins = readPins();
  const { bySession: ctxOf } = stats;
  const out = [];
  // 답을 골라 줘야 다음으로 가는 도구들. 다른 tool_use 는 그냥 일하는 중이다.
  const WAITING_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    let o;
    try {
      o = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    } catch {
      continue; // 쓰는 중이거나 깨진 파일 — 조용히 건너뛴다
    }
    if (!o || typeof o.pid !== 'number' || !o.sessionId || !o.cwd) continue;
    if (!alive(o.pid)) continue;
    // headless 일회성 실행(claude -p, 드레인 워커 등)도 세션 파일을 남긴다(실측: entrypoint 'sdk-cli').
    // 창도 없고 이어갈 대화도 아니라 목록의 목적(창 전환·이어가기)에 안 맞는다 — 이것만 걸러낸다.
    if (o.entrypoint === 'sdk-cli') continue;
    const tail = tailInfo(o.cwd, o.sessionId);
    const pendingTool = tail.pendingTool;
    const title = sessionTitle(o.cwd, o.sessionId, titles);
    out.push({
      sessionId: o.sessionId,
      pid: o.pid,
      cwd: o.cwd,
      name: o.name || String(o.sessionId).slice(0, 8),
      title,
      titleManual: Boolean(titles[o.sessionId]),
      pendingTool,
      // 화면에 떠 있는 물음 한 줄. 알림이 "무엇을 묻는지" 를 싣는 데 쓴다 —
      // 답변 대기 알림에서 정작 필요한 것은 내가 시킨 말이 아니라 저쪽이 묻는 말이다.
      askQuestion: tail.askQuestion,
      awaitingUser: WAITING_TOOLS.has(pendingTool),
      status: o.status || 'idle',
      // 숫자로 오지만 형식이 바뀔 수 있다. 문자열이면 화면에서 "NaN일 전" 이 되므로 미리 맞춘다.
      startedAt: toMs(o.startedAt),
      updatedAt: toMs(o.updatedAt),
      // 상태(busy/idle)가 바뀐 때. startedAt 은 터미널을 연 때라 "이 작업을 언제 시작했나" 와
      // 아무 상관이 없다(실측: 한쪽은 9시간 전, 이쪽은 55초 전). 완료 알림의 걸린 시간이 이걸 쓴다.
      statusUpdatedAt: toMs(o.statusUpdatedAt),
      // 사람이 찍은 중요도. 죽은 세션의 고정은 살아 있는 세션만 훑는 이 자리에서 저절로 걸러진다.
      pinned: pins[o.sessionId] !== undefined,
      pinnedAt: pins[o.sessionId] ?? null,
      // statusline 이 떨군 값. 훅을 안 붙였으면 null 이다(시간으로는 안 버린다 — stats.mjs 참고).
      ctxPct: (ctxOf[o.sessionId] || {}).ctxPct ?? null,
      // 언제 적힌 값인지. 화면이 "N시간 전 값" 으로 밝힌다 — 감추지 않는 대신 나이를 보여 준다.
      ctxAt: (ctxOf[o.sessionId] || {}).at ?? null,
      // 제목이 곧 마지막 입력이면(자동 제목이 없어 대타로 쓰인 경우) 같은 말을 두 번 보일 이유가 없다.
      // titleFrom 은 안 자르고 lastPromptFrom 은 200자에서 자르므로 그냥 비교하면 긴 입력이 안 걸린다 —
      // 자른 쪽으로 시작하는지를 본다(붙여넣은 스택 트레이스가 첫 프롬프트일 때 실제로 걸린다).
      // 짧은 입력("계속", "네")은 startsWith 로 보면 안 된다 — ai-title 이 우연히 그 글자로
      // 시작하기만 해도 미리보기가 통째로 사라진다. 짧을 때는 똑같을 때만 버린다.
      lastPrompt: dedupePrompt(tail.lastPrompt, title),
    });
  }
  out.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return out;
}

// 기록 파일의 수정 시각은 "마지막 작업"이 아니다. 사람이 손대지 않아도 기록이 덧붙어서,
// 사흘 전에 놓은 작업이 방금 한 것처럼 보인다(실측: 마지막 입력 8/3 07:08, 파일 수정 8/4 17:34).
// 그래서 마지막으로 **사람이 입력한** 기록의 시각을 본다.
const USER_SCAN_FILES = 5;

function lastUserAt(file) {
  let text;
  let truncated = false;
  let fd;
  try {
    const size = fs.statSync(file).size;
    const start = Math.max(0, size - TAIL_BYTES);
    truncated = start > 0;
    const len = size - start;
    if (len <= 0) return null;
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(len);
    const n = fs.readSync(fd, buf, 0, len, start);
    text = buf.subarray(0, n).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // 이미 닫힘
      }
    }
  }

  // 파일 앞부분부터 읽었으면 첫 줄도 온전하다. 뒤에서 잘라 읽었을 때만 버린다.
  const all = text.split('\n');
  const lines = truncated ? all.slice(1) : all;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || !line.includes('"user"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o.type !== 'user' || o.isMeta || !o.timestamp) continue;
    // 도구 결과는 사람이 친 게 아니다.
    if (o.message && JSON.stringify(o.message.content ?? '').includes('tool_result')) continue;
    const t = Date.parse(o.timestamp);
    if (!Number.isNaN(t)) return t;
  }
  return null;
}

// 그 폴더(하위 포함)에서 마지막으로 사람이 작업한 시각(ms). 없으면 null.
// 하위를 포함해야 세션 배지와 기준이 맞는다 — 세션은 isUnder 로 하위까지 잡는데
// 여기만 정확히 그 폴더만 보면, 하위에서 일한 항목의 시각이 비어 버린다.
// 하위 폴더가 수십 개인 프로젝트(worktree 를 많이 쓰는 경우)에서는 한 번에 100ms 가 넘는다.
// 5초마다 도는 갱신이 그때마다 서버를 멈추게 할 이유가 없다 — "며칠 전" 을 보여주는 값이라
// 잠깐 묵어도 된다.
const WORKED_TTL_MS = 30_000;
const workedCache = new Map(); // cwd -> { at, value }

export function lastWorkedAt(cwd) {
  const hit = workedCache.get(cwd);
  if (hit && Date.now() - hit.at < WORKED_TTL_MS) return hit.value;

  const roots = knownProjects()
    .map((p) => p.cwd)
    .filter((c) => isUnder(c, cwd));
  if (!roots.some((c) => isUnder(c, cwd) && isUnder(cwd, c))) roots.push(cwd);

  let best = null;
  for (const root of roots) {
    const t = lastWorkedAtExact(root);
    if (t !== null && (best === null || t > best)) best = t;
  }
  workedCache.set(cwd, { at: Date.now(), value: best });
  return best;
}

function lastWorkedAtExact(cwd) {
  const dir = path.join(claudeHome(), 'projects', encodeProjectDir(cwd));
  let files;
  try {
    files = fs.readdirSync(dir);
  } catch {
    return null;
  }

  // 폴더에 세션이 수십 개일 수 있다. 최근에 손댄 파일 몇 개만 본다.
  const recent = files
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => {
      try {
        return { f, m: fs.statSync(path.join(dir, f)).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.m - a.m)
    .slice(0, USER_SCAN_FILES);

  let max = null;
  for (const { f } of recent) {
    const t = lastUserAt(path.join(dir, f));
    if (t !== null && (max === null || t > max)) max = t;
  }
  return max;
}

// 기록 폴더 이름은 되돌릴 수 없다(구분자가 전부 '-' 로 뭉개진다).
// 그래서 기록 파일 안에서 실제 cwd 를 찾아 읽는다.
//
// 주의할 점 두 가지 — 실제 파일에서 확인했다:
//  - 한 줄이 8KB 를 훌쩍 넘는 기록이 있다(붙여넣은 diff 등).
//  - 첫 줄이 cwd 없는 큐 기록일 수 있다.
// 그래서 앞부분을 넉넉히 읽어 여러 줄을 훑는다.
const CWD_SCAN_BYTES = 256 * 1024;
const CWD_FIELD = /"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/;

function findCwd(file) {
  let fd;
  let text;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(CWD_SCAN_BYTES);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    text = buf.subarray(0, n).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // 이미 닫힘
      }
    }
  }

  // 온전한 줄부터 본다 — 이쪽이 확실하다.
  const lines = text.split('\n');
  const complete = text.endsWith('\n') ? lines : lines.slice(0, -1);
  for (const line of complete) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (typeof o.cwd === 'string' && o.cwd) return o.cwd;
    } catch {
      // 이 줄은 넘어간다
    }
  }

  // 온전한 줄이 하나도 없을 만큼 긴 기록이면 값만 집어낸다.
  const m = CWD_FIELD.exec(text);
  if (!m) return null;
  try {
    const v = JSON.parse(`"${m[1]}"`);
    return typeof v === 'string' && v ? v : null;
  } catch {
    return null;
  }
}

// 새로 만든 폴더(worktree 포함)가 서버를 다시 띄울 때까지 안 보이면 안 된다.
// 훑는 값이 비싸므로 캐시하되, 시간 제한을 둔다.
const PROJECTS_TTL_MS = 60_000;
let projectCacheAt = 0;
let projectCache = null;
export function clearProjectCache() {
  projectCache = null;
  workedCache.clear();
  titleCache.clear();
}

// 드롭다운용 폴더 목록. 폴더가 많아 서버가 사는 동안 한 번만 훑는다.
export function knownProjects() {
  if (projectCache && Date.now() - projectCacheAt < PROJECTS_TTL_MS) return projectCache;
  const root = path.join(claudeHome(), 'projects');
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const d of entries) {
    if (!d.isDirectory()) continue;
    const dir = path.join(root, d.name);
    let files;
    try {
      files = fs.readdirSync(dir);
    } catch {
      continue;
    }
    let newest = null;
    let newestAt = -1;
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue;
      try {
        const at = fs.statSync(path.join(dir, f)).mtimeMs;
        if (at > newestAt) {
          newestAt = at;
          newest = f;
        }
      } catch {
        // 건너뛴다
      }
    }
    if (!newest) continue;
    const cwd = findCwd(path.join(dir, newest));
    if (cwd) out.push({ cwd, lastWorkedAt: newestAt });
  }
  out.sort((a, b) => b.lastWorkedAt - a.lastWorkedAt);
  projectCache = out;
  projectCacheAt = Date.now();
  return out;
}
