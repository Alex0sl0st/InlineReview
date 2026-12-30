import { expect, test } from 'vitest';
import { addHook, hasHook, isUpToDate, removeHook } from '../src/core/settings';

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
  const text = addHook(undefined, target);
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
  expect(hasHook(text)).toBe(true);
  expect(removeHook(text)).toBeUndefined();
});

test('notices hooks of an older version, but not other formatting', () => {
  const text = addHook(JSON.stringify(other), target);
  expect(isUpToDate(JSON.stringify(JSON.parse(text), null, 8), target)).toBe(true);
  const old = JSON.parse(text);
  delete old.hooks.PostToolUseFailure;
  expect(isUpToDate(JSON.stringify(old), target)).toBe(false);
  expect(addHook(JSON.stringify(old), target)).toBe(text);
});

test('keeps all other settings, and enabling twice adds nothing', () => {
  const once = addHook(JSON.stringify(other), target);
  expect(addHook(once, target)).toBe(once);
  expect(JSON.parse(once)).toMatchObject({ permissions: other.permissions });
  expect(JSON.parse(removeHook(once) ?? '')).toEqual(other);
});

test('refuses broken or unexpected files', () => {
  expect(() => addHook('{ broken', target)).toThrow('not valid JSON');
  expect(() => removeHook('[]')).toThrow('unexpected structure');
  expect(() => addHook('{"hooks":{"PreToolUse":{}}}', target)).toThrow('not a list');
});

test('a project without our hook is not enabled', () => {
  expect(hasHook(undefined)).toBe(false);
  expect(hasHook(JSON.stringify(other))).toBe(false);
});
