// src/commands/lint.mjs
import fs from 'node:fs';
import path from 'node:path';
import { BUCKETS, itemsDir } from '../lib/config.mjs';
import { readRegistry } from '../lib/store.mjs';
import { validateItem } from '../lib/schema.mjs';

export function lintStores() {
  const problems = [];
  for (const bucket of BUCKETS) {
    let items;
    try {
      items = readRegistry(bucket); // 비-배열/파싱 오류는 던진다 → 조용한 거짓 OK 방지
    } catch (e) {
      problems.push(`[${bucket}] ${e.message}`);
      continue;
    }
    const seen = new Set();
    for (const it of items) {
      for (const e of validateItem(it)) problems.push(`[${bucket}] ${it.slug || '(no slug)'}: ${e}`);
      if (it.slug) {
        if (seen.has(it.slug)) problems.push(`[${bucket}] duplicate slug: ${it.slug}`);
        seen.add(it.slug);
      }
    }
    const dir = itemsDir(bucket);
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.md')) continue;
        const slug = path.basename(f, '.md');
        if (!seen.has(slug)) problems.push(`[${bucket}] orphan detail file (no registry entry): ${f}`);
      }
    }
  }
  return problems;
}

export function runLint() {
  const problems = lintStores();
  if (problems.length === 0) {
    console.log('lint: OK');
    return 0;
  }
  for (const p of problems) console.error(p);
  return 1;
}
