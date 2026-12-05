// src/lib/classify.mjs
export const STALE_DAYS = 14;
export const SOON_DAYS = 3;

const RANK = { p0: 0, p1: 1, p2: 2, p3: 3 };

function days(a, b) {
  return Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
}

export function byPriority(a, b) {
  return (RANK[a.priority] ?? 9) - (RANK[b.priority] ?? 9);
}

export function classifyItems(items, today) {
  const open = items.filter((i) => i.status === 'open');
  const overdue = open.filter((i) => i.due && i.due < today).sort(byPriority);
  const dueSoon = open
    .filter((i) => i.due && i.due >= today && days(i.due, today) <= SOON_DAYS)
    .sort(byPriority);
  const shown = new Set([...overdue, ...dueSoon]);
  const focus = open
    .filter((i) => (i.priority === 'p0' || i.priority === 'p1') && !shown.has(i))
    .sort(byPriority);
  const stale = open.filter((i) => !i.due && days(today, i.created) >= STALE_DAYS);
  const queued = items.filter((i) => i.queued && i.status !== 'done');

  // 위 어느 칸에도 안 걸리는 항목. 요약(CLI)에는 안 쓰지만
  // 보드에서는 이게 없으면 항목이 통째로 안 보인다.
  // done 만 뺀다 — someday 까지 빼면 화면에서 someday 로 바꾼 순간 카드가 사라져
  // 되돌릴 방법이 없어진다.
  const placed = new Set([...overdue, ...dueSoon, ...focus, ...stale]);
  const rest = items.filter((i) => i.status !== 'done' && !placed.has(i)).sort(byPriority);

  return { overdue, dueSoon, focus, stale, queued, rest };
}
