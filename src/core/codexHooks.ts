import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { CODEX, type HookTarget } from './settings';

const TIMEOUT_MS = 20_000;

/** How to start Codex: its program and arguments. */
export type CodexProgram = [file: string, ...args: string[]];

interface CodexHook {
  key: string;
  command?: string;
  enabled: boolean;
  currentHash: string;
  trustStatus: string;
}

type Ask = (method: string, params: object) => Promise<any>;

/** "hidden": Codex does not show the hooks, because the user has not trusted the project folder yet. */
export type CodexState = 'hidden' | 'blocked' | 'allowed';

/** Asks Codex the same way as its own settings page does. */
export async function codexState(program: CodexProgram, target: HookTarget): Promise<CodexState> {
  return talk(program, async (ask) => {
    const hooks = await ourHooks(ask, target);
    if (hooks.length === 0) return 'hidden';
    return hooks.some(isBlocked) ? 'blocked' : 'allowed';
  });
}

/** Call only when the user has agreed: the hooks run commands outside the sandbox of Codex. */
export async function allowCodexHooks(program: CodexProgram, target: HookTarget): Promise<CodexState> {
  return talk(program, async (ask) => {
    const hooks = await ourHooks(ask, target);
    if (hooks.length === 0) return 'hidden';
    const edits = hooks.filter(isBlocked).map((hook) => ({
      keyPath: `hooks.state.${JSON.stringify(hook.key)}.trusted_hash`,
      value: hook.currentHash,
      mergeStrategy: 'upsert',
    }));
    if (edits.length > 0) {
      await ask('config/batchWrite', { edits, filePath: null, expectedVersion: null, reloadUserConfig: true });
    }
    return (await ourHooks(ask, target)).some(isBlocked) ? 'blocked' : 'allowed';
  });
}

function isBlocked(hook: CodexHook) {
  return hook.trustStatus === 'untrusted' || hook.trustStatus === 'modified';
}

/** Only hooks with exactly the command we write: one that somebody has changed must not be allowed by us. */
async function ourHooks(ask: Ask, target: HookTarget): Promise<CodexHook[]> {
  const commands = new Set(
    CODEX.events.map(([, mode]) => CODEX.command([target.script, mode, target.storeDir, target.projectDir]).command),
  );
  const { data } = await ask('hooks/list', { cwds: spellings(target.projectDir) });
  const hooks = (data as { hooks: CodexHook[] }[]).flatMap((entry) => entry.hooks);
  // A hook the user has turned off in Codex stays as it is.
  return hooks.filter((hook) => hook.enabled && commands.has(hook.command));
}

/**
 * Codex remembers a permission by path, with case. Cursor writes the drive letter small, but a chat continued after
 * a window reload uses a capital one, and without its own permission silently skips the hooks.
 */
function spellings(dir: string) {
  if (!/^[a-z]:/i.test(dir)) return [dir];
  return [dir[0]!.toLowerCase() + dir.slice(1), dir[0]!.toUpperCase() + dir.slice(1)];
}

/** Starts a separate Codex server for a few questions. It does not disturb the chats. */
function talk<T>([file, ...args]: CodexProgram, questions: (ask: Ask) => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const server = spawn(file, args, { cwd: path.dirname(file), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const waiting = new Map<number, { resolve(result: unknown): void; reject(error: Error): void }>();
    const fail = (error: Error) => {
      reject(error);
      for (const question of waiting.values()) question.reject(error);
      server.kill();
    };
    const timer = setTimeout(() => fail(new Error('Codex did not answer in time.')), TIMEOUT_MS);
    const send = (message: object) => server.stdin.write(`${JSON.stringify(message)}\n`);
    let lastId = 0;
    const ask: Ask = (method, params) =>
      new Promise((resolve, reject) => {
        const id = ++lastId;
        waiting.set(id, { resolve, reject });
        send({ id, method, params });
      });

    server.on('error', fail);
    server.stdin.on('error', fail);
    server.on('exit', () => fail(new Error('Codex stopped before it answered.')));
    let rest = '';
    server.stdout.setEncoding('utf8').on('data', (text: string) => {
      const lines = (rest + text).split('\n');
      rest = lines.pop()!;
      for (const line of lines) {
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        const question = waiting.get(message.id);
        if (!question || message.method) continue; // Something Codex tells or asks by itself.
        waiting.delete(message.id);
        if (message.error) question.reject(new Error(`Codex: ${message.error.message}`));
        else question.resolve(message.result);
      }
    });

    (async () => {
      const clientInfo = { name: 'inline_review', title: 'Inline Review', version: '1' };
      await ask('initialize', { clientInfo, capabilities: { experimentalApi: true } });
      send({ method: 'initialized' });
      return questions(ask);
    })()
      .then(resolve, reject)
      .finally(() => {
        clearTimeout(timer);
        server.kill();
      });
  });
}
