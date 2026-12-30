import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** Where HEAD was before a command. */
export interface GitPosition {
  root: string;
  /** The log git appends a line to whenever HEAD moves. */
  headLog: string;
  size: number;
}

/** A changed file: contents before and after, null when the file did not exist. */
export interface FileChange {
  path: string;
  before: Buffer | null;
  after: Buffer | null;
}

const MOVES = /^(checkout|switch|pull|merge|rebase|reset)\b/;
const NOTHING = /^0+$/;

export const gitPathKey = (file: string) => (process.platform === 'win32' ? file.toLowerCase() : file);

export function gitPosition(projectDir: string): GitPosition | undefined {
  for (let root = path.resolve(projectDir); ; root = path.dirname(root)) {
    const dotGit = path.join(root, '.git');
    const stat = fs.statSync(dotGit, { throwIfNoEntry: false });
    if (stat) {
      // In a worktree or a submodule .git is a file that points to the real folder.
      const link = stat.isFile() ? /^gitdir: (.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'))?.[1] : undefined;
      const headLog = path.join(link ? path.resolve(root, link.trim()) : dotGit, 'logs', 'HEAD');
      return { root, headLog, size: fs.statSync(headLog, { throwIfNoEntry: false })?.size ?? 0 };
    }
    if (path.dirname(root) === root) return undefined;
  }
}

/** Moves of HEAD described in a part of its log. */
export function headSteps(log: Buffer) {
  return log.toString('utf8').split('\n').flatMap((line) => {
    const match = /^([0-9a-f]+) ([0-9a-f]+) [^\t]*\t?(.*)$/.exec(line);
    return match ? [{ from: match[1]!, to: match[2]!, message: match[3]! }] : [];
  });
}

function git(root: string, ...args: string[]) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

/** Blob ids of a commit by path. */
function readTree(root: string, commit: string) {
  const tree = new Map<string, string>();
  if (NOTHING.test(commit)) return tree;
  for (const line of git(root, 'ls-tree', '-r', '-z', '--full-tree', commit).split('\0')) {
    const tab = line.indexOf('\t');
    if (tab > 0) tree.set(gitPathKey(line.slice(tab + 1)), line.slice(0, tab).split(' ')[2]!);
  }
  return tree;
}

function isBlob(content: Buffer | null, id: string | undefined): boolean {
  if (content === null || id === undefined) return content === null && id === undefined;
  const matches = (bytes: Buffer) =>
    createHash(id.length === 64 ? 'sha256' : 'sha1')
      .update(`blob ${bytes.length}\0`)
      .update(bytes)
      .digest('hex') === id;
  // With core.autocrlf git stores LF while the file on disk has CRLF.
  return matches(content) || matches(Buffer.from(content.toString('latin1').replace(/\r\n/g, '\n'), 'latin1'));
}

/**
 * Paths whose change is only git moving to another commit: a branch switch, a pull and the like.
 * Uncommitted edits that git threw away are not among them. What the command itself committed is,
 * only if a commit counts as a decision.
 */
export function movedByGit(
  position: GitPosition | undefined,
  changes: FileChange[],
  acceptCommitted: boolean,
): Set<string> {
  const moved = new Set<string>();
  if (!position || changes.length === 0) return moved;
  try {
    const { root, headLog, size } = position;
    if ((fs.statSync(headLog, { throwIfNoEntry: false })?.size ?? 0) <= size) return moved;
    const steps = headSteps(fs.readFileSync(headLog).subarray(size));
    const isMove = (step: (typeof steps)[number]) => step.from !== step.to && MOVES.test(step.message);
    if (!steps.some((step) => isMove(step) || (acceptCommitted && step.message.startsWith('commit')))) return moved;
    const before = readTree(root, steps[0]!.from);
    const after = readTree(root, steps.at(-1)!.to);
    const committed = new Set<string>();
    for (const step of steps) {
      if (!step.message.startsWith('commit')) continue;
      const names = NOTHING.test(step.from)
        ? [...readTree(root, step.to).keys()]
        : git(root, 'diff', '--name-only', '--no-renames', '-z', step.from, step.to).split('\0');
      for (const name of names) committed.add(gitPathKey(name));
    }
    for (const change of changes) {
      const name = gitPathKey(path.relative(root, change.path).split(path.sep).join('/'));
      if (committed.has(name) ? !acceptCommitted : !isBlob(change.before, before.get(name))) continue;
      if (isBlob(change.after, after.get(name))) moved.add(change.path);
    }
  } catch {
    // Without an answer from git, show everything rather than hide a real change.
    moved.clear();
  }
  return moved;
}
