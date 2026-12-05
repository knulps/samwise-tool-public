// src/lib/store.mjs
import fs from 'node:fs';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { registryPath, bucketDir, inboxPath, inboxTriagePath, samwiseHome, nowStamp, BUCKETS } from './config.mjs';
import { withLock } from './lock.mjs';

// 정상 경로: 배열을 반환. 파싱 실패나 비-배열(맵 등)은 던져서 lint 가 조용히 삼키지 않게 한다.
export function readRegistry(bucket) {
  const p = registryPath(bucket);
  if (!fs.existsSync(p)) return [];
  const raw = fs.readFileSync(p, 'utf8').trim();
  if (!raw) return [];
  let data;
  try {
    data = parse(raw);
  } catch (e) {
    throw new Error(`registry parse failed [${bucket}]: ${e.message}`);
  }
  if (!Array.isArray(data)) {
    throw new Error(`registry not a list [${bucket}]: top-level must be a YAML sequence`);
  }
  return data;
}

// 자리에서 잘라내고 다시 쓰면, 쓰는 도중에 읽는 쪽(보드의 5초 갱신, samwise lint)이
// 잘린 YAML 을 본다. 운 나쁘게 항목 경계에서 잘리면 파싱은 되고 항목만 조용히 준다.
// 쓰다가 죽으면 파일이 잘린 채 남는다. 임시 파일에 쓴 뒤 갈아끼운다(같은 볼륨에서 원자적).
export function writeFileAtomic(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data, 'utf8');
  fs.renameSync(tmp, file);
}

export function writeRegistry(bucket, items) {
  withLock(registryPath(bucket), () => {
    fs.mkdirSync(bucketDir(bucket), { recursive: true });
    writeFileAtomic(registryPath(bucket), stringify(items));
  });
}

export function readAllItems() {
  return BUCKETS.flatMap((b) =>
    readRegistry(b).map((it) => ({ ...it, bucket: it.bucket || b }))
  );
}

export function appendInbox(text) {
  withLock(inboxPath(), () => {
    fs.mkdirSync(samwiseHome(), { recursive: true });
    fs.appendFileSync(inboxPath(), `- [${nowStamp()}] ${text}\n`, 'utf8');
  });
}

// 잠금을 못 잡았을 때 캡처를 임시로 두는 곳(add.mjs). 여기 들어간 것은
// triage 도 보드도 안 보므로, 있으면 사람에게 알려야 한다.
export function overflowPath() {
  return path.join(samwiseHome(), 'inbox.overflow.md');
}

export function readOverflow() {
  try {
    return fs.readFileSync(overflowPath(), 'utf8').split('\n').filter((l) => l.trim());
  } catch {
    return [];
  }
}

export function readInbox() {
  const p = inboxPath();
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim());
}

export function clearInbox() {
  const p = inboxPath();
  if (fs.existsSync(p)) fs.writeFileSync(p, '', 'utf8');
}

// 웹에서 승격 처리한 inbox 줄을 제거한다. triage 스냅샷(inbox.triage)은 건드리지 않는다.
export function removeInboxLine(line) {
  return withLock(inboxPath(), () => {
    const p = inboxPath();
    if (!fs.existsSync(p)) return false;
    // 잠금 안에서 다시 읽는다 — 밖에서 읽은 목록으로 지우면 그 사이 들어온 캡처가 날아간다.
    const lines = readInbox();
    const idx = lines.indexOf(line);
    if (idx === -1) return false;
    lines.splice(idx, 1);
    writeFileAtomic(p, lines.length ? lines.join('\n') + '\n' : '');
    return true;
  });
}

// triage 안전 스냅샷: inbox.md 를 원자적으로 inbox.triage 로 rename 한다.
// rename 이후 들어오는 캡처는 새 inbox.md 로 가므로 triage 가 절대 덮어쓰지 않는다.
// 이미 inbox.triage 가 있으면(직전 triage 중단) 그걸 이어받는다 — 처리된 줄은 resolveTriageLine 으로
// 이미 제거돼 있어 미처리 줄만 남으므로 재개해도 중복 등록되지 않는다(idempotent).
export function beginTriageSnapshot() {
  // rename 도 inbox 잠금 안에서 해야 한다. 밖에서 하면 웹의 삭제/승격이
  // 읽어 둔 내용으로 inbox.md 를 다시 만들어 스냅샷 줄들을 되살린다(중복 등록).
  return withLock(inboxPath(), () => {
    const snap = inboxTriagePath();
    if (!fs.existsSync(snap)) {
      const inbox = inboxPath();
      if (!fs.existsSync(inbox)) return [];
      if (!fs.readFileSync(inbox, 'utf8').trim()) return [];
      fs.renameSync(inbox, snap);
    }
    return fs.readFileSync(snap, 'utf8').split('\n').filter((l) => l.trim());
  });
}

function snapshotLines() {
  const snap = inboxTriagePath();
  if (!fs.existsSync(snap)) return [];
  return fs.readFileSync(snap, 'utf8').split('\n').filter((l) => l.trim());
}

// 처리에 성공한 줄을 스냅샷에서 즉시 제거한다 → 중단·재개 시 미처리 줄만 남는다.
export function resolveTriageLine(line) {
  // 스냅샷도 inbox 잠금으로 묶는다 — begin/end 와 같은 잠금이어야 서로 배타적이다.
  return withLock(inboxPath(), () => {
    const snap = inboxTriagePath();
    if (!fs.existsSync(snap)) return false;
    const lines = snapshotLines();
    const idx = lines.indexOf(line);
    if (idx === -1) return false;
    lines.splice(idx, 1);
    writeFileAtomic(snap, lines.length ? lines.join('\n') + '\n' : '');
    return true;
  });
}

// 스냅샷에 남은 미처리 줄을 inbox.md 로 되돌린 뒤 스냅샷을 삭제한다(유실 방지).
export function endTriageSnapshot() {
  withLock(inboxPath(), () => {
    const snap = inboxTriagePath();
    if (!fs.existsSync(snap)) return;
    const leftover = snapshotLines();
    if (leftover.length) {
      fs.mkdirSync(samwiseHome(), { recursive: true });
      fs.appendFileSync(inboxPath(), leftover.join('\n') + '\n', 'utf8');
    }
    fs.unlinkSync(snap);
  });
}
