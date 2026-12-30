# Working copy for changes made through the terminal

A terminal command does not say in advance which files it will change, so a single file cannot be copied before it. For such commands the extension keeps a **Working Copy** outside the project: the hook compares the size and modification time of the files with it before and after the command, and passes the old version of the changed files on for review. Edit tools keep the copy of a single file from ADR 0003: it is more precise and does not depend on walking through the project. Both ways write to one list, in which each file has a single, earliest **Baseline**.

This partly changes ADR 0003, where a copy of the whole project was rejected: it is now needed only for terminal commands, and nothing watches the disk all the time.

## Considered Options

- **Compare through git**: rejected, because it does not see projects without git or files in `.gitignore`.
- **Only the working copy, without a copy before Edit**: rejected, because it would not see the files it skips (`.env`, `node_modules`) and would separate Claude's edits from the user's less well.
- **`bashEditDiff` in Claude Code**: rejected, because it is a beta with a limit on the number of files and without files in `.gitignore`.
- **A rule telling Claude not to change files through the terminal**: rejected by the user; besides, nothing guarantees that it would be followed.

## Consequences

- The text files of the project are duplicated on disk. The copy is removed by Disable, or when the project has not been opened for 30 days.
- Files with passwords and keys are not copied, so changes to them through the terminal are not visible.
- A file the user saved while a command was running counts as changed by Claude.
- What a background command changes after it has started is not visible.
- Git moving to another commit (switching branches, pull) is not shown, but uncommitted edits lost in the process are.
