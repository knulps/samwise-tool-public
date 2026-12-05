// hooks/session-start.mjs
import { isFirstRunToday, markSummarized } from '../src/lib/daymark.mjs';
import { buildSummary, printDrainReport } from '../src/commands/summary.mjs';
import { readAllItems } from '../src/lib/store.mjs';
import { today } from '../src/lib/config.mjs';

const d = today();
if (isFirstRunToday(d)) {
  try {
    console.log(buildSummary(readAllItems(), d));
    // 자리 비운 사이 드레인이 처리한 결과 — 출력한 뒤에 보고 표시(markSummarized 와 같은 자리)
    printDrainReport();
    markSummarized(d); // 성공 출력 뒤에만 마킹 → 레지스트리 오류로 실패하면 다음 세션에서 재시도
  } catch (e) {
    // SessionStart hook 은 세션을 방해하면 안 된다: 크래시 대신 안내만 하고 마킹하지 않는다.
    console.error(`samwise: 요약 생성 실패 — ${e.message} (samwise lint 로 확인). 다음 세션에서 다시 시도합니다.`);
  }
}
