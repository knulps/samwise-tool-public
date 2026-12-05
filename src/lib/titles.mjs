// src/lib/titles.mjs
// 사람이 직접 정한 세션 제목. statusline 과 보드가 **같은 파일**을 본다 —
// 따로 두면 statusline 은 새 제목을, '창 앞으로' 는 옛 제목을 찾아 서로 어긋난다.
import fs from 'node:fs';
import path from 'node:path';
import { samwiseHome } from './config.mjs';
import { withLock } from './lock.mjs';
import { writeFileAtomic } from './store.mjs';

export function titlesPath() {
  return path.join(samwiseHome(), 'session-titles.json');
}

// 파일이 없거나 깨졌으면 빈 것으로 본다 — 제목 하나 때문에 화면이 멈추면 안 된다.
export function readTitles() {
  try {
    const raw = fs.readFileSync(titlesPath(), 'utf8').trim();
    if (!raw) return {};
    const o = JSON.parse(raw);
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}

// 빈 제목을 주면 지운다(= 자동 제목으로 되돌린다).
export function setTitle(sessionId, title) {
  const id = String(sessionId ?? '').trim();
  if (!id) return { ok: false, status: 400, errors: ['empty-session-id'] };

  const t = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (t.length > 120) return { ok: false, status: 400, errors: ['too-long'] };

  // 읽고-고치고-쓰기다. 두 세션이 거의 동시에 제목을 정하면
  // 나중 쓰기가 먼저 저장된 다른 세션의 제목을 지운다.
  withLock(titlesPath(), () => {
    const map = readTitles();
    if (t) map[id] = t;
    else delete map[id];

    fs.mkdirSync(samwiseHome(), { recursive: true });
    // 쓰다가 죽어 JSON 이 잘리면 readTitles 가 조용히 {} 를 돌려줘서
    // 직접 정한 제목이 전부 사라진다. 갈아끼우기로 쓴다.
    writeFileAtomic(titlesPath(), `${JSON.stringify(map, null, 2)}\n`);
  });
  return { ok: true, title: t || null };
}
