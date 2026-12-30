# Inline Review

**Status**: ready

> Before building: check that the status is "ready" and that the plan still matches the code. If something differs, tell the user before you start.
> Once it is built, move this file to the `done/` folder next to it.

## What we are building

A local Cursor extension (Windows, id `local.inline-review`) for one user. It shows the edits Claude Code made directly inside the normal, editable project file: added lines green, removed lines red, with Accept/Reject, the way Cursor shows edits from its own agent. Nothing is built yet. Terms are defined in `GLOSSARY.md`; reasons for the two main decisions are in `docs/adr/`.

Features:

- Claude writes to disk without waiting; the user reviews afterwards.
- Accept/Reject on each Pending Hunk and on each Pending File.
- Keep All runs at once. Undo All asks for confirmation. Both can be reverted with a separate command.
- After Accept, the next Claude edit shows only what is new. Undecided hunks stay until decided, also after a Cursor restart. A git commit accepts what it contains, see 3.10.
- Side list of Pending Files with a counter. Files are never opened automatically.
- Keyboard shortcuts for moving between hunks.
- A new file is shown fully green; Reject deletes it after confirmation.
- Button labels are in English.

Not in the first version: publishing, telling Claude about a Reject, anything for Codex. Changes made by terminal commands were added in 0.3.0, see 3.9, and Codex in 0.7.0, see 3.11.

## Level 1: Foundation

### 1.1 Overall shape

- **Decision**: One extension written from scratch, plus a small hook script that Claude Code runs.
- **Why**: The review rules are the hard part and no existing extension has them.
- **Rejected**: Forking Hunkly (MIT, git-based, much to remove); a background service plus thin extension (two programs, not needed). Hunkly may be read as an example of `editorInsets`.

### 1.2 Language and build

- **Decision**: TypeScript, bundled with `esbuild`. Line comparison uses the `diff` npm package.
- **Why**: The extension rewrites user files, so early type checks matter.
- **Rejected**: Plain JavaScript, which has no type checks.

### 1.3 Source of the Baseline

- **Decision**: A Claude Code hook copies a file just before Claude edits it, unless a copy already exists. The extension compares the current file with that copy. The copy is deleted once every hunk in the file is decided.
- **Why**: Copies exist only for files awaiting a decision.
- **Rejected**: Git HEAD (accepted changes would stay highlighted until a commit); copying and watching the whole project (too complex); sending Claude's edits to a copy (Claude would read and test old code).
- **Details**: Copies are plain files outside the project folder. Terminal commands are handled separately, see 3.9. Own Edits in a Pending File are highlighted too; in other files they are not. Switching branches while a file is pending may add extra hunks. The script runs on Node.js, already installed. If it fails, Claude's edit must still go through, even if that edit is then not highlighted.

### 1.4 Connecting to Claude Code

- **Decision**: Commands `Inline Review: Enable` and `Inline Review: Disable` add or remove the hook in the project's own `.claude/settings.local.json`.
- **Why**: Claude must not be affected in projects where review is not enabled.
- **Rejected**: A global hook in `~/.claude/settings.json`, which would run in every project.
- **Details**: The extension keeps `settings.local.json` out of git. If the extension is not running for the project, the script exits at once and saves nothing (startup measured at about 40 ms). Edits by Claude in a terminal in the same project are shown too.

### 1.5 Showing removed lines

- **Decision**: Use the proposed API `editorInsets`. A prototype of this is the first build step.
- **Why**: No public API was found that draws lines which are not in the file.
- **Rejected**: Temporarily inserting removed lines into the file (autosave could write them to disk); a separate diff tab as the main view.
- **Details**: The API is present in Cursor 3.36.17, but drawing is not yet proven. The user has already added `"enable-proposed-api": ["local.inline-review"]` to `~/.cursor/argv.json`; a full Cursor restart is needed. Fallback: removed code on hover and in a separate diff.

### 1.6 Tests

- **Decision**: Automated tests for the rules (compare, Accept, Reject, storage). Appearance is checked by hand in Cursor with sample files and a checklist.
- **Rejected**: Automated tests inside the editor: slower, and the standard tool targets VS Code, not Cursor.

### 1.7 Installation

- **Decision**: Package as `.vsix` and install into Cursor by command. Use development mode only while building.

### 1.8 Codex

- **Decision**: Second step, after Claude Code works.
- **Details**: Codex documents hooks for file edits, but whether its editor extension runs them is not confirmed and must be tested.

### 1.9 Source control

- **Decision**: Local git repository, no remote. Commit only when the user asks.

## Level 2: Parts and connections

### 2.1 Parts

- **Decision**:

| Part | Responsibility | Uses the editor API |
|---|---|---|
| Hook script | Copies a file before Claude edits it, confirms the edit afterwards | no |
| Store | Knows Pending Files, reads and writes their Baselines | no |
| Diff | Turns Baseline + current text into Pending Hunks | no |
| Decisions | Accept, Reject, Keep All, Undo All, revert last decision | no (file access is passed in) |
| Editor view | Green lines, red lines, hunk buttons | yes |
| Pending list | Side list, badge, status bar counter | yes |
| Project setup | Enable, Disable, liveness file | yes |

- **Why**: Rules can be tested without an editor, and only Editor view changes if `editorInsets` fails.

### 2.2 How the hook script and the extension communicate

- **Decision**: Through files in the extension's storage folder. The extension watches that folder.
- **Why**: The copies are files anyway and survive restarts.
- **Rejected**: A local server: needs a port and protection, and messages are lost after a crash.

### 2.3 Two hook calls per edit

- **Decision**: `PreToolUse` saves a candidate copy. `PostToolUse`, which runs only after success, turns it into a Pending File.
- **Why**: If the user denies the permission request, no edit happened, and the user's later Own Edits must not appear as pending.
- **Details**: Costs about 40 ms more per edit.

### 2.4 Data

- **Decision**: One storage folder per Enabled Project, under the extension's `globalStorageUri`:

```
hook/hook.js                        script copied here on activation, so its path survives updates
projects/<projectKey>/
  project.json                      project path
  alive.json                        process id of the running extension host
  candidates/<toolUseId>.json|.base copy made before an edit that is not confirmed yet
  pending/<fileKey>.json|.base      Pending File and its Baseline
```

- **Details**: `projectKey` and `fileKey` are the first 16 hex characters of SHA-256 of the normalized absolute path (lower case on Windows). `.json` holds `path`, `existed` (false for a new file), `capturedAt`, `revision`. `.base` holds the raw Baseline bytes and is absent when `existed` is false. A record is written to a temporary name and renamed; `.base` goes first, so a visible `.json` is always complete.

### 2.5 Projects and windows

- **Decision**: A project is one workspace folder. In a multi-folder workspace each folder is enabled separately. Files outside the project folder are ignored.

### 2.6 Reverting decisions

- **Decision**: Keep the last 20 decisions in memory until the window closes. Keep All and Undo All count as one decision each.
- **Rejected**: Keeping them on disk, which needs cleanup again.

## Level 3: Inside the parts

### 3.1 Hook script

- **Decision**: One dependency-free Node.js file. Arguments: `pre` or `post`, the project storage folder, the project path. Event data comes as JSON on stdin.
- **Details**:
  - Both modes exit at once if `alive.json` is missing or its process is not running.
  - `shell-pre`, `shell-post` and `sync` are described in 3.9.
  - `pre`: skip paths outside the project, files over 1 MB, files containing NUL bytes or invalid UTF-8, and `.ipynb`. Otherwise always save a candidate, even if the file is already pending, because the user may resolve it before the edit lands.
  - `post`: if the file is not pending, promote the candidate; if it is, drop the candidate. With parallel edits of one file, an earlier `capturedAt` replaces the Baseline while `revision` is 0.
  - Always exit 0 and print nothing, so Claude is neither blocked nor given extra text. Errors go to `hook.log` in the project storage folder, capped at 100 KB.

### 3.2 Project setup

- **Decision**: Enable adds one group to `hooks.PreToolUse` and one to `hooks.PostToolUse` in `.claude/settings.local.json`, matcher `Edit|Write`, type `command`, `command: "node"`, script path and arguments in `args` (no shell), `timeout: 5` seconds.
- **Details**:
  - Keep all other settings. If the JSON is invalid, change nothing and show an error. Save a backup in the extension storage first. Enabling twice adds nothing.
  - Check that `node` can be started; otherwise stop with a message.
  - In a git repository, add `.claude/settings.local.json` to `.git/info/exclude` if it is not ignored. If git already tracks it, warn before changing it.
  - Requires a trusted workspace. After Enable, tell the user to start a new Claude session if edits do not appear: running sessions normally pick up hook changes, but this is not guaranteed.
  - Disable removes only our groups. If files are pending, offer "Keep All and disable" or cancel.
  - On activation in an Enabled Project: refresh `hook.js`, write `alive.json`, delete candidates older than 24 hours. On deactivation: delete `alive.json`.
  - Run Disable in each project before uninstalling. A leftover entry is harmless, because the script finds no live extension.

### 3.3 Diff

- **Decision**: Compare by line with `diffArrays`. Each run of adjacent removed and added lines is one Pending Hunk: `baseStart`, `baseLines`, `currentStart`, `currentLines`.
- **Details**: Line endings and a UTF-8 BOM are ignored when comparing and preserved when writing. A trailing newline counts as a last empty line. Time limit 1 second; beyond it, the whole file is one hunk.

### 3.4 Pending File life cycle

- **Details**:
  - Compare the open document if there is one, otherwise the file on disk. Recompute 150 ms after a change.
  - Remove an entry automatically only when the file on disk equals the Baseline and the editor has no unsaved changes.
  - Watch only Pending Files and the storage folder. Refresh when the window gains focus, in case an event was missed.
  - If a Pending File disappears from disk, show it as missing: Accept drops the entry, Reject writes the Baseline back. A missing new file is simply dropped. A renamed file is treated as missing.

### 3.5 Decisions

- **Decision**: Accept changes only the Baseline. Reject changes only the project file.
- **Details**:
  - Before acting, re-read the file and check that the hunk still matches what is shown. If not, refresh and ask the user to try again. Decisions on one file run one at a time.
  - Reject when the document has no unsaved changes: write to disk directly, so format on save does not run. With unsaved changes: edit the document and leave it unsaved.
  - Rejecting a new file asks for confirmation and moves it to the Recycle Bin.
  - Undo All asks for confirmation with the number of files. If some files fail, finish the rest and list the failures.
  - Reverting an Accept restores the previous Baseline. Reverting a Reject restores the file only if it has not changed since; otherwise refuse and explain.

### 3.6 Editor view

- **Decision**: Added lines get a green whole-line background. Above each hunk, one inset shows the removed lines in red and a small bar with `Accept` and `Reject`. A hunk without removed lines gets only the bar.
- **Details**:
  - `createWebviewTextEditorInset(editor, line, height)` places the inset after zero-based `line`; `-1` should place it above the first line. The prototype must confirm this.
  - Removed text is escaped and shown in the editor's font, without syntax colours in the first version. Inset HTML uses a strict content policy with a nonce.
  - Insets do not move with the text, so recreate those whose position or content changed and reuse the rest.
  - Each inset is a separate web view, so create them only for hunks near the visible area. Show at most 30 removed lines, then scroll inside the inset.
  - Fallback without `editorInsets`: buttons as CodeLens, removed text on hover, and an `Open Diff` command.

  - A bar above the first line of every Pending File shows `2 decided · 3 left` with `Accept All` and `Reject All` for that file; `New file` or `Deleted by agent` with `Accept` and `Reject` otherwise. It scrolls with the text, because Cursor has no API for a fixed one, so the status bar repeats the counter for the active file. A new file has no other buttons. "Decided" is the `revision` of the Baseline.
  - A deleted file opens as a read-only document with its old text, all red. Once decided, its tab closes; a restored file opens in its place.

  - Colours come from the settings `inlineReview.colors.*` and apply at once: line backgrounds, and one main colour per button from which its background, border and text are made. A value that is not a colour is ignored, because it goes into CSS. Shortcuts stay in Cursor's own list, since an extension cannot read them from its own file; `Open Keyboard Shortcuts` opens that list filtered.

### 3.7 Pending list and commands

- **Details**:
  - Own icon in the activity bar with a badge. Each row shows file name, folder and number of hunks; clicking opens the file at its first hunk. Row buttons: Accept File, Reject File. Title buttons: Keep All, Undo All, Revert Last Decision.
  - Accept File and Reject File also appear in the editor title of a Pending File. The status bar shows the counter.
  - Shortcuts, active only in a Pending File: `Alt+N` next hunk, `Alt+B` previous, `Alt+M` hide or show changes, `Alt+U` accept and `Alt+I` reject the change at the cursor. `Alt+J` and `Alt+K` were dropped because Cursor and the Claude Code extension already use them. Against accidental presses, Accept and Reject only move to the next change when the cursor is not on one, and do nothing while changes are hidden. After the last hunk, next goes to the next Pending File. `Ctrl+Alt` and `Alt+Shift` are avoided: they type characters or switch the layout on a Ukrainian keyboard setup.
  - Hide Changes (eye icon in the editor title and above the list) removes all drawing except the file bar in every file of the window, to read the plain current code. Nothing is decided. While hidden, the list and counter keep working and the counter says `hidden`; Accept and Reject at the cursor do nothing; Reject All asks for confirmation; Revert Last Decision turns drawing back on. A restart always starts with changes shown.

### 3.8 Build order

1. Prototype: `editorInsets` in Cursor with a sample file. Check drawing, buttons, first line, scrolling and typing. If it fails, use the fallback in 3.6 and tell the user.
2. Diff, Store and Decisions with automated tests.
3. Hook script with tests that run it as a real process, including parallel edits, a denied edit and a dead extension.
4. Project setup, then Editor view and Pending list.
5. Package, install, and go through the manual checklist with a real Claude edit.
6. Codex, see 3.11.

### 3.9 Terminal commands

- **Decision**: One Working Copy of the project's text files, compared before and after each `Bash` or `PowerShell` command. `Edit` and `Write` keep their own hooks. Reasons are in ADR 0004.
- **Details**:
  - Hooks: `PreToolUse` runs `shell-pre`; `PostToolUse` and `PostToolUseFailure` run `shell-post`. Timeout 30 seconds. Hooks of an older version are replaced when the project is opened.
  - Storage, next to `pending/`: `config.json` (ignored folders), `workspace/index.json` (size, time and content hash per file), `workspace/blobs/<hash>`, `runs/<toolUseId>.json` (the state before one command), `batches/` (large changes waiting for an answer), `settled/` (files decided on recently).
  - `shell-pre` updates the Working Copy, reading only files whose size or time changed, and saves the run. `shell-post` updates it again and compares it with the run. Each command has its own run, so parallel and denied commands do not mix.
  - One entry per file: an existing Pending File keeps its Baseline unless the new one is earlier and nothing has been decided.
  - When a file stops being pending, its content goes to `settled/`. A command still running compares with that, so a Reject made meanwhile is not shown as Claude's change.
  - Skipped: folders from the `inlineReview.ignoredFolders` setting, `.git`, `.claude/worktrees`, links, `.env*` and key files, `.ipynb`, binary files, files over 1 MB. A project with more than 20,000 files gets a warning and no Working Copy.
  - Git: if HEAD moved by checkout, pull, merge, rebase or reset, files that matched the old commit before and match the new commit after are hidden. Files committed by the same command are shown. If git fails, everything is shown.
  - More than 100 changed files: the user is asked first.
  - `sync` runs in a separate process when the project is opened. It also deletes unused contents and runs older than 24 hours.
  - Disable deletes everything except Baselines. The Working Copy is also deleted after 30 days without opening the project.

### 3.10 Accept on commit

- **Decision**: Changes that go into a commit are accepted, whoever made the commit, also one made while Cursor was closed. The setting `inlineReview.acceptOnCommit` is on by default.
- **Why**: The user commits after reviewing, so files that keep waiting afterwards are noise.
- **Rejected**: Leaving out commits made by Claude. It would be safer, but the user preferred one simple rule. A change that Claude makes and commits in the same command is therefore never shown.
- **Details**:
  - New lines in git's log of HEAD (`logs/HEAD`) that start with `commit` count: ordinary, amended, first and conflict-resolving commits. Pull, automatic merge, rebase, cherry-pick, reset and branch switches do not.
  - The log is checked every second and on each refresh. `commits.json` keeps the place already read. When a project is first opened, older commits are skipped.
  - If the file equals the committed one, it is accepted whole. Otherwise the committed text becomes the Baseline. If the Baseline held uncommitted work of the user, only hunks that the commit contains are accepted, so that this work never turns into a pending change.
  - One commit is one decision for Revert Last Decision. A reverted commit is not accepted again.

### 3.11 Codex

- **Decision**: Enable connects Claude Code and Codex together. The hooks of Codex go to the project's `.codex/hooks.json`, with the same care as those of Claude: other content stays, the file is kept out of git, and the user is asked first if git already tracks it.
- **Why**: The hooks do nothing when Codex is not used, so a choice would only add a step.
- **Details**, checked with Codex 0.180.0-alpha.5.1 on Windows:
  - `PreToolUse` and `PostToolUse` run for shell commands (`Bash`) and edits (`apply_patch`), also after a failed command. The editor panel uses `codex app-server`, which runs them too.
  - Both use `shell-pre` and `shell-post`. One patch can change several files, and the Working Copy finds them all without reading the patch format. So edits of Codex in files the Working Copy skips, such as `.env`, are not shown.
  - Codex runs the command through PowerShell, which would change a project path containing `$`. The command therefore has only the script, the mode and the storage folder; the script reads the project path from `project.json`.
  - Codex silently skips hooks until the user allows them, and again after the command changes, for example when the project folder is renamed. Since 0.8.0 the extension asks the user (`Allow Codex Hooks`) and passes the answer to Codex through `codex app-server`, with the same requests as the settings page of Codex. This is a protection of Codex, so nothing is allowed without the click, and only hooks with exactly our command are. Codex shows the hooks only after the user has trusted the folder; that is left to Codex.
  - Codex compares the path of `hooks.json` with case. Cursor uses `c:\…`, but a chat continued after a window reload uses `C:\…` and would skip the hooks, so the permission is given for both.
  - A project enabled by an older version is connected to Codex when it is opened.

## Walkthrough

**Normal.** The user asks Claude to change `app.js` in an Enabled Project open in Cursor. Claude Code runs the script (`pre`), which saves the old `app.js` as a candidate. Claude writes the file. The script (`post`) turns the candidate into a Pending File. The extension notices it, compares, raises the counter and, if `app.js` is open, draws the hunks. The user accepts one hunk: its new lines enter the Baseline and it disappears. The user rejects the other: the old lines are written back. The file now equals the Baseline, so the copy is deleted. Claude's next edit starts from a new copy and shows only new changes.

**With failures.** The user denies the edit: `post` never runs, nothing is shown, and the candidate is deleted later. Claude changes the file again while the user clicks Reject: the check in 3.5 finds a mismatch, nothing is written, and the view refreshes. Cursor closes with hunks undecided: they are on disk and return on the next start. Claude edits a different file while Cursor is closed: that edit is not shown, as agreed in 1.4. The script crashes: Claude's edit goes through, the reason is in `hook.log`, and the edit is not highlighted.

## Open questions

- Does `editorInsets` draw correctly in Cursor? Answered by build step 1.

## Decided by the agent

The user delegated levels 2 and 3 in full.

- 1.2 `esbuild` and `diff`
- 1.3 Node.js for the script; a script failure does not block Claude
- 1.5 Prototype first
- All of level 2 (2.1-2.6)
- All of level 3 (3.1-3.8)
