const BOM = '\uFEFF';

/** A text split into lines, keeping each line's own ending so it can be written back unchanged. */
export interface Lines {
  bom: boolean;
  lines: string[];
  /** Ending after each line; the last one is always ''. */
  endings: string[];
}

export function splitLines(text: string): Lines {
  const bom = text.startsWith(BOM);
  const parts = (bom ? text.slice(1) : text).split(/(\r\n|\r|\n)/);
  const lines: string[] = [];
  const endings: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    lines.push(parts[i] ?? '');
    endings.push(parts[i + 1] ?? '');
  }
  return { bom, lines, endings };
}

export function joinLines({ bom, lines, endings }: Lines): string {
  const fallback = endings.find((e) => e !== '') ?? '\n';
  const last = lines.length - 1;
  return (bom ? BOM : '') + lines.map((l, i) => (i === last ? l : l + (endings[i] || fallback))).join('');
}

/** Replaces `count` lines of `target` from `start` with `sourceCount` lines of `source` from `sourceStart`. */
export function replaceLines(
  target: Lines,
  start: number,
  count: number,
  source: Lines,
  sourceStart: number,
  sourceCount: number,
): Lines {
  const lines = [...target.lines];
  const endings = [...target.endings];
  lines.splice(start, count, ...source.lines.slice(sourceStart, sourceStart + sourceCount));
  endings.splice(start, count, ...source.endings.slice(sourceStart, sourceStart + sourceCount));
  return { bom: target.bom, lines, endings };
}

export function sameLines(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((line, i) => line === b[i]);
}

/** Returns undefined for content that is not plain UTF-8 text. */
export function decodeText(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}
