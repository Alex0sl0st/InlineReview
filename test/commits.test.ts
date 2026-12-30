import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { CommitLog } from '../src/core/commits';
import { Reviewer } from '../src/core/decisions';
import { Store } from '../src/core/store';
import { TestFiles, temporaryFolder } from './helpers';

let repo: string;
let project: string;
let store: Store;
let files: TestFiles;
let reviewer: Reviewer;

beforeEach(async () => {
  const folder = temporaryFolder();
  repo = path.join(folder, 'repo');
  project = path.join(repo, 'my app'); // A project may be a part of a repository.
  fs.mkdirSync(project, { recursive: true });
  store = new Store(path.join(folder, 'store'));
  files = new TestFiles();
  reviewer = new Reviewer(store, files);
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  await check();
});

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, stdio: 'pipe' });
const at = (name: string) => path.join(project, name);
const write = (name: string, text: string) => fs.writeFileSync(at(name), text);
const read = (name: string) => fs.readFileSync(at(name), 'utf8');

function commit(...args: string[]) {
  git('add', '-A');
  git('commit', '-qm', 'c', ...args);
}

/** An agent changes a file: its present content becomes the Baseline. Null deletes the file. */
function agent(name: string, text: string | null) {
  const base = fs.existsSync(at(name)) ? fs.readFileSync(at(name)) : null;
  if (!store.get(at(name))) store.put({ path: at(name), base, capturedAt: 1, revision: 0 });
  if (text === null) fs.rmSync(at(name));
  else write(name, text);
}

/** What the extension does when HEAD has moved. Returns the number of accepted files. */
async function check() {
  let count = 0;
  const pending = store.list().map((entry) => entry.path);
  // A new object each time: nothing may depend on the editor staying open.
  await new CommitLog(store.dir, project).read(pending, async (committed) => {
    count += await reviewer.acceptCommitted(committed);
  });
  return count;
}
const names = () => store.list().map((entry) => path.basename(entry.path));
const left = async (name: string) => (await reviewer.inspect(at(name)))?.hunks.map((hunk) => hunk.currentLines);

test('committed changes, new and deleted files are accepted as one decision', async () => {
  write('зміна.js', 'a\nb');
  write('gone.js', 'g');
  commit();
  await check();
  agent('зміна.js', 'a\nB');
  agent('gone.js', null);
  agent('new.js', 'n');
  expect(await check()).toBe(0);
  commit();
  expect(await check()).toBe(3);
  expect(names()).toEqual([]);
  expect(read('зміна.js')).toBe('a\nB');
  await reviewer.revertLast();
  expect(names()).toHaveLength(3);
  expect(await check()).toBe(0); // The same commit does not accept them again.
});

test('the very first commit of a repository counts', async () => {
  agent('new.js', 'n');
  commit();
  expect(await check()).toBe(1);
  expect(names()).toEqual([]);
});

test('files outside the commit and git-ignored files keep waiting', async () => {
  write('a.js', 'a');
  write('b.js', 'b');
  write('.gitignore', 'ignored.js');
  commit();
  agent('a.js', 'A');
  agent('b.js', 'B');
  agent('ignored.js', 'i');
  git('commit', '-qm', 'c', 'my app/a.js');
  expect(await check()).toBe(1);
  expect(names()).toEqual(['b.js', 'ignored.js']);
});

test('only the committed part of a file is accepted', async () => {
  write('a.js', '1\n2\n3\n4\n5');
  commit();
  agent('a.js', 'one\n2\n3\n4\n5');
  git('add', '-A');
  agent('a.js', 'one\n2\n3\n4\nfive');
  git('commit', '-qm', 'c');
  expect(await check()).toBe(1);
  expect(await left('a.js')).toEqual([['five']]);
  await reviewer.rejectFile(at('a.js'));
  expect(read('a.js')).toBe('one\n2\n3\n4\n5');
});

test("a partial commit does not turn the user's uncommitted work into a pending change", async () => {
  write('a.js', '1\n2\n3\n4\n5\n6\n7');
  commit();
  write('a.js', '1\n2\n3\nmine\n5\n6\n7');
  agent('a.js', 'one\n2\n3\nmine\n5\n6\nseven');
  const full = read('a.js');
  write('a.js', 'one\n2\n3\n4\n5\n6\n7');
  git('add', '-A');
  write('a.js', full);
  git('commit', '-qm', 'c');
  expect(await check()).toBe(1);
  expect(await left('a.js')).toEqual([['seven']]);
  await reviewer.rejectFile(at('a.js'));
  expect(read('a.js')).toBe('one\n2\n3\nmine\n5\n6\n7');
});

test('a change made after the commit stays, with the line endings of the file', async () => {
  git('config', 'core.autocrlf', 'true');
  write('a.js', '1\r\n2\r\n3\r\n');
  commit();
  agent('a.js', 'one\r\n2\r\n3\r\n');
  commit();
  agent('a.js', 'one\r\n2\r\nthree\r\n');
  expect(await check()).toBe(1);
  expect(await left('a.js')).toEqual([['three']]);
  await reviewer.rejectFile(at('a.js'));
  expect(read('a.js')).toBe('one\r\n2\r\n3\r\n');
});

test('several commits in a row, and an amended one', async () => {
  write('a.js', '1\n2\n3');
  commit();
  agent('a.js', 'one\n2\n3');
  commit();
  agent('a.js', 'one\n2\nthree');
  commit('--amend');
  expect(await check()).toBe(2);
  expect(names()).toEqual([]);
});

test('switching branches, merging, resetting and stashing accept nothing', async () => {
  write('a.js', 'a');
  write('b.js', 'b');
  commit();
  git('checkout', '-qb', 'other');
  write('b.js', 'other');
  commit();
  git('checkout', '-q', 'main');
  await check();
  agent('a.js', 'A');
  git('checkout', '-q', 'other');
  git('checkout', '-q', 'main');
  git('merge', '-q', 'other');
  git('reset', '-q', '--soft', 'HEAD~1');
  git('stash', '-q');
  git('stash', 'pop', '-q');
  expect(await check()).toBe(0);
  expect(names()).toEqual(['a.js']);
});

test('a file removed only from git, and a file with unsaved changes', async () => {
  write('a.js', 'a');
  write('b.js', 'b');
  commit();
  agent('a.js', 'A');
  agent('b.js', 'B');
  files.unsaved.set(at('b.js'), 'B\ndraft');
  git('add', '-A');
  git('rm', '-q', '--cached', 'my app/a.js');
  git('commit', '-qm', 'c');
  expect(await check()).toBe(1);
  expect(await left('a.js')).toEqual([['A']]);
  expect(await left('b.js')).toEqual([['draft']]);
});

test('commits made before the first look do not count, and a shortened log is no problem', async () => {
  write('a.js', 'a');
  commit();
  await check();
  const log = path.join(repo, '.git', 'logs', 'HEAD');
  agent('a.js', 'A');
  commit();
  fs.writeFileSync(log, fs.readFileSync(log, 'utf8').split('\n').slice(1).join('\n'));
  fs.rmSync(path.join(store.dir, 'commits.json'));
  expect(await check()).toBe(0);

  commit('--allow-empty');
  await check();
  agent('a.js', 'AA');
  commit();
  fs.writeFileSync(log, fs.readFileSync(log, 'utf8').split('\n').slice(1).join('\n'));
  expect(await check()).toBe(1);
  expect(names()).toEqual([]);
});

test('works in a folder without git', async () => {
  const folder = temporaryFolder();
  await new CommitLog(store.dir, folder).read([path.join(folder, 'a.js')], async () => {
    throw new Error('nothing to report');
  });
});
