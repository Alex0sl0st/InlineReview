import { randomBytes } from 'node:crypto';
import type { Hunk } from './core/diff';

export const MAX_REMOVED_ROWS = 30;

function escapeHtml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Height of the inset in editor lines: the button bar plus the visible removed lines. */
export function insetHeight(hunk: Hunk) {
  return Math.min(hunk.baseLines.length, MAX_REMOVED_ROWS) + 1;
}

export function insetHtml(hunk: Hunk, tabSize: number) {
  const nonce = randomBytes(16).toString('hex');
  const rows = hunk.baseLines.map((line) => `<div class="row">${escapeHtml(line) || ' '}</div>`).join('');
  return `<!DOCTYPE html><html><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">
  :root { --row: calc(100vh / ${insetHeight(hunk)}); }
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; }
  body { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size);
    font-weight: var(--vscode-editor-font-weight); }
  .bar { height: var(--row); display: flex; align-items: center; gap: 6px; }
  .removed { height: calc(100vh - var(--row)); overflow: auto; scrollbar-width: none;
    background: rgba(248, 81, 73, 0.22); color: var(--vscode-editor-foreground); }
  .row { height: var(--row); line-height: var(--row); white-space: pre; tab-size: ${tabSize}; }
  button { border: 0; border-radius: 3px; padding: 0 8px; height: 90%; font-size: 11px; color: #fff; cursor: pointer; }
  #accept { background: #2ea043; }
  #reject { background: #da3633; }
</style></head><body>
<div class="bar"><button id="accept">Accept</button><button id="reject">Reject</button></div>
<div class="removed">${rows}</div>
<script nonce="${nonce}">
  const api = acquireVsCodeApi();
  for (const id of ['accept', 'reject'])
    document.getElementById(id).addEventListener('click', () => api.postMessage(id));
</script></body></html>`;
}
