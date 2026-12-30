import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** A Pending File's Baseline. `base` is null when the file did not exist. */
export interface Baseline {
  path: string;
  base: Buffer | null;
  capturedAt: number;
  /** Grows with each decision; 0 means nothing has been decided yet. */
  revision: number;
}

interface Meta {
  path: string;
  existed: boolean;
  capturedAt: number;
  revision: number;
}

const LOCK_WAIT_MS = 2000;
const LOCK_STALE_MS = 10_000;

export function pathKey(file: string): string {
  const full = path.resolve(file);
  const normal = process.platform === 'win32' ? full.toLowerCase() : full;
  return createHash('sha256').update(normal).digest('hex').slice(0, 16);
}

export function isInside(folder: string, file: string): boolean {
  const relative = path.relative(path.resolve(folder), path.resolve(file));
  return relative !== '' && relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative);
}

function pause(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Windows refuses for a moment while another process has the file open. */
function retry<T>(action: () => T): T {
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

function writeWhole(file: string, data: string | Buffer) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, data);
  retry(() => fs.renameSync(temporary, file));
}

/** Files on disk shared by the extension and the hook script. */
export class Store {
  readonly pendingDir: string;
  private readonly candidatesDir: string;

  constructor(readonly dir: string) {
    this.pendingDir = path.join(dir, 'pending');
    this.candidatesDir = path.join(dir, 'candidates');
    fs.mkdirSync(this.pendingDir, { recursive: true });
    fs.mkdirSync(this.candidatesDir, { recursive: true });
  }

  list(): Baseline[] {
    return fs
      .readdirSync(this.pendingDir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => this.read(path.join(this.pendingDir, name.slice(0, -5))))
      .filter((entry) => entry !== undefined)
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  get(file: string): Baseline | undefined {
    return this.read(this.pendingPath(file));
  }

  put(entry: Baseline) {
    this.locked(() => this.write(this.pendingPath(entry.path), entry));
  }

  remove(file: string) {
    this.locked(() => this.erase(this.pendingPath(file)));
  }

  saveCandidate(id: string, file: string, base: Buffer | null) {
    this.write(this.candidatePath(id), { path: file, base, capturedAt: Date.now(), revision: 0 });
  }

  /** Called once the edit has really happened. */
  promoteCandidate(id: string) {
    const from = this.candidatePath(id);
    const candidate = this.read(from);
    if (!candidate) return;
    this.locked(() => {
      const pending = this.get(candidate.path);
      // Parallel edits of one file can be confirmed out of order: the earliest copy is the real Baseline.
      if (!pending || (pending.revision === 0 && candidate.capturedAt < pending.capturedAt)) {
        this.write(this.pendingPath(candidate.path), candidate);
      }
    });
    this.erase(from);
  }

  dropOldCandidates(olderThanMs: number) {
    const limit = Date.now() - olderThanMs;
    for (const name of fs.readdirSync(this.candidatesDir)) {
      const file = path.join(this.candidatesDir, name);
      if (fs.statSync(file).mtimeMs < limit) fs.rmSync(file, { force: true });
    }
  }

  private pendingPath(file: string) {
    return path.join(this.pendingDir, pathKey(file));
  }

  private candidatePath(id: string) {
    return path.join(this.candidatesDir, id.replace(/[^\w-]/g, '_'));
  }

  private read(stem: string): Baseline | undefined {
    try {
      const meta = JSON.parse(retry(() => fs.readFileSync(`${stem}.json`, 'utf8'))) as Meta;
      const base = meta.existed ? retry(() => fs.readFileSync(`${stem}.base`)) : null;
      return { path: meta.path, base, capturedAt: meta.capturedAt, revision: meta.revision };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  private write(stem: string, { path: file, base, capturedAt, revision }: Baseline) {
    if (base) writeWhole(`${stem}.base`, base);
    const meta: Meta = { path: file, existed: base !== null, capturedAt, revision };
    writeWhole(`${stem}.json`, JSON.stringify(meta));
    if (!base) fs.rmSync(`${stem}.base`, { force: true });
  }

  private erase(stem: string) {
    retry(() => fs.rmSync(`${stem}.json`, { force: true }));
    retry(() => fs.rmSync(`${stem}.base`, { force: true }));
  }

  private locked(action: () => void) {
    const lock = path.join(this.dir, 'lock');
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        fs.mkdirSync(lock);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? '';
        if (!['EEXIST', 'EPERM', 'EACCES'].includes(code)) throw error;
        const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
        if (age > LOCK_STALE_MS) fs.rmSync(lock, { recursive: true, force: true });
        else if (Date.now() > deadline) throw new Error('Inline Review storage is busy. Try again.');
        else pause(5);
      }
    }
    try {
      action();
    } finally {
      retry(() => fs.rmSync(lock, { recursive: true, force: true }));
    }
  }
}
