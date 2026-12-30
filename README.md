# Inline Review

Review the changes made by **Claude Code** and **Codex** right inside your files in **Cursor**.

Claude Code and Codex write to your files straight away. Inline Review shows what they changed in the normal, editable file: added lines are green, removed lines are red, and each change has **Accept** and **Reject** buttons. You see every change in its full context, without opening a separate diff.

> **Status:** a personal project, tested only on Windows with Cursor. It is not in the extension marketplace, so you build it from source. That takes a few minutes.

## Features

- Accept or reject a single change, a whole file, or everything at once.
- Shows edits **and** changes made by terminal commands, including new and deleted files.
- A list of all files that wait for your decision, with a counter in the status bar.
- Undo a decision with **Revert Last Decision**.
- Hide all highlighting with one key when you want to read the code in peace.
- Committed changes are accepted automatically (you can turn this off).
- Works per project. Projects where you have not enabled it are not affected.
- Everything stays on your computer. The extension sends nothing anywhere.

## Requirements

| What | Notes |
|---|---|
| Windows | macOS and Linux are not tested |
| [Cursor](https://cursor.com) | Tested with 3.37. Plain VS Code is not tested |
| [Node.js](https://nodejs.org) LTS | Needed to build the extension **and** while you use it. Version 22.12+, 24 or 26+; tested with 24 |
| [Git](https://git-scm.com) | To download the project and to notice commits |
| Claude Code or Codex | The extension for Cursor, or Claude Code in the terminal. One of them is enough |

## Install

The short version. **Setting up a new computer, or want an AI agent to do it? Use the [full setup guide](docs/setup.md).**

1. Download and build, in PowerShell:

   ```powershell
   git clone https://github.com/Alex0sl0st/InlineReview.git
   cd InlineReview
   npm ci
   npm run package
   cursor --install-extension inline-review.vsix --force
   ```

2. In Cursor press `Ctrl+Shift+P`, run **Preferences: Configure Runtime Arguments**, and add this line inside the braces. Put a comma after the line before it.

   ```json
   "enable-proposed-api": ["local.inline-review"]
   ```

   Cursor needs this to draw removed lines between the lines of your file.

3. Close **all** Cursor windows and start Cursor again. Reloading the window is not enough.

## Turn it on in a project

Do this once for each project:

1. Open the project folder in Cursor.
2. Press `Ctrl+Shift+P` and run **Inline Review: Enable**.
3. **Claude Code:** start a new chat. That is all.
4. **Codex:** start a new chat. When Inline Review asks, choose **Allow Codex Hooks**, then run **Developer: Reload Window**.

Now ask the agent to change a file. The file appears in the **Inline Review** list in the left bar.

## Use

Click a file in the list to open it at its first change, then use the buttons or the keys:

| Key | What it does |
|---|---|
| `Alt+N` / `Alt+B` | Go to the next / previous change |
| `Alt+U` | Accept the change at the cursor |
| `Alt+I` | Reject the change at the cursor |
| `Alt+M` | Hide or show the highlighting |

- **Accept** keeps the new code and removes the highlighting.
- **Reject** puts the old code back. A new file goes to the Recycle Bin, a deleted file is restored.
- The buttons above the list are **Keep All**, **Undo All**, **Revert Last Decision** and **Hide Changes**.
- The `...` menu above the list has the settings, the shortcuts, **Allow Codex Hooks** and **Disable**.

The last 20 decisions can be reverted, until the window is reloaded.

### Settings

Open them with `...` → **Open Settings**.

| Setting | What it does |
|---|---|
| `inlineReview.acceptOnCommit` | Accept changes once they are committed. On by default |
| `inlineReview.ignoredFolders` | Folders in which changes by terminal commands are not shown, such as `node_modules` and `dist` |
| `inlineReview.colors.*` | Colors of the lines and buttons |

## Good to know

- Only changes made while Cursor is open with the project are recorded.
- If you type in a file that waits for review, your own lines are highlighted too. The same can happen to a file you save while a command of the agent is running.
- Not shown: files over 1 MB, binary files and notebooks. Changes made by terminal commands or by Codex are also not shown in ignored folders, `.env` files and key files, or in projects with more than 20,000 files.
- With `acceptOnCommit` on, a change that the agent makes and commits at once may never appear in the list.

Something does not work? See [Troubleshooting](docs/setup.md#troubleshooting).

## How it works

**Enable** adds hooks to the project's `.claude/settings.local.json` and `.codex/hooks.json`. The agent runs them before and after it changes files. They save the old content outside your project, and the extension compares it with the current file. Both files hold paths of your computer and are kept out of git, so do not copy them to another computer: run **Enable** there instead.

[ARCHITECTURE.md](ARCHITECTURE.md) explains the design in detail.

## Update, turn off, remove

See the [setup guide](docs/setup.md#update). To turn it off in one project, run **Inline Review: Disable**.

## Development

```powershell
npm ci
npm run check     # types
npm test
npm run package   # builds inline-review.vsix
```

After installing a new build, run **Developer: Reload Window**. The interface has no automated tests; [docs/manual-checklist.md](docs/manual-checklist.md) lists what to check by hand. Read [ARCHITECTURE.md](ARCHITECTURE.md) before changing the code.

## License

[MIT](LICENSE)
