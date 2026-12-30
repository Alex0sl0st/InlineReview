import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { type PendingView, Reviewer } from '../src/core/decisions';
import { Store } from '../src/core/store';
import { fileBarHtml, fileSummary } from '../src/insetHtml';
import { TestFiles, temporaryFolder } from './helpers';

let folder: string;
let store: Store;
let files: TestFiles;
let reviewer: Reviewer;
let file: string;

beforeEach(() => {
  folder = temporaryFolder();
  store = new Store(path.join(folder, 'store'));
  files = new TestFiles();
  reviewer = new Reviewer(store, files);
  file = path.join(folder, 'app.js');
});

function edit(base: string | null, current: string, target = file) {
  store.put({ path: target, base: base === null ? null : Buffer.from(base), capturedAt: 1, revision: 0 });
  fs.writeFileSync(target, current);
}
const disk = (target = file) => fs.readFileSync(target, 'utf8');
async function view(target = file): Promise<PendingView> {
  const result = await reviewer.inspect(target);
  if (!result) throw new Error('nothing pending');
  return result;
}
async function hunk(index: number) {
  const found = (await view()).hunks[index];
  if (!found) throw new Error(`no hunk ${index}`);
  return found;
}

test('accept one hunk, reject the other, then nothing is pending', async () => {
  edit('a\nb\nc\nd\n', 'A\nb\nc\nD\n');
  await reviewer.acceptHunk(file, await hunk(0));
  expect((await view()).hunks).toHaveLength(1);
  expect(disk()).toBe('A\nb\nc\nD\n');
  await reviewer.rejectHunk(file, await hunk(0));
  expect(disk()).toBe('A\nb\nc\nd\n');
  expect(await reviewer.inspect(file)).toBeUndefined();
  expect(store.list()).toEqual([]);
});

test('the file bar counts decided and remaining changes', async () => {
  edit('a\nb\nc\nd\ne', 'A\nb\nC\nd\nE');
  const text = async () => fileSummary(await view()).text;
  expect(await text()).toBe('3 changes left');
  await reviewer.acceptHunk(file, await hunk(0));
  expect(await text()).toBe('1 decided · 2 left');
  await reviewer.rejectHunk(file, await hunk(0));
  expect(await text()).toBe('2 decided · 1 left');
  expect(fileBarHtml(await view(), { addedLine: '#111', removedLine: '#222', acceptButton: '#333', rejectButton: '#444' })).toContain('Reject All');
  await reviewer.revertLast();
  expect(await text()).toBe('1 decided · 2 left');
  fs.rmSync(file);
  expect(await text()).toBe('Deleted by agent');
});

test('after an accept, a new edit shows only what is new', async () => {
  edit('a\nb\nc\nd', 'A\nb\nc\nD');
  await reviewer.acceptHunk(file, await hunk(0));
  fs.writeFileSync(file, 'A\nb\nnew\nc\nD');
  const { hunks } = await view();
  expect(hunks.map((h) => h.currentLines)).toEqual([['new'], ['D']]);
});

test.each([
  ['CRLF', 'a\r\nb\r\nc\r\n', 'a\r\nX\r\nY\r\nc\r\n'],
  ['BOM', '\uFEFFa\nb', '\uFEFFX\nb'],
  ['first line removed', 'a\nb\nc', 'b\nc'],
  ['last line removed', 'a\nb\nc', 'a\nb'],
  ['last line added', 'a\nb', 'a\nb\nc'],
  ['final newline removed', 'a\nb\n', 'a\nb'],
  ['final newline added', 'a\r\nb', 'a\r\nb\r\n'],
  ['file emptied', 'a\nb\n', ''],
  ['empty file filled', '', 'a\nb\n'],
])('rejecting the only hunk restores the exact file: %s', async (_, base, current) => {
  edit(base, current);
  await reviewer.rejectHunk(file, await hunk(0));
  expect(disk()).toBe(base);
  expect(await reviewer.inspect(file)).toBeUndefined();
});

test('random edits: rejecting every hunk gives the Baseline, accepting every hunk keeps the file', async () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let round = 0; round < 60; round++) {
    const text = () => Array.from({ length: random(8) }, () => 'abc'[random(3)]).join('\n');
    const [base, current] = [text(), text()];
    for (const action of ['rejectHunk', 'acceptHunk'] as const) {
      edit(base, current);
      for (let next = await reviewer.inspect(file); next?.hunks[0]; next = await reviewer.inspect(file)) {
        await reviewer[action](file, next.hunks[random(next.hunks.length)]!);
      }
      expect(disk()).toBe(action === 'rejectHunk' ? base : current);
    }
  }
});

test('a decision on an outdated view changes nothing', async () => {
  edit('a\nb', 'a\nB');
  const shown = await hunk(0);
  fs.writeFileSync(file, 'a\nB\nmore from Claude');
  await expect(reviewer.rejectHunk(file, shown)).rejects.toThrow('has changed');
  await expect(reviewer.acceptHunk(file, shown)).rejects.toThrow('has changed');
  expect(disk()).toBe('a\nB\nmore from Claude');
  expect(store.get(file)?.base?.toString()).toBe('a\nb');
});

test('a new file is one hunk; reject removes it and revert brings it back', async () => {
  edit(null, 'x\ny\n');
  expect(await view()).toMatchObject({ status: 'new', hunks: [{ currentLines: ['x', 'y', ''] }] });
  await reviewer.rejectFile(file);
  expect(fs.existsSync(file)).toBe(false);
  expect((await reviewer.revertLast()).failures).toEqual([]);
  expect(disk()).toBe('x\ny\n');
  expect((await view()).status).toBe('new');
});

test('a pending file that disappeared can be restored', async () => {
  edit('a\nb', 'changed');
  fs.rmSync(file);
  expect((await view()).status).toBe('missing');
  await reviewer.rejectFile(file);
  expect(disk()).toBe('a\nb');
});

test('a new file that disappeared is dropped', async () => {
  edit(null, 'x');
  fs.rmSync(file);
  expect(await reviewer.inspect(file)).toBeUndefined();
  expect(store.list()).toEqual([]);
});

test('with unsaved changes, reject edits the document and leaves the disk alone', async () => {
  edit('a\nb\nc', 'a\nB\nc');
  files.unsaved.set(file, 'a\nB\nc\nmine');
  await reviewer.rejectHunk(file, await hunk(0));
  expect(files.unsaved.get(file)).toBe('a\nb\nc\nmine');
  expect(disk()).toBe('a\nB\nc');
  expect((await view()).hunks).toHaveLength(1);
});

test('Undo All and Keep All cover every file and are reverted as one decision', async () => {
  const other = path.join(folder, 'other.js');
  edit('a', 'A');
  edit('b', 'B', other);
  expect(await reviewer.undoAll()).toEqual({ done: 2, failures: [] });
  expect([disk(), disk(other)]).toEqual(['a', 'b']);
  await reviewer.revertLast();
  expect([disk(), disk(other)]).toEqual(['A', 'B']);
  expect(await reviewer.keepAll()).toEqual({ done: 2, failures: [] });
  expect(store.list()).toEqual([]);
  await reviewer.revertLast();
  expect(store.list()).toHaveLength(2);
  expect(reviewer.canRevert).toBe(false);
});

test('Undo All finishes the other files when one fails', async () => {
  const other = path.join(folder, 'other.js');
  edit(null, 'draft');
  files.unsaved.set(file, 'unsaved draft');
  edit('b', 'B', other);
  const result = await reviewer.undoAll();
  expect(result.done).toBe(1);
  expect(result.failures).toHaveLength(1);
  expect(disk(other)).toBe('b');
  expect(disk()).toBe('draft');
});

test('revert refuses when the file changed after the reject', async () => {
  edit('a\nb', 'a\nB');
  await reviewer.rejectHunk(file, await hunk(0));
  fs.writeFileSync(file, 'something newer');
  const result = await reviewer.revertLast();
  expect(result.failures).toHaveLength(1);
  expect(disk()).toBe('something newer');
});

test('revert reports which change came back and where', async () => {
  edit('a\nb\nc\nd\n', 'A\nb\nc\nD\n');
  await reviewer.acceptHunk(file, await hunk(1));
  await reviewer.rejectHunk(file, await hunk(0));
  expect((await reviewer.revertLast()).reverted).toEqual([{ path: file, kind: 'reject', line: 0 }]);
  expect((await reviewer.revertLast()).reverted).toEqual([{ path: file, kind: 'accept', line: 3 }]);
  expect((await view()).hunks).toHaveLength(2);
  expect((await reviewer.revertLast()).reverted).toEqual([]);
});

test('only the last 20 decisions can be reverted', async () => {
  for (let i = 0; i < 25; i++) {
    edit('a', 'A');
    await reviewer.acceptFile(file);
  }
  let reverted = 0;
  while (reviewer.canRevert) {
    await reviewer.revertLast();
    reverted++;
  }
  expect(reverted).toBe(20);
});
