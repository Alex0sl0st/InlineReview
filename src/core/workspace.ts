import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { type GitPosition, gitPosition, movedByGit } from './gitMoves';
import { isRunning, retry, withLock } from './lock';
import { type Baseline, type Store, isSecret, readReviewable, safeName, writeWhole } from './store';

const MAX_FILES = 20_000;
/** A command that changed more files than this is offered to the user first. */
const BATCH_LIMIT = 100;
const RUN_KEPT_MS = 24 * 60 * 60 * 1000;
const BEFORE_WAIT_MS = 10_000;
const AFTER_WAIT_MS = 20_000;
/** Used until the extension has written the user's settings. */
const FALLBACK_CONFIG: Config = { ignoredFolders: ['node_modules'], acceptOnCommit: false };

/** Size, modification time and content hash. The hash is null for files we do not review. */
type Entry = [size: number, mtimeMs: number, hash: string | null];
/** By path relative to the project, with forward slashes. */
type Files = Map<string, Entry>;

interface Run {
  startedAt: number;
  ignored: string[];
  git?: GitPosition;
  files: Files;
}

interface Side {
  relative: string;
  /** Null: the file does not exist. Undefined: we cannot tell what is in it. */
  hash: string | null | undefined;
  at: number;
}

class TooManyFiles extends Error {
  constructor() {
    super(`The project has more than ${MAX_FILES} files, so changes made by terminal commands are not shown.`);
  }
}

const fold = (relative: string) => (process.platform === 'win32' ? relative.toLowerCase() : relative);

function isMissing(error: unknown) {
  return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');
}

/** Settings of the user that the hook script needs. */
export interface Config {
  ignoredFolders: string[];
  acceptOnCommit: boolean;
}

export function saveConfig(storeDir: string, config: Config) {
  writeWhole(path.join(storeDir, 'config.json'), JSON.stringify(config));
}

/** Deletes everything kept for terminal commands. Files waiting for a decision stay. */
export function removeWorkspace(storeDir: string) {
  if (!fs.existsSync(storeDir)) return;
  withLock(path.join(storeDir, 'workspace.lock'), BEFORE_WAIT_MS, () => {
    for (const name of ['workspace', 'runs', 'batches', 'settled']) {
      fs.rmSync(path.join(storeDir, name), { recursive: true, force: true, maxRetries: 5 });
    }
  });
}

/** Frees the space of projects that have not been opened for a long time. */
export function removeOldWorkspaces(projectsDir: string, olderThanMs: number) {
  if (!fs.existsSync(projectsDir)) return;
  for (const name of fs.readdirSync(projectsDir)) {
    const storeDir = path.join(projectsDir, name);
    // project.json is written each time the project is opened.
    const opened = fs.statSync(path.join(storeDir, 'project.json'), { throwIfNoEntry: false })?.mtimeMs;
    if (opened === undefined || Date.now() - opened < olderThanMs) continue;
    if (!isExtensionRunning(storeDir) && fs.existsSync(path.join(storeDir, 'workspace'))) removeWorkspace(storeDir);
  }
}

export function isExtensionRunning(storeDir: string): boolean {
  try {
    return isRunning(JSON.parse(fs.readFileSync(path.join(storeDir, 'alive.json'), 'utf8')).pid);
  } catch {
    return false;
  }
}

/** The Working Copy: what the project's text files looked like when we last checked. */
export class Workspace {
  private readonly blobsDir: string;
  private readonly runsDir: string;
  private readonly indexPath: string;

  constructor(
    private readonly store: Store,
    private readonly projectDir: string,
  ) {
    this.blobsDir = path.join(store.dir, 'workspace', 'blobs');
    this.indexPath = path.join(store.dir, 'workspace', 'index.json');
    this.runsDir = path.join(store.dir, 'runs');
    fs.mkdirSync(this.blobsDir, { recursive: true });
    fs.mkdirSync(this.runsDir, { recursive: true });
  }

  /** Brings the copy up to date when the project is opened. */
  sync() {
    this.locked(AFTER_WAIT_MS, () => {
      this.dropOldRuns();
      try {
        this.saveIndex(this.scan(this.readIndex() ?? new Map(), this.config().ignoredFolders));
      } catch (error) {
        // An empty index tells the hook not to walk a huge project before every command.
        if (error instanceof TooManyFiles) writeWhole(this.indexPath, JSON.stringify({ tooMany: true }));
        throw error;
      }
      this.dropUnusedBlobs();
    });
  }

  /** Before a command: remembers the current state of all files. */
  begin(id: string) {
    const startedAt = Date.now();
    this.locked(BEFORE_WAIT_MS, () => {
      const known = this.readIndex();
      if (known === null) return;
      const ignored = this.config().ignoredFolders;
      const files = this.scan(known ?? new Map(), ignored);
      this.saveIndex(files);
      const run = { startedAt, ignored, git: gitPosition(this.projectDir), files: [...files] };
      writeWhole(this.runPath(id), JSON.stringify(run));
    });
  }

  /** After a command: files it changed become pending. */
  finish(id: string) {
    if (!fs.existsSync(this.runPath(id))) return;
    this.locked(AFTER_WAIT_MS, () => {
      const run = this.readRun(this.runPath(id));
      const files = this.scan(this.readIndex() ?? run.files, run.ignored);
      const changes = this.compare(run, files);
      if (changes.length > BATCH_LIMIT) this.store.saveBatch(id, changes);
      else if (changes.length > 0) this.store.addEarliest(changes);
      this.saveIndex(files);
      fs.rmSync(this.runPath(id), { force: true });
    });
  }

  private compare(run: Run, files: Files): Baseline[] {
    const before = new Map<string, Side>();
    const after = new Map<string, Side>();
    const side = (relative: string, entry: Entry): Side => ({
      relative,
      hash: entry[2] ?? undefined,
      at: run.startedAt,
    });
    for (const [relative, entry] of run.files) before.set(fold(relative), side(relative, entry));
    for (const [relative, entry] of files) after.set(fold(relative), side(relative, entry));

    // The user decided on these while the command was running, so that state is what counts.
    const isIgnored = this.ignoring(run.ignored);
    for (const entry of this.store.settledSince(run.startedAt)) {
      const relative = path.relative(this.projectDir, entry.path).split(path.sep).join('/');
      const parts = relative.split('/');
      if (parts.some((_, i) => isIgnored(parts.slice(0, i + 1).join('/'), i < parts.length - 1))) continue;
      const hash = entry.base ? this.saveBlob(entry.base) : null;
      before.set(fold(relative), { relative, hash, at: entry.capturedAt });
    }

    const changes = [];
    for (const name of new Set([...before.keys(), ...after.keys()])) {
      const old = before.get(name);
      const now = after.get(name);
      const oldHash = old ? old.hash : null;
      const newHash = now ? now.hash : null;
      if (oldHash === undefined || newHash === undefined || oldHash === newHash) continue;
      changes.push({
        path: path.join(this.projectDir, (now ?? old)!.relative),
        before: oldHash === null ? null : this.readBlob(oldHash),
        after: newHash === null ? null : this.readBlob(newHash),
        at: old?.at ?? run.startedAt,
      });
    }
    const moved = movedByGit(run.git, changes, this.config().acceptOnCommit);
    return changes
      .filter((change) => !moved.has(change.path))
      .map((change) => ({ path: change.path, base: change.before, capturedAt: change.at, revision: 0 }));
  }

  /** Reads only files whose size or time differs from what is known, and saves their content. */
  private scan(known: Files, ignored: string[]): Files {
    const files: Files = new Map();
    const isIgnored = this.ignoring(ignored);

    const visitFile = (relative: string) => {
      const file = path.join(this.projectDir, relative);
      // Taken before reading: a change in between is then noticed by the next check.
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat) return;
      if (files.size >= MAX_FILES) throw new TooManyFiles();
      const old = known.get(relative);
      if (old && old[0] === stat.size && old[1] === stat.mtimeMs) {
        files.set(relative, old);
        return;
      }
      try {
        const bytes = readReviewable(file);
        if (bytes !== null) files.set(relative, [stat.size, stat.mtimeMs, bytes ? this.saveBlob(bytes) : null]);
      } catch (error) {
        if (isMissing(error)) return;
        files.set(relative, old ?? [stat.size, -1, null]); // Unreadable now; the next check tries again.
      }
    };

    const visitFolder = (folder: string) => {
      let items: fs.Dirent[];
      try {
        items = fs.readdirSync(path.join(this.projectDir, folder), { withFileTypes: true });
      } catch (error) {
        if (folder === '') throw error;
        if (isMissing(error)) return;
        // A folder we may not read is not a deleted one.
        for (const [relative, entry] of known) if (relative.startsWith(`${folder}/`)) files.set(relative, entry);
        return;
      }
      for (const item of items) {
        const relative = folder === '' ? item.name : `${folder}/${item.name}`;
        // Links are neither files nor folders here, so they are skipped.
        if (item.isDirectory()) {
          if (!isIgnored(relative, true)) visitFolder(relative);
        } else if (item.isFile() && !isIgnored(relative, false)) visitFile(relative);
      }
    };

    visitFolder('');
    return files;
  }

  private ignoring(folders: string[]) {
    const names = new Set(['.git', ...folders].map((name) => name.toLowerCase()));
    return (relative: string, isFolder: boolean) => {
      const name = path.posix.basename(relative).toLowerCase();
      if (isSecret(name)) return true;
      if (isFolder) return names.has(name) || relative === '.claude/worktrees';
      return name === '.git' || name.endsWith('.ipynb');
    };
  }

  private config(): Config {
    try {
      return { ...FALLBACK_CONFIG, ...JSON.parse(fs.readFileSync(path.join(this.store.dir, 'config.json'), 'utf8')) };
    } catch (error) {
      if (!isMissing(error)) throw error;
      return FALLBACK_CONFIG;
    }
  }

  /** Undefined when there is no copy yet, null when the project is too big for one. */
  private readIndex(): Files | null | undefined {
    let text: string;
    try {
      text = retry(() => fs.readFileSync(this.indexPath, 'utf8'));
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
    const { files, tooMany } = JSON.parse(text);
    return tooMany ? null : new Map(files);
  }

  private saveIndex(files: Files) {
    writeWhole(this.indexPath, JSON.stringify({ files: [...files] }));
  }

  private runPath(id: string) {
    return path.join(this.runsDir, `${safeName(id)}.json`);
  }

  private readRun(file: string): Run {
    const run = JSON.parse(retry(() => fs.readFileSync(file, 'utf8')));
    return { ...run, files: new Map(run.files) };
  }

  private runFiles() {
    return fs
      .readdirSync(this.runsDir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => path.join(this.runsDir, name));
  }

  /** Runs of commands the user did not allow never finish. */
  private dropOldRuns() {
    for (const file of this.runFiles()) {
      if (Date.now() - fs.statSync(file).mtimeMs > RUN_KEPT_MS) fs.rmSync(file, { force: true });
    }
  }

  private blobPath(hash: string) {
    return path.join(this.blobsDir, hash);
  }

  private saveBlob(bytes: Buffer): string {
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
    if (!fs.existsSync(this.blobPath(hash))) writeWhole(this.blobPath(hash), bytes);
    return hash;
  }

  private readBlob(hash: string): Buffer {
    return retry(() => fs.readFileSync(this.blobPath(hash)));
  }

  private dropUnusedBlobs() {
    const used = new Set<string>();
    const collect = (files: Files) => {
      for (const [, , hash] of files.values()) if (hash) used.add(hash);
    };
    collect(this.readIndex() ?? new Map());
    for (const file of this.runFiles()) collect(this.readRun(file).files);
    for (const name of fs.readdirSync(this.blobsDir)) {
      if (!used.has(name)) fs.rmSync(path.join(this.blobsDir, name), { force: true });
    }
  }

  private locked(waitMs: number, action: () => void) {
    withLock(path.join(this.store.dir, 'workspace.lock'), waitMs, action);
  }
}
