import { expect, test } from 'vitest';
import { CLAUDE, CODEX, addHook, hasHook, isUpToDate, removeHook } from '../src/core/settings';

const target = {
  script: 'C:\\Users\\me\\globalStorage\\local.inline-review\\hook\\hook.js',
  storeDir: 'C:\\store dir',
  projectDir: 'C:\\my project',
};
const other = {
  permissions: { allow: ['Bash(npm test)'] },
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'node', args: ['mine.js'] }] }],
  },
};

test('adds the hooks to a missing file and removes the file content again', () => {
  const text = addHook(CLAUDE, undefined, target);
  const { hooks } = JSON.parse(text);
  expect(hooks.PreToolUse[0].matcher).toBe('Edit|Write');
  expect(hooks.PreToolUse[0].hooks[0].args).toEqual([target.script, 'pre', target.storeDir, target.projectDir]);
  expect(hooks.PostToolUse[0].hooks[0].args[1]).toBe('post');
  for (const [event, mode] of [
    ['PreToolUse', 'shell-pre'],
    ['PostToolUse', 'shell-post'],
    ['PostToolUseFailure', 'shell-post'],
  ] as const) {
    const group = hooks[event].at(-1);
    expect(group.matcher).toBe('Bash|PowerShell');
    expect(group.hooks[0].args[1]).toBe(mode);
  }
  expect(hasHook(CLAUDE, text)).toBe(true);
  expect(removeHook(CLAUDE, text)).toBeUndefined();
});

test('notices hooks of an older version, but not other formatting', () => {
  const text = addHook(CLAUDE, JSON.stringify(other), target);
  expect(isUpToDate(CLAUDE, JSON.stringify(JSON.parse(text), null, 8), target)).toBe(true);
  const old = JSON.parse(text);
  delete old.hooks.PostToolUseFailure;
  expect(isUpToDate(CLAUDE, JSON.stringify(old), target)).toBe(false);
  expect(addHook(CLAUDE, JSON.stringify(old), target)).toBe(text);
});

test('keeps all other settings, and enabling twice adds nothing', () => {
  const once = addHook(CLAUDE, JSON.stringify(other), target);
  expect(addHook(CLAUDE, once, target)).toBe(once);
  expect(JSON.parse(once)).toMatchObject({ permissions: other.permissions });
  expect(JSON.parse(removeHook(CLAUDE, once) ?? '')).toEqual(other);
});

test('refuses broken or unexpected files', () => {
  expect(() => addHook(CLAUDE, '{ broken', target)).toThrow('not valid JSON');
  expect(() => removeHook(CLAUDE, '[]')).toThrow('unexpected structure');
  expect(() => addHook(CLAUDE, '{"hooks":{"PreToolUse":{}}}', target)).toThrow('not a list');
});

test('a project without our hook is not enabled', () => {
  expect(hasHook(CLAUDE, undefined)).toBe(false);
  expect(hasHook(CLAUDE, JSON.stringify(other))).toBe(false);
});

test('Codex gets one command line, and hooks of others stay', () => {
  const mine = { description: 'x', hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'node "mine.js"' }] }] } };
  const text = addHook(CODEX, JSON.stringify(mine), target);
  const { hooks } = JSON.parse(text);
  expect(hooks.PreToolUse).toHaveLength(2);
  expect(hooks.PostToolUse[0].matcher).toBe('Bash|apply_patch');
  const { command, timeout } = hooks.PostToolUse[0].hooks[0];
  expect(timeout).toBe(30);
  if (process.platform === 'win32') {
    const script = 'C:/Users/me/globalStorage/local.inline-review/hook/hook.js';
    expect(command).toBe(`node "${script}" shell-post "C:/store dir"`);
  }
  expect(hasHook(CODEX, text)).toBe(true);
  expect(hasHook(CODEX, JSON.stringify(mine))).toBe(false);
  expect(isUpToDate(CODEX, text, target)).toBe(true);
  expect(isUpToDate(CODEX, text, { ...target, storeDir: 'C:\\other' })).toBe(false);
  expect(addHook(CODEX, text, target)).toBe(text);
  expect(JSON.parse(removeHook(CODEX, text) ?? '')).toEqual(mine);
  expect(() => addHook(CODEX, '{ broken', target)).toThrow('.codex/hooks.json is not valid JSON');
});
