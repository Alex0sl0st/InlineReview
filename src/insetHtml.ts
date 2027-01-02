import { randomBytes } from 'node:crypto';
import type { PendingView } from './core/decisions';
import type { Hunk } from './core/diff';

/** CSS colours from the user's settings. */
export interface Colors {
  addedLine: string;
  removedLine: string;
  acceptButton: string;
  rejectButton: string;
}

export const MAX_REMOVED_ROWS = 30;
/** How far Cursor scrolls for one step of the mouse wheel. */
const WHEEL_STEP_PX = 50;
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

export function insetHtml(hunk: Hunk, tabSize: number, colors: Colors) {
  const rows = hunk.baseLines.map((line) => `<div class="row">${escapeHtml(line) || ' '}</div>`).join('');
  return page(
    insetHeight(hunk),
    `calc(100vh / ${insetHeight(hunk)})`,
    `<div class="bar">${buttons('Accept', 'Reject')}</div><div class="removed">${rows}</div>`,
    colors,
    tabSize,
  );
}

export function fileBarHtml(view: PendingView, colors: Colors) {
  const { text, accept, reject } = fileSummary(view);
  const kind = view.status === 'missing' ? 'file deleted' : 'file';
  return page(FILE_BAR_HEIGHT, '100vh', `<div class="${kind}"><span>${escapeHtml(text)}</span>${buttons(accept, reject)}</div>`, colors);
}

function buttons(accept: string, reject: string) {
  return `<button id="accept">${accept}</button><button id="reject">${reject}</button>`;
}

function page(editorLines: number, rowHeight: string, body: string, colors: Colors, tabSize = 4) {
  const nonce = randomBytes(16).toString('hex');
  return `<!DOCTYPE html><html><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">
  :root { --row: ${rowHeight}; --accept: ${colors.acceptButton}; --reject: ${colors.rejectButton}; }
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; }
  body { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size);
    font-weight: var(--vscode-editor-font-weight); }
  .bar { height: var(--row); display: flex; align-items: center; gap: 6px; }
  .file { box-sizing: border-box; height: calc(100vh - 8px); padding: 0 12px; display: flex; align-items: center;
    gap: 8px; color: var(--vscode-editor-foreground); background: rgba(128, 128, 128, 0.16);
    border-bottom: 1px solid rgba(128, 128, 128, 0.45); }
  .file span { margin-right: 10px; font-family: var(--vscode-font-family); font-size: 13px; font-weight: 600; }
  .file button { height: 22px; padding: 0 10px; font-size: 12px; }
  .deleted { background: color-mix(in srgb, var(--reject) 12%, transparent);
    border-bottom-color: color-mix(in srgb, var(--reject) 35%, transparent); }
  .removed { height: calc(100vh - var(--row)); overflow: auto; scrollbar-width: none;
    background: ${colors.removedLine}; color: var(--vscode-editor-foreground); }
  .row { height: var(--row); line-height: var(--row); white-space: pre; tab-size: ${tabSize}; }
  button { box-sizing: border-box; color: color-mix(in srgb, var(--color) 50%, var(--vscode-editor-foreground));
    background: color-mix(in srgb, var(--color) 14%, transparent);
    border: 1px solid color-mix(in srgb, var(--color) 35%, transparent); border-radius: 4px; padding: 0 8px; height: 85%;
    font-family: var(--vscode-font-family); font-size: 11px; cursor: pointer; }
  #accept { --color: var(--accept); }
  #reject { --color: var(--reject); }
  button:hover { background: color-mix(in srgb, var(--color) 30%, transparent); }
</style></head><body>
${body}
<script nonce="${nonce}">
  const api = acquireVsCodeApi();
  for (const id of ['accept', 'reject'])
    document.getElementById(id).addEventListener('click', () => api.postMessage(id));

  // Cursor does not scroll the editor while the mouse is over an inset, so the editor is asked to do it.
  const removed = document.querySelector('.removed');
  let lines = 0;
  addEventListener('wheel', (event) => {
    if (event.ctrlKey || event.shiftKey || !event.wheelDeltaY) return;
    const down = event.wheelDeltaY < 0;
    if (removed) {
      // A long block scrolls itself first. Rounding may leave a pixel or two that do not count.
      const rest = down ? removed.scrollHeight - removed.clientHeight - removed.scrollTop : removed.scrollTop;
      if (rest > 2) return;
    }
    if (lines !== 0 && lines > 0 !== down) lines = 0;
    lines -= (event.wheelDeltaY / 120) * ${WHEEL_STEP_PX} / (innerHeight / ${editorLines});
    const whole = Math.trunc(lines); // The editor scrolls by whole lines; the rest waits for the next event.
    if (whole === 0) return;
    lines -= whole;
    api.postMessage({ scroll: whole });
  }, { passive: true });
</script></body></html>`;
}
