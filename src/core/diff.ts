import { diffArrays } from 'diff';
import { sameLines } from './text';

/** A Pending Hunk. Line numbers are zero-based. */
export interface Hunk {
  baseStart: number;
  baseLines: string[];
  currentStart: number;
  currentLines: string[];
}

const TIME_LIMIT_MS = 1000;

export function diffLines(base: string[], current: string[], timeout = TIME_LIMIT_MS): Hunk[] {
  if (sameLines(base, current)) return [];
  const changes = diffArrays(base, current, { timeout });
  if (!changes) return [{ baseStart: 0, baseLines: base, currentStart: 0, currentLines: current }];

  const hunks: Hunk[] = [];
  let baseLine = 0;
  let currentLine = 0;
  let open: Hunk | undefined;
  for (const change of changes) {
    if (!change.added && !change.removed) {
      baseLine += change.value.length;
      currentLine += change.value.length;
      open = undefined;
      continue;
    }
    if (!open) {
      open = { baseStart: baseLine, baseLines: [], currentStart: currentLine, currentLines: [] };
      hunks.push(open);
    }
    if (change.removed) {
      open.baseLines.push(...change.value);
      baseLine += change.value.length;
    } else {
      open.currentLines.push(...change.value);
      currentLine += change.value.length;
    }
  }
  return hunks;
}

export function sameHunk(a: Hunk, b: Hunk): boolean {
  return (
    a.baseStart === b.baseStart &&
    a.currentStart === b.currentStart &&
    sameLines(a.baseLines, b.baseLines) &&
    sameLines(a.currentLines, b.currentLines)
  );
}
