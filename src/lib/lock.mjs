// src/lib/lock.mjs
// 파일 단위 잠금. 읽기-고치기-쓰기 사이에 다른 프로세스가 끼어들어
// 남의 변경을 통째로 덮어쓰는 것을 막는다.
//
// 웹 서버만 잠가서는 소용없다 — 터미널의 `samwise add` 와 겨루는 상황이 진짜 문제이므로,
// 레지스트리·inbox 를 쓰는 **모든 경로**(CLI 포함)가 이 잠금을 지난다.
import fs from 'node:fs';
import path from 'node:path';

// 회수는 **오직 주인이 죽었을 때만** 한다. 시간 기준을 두면 안 된다 —
// 잠금을 쥔 채 오래 멈춘 프로세스(절전 복귀·백신 검사·긴 GC)의 잠금을 남이 뺏어 가고,
// 그 프로세스가 깨어나 낡은 내용으로 파일을 덮어쓴다. 얼마를 두든 그 길은 열려 있다.
//
// 값을 조용히 잃는 것보다 시끄럽게 실패하는 편이 낫다. PID 가 재사용돼 죽은 주인이
// 살아 있는 것처럼 보이는 드문 경우에는 아래 대기 한도에 걸려 오류로 끝난다 —
// 사람이 알아채고 잠금 파일을 지우면 된다.
// 잠금 안에서 하는 일은 밀리초 단위다. 오래 기다릴 이유가 없고,
// 기다리는 동안 서버가 통째로 멈추므로 짧게 끊는다.
const WAIT_MS = 3_000;

// 잠금 파일을 만든 직후와 표식을 적는 사이에는 내용이 비어 있다.
// 그 찰나를 "주인 없음" 으로 보면 살아 있는 잠금을 뺏는다.
// 그렇다고 영원히 기다리면 그 사이에 죽은 경우 아무도 못 들어가므로, 짧은 유예를 준다.
const EMPTY_GRACE_MS = 2_000;
const held = new Set(); // 같은 프로세스 안에서의 중첩 호출(재진입)
let counter = 0;

// 표식은 "pid:일련번호:시각" 꼴이다. 그 프로세스가 아직 사는지 본다.
// EPERM 은 "있는데 내 권한 밖" 이므로 살아 있는 것으로 친다.
function ownerAlive(mark) {
  const pid = Number(String(mark).split(':')[0]);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function withLock(target, fn) {
  const lock = `${target}.lock`;

  // 이미 이 프로세스가 쥔 잠금이면 그냥 진행한다 — 자기 자신과 교착되면 안 된다.
  if (held.has(lock)) return fn();

  fs.mkdirSync(path.dirname(lock), { recursive: true });

  // 잠금 파일에 내 표식을 적어 둔다. 회수·해제 전에 이걸 대조해야
  // "오래 걸린 남의 잠금을 걷어내고, 그 남이 끝나면서 내 잠금을 지우는" 사태를 막는다.
  // 그 사태가 나면 상호 배제가 필요한 바로 그 순간에 둘이 같이 들어간다.
  const mark = `${process.pid}:${counter++}:${process.hrtime.bigint()}`;

  const deadline = Date.now() + WAIT_MS;
  let fd;
  for (;;) {
    try {
      fd = fs.openSync(lock, 'wx'); // 이미 있으면 EEXIST
      fs.writeFileSync(fd, mark, 'utf8');
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let reclaimed = false;
      try {
        const owner = fs.readFileSync(lock, 'utf8');
        // 아직 표식이 안 적힌 잠금은 방금 만들어진 것으로 본다(위 EMPTY_GRACE_MS 참고).
        const nascent = !owner.trim() && Date.now() - fs.statSync(lock).mtimeMs < EMPTY_GRACE_MS;
        if (!nascent && !ownerAlive(owner)) {
          // 죽은 잠금을 곧바로 지우면 안 된다. 둘이 동시에 "죽었다" 고 판정한 뒤
          // 한쪽이 지우고 새로 만들고, 뒤늦은 다른 쪽이 그 **새 잠금**을 지워
          // 둘 다 들어가 버린다.
          //
          // 대신 이름을 바꿔 치운다. 같은 원본을 두 프로세스가 옮기려 하면
          // 한쪽만 성공하고 다른 쪽은 "없다" 로 실패한다 — 남의 잠금을 지울 길이 없다.
          const grave = `${lock}.dead.${process.pid}.${counter++}`;
          fs.renameSync(lock, grave);

          // rename 은 "그 경로에 지금 있는 파일" 을 옮긴다. 내가 읽은 그 파일이라는 보장이 없다 —
          // 다른 대기자가 먼저 회수하고 자기 잠금을 같은 자리에 만들어 뒀다면,
          // 방금 옮긴 것은 **살아 있는 남의 잠금**이다. 확인하고 아니면 되돌려 놓는다.
          let moved;
          try {
            moved = fs.readFileSync(grave, 'utf8');
          } catch {
            // 못 읽으면 남의 것일 수 있으니 되돌리고 물러난다
            moved = null;
          }
          if (moved !== owner) {
            try {
              fs.renameSync(grave, lock); // 주인에게 곧바로 돌려준다
            } catch {
              // 그 사이 누가 새로 만들었다 — 잔해만 치우고 다시 기다린다
              try {
                fs.unlinkSync(grave);
              } catch {
                // 이미 없다
              }
            }
          } else {
            try {
              fs.unlinkSync(grave);
            } catch {
              // 못 지워도 잠금 자체는 비었다
            }
            reclaimed = true;
          }
        }
      } catch {
        // 잠금이 방금 사라졌거나 볼 수 없다 — 아래에서 기다렸다 다시 시도한다.
        // (여기서 곧장 continue 하면 statSync 가 계속 실패할 때 쉬지 않고 맴돈다.)
      }
      if (reclaimed) continue;
      // 이제는 저절로 안 풀리므로, 사람이 손쓸 수 있게 어느 파일인지 정확히 알려야 한다.
      // (personal 과 work 둘 다 items.yaml 이라 파일 이름만으로는 못 가린다.)
      if (Date.now() > deadline) throw new Error(`lock-timeout:${lock}`);
      sleepSync(20);
    }
  }

  held.add(lock);
  try {
    return fn();
  } finally {
    held.delete(lock);
    try {
      fs.closeSync(fd);
    } catch {
      // 이미 닫힘
    }
    try {
      // 내가 만든 잠금일 때만 지운다. 남이 회수해 새로 만든 것을 지우면 안 된다.
      if (fs.readFileSync(lock, 'utf8') === mark) fs.unlinkSync(lock);
    } catch {
      // 이미 지워졌거나 읽을 수 없다
    }
  }
}
