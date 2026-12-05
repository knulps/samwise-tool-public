// src/commands/item.mjs
import { readRegistry, writeRegistry } from '../lib/store.mjs';
import { today as localToday, registryPath } from '../lib/config.mjs';
import { withLock } from '../lib/lock.mjs';
import { nextSlug } from '../lib/slug.mjs';
import { validateItem } from '../lib/schema.mjs';

export function runItemAdd(opts) {
  const bucket = opts.bucket || 'personal';
  // 읽기(슬러그 채번)부터 쓰기까지 한 잠금 안에서 해야 한다.
  // 쓰기만 잠그면 그 사이 남이 쓴 변경을 낡은 목록으로 덮어쓰고,
  // CLI 둘이 겹치면 같은 슬러그가 두 번 생긴다. (재진입이라 웹 경로에서 불러도 된다.)
  return withLock(registryPath(bucket), () => addLocked(opts, bucket));
}

function addLocked(opts, bucket) {
  const today = opts.today || localToday();
  const existing = readRegistry(bucket);
  const item = {
    title: opts.title,
    slug: opts.slug || nextSlug(today, existing),
    type: opts.type,
    status: opts.status || 'open',
    priority: opts.priority ?? null,
    due: opts.due ?? null,
    bucket,
    queued: opts.queued ?? null,
    project: opts.project ?? null,
    created: today,
    tags: opts.tags || [],
  };
  // user 가 기본값이라 굳이 남기지 않는다 — 도구가 넣은 항목만 표시가 붙는다.
  // 모르는 값은 그대로 담아 아래 검증에서 걸리게 둔다 (조용히 버리면 오타를 못 잡는다).
  if (opts.origin != null && opts.origin !== 'user') item.origin = opts.origin;
  const errors = validateItem(item);
  if (errors.length) {
    console.error(`invalid item: ${errors.join(', ')}`);
    return { code: 1, errors };
  }
  writeRegistry(bucket, [...existing, item]);
  console.log(`added: ${item.slug} ${item.title}`);
  return { code: 0, slug: item.slug, errors: [] };
}
