// src/lib/schema.mjs
export const TYPES = ['idea', 'task'];
export const STATUSES = ['open', 'done', 'someday'];
export const PRIORITIES = ['p0', 'p1', 'p2', 'p3'];
export const QUEUED = ['research', 'prototype'];
// 항목을 누가 넣었는지. 없으면 user 로 본다 — 도구가 넣은 것만 표시가 남는다.
export const ORIGINS = ['user', 'assistant'];
export const REQUIRED = ['title', 'slug', 'type', 'status', 'bucket', 'created'];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
// slug 는 항목 파일 이름이자 세션 프롬프트에 실리는 값이다 — validateItem 밖에서도 대조해야
// 해서 내보낸다(serve.mjs 의 findItem 이 레지스트리에서 읽은 값을 이것으로 거른다).
export const SLUG = /^[a-z0-9][a-z0-9-]*$/;

export function validateItem(item) {
  const errors = [];
  for (const f of REQUIRED) {
    const v = item[f];
    if (v === undefined || v === null || v === '') errors.push(`missing:${f}`);
  }
  if (item.type && !TYPES.includes(item.type)) errors.push(`type:${item.type}`);
  if (item.status && !STATUSES.includes(item.status)) errors.push(`status:${item.status}`);
  if (item.bucket && !['personal', 'work'].includes(item.bucket)) errors.push(`bucket:${item.bucket}`);
  if (item.priority != null && !PRIORITIES.includes(item.priority)) errors.push(`priority:${item.priority}`);
  if (item.queued != null && !QUEUED.includes(item.queued)) errors.push(`queued:${item.queued}`);
  if (item.origin != null && !ORIGINS.includes(item.origin)) errors.push(`origin:${item.origin}`);
  if (item.due != null && !DATE.test(item.due)) errors.push(`due:${item.due}`);
  if (item.created != null && !DATE.test(item.created)) errors.push(`created:${item.created}`);
  if (item.project != null && typeof item.project !== 'string') errors.push(`project:${typeof item.project}`);
  // tags 를 손으로 스칼라(tags: 급함)로 적으면 YAML 이 문자열로 읽는다.
  // 그대로 두면 화면이 tags.map 에서 터져 보드가 통째로 빈다.
  if (item.tags != null && !Array.isArray(item.tags)) errors.push(`tags:${typeof item.tags}`);
  if (item.slug && !SLUG.test(item.slug)) errors.push(`slug:${item.slug}`);
  return errors;
}
