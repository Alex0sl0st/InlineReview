import * as fs from 'node:fs';

/** Even a living process is not trusted for longer: its id may have been reused after a crash. */
const LOCK_LIMIT_MS = 120_000;
const UNREADABLE_LIMIT_MS = 10_000;

function pause(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Windows refuses for a moment while another process has the file open. */
export function retry<T>(action: () => T): T {
  for (let attempt = 0; ; attempt++) {
    try {
      return action();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw error;
      pause(10);
    }
  }
}

export function isRunning(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0); // Signal 0 only checks that the process exists.
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function isAbandoned(lock: string): boolean {
  const stat = fs.statSync(lock, { throwIfNoEntry: false });
  if (!stat) return false;
  const age = Date.now() - stat.mtimeMs;
  if (age > LOCK_LIMIT_MS) return true;
  let owner: number;
  try {
    owner = Number.parseInt(fs.readFileSync(lock, 'utf8'), 10);
  } catch {
    return false;
  }
  // The owner may not have written its id yet.
  return Number.isNaN(owner) ? age > UNREADABLE_LIMIT_MS : !isRunning(owner);
}

/** Runs the action while no other process holds the same lock file. */
export function withLock<T>(lock: string, waitMs: number, action: () => T): T {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (!['EEXIST', 'EPERM', 'EACCES'].includes(code)) throw error;
      if (Date.now() > deadline) throw new Error('Inline Review storage is busy. Try again.');
      if (isAbandoned(lock)) fs.rmSync(lock, { force: true });
      else pause(5);
    }
  }
  try {
    return action();
  } finally {
    retry(() => fs.rmSync(lock, { force: true }));
  }
}
