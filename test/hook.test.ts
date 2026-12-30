import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { build } from 'esbuild';
import { beforeAll, beforeEach, expect, test } from 'vitest';
import { Store } from '../src/core/store';
import { temporaryFolder } from './helpers';

const script = path.resolve('node_modules/.cache/inline-review-test/hook.js');
let project: string;
let storeDir: string;
let store: Store;
let file: string;

beforeAll(async () => {
  await build({ entryPoints: ['src/hook/hook.ts'], outfile: script, bundle: true, platform: 'node' });
});

beforeEach(() => {
  const folder = temporaryFolder();
  project = path.join(folder, 'my project');
  storeDir = path.join(folder, 'store');
  fs.mkdirSync(project);
  store = new Store(storeDir);
  file = path.join(project, 'app.js');
  setAlive(process.pid);
});

function setAlive(pid: number) {
  fs.writeFileSync(path.join(storeDir, 'alive.json'), JSON.stringify({ pid }));
}

function runRaw(mode: string, input: string) {
  return new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [script, mode, storeDir, project]);
    let output = '';
    child.stdout.on('data', (data) => (output += data));
    child.stderr.on('data', (data) => (output += data));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
    child.stdin.on('error', () => undefined); // The script may exit without reading.
    child.stdin.end(input);
  });
}

async function run(mode: string, id: string, target = file) {
  const result = await runRaw(mode, JSON.stringify({ tool_use_id: id, tool_input: { file_path: target } }));
  expect(result).toEqual({ code: 0, output: '' });
}

test('an edit makes the file pending with its old content', async () => {
  fs.writeFileSync(file, 'old');
  await run('pre', 't1');
  expect(store.list()).toEqual([]);
  fs.writeFileSync(file, 'new');
  await run('post', 't1');
  expect(store.get(file)?.base?.toString()).toBe('old');
  fs.writeFileSync(file, 'newer');
  await run('pre', 't2');
  await run('post', 't2');
  expect(store.get(file)?.base?.toString()).toBe('old');
  expect(fs.readdirSync(path.join(storeDir, 'candidates'))).toEqual([]);
});

test('a new file has no Baseline content', async () => {
  await run('pre', 't1');
  fs.writeFileSync(file, 'new');
  await run('post', 't1');
  expect(store.get(file)?.base).toBeNull();
});

test('a denied edit leaves nothing pending', async () => {
  fs.writeFileSync(file, 'old');
  await run('pre', 't1');
  expect(store.list()).toEqual([]);
});

test('parallel edits keep the earliest copy, whatever order they are confirmed in', async () => {
  fs.writeFileSync(file, 'v0');
  await run('pre', 'a');
  fs.writeFileSync(file, 'v1');
  await run('pre', 'b');
  fs.writeFileSync(file, 'v2');
  await Promise.all([run('post', 'b'), run('post', 'a')]);
  expect(store.get(file)?.base?.toString()).toBe('v0');
});

test('does nothing when the extension is not running', async () => {
  fs.writeFileSync(file, 'old');
  const ended = spawn(process.execPath, ['-e', '']);
  await new Promise((resolve) => ended.on('close', resolve));
  setAlive(ended.pid ?? 0);
  await run('pre', 't1');
  fs.rmSync(path.join(storeDir, 'alive.json'));
  await run('pre', 't2');
  expect(fs.readdirSync(path.join(storeDir, 'candidates'))).toEqual([]);
});

test('skips files outside the project, binary, large and notebook files', async () => {
  const outside = path.join(project, '..', 'outside.js');
  const binary = path.join(project, 'image.png');
  const large = path.join(project, 'large.txt');
  const notebook = path.join(project, 'n.ipynb');
  fs.writeFileSync(outside, 'x');
  fs.writeFileSync(binary, Buffer.from([1, 0, 2]));
  fs.writeFileSync(large, 'x'.repeat(1024 * 1024 + 1));
  fs.writeFileSync(notebook, '{}');
  await Promise.all([outside, binary, large, notebook].map((target, i) => run('pre', `t${i}`, target)));
  expect(fs.readdirSync(path.join(storeDir, 'candidates'))).toEqual([]);
});

test('broken input is logged and never blocks Claude', async () => {
  expect(await runRaw('pre', 'not json')).toEqual({ code: 0, output: '' });
  expect(fs.readFileSync(path.join(storeDir, 'hook.log'), 'utf8')).toContain('SyntaxError');
});
