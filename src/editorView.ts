import * as vscode from 'vscode';
import type { PendingView } from './core/decisions';
import type { Hunk } from './core/diff';
import { sameLines, splitLines } from './core/text';
import { readColors } from './colors';
import { type Colors, FILE_BAR_HEIGHT, fileBarHtml, fileSummary, insetHeight, insetHtml } from './insetHtml';

export type HunkAction = 'accept' | 'reject';

interface Inset {
  inset: vscode.WebviewEditorInset;
  hunk: Hunk;
}

/** The bar above the first line of a Pending File. */
interface FileBar {
  inset: vscode.WebviewEditorInset;
  content: string;
}

/** Each inset is a web view, so only hunks this close to the visible lines get one. */
const NEARBY_LINES = 80;

/** Draws Pending Hunks in open editors. */
export class EditorView implements vscode.Disposable, vscode.CodeLensProvider {
  private colors: Colors;
  private added: vscode.TextEditorDecorationType;
  /** A deleted file is shown as its old text, all of it removed. */
  private deleted: vscode.TextEditorDecorationType;
  /** Used only when insets are unavailable: marks where lines were removed. */
  private readonly removedHint = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderStyle: 'solid',
    borderColor: 'rgba(248, 81, 73, 0.8)',
    borderWidth: '1px 0 0 0',
  });
  private readonly insets = new Map<vscode.TextEditor, Map<string, Inset>>();
  private readonly bars = new Map<vscode.TextEditor, FileBar>();
  private insetsWork = true;
  private hidden = false;
  private readonly lensesChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.lensesChanged.event;
  private readonly subscriptions: vscode.Disposable[];

  constructor(
    /** The Pending File a document shows: the file itself, or the old text of a deleted one. */
    private readonly viewOf: (document: vscode.TextDocument) => PendingView | undefined,
    private readonly decide: (view: PendingView, hunk: Hunk, action: HunkAction) => void,
    private readonly decideFile: (view: PendingView, action: HunkAction) => void,
    private readonly log: vscode.LogOutputChannel,
  ) {
    this.colors = readColors(log);
    [this.added, this.deleted] = this.createDecorations();
    this.subscriptions = [
      this.removedHint,
      this.lensesChanged,
      vscode.languages.registerCodeLensProvider('*', this),
      vscode.window.onDidChangeVisibleTextEditors(() => this.renderAll()),
      vscode.window.onDidChangeTextEditorVisibleRanges((e) => this.render(e.textEditor)),
      vscode.window.onDidChangeTextEditorOptions((e) => this.render(e.textEditor)),
    ];
  }

  /** Applies changed colour settings without a reload. */
  updateColors() {
    this.colors = readColors(this.log);
    this.added.dispose();
    this.deleted.dispose();
    [this.added, this.deleted] = this.createDecorations();
    for (const editor of [...this.insets.keys()]) this.clearInsets(editor);
    this.renderAll();
  }

  private createDecorations() {
    return [
      vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: this.colors.addedLine,
        overviewRulerColor: 'rgba(46, 160, 67, 0.8)',
        overviewRulerLane: vscode.OverviewRulerLane.Left,
      }),
      vscode.window.createTextEditorDecorationType({ isWholeLine: true, backgroundColor: this.colors.removedLine }),
    ] as const;
  }

  get isHidden() {
    return this.hidden;
  }

  /** Hides or shows the changes in this window; the bar of each file stays. Nothing is decided and no file changes. */
  setHidden(hidden: boolean) {
    this.hidden = hidden;
    this.renderAll();
  }

  renderAll() {
    const visible = new Set(vscode.window.visibleTextEditors);
    for (const editor of this.insets.keys()) {
      if (!visible.has(editor)) this.clearInsets(editor);
    }
    for (const editor of visible) this.render(editor);
    this.lensesChanged.fire();
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (this.insetsWork) return [];
    const view = this.viewOf(document);
    if (!view || !this.isCurrent(document, view)) return [];
    const summary = fileSummary(view);
    const fileLens = (title: string, command: string) =>
      new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), { title, command, arguments: [view] });
    const fileLenses = [
      fileLens(summary.text, ''),
      fileLens(summary.accept, 'inlineReview.acceptFile'),
      fileLens(summary.reject, 'inlineReview.rejectFile'),
    ];
    if (this.hidden || view.status === 'new') return fileLenses;
    const hunkLenses = view.hunks.flatMap((hunk) => {
      const line = Math.min(hunk.currentStart, document.lineCount - 1);
      const range = new vscode.Range(line, 0, line, 0);
      const lens = (title: string, action: HunkAction) =>
        new vscode.CodeLens(range, { title, command: 'inlineReview.decideHunk', arguments: [view, hunk, action] });
      return [lens('Accept', 'accept'), lens('Reject', 'reject')];
    });
    return [...fileLenses, ...hunkLenses];
  }

  dispose() {
    for (const editor of [...this.insets.keys()]) this.clearInsets(editor);
    vscode.Disposable.from(this.added, this.deleted, ...this.subscriptions).dispose();
  }

  /** Right after a change on disk the open document may still show the previous text. */
  private isCurrent(document: vscode.TextDocument, view: PendingView) {
    const shown = splitLines(document.getText()).lines;
    return sameLines(shown, splitLines(view.currentText ?? view.baseText).lines);
  }

  private render(editor: vscode.TextEditor) {
    const view = this.viewOf(editor.document);
    if (!view) {
      if (!this.insets.has(editor)) return;
      editor.setDecorations(this.added, []);
      editor.setDecorations(this.deleted, []);
      editor.setDecorations(this.removedHint, []);
      this.clearInsets(editor);
      return;
    }
    if (!this.isCurrent(editor.document, view)) return; // Its change event will bring us back.

    const hunks = this.hidden ? [] : view.hunks;
    const additions = hunks
      .filter((hunk) => hunk.currentLines.length > 0)
      .map((hunk) => new vscode.Range(hunk.currentStart, 0, hunk.currentStart + hunk.currentLines.length - 1, 0));
    editor.setDecorations(this.added, additions);
    const isDeleted = view.status === 'missing' && !this.hidden;
    editor.setDecorations(this.deleted, isDeleted ? [new vscode.Range(0, 0, editor.document.lineCount - 1, 0)] : []);
    // The bar comes first: insets above the same line are drawn in the order they were created.
    this.renderBar(editor, view);
    // The buttons in the bar are enough for a new file.
    this.renderInsets(editor, view.status === 'new' ? [] : hunks);
    editor.setDecorations(this.removedHint, this.insetsWork ? [] : this.removedHints(editor.document, hunks));
  }

  private removedHints(document: vscode.TextDocument, hunks: Hunk[]): vscode.DecorationOptions[] {
    return hunks
      .filter((hunk) => hunk.baseLines.length > 0)
      .map((hunk) => {
        const line = Math.min(hunk.currentStart, document.lineCount - 1);
        const hoverMessage = new vscode.MarkdownString('Removed:').appendCodeblock(
          hunk.baseLines.join('\n'),
          document.languageId,
        );
        return { range: new vscode.Range(line, 0, line, 0), hoverMessage };
      });
  }

  private renderBar(editor: vscode.TextEditor, view: PendingView) {
    if (!this.insetsWork) return;
    const content = JSON.stringify(fileSummary(view));
    const existing = this.bars.get(editor);
    if (existing) {
      if (existing.content !== content) existing.inset.webview.html = fileBarHtml(view, this.colors);
      existing.content = content;
      return;
    }
    const inset = this.openInset(editor, -1, FILE_BAR_HEIGHT, (action) => {
      const current = this.viewOf(editor.document);
      if (current) this.decideFile(current, action);
    });
    if (!inset) return;
    const bar = { inset, content };
    this.bars.set(editor, bar);
    inset.onDidDispose(() => {
      if (this.bars.get(editor) === bar) this.bars.delete(editor);
    });
    inset.webview.html = fileBarHtml(view, this.colors);
  }

  private renderInsets(editor: vscode.TextEditor, hunks: Hunk[]) {
    const existing = this.insets.get(editor) ?? new Map<string, Inset>();
    this.insets.set(editor, existing);
    if (!this.insetsWork) return;

    const wanted = new Map<string, Hunk>();
    for (const hunk of hunks) {
      if (this.isNearby(editor, hunk)) wanted.set(JSON.stringify([hunk.currentStart, hunk.baseLines]), hunk);
    }
    for (const [key, { inset }] of [...existing]) {
      if (wanted.has(key)) continue;
      existing.delete(key);
      inset.dispose();
    }
    for (const [key, hunk] of wanted) {
      const reused = existing.get(key);
      if (reused) {
        reused.hunk = hunk;
        continue;
      }
      const created = this.createInset(editor, key, hunk);
      if (!created) return;
      existing.set(key, created);
    }
  }

  private createInset(editor: vscode.TextEditor, key: string, hunk: Hunk): Inset | undefined {
    const inset = this.openInset(editor, hunk.currentStart - 1, insetHeight(hunk), (action) => {
      const view = this.viewOf(editor.document);
      if (view) this.decide(view, record.hunk, action);
    });
    if (!inset) return undefined;
    const record: Inset = { inset, hunk };
    inset.onDidDispose(() => {
      const current = this.insets.get(editor);
      if (current?.get(key) === record) current.delete(key);
    });
    inset.webview.html = insetHtml(hunk, Number(editor.options.tabSize) || 4, this.colors);
    return record;
  }

  /** Undefined when nothing could be drawn; if insets do not work at all, switches to the simple view. */
  private openInset(editor: vscode.TextEditor, line: number, height: number, onAction: (action: HunkAction) => void) {
    try {
      const inset = vscode.window.createWebviewTextEditorInset(editor, line, height, { enableScripts: true });
      inset.webview.onDidReceiveMessage((message) => {
        if (message === 'accept' || message === 'reject') onAction(message);
        else if (Number.isInteger(message?.scroll)) this.scroll(editor, message.scroll);
      });
      return inset;
    } catch (error) {
      if (String(error).includes('not a visible editor')) return undefined;
      this.log.error(`Insets are unavailable, using the simple view: ${error}`);
      this.insetsWork = false;
      this.clearInsets(editor);
      this.insets.set(editor, new Map());
      this.lensesChanged.fire();
      void vscode.window.showWarningMessage(
        'Inline Review cannot draw removed lines in this version of Cursor. Hover the red line or use Open Diff.',
      );
      return undefined;
    }
  }

  /** The mouse wheel was turned over an inset. */
  private scroll(editor: vscode.TextEditor, lines: number) {
    if (editor === vscode.window.activeTextEditor) {
      const to = lines > 0 ? 'down' : 'up';
      void vscode.commands.executeCommand('editorScroll', { to, by: 'wrappedLine', value: Math.abs(lines) });
      return;
    }
    // The command only knows the active editor. This is less smooth, but does not take the focus from a chat.
    const top = editor.visibleRanges[0]?.start.line ?? 0;
    const line = Math.max(0, Math.min(top + lines, editor.document.lineCount - 1));
    editor.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.AtTop);
  }

  private isNearby(editor: vscode.TextEditor, hunk: Hunk) {
    return editor.visibleRanges.some(
      (range) =>
        hunk.currentStart <= range.end.line + NEARBY_LINES && hunk.currentStart >= range.start.line - NEARBY_LINES,
    );
  }

  private clearInsets(editor: vscode.TextEditor) {
    const insets = this.insets.get(editor);
    this.insets.delete(editor);
    for (const { inset } of insets?.values() ?? []) inset.dispose();
    const bar = this.bars.get(editor);
    this.bars.delete(editor);
    bar?.inset.dispose();
  }
}
