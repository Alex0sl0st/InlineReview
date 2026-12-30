import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from 'vitest';
import { type CodexProgram, allowCodexHooks, codexState } from '../src/core/codexHooks';
import { CODEX } from '../src/core/settings';
import { temporaryFolder } from './helpers';

const target = {
  script: 'C:\\global\\local.inline-review\\hook\\hook.js',
  storeDir: 'C:\\store',
  projectDir: 'c:\\my project',
};
const command = (mode: string) => CODEX.command([target.script, mode, target.storeDir]).command;

/** A stand-in that answers like `codex app-server` and keeps permissions in a file. */
const SERVER = `
const fs = require('node:fs');
const file = process.argv[2];
const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const state = read();
  if (state.silent) process.exit(1);
  let result = {};
  if (method === 'hooks/list') {
    result = { data: params.cwds.map((cwd) => ({ cwd, hooks: state.hooks.map((hook) => {
      const key = cwd + ':' + hook.name;
      const known = state.trusted[key];
      const trustStatus = known === undefined ? 'untrusted' : known === hook.hash ? 'trusted' : 'modified';
      return { key, command: hook.command, enabled: hook.enabled ?? true, currentHash: hook.hash, trustStatus };
    }) })) };
  } else if (method === 'config/batchWrite') {
    for (const { keyPath, value } of params.edits) {
      const key = JSON.parse(keyPath.slice('hooks.state.'.length, -'.trusted_hash'.length));
      state.trusted[key] = value;
    }
    fs.writeFileSync(file, JSON.stringify(state));
  }
  console.log(JSON.stringify({ method: 'some/event', params: {} }));
  console.log(JSON.stringify({ id, result }));
});`;

function codex(hooks: object[], more: object = {}) {
  const folder = temporaryFolder();
  const script = path.join(folder, 'server.cjs');
  const file = path.join(folder, 'state.json');
  fs.writeFileSync(script, SERVER);
  fs.writeFileSync(file, JSON.stringify({ hooks, trusted: {}, ...more }));
  const program: CodexProgram = [process.execPath, script, file];
  return { program, trusted: () => JSON.parse(fs.readFileSync(file, 'utf8')).trusted };
}

const ours = [
  { name: 'pre', command: command('shell-pre'), hash: 'h1' },
  { name: 'post', command: command('shell-post'), hash: 'h2' },
];

test('allows our hooks for both spellings of the drive letter', async () => {
  const { program, trusted } = codex(ours);
  expect(await codexState(program, target)).toBe('blocked');
  expect(trusted()).toEqual({}); // Asking about the state allows nothing.
  expect(await allowCodexHooks(program, target)).toBe('allowed');
  expect(trusted()).toEqual({
    'c:\\my project:pre': 'h1',
    'c:\\my project:post': 'h2',
    'C:\\my project:pre': 'h1',
    'C:\\my project:post': 'h2',
  });
  expect(await codexState(program, target)).toBe('allowed');
});

test('completes a permission given for one spelling and renews an outdated one', async () => {
  const { program } = codex(ours, { trusted: { 'c:\\my project:pre': 'h1', 'c:\\my project:post': 'old' } });
  expect(await codexState(program, target)).toBe('blocked');
  expect(await allowCodexHooks(program, target)).toBe('allowed');
});

test("never allows other hooks, changed ones or ones the user turned off", async () => {
  const { program, trusted } = codex([
    { name: 'mine', command: 'echo hi', hash: 'x' },
    { name: 'changed', command: `${command('shell-pre')}; echo bad`, hash: 'y' },
    { ...ours[0], enabled: false },
    ours[1]!,
  ]);
  expect(await allowCodexHooks(program, target)).toBe('allowed');
  expect(Object.keys(trusted())).toEqual(['c:\\my project:post', 'C:\\my project:post']);
});

test('reports a folder that Codex does not trust, and a Codex that does not work', async () => {
  expect(await allowCodexHooks(codex([]).program, target)).toBe('hidden');
  await expect(codexState(codex([], { silent: true }).program, target)).rejects.toThrow('Codex stopped');
  await expect(codexState([path.join(temporaryFolder(), 'none.exe')], target)).rejects.toThrow();
});
