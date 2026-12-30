import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { gitPathKey, gitPosition, headSteps } from './gitMoves';
import { writeWhole } from './store';
import { decodeText } from './text';

/** Text of one file before and after a commit, null when the file did not exist. */
export interface CommittedFile {
  path: string;
  before: string | null;
  after: string | null;
}

interface Commit {
  from: string;
  to: string;
}

interface Seen {
  headLog: string;
  size: number;
  mtimeMs: number;
  /** The last line already read. Finds the place again after git has shortened its log. */
  tail: string;
}

const NOTHING = /^0+$/;

function git(root: string, args: string[], input = ''): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const output: Buffer[] = [];
    let errors = '';
    child.stdout.on('data', (data: Buffer) => output.push(data));
    child.stderr.on('data', (data) => (errors += data));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(output));
      else reject(new Error(`git ${args[0]} failed: ${errors.trim()}`));
    });
    child.stdin.on('error', () => undefined); // The exit code tells what went wrong.
    child.stdin.end(input);
  });
}

/** Contents by name such as "<commit>:<path>". Undefined for what is not text. */
async function readObjects(root: string, names: string[]): Promise<(string | null | undefined)[]> {
  const output = await git(root, ['cat-file', '--batch'], names.map((name) => `${name}\n`).join(''));
  let position = 0;
  return names.map((name) => {
    const end = output.indexOf(10, position);
    const header = output.subarray(position, end).toString('utf8');
    position = end + 1;
    if (header === `${name} missing`) return null;
    const [, type, size] = header.split(' ');
    const bytes = output.subarray(position, position + Number(size));
    position += Number(size) + 1;
    return type === 'blob' ? decodeText(bytes) : undefined;
  });
}

/** Finds commits made since the last look, also while the editor was closed. */
export class CommitLog {
  private readonly seenPath: string;

  constructor(
    storeDir: string,
    private readonly projectDir: string,
  ) {
    this.seenPath = path.join(storeDir, 'commits.json');
  }

  /** The file git appends to, for watching. */
  get headLog(): string | undefined {
    return gitPosition(this.projectDir)?.headLog;
  }

  /** Passes the given files as each new commit changed them, oldest commit first. A commit is reported once. */
  async read(files: string[], report: (committed: CommittedFile[]) => Promise<void>) {
    const position = gitPosition(this.projectDir);
    if (!position) return;
    const { root, headLog } = position;
    const stat = fs.statSync(headLog, { throwIfNoEntry: false });
    const size = stat?.size ?? 0;
    const mtimeMs = stat?.mtimeMs ?? 0;
    const seen = this.readSeen();
    if (seen?.headLog === headLog && seen.size === size && seen.mtimeMs === mtimeMs) return;

    const log = size > 0 ? fs.readFileSync(headLog) : Buffer.alloc(0);
    const complete = log.subarray(0, log.lastIndexOf(10) + 1);
    const start = seen?.headLog === headLog ? findEnd(complete, seen) : undefined;
    try {
      if (start === undefined || files.length === 0) return;
      for (const step of headSteps(complete.subarray(start))) {
        // Pulls, branch switches and the like only move finished commits around.
        if (!step.message.startsWith('commit')) continue;
        const committed = await this.changedFiles(root, step, files);
        if (committed.length > 0) await report(committed);
      }
    } finally {
      const tail = complete.subarray(complete.lastIndexOf(10, -2) + 1).toString('latin1');
      const next: Seen = { headLog, size: complete.length, mtimeMs, tail };
      writeWhole(this.seenPath, JSON.stringify(next));
    }
  }

  private async changedFiles(root: string, { from, to }: Commit, files: string[]): Promise<CommittedFile[]> {
    const args = NOTHING.test(from)
      ? ['ls-tree', '-r', '-z', '--name-only', '--full-tree', to]
      : ['diff', '--name-only', '--no-renames', '-z', from, to];
    const names = (await git(root, args)).toString('utf8').split('\0');
    const byKey = new Map(names.filter(Boolean).map((name) => [gitPathKey(name), name]));
    const found = files.flatMap((file) => {
      const name = byKey.get(gitPathKey(path.relative(root, file).split(path.sep).join('/')));
      return name === undefined ? [] : [{ file, name }];
    });
    if (found.length === 0) return [];
    const contents = await readObjects(
      root,
      found.flatMap(({ name }) => [`${from}:${name}`, `${to}:${name}`]),
    );
    return found.flatMap(({ file }, i) => {
      const before = contents[i * 2];
      const after = contents[i * 2 + 1];
      return before === undefined || after === undefined ? [] : [{ path: file, before, after }];
    });
  }

  private readSeen(): Seen | undefined {
    try {
      return JSON.parse(fs.readFileSync(this.seenPath, 'utf8'));
    } catch {
      return undefined;
    }
  }
}

/** Where the unread part of the log starts, undefined when that cannot be told. */
function findEnd(log: Buffer, { size, tail }: Seen): number | undefined {
  const known = Buffer.from(tail, 'latin1');
  if (log.subarray(Math.max(0, size - known.length), size).equals(known)) return size;
  const place = log.lastIndexOf(known);
  return place === -1 ? undefined : place + known.length;
}
