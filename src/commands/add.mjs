// src/commands/add.mjs
import fs from 'node:fs';
import path from 'node:path';
import { appendInbox } from '../lib/store.mjs';
import { samwiseHome, nowStamp } from '../lib/config.mjs';

// 캡처는 절대 잃으면 안 된다. inbox 를 잠그지 못해도(다른 프로세스가 오래 쥐고 있거나
// 권한 문제) 던진 내용은 어딘가에 남겨 두고, 사람에게 어디에 뒀는지 알린다.
function stash(text, reason) {
  const file = path.join(samwiseHome(), 'inbox.overflow.md');
  try {
    fs.mkdirSync(samwiseHome(), { recursive: true });
    fs.appendFileSync(file, `- [${nowStamp()}] ${text}\n`, 'utf8');
    console.error(`samwise: inbox 를 잠그지 못해 ${file} 에 두었습니다 (${reason})`);
    console.error('samwise: 잠금이 풀린 뒤 이 파일 내용을 inbox.md 로 옮기세요.');
    return 0;
  } catch (e) {
    console.error(`samwise: 캡처를 저장하지 못했습니다 — ${reason} / ${e.message}`);
    console.error(`samwise: 내용: ${text}`);
    return 1;
  }
}

export function runAdd(args) {
  const text = args.join(' ').trim();
  if (!text) {
    console.error('usage: samwise add "<텍스트>"');
    return 1;
  }
  try {
    appendInbox(text);
  } catch (e) {
    return stash(text, e.message);
  }
  console.log(`captured: ${text}`);
  return 0;
}
