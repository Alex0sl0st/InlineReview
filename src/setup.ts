import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { AGENTS, type Agent, type HookTarget, addHook, hasHook, isUpToDate, removeHook } from './core/settings';
import { removeWorkspace } from './core/workspace';

const run = promisify(execFile);

export function settingsPath(agent: Agent, projectDir: string) {
  return path.join(projectDir, agent.file);
}

function readSettings(agent: Agent, projectDir: string): string | undefined {
  try {
    return fs.readFileSync(settingsPath(agent, projectDir), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function isConnected(agent: Agent, projectDir: string): boolean {
  try {
    return hasHook(agent, readSettings(agent, projectDir));
  } catch {
    return false;
  }
}

export function isEnabled(projectDir: string): boolean {
  return AGENTS.some((agent) => isConnected(agent, projectDir));
}

export async function checkNode() {
  try {
    await run('node', ['--version']);
  } catch {
    throw new Error('Node.js was not found. Install it, restart Cursor and try again.');
  }
}

/** Files we are about to add hooks to for the first time, although the project shares them through git. */
export async function sharedFiles(projectDir: string): Promise<string[]> {
  const files = AGENTS.filter((agent) => !isConnected(agent, projectDir)).map((agent) => agent.file);
  if (files.length === 0) return []; // Without names git would list the whole project.
  try {
    return (await run('git', ['ls-files', '-z', '--', ...files], { cwd: projectDir })).stdout.split('\0').filter(Boolean);
  } catch {
    return []; // Not a git repository, or git is not installed.
  }
}

/** Uses the repository's private exclude file, so nothing in the project itself changes. */
async function keepOutOfGit(projectDir: string, relative: string) {
  const git = async (...args: string[]) => (await run('git', args, { cwd: projectDir })).stdout.trim();
  let prefix: string;
  try {
    prefix = await git('rev-parse', '--show-prefix');
  } catch {
    return; // Not a git repository, or git is not installed.
  }
  try {
    await git('check-ignore', '-q', relative);
    return; // Already ignored.
  } catch {
    const exclude = path.resolve(projectDir, await git('rev-parse', '--git-path', 'info/exclude'));
    fs.mkdirSync(path.dirname(exclude), { recursive: true });
    const text = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
    const gap = text === '' || text.endsWith('\n') ? '' : '\n';
    fs.appendFileSync(exclude, `${gap}/${prefix}${relative}\n`);
  }
}

function backUp(agent: Agent, text: string | undefined, storeDir: string) {
  if (text !== undefined) fs.writeFileSync(path.join(storeDir, `${path.basename(agent.file)}.bak`), text);
}

/** Connects all agents, also replacing hooks of an older version. Returns the agents whose hooks have changed. */
export async function enable(target: HookTarget): Promise<Agent[]> {
  // Everything is prepared first, so a broken file of one agent leaves the others untouched too.
  const changes = AGENTS.flatMap((agent) => {
    const before = readSettings(agent, target.projectDir);
    return isUpToDate(agent, before, target) ? [] : [{ agent, before, after: addHook(agent, before, target) }];
  });
  for (const { agent, before, after } of changes) {
    backUp(agent, before, target.storeDir);
    const file = settingsPath(agent, target.projectDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, after);
    await keepOutOfGit(target.projectDir, agent.file);
  }
  return changes.map(({ agent }) => agent);
}

export function disable(projectDir: string, storeDir: string) {
  const changes = AGENTS.filter((agent) => isConnected(agent, projectDir)).map((agent) => {
    const before = readSettings(agent, projectDir);
    return { agent, before, after: removeHook(agent, before) };
  });
  for (const { agent, before, after } of changes) {
    backUp(agent, before, storeDir);
    const file = settingsPath(agent, projectDir);
    if (after !== undefined) fs.writeFileSync(file, after);
    else {
      fs.rmSync(file, { force: true });
      try {
        fs.rmdirSync(path.dirname(file)); // Only succeeds when nothing else is in the folder.
      } catch {
        // The agent keeps other things there.
      }
    }
  }
  removeWorkspace(storeDir);
}
