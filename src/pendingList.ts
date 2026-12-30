import * as path from 'node:path';
import * as vscode from 'vscode';
import type { PendingView } from './core/decisions';

const NOTES = { modified: '', new: 'new', missing: 'deleted' };

/** The side list, its badge and the status bar counter. */
export class PendingList implements vscode.TreeDataProvider<PendingView>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly tree: vscode.TreeView<PendingView>;
  private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10);

  constructor(
    private readonly views: () => PendingView[],
    private readonly isHidden: () => boolean,
  ) {
    this.tree = vscode.window.createTreeView('inlineReview.pending', { treeDataProvider: this });
    this.status.command = 'inlineReview.pending.focus';
    this.status.tooltip = 'Inline Review: files waiting for your decision';
  }

  update() {
    const count = this.views().length;
    this.changed.fire();
    this.tree.badge = count > 0 ? { value: count, tooltip: `${count} pending` } : undefined;
    this.status.text = this.isHidden() ? `$(eye-closed) ${count} to review (hidden)` : `$(diff) ${count} to review`;
    if (count > 0) this.status.show();
    else this.status.hide();
  }

  getChildren(parent?: PendingView) {
    return parent ? [] : this.views();
  }

  getTreeItem(view: PendingView): vscode.TreeItem {
    const uri = vscode.Uri.file(view.path);
    const item = new vscode.TreeItem(uri, vscode.TreeItemCollapsibleState.None);
    const folder = path.dirname(vscode.workspace.asRelativePath(uri));
    const hunks = view.hunks.length;
    item.label = path.basename(view.path);
    item.description = [
      view.status === 'modified' ? `${hunks} ${hunks === 1 ? 'change' : 'changes'}` : NOTES[view.status],
      folder === '.' ? '' : folder,
    ]
      .filter(Boolean)
      .join(' · ');
    item.contextValue = view.status;
    if (view.status !== 'missing') {
      item.command = { command: 'inlineReview.openFile', title: 'Open', arguments: [view] };
    }
    return item;
  }

  dispose() {
    vscode.Disposable.from(this.tree, this.status, this.changed).dispose();
  }
}
