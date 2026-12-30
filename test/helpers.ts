import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach } from 'vitest';
import type { Files } from '../src/core/decisions';

const folders: string[] = [];

export function temporaryFolder() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'inline-review-'));
  folders.push(folder);
  return folder;
}

afterEach(() => {
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

/** Disk access plus "unsaved" documents, like the editor has. */
export class TestFiles implements Files {
  readonly unsaved = new Map<string, string>();

  async read(file: string) {
    const text = this.unsaved.get(file);
    if (text !== undefined) return { text, dirty: true };
    if (!fs.existsSync(file)) return null;
    return { text: fs.readFileSync(file, 'utf8'), dirty: false };
  }

  async write(file: string, text: string) {
    if (this.unsaved.has(file)) this.unsaved.set(file, text);
    else fs.writeFileSync(file, text);
  }

  async trash(file: string) {
    fs.rmSync(file);
  }
}
