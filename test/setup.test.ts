import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { AGENTS, CLAUDE, CODEX } from '../src/core/settings';
import * as setup from '../src/setup';
import { temporaryFolder } from './helpers';

let project: string;
let target: { script: string; storeDir: string; projectDir: string };

beforeEach(() => {
  const folder = temporaryFolder();
  project = path.join(folder, 'project');
  const storeDir = path.join(folder, 'store');
  fs.mkdirSync(path.join(project, 'nested'), { recursive: true });
  fs.mkdirSync(storeDir);
  target = { script: path.join(folder, 'local.inline-review', 'hook', 'hook.js'), storeDir, projectDir: project };
});

const git = (...args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf8' });

test('enable stays out of git, also in a subfolder of a repository; disable cleans up', async () => {
  git('init', '-q');
  for (const dir of [project, path.join(project, 'nested')]) {
    await setup.enable({ ...target, projectDir: dir });
    expect(setup.isEnabled(dir)).toBe(true);
    for (const agent of AGENTS) expect(fs.existsSync(setup.settingsPath(agent, dir))).toBe(true);
    expect(git('status', '--porcelain', '-uall')).toBe('');
    setup.disable(dir, target.storeDir);
    expect(setup.isEnabled(dir)).toBe(false);
    for (const agent of AGENTS) expect(fs.existsSync(setup.settingsPath(agent, dir))).toBe(false);
  }
});

test('works without git and backs up existing settings', async () => {
  const original = '{ "model": "opus" }';
  fs.mkdirSync(path.join(project, '.claude'));
  fs.writeFileSync(setup.settingsPath(CLAUDE, project), original);
  await setup.enable(target);
  expect(fs.readFileSync(path.join(target.storeDir, 'settings.local.json.bak'), 'utf8')).toBe(original);
  setup.disable(project, target.storeDir);
  expect(JSON.parse(fs.readFileSync(setup.settingsPath(CLAUDE, project), 'utf8'))).toEqual({ model: 'opus' });
});

test('a broken settings file is left untouched', async () => {
  fs.mkdirSync(path.join(project, '.claude'));
  fs.writeFileSync(setup.settingsPath(CLAUDE, project), '{ broken');
  await expect(setup.enable(target)).rejects.toThrow('not valid JSON');
  expect(fs.readFileSync(setup.settingsPath(CLAUDE, project), 'utf8')).toBe('{ broken');
  expect(setup.isEnabled(project)).toBe(false);
});

test('a project enabled by an older version gets Codex too, once', async () => {
  await setup.enable(target);
  fs.rmSync(setup.settingsPath(CODEX, project));
  expect(setup.isEnabled(project)).toBe(true);
  expect(await setup.enable(target)).toEqual([CODEX]);
  expect(await setup.enable(target)).toEqual([]);
});

test('a broken file of one agent changes nothing for the other', async () => {
  fs.mkdirSync(path.join(project, '.codex'));
  fs.writeFileSync(setup.settingsPath(CODEX, project), '{ broken');
  await expect(setup.enable(target)).rejects.toThrow('.codex/hooks.json is not valid JSON');
  expect(setup.isEnabled(project)).toBe(false);
});

test('names files that the project shares through git, until they have our hooks', async () => {
  expect(await setup.sharedFiles(project)).toEqual([]);
  git('init', '-q');
  fs.mkdirSync(path.join(project, '.codex'));
  fs.writeFileSync(setup.settingsPath(CODEX, project), '{}');
  git('add', '.');
  expect(await setup.sharedFiles(project)).toEqual(['.codex/hooks.json']);
  await setup.enable(target);
  expect(await setup.sharedFiles(project)).toEqual([]);
});
