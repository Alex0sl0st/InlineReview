# Setup guide

Everything needed to go from a new Windows computer to a working Inline Review. You can follow it yourself or give it to an AI agent.

## For an AI agent

Give the agent this message:

> Set up Inline Review on this computer by following https://github.com/Alex0sl0st/InlineReview/blob/main/docs/setup.md. Do the steps marked **Agent** yourself, and tell me exactly what to click for the steps marked **User**.

Rules for the agent:

- Follow the steps in order and run the check at the end of each step before you go on. If a check fails, look in [Troubleshooting](#troubleshooting) first.
- Steps marked **User** need clicks in Cursor or a decision of the user. Ask for one at a time and wait for the answer.
- Ask before you install a program, and before you change `argv.json`.
- Never write the hooks into `.claude/settings.local.json` or `.codex/hooks.json` by hand and never copy these files from another computer. They hold paths of one computer; **Enable** creates them.
- Never edit `~/.codex/config.toml` to allow the hooks. Only the user may allow them, with the button in step 6.
- Step 4 closes Cursor. If you run inside Cursor, tell the user first which step to continue from.

## 1. Install the programs (Agent)

Check what is already there, in PowerShell:

```powershell
node --version     # must be 22.12+, 24 or 26+ (not 23 or 25)
git --version
cursor --version
```

Install what is missing:

```powershell
winget install --id OpenJS.NodeJS.LTS
winget install --id Git.Git
winget install --id Anysphere.Cursor
```

Or download them from [nodejs.org](https://nodejs.org), [git-scm.com](https://git-scm.com) and [cursor.com](https://cursor.com). Node.js must stay installed: the hooks run with it.

Then the user installs at least one agent in Cursor (**Extensions**, `Ctrl+Shift+X`) and signs in:

- **Claude Code** by Anthropic
- **Codex** by OpenAI

**Check:** open a *new* terminal, so that it sees the new programs. All three commands print a version.

## 2. Download, build and install (Agent)

In the folder where you keep your projects:

```powershell
git clone https://github.com/Alex0sl0st/InlineReview.git
cd InlineReview
npm ci
npm run check
npm test
npm run package
cursor --install-extension inline-review.vsix --force
```

The repository is public, so no GitHub sign-in is needed to download it. Warnings about `allow-scripts` or `url.parse()` are harmless.

**Check:**

```powershell
cursor --list-extensions --show-versions | Select-String inline-review
```

It prints `local.inline-review@` and the version from `package.json`.

## 3. Allow the drawing of removed lines (Agent, after the user agrees)

Cursor draws lines that are not in the file only for extensions listed in its start settings. The file is `%USERPROFILE%\.cursor\argv.json`. In Cursor it opens with `Ctrl+Shift+P` → **Preferences: Configure Runtime Arguments**.

Add this line inside the outer braces and keep everything else, including the comments:

```json
"enable-proposed-api": ["local.inline-review"]
```

- The line before it must end with a comma.
- If `enable-proposed-api` is already there, add `"local.inline-review"` to its list instead of adding a second line.

Example of the result:

```jsonc
{
  "enable-crash-reporter": true,
  "crash-reporter-id": "keep-your-own-value",
  "enable-proposed-api": ["local.inline-review"]
}
```

**Check:** the file has exactly one `enable-proposed-api`, and there is a comma between all lines.

## 4. Restart Cursor (User)

Close **all** Cursor windows and start Cursor again. **Developer: Reload Window** is not enough here, because Cursor reads this file only when it starts.

**Check:** the left bar has the **Inline Review** icon.

## 5. Turn it on in a project (User)

Once for each project you want to review:

1. Open the project **folder** in Cursor. If Cursor asks, trust the folder: the extension does not run in Restricted Mode.
2. `Ctrl+Shift+P` → **Inline Review: Enable**.
3. If a message says that git tracks one of the settings files, choose **Add Anyway** only if you accept that the change shows up in git.
4. Start a **new** Claude Code chat. A chat that was already open may not notice the hooks.

**Check (Agent):** in the project folder, both commands print `True`.

```powershell
Select-String -Quiet inline-review .claude\settings.local.json
Select-String -Quiet inline-review .codex\hooks.json
```

Both files are created even if you use only one agent. The unused one does nothing.

## 6. Allow the hooks in Codex (User)

Skip this step if you do not use Codex. Codex ignores hooks until you allow them, once for each project.

1. Start a **new** Codex chat in the project, in a mode in which it may edit files. Opening an old chat is not enough, and in read-only mode the question does not appear.
2. After a few seconds Inline Review asks for permission. Choose **Allow Codex Hooks**.
   - Missed the message? Use `...` above the Inline Review list → **Allow Codex Hooks**.
3. `Ctrl+Shift+P` → **Developer: Reload Window**, so that open chats notice it.

**Check:** choose `...` → **Allow Codex Hooks** again. The message says that Codex may run the hooks.

## 7. Try it (User)

Send this to a new chat of each agent you use:

> Create the file inline-review-test.txt with three lines of text using your edit tool. Then add a fourth line to it with a terminal command.

**Check:**

- The file is in the **Inline Review** list, marked `new`.
- Opened, it is green, with a bar above the first line that has the Accept and Reject buttons.
- **Reject** asks first and then moves the file to the Recycle Bin.

To see red lines as well, ask the agent to change a line in a file that already exists.

Setup is complete. [README](../README.md#use) explains the keys and buttons.

## Update

In the `InlineReview` folder:

```powershell
git pull
npm ci
npm run package
cursor --install-extension inline-review.vsix --force
```

Then run **Developer: Reload Window**. Your settings, projects and waiting changes stay. If an update changes the Codex hooks, Inline Review asks for the permission again.

## Move or rename a project folder

1. Decide on all waiting changes first. After the move they are no longer in the list; the files themselves stay as they are.
2. Close Cursor, move or rename the folder, and open it again.
3. The hooks correct their paths by themselves. For Codex, repeat step 6.

Chats of Claude Code are tied to the old path, so they may not show up in the moved project.

## Turn off or remove

**In one project:** `Ctrl+Shift+P` → **Inline Review: Disable**. It removes the hooks and leaves your other agent settings alone.

**Completely:**

1. Run **Disable** in every project where it is on. Do this first, otherwise the hooks stay in those projects.
2. `cursor --uninstall-extension local.inline-review`
3. Remove `"local.inline-review"` from `argv.json` (step 3).
4. Optional: delete the folder `%APPDATA%\Cursor\User\globalStorage\local.inline-review`. It holds the saved old content of your files.

## Troubleshooting

| Problem | What to do |
|---|---|
| `npm` says that running scripts is disabled | Use `npm.cmd` instead of `npm`, for example `npm.cmd ci` |
| `cursor` is not recognized | Open a new terminal. If that does not help: `Ctrl+Shift+P` → **Extensions: Install from VSIX...** and choose `inline-review.vsix` |
| `node` is not recognized, or **Enable** says that Node.js was not found | Install Node.js, then close all Cursor windows and start Cursor again |
| No red lines, or the message "cannot draw removed lines in this version of Cursor" | Check step 3, then restart Cursor completely (step 4) |
| No changes from Claude Code | Start a new chat. Check that the project is enabled (step 5) |
| No changes from Codex | Run `...` → **Allow Codex Hooks**, then **Developer: Reload Window** |
| "Codex does not know the folder" | Start a **new** Codex chat in a mode that may edit files (step 6) |
| Codex worked, then stopped | The folder was moved, or the hooks were changed or updated. Repeat step 6 |
| A changed file is not in the list | It may be ignored: see [Good to know](../README.md#good-to-know) |
| Highlighting is gone, but the list still has files | It is hidden. Press `Alt+M` in the file |

Where to look for errors:

- **In Cursor:** **View** → **Output**, then choose **Inline Review** in the list on the right. After opening a project it should say `Working copy of ... is ready`.
- **From the hooks:** `hook.log` in the folder of the project under `%APPDATA%\Cursor\User\globalStorage\local.inline-review\projects`. No such file means no errors. `project.json` next to it tells which project the folder belongs to.

## Tested with

Windows 11, Cursor 3.37.9, Node.js 24.18, npm 11.16, Git 2.55, Claude Code extension 2.1.358, Codex extension 26.1218.
