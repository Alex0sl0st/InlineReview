import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { type CodexProgram, allowCodexHooks, codexState } from './core/codexHooks';
import type { HookTarget } from './core/settings';

const CODEX_EXTENSION = 'openai.chatgpt';
const CHECK_MS = 2000;

/** Codex skips our hooks until the user allows them. This asks the user and passes the answer to Codex. */
export class CodexPermission implements vscode.Disposable {
  private readonly config = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml');
  private readonly asked = new Set<string>();
  private readonly onConfigChanged = () => {
    for (const target of this.targets()) void this.check(target);
  };

  constructor(
    private readonly targets: () => HookTarget[],
    private readonly log: vscode.LogOutputChannel,
  ) {
    // Codex writes there when the first new chat of a folder makes it trusted, and only then shows the hooks.
    fs.watchFile(this.config, { interval: CHECK_MS }, this.onConfigChanged);
  }

  /** Asks once per project and window. */
  async check(target: HookTarget) {
    const program = findCodex();
    if (!program || this.asked.has(target.projectDir)) return;
    try {
      if ((await codexState(program, target)) !== 'blocked' || this.asked.has(target.projectDir)) return;
      this.asked.add(target.projectDir);
      const answer = await vscode.window.showInformationMessage(
        `Allow Codex to run the two Inline Review hooks in ${path.basename(target.projectDir)}? They only record what Codex changes. Without them its changes are not shown.`,
        'Allow Codex Hooks',
      );
      if (answer) await this.allow(program, target);
    } catch (error) {
      this.log.warn(`Cannot set up Codex in ${target.projectDir}: ${error}`);
    }
  }

  /** For the menu: always tells the user the result. */
  async allowAll() {
    const program = findCodex();
    if (!program) throw new Error('The Codex extension was not found.');
    for (const target of this.targets()) await this.allow(program, target);
  }

  dispose() {
    fs.unwatchFile(this.config, this.onConfigChanged);
  }

  private async allow(program: CodexProgram, target: HookTarget) {
    const name = path.basename(target.projectDir);
    let state;
    try {
      state = await allowCodexHooks(program, target);
    } catch (error) {
      this.log.error(`Cannot allow the Codex hooks: ${error}`);
      state = 'blocked';
    }
    if (state === 'allowed') {
      void vscode.window.showInformationMessage(
        `Codex may run the Inline Review hooks in ${name}. Reload the window so that open chats notice it.`,
      );
    } else if (state === 'hidden') {
      void vscode.window.showInformationMessage(
        `Codex does not know the folder ${name} yet. Start a new Codex chat there, and Inline Review will ask for the permission by itself. If it does not, send a message in that chat.`,
      );
    } else {
      void vscode.window.showWarningMessage(
        `Codex did not accept the permission for ${name}. Allow the two hooks in the Codex settings, under Hooks.`,
      );
    }
  }
}

/** The program that comes with the Codex extension. Undefined when Codex is not installed. */
function findCodex(): CodexProgram | undefined {
  const extension = vscode.extensions.getExtension(CODEX_EXTENSION);
  if (!extension) return undefined;
  const bin = path.join(extension.extensionPath, 'bin');
  const name = process.platform === 'win32' ? 'codex.exe' : 'codex';
  const folders = fs.existsSync(bin) ? fs.readdirSync(bin) : [];
  const file = folders.map((folder) => path.join(bin, folder, name)).find((candidate) => fs.existsSync(candidate));
  return file ? [file, 'app-server'] : undefined;
}
