import { randomBytes } from 'node:crypto';
import type { PendingView } from './core/decisions';
import type { Hunk } from './core/diff';

export const MAX_REMOVED_ROWS = 30;
/** In editor lines, including the gap that separates the bar from the code. */
export const FILE_BAR_HEIGHT = 2;

function escapeHtml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** What the bar above the first line says about the file. */
export function fileSummary(view: PendingView) {
  if (view.status === 'new') return { text: 'New file', accept: 'Accept', reject: 'Reject' };
  if (view.status === 'missing') return { text: 'Deleted by agent', accept: 'Accept', reject: 'Reject' };
  return { text: progressText(view), accept: 'Accept All', reject: 'Reject All' };
}

export function progressText({ decided, hunks }: PendingView) {
  if (decided > 0) return `${decided} decided · ${hunks.length} left`;
  return hunks.length === 1 ? '1 change left' : `${hunks.length} changes left`;
}

/** Height of the inset in editor lines: the button bar plus the visible removed lines. */
export function insetHeight(hunk: Hunk) {
  return Math.min(hunk.baseLines.length, MAX_REMOVED_ROWS) + 1;
}

export function insetHtml(hunk: Hunk, tabSize: number) {
  const rows = hunk.baseLines.map((line) => `<div class="row">${escapeHtml(line) || ' '}</div>`).join('');
  return page(
    `calc(100vh / ${insetHeight(hunk)})`,
    `<div class="bar">${buttons('Accept', 'Reject')}</div><div class="removed">${rows}</div>`,
    tabSize,
  );
}

export function fileBarHtml(view: PendingView) {
  const { text, accept, reject } = fileSummary(view);
  const kind = view.status === 'missing' ? 'file deleted' : 'file';
  return page('100vh', `<div class="${kind}"><span>${escapeHtml(text)}</span>${buttons(accept, reject)}</div>`);
}

function buttons(accept: string, reject: string) {
  return `<button id="accept">${accept}</button><button id="reject">${reject}</button>`;
}

function page(rowHeight: string, body: string, tabSize = 4) {
  const nonce = randomBytes(16).toString('hex');
  return `<!DOCTYPE html><html><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">
  :root { --row: ${rowHeight}; }
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; }
  body { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size);
    font-weight: var(--vscode-editor-font-weight); }
  .bar { height: var(--row); display: flex; align-items: center; gap: 6px; }
  .file { box-sizing: border-box; height: calc(100vh - 8px); padding: 0 12px; display: flex; align-items: center;
    gap: 8px; color: var(--vscode-editor-foreground); background: rgba(128, 128, 128, 0.16);
    border-bottom: 1px solid rgba(128, 128, 128, 0.45); }
  .file span { margin-right: 10px; font-family: var(--vscode-font-family); font-size: 13px; font-weight: 600; }
  .file button { height: 22px; padding: 0 10px; font-size: 12px; }
  .deleted { background: rgba(248, 81, 73, 0.14); border-bottom-color: rgba(248, 81, 73, 0.4); }
  .removed { height: calc(100vh - var(--row)); overflow: auto; scrollbar-width: none;
    background: rgba(248, 81, 73, 0.22); color: var(--vscode-editor-foreground); }
  .row { height: var(--row); line-height: var(--row); white-space: pre; tab-size: ${tabSize}; }
  button { box-sizing: border-box; border: 1px solid; border-radius: 4px; padding: 0 8px; height: 85%;
    font-family: var(--vscode-font-family); font-size: 11px; cursor: pointer; }
  #accept { color: #8fc79a; background: rgba(46, 160, 67, 0.14); border-color: rgba(46, 160, 67, 0.35); }
  #reject { color: #dba19c; background: rgba(248, 81, 73, 0.1); border-color: rgba(248, 81, 73, 0.3); }
  #accept:hover { background: rgba(46, 160, 67, 0.32); }
  #reject:hover { background: rgba(248, 81, 73, 0.26); }
  .vscode-light #accept { color: #1a6e30; }
  .vscode-light #reject { color: #a1322b; }
</style></head><body>
${body}
<script nonce="${nonce}">
  const api = acquireVsCodeApi();
  for (const id of ['accept', 'reject'])
    document.getElementById(id).addEventListener('click', () => api.postMessage(id));
</script></body></html>`;
}
