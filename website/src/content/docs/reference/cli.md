---
title: CLI reference
description: Flags and subcommands of the claude-code-kanban command, from starting the server to dispatching tasks.
---

The npm package `claude-code-kanban` installs one command, `claude-code-kanban`. With no subcommand it starts the server. With a subcommand it talks to a server that already runs. It needs Node.js 20 or later.

```bash
npm install -g claude-code-kanban
claude-code-kanban --open
```

`npx claude-code-kanban` runs the command with no global install. See [Install the command](/claude-code-kanban/getting-started/#install-the-command).

## Help and version

| Command | Result |
| --- | --- |
| `claude-code-kanban --help`, `-h` | Top-level help: each command with its subcommand names, server flags and environment. |
| `claude-code-kanban help <command>` | The subcommands of a command, for example `help session`. |
| `claude-code-kanban help <command> <subcommand>` | Flags, notes and examples of a subcommand, for example `help session list`. |
| `claude-code-kanban <command> [<subcommand>] --help` | Same as `help <command> [<subcommand>]`. |
| `claude-code-kanban --version`, `-v` | Prints the version and exits. |

An unknown command or subcommand, or a command without its subcommand, prints an error or the help, and exits with code 1. A missing argument prints the subcommand's help. A bad value prints the error and the `help` command to run. Both exit with code 1.

## Server

`claude-code-kanban` with no subcommand starts the server. On start it prints:

```text
Claude Task Kanban running at http://localhost:3541
```

| Flag | Environment variable | What it does |
| --- | --- | --- |
| `--port <n>` | `PORT` | Port to listen on. Default `3541`. See [Port](#port). |
| `--open` | | Opens the board in your browser after the server starts. |
| `--dir <path>` | `CLAUDE_CONFIG_DIR`, then `CLAUDE_DIR` | Claude config dir to read. Default `~/.claude`. A leading `~` expands to your home dir. |
| `--enable-terminal` | `CCK_TERMINAL='{"enabled":true}'` | Turns on the [embedded terminal](/claude-code-kanban/guides/embedded-terminal/). It is off by default when Claude Code Kanban runs alone. |
| `--terminal-shell <value>` | `CCK_TERMINAL_SHELL` | Shell for the terminal: `gitbash`, a program on `PATH` (`pwsh`, `cmd`, `zsh`) or a path. Default on Windows is `pwsh`, then `powershell`. Elsewhere it is `$SHELL`, then `/bin/sh`. |
| `--host <addr>` | `HOST` | Address to listen on. Default `127.0.0.1`. |
| `--allowed-hosts=<list>` | `ALLOWED_HOSTS` | Comma-separated extra `Host` header values to accept. |
| `--marketplace-url <url>` | `MARKETPLACE_URL` | Link to Claude Code Marketplace. |
| `--cost-url <url>` | `COST_URL` | Link to Claude Code Cost. |
| `--memory-url <url>` | `MEMORY_URL` | Link to Claude Code Memory. |

A flag wins over its environment variable.

### Port

Set the port with `--port <n>` or the `PORT` environment variable. The default is 3541.

```bash
claude-code-kanban --port 8080
```

If the port is busy, the server prints `Port 3541 in use, trying random port...` and listens on a random free port.

Subcommands do not read `--port`. See [How commands find the server](#how-commands-find-the-server).

### Network access

The server answers only requests addressed to localhost, and it has no authentication. To reach the board from another machine, use `--host` and `--allowed-hosts`. See [Network and security](/claude-code-kanban/reference/configuration/#network-and-security).

### Terminal banner

When the terminal is on and the server runs outside Claude Code Hub, the server also prints a link with the terminal token:

```text
Terminal enabled - open http://localhost:3541/#t=<token>
```

Open that link to use the terminal. The token changes on each start unless you set `CCK_TERMINAL_TOKEN`. If the terminal backend cannot load, the server prints `Terminal unavailable: <reason>`.

## Install and uninstall

| Flag | What it does |
| --- | --- |
| `--install` | Installs the Claude Code plugin: hooks, skills and the mod that records context use and cost. |
| `--uninstall` | Removes what `--install` added. |
| `--yes` | With `--install`: installs the plugin with no prompt. |
| `--dir <path>` | Installs into or removes from another Claude config dir. `CLAUDE_CONFIG_DIR` works too. |

```bash
claude-code-kanban --install
claude-code-kanban --uninstall
claude-code-kanban --install --dir ~/.claude-work
```

`--install` asks a `[Y/n]` question before it installs the plugin, unless you pass `--yes`. It stops if the `claude` CLI is missing. For each install step and what `--uninstall` removes, see [Install the integration](/claude-code-kanban/getting-started/#install-the-integration).

## How commands find the server

Every subcommand below sends requests to `http://127.0.0.1:<port>`. The CLI picks the server in this order:

1. The `CCK_URL` environment variable, a full base URL such as `http://127.0.0.1:4795`.
2. The `PORT` environment variable.
3. The port in `<config-dir>/.cck/server.json`. If the process that wrote it no longer runs, the command fails: port 3541 can be the board of another config dir.
4. 3541, when there is no `server.json`.

The server writes `server.json` on start, so the CLI finds a server that fell back to a random port. Pass the same `--dir` (or `CLAUDE_CONFIG_DIR`) that the server uses. If no server answers, the command fails with:

```text
Cannot reach cck server for ~/.claude on port 3541. Start it first with "claude-code-kanban".
```

Commands that change the browser view (`doc preview`, `pane show`, `session open`) act on board tabs that are open at that moment. With no tab open, nothing shows. `doc link`, `session pin` and `session group` are also kept by the server, so a tab that opens later shows them.

`doc preview` opens a dialog on the user's screen, and `pane show` and `pane add --show` switch the board to a pane. `doc link` and a plain `pane add` change nothing on screen, so prefer them while the user works.

## doc

Links documents to a session, or shows one in the preview. Where a command takes `--session <id>`, you can give the full session id or a unique prefix. Without the flag, the CLI uses `$PREVIEW_SESSION`, else `$CLAUDE_CODE_SESSION_ID`, which Claude Code sets for its own session. The one exception is `doc preview` of a file, which reads `$PREVIEW_SESSION` only, because there the session switches the focus of the board.

### doc link

```bash
claude-code-kanban doc link <file|url> [--session <id>]
```

Links a file or a web URL to the session in the sidebar. It does not open the preview.

An argument that starts with `http://` or `https://` is linked as a URL. The server does not check that the page exists, and it stores the URL in a normal form: the scheme and host in lower case, with the rest as you typed it. Other schemes are refused. A file argument resolves against the current directory and must exist.

The server keeps linked documents in `<config-dir>/.cck/linked-docs.json`, up to 200 per session. Each board tab adds them to its own list when it connects, so a link made with no tab open shows when one opens. In that case the command also prints `No browser tab is open; the board shows it when one opens.` Unlinking in the board removes the server copy too. See [Session log and details](/claude-code-kanban/guides/session-details/).

### doc unlink

```bash
claude-code-kanban doc unlink <file|url> [--session <id>]
```

Removes the link. The file does not need to exist.

### doc list

```bash
claude-code-kanban doc list [--session <id>] [--json]
```

Prints the documents the server keeps for the session.

### doc preview

```bash
claude-code-kanban doc preview <file.md|file.html|url> [--session <id>]
```

Opens a Markdown or HTML file in the preview modal on every connected board tab.

| Flag | What it does |
| --- | --- |
| `--session <id>` | Switches the focused session in the browser. It does not link the file to the session. `$PREVIEW_SESSION` is used when you omit the flag. For a URL, the session that the URL is linked to, with the usual default. |

Put the file path first. The CLI reads the first argument that does not start with `--` as the file. On success it prints `Preview opened: <absolute path>`.

The preview cannot show a web page. With an `http://` or `https://` URL, `doc preview` links it to the session, the same as `doc link`, and prints `URL linked to session <id>: <url>`. A browser opens a new tab only after a click, so the board tab on screen shows a message with an **Open** button for 8 seconds. Tabs that are not on screen show the message without the button.

#### Close the preview

```bash
claude-code-kanban doc preview --close [--force]
```

Closes the preview on every connected board tab and prints `Preview closed: <absolute path>`. It closes no other dialog. With no preview open, it prints `No preview is open.`

| Flag | What it does |
| --- | --- |
| `--force` | Closes the preview even when it holds comments that you have not sent. Comments you added come back when the file opens again in the same tab. Text that you typed but did not add is lost. |

Without `--force`, a preview with unsent comments stays open. The command says so and exits with 1.

## screen

```bash
claude-code-kanban screen [--json]
```

Prints what the board shows now, so an agent can act on "close this" or "open tab 3": the open session, what covers the tabs, the session's tabs, the show card, the dock pages, and the session cards in view in the sidebar.

```text
The user is looking at session 4343eea0 "api-worker". This is not your session.

Over the tabs: dialog "risks.md" of C:\work\risks.md

Tabs:
  1. terminal  (visible)
  2. board
  3. group "Docs"
       p3 "Plan"  C:\work\plan.md
       p4 "Notes"  C:\work\notes.md
Show card: "Release plan" (release-plan, 1 of 2, docked)
Dock pages: Changes, Files

Sessions in the sidebar, top to bottom:
  1. 925590ef  spec-review
  2. 4343eea0  api-worker  (open)
```

The number of a tab is the one that <kbd>Ctrl+Alt+1</kbd> to <kbd>Ctrl+Alt+9</kbd> use, so a group or a split has one number and lists its tabs under it. `(visible)` marks the tab on screen, and `(visible, left)` and `(visible, right)` the sides of a split. In Quake style the terminal is not a tab: when it covers the tabs, the output says so above them. The show card and the dock pages are listed only while the terminal is on screen.

The command asks the open board pages and stores nothing. With several windows it takes the one on screen that had focus last. When the board is behind another tab or app, it says so and prints what the user sees when they return. When no page is open or none answers, it says so and exits with 1. It does not report text, selection or scroll position. `--json` prints `{status, screen}`, where `status` is `ok`, `off_screen`, `no_page` or `no_answer`.

## pane

Adds live panes to a session's view: a web URL or a local file, each a tab next to Board. The commands take `--session` like `doc`.

`pane show`, `pane move`, `pane rename` and `pane rm` take a pane by its id (`p3`), its title or its file name, with or without the extension. A part of the name is enough when it matches one pane. When it matches several, the command lists them and changes nothing.

### pane add

```bash
claude-code-kanban pane add <url|file>... [--show] [--beside <tab>] [--group <name>] [--title <text>] [--session <id>] [--json]
```

Adds a pane for each target and prints its id and title. The board does not switch to it, unless you add `--show`, which does what [`pane show`](#pane-show) does with the first pane. `--beside` also shows the first pane, in a split with another tab. `--group` puts the panes in the [tab group](/claude-code-kanban/guides/panes/#tab-groups) with that name and makes the group when there is none. The group is saved for the session, also with no board page open. `--title` needs a single target. The same target added again prints the pane it already has, marked `(already there)`. A URL on the board's or the hub's own origin is refused. A file must be one the board can preview: HTML, markdown, text or an image. A relative path resolves against the current directory.

A site whose headers refuse framing (`X-Frame-Options` or CSP `frame-ancestors`) is still added, and a note line says that its pane shows an "Open in new tab" card. `--json` prints the new pane with `frameable`: `true`, `false`, or `null` when the check could not tell. With several targets it prints an array.

### pane show

```bash
claude-code-kanban pane show <pane|board|terminal> [--beside <tab> | --alone] [--session <id>]
```

Switches the board to a pane of the session, back to the board with `board`, or to the session's terminal with `terminal`. `terminal` works in both [Terminal styles](/claude-code-kanban/guides/panes/#terminal-tab), and fails when the session has no running terminal. If the terminal covers the pane, the board leaves the terminal. If another session is on screen, the board stays there and shows a toast with an **Open** button. A [closed tab](/claude-code-kanban/guides/panes/#closed-tabs) comes back to its place.

`--beside` shows the pane in a [split](/claude-code-kanban/guides/panes/#split-view) with `terminal`, `board` or another pane. A pane that is in a split already moves to the new one. When the other tab is the selected one, it stays selected, so you can go on typing in the terminal. `--alone` ends the split the pane is in and shows only the pane.

The terminal can be in a split only in the **Tab** [style](/claude-code-kanban/guides/panes/#terminal-tab). In Quake style the pane or the terminal shows alone, and the command prints a warning that says how to change the style.

The split is saved for the session, so every browser shows it, also one that opens later.

### pane move

```bash
claude-code-kanban pane move <tab> --before <tab> | --after <tab> [--session <id>]
```

Moves a tab next to another one in the tab row, and saves the order for the session as a [drag](/claude-code-kanban/guides/panes/#work-with-tabs) does. Open boards show the new order at once. The tab on screen and the focus stay. No board has to be open.

Each side is `board`, `terminal`, a pane or an add-on tab. `terminal` works only when the board shows a [Terminal tab](/claude-code-kanban/guides/panes/#terminal-tab).

A [split](/claude-code-kanban/guides/panes/#split-view) moves as one tab. A pane that goes next to a tab in a [group](/claude-code-kanban/guides/panes/#tab-groups) joins the group, and one that goes next to a tab outside it leaves the group. The board, the terminal and an add-on tab go past the whole group.

### pane rename

```bash
claude-code-kanban pane rename <pane> <title> [--session <id>]
```

Changes the tab title of the pane. An empty title (`""`) gives the pane its default title back.

### pane rm

```bash
claude-code-kanban pane rm <pane> [--session <id>]
```

Removes the pane. The shell of a shell pane ends.

### pane list

```bash
claude-code-kanban pane list [--session <id>] [--json]
```

Lists the session's tabs in their order as a table of id, kind, title and target. The table has a column for groups and one for splits when the session has some. A [closed tab](/claude-code-kanban/guides/panes/#closed-tabs) is at the end, with `(closed)` in its kind. `terminal` is in the list only when the board shows a [Terminal tab](/claude-code-kanban/guides/panes/#terminal-tab). No board has to be open.

`--json` prints `{rev, panes: [{id, kind, target, title, addedAt}], updatedAt, addons: [{id, kind, title, target}], tabs: [id], groups: [{id, name, color, ids}], splits: [{l, r}], closed: [id]}`. `tabs` is the order of the open tabs, `closed` has the closed ones, and `l` and `r` are the left and right side of a split.

## card

Controls the [show cards](/claude-code-kanban/guides/show-cards-use/) of an embedded terminal. Claude posts a card with its `show` tool; these commands open, dock, close and remove it. They act on the terminal they run in, or with `--session <id>` on the running terminal of that session.

A card is given by its key or by its number from `card list`. No command takes the keyboard focus.

### card list

```bash
claude-code-kanban card list [--session <id>] [--json]
```

Lists the cards as a table of number, title, key and file. `--json` prints `{terminalId, sessionId, cards}`.

### card show

```bash
claude-code-kanban card show [<card>] [--dock | --float] [--session <id>]
```

Opens a card, by default the last one shown. `--dock` puts it in the side panel and `--float` over the terminal. With neither, it opens the way you left it. A card takes the place of an add-on in the dock.

When the terminal is not on screen, the command prints `Saved: …` and the card opens when you go there. When no board page is open, nothing changes and the command says so.

### card hide

```bash
claude-code-kanban card hide [--session <id>]
```

Closes the card view. The cards stay.

### card rm

```bash
claude-code-kanban card rm <card>... | --all [--session <id>]
```

Removes the cards, and closes the panes opened from them. A file that Claude passed to the `show` tool stays.

## addon

Puts web pages on the dock rail at the side of the session. An add-on is for this session, or for every session with `--global`. See [Add-ons in the dock](/claude-code-kanban/guides/show-cards-use/#add-ons-in-the-dock).

### addon add

```bash
claude-code-kanban addon add <url> | --manifest <dir> [--title <text>] [--icon <glyph>] [--set <k=v> ...] [--run <cmd> [--cwd <dir>]] [--place rail|pane] [--global [--offline [--existing]] | --project [<dir>]] [--from-sessions] [--session <id>] [--json]
```

Adds a URL to the rail, or as a tab of the session with `--place pane`, and prints its id and title. A repeated add with no `--place` keeps the place it has. The board fills these placeholders for each session, URL-encoded: `{sessionId}`, `{cwd}`, `{project}`, and `{<key>}` from the add-on's setting with that key. `{cwd}` is the folder where the session is now, and `{project}` the one where it started. `--set <key>=<value>` gives a setting its value, for the place the add-on goes to. A placeholder that is not a setting is refused, as is a required setting with no value and a URL on the board's or the hub's own origin. Quote the URL so the shell keeps the braces. `--icon` sets one or two characters on the rail button; the default is the first letter of the title. The same URL added again in the same scope prints the entry it already has. A session add-on goes when the session expires; a global one stays until `addon rm`.

`--run <cmd>` (with a localhost URL, on a session add-on or a global one) is the command that starts the page's server. The add-on gets its own port on the add: the one in the URL when it is free, else the next free one, which the command prints (`Port 4172 is used by Judgment calls. This add-on got 4174.`). It keeps that port on every later add and update. When you open the add-on and its server does not run, the board runs the command in `--cwd <dir>`, with `PORT` set to that port, `CCK_URL` to the board and `CCK_ADDON_ID` to the entry's id, and without the board's terminal token and hub variables, and loads the page once the port answers. The server stops with the board, on `addon rm`, and when a session add-on expires. When another program answers on the port, the board does not load the page and asks you to use another port or to show it anyway. When another add-on of the config dir has the same command and folder, such as the same page added to two sessions, the first open starts the server, the other finds it answering, and the server stays while either entry does. Its output goes to `.cck/addons/<id>.log` in the config dir. `--run` needs the board's terminal, like `dispatch start`. To change the command, the title or the icon, add the same URL again with the new values; the CLI prints `(updated)`.

`--manifest <dir>` adds the add-on in `<dir>` from its `addon.json`: `url`, `title`, `icon`, `run`, `place`, `agent` and `contract`, with its command run in `<dir>`. `place` is `rail` (the default) or `pane`, for a new entry only. `--place` wins over it. `agent` is a text of at most 600 characters that tells an agent how to use the add-on; `addon add` and `addon list` print it with the URL's placeholders filled. `contract` declares what an agent can send to the add-on and what the user can send back; `addon describe <id>` prints it. Like a URL, it goes to the session, and to every session with `--global`. The manifest's `id` is the entry's `key`, so the same manifest added again updates that entry and keeps its id, also after the URL changes. It also updates the add-on in every other session and project that has it from the same folder; each keeps its place and its values. A title or an icon that you give with `--title` or `--icon` stays in later updates. When an entry cannot take the new details, the CLI prints `Not updated:` with the reason, and the entry stays as it was. An entry with the same URL and no key takes the key. `icon` is one or two characters, or the path of an SVG file in `<dir>` of at most 16 KB; the entry keeps a copy. The board reads the folder again when it starts and when you restart the add-on's server from the hub's app launcher, for an entry that already has `run`.

`--project [<dir>]` shows the add-on in every session of one project, with its worktrees: the project of the calling session, or the one in `<dir>`. The board keeps it in the config dir, not in the repo, until `addon rm`.

`--from-sessions` (with `--global`) also takes the add-on off each project and each session that has it on its own, so no session shows it twice. With `--project` it does so for the sessions of that project only. A session's own values stay as its values of the wider add-on.

`--offline` (with a global entry) writes `.cck/addons.json` of the config dir directly, so it needs no board and no terminal token. A running board picks the change up, and stops a server it runs for the entry when its `run`, `cwd` or URL changed, so the next open starts the new one. With `--existing` it only updates what is there and adds nothing: with `--manifest`, the add-on in every session, project and single session that has it, and with a URL, the global entry.

### addon list

```bash
claude-code-kanban addon list [--all] [--session <id>] [--json]
```

Lists the global add-ons, then the session's, as a table of id, scope, title and URL, with a `Settings:` line of the value in use and where it comes from: this session, the project, every session or the default. A line also names a required setting that has no value, with the command that sets it. The URL has the add-on's own port. A `Port conflict:` line names each add-on whose port another program or add-on uses. `--json` prints `{global, project, projectPath, session}`, where `values` of an entry holds `{value, from, by}` for each setting and `needs` the required ones with no value. An entry there has `port` when the board chose one, `authorUrl` when the URL it was added with has another port, and `conflict` with the text of a conflict. A Kanban from before these ports drops `port` when it adds the same add-on again, and the next add by a newer one can then choose another.

`--all` lists every add-on of the config dir, also those of other sessions, each with the command that adds it to this session. `PLACE` is where the add-on shows now. `NEEDS` lists the required settings that have no value here: replace each `<value>` in the printed command before you run it. The list does not show the values that other sessions use, because they can be wrong here or secret. It does show the `--run` command, its `--cwd` folder and the path of the URL, so do not put a secret there. With `--json`, it prints `{addons: [{title, places, global, sessions, needs, here, add, replaces?, agent?}]}`.

### addon set

```bash
claude-code-kanban addon set <id> <k=v> ... [--project | --global] [--force] [--session <id>]
```

Sets the value of a setting for this session, with `--project` for every session of the project, or with `--global` for every session. The session's value wins, then the project's, then the one of every session, then the add-on's default. `k=` with no value clears the value at that place. The open page gets the new value at once.

The project is the folder where the session started. For a linked worktree it is the main repo, so all worktrees of a repo share the value.

Values belong to the add-on and stay after `addon rm`. A session's values go when the session expires. When a session of Claude Code runs the command and you set the value at the same place, nothing changes and the command says so. `--force` changes it anyway.

Do not put a secret in a setting: values are saved as plain text, and they show in the output and in the URL.

### addon describe

```bash
claude-code-kanban addon describe <id> [--session <id>]
```

Prints how an agent uses the add-on, and its contract: what `addon send` takes and what you can send back from the page. `<id>` is the id that `addon list` prints, or the id in the add-on's `addon.json`. When an add-on of the session and a global one share that id, the command uses the session's. For how to write a contract, see [Add-ons](https://nikiforovall.blog/claude-code-hub/extensibility/add-ons/#exchange-data-with-the-session) in the hub docs.

### addon send

```bash
claude-code-kanban addon send <id> <file> | - [--session <id>]
```

Sends data or requests to an add-on that has a contract, for one session. `<id>` is as in [`addon describe`](#addon-describe). `<file>` is JSON, and `-` reads it from stdin:

```bash
echo '{"requests":{"q1":{"input":"version","data":{"title":"Publish 1.4.0?"}}}}' | claude-code-kanban addon send publish -
```

| Key | Meaning |
| --- | --- |
| `data` | What the page shows all the time. It replaces the data that is there |
| `requests` | `{<request id>: {input, data}}`. `input` is a name from the contract. Each request stays open until you answer it |
| `withdraw` | A list of the ids of open requests to close |
| `remove` | `{requests, items}`. Deletes requests with their answers, and items that you sent, for good. `requests` is a list of ids, and each entry of `items` is `{push, item}`: the id of a push and the index of the item in it. `items` needs `rev`. The server of an add-on uses this when you delete something in its page |
| `rev` | The `rev` from [`addon read`](#addon-read). The command fails when the record has changed since |
| `reset` | `true` empties the record first, with the answers in it |

The command saves all of the file or, with an error, none of it. The same file again changes nothing, unless it has `reset`. A request does not change: withdraw it and send a new id.

Your answers arrive in the session as a prompt that names a file. To report what came of a request, the agent puts it in `data` under the request id.

### addon read

```bash
claude-code-kanban addon read <id> [--open] [--session <id>]
```

Prints the add-on's record for one session as JSON: the data, the requests with your answers, and the last pushes from the page. `--open` prints only the open requests. `<id>` is as in [`addon describe`](#addon-describe). `"delivered": false` on a push means that no session got it yet.

### addon move

```bash
claude-code-kanban addon move <id> --place rail|pane [--session <id>]
```

Moves an add-on between the rail (`rail`) and a tab of the session (`pane`). It keeps its id, scope, settings and server. A global add-on moves in every session, and an add-on of a session only from its own session. The command does not open the add-on: it prints the command that does.

### addon show

```bash
claude-code-kanban addon show <addon> [--session <id>]
```

Opens an add-on in the dock, as a click on its rail icon does, and starts its server when it has a `--run` command and does not answer. `<addon>` is its id or its title; a part of the title is enough when it matches one add-on. It covers a docked card, and [`card show --dock`](#card-show) brings the card back. The session needs no terminal. When the rail is not on screen, the command prints `Saved: …` and the add-on opens when it is.

### addon hide

```bash
claude-code-kanban addon hide [--session <id>]
```

Closes the add-on in the dock. It stays on the rail. Both commands act on the terminal they run in, else on the session, or on the one that `--session` names.

### addon rm

```bash
claude-code-kanban addon rm <id> | --key <key> [--offline] [--session <id>]
```

Takes the add-on off the rail. A global add-on goes from every session. `--key <key>` names the add-on with that key, global or in the session; when none has it, the command prints so and succeeds. `--offline` removes the add-on from `.cck/addons.json` directly, with `--key` from every session as well, and a running board stops its server.

## session

Lists and opens Claude Code sessions. Where a command takes `<id>`, you can give the full session id or a unique prefix. An ambiguous prefix prints the matching sessions and fails.

### session map

```bash
claude-code-kanban session map [--group <name|path|id>] [--find <text>] [--all] [--tasks] [--json]
```

Prints the sidebar's tree: each group, its project blocks and subgroups, then the sessions in no group. It is the command to start with when you need to know which session does what.

```text
presales-cloud 1/3
  project C:\work\presales-cloud 2
    a1b2c3d4  active  live     big-file-scopes  feature/PROJ-3438-scopes  presales-cloud-slot2  tasks 2/5  pinned
    e5f6a7b8  idle    stopped  nullable-1535  feature/PROJ-3410-logos  presales-cloud
  331499f6  idle    live     orchestrator  main  presales-cloud  (you)
ungrouped 0/1
  7c0e11aa  idle    stopped  docs-pass  docs/site  hub
```

Each session line has the id, the status (`idle`, `active` or `wait`), the reach, the name, the branch, the slot, the open and total tasks, the pin state, and `(you)` on the session that runs the command. The slot is the last part of the session's folder, so a worktree shows its folder name. `--json` also has `worktree`, the name git keeps for it, which can be older than the folder name. `>` before a name marks a session nested under the one above it. A group line ends with the active sessions and all sessions in its subtree.

The reach says what an agent can do with the session:

| Reach | Meaning | Action |
| --- | --- | --- |
| `live` | Claude runs it and it has a peer name | `SendMessage` to the name |
| `stopped` | Not running; its transcript is on the board | [`dispatch resume`](#dispatch-resume) |
| `unnamed` | Claude runs it with no peer name | Ask the user |
| `starting` | A dispatch that has no transcript yet | Wait, then run the map again |
| `gone` | A group member with no transcript (only with `--all`) | None |

| Flag | What it does |
| --- | --- |
| `--group <name\|path\|id>` | Only that group and its subgroups. |
| `--find <text>` | Only the sessions whose id starts with the text, or whose name, peer name, branch or slot contains it. Case is ignored. It looks at the Active view first, and at every session only when that has no match, because one branch often has many old sessions. With `--all` it looks at every session at once. It prints 10 matches at most; `--json` has all of them. |
| `--all` | Also the sessions the Active view hides, empty groups and members with no transcript. |
| `--tasks` | Adds the open tasks of each session, one line each. It reads the task list of each session that has open tasks. |
| `--json` | Prints `{groups, ungrouped}`. A group is `{id, name, path, active, total, members, groups}`. A project member is `{type: "project", ref, sessions}`. A group made by a dispatch has `transient: true`. A project that stands with no group around it is a group with `bare: true`; the text output prints only its project line. A session in a group has `type: "session"`; with `--tasks` it has `openTasks`. A session is `{id, name, peerName, status, reach, cwd, slot, branch, worktree, tasks: {open, total}, pin, dispatched}`, plus `child: true` when it is nested under the session before it. A `starting` or `gone` member has only `{type, id, name, reach}`. With `--find` it prints `{matches}`, each a session with `link`, `group` (the group path, or `null`) and `project` (its project block). |

`--find` with one match prints the row and an action line, `send: SendMessage to "<name>"`, `resume: claude-code-kanban dispatch resume <full id>`, `wait:` for a session that starts or `no action:`, then `link: <address>`, and exits 0. A click on the link in the terminal opens the session. An exact name or id wins over partial matches. With no match or several it exits 1, with `--json` too; several matches have a link each. When the match is partial and only the Active view was searched, a line on stderr says so. A `--group` that names no group, or several, also exits 1. A ticket key such as `PROJ-3438` is found when the branch name holds it; the board stores no ticket. Give the number alone (`--find 3438`) to match session names such as `mcp-3438` too. The branch is the current branch of the session's folder. A session that works in another folder, for example through `git -C`, shows the branch of its own folder, so check the name as well before you route work by ticket. For text in the conversation, use [`session search`](#session-search).

The map is the board's view. It does not know what only a browser keeps: sessions you dismissed, your own order and collapsed groups.

### session list

```bash
claude-code-kanban session list [--all] [--days <n>] [--project <name>] [--limit <n|all>] [--no-pins] [--json]
```

Lists the active sessions, the same ones the sidebar's Active view shows. The server decides which sessions are active: a session that runs in the board terminal, or a session with messages and live agents, a wait on the user or recent activity. Open tasks alone do not make a session active.

| Flag | What it does |
| --- | --- |
| `--all` | Every session, active or not. |
| `--days <n>` | Only sessions changed in the last `n` days. Fractions work, for example `0.5`. |
| `--project <name>` | Only sessions of matching projects. An absolute path selects that one project. Other text matches any part of the project path. The match ignores case, and `\` and `/` are the same. |
| `--limit <n\|all>` | Maximum rows. By default the active view has no limit, and `--all` shows 20. `all` removes the limit. |
| `--no-pins` | Treats pinned sessions like other sessions. |
| `--json` | Prints JSON. Each entry has a `pinState` field. |

By default pinned and sticky sessions are always in the list, even when they are not active, past the limit or outside `--days`. `--project` still removes them. Sticky sessions come first. The table has the columns `ID`, `PIN`, `STATUS` (`idle`, `active` or `wait`), `AGE`, `TASKS`, `PROJECT` and `TITLE`. When the limit cuts the list, the last line says `<n> of <total> shown; --limit all shows every row`. With `--json` that line goes to stderr, and stdout stays an array.

### session search

```bash
claude-code-kanban session search <text> [--limit <n>] [--json]
```

Finds sessions whose name or id contains the text, from every transcript, newest first. The text needs at least 3 characters. `--limit` sets the maximum rows; the default and maximum are 20. The table has the columns `ID`, `STATUS`, `AGE`, `PROJECT`, `TITLE` and `LINK`. A click on the link in the terminal opens the session.

### session open

```bash
claude-code-kanban session open <id>
```

Focuses the session in connected board tabs.

### session view

```bash
claude-code-kanban session view [<session>] [--json]
```

Prints the session's title, status, project, branch and task counts. When the plugin's mod has recorded the session, it also prints the model, context use, cost and rate limits. Context use is measured against the auto-compact point when one is set, as on the session card. With no session, it uses the one that runs the command (`$PREVIEW_SESSION`, else `$CLAUDE_CODE_SESSION_ID`). The last line is the path of the session's transcript (`Transcript: <path>.jsonl`): to learn what a session did, read it. `--json` prints the full session object, with the path in `jsonlPath`.

### session pin

```bash
claude-code-kanban session pin <id> [--sticky] [--unpin]
```

Pins the session in the sidebar. `--sticky` makes it sticky: always shown, at the top of the list. `--unpin` clears the pin and the sticky state. The server keeps pins in `<config-dir>/.cck/pins.json`, so `session list` and every board on the config dir see them.

### session group

```bash
claude-code-kanban session group <id> (<group> | --with <session> | --parent <session>) [--no-parent] [--create] [--json]
```

Moves the session into a group in the sidebar. `<group>` is a group name, in any case, or a group id, as [`group list`](#group-list) prints them. The session leaves the group it was in. In a group that holds the session's project, the session shows in that project's block; else it shows on the group's own level. With no group of that name, the command fails and lists the groups; `--create` makes the group instead. Two groups with the same name need the group id.

`<group>` can also be a path, such as `auth-refactor/swarm-1`: a top-level group, then a child group at each step. `--create` makes the steps that are missing. The sidebar shows a child group inside its parent.

`--parent <session>` shows the session indented under another session, when both show in the same list of the group. Any session can be a parent; the kind of session does not matter. With no `<group>` or `--with`, the session also joins the parent's group. A move inside the group keeps the parent; a move to another group drops it. `--no-parent` drops it.

`--with <session>` puts the session in the group that another session shows in: the group that holds that session, else the group that holds its project. When that session is in no group, the command fails; `--create` makes a group named after it that holds both sessions. `--json` prints `{group, name, path, created, left, rev}`, where `path` is the group's path from the top and `left` is the name of the group the session was in.

### session ungroup

```bash
claude-code-kanban session ungroup <id> [--json]
```

Takes the session out of its group, as dragging it to Ungrouped does. A session whose project is in a group still shows in that group: move the project on the board. `--json` prints `{left, rev}`.

The server keeps groups in `<config-dir>/.cck/groups.json`, and connected board tabs show a change at once.

### session plan

```bash
claude-code-kanban session plan [<session>] [--json]
```

Prints the plan that plan mode saved for the session, or `No plan saved for session <id>.` With no session, it uses the one that runs the command (`$PREVIEW_SESSION`, else `$CLAUDE_CODE_SESSION_ID`). `--json` prints `{content, slug}`.

### session agents

```bash
claude-code-kanban session agents [<session>] [--json]
```

Lists the subagents of the session with the columns `AGENT`, `STATUS`, `AGE`, `TYPE` and `DESCRIPTION`, and prints `Waiting for the user.` when the session waits for an answer. With no session, it uses the one that runs the command (`$PREVIEW_SESSION`, else `$CLAUDE_CODE_SESSION_ID`). It needs the cck hooks in the config dir (`--install`). `--json` prints `{agents, waitingForUser}`.

### session cost

```bash
claude-code-kanban session cost <id> [--agent <agent id>]
```

Sends the session, or one of its subagents (`agent-…`), to the board. Under the hub, the board opens it in the Cost tab. It also prints the Cost view URL when cck knows the cost server. It returns 1 when no board page under the hub is open and there is no URL.

## group list

```bash
claude-code-kanban group list [--all] [--json]
```

Lists the session groups in sidebar order, each with the members the sidebar's Active view shows (active, pinned or sticky), and the projects that have such a session. Each group line ends with `visible/total`, the members shown and all members. `--all` shows every member. The table has the columns `ID`, `STATUS`, `AGE`, `PIN` and `NAME`. A nested group is indented under its parent, and its members under it. Pass a name, a path or an id from this list to `session group`.

A temporary group, made by `dispatch start --group` or `group create --transient`, has `(transient)` after its name. The board removes it when its Active view shows none of its sessions. See [Groups from dispatch](/claude-code-kanban/guides/session-groups/#groups-from-dispatch).

`--json` prints `{rev, groups}`, each group as `{id, name, parent, visible, total, members}`, plus `transient: true` for a temporary group. A project that stands in the order with no group around it is a group with `bare: true`; the table marks it `(project)`. A session member has `title`, `branch`, `status`, `pinned` and `age`, so you do not need `session list` to describe it. A session member whose session is gone has `missing: true`. A project member has `sessions`, the count of the sessions shown in its block. [`session map --group`](#session-map) lists them.

## group create

```bash
claude-code-kanban group create <name|path> [--transient] [--json]
```

Makes a group. A path, such as `auth-refactor/swarm-1`, also makes the parents that are missing. The command fails when the group exists. Two groups in the same parent cannot have the same name; capital letters make no difference. `--transient` makes the new groups temporary: the board removes them when its Active view shows none of their sessions. `--json` prints `{group, name, path, rev}`.

## group rename

```bash
claude-code-kanban group rename <group> <new name> [--json]
```

Renames a group. It keeps its place, its parent and its members. The command fails when its parent already has a group with the new name. A temporary group becomes a group that stays. `<group>` is a name, a path or an id, as for `session group`. `--json` prints `{group, name, path, rev}`.

## group rm

```bash
claude-code-kanban group rm <group> [--json]
```

Removes a group, as Delete on the board does. Its sessions show where they would show with no group: in their project's group or the top level. Its child groups move up one level. `--json` prints `{removed: {id, name, path}, ungrouped, rev}`.

## group prune

```bash
claude-code-kanban group prune [--dry-run] [--json]
```

Removes every empty group. A group is empty when no member is live and every child group is empty, so a parent that holds only empty groups goes too. A session member is live while its transcript exists, its terminal runs or its dispatch starts; a project member is always live. `--dry-run` lists the groups and changes nothing. `--json` prints `{removed: [{id, name, path}], dryRun, rev}`.

## task list

```bash
claude-code-kanban task list [<session> | --project <path> | --all] [--status <s>] [--json]
```

Lists tasks. With no source, it lists the tasks of the session that runs the command (`$PREVIEW_SESSION`, else `$CLAUDE_CODE_SESSION_ID`); outside a session it prints its help. Or give one source: a session id or unique prefix, `--project` with a project path (as `project list` prints it), or `--all` for every task on the board. `--status` keeps only tasks in that status, for example `in_progress`. The table has the columns `ID`, `STATUS` and `SUBJECT`, plus `SESSION` for `--project` and `--all`. The command only reads; to change a task, use the board.

## project list

```bash
claude-code-kanban project list [--json]
```

Lists the project paths the board knows, newest activity first. These are the folders `dispatch start --cwd` accepts. A path under the OS temp dir is marked `(temp)`.

## new

```bash
claude-code-kanban new [prompt...] [--cwd <dir>] [--name <n>] [--model <m>] [--json] [-- <claude args>...]
```

Starts Claude Code in the board's embedded terminal from any shell, and shows it on the board. Use it in place of `claude` when you want the session in the board and not in the shell you typed it in.

| Flag | What it does |
| --- | --- |
| `[prompt...]` | The first message. The words are joined with spaces. With no words, the session waits for your first message. |
| `--cwd <dir>` | Folder to run in. Default is the current folder. |
| `--name <n>` | Session name. |
| `--model <m>` | `fable`, `opus`, `sonnet` or `haiku`. |
| `--json` | Prints `{session, cwd, link}`. |
| `-- <claude args>` | Passed to `claude` as they are, for example `--permission-mode auto`. |

Every open board tab adds the session's card and opens its terminal. Under Claude Code Hub, the hub also switches to the Kanban tab. With no board tab open, the command fails with `409 no board tab is open`, because the session would run where no one sees it. When tabs are open but none can show the terminal in 3 seconds (the terminal is off there, or its terminal token is from an earlier server run), the server ends the session and the command fails with `409 no open board tab can show the terminal`. Like `dispatch start`, it needs the terminal token, so it runs on the machine of the cck server. The session is not marked as dispatched.

```bash
claude-code-kanban new
claude-code-kanban new fix the login redirect -- --permission-mode auto
```

## dispatch

Starts a Claude Code session in the embedded terminal to do a task. See [Dispatch tasks to other sessions](/claude-code-kanban/guides/dispatch/) for how to use it.

### dispatch start

```bash
claude-code-kanban dispatch start --cwd <dir> (--spec <text> | --spec-file <path>) (--child | --group <g>) [--name <n>] [--model <m>] [--worktree [name]] [--task-list [id]] [--json] [-- <claude args>...]
```

| Flag | What it does |
| --- | --- |
| `--cwd <dir>` | Folder to run in. Default is the current folder. It can be any folder that exists. |
| `--spec <text>` | The task. Write it so that it makes sense with no other context. |
| `--spec-file <path>` | Reads the task from a file. |
| `--name <n>` | Session name: up to 80 letters, digits, spaces, `.`, `_` and `-`. The first character must be a letter or a digit. It is also the session's peer name for `SendMessage`. |
| `--child` | The work is part of the current session's work. The new card shows under the current session's card. Works only inside a Claude Code session. See [Place in the sidebar](/claude-code-kanban/guides/dispatch/#place-in-the-sidebar). |
| `--group <g>` | Separate work. Adds the new session to this [session group](/claude-code-kanban/guides/session-groups/#groups-from-dispatch): a name, a path such as `auth-refactor/api`, or an id. A missing group is made as a temporary group. |

Pass exactly one of `--child` and `--group`.
| `--model <m>` | `fable`, `opus`, `sonnet` or `haiku`. |
| `--worktree [name]` | Runs the session in a new git worktree. |
| `--task-list [id]` | The session uses this task list instead of its own. With no value, it uses the current session's list. Off unless given. See [Share one task list](/claude-code-kanban/guides/dispatch/#share-one-task-list). |
| `--json` | Prints JSON. |
| `-- <claude args>` | Everything after `--` goes to `claude` as it is, for example `-- --permission-mode auto`. See [Pass claude flags](/claude-code-kanban/guides/dispatch/#pass-claude-flags). |

On success it prints:

```text
Started session <uuid> in <cwd> [child | group]
link: http://127.0.0.1:<port>/s/<uuid>
```

The link opens the session on the board. `--json` has it as `link`, and `dispatch resume` prints it too.

cck sends no report back. Say in the spec how the session reports, for example with `SendMessage`.

`dispatch start` reads the terminal token from `<config-dir>/.cck/terminal-tokens/<port>.json`, where `<port>` is the port of the board it reaches. The server writes that file only when the terminal is on. Without it the command fails with `No terminal token for <dir> at <board-url>. The cck server must be running with the terminal enabled.` Other refusals:

- `404 folder does not exist` when the folder does not exist.
- `429 30 terminals are open; end one first` when all terminals are in use (30 by default).
- `400 invalid name`, `invalid worktree name`, `invalid task list id`, `invalid model` or `invalid prompt` when a value is not valid or the spec is longer than 32 KB.
- `invalid claude arg: no quotes, % or control characters`, or `cck sets <flag>` for a flag cck owns, after `--`.

The command records the session that ran it, from `CLAUDE_CODE_SESSION_ID`, as the parent. `dispatch list` uses it.

### dispatch list

```bash
claude-code-kanban dispatch list [--all] [--json]
```

Lists the sessions that the current session started and that still run in the board's terminal. Outside Claude Code, where `CLAUDE_CODE_SESSION_ID` is not set, it lists every one on the board. `--all` lists every one on this board.

A session leaves the list when its terminal ends. The board saves the list, so after a server restart it lists again the sessions that the board resumes.

`--stopped` lists the other half: the dispatched sessions with no running terminal, or whose claude exited and left its terminal as a shell, newest first, one per line with id, name, group, folder and age. These are the sessions `dispatch resume` can continue by name or prefix.

| Flag | Meaning |
|---|---|
| `--cwd <dir>` | Only sessions in this folder or under it |
| `--group <g>` | Only sessions dispatched with this `--group` |
| `--name <text>` | Only names that contain the text |
| `--since <age>` | Started or resumed in the last `12h`, `7d`, `2w`. Default `7d` |
| `--limit <n>` | At most this many. Default 10 |

The filters apply with `--all` too. When more sessions match than the limit, a last line gives the count. `--json` prints `{stopped, total}`.

### dispatch resume

```bash
claude-code-kanban dispatch resume (<session id or prefix> | --name <n>) [--spec <text> | --spec-file <path>] [--json] [-- <claude args>...]
claude-code-kanban dispatch resume --fork [<session id or prefix>] (--spec <text> | --spec-file <path>) [--name <n>] [--task-list [id]] [--json] [-- <claude args>...]
```

Continues a session that is not running. The board runs `claude --resume <id>` in its terminal, in the session's project folder, so the session keeps its id, name, card and conversation. The spec, when given, is the session's next message; without it the session comes back idle. The session that ran the command becomes the parent.

A full id resumes any session on the board. A prefix or `--name` is looked up among the stopped dispatches of every starter; when none or more than one matches, the command prints the matches and exits with 1.

The session keeps its model. The `claude` args of its first run do not apply again, so the permission mode is the user's default. Args after `--` go to `claude`, as in `dispatch start`: `-- --permission-mode auto`. The command waits up to 15 seconds for Claude Code to start, and reads the terminal token the same way as `dispatch start`.

Errors:

- `409 the session is running in cck` when its terminal still runs Claude Code. Send to it with `SendMessage`.
- `409 the session runs outside cck` when it runs in another terminal.
- `409 folder <path> is gone` when its project folder no longer exists.
- `404 no such session on this board` for an id with no transcript.
- `400 not a session that can resume` for a shell pane or Kanbot.
- `502 claude did not resume the session: <last screen line>` when Claude Code did not start in time; the terminal is ended.

With `--fork`, the command starts a copy of the session instead: a new session with the whole conversation, its own terminal and its own card, nested under the session it copies. The original is not changed, and it can be running. Without an id it copies the session that ran the command.

| Flag | Meaning with `--fork` |
|---|---|
| `--spec`, `--spec-file` | Required: the task of the copy. The board puts a note before it that says the session is a copy |
| `--name <n>` | The name of the copy. Default: the name of the original and `-fork` |
| `--task-list [id]` | The task list of the copy, as in `dispatch start` |
| `-- <claude args>` | Passed to `claude`, as in `dispatch start` |

The copy runs in the folder of the original, so `--cwd` and `--worktree` are refused. The session that ran the command is its starter: `dispatch list` shows the copy and `dispatch end` ends it. The errors are `404 unknown session to fork`, `409 folder <path> is gone` and `400 not a session that can fork`.

### dispatch end

```bash
claude-code-kanban dispatch end (<session id or prefix> | --name <n>) [--json]
```

Ends the terminal of one session from `dispatch list`, matched by its id, an id prefix or its `--name`. It finds the session in the same list as `dispatch list` without `--all`, so inside Claude Code it ends only sessions the current session started. When no session or more than one session matches, it prints the matches and exits with 1. It reads the terminal token the same way as `dispatch start`. The worktree stays.

## terminal list

```bash
claude-code-kanban terminal list [--json]
```

Lists every terminal that runs in the board, newest first, with the columns `SESSION`, `AGE`, `KIND`, `NAME` and `CWD`. `KIND` is one of these:

| Kind | Terminal |
| --- | --- |
| `dispatch (yours)` | Started by the current session with `dispatch start`. |
| `dispatch` | Started by another session, or from outside Claude Code, with `dispatch start`. |
| `claude` | A Claude Code session opened on the board. |
| `shell` | A plain shell opened on the board. |
| `kanbot` | [Kanbot](/claude-code-kanban/guides/kanbot/). |

The command only reads. When the list has a terminal of yours, it adds a line that says to end it with `dispatch end`. The user ends the other terminals from the board. `--json` prints the rows as the server returns them, with `dispatched: {parent}` on a dispatched terminal and `kanbot: true` on Kanbot.

## skills get

```bash
claude-code-kanban skills get <name>
```

Prints a guide that ships with this version. The only guide now is `dispatch`, which the [dispatch skill](/claude-code-kanban/guides/plugin-skills/) loads. An unknown name prints the known names.

## Environment used by the CLI

| Variable | Used by |
| --- | --- |
| `CCK_URL` | Full base URL that subcommands connect to. Wins over `PORT` and `server.json`. |
| `PORT` | The server port, and the port that subcommands connect to. |
| `CLAUDE_CONFIG_DIR`, `CLAUDE_DIR` | Config dir, when `--dir` is not given. |
| `CLAUDE_CODE_SESSION_ID` | Set by Claude Code. Default session of `doc`, `pane`, `task list`, `session view`, `session plan` and `session agents`, after `PREVIEW_SESSION` (see [doc](#doc)). `dispatch start` records it as the parent. `dispatch resume` records it the same way. `dispatch list`, `dispatch end` and `terminal list` use it to find your dispatches. |
| `PREVIEW_SESSION` | First default for `--session` in `doc` and `pane`. |

For server and terminal settings, see [Configuration](/claude-code-kanban/reference/configuration/).
