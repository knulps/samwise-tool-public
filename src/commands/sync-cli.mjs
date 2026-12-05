// src/commands/sync-cli.mjs
// store 를 원격으로 미는 명령. 버킷마다 한 줄로 결과를 알린다.
import { syncStore } from '../lib/sync.mjs';
import { BUCKETS } from '../lib/config.mjs';

export function runSync(opts = {}) {
  // 목록 밖 이름은 폴더 경로로 흘러가기 전에 여기서 끊는다 (syncStore 에도 같은 방어가 있다).
  if (opts.bucket && !BUCKETS.includes(opts.bucket)) {
    console.error(`samwise: 없는 버킷입니다 — ${opts.bucket} (${BUCKETS.join('|')})`);
    return 1;
  }
  const buckets = opts.bucket ? [opts.bucket] : BUCKETS;
  for (const b of buckets) {
    const r = syncStore(b);
    if (r.skipped) console.log(`${b}: 건너뜀 (${r.skipped})`);
    else if (r.pushed) console.log(`${b}: ${r.committed ? '커밋·push 완료' : '밀린 커밋 push 완료'}`);
    else if (r.reason === 'commit-failed') console.log(`${b}: 커밋하지 못했습니다 (git 이 커밋을 거부)`);
    else console.log(`${b}: 커밋만 완료 (${r.reason})`);
  }
  return 0;
}
