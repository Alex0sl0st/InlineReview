import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CodexPermission } from './codexPermission';
import type { BatchResult, PendingView, RevertResult } from './core/decisions';
import type { Hunk } from './core/diff';
import { CODEX, type HookTarget } from './core/settings';
import { isInside, pathKey } from './core/store';
import { removeOldWorkspaces } from './core/workspace';
import { EditorView, type HunkAction } from './editorView';
import { PendingList } from './pendingList';
import { Project } from './project';
import * as setup from './setup';

const BASE_SCHEME = 'inline-review-baseline';
const EXTENSION_FILTER = '@ext:local.inline-review';
const REVERT_PAUSE_MS = 1000;
const WORKSPACE_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

class App implements vscode.Disposable {
  private readonly projects = new Map<string, Project>();
  private readonly log = vscode.window.createOutputChannel('Inline Review', { log: true });
  private readonly editorView = new EditorView(
    (document) => this.viewShownIn(document.uri),
    (view, hunk, action) => void this.decideHunk(view, hunk, action),
    (view, action) => void this.guard(() => this.decideFile(view, action)),
    this.log,
  );
  private readonly list = new PendingList(
    () => this.views,
    () => this.editorView.isHidden,
    (view) => this.shownAs(view),
  );
  private readonly codexPermission = new CodexPermission(
    () => [...this.projects.values()].map((project) => this.hookTarget(project.dir)),
    this.log,
  );
  private readonly baseChanged = new vscode.EventEmitter<vscode.Uri>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly hookScript: string;
  private reverting = false;
  private lastRevertAt = 0;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.hookScript = path.join(context.globalStorageUri.fsPath, 'hook', 'hook.js');
    fs.mkdirSync(path.dirname(this.hookScript), { recursive: true });
    fs.copyFileSync(context.asAbsolutePath('dist/hook.js'), this.hookScript);

    const refreshIfPending = (document: vscode.TextDocument) => {
      if (document.uri.scheme === BASE_SCHEME) this.editorView.renderAll();
      if (document.uri.scheme === 'file' && this.viewOf(document.uri)) {
        this.projectOf(document.uri.fsPath)?.scheduleRefresh();
      }
    };
    this.subscriptions.push(
      this.log,
      this.editorView,
      this.list,
      this.codexPermission,
      this.baseChanged,
      vscode.workspace.registerTextDocumentContentProvider(BASE_SCHEME, {
        onDidChange: this.baseChanged.event,
        provideTextDocumentContent: (uri) => this.viewOf(uri)?.baseText ?? '',
      }),
      vscode.workspace.onDidChangeTextDocument((e) => refreshIfPending(e.document)),
      vscode.workspace.onDidSaveTextDocument(refreshIfPending),
      vscode.window.onDidChangeActiveTextEditor(() => this.updateContext()),
      vscode.window.onDidChangeWindowState((state) => {
        if (state.focused) for (const project of this.projects.values()) project.scheduleRefresh();
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.syncProjects()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (!e.affectsConfiguration('inlineReview')) return;
        for (const project of this.projects.values()) project.updateConfig();
        if (e.affectsConfiguration('inlineReview.colors')) this.editorView.updateColors();
      }),
    );
    this.registerCommands();
    this.syncProjects();
    try {
      removeOldWorkspaces(path.join(context.globalStorageUri.fsPath, 'projects'), WORKSPACE_KEPT_MS);
    } catch (error) {
      this.log.warn(`Cannot clean up old working copies: ${error}`);
    }
  }

  dispose() {
    for (const project of this.projects.values()) project.dispose();
    vscode.Disposable.from(...this.subscriptions).dispose();
  }

  private get views(): PendingView[] {
    return [...this.projects.values()].flatMap((project) => project.list);
  }

  private viewOf(uri: vscode.Uri) {
    const key = pathKey(uri.fsPath);
    for (const project of this.projects.values()) {
      const view = project.views.get(key);
      if (view) return view;
    }
    return undefined;
  }

  /** A deleted file has no document of its own, so its old text stands in for it. */
  private viewShownIn(uri: vscode.Uri) {
    const view = uri.scheme === 'file' || uri.scheme === BASE_SCHEME ? this.viewOf(uri) : undefined;
    return (uri.scheme === BASE_SCHEME) === (view?.status === 'missing') ? view : undefined;
  }

  private shownAs(view: PendingView) {
    const uri = vscode.Uri.file(view.path);
    return view.status === 'missing' ? uri.with({ scheme: BASE_SCHEME }) : uri;
  }

  private projectOf(file: string) {
    return [...this.projects.values()]
      .filter((project) => project.views.has(pathKey(file)) || isInside(project.dir, file))
      .sort((a, b) => Number(b.views.has(pathKey(file))) - Number(a.views.has(pathKey(file))))[0];
  }

  // Projects

  private syncProjects() {
    const enabled = (vscode.workspace.workspaceFolders ?? [])
      .filter((folder) => folder.uri.scheme === 'file' && setup.isEnabled(folder.uri.fsPath))
      .map((folder) => folder.uri.fsPath);
    const keys = new Set(enabled.map(pathKey));
    for (const [key, project] of this.projects) {
      if (keys.has(key)) continue;
      project.dispose();
      this.projects.delete(key);
    }
    for (const dir of enabled) {
      const key = pathKey(dir);
      if (this.projects.has(key)) continue;
      void this.upgradeHooks(dir);
      const project = new Project(dir, this.storeDir(dir), this.hookScript, this.log);
      project.onDidChange(() => this.show());
      this.projects.set(key, project);
    }
    this.show();
  }

  /** Connects agents that an older version did not know, and corrects paths after the project was moved. */
  private async upgradeHooks(dir: string) {
    try {
      await this.connect(dir);
      void this.codexPermission.check(this.hookTarget(dir));
    } catch (error) {
      this.log.error(`Cannot update the hooks of ${dir}: ${error}`);
      void vscode.window.showWarningMessage(`Inline Review: ${error instanceof Error ? error.message : error}`);
    }
  }

  /** Returns false when the user does not want it. */
  private async connect(dir: string): Promise<boolean> {
    const shared = await setup.sharedFiles(dir);
    if (shared.length > 0) {
      const answer = await vscode.window.showWarningMessage(
        `Inline Review has to add hooks to ${shared.join(' and ')}. Git tracks it, so the change will show up in git.`,
        'Add Anyway',
      );
      if (answer !== 'Add Anyway') return false;
    }
    const target = this.hookTarget(dir);
    fs.mkdirSync(target.storeDir, { recursive: true });
    const changed = await setup.enable(target);
    if (changed.length > 0) {
      const names = changed.map((agent) => agent.name).join(' and ');
      const trust = changed.includes(CODEX)
        ? ' Codex also needs your permission; Inline Review asks for it after you start a new Codex chat here.'
        : '';
      void vscode.window.showInformationMessage(
        `Inline Review is connected to ${names} in ${path.basename(dir)}. Start a new chat for it to work.${trust}`,
        'OK',
      );
    }
    return true;
  }

  private hookTarget(projectDir: string): HookTarget {
    return { script: this.hookScript, storeDir: this.storeDir(projectDir), projectDir };
  }

  private storeDir(dir: string) {
    return path.join(this.context.globalStorageUri.fsPath, 'projects', pathKey(dir));
  }

  private show() {
    this.editorView.renderAll();
    this.list.update();
    for (const view of this.views) this.baseChanged.fire(vscode.Uri.file(view.path).with({ scheme: BASE_SCHEME }));
    this.updateContext();
  }

  private updateContext() {
    const active = vscode.window.activeTextEditor?.document.uri;
    const set = (name: string, value: boolean) =>
      void vscode.commands.executeCommand('setContext', `inlineReview.${name}`, value);
    set('enabled', this.projects.size > 0);
    set('hasPending', this.views.length > 0);
    const activeView = active && this.viewShownIn(active);
    set('activeIsPending', activeView !== undefined);
    this.list.updateActive(activeView);
    set('changesHidden', this.editorView.isHidden);
    set('canRevert',[...this.projects.values()].some((project) => project.reviewer.canRevert));
  }

  private async pickFolder(enabled: boolean): Promise<string | undefined> {
    const folders = (vscode.workspace.workspaceFolders ?? [])
      .filter((folder) => folder.uri.scheme === 'file')
      .map((folder) => folder.uri.fsPath)
      .filter((dir) => setup.isEnabled(dir) === enabled);
    if (folders.length > 1) return vscode.window.showQuickPick(folders, { placeHolder: 'Choose a project' });
    if (folders.length === 0) {
      const reason = enabled ? 'is not enabled in this window' : 'is already enabled, or no folder is open';
      void vscode.window.showInformationMessage(`Inline Review ${reason}.`);
    }
    return folders[0];
  }

  private async enable() {
    const dir = await this.pickFolder(false);
    if (!dir) return;
    await setup.checkNode();
    if (await this.connect(dir)) this.syncProjects();
  }

  private async disable() {
    const dir = await this.pickFolder(true);
    if (!dir) return;
    const project = this.projects.get(pathKey(dir));
    await project?.refresh();
    if (project && project.list.length > 0) {
      const answer = await vscode.window.showWarningMessage(
        `${project.list.length} file(s) still wait for your decision.`,
        { modal: true, detail: 'Turning Inline Review off keeps their current content.' },
        'Keep All and Disable',
      );
      if (answer !== 'Keep All and Disable') return;
      this.report(await project.reviewer.keepAll());
    }
    project?.dispose();
    this.projects.delete(pathKey(dir));
    try {
      setup.disable(dir, this.storeDir(dir));
    } finally {
      this.syncProjects();
    }
    void vscode.window.showInformationMessage('Inline Review is off for this project.');
  }

  // Decisions

  private async decideHunk(view: PendingView, hunk: Hunk, action: HunkAction) {
    await this.guard(async () => {
      const project = this.projectOf(view.path);
      if (!project) return;
      if (action === 'accept') await project.reviewer.acceptHunk(view.path, hunk);
      else if (view.status !== 'new' || (await this.confirmDelete(view))) {
        await project.reviewer.rejectHunk(view.path, hunk);
      }
    });
  }

  private async decideFile(view: PendingView | undefined, action: HunkAction) {
    const project = view && this.projectOf(view.path);
    if (!project) return;
    if (action === 'accept') await project.reviewer.acceptFile(view.path);
    else if (await this.confirmReject(view)) await project.reviewer.rejectFile(view.path);
  }

  private async confirmReject(view: PendingView) {
    if (view.status === 'new') return this.confirmDelete(view);
    if (view.status === 'missing' || !this.editorView.isHidden) return true;
    const answer = await vscode.window.showWarningMessage(
      `Reject all changes in ${path.basename(view.path)}?`,
      { modal: true, detail: `Changes are hidden now. ${view.hunks.length} will be undone.` },
      'Reject All',
    );
    return answer === 'Reject All';
  }

  private async confirmDelete(view: PendingView) {
    const answer = await vscode.window.showWarningMessage(
      `Reject the new file ${path.basename(view.path)}?`,
      { modal: true, detail: 'It will be moved to the Recycle Bin.' },
      'Reject File',
    );
    return answer === 'Reject File';
  }

  private async keepAll() {
    for (const project of this.projects.values()) this.report(await project.reviewer.keepAll());
  }

  private async undoAll() {
    for (const project of this.projects.values()) await project.refresh();
    const count = this.views.length;
    if (count === 0) return;
    const answer = await vscode.window.showWarningMessage(
      `Undo all pending changes in ${count} file(s)?`,
      { modal: true, detail: 'New files go to the Recycle Bin. Revert Last Decision can bring the changes back.' },
      'Undo All',
    );
    if (answer !== 'Undo All') return;
    for (const project of this.projects.values()) this.report(await project.reviewer.undoAll());
  }

  private async revertLast() {
    const project = this.lastDecided;
    if (!project?.reviewer.canRevert) {
      void vscode.window.showInformationMessage('There is no decision to revert.');
      return;
    }
    // A double click must not silently revert a second decision.
    if (this.reverting || Date.now() - this.lastRevertAt < REVERT_PAUSE_MS) return;
    this.reverting = true;
    try {
      const result = await project.reviewer.revertLast();
      this.report(result);
      await project.refresh();
      await this.showReverted(result.reverted);
    } finally {
      this.reverting = false;
      this.lastRevertAt = Date.now();
    }
  }

  /** Opens the place where the change came back, so it cannot go unnoticed. */
  private async showReverted(reverted: RevertResult['reverted']) {
    const [first] = reverted;
    if (!first) return;
    if (this.editorView.isHidden) this.setHidden(false);
    const name = path.basename(first.path);
    const message =
      reverted.length === 1
        ? `Reverted ${first.kind === 'accept' ? 'Accept' : 'Reject'} in ${name}.`
        : `Reverted the last decision in ${reverted.length} files.`;
    void vscode.window.showInformationMessage(`${message} Waiting for your decision again.`);

    const view = this.viewOf(vscode.Uri.file(first.path));
    if (!view) return;
    const distance = (hunk: Hunk) => Math.abs(hunk.currentStart - first.line);
    const nearest = view.hunks.reduce((best, hunk, i, all) => (distance(hunk) < distance(all[best]!) ? i : best), 0);
    await this.openFile(view, nearest);
  }

  /** With several projects open, prefers the one of the active file. */
  private get lastDecided() {
    const active = vscode.window.activeTextEditor?.document.uri.fsPath;
    const candidates = [...this.projects.values()].filter((project) => project.reviewer.canRevert);
    return candidates.find((project) => active && isInside(project.dir, active)) ?? candidates[0];
  }

  private report({ failures }: BatchResult) {
    if (failures.length === 0) return;
    const lines = failures.map((failure) => `${path.basename(failure.path)}: ${failure.message}`);
    this.log.warn(lines.join('\n'));
    void vscode.window.showWarningMessage(`Some files were left as they are. ${lines.slice(0, 3).join(' ')}`);
  }

  private setHidden(hidden: boolean) {
    this.editorView.setHidden(hidden);
    this.list.update();
    this.updateContext();
  }

  // Moving around

  private activeView() {
    const editor = vscode.window.activeTextEditor;
    const view = editor && this.viewShownIn(editor.document.uri);
    return editor && view ? { editor, view } : undefined;
  }

  private hunkAtCursor() {
    const active = this.activeView();
    if (!active) return undefined;
    const line = active.editor.selection.active.line;
    const { hunks } = active.view;
    const inside = hunks.find((h) => line >= h.currentStart && line < h.currentStart + h.currentLines.length);
    const removed = hunks.find((h) => h.currentLines.length === 0 && (line === h.currentStart || line === h.currentStart - 1));
    return { ...active, hunk: inside ?? removed };
  }

  private async decideAtCursor(action: HunkAction) {
    if (this.editorView.isHidden) return; // Never decide on something the user cannot see.
    const found = this.hunkAtCursor();
    if (!found) return;
    if (found.hunk) await this.decideHunk(found.view, found.hunk, action);
    else await this.step(1);
  }

  private async step(direction: 1 | -1) {
    const views = this.views.filter((view) => view.hunks.length > 0 || view.status === 'missing');
    if (views.length === 0) return;
    const active = this.activeView();
    if (active) {
      const line = active.editor.selection.active.line;
      const lineOf = (hunk: Hunk) => Math.min(hunk.currentStart, active.editor.document.lineCount - 1);
      const next =
        direction === 1
          ? active.view.hunks.find((hunk) => lineOf(hunk) > line)
          : active.view.hunks.findLast((hunk) => lineOf(hunk) < line);
      if (next) return this.reveal(active.editor, next);
    }
    const index = views.findIndex((view) => view.path === active?.view.path);
    const start = index === -1 && direction === -1 ? 0 : index;
    const target = views[(start + direction + views.length) % views.length];
    if (target) await this.openFile(target, direction === 1 ? 0 : -1);
  }

  private async openFile(view: PendingView, hunkIndex = 0) {
    const editor = await vscode.window.showTextDocument(this.shownAs(view));
    const hunk = view.status === 'missing' ? undefined : view.hunks.at(hunkIndex);
    if (hunk) this.reveal(editor, hunk);
  }

  /** Once a deleted file is decided, its old text is of no use; a restored file opens in its place. */
  private async closeDecidedDeletions() {
    for (const tab of vscode.window.tabGroups.all.flatMap((group) => group.tabs)) {
      if (!(tab.input instanceof vscode.TabInputText) || tab.input.uri.scheme !== BASE_SCHEME) continue;
      if (this.viewShownIn(tab.input.uri)) continue;
      const file = tab.input.uri.with({ scheme: 'file' });
      const wasActive = tab.isActive;
      const viewColumn = tab.group.viewColumn;
      await vscode.window.tabGroups.close(tab);
      if (wasActive && fs.existsSync(file.fsPath)) await vscode.window.showTextDocument(file, { viewColumn });
    }
  }

  private reveal(editor: vscode.TextEditor, hunk: Hunk) {
    const line = Math.min(hunk.currentStart, editor.document.lineCount - 1);
    editor.selection = new vscode.Selection(line, 0, line, 0);
    editor.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  private async openDiff(view: PendingView | undefined) {
    if (!view || view.status === 'missing') return;
    const uri = vscode.Uri.file(view.path);
    const title = `${path.basename(view.path)} (pending changes)`;
    await vscode.commands.executeCommand('vscode.diff', uri.with({ scheme: BASE_SCHEME }), uri, title);
  }

  // Commands

  private registerCommands() {
    /** Commands come from the list (a view), the editor title (a URI) or the Command Palette (nothing). */
    const target = (args: (PendingView | vscode.Uri | undefined)[]) => {
      const [argument] = args;
      if (argument instanceof vscode.Uri) return this.viewOf(argument);
      // A button on a row that has just gone gives undefined. It must not decide on the active file instead.
      return args.length > 0 ? argument : this.activeView()?.view;
    };
    const commands: Record<string, (...args: any[]) => Promise<unknown>> = {
      enable: () => this.enable(),
      disable: () => this.disable(),
      keepAll: () => this.keepAll(),
      undoAll: () => this.undoAll(),
      revertLast: () => this.revertLast(),
      acceptFile: (...args) => this.decideFile(target(args), 'accept'),
      rejectFile: (...args) => this.decideFile(target(args), 'reject'),
      openDiff: (...args) => this.openDiff(target(args)),
      acceptHunk: () => this.decideAtCursor('accept'),
      rejectHunk: () => this.decideAtCursor('reject'),
      decideHunk: (view: PendingView, hunk: Hunk, action: HunkAction) => this.decideHunk(view, hunk, action),
      hideChanges: async () => this.setHidden(true),
      showChanges: async () => this.setHidden(false),
      allowCodexHooks: () => this.codexPermission.allowAll(),
      openSettings: async () => vscode.commands.executeCommand('workbench.action.openSettings', EXTENSION_FILTER),
      openShortcuts: async () =>
        vscode.commands.executeCommand('workbench.action.openGlobalKeybindings', EXTENSION_FILTER),
      nextHunk: () => this.step(1),
      previousHunk: () => this.step(-1),
    };
    for (const [name, action] of Object.entries(commands)) {
      this.subscriptions.push(
        vscode.commands.registerCommand(`inlineReview.${name}`, (...args) => this.guard(() => action(...args))),
      );
    }
  }

  /** Shows errors to the user and always brings the view up to date. */
  private async guard(action: () => Promise<unknown>) {
    try {
      await action();
    } catch (error) {
      this.log.error(error instanceof Error ? error : String(error));
      void vscode.window.showErrorMessage(`Inline Review: ${error instanceof Error ? error.message : error}`);
    }
    for (const project of this.projects.values()) await project.refresh();
    try {
      await this.closeDecidedDeletions();
    } catch (error) {
      this.log.warn(`Cannot close the tab of a deleted file: ${error}`);
    }
  }
}

export function activate(context: vscode.ExtensionContext) {
  context.subscriptions.push(new App(context));
}
