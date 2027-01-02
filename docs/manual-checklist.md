# Manual checks in Cursor

Before you start: install `inline-review.vsix`, run `Developer: Reload Window`, open a test project.

## Basics

1. `Inline Review: Enable`. A message appears, and the project has the file `.claude/settings.local.json`.
2. Ask Claude to change two places in a file and to create a new file. Both files appear in the side list, the counter shows 2.
3. Open the changed file: added lines are green, removed lines red, each block has Accept and Reject.
4. Accept the first block: the highlighting disappears, the code stays.
5. Reject the second: the old code comes back, the file leaves the list.
6. Ask Claude to change the same file again: only the new changes are visible.
7. Reject the new file: a confirmation, then the file is in the Recycle Bin.
8. `Inline Review: Revert Last Decision`: the file comes back.
9. Keep All and Undo All for several files.
10. `Inline Review: Disable`: the entry disappears from `settings.local.json`.

## File bar

1. Open a file with several changes: above the first line there is `3 changes left`, `Accept All`, `Reject All`. After one decision, `1 decided · 2 left`.
2. The same count with the file name is at the bottom of Cursor. A click leads to the next change.
3. A change in the first line: the file bar is above the buttons of that change.
4. Hide the changes (`Alt+M`): the colors and the buttons next to the lines disappear, the bar stays. `Reject All` asks first.
5. A new file: a single set of buttons, in the bar.

## Codex

1. After `Enable` or an update of the extension: a message about Codex, the project has the file `.codex/hooks.json`, and git does not show it.
2. Start a new Codex chat in this project (opening an old one is not enough) and confirm that you trust the folder if it asks. The question `Allow Codex Hooks` appears. After the click and a window reload, changes show up from both new and old chats. `Allow Codex Hooks` in the `...` menu does the same.
3. Ask Codex to change a file, create a second one and delete a third. All three are in the list, like changes by Claude.
4. Ask Codex to change a file with a terminal command: the change is in the list too.
5. `Disable`: the entries disappear from both `.claude/settings.local.json` and `.codex/hooks.json`.

## Settings

1. In the `...` menu above the list, `Open Settings` and `Open Keyboard Shortcuts` open only our settings and keys.
2. Change `inlineReview.colors.addedLine`: the color in the open file changes at once, without a reload.
3. Enter something that is not a color, for example `abc`: the default stays, and the log has a warning.

## Commits

1. Commit one of two files in the list: it disappears, and `Accepted 1 committed file` is visible at the bottom for a few seconds. The other one stays.
2. `Revert Last Decision`: the file is in the list again and no longer disappears by itself.
3. Add only one of several changes in a file to a commit: the rest waits for a decision.
4. `git pull` or switching branches: the list does not change.
5. Commit while Cursor is closed: after the project is opened, the changes are accepted.
6. Turn off `inlineReview.acceptOnCommit`: a commit accepts nothing.

## Terminal commands

Before you start: a new Claude session, and the `Inline Review` log has the line `Working copy ... is ready`.

1. Ask Claude to change a file with a Bash command (for example `sed`), create a second one and delete a third. All three are in the list: changes, `new`, `deleted`.
2. Click the deleted file: its old content opens, all red, with `Deleted by agent` on top. Reject restores the file and opens it, also when the whole folder was deleted. Accept closes the tab.
3. Change and save another file yourself, then ask Claude to run any command: your own change is not highlighted.
4. Ask Claude to switch to another branch: nothing new in the list.
5. Ask Claude to create 101 files with a command: the question `Add to Review` or `Keep Without Review`.

## Special cases

- While an agent is changing files, click quickly on different rows of the list: files open at the first change, without the error `Actual command not found`.
- Scrolling a long file with many blocks: no noticeable flicker.
- Turn the mouse wheel over removed lines, their buttons and the file bar: the editor scrolls as over normal code. A block of more than 30 removed lines scrolls itself first. The same while a chat tab is active: the editor scrolls and the chat keeps the focus.
- Typing above a block: the red lines and buttons stay in place.
- The last lines of a file are deleted: the red lines are visible at the end.
- `Alt+N`, `Alt+B`, `Alt+M`, `Alt+U`, `Alt+I`, also with the Ukrainian keyboard layout.
- `Alt+U` accepts and `Alt+I` rejects the change at the cursor. If the cursor is not on a change, both only move to the next one. While changes are hidden, they do nothing.
- The eye (`Alt+M`): the colors and the buttons next to the lines disappear in all files, and the counter says `hidden`. Pressing it again brings everything back.
- While changes are hidden, Revert Last Decision shows them again.
- Reload the window with undecided changes: they come back.
- Deny an edit in Manual mode: the file does not appear in the list.
- A project without Enable: no new files.
