---
name: kanban
description: Kanban board CLI — open files or pages for the user, link a doc or PR, add a pane, open or pin a session, find a session's transcript, list tasks.
argument-hint: '[screen|doc|pane|card|session|task|project|dispatch|terminal] <subcommand> [target]'
---

# Kanban Skill

The skill is a thin wrapper over the `claude-code-kanban` CLI: the argument is a command and its subcommand, such as `doc link plan.md` or `session pin`. Run the bare binary, or `npx claude-code-kanban` when it is off PATH or the user asks for npx.

This session id is `${CLAUDE_SESSION_ID}`. `--session` defaults to it through `$CLAUDE_CODE_SESSION_ID`, so pass the flag only for another session.

## Commands

| Command | Subcommands |
|---|---|
| `doc` | `link`, `unlink` a file or URL to the session · `list` its links · `preview` a file in a modal, or close it with --close |
| `screen` | none: prints what the user sees on the board now |
| `pane` | `add` URLs or local files as tabs · `show` one, or the terminal · `move` one before or after another · `rename` · `rm` · `list` |
| `card` | show cards over or beside the terminal, not task cards: `show` one, docked or floating · `hide` · `rm` · `list` |
| `session` | `map` the sidebar's tree, start here · `list` · `search <text>` · `open <id>` focuses it · `view <id>` stats and transcript path · `plan <id>` · `agents <id>` · `cost <id> [--agent <agent id>]` opens its costs · `pin <id>` · `group <id> <group>`, `ungroup <id>` in the sidebar |
| `group` | `list` the sidebar groups, by name and id · `create <name>` · `rename <group> <name>` · `rm <group>` · `prune` the empty ones |
| `task` | `list` for a session, a project or the whole board |
| `project` | `list` |
| `dispatch` | `start`, `resume`, `list`, `end` — run `/claude-code-kanban:dispatch` instead |
| `addon` | `show` or `hide` one, in the terminal's dock or its tab · to `add`, `list`, `move`, `set`, `describe`, `send` to, `read` or `rm` one, run `/claude-code-kanban:addon` instead |
| `terminal` | `list` every terminal in cck, read-only |

## Run a command

1. Read `claude-code-kanban help <command> <subcommand>` for the flags. It matches the installed binary, so its flags are the ones that work.
2. Run the command and report its output line to the user.

With no argument, run nothing on the board: show the user the table above.

An argument with no command name works on this session and its files, by default the file this conversation is about. `open` focuses a session only as `session open`.

## Keep the board still

The user works in other windows while you run, so pick the quiet command: `doc link` and `pane add` add an entry the user opens when ready.

When the user asks to open or see files, run one `pane add --show` with all of them. When they say "preview", run `doc preview`, which opens a modal over their work.

To show the user a page, a prototype or a collage of screenshots, write it as HTML and add that file as a pane. The board inlines its local stylesheets, scripts and images, so the file alone is enough.

When the user points at something on the board ("close this", "that one", "tab 3"), run `screen` first. It names the session, panes and cards they see, and each tab's number.

## Scratchpads

A scratchpad (a folder with `scratchpad.json`) is one document: `doc link` or `pane add` its `scratchpad.json`, never its files one by one.

## Which session

Run `session map` first when the user asks what is running, which session works on a ticket, branch or folder, or what is in a group, and before a command that needs another session's id or name. It prints the sidebar's tree, one line a session, with what you can do with each: `live` takes a `SendMessage`, `stopped` takes `dispatch resume`. `session map --find <ticket, branch or name>` gives the one session and that action; `--group <name>` gives one group.

## Name a session

When you name another session to the user, write its name as a markdown link, `[api-worker](<link>)`. A click in the terminal opens that session on the board. Copy the link from the output of `session map --find`, `session search`, `session view` or `dispatch`; without one, write the plain name.

When a name fits several sessions, tell them apart by folder, branch or group. If that does not settle it, show the user each one as a link, and ask before you send work to one.

## Another session

Read its transcript. `session view <id>` and `session search <text> --json` print the path.

## Troubleshooting

- **"Cannot reach cck server…"** → the error names the config dir and the port it tried. Ask the user to start the server with `claude-code-kanban`. If it runs elsewhere, set `PORT=<n>` or `CCK_URL=<url>` when invoking the CLI.