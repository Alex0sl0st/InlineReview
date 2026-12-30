import * as path from 'node:path';
import * as vscode from 'vscode';
import type { PendingView } from './core/decisions';
import { fileSummary } from './insetHtml';

const NOTES = { modified: '', new: 'new', missing: 'deleted' };

/** The side list, its badge and the status bar counter. */
export class PendingList implements vscode.TreeDataProvider<PendingView>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly tree: vscode.TreeView<PendingView>;
  private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10);

  private readonly fileStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 9);

  constructor(
    private readonly views: () => PendingView[],
    private readonly isHidden: () => boolean,
    private readonly shownAs: (view: PendingView) => vscode.Uri,
  ) {
    this.tree = vscode.window.createTreeView('inlineReview.pending', { treeDataProvider: this });
    this.status.command = 'inlineReview.pending.focus';
    this.status.tooltip = 'Inline Review: files waiting for your decision';
    this.fileStatus.command = 'inlineReview.nextHunk';
    this.fileStatus.tooltip = 'Inline Review: changes in this file. Click for the next one';
  }

  update() {
    const count = this.views().length;
    this.changed.fire();
    this.tree.badge = count > 0 ? { value: count, tooltip: `${count} pending` } : undefined;
    this.status.text = this.isHidden() ? `$(eye-closed) ${count} to review (hidden)` : `$(diff) ${count} to review`;
    if (count > 0) this.status.show();
    else this.status.hide();
  }

  /** The counter of the file in front of the user. Unlike the bar in the editor, it never scrolls away. */
  updateActive(view: PendingView | undefined) {
    if (!view) {
      this.fileStatus.hide();
      return;
    }
    this.fileStatus.text = `${path.basename(view.path)}: ${fileSummary(view).text}`;
    this.fileStatus.show();
  }

  getChildren(parent?: PendingView) {
    return parent ? [] : this.views();
  }

  getTreeItem(view: PendingView): vscode.TreeItem {
    const uri = vscode.Uri.file(view.path);
    const item = new vscode.TreeItem(uri, vscode.TreeItemCollapsibleState.None);
    const folder = path.dirname(vscode.workspace.asRelativePath(uri));
    const hunks = view.hunks.length;
    // Identifies the row across refreshes. Without it, files with the same name could be mixed up.
    item.id = view.path;
    item.label = path.basename(view.path);
    item.description = [
      view.status === 'modified' ? `${hunks} ${hunks === 1 ? 'change' : 'changes'}` : NOTES[view.status],
      folder === '.' ? '' : folder,
    ]
      .filter(Boolean)
      .join(' · ');
    item.contextValue = view.status;
    // Not a command of our own: Cursor forgets its arguments on every refresh, and a click at that moment fails.
    const line = view.hunks[0]?.currentStart;
    const selection = line === undefined || view.status === 'missing' ? undefined : new vscode.Range(line, 0, line, 0);
    const options: vscode.TextDocumentShowOptions = { preserveFocus: false, selection };
    item.command = { command: 'vscode.open', title: 'Open', arguments: [this.shownAs(view), options] };
    return item;
  }

  dispose() {
    vscode.Disposable.from(this.tree, this.status, this.fileStatus, this.changed).dispose();
  }
}
