import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Files } from './core/decisions';
import { pathKey } from './core/store';
import { decodeText } from './core/text';

function findDocument(file: string) {
  const key = pathKey(file);
  return vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && pathKey(d.uri.fsPath) === key);
}

/** Project files as the user sees them: the unsaved document if there is one, otherwise the disk. */
export const editorFiles: Files = {
  async read(file) {
    const document = findDocument(file);
    if (document?.isDirty) return { text: document.getText(), dirty: true };
    let bytes: Buffer;
    try {
      bytes = await fs.readFile(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    const text = decodeText(bytes);
    if (text === undefined) throw new Error('The file is no longer UTF-8 text.');
    return { text, dirty: false };
  },

  async write(file, text) {
    const document = findDocument(file);
    // Without unsaved changes, write to disk directly: saving through the editor could run a formatter.
    if (document?.isDirty) await replaceText(document, text);
    else {
      // A terminal command may have deleted the whole folder.
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, text);
    }
  },

  async trash(file) {
    await vscode.workspace.fs.delete(vscode.Uri.file(file), { useTrash: true });
  },
};

/** Changes only the part that differs, so the cursor and scroll position stay. */
async function replaceText(document: vscode.TextDocument, text: string) {
  const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
  const before = document.getText();
  const after = text.replace(/^\uFEFF/, '').replace(/\r\n|\r|\n/g, eol);
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (start < shortest && before[start] === after[start]) start++;
  if (before[start - 1] === '\r') start--;
  let end = 0;
  while (end < shortest - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  if (end > 0 && before[before.length - end] === '\n') end--;

  const edit = new vscode.WorkspaceEdit();
  const range = new vscode.Range(document.positionAt(start), document.positionAt(before.length - end));
  edit.replace(document.uri, range, after.slice(start, after.length - end));
  if (!(await vscode.workspace.applyEdit(edit))) throw new Error('The editor refused the change.');
}
