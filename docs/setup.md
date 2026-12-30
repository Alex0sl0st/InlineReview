# Setup guide

From a new Windows computer to a working Inline Review. To let an AI agent do it, send it this:

> Set up Inline Review on this computer by following https://github.com/Alex0sl0st/InlineReview/blob/main/docs/setup.md. Do the steps marked **Agent** yourself, and tell me what to click for the steps marked **User**.

## 1. Install the programs (Agent)

You need Node.js (22.12+, 24 or 26+), Git and Cursor. Install what is missing, then open a new terminal:

```powershell
winget install --id OpenJS.NodeJS.LTS
winget install --id Git.Git
winget install --id Anysphere.Cursor
```

Keep Node.js installed: the extension also needs it while you work.

**User:** install the Claude Code or Codex extension in Cursor (or both) and sign in.

## 2. Build and install (Agent)

```powershell
git clone https://github.com/Alex0sl0st/InlineReview.git
cd InlineReview
npm ci
npm run package
cursor --install-extension inline-review.vsix --force
```

Warnings about `allow-scripts` and `url.parse()` are harmless.

## 3. Allow the drawing of removed lines (Agent)

Add this to `%USERPROFILE%\.cursor\argv.json`, inside the outer braces. The file has comments; keep them.

```json
"enable-proposed-api": ["local.inline-review"]
```

If `enable-proposed-api` is already there, add the name to its list.

## 4. Restart Cursor (User)

Close **all** Cursor windows and start it again. **Developer: Reload Window** is not enough. If the agent runs inside Cursor, this stops it: continue from step 5 afterwards.

## 5. Turn it on in a project (User)

Once for each project:

1. Open the project folder in Cursor and trust it if asked.
2. `Ctrl+Shift+P` → **Inline Review: Enable**.
3. Start a **new** Claude Code chat.

**Enable** creates `.claude/settings.local.json` and `.codex/hooks.json` with paths of this computer. Do not write them by hand or copy them from another computer.

## 6. Allow the hooks in Codex (User)

Only if you use Codex, once for each project:

1. Start a **new** Codex chat in a mode in which it may edit files. An old chat or read-only mode is not enough.
2. Choose **Allow Codex Hooks** in the message that appears, or in the `...` menu above the Inline Review list.
3. `Ctrl+Shift+P` → **Developer: Reload Window**.

An agent must not do this for the user by editing `~/.codex/config.toml`: hooks run commands on the computer, so the user decides.

## 7. Try it (User)

Ask each agent you use, in a new chat, to change a line in any file. The file appears in the **Inline Review** list. Opened, it shows the old line in red, the new one in green, and the Accept and Reject buttons.

## Update

```powershell
git pull
npm ci
npm run package
cursor --install-extension inline-review.vsix --force
```

Then run **Developer: Reload Window**.

## Move or rename a project folder

Decide on all waiting changes first: after the move they are no longer in the list. The hooks correct their paths when you open the folder again, but Codex needs step 6 once more. Old Claude Code chats may not show up, because they are tied to the old path.

## Turn off or remove

- **In one project:** run **Inline Review: Disable**.
- **Completely:** run **Disable** in every project first, otherwise the hooks stay there. Then run `cursor --uninstall-extension local.inline-review` and remove the name from `argv.json`. The saved old content of your files is in `%APPDATA%\Cursor\User\globalStorage\local.inline-review`; delete that folder too.

## Troubleshooting

| Problem | What to do |
|---|---|
| `npm` says that running scripts is disabled | Use `npm.cmd` instead of `npm` |
| `cursor` is not recognized | `Ctrl+Shift+P` → **Extensions: Install from VSIX...** → `inline-review.vsix` |
| "Node.js was not found" | Install Node.js, then restart Cursor completely |
| "cannot draw removed lines in this version of Cursor" | Check step 3, then restart Cursor completely |
| No changes from Claude Code | Start a new chat |
| No changes from Codex | Repeat step 6. This is also needed after the folder was moved or the hooks changed |
| One file is missing from the list | See [Good to know](../README.md#good-to-know) |
| The list has files, but nothing is highlighted | Press `Alt+M` in the file |

For anything else, look at **View** → **Output** → **Inline Review**, and at `hook.log` in the project's folder under `%APPDATA%\Cursor\User\globalStorage\local.inline-review\projects`.

Tested with Windows 11, Cursor 3.37.9, Node.js 24.18, Claude Code extension 2.1.358 and Codex extension 26.1218.
