// src/lib/pins.mjs
// 사람이 찍은 세션 고정. 기계는 무엇이 중요한지 모른다 —
// 멈춘 세션이 오히려 손봐야 할 것일 때가 많아 단계로는 중요도를 못 정한다.
// 저장 규칙은 session-titles.json 과 같다(사람이 그 세션에 직접 붙인 표식이라 성격이 같다).
import fs from 'node:fs';
import path from 'node:path';
import { samwiseHome } from './config.mjs';
import { withLock } from './lock.mjs';
import { writeFileAtomic } from './store.mjs';

export function pinsPath() {
  return path.join(samwiseHome(), 'session-pins.json');
}

// 값은 **찍은 때(ms)** 다. 고정 구역을 찍은 순으로 늘어놓으려면 그 시각이 있어야 하고,
// 세션의 updatedAt 으로 대신하면 나중에 찍은 것이 위로 올라와 순서가 뒤집힌다.
// 파일이 없거나 깨졌으면 빈 것으로 본다 — 고정 하나 때문에 화면이 멈추면 안 된다.
export function readPins() {
  try {
    const raw = fs.readFileSync(pinsPath(), 'utf8').trim();
    if (!raw) return {};
    const o = JSON.parse(raw);
    if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
    // 손으로 고친 파일에 아무 값이나 들어와도 쓸 수 있는 것만 고정으로 친다.
    const out = {};
    for (const [k, v] of Object.entries(o)) {
      if (v === true) out[k] = 0; // 옛 형식 — 고정인 것은 맞고 찍은 때만 모른다
      else if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

// 죽은 세션의 고정은 파일에 남지만 **지우지 않는다.** 읽는 쪽(readSessions)이 살아 있는
// 세션에 대해서만 이 표를 들여다보므로 남은 값은 보이지도 않고, 한 줄에 수십 바이트다.
// 반대로 "살아 있는 목록에 없으면 지운다" 는 정리는 위험하다 — readSessions 는 쓰는 중이라
// 못 읽은 세션 파일을 조용히 건너뛰므로(sessions.mjs 의 그 자리 주석 참고), 그 순간 다른 카드의
// 별을 누르면 멀쩡한 고정이 같이 날아간다. 안 지워서 생기는 손해보다 지워서 잃는 쪽이 크다.
export function setPin(sessionId, pinned, at = Date.now()) {
  const id = String(sessionId ?? '').trim();
  if (!id) return { ok: false, status: 400, errors: ['empty-session-id'] };

  // 읽고-고치고-쓰기다. 두 탭이 거의 동시에 찍으면 나중 쓰기가 앞의 것을 지운다.
  withLock(pinsPath(), () => {
    const map = readPins();
    // 이미 고정된 것을 다시 찍어도 찍은 때는 그대로 둔다 — 순서가 흔들리면 안 된다.
    if (pinned) {
      if (map[id] === undefined) map[id] = at;
    } else {
      delete map[id];
    }
    fs.mkdirSync(samwiseHome(), { recursive: true });
    // 쓰다가 죽어 JSON 이 잘리면 readPins 가 조용히 {} 를 돌려줘서 고정이 전부 사라진다.
    writeFileAtomic(pinsPath(), `${JSON.stringify(map, null, 2)}\n`);
  });
  return { ok: true, pinned: Boolean(pinned) };
}
