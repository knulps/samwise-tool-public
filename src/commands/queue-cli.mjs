// src/commands/queue-cli.mjs
// item queue / item detail — 스킬이 검증된 경로로만 파일을 다루게 하는 창구.
import { setQueued } from '../lib/queue.mjs';
import { readAllItems } from '../lib/store.mjs';
import { ensureDetail } from '../lib/detail.mjs';
import { BUCKETS } from '../lib/config.mjs';

// slug 는 버킷별 채번이라 전역 유일이 아니다 — 버킷을 아는 맥락이면 --bucket 을 붙인다.
// 안 붙였는데 양쪽에 같은 slug 가 있으면 찍지 않고 되묻게 한다(ambiguous-slug).
function checkBucket(opts) {
  if (opts.bucket === undefined) return null;
  if (!BUCKETS.includes(opts.bucket)) {
    console.error(`samwise: --bucket 은 ${BUCKETS.join('|')} 이어야 합니다`);
    return 1;
  }
  return null;
}

// --set research|prototype|none
export function runItemQueue(opts) {
  const raw = opts.set;
  if (raw !== 'research' && raw !== 'prototype' && raw !== 'none') {
    console.error('samwise: --set 은 research|prototype|none 이어야 합니다');
    return 1;
  }
  if (!opts.slug) {
    console.error('samwise: --slug 가 필요합니다');
    return 1;
  }
  const bad = checkBucket(opts);
  if (bad !== null) return bad;
  const r = setQueued(opts.slug, raw === 'none' ? null : raw, { bucket: opts.bucket });
  if (r.code !== 0) {
    const hint = r.errors.some((e) => e.startsWith('ambiguous-slug'))
      ? ` — --bucket ${BUCKETS.join('|')} 로 가려 주세요` : '';
    console.error(`samwise: ${r.errors.join(', ')}${hint}`);
    return 1;
  }
  console.log(`queued: ${r.bucket}:${r.slug} → ${raw}`);
  return 0;
}

export function runItemDetail(opts) {
  if (!opts.slug) {
    console.error('samwise: --slug 가 필요합니다');
    return 1;
  }
  const bad = checkBucket(opts);
  if (bad !== null) return bad;
  const hits = readAllItems().filter(
    (i) => i.slug === opts.slug && (opts.bucket === undefined || i.bucket === opts.bucket)
  );
  if (hits.length > 1) {
    console.error(`samwise: ambiguous-slug:${opts.slug} — --bucket ${BUCKETS.join('|')} 로 가려 주세요`);
    return 1;
  }
  if (!hits.length) {
    console.error(`samwise: not-found:${opts.bucket ? `${opts.bucket}:` : ''}${opts.slug}`);
    return 1;
  }
  const it = hits[0];
  console.log(ensureDetail(it.bucket, it.slug, it.title));
  return 0;
}
