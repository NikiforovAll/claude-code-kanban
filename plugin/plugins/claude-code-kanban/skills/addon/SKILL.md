---
name: addon
description: Dock add-ons, pages on the rail at the side of a session in cck. Use to install an add-on by name, copy the add-ons of another session, build a new one, or add, list, set or remove one.
argument-hint: '[install <name> | add <url> | list | set <id> k=v | rm <id> | build <what>] [--project | --global]'
---

# Dock add-ons

An add-on is a page from a server the user runs. It stays in this session, in every session of its project with `--project`, or in every session with `--global`, until it is removed. For a view of this conversation only, post a show card instead.

It shows in one of two places. Choose by how the user will use the page:

- **Rail** (`--place rail`): a narrow column at the side of the session, on each of its tabs, for a page the user glances at while they work with Claude, such as a status, a short list or a few controls.
- **Tab** (`--place pane`): the width of the board, for a page the user reads or works in, such as a document, a table or a review.

An add-on with an `addon.json` names its own place: keep it. When the user names a place, use that one. `addon move` changes it later.

## Add, list, set, remove

1. Read `claude-code-kanban help addon <verb>`. It names the URL placeholders the board fills per session and when `--project` and `--global` apply.
2. Run `claude-code-kanban addon <verb> ...` and report its output line to the user. The user opens the add-on from the rail, or from its tab.

Before you build one, run `claude-code-kanban addon list --all`: it lists the add-ons of every session.

## Install one by name

Install for this session, unless the user asks for the project or for every session.

1. Run `claude-code-hub ext list` and find the add-on's id. It lists the installed extensions, then the folders the user registered, with what is not installed yet. For a folder that is not there, `claude-code-hub ext register <folder>` lists its add-ons and installs nothing. When you find the id, go to step 3.
2. Else run `claude-code-kanban addon list --all` and match the name to a title. When it is there, run the command printed under it and stop. Else find the id in `https://nikiforovall.blog/claude-code-hub/extensions.json` (`kind` is `addon`). Without `claude-code-hub` on PATH, tell the user that registered folders and the registry need the hub, and ask for the add-on's URL or folder.
3. Run `claude-code-hub ext install <id> --scope session`, with `--set <key>=<value>` for each required setting that has no value; the error names it. Ask the user for the ones you do not know. For the project, use `--scope project`; for every session, leave out `--scope`. It also installs the skills the add-on brings, which `addon add` does not. They load in a new session, or after `/reload-plugins`.
4. A first install stops, because it asks for a yes on a terminal. Show the user the source and what runs from its output, and ask. Only after their yes, run it again with `--yes`.
5. Run `claude-code-kanban addon list` to confirm it is there, and follow its "For the agent" line when it has one.

To copy the add-ons of another session, run `addon list --all`, and install each add-on that names that session under USED IN with the steps above. Only the add-ons come over, not their data or the values that belong to that session.

## Settings

`addon list` prints each setting of an add-on with its value and where the value comes from. `addon set <id> <key>=<value>` changes it for this session; add `--project` or `--global` only when the user asks for that reach. When the command says that the user set the value, keep it and tell the user. Use `--force` only when the user asked for the change.

## Send to an add-on

When `addon list` prints "Takes data and requests" for an add-on, run `claude-code-kanban addon describe <id>`: it prints what `addon send` takes and an example file. Read the user's answers with `addon read <id>`.

## Build a new add-on

When the page does not exist yet, follow [references/build.md](references/build.md), then register it as above.
