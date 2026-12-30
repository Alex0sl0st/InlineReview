# Inline Review

Review the changes made by **Claude Code** and **Codex** right inside your files in **Cursor**.

Both agents write to your files straight away. Inline Review shows what they changed in the normal, editable file: added lines are green, removed lines are red, and each change has **Accept** and **Reject** buttons.

> A personal project, tested only on Windows with Cursor. It is not in the extension marketplace, so you build it from source.

## Features

- Accept or reject a single change, a whole file, or everything at once, and revert your last decisions.
- Shows edits **and** changes made by terminal commands, including new and deleted files.
- Accepts changes automatically once you commit them (you can turn this off).
- Works only in projects where you enable it.
- Sends nothing anywhere: everything stays on your computer.

## Install

You need Windows, [Cursor](https://cursor.com), [Git](https://git-scm.com), [Node.js](https://nodejs.org) (22.12+, 24 or 26+), and Claude Code or Codex.

**New computer, or want an AI agent to do it? Use the [setup guide](docs/setup.md).** The short version:

1. Build and install, in PowerShell:

   ```powershell
   git clone https://github.com/Alex0sl0st/InlineReview.git
   cd InlineReview
   npm ci
   npm run package
   cursor --install-extension inline-review.vsix --force
   ```

2. In Cursor press `Ctrl+Shift+P`, run **Preferences: Configure Runtime Arguments**, and add this inside the braces. Without it Cursor cannot draw removed lines.

   ```json
   "enable-proposed-api": ["local.inline-review"]
   ```

3. Close **all** Cursor windows and start Cursor again.
4. In each project you want to review, press `Ctrl+Shift+P`, run **Inline Review: Enable**, and start a new chat.
5. For Codex, also choose **Allow Codex Hooks** when asked, then run **Developer: Reload Window**.

## Use

Changed files appear in the **Inline Review** list in the left bar. Click one to open it at its first change.

| Key | What it does |
|---|---|
| `Alt+N` / `Alt+B` | Go to the next / previous change |
| `Alt+U` | Accept the change at the cursor |
| `Alt+I` | Reject the change at the cursor |
| `Alt+M` | Hide or show the highlighting |

- **Accept** keeps the new code. **Reject** puts the old code back: a new file goes to the Recycle Bin, a deleted one is restored.
- Above the list are **Keep All**, **Undo All** and **Revert Last Decision**. The last 20 decisions can be reverted, until the window is reloaded.
- The `...` menu has the settings, the shortcuts and **Disable**. In the settings you can change the colors, the ignored folders, and whether a commit accepts changes.

## Good to know

- Only changes made while Cursor is open with the project are recorded.
- If you type in a file that waits for review, your own lines are highlighted too. The same can happen to a file you save while a command of the agent is running.
- Not shown: files over 1 MB, binary files and notebooks. Changes made by terminal commands or by Codex are also not shown in ignored folders (such as `node_modules`), `.env` and key files, or in projects with more than 20,000 files.
- A change that the agent makes and commits at once may never appear in the list.

Updating, removing and solving problems: see the [setup guide](docs/setup.md#update).

## Development

`npm run check` checks the types, `npm test` runs the tests. Read [ARCHITECTURE.md](ARCHITECTURE.md) before changing the code. The interface has no automated tests, so go through [docs/manual-checklist.md](docs/manual-checklist.md).

## License

[MIT](LICENSE)
