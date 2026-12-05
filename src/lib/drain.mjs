// src/lib/drain.mjs
// 자리 비운 사이 처리할 큐의 진행 상태. 모든 전이는 잠금 안에서 — 중단·재개 idempotent.
// 주의: 이 파일의 함수 안에서 registry 를 "쓰지" 않는다 (잠금 중첩 예방).
import fs from 'node:fs';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { withLock } from './lock.mjs';
import { readAllItems, writeFileAtomic } from './store.mjs';
import { samwiseHome } from './config.mjs';

const STALE_MS = 45 * 60 * 1000; // 이보다 오래 running 이면 죽은 러너로 보고 회수

// slug 는 버킷별 채번이라 전역 유일이 아니다(slug.mjs) — 행 식별은 언제나 bucket+slug 쌍이다.
// slug 만으로 찾으면 personal 의 `2026-08-05-01` 을 처리하고 work 의 같은 slug 행을 전이시킨다.
const same = (r, bucket, slug) => r.bucket === bucket && r.slug === slug;

function drainFile() {
  return path.join(samwiseHome(), 'drain.yaml');
}

export function readDrain() {
  try {
    const v = parse(fs.readFileSync(drainFile(), 'utf8'));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function writeDrain(rows) {
  writeFileAtomic(drainFile(), stringify(rows));
}

// 스냅샷: queued 항목을 pending 으로 추가, 죽은 running 회수, failed 재시도, 보고 끝난 기록 정리.
// 반환: pending 목록.
export function beginDrain(now = Date.now()) {
  // registry 는 잠금 밖에서 읽는다 — 이 파일의 규칙(잠금 중첩 예방)이다.
  // 알려진 좁은 경합: 여기서 읽은 뒤 아래 withLock 이 스냅샷을 쓰기까지의 틈에 취소
  // (`item queue --set none`)가 들어오면, 그 항목이 pending 으로 한 번 남아 처리될 수 있다.
  // 결과는 세부 파일에 줄을 덧붙이는 것뿐이라 데이터가 사라지지는 않고, 다음 beginDrain 의
  // 재동기화(아래 synced 루프)가 그 행을 걷어낸다. 이 틈을 없애려면 registry 읽기를 잠금
  // 안으로 넣어야 하는데, 그러면 잠금 중첩이 생겨 교착 위험이 더 크다 — 그대로 둔다.
  const queued = readAllItems().filter((i) => i.queued && i.status !== 'done'); // 잠금 밖에서 읽는다
  return withLock(drainFile(), () => {
    const rows = readDrain().filter((r) => !r.reported);
    for (const r of rows) {
      if (r.status === 'running' && now - (r.startedAt ?? 0) > STALE_MS) {
        r.status = 'pending';
        r.note = 'stale-recovered';
      }
      if (r.status === 'failed' && queued.some((i) => same(r, i.bucket, i.slug))) {
        r.status = 'pending'; // 다음 창구에서 재시도
      }
      // 처리 끝난(done) 항목을 사람이 다시 큐에 올린 경우 — 행이 bucket+slug 로 남아 있어
      // 아래 "없는 항목만 추가" 루프가 pending 을 새로 넣지 못한다. 여기서 직접 되살리지
      // 않으면 재큐 항목은 요약(markReported)이 행을 걷어갈 때까지 영영 처리되지 않는다.
      // (미보고 done 의 1라운드 결과 보고는 잃지만, 재큐는 결과를 이미 본 사람의 행동이다.)
      if (r.status === 'done' && queued.some((i) => same(r, i.bucket, i.slug))) {
        r.status = 'pending';
        r.startedAt = null;
        r.finishedAt = null;
        r.note = null;
      }
    }
    // 스냅샷을 뜬 뒤 claim 될 때까지는 사람의 시간이다 — 그 사이에 `item queue --set none`
    // (취소)이나 `--set prototype`(종류 변경)이 들어올 수 있다. 낡은 pending 행을 그대로 믿으면
    // 취소한 항목이 무인으로 돌고, 바뀐 종류가 무시된 채 옛 절차로 처리된다.
    // pending 만 다시 맞춘다: running 행을 지우면 markDone/markFail 이 걸 자리를 잃고,
    // done/failed 행을 지우면 아직 보고 못 한 결과가 사라진다.
    const synced = [];
    for (const r of rows) {
      if (r.status !== 'pending') {
        synced.push(r);
        continue;
      }
      const it = queued.find((i) => same(r, i.bucket, i.slug));
      if (!it) continue; // 큐가 풀렸거나 항목이 사라졌다 → 행을 걷어낸다
      if (r.kind !== it.queued) r.kind = it.queued;
      synced.push(r);
    }
    for (const it of queued) {
      if (!synced.some((r) => same(r, it.bucket, it.slug))) {
        synced.push({
          slug: it.slug, bucket: it.bucket, kind: it.queued, title: it.title,
          status: 'pending', startedAt: null, finishedAt: null, note: null, reported: false,
        });
      }
    }
    writeDrain(synced);
    return synced.filter((r) => r.status === 'pending').map((r) => ({ ...r }));
  });
}

// pending 하나를 집어 running 으로. running 이 이미 있으면 null (직렬 처리).
export function claimNext(now = Date.now()) {
  return withLock(drainFile(), () => {
    const rows = readDrain();
    if (rows.some((r) => r.status === 'running')) return null;
    const r = rows.find((x) => x.status === 'pending');
    if (!r) return null;
    r.status = 'running';
    r.startedAt = now;
    writeDrain(rows);
    return { ...r };
  });
}

function finish(bucket, slug, status, note, now) {
  return withLock(drainFile(), () => {
    const rows = readDrain();
    const r = rows.find((x) => x.status === 'running' && same(x, bucket, slug));
    if (!r) return { code: 1, errors: [`not-running:${bucket}:${slug}`] };
    r.status = status;
    r.finishedAt = now;
    if (note) r.note = note;
    writeDrain(rows);
    return { code: 0 };
  });
}

export function markDone(bucket, slug, now = Date.now()) {
  return finish(bucket, slug, 'done', null, now);
}

export function markFail(bucket, slug, note, now = Date.now()) {
  return finish(bucket, slug, 'failed', note || 'failed', now);
}

// 이미 화면에 실은 항목만 골라 보고 표시. 요약이 "출력 → 표시" 순서로 부른다.
// 읽은 뒤 표시하기 전에 끝난 항목은 표시되지 않고 다음 첫 요약으로 넘어간다 —
// 표시만 하고 못 실은 결과가 영영 묻히는 길을 막는다.
// 인자는 `[{bucket, slug}]` — slug 만으로는 두 버킷의 서로 다른 결과를 가릴 수 없다.
// 반환: 표시한 건수.
export function markReported(refs) {
  const key = (bucket, slug) => `${bucket}:${slug}`;
  const want = new Set((refs ?? []).map((r) => key(r.bucket, r.slug)));
  if (!want.size) return 0;
  return withLock(drainFile(), () => {
    const rows = readDrain();
    let n = 0;
    for (const r of rows) {
      if (want.has(key(r.bucket, r.slug)) && (r.status === 'done' || r.status === 'failed') && !r.reported) {
        r.reported = true;
        n += 1;
      }
    }
    if (n) writeDrain(rows);
    return n;
  });
}

// 미보고 done/failed 를 주고 보고 표시. 요약(첫 세션)이 부른다.
export function takeReport() {
  return withLock(drainFile(), () => {
    const rows = readDrain();
    const rep = rows.filter((r) => (r.status === 'done' || r.status === 'failed') && !r.reported);
    if (!rep.length) return [];
    for (const r of rep) r.reported = true;
    writeDrain(rows);
    return rep.map((r) => ({ ...r }));
  });
}
