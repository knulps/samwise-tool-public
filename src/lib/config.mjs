// src/lib/config.mjs
import os from 'node:os';
import path from 'node:path';

export const BUCKETS = ['personal', 'work'];

export function samwiseHome() {
  return process.env.SAMWISE_HOME || path.join(os.homedir(), 'samwise');
}
export function inboxPath() {
  return path.join(samwiseHome(), 'inbox.md');
}
export function inboxTriagePath() {
  return path.join(samwiseHome(), 'inbox.triage');
}
export function bucketDir(bucket) {
  return path.join(samwiseHome(), bucket);
}
export function registryPath(bucket) {
  return path.join(bucketDir(bucket), 'items.yaml');
}
export function itemsDir(bucket) {
  return path.join(bucketDir(bucket), 'items');
}

// 로컬(시스템 타임존) 기준 날짜/시각 — UTC(toISOString) 를 쓰면 KST 새벽에 하루가 밀린다.
export function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function nowStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${today()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
