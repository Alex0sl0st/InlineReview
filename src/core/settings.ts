export interface HookTarget {
  /** Absolute path of the installed hook script. */
  script: string;
  storeDir: string;
  projectDir: string;
}

type Json = Record<string, unknown>;

const EVENTS = [
  ['PreToolUse', 'pre'],
  ['PostToolUse', 'post'],
] as const;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parse(text: string | undefined): Json {
  if (text === undefined || text.trim() === '') return {};
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('.claude/settings.local.json is not valid JSON. Fix it first; nothing was changed.');
  }
  if (!isObject(value) || (value.hooks !== undefined && !isObject(value.hooks))) {
    throw new Error('.claude/settings.local.json has an unexpected structure. Nothing was changed.');
  }
  return value;
}

function isOurs(hook: unknown): boolean {
  if (!isObject(hook) || !Array.isArray(hook.args)) return false;
  const script = String(hook.args[0]).replace(/\\/g, '/');
  return script.endsWith('/local.inline-review/hook/hook.js');
}

function withoutOurs(settings: Json): Json {
  if (!isObject(settings.hooks)) return settings;
  const hooks: Json = {};
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups)) {
      hooks[event] = groups;
      continue;
    }
    const kept = groups.flatMap((group) => {
      if (!isObject(group) || !Array.isArray(group.hooks) || !group.hooks.some(isOurs)) return [group];
      const others = group.hooks.filter((hook) => !isOurs(hook));
      return others.length > 0 ? [{ ...group, hooks: others }] : [];
    });
    if (kept.length > 0 || groups.length === 0) hooks[event] = kept;
  }
  const { hooks: _, ...rest } = settings;
  return Object.keys(hooks).length > 0 ? { ...rest, hooks } : rest;
}

function print(settings: Json) {
  return `${JSON.stringify(settings, null, 2)}\n`;
}

export function hasHook(text: string | undefined): boolean {
  const { hooks } = parse(text);
  if (!isObject(hooks)) return false;
  return Object.values(hooks).some(
    (groups) =>
      Array.isArray(groups) &&
      groups.some((group) => isObject(group) && Array.isArray(group.hooks) && group.hooks.some(isOurs)),
  );
}

export function addHook(text: string | undefined, target: HookTarget): string {
  const settings = withoutOurs(parse(text));
  const hooks: Json = isObject(settings.hooks) ? { ...settings.hooks } : {};
  for (const [event, mode] of EVENTS) {
    const groups = hooks[event] ?? [];
    if (!Array.isArray(groups)) {
      throw new Error(`"hooks.${event}" in .claude/settings.local.json is not a list. Nothing was changed.`);
    }
    const args = [target.script, mode, target.storeDir, target.projectDir];
    hooks[event] = [
      ...groups,
      { matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'node', args, timeout: 5 }] },
    ];
  }
  return print({ ...settings, hooks });
}

/** Returns undefined when nothing else is left in the file. */
export function removeHook(text: string | undefined): string | undefined {
  const settings = withoutOurs(parse(text));
  return Object.keys(settings).length > 0 ? print(settings) : undefined;
}
