import * as vscode from 'vscode';
import type { PendingView } from './core/decisions';
import type { Hunk } from './core/diff';
import { sameLines, splitLines } from './core/text';
import { insetHeight, insetHtml } from './insetHtml';

export type HunkAction = 'accept' | 'reject';

interface Inset {
  inset: vscode.WebviewEditorInset;
  hunk: Hunk;
}

/** Each inset is a web view, so only hunks this close to the visible lines get one. */
const NEARBY_LINES = 80;

/** Draws Pending Hunks in open editors. */
export class EditorView implements vscode.Disposable, vscode.CodeLensProvider {
  private readonly added = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: 'rgba(46, 160, 67, 0.22)',
    overviewRulerColor: 'rgba(46, 160, 67, 0.8)',
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  });
  /** Used only when insets are unavailable: marks where lines were removed. */
  private readonly removedHint = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderStyle: 'solid',
    borderColor: 'rgba(248, 81, 73, 0.8)',
    borderWidth: '1px 0 0 0',
  });
  private readonly insets = new Map<vscode.TextEditor, Map<string, Inset>>();
  private insetsWork = true;
  private hidden = false;
  private readonly lensesChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.lensesChanged.event;
  private readonly subscriptions: vscode.Disposable[];

  constructor(
    private readonly viewOf: (document: vscode.TextDocument) => PendingView | undefined,
    private readonly decide: (view: PendingView, hunk: Hunk, action: HunkAction) => void,
    private readonly log: vscode.LogOutputChannel,
  ) {
    this.subscriptions = [
      this.added,
      this.removedHint,
      this.lensesChanged,
      vscode.languages.registerCodeLensProvider({ scheme: 'file' }, this),
      vscode.window.onDidChangeVisibleTextEditors(() => this.renderAll()),
      vscode.window.onDidChangeTextEditorVisibleRanges((e) => this.render(e.textEditor)),
      vscode.window.onDidChangeTextEditorOptions((e) => this.render(e.textEditor)),
    ];
  }

  get isHidden() {
    return this.hidden;
  }

  /** Hides or shows all drawing in this window. Nothing is decided and no file changes. */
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
    if (this.insetsWork || this.hidden) return [];
    const view = this.viewOf(document);
    if (!view || !this.isCurrent(document, view)) return [];
    return view.hunks.flatMap((hunk) => {
      const line = Math.min(hunk.currentStart, document.lineCount - 1);
      const range = new vscode.Range(line, 0, line, 0);
      const lens = (title: string, action: HunkAction) =>
        new vscode.CodeLens(range, { title, command: 'inlineReview.decideHunk', arguments: [view, hunk, action] });
      return [lens('Accept', 'accept'), lens('Reject', 'reject')];
    });
  }

  dispose() {
    for (const editor of [...this.insets.keys()]) this.clearInsets(editor);
    vscode.Disposable.from(...this.subscriptions).dispose();
  }

  /** Right after a change on disk the open document may still show the previous text. */
  private isCurrent(document: vscode.TextDocument, view: PendingView) {
    const shown = splitLines(document.getText()).lines;
    return view.currentText !== null && sameLines(shown, splitLines(view.currentText).lines);
  }

  private render(editor: vscode.TextEditor) {
    const view = editor.document.uri.scheme === 'file' ? this.viewOf(editor.document) : undefined;
    if (!view || this.hidden) {
      if (!this.insets.has(editor)) return;
      editor.setDecorations(this.added, []);
      editor.setDecorations(this.removedHint, []);
      this.clearInsets(editor);
      return;
    }
    if (!this.isCurrent(editor.document, view)) return; // Its change event will bring us back.

    const additions = view.hunks
      .filter((hunk) => hunk.currentLines.length > 0)
      .map((hunk) => new vscode.Range(hunk.currentStart, 0, hunk.currentStart + hunk.currentLines.length - 1, 0));
    editor.setDecorations(this.added, additions);
    this.renderInsets(editor, view);
    editor.setDecorations(this.removedHint, this.insetsWork ? [] : this.removedHints(editor.document, view));
  }

  private removedHints(document: vscode.TextDocument, view: PendingView): vscode.DecorationOptions[] {
    return view.hunks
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

  private renderInsets(editor: vscode.TextEditor, view: PendingView) {
    const existing = this.insets.get(editor) ?? new Map<string, Inset>();
    this.insets.set(editor, existing);
    if (!this.insetsWork) return;

    const wanted = new Map<string, Hunk>();
    for (const hunk of view.hunks) {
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
      try {
        existing.set(key, this.createInset(editor, key, hunk));
      } catch (error) {
        if (String(error).includes('not a visible editor')) return;
        this.log.error(`Insets are unavailable, using the simple view: ${error}`);
        this.insetsWork = false;
        this.clearInsets(editor);
        this.insets.set(editor, new Map());
        this.lensesChanged.fire();
        void vscode.window.showWarningMessage(
          'Inline Review cannot draw removed lines in this version of Cursor. Hover the red line or use Open Diff.',
        );
        return;
      }
    }
  }

  private createInset(editor: vscode.TextEditor, key: string, hunk: Hunk): Inset {
    const inset = vscode.window.createWebviewTextEditorInset(editor, hunk.currentStart - 1, insetHeight(hunk), {
      enableScripts: true,
    });
    const record: Inset = { inset, hunk };
    inset.webview.onDidReceiveMessage((message) => {
      const view = this.viewOf(editor.document);
      if (view && (message === 'accept' || message === 'reject')) this.decide(view, record.hunk, message);
    });
    inset.onDidDispose(() => {
      const current = this.insets.get(editor);
      if (current?.get(key) === record) current.delete(key);
    });
    inset.webview.html = insetHtml(hunk, Number(editor.options.tabSize) || 4);
    return record;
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
  }
}
