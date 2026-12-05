// src/lib/daymark.mjs
import fs from 'node:fs';
import path from 'node:path';
import { samwiseHome } from './config.mjs';

function markPath() {
  return path.join(samwiseHome(), '.last-summary-date');
}

// 확인과 마킹을 분리한다 — hook 이 "요약을 성공적으로 출력한 뒤에만" 마킹하도록.
export function isFirstRunToday(today) {
  const p = markPath();
  return !(fs.existsSync(p) && fs.readFileSync(p, 'utf8').trim() === today);
}

export function markSummarized(today) {
  fs.mkdirSync(samwiseHome(), { recursive: true });
  fs.writeFileSync(markPath(), today, 'utf8');
}
