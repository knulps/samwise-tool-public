// src/commands/drain-cli.mjs
// 드레인 상태를 셸/스킬에서 다루는 창구. claim 출력은 기계가 읽으므로 JSON 한 줄.
import { beginDrain, claimNext, markDone, markFail, takeReport, readDrain } from '../lib/drain.mjs';
import { BUCKETS } from '../lib/config.mjs';

export function runDrainCli(sub, opts) {
  if (sub === 'begin') {
    const pending = beginDrain();
    console.log(`pending: ${pending.length}`);
    for (const p of pending) console.log(`  - ${p.kind}: ${p.title}  ·${p.slug}`);
    return 0;
  }
  if (sub === 'claim') {
    const it = claimNext();
    if (!it) return 3; // 처리할 것 없음/이미 진행 중 — 러너 루프 종료 신호
    console.log(JSON.stringify({ slug: it.slug, bucket: it.bucket, kind: it.kind, title: it.title }));
    return 0;
  }
  if (sub === 'done' || sub === 'fail') {
    if (!opts.slug) {
      console.error('samwise: --slug 가 필요합니다');
      return 1;
    }
    // 여기는 러너·스킬이 부르는 기계 창구다 — slug 는 버킷별 채번이라 전역 유일이 아니므로
    // 어느 쪽인지 짐작하지 않는다. claim 이 준 JSON 의 bucket 을 그대로 넘겨야 한다.
    if (!BUCKETS.includes(opts.bucket)) {
      console.error(`samwise: --bucket ${BUCKETS.join('|')} 가 필요합니다 (claim 출력의 bucket 을 그대로)`);
      return 1;
    }
    const r = sub === 'done' ? markDone(opts.bucket, opts.slug) : markFail(opts.bucket, opts.slug, opts.note);
    if (r.code !== 0) {
      console.error(`samwise: ${r.errors.join(', ')}`);
      return 1;
    }
    return 0;
  }
  if (sub === 'status') {
    const rows = readDrain();
    const by = (s) => rows.filter((r) => r.status === s).length;
    console.log(`pending ${by('pending')} · running ${by('running')} · done ${by('done')} · failed ${by('failed')}`);
    return 0;
  }
  if (sub === 'report') {
    for (const e of takeReport()) console.log(JSON.stringify(e));
    return 0;
  }
  console.error(`samwise: drain begin|claim|status|report|run|kickoff
  samwise drain done --bucket personal|work --slug <slug>
  samwise drain fail --bucket personal|work --slug <slug> [--note "<사유>"]`);
  return 1;
}
