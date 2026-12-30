// Claude Code and Codex run this before and after each edit or terminal command.
// For them it must never fail: it prints nothing and exits with 0.
// The extension itself runs the "sync" mode when a project is opened; only there errors are reported.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Store, isInside, readReviewable } from '../core/store';
import { Workspace, isExtensionRunning } from '../core/workspace';

const MAX_LOG_BYTES = 100 * 1024;

interface HookInput {
  tool_use_id?: string;
  tool_input?: { file_path?: string };
}

function run(mode: string, storeDir: string, givenProject: string | undefined) {
  if (mode === 'sync') {
    const projectDir = givenProject ?? savedProject(storeDir);
    new Workspace(new Store(storeDir), projectDir).sync();
    return;
  }
  if (!isExtensionRunning(storeDir)) return;
  const projectDir = givenProject ?? savedProject(storeDir);
  const input = JSON.parse(fs.readFileSync(0, 'utf8')) as HookInput;
  const id = input.tool_use_id;
  if (!id) return;

  if (mode === 'shell-pre') new Workspace(new Store(storeDir), projectDir).begin(id);
  else if (mode === 'shell-post') new Workspace(new Store(storeDir), projectDir).finish(id);
  else runEdit(mode, id, input.tool_input?.file_path, storeDir, projectDir);
}

function runEdit(mode: string, id: string, file: string | undefined, storeDir: string, projectDir: string) {
  if (!file || !isInside(projectDir, file) || file.toLowerCase().endsWith('.ipynb')) return;
  const store = new Store(storeDir);
  if (mode === 'post') {
    store.promoteCandidate(id);
    return;
  }
  const base = readReviewable(file);
  if (base !== undefined) store.saveCandidate(id, file, base);
}

/** Codex hooks do not name the project; the extension has saved it. */
function savedProject(storeDir: string): string {
  return JSON.parse(fs.readFileSync(path.join(storeDir, 'project.json'), 'utf8')).path;
}

const [mode = '', storeDir = '', projectDir] = process.argv.slice(2);
process.exitCode = 0;
try {
  run(mode, storeDir, projectDir);
} catch (error) {
  if (mode === 'sync') {
    process.stderr.write(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
  try {
    const log = path.join(storeDir, 'hook.log');
    const size = fs.statSync(log, { throwIfNoEntry: false })?.size ?? 0;
    const line = `${new Date().toISOString()} ${mode} ${error instanceof Error ? error.stack : error}\n`;
    if (size > MAX_LOG_BYTES) fs.writeFileSync(log, line);
    else fs.appendFileSync(log, line);
  } catch {
    // Nowhere left to report it.
  }
}
