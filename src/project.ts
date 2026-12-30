import { type ChildProcess, execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CommitLog } from './core/commits';
import { type PendingView, Reviewer } from './core/decisions';
import { Store, pathKey } from './core/store';
import { saveConfig } from './core/workspace';
import { editorFiles } from './editorFiles';

const DAY_MS = 24 * 60 * 60 * 1000;
const REFRESH_DELAY_MS = 150;
const COMMIT_CHECK_MS = 1000;
const MESSAGE_MS = 6000;

/** One Enabled Project that is open in this window. */
export class Project implements vscode.Disposable {
  readonly reviewer: Reviewer;
  /** Pending Files by path key. */
  views = new Map<string, PendingView>();

  private readonly store: Store;
  private readonly commits: CommitLog;
  private watchedLog: string | undefined;
  private readonly onHeadMoved = () => this.scheduleRefresh();
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly storeWatchers: vscode.FileSystemWatcher[];
  private readonly folderWatchers = new Map<string, vscode.FileSystemWatcher>();
  private timer: NodeJS.Timeout | undefined;
  private refreshing: Promise<void> | undefined;
  private again = false;
  private disposed = false;
  private syncing: ChildProcess | undefined;
  private readonly offered = new Set<string>();

  constructor(
    readonly dir: string,
    readonly storeDir: string,
    private readonly hookScript: string,
    private readonly log: vscode.LogOutputChannel,
  ) {
    this.store = new Store(storeDir);
    this.store.dropOldCopies(DAY_MS);
    this.reviewer = new Reviewer(this.store, editorFiles);
    this.commits = new CommitLog(storeDir, dir);
    fs.writeFileSync(path.join(storeDir, 'project.json'), JSON.stringify({ path: dir }));
    fs.writeFileSync(this.alivePath, JSON.stringify({ pid: process.pid }));
    this.storeWatchers = [
      this.watch(this.store.pendingDir, () => this.scheduleRefresh()),
      this.watch(this.store.batchesDir, () => this.offerBatches()),
    ];
    this.scheduleRefresh();
    this.updateConfig();
    this.syncWorkspace();
    this.offerBatches();
  }

  /** The hook script cannot read editor settings, so it gets them in a file. */
  updateConfig() {
    const ignoredFolders = this.settings.get<string[]>('ignoredFolders', []);
    saveConfig(this.storeDir, { ignoredFolders, acceptOnCommit: this.acceptOnCommit });
  }

  private get settings() {
    return vscode.workspace.getConfiguration('inlineReview', vscode.Uri.file(this.dir));
  }

  private get acceptOnCommit() {
    return this.settings.get<boolean>('acceptOnCommit', true);
  }

  get list(): PendingView[] {
    return [...this.views.values()];
  }

  scheduleRefresh() {
    if (this.disposed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), REFRESH_DELAY_MS);
  }

  /** Resolves once the views include everything that happened before the call. */
  async refresh(): Promise<void> {
    if (this.refreshing) {
      this.again = true;
      return this.refreshing;
    }
    this.refreshing = (async () => {
      do {
        this.again = false;
        await this.reload();
      } while (this.again);
    })().finally(() => (this.refreshing = undefined));
    return this.refreshing;
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    this.syncing?.kill();
    if (this.watchedLog) fs.unwatchFile(this.watchedLog, this.onHeadMoved);
    for (const watcher of this.storeWatchers) watcher.dispose();
    for (const watcher of this.folderWatchers.values()) watcher.dispose();
    this.changed.dispose();
    try {
      // After a window reload the new process may already have written its own id.
      if (JSON.parse(fs.readFileSync(this.alivePath, 'utf8')).pid === process.pid) fs.rmSync(this.alivePath);
    } catch {
      // Already gone.
    }
  }

  private get alivePath() {
    return path.join(this.storeDir, 'alive.json');
  }

  /** Runs in a separate process, so the first copy of a big project does not freeze the editor. */
  private syncWorkspace() {
    const started = Date.now();
    const args = [this.hookScript, 'sync', this.storeDir, this.dir];
    this.syncing = execFile('node', args, { windowsHide: true }, (error, _, stderr) => {
      this.syncing = undefined;
      if (this.disposed) return;
      if (!error) {
        this.log.info(`Working copy of ${this.dir} is ready in ${Date.now() - started} ms`);
        return;
      }
      const reason = stderr.trim() || error.message;
      this.log.error(`Working copy failed: ${reason}`);
      void vscode.window.showWarningMessage(`Inline Review: ${reason}`);
    });
  }

  private offerBatches() {
    if (this.disposed) return;
    try {
      for (const { id, count } of this.store.batches()) {
        if (this.offered.has(id)) continue;
        this.offered.add(id);
        void this.offerBatch(id, count);
      }
    } catch (error) {
      this.log.error(`Cannot read large changes: ${error}`);
    }
  }

  /** Without an answer the batch stays and is offered again when the project is next opened. */
  private async offerBatch(id: string, count: number) {
    const answer = await vscode.window.showWarningMessage(
      `One command changed ${count} files in ${path.basename(this.dir)}. Add them to the review?`,
      'Add to Review',
      'Keep Without Review',
    );
    if (!answer || this.disposed) return;
    try {
      if (answer === 'Add to Review') this.store.addBatch(id);
      else this.store.dropBatch(id);
    } catch (error) {
      this.offered.delete(id);
      this.log.error(`Cannot finish with a large change: ${error}`);
      void vscode.window.showErrorMessage(`Inline Review: ${error instanceof Error ? error.message : error}`);
    }
    this.scheduleRefresh();
  }

  private async reload() {
    await this.acceptCommitted();
    try {
      const views = new Map<string, PendingView>();
      for (const entry of this.store.list()) {
        try {
          const view = await this.reviewer.inspect(entry.path);
          if (view) views.set(pathKey(view.path), view);
        } catch (error) {
          this.log.warn(`Cannot show ${entry.path}: ${error}`);
        }
      }
      if (this.disposed) return;
      this.views = views;
      this.watchFolders();
      this.changed.fire();
    } catch (error) {
      this.log.error(`Refresh failed: ${error}`);
    }
  }

  private async acceptCommitted() {
    if (this.disposed) return;
    try {
      this.watchHead();
      let count = 0;
      // Commits are read even when the setting is off, so turning it on does not bring up old ones.
      const files = this.acceptOnCommit ? this.store.list().map((entry) => entry.path) : [];
      await this.commits.read(files, async (committed) => {
        count += await this.reviewer.acceptCommitted(committed);
      });
      if (count === 0) return;
      const text = `$(check) Accepted ${count} committed ${count === 1 ? 'file' : 'files'}`;
      vscode.window.setStatusBarMessage(text, MESSAGE_MS);
    } catch (error) {
      this.log.warn(`Cannot check for commits: ${error}`);
    }
  }

  /** Checked by time: editor file watchers may be set up to ignore .git. */
  private watchHead() {
    const headLog = this.commits.headLog;
    if (headLog === this.watchedLog) return;
    if (this.watchedLog) fs.unwatchFile(this.watchedLog, this.onHeadMoved);
    this.watchedLog = headLog;
    if (headLog) fs.watchFile(headLog, { interval: COMMIT_CHECK_MS }, this.onHeadMoved);
  }

  private watchFolders() {
    const needed = new Set(this.list.map((view) => path.dirname(view.path)));
    for (const [folder, watcher] of this.folderWatchers) {
      if (needed.has(folder)) continue;
      watcher.dispose();
      this.folderWatchers.delete(folder);
    }
    for (const folder of needed) {
      if (this.folderWatchers.has(folder)) continue;
      const onEvent = (uri: vscode.Uri) => {
        if (this.views.has(pathKey(uri.fsPath))) this.scheduleRefresh();
      };
      this.folderWatchers.set(folder, this.watch(folder, onEvent));
    }
  }

  private watch(folder: string, onEvent: (uri: vscode.Uri) => void) {
    const pattern = new vscode.RelativePattern(vscode.Uri.file(folder), '*');
    const watcher = vscode.workspace.createFileSystemWatcher(pattern);
    watcher.onDidCreate(onEvent);
    watcher.onDidChange(onEvent);
    watcher.onDidDelete(onEvent);
    return watcher;
  }
}
