// src/lib/inbox.mjs
// inbox.md 한 줄("- [시각] 본문")을 화면이 쓰기 좋은 조각으로 나눈다.
// 원문(raw)은 그대로 들고 다닌다 — 승격할 때 triage 스냅샷과 글자 그대로 대조해야 한다.

const LINE = /^-\s*\[([^\]]*)\]\s*([\s\S]*)$/;

// 첫 마디만 뽑아 한 줄 제목으로. 줄표나 문장 끝에서 끊는다.
// LLM 을 부르지 않는다 — 캡처는 절대 느려지면 안 되고, 이 값은 훑어보기용일 뿐이다.
export function summarize(body, max = 46) {
  let t = String(body ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return '';

  const dash = t.search(/\s[—–-]\s/);
  if (dash > 0) t = t.slice(0, dash);

  const stop = t.search(/[.!?](\s|$)/);
  if (stop > 0) t = t.slice(0, stop + 1);

  t = t.trim();
  if (t.length > max) t = `${t.slice(0, max - 1).trim()}…`;
  return t;
}

export function parseInboxLine(raw) {
  const m = LINE.exec(raw);
  const when = m ? m[1].trim() : '';
  const body = m ? m[2].trim() : String(raw);
  return { raw, when, body, summary: summarize(body) };
}
