import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { retry, withLock } from './lock';
import { decodeText } from './text';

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
const MAX_FILE_BYTES = 1024 * 1024;

export function pathKey(file: string): string {
  const full = path.resolve(file);
  const normal = process.platform === 'win32' ? full.toLowerCase() : full;
  return createHash('sha256').update(normal).digest('hex').slice(0, 16);
}

export function isInside(folder: string, file: string): boolean {
  const relative = path.relative(path.resolve(folder), path.resolve(file));
  return relative !== '' && relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative);
}

/** Files that usually hold passwords or keys. */
export function isSecret(name: string): boolean {
  return /^\.env(\.|rc$|$)|\.(pem|key|p12|pfx)$|^id_(rsa|dsa|ecdsa|ed25519)$/i.test(name);
}

/** Null when the file does not exist, undefined when it is not a text file we review. */
export function readReviewable(file: string): Buffer | null | undefined {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return undefined;
  const bytes = retry(() => fs.readFileSync(file));
  return decodeText(bytes) === undefined ? undefined : bytes;
}

export function writeWhole(file: string, data: string | Buffer) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, data);
  retry(() => fs.renameSync(temporary, file));
}

export function safeName(id: string) {
  return id.replace(/[^\w-]/g, '_');
}

/** Files on disk shared by the extension and the hook script. */
export class Store {
  readonly pendingDir: string;
  readonly batchesDir: string;
  private readonly candidatesDir: string;
  private readonly settledDir: string;

  constructor(readonly dir: string) {
    this.pendingDir = path.join(dir, 'pending');
    this.candidatesDir = path.join(dir, 'candidates');
    this.batchesDir = path.join(dir, 'batches');
    this.settledDir = path.join(dir, 'settled');
    for (const folder of [this.pendingDir, this.candidatesDir, this.batchesDir, this.settledDir]) {
      fs.mkdirSync(folder, { recursive: true });
    }
  }

  list(): Baseline[] {
    return this.readAll(this.pendingDir).sort((a, b) => a.path.localeCompare(b.path));
  }

  get(file: string): Baseline | undefined {
    return this.read(this.pendingPath(file));
  }

  put(entry: Baseline) {
    this.locked(() => this.write(this.pendingPath(entry.path), entry));
  }

  remove(file: string) {
    this.locked(() => {
      this.settle(file);
      this.erase(this.pendingPath(file));
    });
  }

  /** Contents of files that stopped being pending since the given time. */
  settledSince(time: number): Baseline[] {
    return this.readAll(this.settledDir).filter((entry) => entry.capturedAt >= time);
  }

  saveCandidate(id: string, file: string, base: Buffer | null) {
    this.write(this.candidatePath(id), { path: file, base, capturedAt: Date.now(), revision: 0 });
  }

  /** Called once the edit has really happened. */
  promoteCandidate(id: string) {
    const from = this.candidatePath(id);
    const candidate = this.read(from);
    if (!candidate) return;
    this.addEarliest([candidate]);
    this.erase(from);
  }

  /** Makes files pending. A file has one Baseline, so an entry already there stays unless it is newer. */
  addEarliest(entries: Baseline[]) {
    this.locked(() => {
      for (const entry of entries) {
        const pending = this.get(entry.path);
        // Parallel changes of one file can be confirmed out of order: the earliest copy is the real Baseline.
        if (!pending || (pending.revision === 0 && entry.capturedAt < pending.capturedAt)) {
          this.write(this.pendingPath(entry.path), entry);
        }
      }
    });
  }

  // A batch holds the changes of one command that touched too many files to add without asking.

  saveBatch(id: string, entries: Baseline[]) {
    const folder = this.batchPath(id);
    fs.mkdirSync(folder, { recursive: true });
    for (const entry of entries) this.write(path.join(folder, pathKey(entry.path)), entry);
    writeWhole(`${folder}.json`, JSON.stringify({ count: entries.length })); // Last: now it is complete.
  }

  batches(): { id: string; count: number }[] {
    return fs
      .readdirSync(this.batchesDir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => {
        const { count } = JSON.parse(retry(() => fs.readFileSync(path.join(this.batchesDir, name), 'utf8')));
        return { id: name.slice(0, -5), count };
      });
  }

  addBatch(id: string) {
    this.addEarliest(this.readAll(this.batchPath(id)));
    this.dropBatch(id);
  }

  dropBatch(id: string) {
    retry(() => fs.rmSync(`${this.batchPath(id)}.json`, { force: true }));
    fs.rmSync(this.batchPath(id), { recursive: true, force: true, maxRetries: 5 });
  }

  dropOldCopies(olderThanMs: number) {
    const limit = Date.now() - olderThanMs;
    for (const folder of [this.candidatesDir, this.settledDir]) {
      for (const name of fs.readdirSync(folder)) {
        const file = path.join(folder, name);
        const stat = fs.statSync(file, { throwIfNoEntry: false });
        if (stat && stat.mtimeMs < limit) fs.rmSync(file, { force: true });
      }
    }
  }

  /**
   * A command that is still running compares files with their state from before it started.
   * This tells it that the user has decided on the file since, so the decision is not shown as a new change.
   */
  private settle(file: string) {
    const base = isSecret(path.basename(file)) ? undefined : readReviewable(file);
    if (base === undefined) return;
    this.write(path.join(this.settledDir, pathKey(file)), { path: file, base, capturedAt: Date.now(), revision: 0 });
  }

  private readAll(folder: string): Baseline[] {
    return fs
      .readdirSync(folder)
      .filter((name) => name.endsWith('.json'))
      .map((name) => this.read(path.join(folder, name.slice(0, -5))))
      .filter((entry) => entry !== undefined);
  }

  private batchPath(id: string) {
    return path.join(this.batchesDir, safeName(id));
  }

  private pendingPath(file: string) {
    return path.join(this.pendingDir, pathKey(file));
  }

  private candidatePath(id: string) {
    return path.join(this.candidatesDir, safeName(id));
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
    withLock(path.join(this.dir, 'store.lock'), LOCK_WAIT_MS, action);
  }
}
