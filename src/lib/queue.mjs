// src/lib/queue.mjs
// 이미 등록된 항목의 queued 표시를 바꾼다. 추가 시점 지정은 item add --queued 가 담당.
import { readRegistry, writeRegistry } from './store.mjs';
import { QUEUED } from './schema.mjs';
import { BUCKETS, registryPath } from './config.mjs';
import { withLock } from './lock.mjs';

// 한 버킷 안에서의 읽기-고치기-쓰기. 셋이 한 잠금 안에 있어야 한다 — 밖에서 읽어 두면
// 그 사이 다른 쪽(웹 PATCH 등)이 쓴 변경을 낡은 배열로 통째로 덮어쓴다 (api.mjs 와 같은 원칙).
function applyQueued(bucket, slug, kind) {
  return withLock(registryPath(bucket), () => {
    const items = readRegistry(bucket);
    const it = items.find((i) => i.slug === slug);
    if (!it) return null;
    it.queued = kind;
    writeRegistry(bucket, items); // 재진입 잠금 — 같은 프로세스면 그대로 통과
    return { code: 0, bucket, slug };
  });
}

// kind: 'research' | 'prototype' | null(해제)
// slug 는 버킷별로 채번된다(slug.mjs) — 같은 날 personal·work 에 `2026-08-05-01` 이 나란히 생긴다.
// 그러니 항목 지정은 bucket+slug 쌍이 정답이다. bucket 을 주면 그 버킷만 본다.
// slug 만 아는 대화 맥락을 위해 미지정도 받아 주되, 양쪽에 다 있으면 한쪽을 찍지 않고
// ambiguous 로 되돌린다 — 아무것도 바꾸지 않는다(엉뚱한 버킷 오염 차단).
export function setQueued(slug, kind, { bucket } = {}) {
  if (kind !== null && !QUEUED.includes(kind)) return { code: 1, errors: [`queued:${kind}`] };
  if (bucket != null && !BUCKETS.includes(bucket)) return { code: 1, errors: [`bucket:${bucket}`] };

  if (bucket) return applyQueued(bucket, slug, kind) ?? { code: 1, errors: [`not-found:${bucket}:${slug}`] };

  // 어느 버킷인지부터 가린다. 이 훑기는 잠금 밖이지만 **대상 버킷을 고르는 데만** 쓴다 —
  // 실제 읽기-수정-쓰기는 그 버킷 잠금 안에서 다시 한다. 항목의 bucket 은 바뀌지 않으므로
  // (웹에서 고칠 수 있는 필드가 아니다) 고른 뒤 대상이 옮겨 갈 일은 없다.
  const found = BUCKETS.filter((b) => readRegistry(b).some((i) => i.slug === slug));
  if (found.length > 1) return { code: 1, errors: [`ambiguous-slug:${slug}`] };
  if (!found.length) return { code: 1, errors: [`not-found:${slug}`] };
  return applyQueued(found[0], slug, kind) ?? { code: 1, errors: [`not-found:${slug}`] };
}
