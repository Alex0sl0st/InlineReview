# Baseline from a Claude Code hook, only in enabled projects

A Claude Code hook saves a copy of the file right before an edit. The extension compares the current file with it and deletes the copy once all changes in the file are decided. The hook is connected in the `.claude/settings.local.json` of a single project, not globally, so that Claude is not affected where review is not enabled.

## Considered Options

- **Compare with git HEAD**: rejected, because accepted changes would stay highlighted until a commit.
- **Copy all project files and watch the disk**: sees changes by any program, but needs constant copies, limits, cleanup and rules for git. Rejected as too complex.
- **Redirect Claude's edits into a copy**: rejected, because Claude would read and test the old code.
- **A global hook in `~/.claude/settings.json`**: rejected, because it would run in all projects.

## Consequences

- This way does not see files changed or deleted through the terminal. ADR 0004 covers them.
- If the extension is not running, the hook saves nothing.
- A failure of the hook must not block Claude's edit.
