// src/commands/summary.mjs
import { readAllItems, readOverflow, overflowPath } from '../lib/store.mjs';
import { today as localToday } from '../lib/config.mjs';
import { classifyItems } from '../lib/classify.mjs';
import { readDrain, markReported } from '../lib/drain.mjs';

function line(i) {
  const pr = i.priority ?? '--';
  const due = i.due ? ` (~${i.due})` : '';
  return `  - [${pr}] ${i.title}${due}  ·${i.slug}`;
}

export function buildSummary(items, today) {
  const { overdue, dueSoon, focus, stale, queued } = classifyItems(items, today);

  const out = [`# Samwise — ${today}`];
  if (overdue.length) out.push('\n## 기한 지남', ...overdue.map(line));
  if (dueSoon.length) out.push('\n## 곧 기한', ...dueSoon.map(line));
  if (focus.length) out.push('\n## 오늘 우선 (p0·p1)', ...focus.map(line));
  if (stale.length) out.push('\n## 2주+ 방치 — 정리 필요 (done/someday/폐기?)', ...stale.map(line));
  if (queued.length) out.push('\n## 큐 대기', ...queued.map((i) => `  - ${i.queued}: ${i.title}  ·${i.slug}`));
  if (out.length === 1) out.push('\n비어 있음. 던질 게 있으면 `samwise add "..."`.');
  return out.join('\n');
}

// 자리 비운 사이 드레인이 처리한 결과. 첫 요약에 한 번만 실린다.
export function buildDrainReport(entries) {
  if (!entries.length) return '';
  const label = { research: '조사', prototype: '프로토타입' };
  const lines = ['## 자리 비운 사이'];
  for (const e of entries) {
    if (e.status === 'done') lines.push(`  - ${label[e.kind] ?? e.kind} 완료: ${e.title}  ·${e.slug}`);
    else lines.push(`  - 실패: ${e.title}  ·${e.slug} (${e.note ?? '원인 미상'})`);
  }
  return lines.join('\n') + '\n';
}

// 아직 요약에 안 실린 드레인 결과. 읽기만 한다 —
// 보고 표시는 출력에 성공한 뒤에 해야 결과가 유실되지 않는다.
export function pendingDrainEntries() {
  return readDrain().filter((r) => (r.status === 'done' || r.status === 'failed') && !r.reported);
}

// 요약을 출력한 뒤 드레인 결과를 이어 붙이고, 출력이 끝난 뒤에 "실은 것만" 보고 표시한다.
// 표시는 markReported 로 bucket+slug 를 집어서 한다 — 읽은 뒤 표시하기 전에 러너가 끝낸 항목까지
// 싸잡아 표시하면(takeReport) 화면에 못 실린 결과가 영영 묻힌다.
// 드레인 쪽 문제가 멀쩡한 요약을 실패로 뒤집으면 안 되므로 여기서 삼킨다 —
// 표시를 못 해도 결과는 남아 다음 첫 요약에 다시 실린다.
export function printDrainReport() {
  try {
    const entries = pendingDrainEntries();
    const rep = buildDrainReport(entries);
    if (!rep) return;
    console.log(`\n${rep.trimEnd()}`);
    markReported(entries.map((e) => ({ bucket: e.bucket, slug: e.slug })));
  } catch {
    // 잠금 대기 초과 등 — 다음 첫 요약에서 다시 시도한다
  }
}

export function runSummary() {
  try {
    console.log(buildSummary(readAllItems(), localToday()));
    printDrainReport();
    // 잠금을 못 잡아 따로 보관된 캡처가 있으면 알린다 — 안 그러면 영영 묻힌다.
    const over = readOverflow();
    if (over.length) {
      console.log(`\n## 따로 보관된 캡처 ${over.length}건 — ${overflowPath()}`);
      console.log('   inbox.md 로 옮긴 뒤 이 파일을 지우세요.');
    }
    return 0;
  } catch (e) {
    console.error(`samwise: 요약 생성 실패 — ${e.message} (samwise lint 로 확인)`);
    return 1;
  }
}
