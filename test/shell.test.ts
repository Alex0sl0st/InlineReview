import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { build } from 'esbuild';
import { beforeAll, beforeEach, expect, test } from 'vitest';
import { Reviewer } from '../src/core/decisions';
import { withLock } from '../src/core/lock';
import { Store } from '../src/core/store';
import { removeOldWorkspaces, removeWorkspace, saveConfig } from '../src/core/workspace';
import { TestFiles, temporaryFolder } from './helpers';

const script = path.resolve('node_modules/.cache/inline-review-test/shell-hook.js');
const config = { ignoredFolders: ['node_modules', 'dist'], acceptOnCommit: false };
let projects: string;
let project: string;
let storeDir: string;
let store: Store;

beforeAll(async () => {
  await build({ entryPoints: ['src/hook/hook.ts'], outfile: script, bundle: true, platform: 'node' });
});

beforeEach(() => {
  const folder = temporaryFolder();
  project = path.join(folder, 'my project');
  projects = path.join(folder, 'projects');
  storeDir = path.join(projects, 'one');
  fs.mkdirSync(project);
  store = new Store(storeDir);
  saveConfig(storeDir, config);
  fs.writeFileSync(path.join(storeDir, 'alive.json'), JSON.stringify({ pid: process.pid }));
});

function hook(mode: string, id = '', file?: string) {
  return new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [script, mode, storeDir, project]);
    let output = '';
    child.stdout.on('data', (data) => (output += data));
    child.stderr.on('data', (data) => (output += data));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
    child.stdin.on('error', () => undefined);
    child.stdin.end(JSON.stringify({ tool_use_id: id, tool_input: file ? { file_path: at(file) } : { command: 'x' } }));
  });
}

async function run(mode: string, id: string, file?: string) {
  expect(await hook(mode, id, file)).toEqual({ code: 0, output: '' });
  expect(fs.existsSync(path.join(storeDir, 'hook.log'))).toBe(false);
}

let commands = 0;
/** What Claude Code does around one terminal command. */
async function command(action: () => unknown) {
  const id = `c${++commands}`;
  await run('shell-pre', id);
  await action();
  await run('shell-post', id);
}

const at = (name: string) => path.join(project, name);
const read = (name: string) => fs.readFileSync(at(name), 'utf8');
function write(name: string, text: string | Buffer) {
  fs.mkdirSync(path.dirname(at(name)), { recursive: true });
  fs.writeFileSync(at(name), text);
}
/** Pending Files with their Baselines. */
const pending = () =>
  Object.fromEntries(
    store.list().map((entry) => [
      path.relative(project, entry.path).split(path.sep).join('/'),
      entry.base === null ? null : entry.base.toString(),
    ]),
  );
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: project, stdio: 'pipe' });
const blobs = () => fs.readdirSync(path.join(storeDir, 'workspace', 'blobs')).length;

test('changed, new and deleted files become pending; untouched ones do not', async () => {
  write('a.js', 'a0');
  write('sub/b.js', 'b0');
  write('same.js', 's');
  await command(() => {
    write('a.js', 'a1');
    write('new.js', 'n');
    fs.rmSync(at('sub'), { recursive: true });
  });
  expect(pending()).toEqual({ 'a.js': 'a0', 'new.js': null, 'sub/b.js': 'b0' });
  expect(fs.readdirSync(path.join(storeDir, 'runs'))).toEqual([]);
});

test('hooks of Codex run without the project path', async () => {
  write('a.js', 'a0');
  fs.writeFileSync(path.join(storeDir, 'project.json'), JSON.stringify({ path: project }));
  const codex = (mode: string) =>
    execFileSync(process.execPath, [script, mode, storeDir], {
      input: JSON.stringify({ tool_use_id: 'exec-1', tool_name: 'apply_patch', tool_input: { command: '' } }),
    }).toString();
  expect(codex('shell-pre')).toBe('');
  write('a.js', 'a1');
  write('new.js', 'n');
  expect(codex('shell-post')).toBe('');
  expect(pending()).toEqual({ 'a.js': 'a0', 'new.js': null });
});

test('a rename is a deleted file and a new one', async () => {
  write('old.js', 'x');
  await command(() => fs.renameSync(at('old.js'), at('next.js')));
  expect(pending()).toEqual({ 'old.js': 'x', 'next.js': null });
});

test("the user's edits between commands are not shown", async () => {
  write('a.js', 'a0');
  await command(() => undefined);
  write('a.js', 'mine');
  await command(() => write('b.js', 'b'));
  expect(pending()).toEqual({ 'b.js': null });
  await command(() => write('a.js', 'claude'));
  expect(pending()['a.js']).toBe('mine');
});

test('a file keeps its earliest Baseline over several commands and edits', async () => {
  write('a.js', 'v0');
  await command(() => write('a.js', 'v1'));
  await command(() => write('a.js', 'v2'));
  await run('pre', 'e', 'a.js');
  write('a.js', 'v3');
  await run('post', 'e', 'a.js');
  expect(pending()).toEqual({ 'a.js': 'v0' });
});

test('an edit during a long command gives one entry with the earliest Baseline', async () => {
  write('a.js', 'v0');
  await command(async () => {
    write('a.js', 'v1');
    await run('pre', 'e', 'a.js');
    write('a.js', 'v2');
    await run('post', 'e', 'a.js');
    expect(pending()).toEqual({ 'a.js': 'v1' });
  });
  expect(pending()).toEqual({ 'a.js': 'v0' });
});

test('parallel commands', async () => {
  write('a.js', 'a0');
  write('b.js', 'b0');
  await Promise.all([run('shell-pre', 'x'), run('shell-pre', 'y')]);
  write('a.js', 'a1');
  write('b.js', 'b1');
  await Promise.all([run('shell-post', 'x'), run('shell-post', 'y')]);
  expect(pending()).toEqual({ 'a.js': 'a0', 'b.js': 'b0' });
});

test('a command that was not allowed leaves nothing pending', async () => {
  write('a.js', 'a0');
  await run('shell-pre', 'denied');
  write('a.js', 'mine');
  await command(() => undefined);
  expect(pending()).toEqual({});
});

test('decisions made while a command runs are not shown as its changes', async () => {
  const reviewer = new Reviewer(store, new TestFiles());
  for (const name of ['rejected.js', 'accepted.js', 'later.js']) write(name, 'v0');
  await command(() => ['rejected.js', 'accepted.js', 'later.js'].forEach((name) => write(name, 'v1')));
  await command(async () => {
    await reviewer.rejectFile(at('rejected.js'));
    await reviewer.acceptFile(at('accepted.js'));
    await reviewer.acceptFile(at('later.js'));
    write('later.js', 'v2');
  });
  expect(read('rejected.js')).toBe('v0');
  expect(pending()).toEqual({ 'later.js': 'v1' });
});

test('a change that goes away and comes back during a command stays pending', async () => {
  const reviewer = new Reviewer(store, new TestFiles());
  write('a.js', 'v0');
  await command(() => write('a.js', 'v1'));
  await command(async () => {
    write('a.js', 'v0'); // git stash
    expect(await reviewer.inspect(at('a.js'))).toBeUndefined();
    write('a.js', 'v1'); // git stash pop
  });
  expect(pending()).toEqual({ 'a.js': 'v0' });
});

test('skips service folders, secrets, binary, large and notebook files', async () => {
  const skipped = ['node_modules/x.js', 'sub/dist/x.js', '.env', '.env.local', 'server.key', 'cert.pem', 'n.ipynb'];
  for (const name of skipped) write(name, 'top secret');
  write('image.png', Buffer.from([1, 0, 2]));
  write('large.txt', 'x'.repeat(1024 * 1024 + 1));
  await command(() => {
    for (const name of skipped) write(name, 'changed');
    write('image.png', Buffer.from([1, 0, 3]));
    write('large.txt', 'y'.repeat(1024 * 1024 + 2));
    write('new.png', Buffer.from([0]));
  });
  expect(pending()).toEqual({});
  expect(blobs()).toBe(0);
});

test('git-ignored files are shown', async () => {
  git('init', '-q');
  write('.gitignore', 'playground/');
  write('playground/a.js', 'a0');
  await command(() => write('playground/a.js', 'a1'));
  expect(pending()).toEqual({ 'playground/a.js': 'a0' });
});

test('switching branches and pulling is hidden, also with CRLF files', async () => {
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'true');
  write('a.js', 'one\r\ntwo\r\n');
  write('gone.js', 'g\r\n');
  git('add', '.');
  git('commit', '-qm', '1');
  git('checkout', '-qb', 'other');
  write('a.js', 'other\r\n');
  write('b.js', 'b\r\n');
  fs.rmSync(at('gone.js'));
  git('add', '-A');
  git('commit', '-qm', '2');

  await command(() => git('checkout', '-q', 'main'));
  expect(pending()).toEqual({});
  await command(() => git('merge', '-q', 'other'));
  expect(pending()).toEqual({});
  await command(() => {
    git('checkout', '-q', 'HEAD~1');
    write('a.js', 'claude');
  });
  expect(pending()).toEqual({ 'a.js': 'other\r\n' });
});

test('uncommitted edits thrown away by git are shown', async () => {
  git('init', '-q');
  write('a.js', 'a0');
  write('b.js', 'b0');
  git('add', '.');
  git('commit', '-qm', '1');
  write('c.js', 'c0');
  git('add', '.');
  git('commit', '-qm', '2');
  write('a.js', 'work a');
  write('b.js', 'work b');
  await command(() => git('checkout', '-q', '--', 'a.js'));
  expect(pending()).toEqual({ 'a.js': 'work a' });
  await command(() => git('reset', '-q', '--hard', 'HEAD~1'));
  expect(pending()).toEqual({ 'a.js': 'work a', 'b.js': 'work b' });
});

test('changes committed by the same command are shown', async () => {
  git('init', '-q', '-b', 'main');
  write('a.js', 'a0');
  git('add', '.');
  git('commit', '-qm', '1');
  await command(() => {
    write('a.js', 'a1');
    git('commit', '-qam', '2');
  });
  expect(pending()).toEqual({ 'a.js': 'a0' });
  await command(() => {
    git('checkout', '-qb', 'feature');
    write('b.js', 'b');
    git('add', '.');
    git('commit', '-qm', '3');
  });
  expect(pending()).toEqual({ 'a.js': 'a0', 'b.js': null });
});

test('changes committed by the same command are not shown when a commit counts as Accept', async () => {
  saveConfig(storeDir, { ...config, acceptOnCommit: true });
  git('init', '-q', '-b', 'main');
  write('a.js', 'a0');
  write('b.js', 'b0');
  git('add', '.');
  git('commit', '-qm', '1');
  await command(() => {
    write('a.js', 'a1');
    write('new.js', 'n');
    git('add', '.');
    git('commit', '-qm', '2');
    write('b.js', 'b1');
  });
  expect(pending()).toEqual({ 'b.js': 'b0' });
});

test('more than 100 files wait for an answer', async () => {
  const many = () => {
    for (let i = 0; i < 101; i++) write(`f${i}.js`, String(Math.random()));
  };
  await command(many);
  expect(pending()).toEqual({});
  const [batch] = store.batches();
  expect(batch?.count).toBe(101);
  store.addBatch(batch!.id);
  expect(store.list()).toHaveLength(101);
  expect(store.batches()).toEqual([]);

  for (const entry of store.list()) store.remove(entry.path);
  await command(many);
  store.dropBatch(store.batches()[0]!.id);
  expect(store.list()).toEqual([]);
  expect(fs.readdirSync(store.batchesDir)).toEqual([]);
});

test('does nothing when the extension is not running, except for the first copy', async () => {
  write('a.js', 'a0');
  fs.rmSync(path.join(storeDir, 'alive.json'));
  await command(() => write('a.js', 'a1'));
  expect(pending()).toEqual({});
  expect(fs.existsSync(path.join(storeDir, 'workspace'))).toBe(false);
  await run('sync', '');
  expect(blobs()).toBe(1);
});

test('sync drops contents nobody needs and keeps those of a running command', async () => {
  write('a.js', 'a0');
  await run('sync', '');
  write('a.js', 'a1');
  await run('sync', '');
  expect(blobs()).toBe(1);
  await run('shell-pre', 'c');
  write('a.js', 'a2');
  await run('sync', '');
  expect(blobs()).toBe(2);
  await run('shell-post', 'c');
  expect(pending()).toEqual({ 'a.js': 'a1' });
});

test('a failed sync tells the extension why', async () => {
  fs.rmSync(project, { recursive: true });
  const { code, output } = await hook('sync');
  expect(code).toBe(1);
  expect(output).toContain('ENOENT');
});

test('a lock left by a crashed process is taken over', async () => {
  const ended = spawn(process.execPath, ['-e', '']);
  await new Promise((resolve) => ended.on('close', resolve));
  const lock = path.join(storeDir, 'test.lock');
  fs.writeFileSync(lock, String(ended.pid));
  expect(withLock(lock, 1000, () => 'done')).toBe('done');
  fs.writeFileSync(lock, String(process.pid));
  expect(() => withLock(lock, 50, () => 'done')).toThrow('busy');
});

test('the working copy is removed on Disable, and after 30 days without opening', async () => {
  write('a.js', 'a0');
  await command(() => write('a.js', 'a1'));
  const workspace = path.join(storeDir, 'workspace');
  const opened = path.join(storeDir, 'project.json');
  const day = 24 * 60 * 60 * 1000;
  const openedDaysAgo = (days: number) => {
    fs.writeFileSync(opened, '{}');
    fs.utimesSync(opened, new Date(), new Date(Date.now() - days * day));
    removeOldWorkspaces(projects, 30 * day);
  };
  openedDaysAgo(31);
  expect(fs.existsSync(workspace)).toBe(true); // Still open.
  fs.rmSync(path.join(storeDir, 'alive.json'));
  openedDaysAgo(29);
  expect(fs.existsSync(workspace)).toBe(true);
  openedDaysAgo(31);
  expect(fs.existsSync(workspace)).toBe(false);
  expect(pending()).toEqual({ 'a.js': 'a0' });

  await run('sync', '');
  removeWorkspace(storeDir);
  expect(fs.existsSync(workspace)).toBe(false);
});
