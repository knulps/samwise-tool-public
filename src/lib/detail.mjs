// src/lib/detail.mjs
// 세부 파일(항목 본문)의 위치 규칙 하나로 통일한다.
// 기본은 items/<slug>.md, 폴더로 승격된 항목(items/<slug>/)은 그 안의 note.md.
import fs from 'node:fs';
import path from 'node:path';
import { itemsDir } from './config.mjs';

export function detailPath(bucket, slug) {
  const dir = path.join(itemsDir(bucket), slug);
  try {
    if (fs.statSync(dir).isDirectory()) return path.join(dir, 'note.md');
  } catch {
    // 폴더 없음 — 파일형
  }
  return path.join(itemsDir(bucket), `${slug}.md`);
}

// 세부 파일에 진행 표식(조사·프로토타입·반영)이 이미 쌓였는지. 웹 보드가 몇 초마다 물으므로
// mtime·크기가 그대로면 다시 읽지 않는다.
const sectionCache = new Map(); // path -> { mtimeMs, size, flags }

// 줄 머리의 마크다운 헤더만 인정 — 본문에 스친 언급("## 조사같은건아님")은 세지 않는다.
const RESEARCHED = /^## 조사(\s|\(|$)/m;
const PROTOTYPED = /^## 프로토타입(\s|\(|$)/m;
// 반영: 그 결과를 실제 프로젝트에 옮긴 기록. 카드의 `✓ 반영됨` 배지가 이걸 본다.
const APPLIED = /^## 반영(\s|\(|$)/m;

export function detailSections(bucket, slug) {
  const p = detailPath(bucket, slug);
  let st;
  try {
    st = fs.statSync(p);
  } catch {
    return { researched: false, prototyped: false, applied: false };
  }
  const hit = sectionCache.get(p);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.flags;

  let flags = { researched: false, prototyped: false, applied: false };
  try {
    const text = fs.readFileSync(p, 'utf8');
    flags = {
      researched: RESEARCHED.test(text),
      prototyped: PROTOTYPED.test(text),
      applied: APPLIED.test(text),
    };
  } catch {
    // 읽기 실패 — 표식 없음으로 둔다(캐시에 넣지 않아 다음에 다시 시도한다).
    return flags;
  }
  sectionCache.set(p, { mtimeMs: st.mtimeMs, size: st.size, flags });
  return flags;
}

// 세부 파일이 마지막으로 바뀐 표식. 위 플래그는 "있다/없다" 만 알려 주므로, 이미 반영된
// 항목에 반영을 한 번 더 하면(`## 반영` 이 하나 더 붙어도 applied 는 true 그대로) 보드가
// 달라진 것을 알 길이 없다 — 레지스트리 rev 도 세부 파일 append 로는 안 움직인다.
// 그 자리를 이 값이 메운다. 내용 해시가 아니라 mtime+크기다 — 5초마다 물으므로 파일을
// 다시 읽지 않는다. 같은 밀리초에 덧붙어 mtime 이 안 움직여도 크기가 달라져 잡힌다.
export function detailStamp(bucket, slug) {
  try {
    const st = fs.statSync(detailPath(bucket, slug));
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return null; // 파일 없음 — 생길 때 null 에서 값으로 바뀌어 그 자체가 변화 신호가 된다
  }
}

// 읽기 전용. 없으면 body 가 null 이다 — ensureDetail 과 달리 파일을 만들지 않는다.
// 보드가 항목을 열어 보는 것만으로 빈 세부 파일이 생기면, 아직 아무것도 안 쓴 항목이
// "쓴 항목" 으로 뒤바뀌고 그 파일은 지워 줄 사람이 없다.
export function readDetail(bucket, slug) {
  const p = detailPath(bucket, slug);
  try {
    return { body: fs.readFileSync(p, 'utf8'), path: p };
  } catch {
    return { body: null, path: p };
  }
}

export function ensureDetail(bucket, slug, title) {
  const p = detailPath(bucket, slug);
  if (!fs.existsSync(p)) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, `# ${title}\n`, 'utf8');
  }
  return p;
}
