import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { type HookTarget, addHook, hasHook, isUpToDate, removeHook } from './core/settings';
import { removeWorkspace } from './core/workspace';

const run = promisify(execFile);
const RELATIVE = '.claude/settings.local.json';

export function settingsPath(projectDir: string) {
  return path.join(projectDir, '.claude', 'settings.local.json');
}

function readSettings(projectDir: string): string | undefined {
  try {
    return fs.readFileSync(settingsPath(projectDir), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export function isEnabled(projectDir: string): boolean {
  try {
    return hasHook(readSettings(projectDir));
  } catch {
    return false;
  }
}

export async function checkNode() {
  try {
    await run('node', ['--version']);
  } catch {
    throw new Error('Node.js was not found. Install it, restart Cursor and try again.');
  }
}

export async function isTrackedByGit(projectDir: string): Promise<boolean> {
  try {
    await run('git', ['ls-files', '--error-unmatch', RELATIVE], { cwd: projectDir });
    return true;
  } catch {
    return false;
  }
}

/** Uses the repository's private exclude file, so nothing in the project itself changes. */
async function keepOutOfGit(projectDir: string) {
  const git = async (...args: string[]) => (await run('git', args, { cwd: projectDir })).stdout.trim();
  let prefix: string;
  try {
    prefix = await git('rev-parse', '--show-prefix');
  } catch {
    return; // Not a git repository, or git is not installed.
  }
  try {
    await git('check-ignore', '-q', RELATIVE);
    return; // Already ignored.
  } catch {
    const exclude = path.resolve(projectDir, await git('rev-parse', '--git-path', 'info/exclude'));
    fs.mkdirSync(path.dirname(exclude), { recursive: true });
    const text = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
    const gap = text === '' || text.endsWith('\n') ? '' : '\n';
    fs.appendFileSync(exclude, `${gap}/${prefix}${RELATIVE}\n`);
  }
}

function backUp(text: string | undefined, storeDir: string) {
  if (text !== undefined) fs.writeFileSync(path.join(storeDir, 'settings.local.json.bak'), text);
}

function writeHook(target: HookTarget) {
  const before = readSettings(target.projectDir);
  const after = addHook(before, target);
  backUp(before, target.storeDir);
  const file = settingsPath(target.projectDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, after);
}

export async function enable(target: HookTarget) {
  writeHook(target);
  await keepOutOfGit(target.projectDir);
}

/** Replaces the hooks an older version of the extension added. Returns whether anything changed. */
export function upgrade(target: HookTarget): boolean {
  if (isUpToDate(readSettings(target.projectDir), target)) return false;
  writeHook(target);
  return true;
}

export function disable(projectDir: string, storeDir: string) {
  const before = readSettings(projectDir);
  const after = removeHook(before);
  backUp(before, storeDir);
  if (after !== undefined) fs.writeFileSync(settingsPath(projectDir), after);
  else fs.rmSync(settingsPath(projectDir), { force: true });
  removeWorkspace(storeDir);
}
