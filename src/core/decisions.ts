import type { CommittedFile } from './commits';
import { type Hunk, diffLines, sameHunk } from './diff';
import type { Baseline, Store } from './store';
import { decodeText, joinLines, replaceLines, sameLines, splitLines } from './text';

/** How decisions reach project files. The editor supplies the real one, tests a simple one. */
export interface Files {
  /** Current content, including unsaved changes. Null when the file does not exist. */
  read(file: string): Promise<{ text: string; dirty: boolean } | null>;
  write(file: string, text: string): Promise<void>;
  trash(file: string): Promise<void>;
}

export interface PendingView {
  path: string;
  status: 'modified' | 'new' | 'missing';
  hunks: Hunk[];
  /** How many decisions were made in this file since it became pending. */
  decided: number;
  baseText: string;
  /** Null when the file is missing. */
  currentText: string | null;
  dirty: boolean;
}

export interface BatchResult {
  done: number;
  failures: { path: string; message: string }[];
}

export interface RevertResult extends BatchResult {
  /** What came back. `line` is where a single hunk was when it was decided; 0 for a whole file. */
  reverted: { path: string; kind: 'accept' | 'reject'; line: number }[];
}

type Step = { before: Baseline; line: number } & (
  | { kind: 'accept' }
  | { kind: 'reject'; textBefore: string | null; textAfter: string | null }
);

const HISTORY_LIMIT = 20;
const STALE = 'The file has changed since this was shown. Check the updated view and try again.';

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function sameText(a: string | null, b: string | null) {
  if (a === null || b === null) return a === b;
  return sameLines(splitLines(a).lines, splitLines(b).lines);
}

export class Reviewer {
  private readonly history: Step[][] = [];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: Store,
    private readonly files: Files,
  ) {}

  get canRevert() {
    return this.history.length > 0;
  }

  /** Undefined when nothing is pending in the file any more. */
  inspect(file: string): Promise<PendingView | undefined> {
    return this.serial(() => this.look(file));
  }

  acceptHunk(file: string, shown: Hunk) {
    return this.serial(async () => {
      const { entry, view } = await this.require(file);
      const hunk = this.match(view, shown);
      if (view.status !== 'modified' || view.hunks.length === 1) {
        this.record([this.acceptEntry(entry)]);
        return;
      }
      const base = splitLines(view.baseText);
      const current = splitLines(view.currentText ?? '');
      const next = replaceLines(
        base,
        hunk.baseStart,
        hunk.baseLines.length,
        current,
        hunk.currentStart,
        hunk.currentLines.length,
      );
      this.store.put({ ...entry, base: Buffer.from(joinLines(next)), revision: entry.revision + 1 });
      this.record([{ kind: 'accept', before: entry, line: hunk.currentStart }]);
    });
  }

  rejectHunk(file: string, shown: Hunk) {
    return this.serial(async () => {
      const { entry, view } = await this.require(file);
      const hunk = this.match(view, shown);
      if (view.status !== 'modified') {
        this.record([await this.rejectEntry(entry, view)]);
        return;
      }
      const base = splitLines(view.baseText);
      const current = splitLines(view.currentText ?? '');
      const next = joinLines(
        replaceLines(
          current,
          hunk.currentStart,
          hunk.currentLines.length,
          base,
          hunk.baseStart,
          hunk.baseLines.length,
        ),
      );
      await this.files.write(file, next);
      // From here on a late, parallel hook call must not replace the Baseline.
      this.store.put({ ...entry, revision: entry.revision + 1 });
      this.record([
        { kind: 'reject', before: entry, line: hunk.currentStart, textBefore: view.currentText, textAfter: next },
      ]);
    });
  }

  acceptFile(file: string) {
    return this.serial(async () => {
      const { entry } = await this.require(file);
      this.record([this.acceptEntry(entry)]);
    });
  }

  rejectFile(file: string) {
    return this.serial(async () => {
      const { entry, view } = await this.require(file);
      this.record([await this.rejectEntry(entry, view)]);
    });
  }

  keepAll(): Promise<BatchResult> {
    return this.batch(async (entry) => this.acceptEntry(entry));
  }

  undoAll(): Promise<BatchResult> {
    return this.batch(async (entry) => {
      const view = await this.look(entry.path);
      return view && this.rejectEntry(entry, view);
    });
  }

  /** Accepts what went into a commit, as one decision. Returns how many files that touched. */
  acceptCommitted(files: CommittedFile[]): Promise<number> {
    return this.serial(async () => {
      const steps: Step[] = [];
      for (const committed of files) {
        const view = await this.look(committed.path);
        const entry = this.store.get(committed.path);
        if (!view || !entry) continue;
        if (!view.dirty && sameText(committed.after, view.currentText)) {
          steps.push(this.acceptEntry(entry));
          continue;
        }
        const base = this.committedBase(entry, view, committed);
        if (base === undefined) continue;
        this.store.put({ ...entry, base: Buffer.from(base), revision: entry.revision + 1 });
        steps.push({ kind: 'accept', before: entry, line: 0 });
      }
      if (steps.length > 0) this.record(steps);
      return steps.length;
    });
  }

  /** The new Baseline when only a part of the changes was committed, undefined when nothing can be accepted. */
  private committedBase(entry: Baseline, view: PendingView, { before, after }: CommittedFile): string | undefined {
    if (after === null) return undefined;
    const oldBase = entry.base === null ? null : view.baseText;
    if (sameText(oldBase, after)) return undefined;
    const current = view.currentText;
    if (sameText(oldBase, before)) {
      // Git may store LF for a file that has CRLF on disk.
      const isConverted = (current ?? view.baseText).includes('\r\n') && !after.includes('\r\n');
      return isConverted ? after.replace(/\n/g, '\r\n') : after;
    }
    // The Baseline holds uncommitted work of the user, so take over only the changes the commit has too.
    if (oldBase === null || current === null) return undefined;
    const now = splitLines(current);
    const left = diffLines(splitLines(after).lines, now.lines);
    const isLeft = (hunk: Hunk) =>
      left.some(
        (other) =>
          other.currentStart <= hunk.currentStart + hunk.currentLines.length &&
          hunk.currentStart <= other.currentStart + other.currentLines.length,
      );
    const accepted = view.hunks.filter((hunk) => !isLeft(hunk));
    if (accepted.length === 0) return undefined;
    const base = accepted.reduceRight(
      (lines, hunk) =>
        replaceLines(lines, hunk.baseStart, hunk.baseLines.length, now, hunk.currentStart, hunk.currentLines.length),
      splitLines(oldBase),
    );
    return joinLines(base);
  }

  revertLast(): Promise<RevertResult> {
    return this.serial(async () => {
      const steps = this.history.at(-1);
      const result: RevertResult = { done: 0, failures: [], reverted: [] };
      if (!steps) return result;
      const left: Step[] = [];
      for (const step of steps) {
        try {
          await this.revert(step);
          result.done++;
          result.reverted.push({ path: step.before.path, kind: step.kind, line: step.line });
        } catch (error) {
          left.push(step);
          result.failures.push({ path: step.before.path, message: messageOf(error) });
        }
      }
      this.history.pop();
      if (left.length > 0) this.history.push(left);
      return result;
    });
  }

  private async revert(step: Step) {
    const file = step.before.path;
    if (step.kind === 'reject') {
      const current = await this.files.read(file);
      if (!sameText(current?.text ?? null, step.textAfter)) {
        throw new Error('The file has changed since it was rejected, so the rejected code was not put back.');
      }
      if (step.textBefore === null) await this.files.trash(file);
      else await this.files.write(file, step.textBefore);
    }
    this.store.put(step.before);
  }

  private acceptEntry(entry: Baseline): Step {
    this.store.remove(entry.path);
    return { kind: 'accept', before: entry, line: 0 };
  }

  private async rejectEntry(entry: Baseline, view: PendingView): Promise<Step> {
    let textAfter: string | null = null;
    if (entry.base === null) {
      if (view.dirty) throw new Error('This new file has unsaved changes. Save or close it first.');
      await this.files.trash(entry.path);
    } else {
      textAfter = view.baseText;
      await this.files.write(entry.path, textAfter);
    }
    // An unsaved document still differs from the disk, so its entry stays until it is saved.
    if (view.dirty) this.store.put({ ...entry, revision: entry.revision + 1 });
    else this.store.remove(entry.path);
    return { kind: 'reject', before: entry, line: 0, textBefore: view.currentText, textAfter };
  }

  private batch(decide: (entry: Baseline) => Promise<Step | undefined>): Promise<BatchResult> {
    return this.serial(async () => {
      const steps: Step[] = [];
      const failures: BatchResult['failures'] = [];
      for (const entry of this.store.list()) {
        try {
          const step = await decide(entry);
          if (step) steps.push(step);
        } catch (error) {
          failures.push({ path: entry.path, message: messageOf(error) });
        }
      }
      if (steps.length > 0) this.record(steps);
      return { done: steps.length, failures };
    });
  }

  private async look(file: string): Promise<PendingView | undefined> {
    const entry = this.store.get(file);
    if (!entry) return undefined;
    const current = await this.files.read(file);
    const baseText = entry.base ? decodeText(entry.base) : '';
    if (baseText === undefined) throw new Error('The saved copy is not readable as text.');

    if (!current) {
      if (entry.base !== null) {
        return {
          path: entry.path,
          status: 'missing',
          hunks: [],
          decided: entry.revision,
          baseText,
          currentText: null,
          dirty: false,
        };
      }
      this.store.remove(file);
      return undefined;
    }

    const lines = splitLines(current.text).lines;
    const hunks =
      entry.base === null
        ? [{ baseStart: 0, baseLines: [], currentStart: 0, currentLines: lines }]
        : diffLines(splitLines(baseText).lines, lines);
    if (hunks.length === 0 && !current.dirty) {
      this.store.remove(file);
      return undefined;
    }
    return {
      path: entry.path,
      status: entry.base === null ? 'new' : 'modified',
      hunks,
      decided: entry.revision,
      baseText,
      currentText: current.text,
      dirty: current.dirty,
    };
  }

  private async require(file: string) {
    const view = await this.look(file);
    const entry = this.store.get(file);
    if (!view || !entry) throw new Error('Nothing is pending in this file any more.');
    return { entry, view };
  }

  private match(view: PendingView, shown: Hunk): Hunk {
    const hunk = view.hunks.find((h) => sameHunk(h, shown));
    if (!hunk) throw new Error(STALE);
    return hunk;
  }

  private record(steps: Step[]) {
    this.history.push(steps);
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
  }

  private serial<T>(action: () => Promise<T>): Promise<T> {
    const run = this.queue.then(action);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
