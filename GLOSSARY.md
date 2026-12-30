# Inline Review

Review of the changes an **Agent** made to the files of a project, right in the open file. It exists so that changes can be seen in their full context and accepted or rejected piece by piece.

## Language

### Changes

**Enabled Project**:
A project in which the user has explicitly turned review on. In other projects **Agent Changes** are not tracked.
_Avoid_: active project, workspace

**Agent**:
A program that changes code at the user's request: Claude Code or Codex.
_Avoid_: bot, assistant, model

**Agent Change**:
The creation, modification or deletion of a file by an **Agent**, with an edit tool or a terminal command. Git moving to another commit does not count.
_Avoid_: external change, Claude's edit

**Baseline**:
The last accepted state of a **Pending File**, with which its current content is compared. For a new file, it is the absence of the file.
_Avoid_: original, git version, HEAD, snapshot

**Working Copy**:
The state of the text files of an **Enabled Project** at the last check. It is needed to find **Agent Changes** made by a terminal command. It accepts and rejects nothing.
_Avoid_: backup, snapshot, git working copy

**Own Edit**:
A change the user made to a file themselves. In a **Pending File** it also forms a **Pending Hunk** or becomes part of an existing one.
_Avoid_: manual change

### Review

**Pending Hunk**:
A continuous block of differences between the **Baseline** and the current file that the user has not decided on yet.
_Avoid_: block, diff, edit

**Pending File**:
A file that received an **Agent Change** and still differs from its **Baseline**.
_Avoid_: changed file, modified file

**Accept**:
The decision to keep a change: it becomes part of the **Baseline**. Applies to one **Pending Hunk** or a whole **Pending File**. Committing a change is also such a decision.
_Avoid_: approve, apply, commit

**Reject**:
The decision to give up a change: the file goes back to the **Baseline** within the **Pending Hunk** or **Pending File**.
_Avoid_: discard, revert

**Keep All**:
**Accept** for all **Pending Files** in the project.
_Avoid_: Accept All

**Undo All**:
**Reject** for all **Pending Files** in the project. Not to be confused with reverting the last decision.
_Avoid_: Reject All
