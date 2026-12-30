// Claude Code runs this before and after each Edit or Write.
// It must never block Claude: it prints nothing and always exits with 0.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Store, isInside } from '../core/store';
import { decodeText } from '../core/text';

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_LOG_BYTES = 100 * 1024;

interface HookInput {
  tool_use_id?: string;
  tool_input?: { file_path?: string };
}

function isExtensionRunning(storeDir: string): boolean {
  let pid: unknown;
  try {
    pid = JSON.parse(fs.readFileSync(path.join(storeDir, 'alive.json'), 'utf8')).pid;
  } catch {
    return false;
  }
  if (typeof pid !== 'number') return false;
  try {
    process.kill(pid, 0); // Signal 0 only checks that the process exists.
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Undefined when the file is one we do not review. */
function readBase(file: string): Buffer | null | undefined {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return undefined;
  const bytes = fs.readFileSync(file);
  return decodeText(bytes) === undefined ? undefined : bytes;
}

function run(mode: string, storeDir: string, projectDir: string) {
  if (!isExtensionRunning(storeDir)) return;
  const input = JSON.parse(fs.readFileSync(0, 'utf8')) as HookInput;
  const file = input.tool_input?.file_path;
  const id = input.tool_use_id;
  if (!file || !id || !isInside(projectDir, file) || file.toLowerCase().endsWith('.ipynb')) return;

  const store = new Store(storeDir);
  if (mode === 'post') {
    store.promoteCandidate(id);
    return;
  }
  const base = readBase(file);
  if (base !== undefined) store.saveCandidate(id, file, base);
}

const [mode = '', storeDir = '', projectDir = ''] = process.argv.slice(2);
try {
  run(mode, storeDir, projectDir);
} catch (error) {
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
process.exitCode = 0;
