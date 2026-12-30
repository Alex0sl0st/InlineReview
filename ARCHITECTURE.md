# Architecture

> Synced with commit `568d608`, 2026-12-30. Update with `/project-map`.

## Overview

Inline Review is a local Cursor extension, built for one user on Windows. The source is public on GitHub, but the extension is not in the Marketplace, which does not accept the proposed API it needs; users build it from source by `docs/setup.md`. It shows the changes an Agent (Claude Code or Codex) made, with its edit tools or with terminal commands, directly inside the normal, editable file: added lines green, removed lines red, with Accept and Reject. A deleted file is shown as its old text. Terms such as Baseline, Pending File and Pending Hunk are defined in `GLOSSARY.md`.

Main idea: an Agent edits files on disk without waiting. Just before each Claude edit, a hook saves the old content (the Baseline). The extension compares the current file with that Baseline. Accept moves a change into the Baseline, Reject moves the Baseline back into the file, and once nothing differs the Baseline is deleted. For terminal commands and all Codex edits, where the hook does not work out in advance which files will change, the old content comes from a Working Copy of the project instead. The Baseline is never taken from git HEAD, because accepted changes must stop being highlighted before a commit. Git is only read to notice commits, which count as Accept, and to ignore changes that come from git switching commits.

There are two programs, bundled separately by esbuild from TypeScript: the extension, and a short-lived hook script that the Agents start with Node.js. They never talk directly; they share files in a storage folder.

## Parts

### Review rules (`src/core`)

Comparison, storage, decisions and editing of the Agents' hook settings. **Must not import `vscode`**: the hook script bundles part of this code, and the tests run without an editor. Access to project files is passed in through the `Files` interface.

- **Text and diff.** Files are compared by line, ignoring line endings and the BOM, but each line's own ending is kept so that writing back does not alter untouched lines. As a result, a change of line endings alone is never shown. Adjacent removed and added lines form one hunk. If a comparison exceeds its time limit, the whole file becomes one hunk.
- **Store.** One folder per project, outside the project itself. An entry is a metadata file plus the raw Baseline bytes; a new file has no Baseline content. The metadata file is written last, so a visible entry is always complete. Changes to entries take a lock, because the hook and the extension write at the same time.
- **Decisions** (`Reviewer`). All operations of one project, including reading the view, run in a single queue. Otherwise a refresh could delete an entry halfway through a decision.
  - Every decision re-reads the file and refuses if the hunk no longer matches what was shown. This protects against an Agent editing during a click.
  - Accept changes only the Baseline, Reject only the project file. Both raise the entry's `revision` if the file stays pending. It protects the Baseline from late hook calls and is also the "decided" number shown to the user.
  - An entry disappears by itself only when the file on disk equals the Baseline and there are no unsaved changes.
  - The last 20 decisions can be reverted. They live in memory only, so a window reload loses them. Reverting a Reject refuses if the file has changed since.
- **Settings.** Adds and removes our hooks in the settings text of each Agent while keeping everything else, and refuses invalid JSON. Both Agents use the same JSON structure, so an Agent is described only by its file, events and command format. Codex takes one command line and runs it through PowerShell, which would change a project path containing `$`. Its command therefore leaves the project path out, and the script reads it from `project.json` in the storage folder. Our hook is recognised by its script path ending in `local.inline-review/hook/hook.js`. Changing the extension id or that path would orphan the hooks in projects that are already enabled.
- **Working Copy** (`workspace.ts`). The state of the project's text files at the last check, kept in the storage folder. `shell-pre` updates it and saves the state as a run; `shell-post` updates it again and compares with that run. Each command has its own run, so parallel and denied commands do not mix. Only files whose size or time changed are read.
  - It never accepts anything. The user's own edits between commands are absorbed, so they are not shown.
  - Skipped: folders in the `inlineReview.ignoredFolders` setting, `.git`, links, notebooks, binary files, files over 1 MB, and `.env` and key files, so that secrets are not copied. Git-ignored files are included on purpose. Above 20,000 files there is no Working Copy.
  - When a file stops being pending, its content is saved as settled. A command still running compares with that; otherwise a Reject made meanwhile would come back as the Agent's change.
  - It is deleted by Disable, or after 30 days without opening the project. Pending Files stay in the second case.
- **Git** (`gitMoves.ts`, `commits.ts`). Both read git's log of HEAD. The first hides files that only moved with HEAD (checkout, pull, merge, rebase, reset), but keeps uncommitted work that git threw away visible, so Reject can bring it back. The second accepts what a commit contains. If git fails, everything is shown rather than hidden.

### Hook script (`src/hook`)

Claude Code runs it before and after each Edit or Write (`pre`, `post`) and each Bash or PowerShell command (`shell-pre`, `shell-post`, also after a failed command, since it may have changed files). The extension itself runs `sync` when a project opens, in a separate process so that the first copy does not freeze the editor. For edits, `pre` saves a candidate copy; `post` runs only after a successful edit and turns the candidate into a Pending File. Two steps are needed because the user can deny an edit; without confirmation, their own later typing would appear as pending. Codex uses only `shell-pre` and `shell-post`, for its patches as well as its commands: one patch can change many files, and comparing the Working Copy finds them all without reading the patch format.

- It must never affect the Agent: it prints nothing, always exits with 0, and reports errors only to `hook.log` in the storage folder.
- It does nothing unless the extension is running for that project. It checks the process id in `alive.json`. Only `sync` skips this check, and only `sync` may fail with an error, which the extension shows.
- `pre` saves a candidate even when the file is already pending, because the user may resolve the file before the edit lands.
- Parallel edits can be confirmed out of order. The earliest copy wins, but only while `revision` is 0, that is, before the user has decided anything.
- Skipped: files outside the project, files over 1 MB, notebooks, and anything that is not UTF-8 text.

### Project lifecycle (`src/project.ts`, `src/setup.ts`)

- **Setup** turns review on or off for one project by editing its `.claude/settings.local.json` and `.codex/hooks.json`. Both Agents are always connected together, because unused hooks do nothing. A project counts as enabled if either file has our hook; nothing else records it. We never edit global settings of the Agents, because they must be unaffected in other projects. The one thing that ends up there is the permission for our Codex hooks, which Codex saves itself; see "Codex permission". The files are kept out of git through the repository's private exclude file; if git already tracks one, the user is asked first.
  When an enabled project opens, missing or outdated hooks are written automatically, also after the project folder was moved. An Agent session that is already running may not pick them up.
- **Project** represents one enabled workspace folder. It writes `alive.json`, watches the storage folder and the folders of Pending Files, and rebuilds all views after a short delay. It watches whole folders and filters by path, because file names may contain glob characters, as in `[id].tsx`. It also starts `sync`, asks the user about commands that changed more than 100 files, and checks git's HEAD log every second. That check is by time, because the user may have excluded `.git` from the editor's file watchers.

### Codex permission (`src/codexPermission.ts`, `src/core/codexHooks.ts`)

Codex silently skips our hooks until the user allows them, and again after their command or the project path changes. If changes by Codex stop appearing, check this first.

- The extension asks the user once per project and window, and the menu has the same command. **Nothing is allowed without that click**, because hooks run outside the sandbox of Codex and this is its protection.
- It starts the program that comes with the Codex extension as a separate `codex app-server`, and sends the same requests as the settings page of Codex. Codex computes the hash and writes its own `config.toml`; we never edit that file. These requests are not a promised API, so a Codex update may break them. The user is then sent to the Codex settings.
- Only hooks with exactly the command we write are allowed. A changed command, other hooks and hooks the user has turned off are left alone.
- Codex compares the path of `hooks.json` with case. Cursor uses `c:\…`, but a chat continued after a window reload may use `C:\…`, so the permission is given for both.
- Codex shows project hooks only for a trusted folder. It marks the folder as trusted itself when a new chat starts in a mode that may edit files; opening an old chat is not enough. The extension watches `config.toml` for that moment. It never marks a folder as trusted, because that would turn on all Codex settings of the project, not only our hooks.
- Chats that are already open notice the permission only after a window reload.

### Interface (`src/extension.ts`, `src/editorView.ts`, `src/insetHtml.ts`, `src/pendingList.ts`, `src/editorFiles.ts`)

- **App** (`extension.ts`) connects everything: commands, projects, confirmations and moving between changes. After every command it refreshes the projects, so views never depend on file events alone.
  - After a revert it opens the file at the change that came back and shows a message. Repeated revert clicks within one second are ignored, so a double click cannot revert two decisions.
  - Rows of the list open files with the built-in `vscode.open`, not a command of our own. Cursor forgets the arguments of an extension's command whenever the list refreshes, and a click at that moment would fail.
  - A button on a row that has just disappeared passes `undefined`. That must do nothing; only a command without any argument means the active file.
- **Editor view** draws green lines as decorations and removed lines as insets: small web views placed between editor lines, which also hold the buttons.
  - Insets need the proposed API `editorInsets`, since no public API was found that draws lines missing from the file. The user must allow the extension in `~/.cursor/argv.json` and fully restart Cursor. A Cursor update may break this, so there is a fallback with CodeLens buttons, hover text and a diff tab.
  - Each inset is a full web view, so only hunks near the visible lines get one.
  - A bar above the first line shows the progress of the file with Accept All and Reject All. It is created before the other insets, because insets above the same line are drawn in creation order. It scrolls away with the text, since there is no API for a fixed bar, so the status bar repeats the counter.
  - A deleted file has no document, so a read-only one with its old text stands in for it. After the decision its tab closes, and a restored file opens instead.
  - Nothing is drawn while the open document differs from the compared text. This happens briefly after a change on disk; the document's change event triggers the next drawing.
  - Hide Changes turns off all drawing in the window except the file bar and decides nothing. The list and counters keep working, and rejecting a whole file asks first. Accept and Reject at the cursor do nothing while hidden, so the user never decides on something they cannot see, and a revert turns drawing back on. The state lives in memory only: a window reload always starts with changes shown.
  - Colours come from the `inlineReview.colors` settings and apply without a reload. They are inserted into the CSS of the insets, so any value that is not a plain colour is replaced by the default.
- **Editor files** implements `Files`. A document with unsaved changes is edited in the editor and left unsaved. Otherwise the file is written straight to disk, because saving through the editor could run a formatter and create new changes. Rejected new files go to the Recycle Bin.

### Tests (`test`)

Cover the review rules, setup and commits in real git repositories, and the hook run as a real process, including terminal commands. The Codex permission is tested against a stand-in for `codex app-server`, so a change in the real Codex is not noticed by the tests. The interface has no automated tests; use `docs/manual-checklist.md`. Only tests in `test` run, so that files agents create in the git-ignored `playground` do not count. Tests start through `test/run.mjs`, because Vitest breaks when the working folder has a lower-case drive letter, as in Cursor's terminal.

## How the parts work together

- **The storage folder is the contract** between the hook and the extension. It lives in the extension's Cursor global storage. Both programs use the same `Store` code, but the installed script is a copy made when the extension activates, so a format change must tolerate entries written by the previous version.
- **Paths are compared by a hash of the normalized path**, lower-cased on Windows, because the Agents and Cursor may write the same path differently. Never compare raw path strings.
- **Not visible by design:** changes made while the extension is not running, what a background command changes after it has started, and terminal changes or any Codex edits in files the Working Copy skips. A file the user saves while a command or a Codex edit runs is attributed to the Agent.
- **The user's own typing in a Pending File is highlighted too.** The Baseline does not know who made a change.
- **Errors:** the hook logs and stays silent. The interface shows a message and refreshes. Keep All and Undo All finish the remaining files and then list the failures.

### Claude edits a file

1. Claude Code runs the hook with `pre`, which stores the current content as a candidate.
2. Claude writes the file, then runs the hook with `post`, which makes the file pending.
3. The project watcher notices the new entry, compares, and updates the list, the counter and any open editor.

If the edit is denied, `post` never runs and the candidate is removed on a later activation, once it is a day old. If the hook fails, the edit still goes through but may not be highlighted.

### An Agent runs a terminal command, or Codex edits files

1. The hook runs `shell-pre`: it updates the Working Copy and saves the run.
2. The command or patch changes, creates or deletes files.
3. The hook runs `shell-post`: it compares, leaves out what git only moved, and makes the rest pending. If an entry already exists, the earliest Baseline wins, as with parallel edits, so a file edited during a long command appears once.
4. If more than 100 files changed, they are stored as a batch and the user is asked first. Without an answer the question returns when the project is next opened.

### A commit accepts changes

1. The project notices new lines in git's log of HEAD. Only ordinary, amended, first and conflict-resolving commits count. Who made the commit does not matter, by the user's choice, so a change that an Agent makes and commits at once may never be shown.
2. A file equal to its committed version is accepted whole. Otherwise the committed text becomes the Baseline, and the rest keeps waiting.
3. If the Baseline held uncommitted work of the user, only hunks that are in the commit are accepted. Otherwise that work would look like the Agent's change, and Reject would delete it.
4. One commit is one decision for reverting. The place already read is saved, so commits made while Cursor was closed count too, and a reverted commit is not accepted again.

### The user rejects one change

1. The button sends the hunk as it was shown to the project's `Reviewer`.
2. The file is read again. If the hunk no longer matches, nothing is written, the user sees a message and the view refreshes.
3. Otherwise the old lines are written back, and the decision is stored for reverting.
4. The refresh compares again. If the file on disk equals the Baseline, the entry is deleted.
