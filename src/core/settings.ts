export interface HookTarget {
  /** Absolute path of the installed hook script. */
  script: string;
  storeDir: string;
  projectDir: string;
}

type Json = Record<string, unknown>;

/** A coding agent whose hooks we use. Both keep them in the same JSON structure. */
export interface Agent {
  name: string;
  /** Where the hooks of one project are, relative to the project. */
  file: string;
  events: readonly (readonly [event: string, mode: string, matcher: string, timeout: number])[];
  command(args: string[]): Json;
}

const EDIT_SECONDS = 5;
const SHELL_SECONDS = 30;

export const CLAUDE: Agent = {
  name: 'Claude',
  file: '.claude/settings.local.json',
  events: [
    ['PreToolUse', 'pre', 'Edit|Write', EDIT_SECONDS],
    ['PostToolUse', 'post', 'Edit|Write', EDIT_SECONDS],
    ['PreToolUse', 'shell-pre', 'Bash|PowerShell', SHELL_SECONDS],
    ['PostToolUse', 'shell-post', 'Bash|PowerShell', SHELL_SECONDS],
    // A command that failed may still have changed files.
    ['PostToolUseFailure', 'shell-post', 'Bash|PowerShell', SHELL_SECONDS],
  ],
  command: (args) => ({ command: 'node', args }),
};

/**
 * One patch of Codex can change many files, so its edits are found like the changes of a command:
 * by comparing the project before and after. PostToolUse also runs after a failed command.
 */
export const CODEX: Agent = {
  name: 'Codex',
  file: '.codex/hooks.json',
  events: [
    ['PreToolUse', 'shell-pre', 'Bash|apply_patch', SHELL_SECONDS],
    ['PostToolUse', 'shell-post', 'Bash|apply_patch', SHELL_SECONDS],
  ],
  // Codex takes one command line and passes it to a shell, which would change a project path such as "my $app".
  // So the path is left out, and the script reads it from the storage folder.
  command: ([script = '', mode = '', storeDir = '']) => ({
    command: `node ${quote(script)} ${mode} ${quote(storeDir)}`,
  }),
};

export const AGENTS = [CLAUDE, CODEX];

function quote(text: string) {
  if (process.platform !== 'win32') return `'${text.replace(/'/g, `'\\''`)}'`;
  return `"${text.replace(/\\/g, '/')}"`;
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parse(agent: Agent, text: string | undefined): Json {
  if (text === undefined || text.trim() === '') return {};
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`${agent.file} is not valid JSON. Fix it first; nothing was changed.`);
  }
  if (!isObject(value) || (value.hooks !== undefined && !isObject(value.hooks))) {
    throw new Error(`${agent.file} has an unexpected structure. Nothing was changed.`);
  }
  return value;
}

function isOurs(hook: unknown): boolean {
  if (!isObject(hook)) return false;
  const script = Array.isArray(hook.args) ? hook.args[0] : /^node (["'])(.*?)\1/.exec(String(hook.command))?.[2];
  return String(script).replace(/\\/g, '/').endsWith('/local.inline-review/hook/hook.js');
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

export function hasHook(agent: Agent, text: string | undefined): boolean {
  const { hooks } = parse(agent, text);
  if (!isObject(hooks)) return false;
  return Object.values(hooks).some(
    (groups) =>
      Array.isArray(groups) &&
      groups.some((group) => isObject(group) && Array.isArray(group.hooks) && group.hooks.some(isOurs)),
  );
}

export function addHook(agent: Agent, text: string | undefined, target: HookTarget): string {
  const settings = withoutOurs(parse(agent, text));
  const hooks: Json = isObject(settings.hooks) ? { ...settings.hooks } : {};
  for (const [event, mode, matcher, timeout] of agent.events) {
    const groups = hooks[event] ?? [];
    if (!Array.isArray(groups)) {
      throw new Error(`"hooks.${event}" in ${agent.file} is not a list. Nothing was changed.`);
    }
    const args = [target.script, mode, target.storeDir, target.projectDir];
    hooks[event] = [...groups, { matcher, hooks: [{ type: 'command', ...agent.command(args), timeout }] }];
  }
  return print({ ...settings, hooks });
}

/** False when the file still has the hooks of an older version. Formatting does not matter. */
export function isUpToDate(agent: Agent, text: string | undefined, target: HookTarget): boolean {
  return print(parse(agent, text)) === addHook(agent, text, target);
}

/** Returns undefined when nothing else is left in the file. */
export function removeHook(agent: Agent, text: string | undefined): string | undefined {
  const settings = withoutOurs(parse(agent, text));
  return Object.keys(settings).length > 0 ? print(settings) : undefined;
}
