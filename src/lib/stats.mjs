// src/lib/stats.mjs
// ctx·5h·7d 는 세션 파일에도 대화 기록에도 없다 —
// Claude Code 가 statusline 훅에 넘겨주는 JSON 에만 있다.
// 그래서 statusline 이 이 폴더로 값을 떨구고 여기서 읽는다.
import fs from 'node:fs';
import path from 'node:path';
import { samwiseHome } from './config.mjs';

// statusline 은 그 세션이 화면을 다시 그릴 때만 돈다 — 멈춘 세션의 값은 갱신되지 않는다.
//
// 그래서 5h·7d 에는 낡음 판정이 필요하다. 그 둘은 시간이 지나면 저절로 줄고 초기화되므로
// 30분 전 값은 지금과 다르다.
//
// ctx 에는 두지 않는다. **ctx 는 그 세션이 일할 때만 늘어난다** — 멈춰 있는 동안에는
// 한 톨도 안 바뀌므로 마지막으로 적힌 값이 지금도 맞는 값이다. 한때 10분 만료를 뒀다가 뺐다:
// 멈춘 세션이 대부분인 화면에서 링이 거의 다 비어 버렸고, 버린 것은 틀린 값이 아니라 맞는 값이었다.
//
// 다만 "죽은 세션은 목록에서 빠지니 안전하다" 고까지는 말할 수 없다. readSessions 는 PID 가
// 살아 있는지로만 가리므로, 비정상 종료로 남은 세션 파일의 PID 가 다른 프로그램에 재사용되면
// 죽은 세션이 산 것처럼 보인다(README 의 '알려진 한계'). 만료가 있던 동안에는 그 오염이
// 10분이면 지워졌지만 이제는 캐시가 지워질 때(PRUNE_MS)까지 남는다.
// 그래서 값을 감추는 대신 **언제 적힌 값인지(at)를 함께 실어** 화면이 나이를 밝히게 한다.
export const RATE_STALE_MS = 30 * 60 * 1000;
// 파일은 세션마다 하나씩 생기고 아무도 안 지우면 영영 쌓인다(claude 를 띄울 때마다 새 sessionId).
// 폴링이 5초마다 이 폴더를 통째로 읽으므로 그대로 두면 몇 달 뒤 수천 번의 읽기가 된다.
// 순수한 캐시라 지워도 잃을 것이 없다 — statusline 이 다시 만든다.
export const PRUNE_MS = 7 * 24 * 60 * 60 * 1000;
// 시계가 조금 앞서는 것까지 미래로 몰아세울 필요는 없다. 이만큼은 봐준다.
const CLOCK_SKEW_MS = 60 * 1000;

export function statsDir() {
  return path.join(samwiseHome(), 'session-stats');
}

function readOne(file) {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8'));
    // at 이 없으면 언제 값인지 모른다 — 낡음 판정을 못 하므로 아예 안 쓴다.
    if (!o || typeof o !== 'object' || typeof o.at !== 'number') return null;
    return o;
  } catch {
    return null; // 쓰는 중이거나 깨진 파일 — 조용히 건너뛴다
  }
}

function pct(v) {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null;
}

// 낡음은 **거리**로 잰다. now - at 만 보면 at 이 미래인 파일이 영원히 "최신" 이 된다 —
// statusline 이 도는 순간 시계가 앞서 있다가 NTP 로 되돌아오면 실제로 그렇게 된다.
// 미래 값은 믿을 게 못 되므로 오래된 것과 똑같이 취급한다.
function tooOld(at, now, limit) {
  return Math.abs(now - at) > limit;
}

export function readStats(now = Date.now()) {
  let files;
  try {
    files = fs.readdirSync(statsDir());
  } catch {
    return { bySession: {}, rate: null }; // 훅을 아직 안 붙였다
  }
  const bySession = {};
  let newest = null;
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const full = path.join(statsDir(), f);
    const o = readOne(full);
    if (!o) continue;
    if (tooOld(o.at, now, PRUNE_MS)) {
      // 오래 지난 캐시는 치운다. 못 지워도 그냥 넘어간다 — 화면이 이것 때문에 멈추면 안 된다.
      try {
        // 읽고 지우는 사이에 그 세션이 깨어나 값을 새로 떨궜을 수 있다(statusline 은 tmp 에 쓰고
        // 갈아끼운다). 방금 쓰인 캐시를 지우지 않게 지우기 직전에 한 번 더 본다 —
        // 이레 만에 깨어난 세션의 첫 statusline 실행이 정확히 이 창에 걸린다.
        const again = readOne(full);
        if (!again || tooOld(again.at, now, PRUNE_MS)) fs.unlinkSync(full);
      } catch {
        // 다른 쪽이 이미 지웠거나 잠겨 있다
      }
      continue;
    }
    bySession[f.slice(0, -5)] = {
      ctxPct: pct(o.ctxPct),
      at: o.at,
    };
    // 5h·7d 는 계정 단위 값이라 어느 세션 것이든 같다 — 가장 최근 것 하나만 쓴다.
    // 미래 시각 파일은 후보에서 뺀다. 안 그러면 그 파일이 늘 "가장 최근" 이 되어,
    // 믿지 않기로 한 값(stale 표시만 붙은)이 멀쩡한 최신 값을 가리고 게이지에 그려진다.
    const future = o.at - now > CLOCK_SKEW_MS;
    if ((o.five || o.seven) && !future && (!newest || o.at > newest.at)) newest = o;
  }
  const rate = newest
    ? {
        five: newest.five ? { pct: pct(newest.five.pct), resetsAt: newest.five.resetsAt ?? null } : null,
        seven: newest.seven ? { pct: pct(newest.seven.pct), resetsAt: newest.seven.resetsAt ?? null } : null,
        at: newest.at,
        stale: tooOld(newest.at, now, RATE_STALE_MS),
      }
    : null;
  return { bySession, rate };
}
