#!/usr/bin/env node
// bin/samwise.mjs
import { runAdd } from '../src/commands/add.mjs';
import { runItemAdd } from '../src/commands/item.mjs';
import { runItemQueue, runItemDetail } from '../src/commands/queue-cli.mjs';
import { runSummary } from '../src/commands/summary.mjs';
import { runLint } from '../src/commands/lint.mjs';
import { runServe } from '../src/commands/serve.mjs';
import { runDrainCli } from '../src/commands/drain-cli.mjs';
import { runSync } from '../src/commands/sync-cli.mjs';
import { runDrain, kickoffDrain } from '../src/commands/drain-run.mjs';
import { fileURLToPath } from 'node:url';
import { setTitle, readTitles } from '../src/lib/titles.mjs';
import { beginTriageSnapshot, resolveTriageLine, endTriageSnapshot } from '../src/lib/store.mjs';

function parseFlags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const hasVal = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--');
    out[key] = hasVal ? argv[++i] : 'true';
  }
  return out;
}

const [cmd, sub, ...rest] = process.argv.slice(2);

let code;
switch (cmd) {
  case 'add':
    code = runAdd([sub, ...rest].filter((x) => x !== undefined));
    break;
  case 'item':
    if (sub !== 'add' && sub !== 'queue' && sub !== 'detail') {
      console.error(`usage:
  samwise item add --title "..." --type <idea|task> [--bucket personal|work] [--priority p0..p3] [--due YYYY-MM-DD] [--status open|done|someday] [--queued research|prototype] [--project <경로>] [--tags a,b] [--origin user|assistant]
  samwise item queue --slug <slug> [--bucket personal|work] --set research|prototype|none
  samwise item detail --slug <slug> [--bucket personal|work]

  slug 는 버킷별로 채번되므로 personal·work 에 같은 slug 가 있을 수 있습니다.
  버킷을 아는 자리에서는 --bucket 을 붙이세요 (없으면 양쪽에 있을 때 ambiguous-slug 로 멈춥니다).`);
      code = 1;
      break;
    } else if (sub === 'queue' || sub === 'detail') {
      const f = parseFlags(rest);
      try {
        code = sub === 'queue' ? runItemQueue(f) : runItemDetail(f);
      } catch (e) {
        // 잠금을 못 잡는 등의 오류를 원시 스택으로 토하지 않는다.
        console.error(`samwise: item ${sub} 실패 — ${e.message}`);
        code = 1;
      }
    } else {
      const f = parseFlags(rest);
      try {
        const res = runItemAdd({
          title: f.title,
          type: f.type,
          bucket: f.bucket,
          status: f.status,
          priority: f.priority,
          due: f.due,
          queued: f.queued,
          project: f.project,
          origin: f.origin,
          tags: f.tags ? f.tags.split(',').map((t) => t.trim()).filter(Boolean) : undefined,
        });
        code = res.code;
      } catch (e) {
        // 잠금을 못 잡는 등의 오류를 원시 스택으로 토하지 않는다.
        console.error(`samwise: 항목을 추가하지 못했습니다 — ${e.message}`);
        code = 1;
      }
    }
    break;
  case 'triage':
    // 잠금 오류로 죽으면 안 된다. 특히 resolve 가 죽으면 그 줄이 스냅샷에 남아
    // 다음 정리 때 같은 캡처가 또 등록된다 — 종료 코드로 알려 재시도하게 한다.
    try {
      if (sub === 'begin') {
        const lines = beginTriageSnapshot();
        if (lines.length) console.log(lines.join('\n'));
        code = 0;
      } else if (sub === 'resolve') {
        resolveTriageLine(rest.join(' '));
        code = 0;
      } else if (sub === 'end') {
        endTriageSnapshot();
        code = 0;
      } else {
        console.error('usage: samwise triage <begin | resolve "<line>" | end>');
        code = 1;
      }
    } catch (e) {
      console.error(`samwise: triage ${sub} 실패 — ${e.message}`);
      code = 1;
    }
    break;
  case 'summary':
  case undefined:
    code = runSummary();
    break;
  case 'title': {
    // 지금 이 세션의 제목을 사람이 직접 정한다. 정해두면 자동 제목(ai-title)이 덮지 못한다.
    const sid = process.env.CLAUDE_CODE_SESSION_ID;
    if (!sid) {
      console.error('samwise: Claude Code 세션 안에서만 쓸 수 있습니다 (CLAUDE_CODE_SESSION_ID 없음)');
      code = 1;
      break;
    }
    const text = [sub, ...rest].filter((x) => x !== undefined).join(' ');
    if (!text.trim()) {
      const cur = readTitles()[sid];
      console.log(cur ? `지금 제목: ${cur}` : '직접 정한 제목이 없습니다 (자동 제목을 씁니다).');
      console.log('usage: samwise title "제목"   |   samwise title --clear');
      code = 0;
      break;
    }
    try {
      const res = setTitle(sid, text.trim() === '--clear' ? '' : text);
      if (!res.ok) {
        console.error(`samwise: ${res.errors.join(', ')}`);
        code = 1;
        break;
      }
      console.log(res.title ? `제목: ${res.title}` : '제목을 지웠습니다 (자동 제목으로 돌아갑니다).');
      code = 0;
    } catch (e) {
      // 잠금을 못 잡는 등의 오류를 원시 스택으로 토하지 않는다.
      console.error(`samwise: 제목을 정하지 못했습니다 — ${e.message}`);
      code = 1;
    }
    break;
  }
  case 'serve': {
    const f = parseFlags([sub, ...rest].filter((x) => x !== undefined));
    runServe({ port: f.port, open: f.open === 'true' });
    code = null; // 서버는 계속 돈다 — 아래 process.exit 를 건너뛴다
    break;
  }
  case 'lint':
    code = runLint();
    break;
  case 'drain':
    // 잠금을 못 잡는 등의 오류를 원시 스택으로 토하지 않는다.
    try {
      if (sub === 'run') {
        // 러너는 항목마다 headless 를 기다린다 — 끝날 때까지 이 프로세스가 살아 있어야 한다.
        const res = await runDrain();
        console.log(res === 'already-running' ? '드레인이 이미 돌고 있습니다.' : '드레인을 마쳤습니다.');
        code = 0;
      } else if (sub === 'kickoff') {
        kickoffDrain(fileURLToPath(import.meta.url));
        console.log('드레인을 백그라운드로 시작했습니다.');
        code = 0;
      } else {
        code = runDrainCli(sub, parseFlags(rest));
      }
    } catch (e) {
      console.error(`samwise: drain ${sub} 실패 — ${e.message}`);
      code = 1;
    }
    break;
  case 'sync':
    // 동기화가 막혀도 원시 스택을 토하지 않는다 — 이 명령은 마무리 단계에서 불린다.
    try {
      code = runSync(parseFlags([sub, ...rest].filter((x) => x !== undefined)));
    } catch (e) {
      console.error(`samwise: sync 실패 — ${e.message}`);
      code = 1;
    }
    break;
  default:
    console.error(`unknown command: ${cmd}\nusage: samwise <add|item|triage|summary|title|serve|lint|drain|sync>`);
    code = 1;
}
if (code !== null) process.exit(code);
