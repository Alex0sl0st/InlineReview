# Architecture

> Synced with commit `32059a4` plus the uncommitted Hide Changes work (version 0.2.0), 2026-12-30. Update with `/project-map`.

## Overview

Inline Review is a local Cursor extension, built for one user on Windows and not published. It shows the edits Claude Code made directly inside the normal, editable file: added lines green, removed lines red, with Accept and Reject. Terms such as Baseline, Pending File and Pending Hunk are defined in `GLOSSARY.md`.

Main idea: Claude edits files on disk without waiting. Just before each edit, a Claude Code hook saves the old content (the Baseline). The extension compares the current file with that Baseline. Accept moves a change into the Baseline, Reject moves the Baseline back into the file, and once nothing differs the Baseline is deleted. There is no history and no comparison with git, because accepted changes must stop being highlighted before a commit.

There are two programs, bundled separately by esbuild from TypeScript: the extension, and a short-lived hook script that Claude Code starts with Node.js. They never talk directly; they share files in a storage folder.

## Parts

### Review rules (`src/core`)

Comparison, storage, decisions and editing of Claude settings. **Must not import `vscode`**: the hook script bundles part of this code, and the tests run without an editor. Access to project files is passed in through the `Files` interface.

- **Text and diff.** Files are compared by line, ignoring line endings and the BOM, but each line's own ending is kept so that writing back does not alter untouched lines. As a result, a change of line endings alone is never shown. Adjacent removed and added lines form one hunk. If a comparison exceeds its time limit, the whole file becomes one hunk.
- **Store.** One folder per project, outside the project itself. An entry is a metadata file plus the raw Baseline bytes; a new file has no Baseline content. The metadata file is written last, so a visible entry is always complete. Changes to entries take a lock, because the hook and the extension write at the same time.
- **Decisions** (`Reviewer`). All operations of one project, including reading the view, run in a single queue. Otherwise a refresh could delete an entry halfway through a decision.
  - Every decision re-reads the file and refuses if the hunk no longer matches what was shown. This protects against Claude editing during a click.
  - Accept changes only the Baseline. Reject changes the project file and also raises the entry's `revision`.
  - An entry disappears by itself only when the file on disk equals the Baseline and there are no unsaved changes.
  - The last 20 decisions can be reverted. They live in memory only, so a window reload loses them. Reverting a Reject refuses if the file has changed since.
- **Settings.** Adds and removes our hook in Claude's settings text while keeping everything else, and refuses invalid JSON. Our hook is recognised by its script path ending in `local.inline-review/hook/hook.js`. Changing the extension id or that path would orphan the hooks in projects that are already enabled.

### Hook script (`src/hook`)

Claude Code runs it before (`pre`) and after (`post`) each Edit or Write. `pre` saves a candidate copy; `post` runs only after a successful edit and turns the candidate into a Pending File. Two steps are needed because the user can deny an edit; without confirmation, their own later typing would appear as pending.

- It must never affect Claude: it prints nothing, always exits with 0, and reports errors only to `hook.log` in the storage folder.
- It does nothing unless the extension is running for that project. It checks the process id in `alive.json`.
- `pre` saves a candidate even when the file is already pending, because the user may resolve the file before the edit lands.
- Parallel edits can be confirmed out of order. The earliest copy wins, but only while `revision` is 0, that is, before the user has decided anything.
- Skipped: files outside the project, files over 1 MB, notebooks, and anything that is not UTF-8 text.

### Project lifecycle (`src/project.ts`, `src/setup.ts`)

- **Setup** turns review on or off for one project by editing its `.claude/settings.local.json`. That file is the only record of whether a project is enabled. Global Claude settings are never touched, because Claude must be unaffected in other projects. The file is kept out of git through the repository's private exclude file, so nothing the project shares changes.
- **Project** represents one enabled workspace folder. It writes `alive.json`, watches the storage folder and the folders of Pending Files, and rebuilds all views after a short delay. It watches whole folders and filters by path, because file names may contain glob characters, as in `[id].tsx`.

### Interface (`src/extension.ts`, `src/editorView.ts`, `src/insetHtml.ts`, `src/pendingList.ts`, `src/editorFiles.ts`)

- **App** (`extension.ts`) connects everything: commands, projects, confirmations and moving between changes. After every command it refreshes the projects, so views never depend on file events alone.
  - After a revert it opens the file at the change that came back and shows a message. Repeated revert clicks within one second are ignored, so a double click cannot revert two decisions.
- **Editor view** draws green lines as decorations and removed lines as insets: small web views placed between editor lines, which also hold the buttons.
  - Insets need the proposed API `editorInsets`, since no public API was found that draws lines missing from the file. The user must allow the extension in `~/.cursor/argv.json` and fully restart Cursor. A Cursor update may break this, so there is a fallback with CodeLens buttons, hover text and a diff tab.
  - Each inset is a full web view, so only hunks near the visible lines get one.
  - Nothing is drawn while the open document differs from the compared text. This happens briefly after a change on disk; the document's change event triggers the next drawing.
  - Hide Changes turns off all drawing in the window and decides nothing. The list and counter keep working. Accept and Reject at the cursor do nothing while hidden, so the user never decides on something they cannot see, and a revert turns drawing back on. The state lives in memory only: a window reload always starts with changes shown.
- **Editor files** implements `Files`. A document with unsaved changes is edited in the editor and left unsaved. Otherwise the file is written straight to disk, because saving through the editor could run a formatter and create new changes. Rejected new files go to the Recycle Bin.

### Tests (`test`)

Cover the review rules, setup in real git repositories, and the hook run as a real process. The interface has no automated tests; use `docs/manual-checklist.md`. Tests start through `test/run.mjs`, because Vitest breaks when the working folder has a lower-case drive letter, as in Cursor's terminal.

## How the parts work together

- **The storage folder is the contract** between the hook and the extension. It lives in the extension's Cursor global storage. Both programs use the same `Store` code, but the installed script is a copy made when the extension activates, so a format change must tolerate entries written by the previous version.
- **Paths are compared by a hash of the normalized path**, lower-cased on Windows, because Claude and Cursor may write the same path differently. Never compare raw path strings.
- **Not visible by design:** changes and deletions made by shell commands, and edits made while the extension is not running. Watching the whole project was rejected as too complex.
- **The user's own typing in a Pending File is highlighted too.** The Baseline does not know who made a change.
- **Errors:** the hook logs and stays silent. The interface shows a message and refreshes. Keep All and Undo All finish the remaining files and then list the failures.

### Claude edits a file

1. Claude Code runs the hook with `pre`, which stores the current content as a candidate.
2. Claude writes the file, then runs the hook with `post`, which makes the file pending.
3. The project watcher notices the new entry, compares, and updates the list, the counter and any open editor.

If the edit is denied, `post` never runs and the candidate is removed on a later activation, once it is a day old. If the hook fails, the edit still goes through but may not be highlighted.

### The user rejects one change

1. The button sends the hunk as it was shown to the project's `Reviewer`.
2. The file is read again. If the hunk no longer matches, nothing is written, the user sees a message and the view refreshes.
3. Otherwise the old lines are written back, and the decision is stored for reverting.
4. The refresh compares again. If the file on disk equals the Baseline, the entry is deleted.
