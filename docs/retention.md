# Retention

State that cck writes under `<config dir>/.cck/` must not grow without a limit. This doc says how each store is bounded and how to bound a new one.

## Who owns the data

- **Session groups:** `groups.json` (`lib/user-groups.js`) is user-managed. The caps bound it: at most 1000 groups of 500 members each. Session members expire too, see [Groups](#groups), and the board deletes a transient group once its Active view shows none of its sessions (`docs/dispatch.md`). The Storage Manager's Groups tab takes out, from one group and the groups under it or from all of them, the sessions the board does not show: not active (the Active filter's rule, read from `/api/sessions?filter=active`), not pinned and not running in the terminal, plus the sessions dismissed on that board and not pinned (`POST /api/groups/clean`; the board sends its dismissals as `hide`, because they live in the browser). It keeps the groups, even when empty. It runs only when the tab opens or the user presses Clean, at the cost of one session list.
- **User-managed:** pins (`pins.json`, the only copy of the session pins, at most 1000; `lib/session-pins.js`) and linked docs (`linked-docs.json`, the server copy of links made with `doc link` or on the board, at most 200 per session). They change only when the user pins, unpins, links or unlinks. The Storage Manager's Clean Orphaned removes the entries of sessions that no longer exist, so cck does not expire these files.
- **User-written:** `config.json`. cck writes only its `topBar`, `terminalTab` and `firstTab` sections, on the Toggle top bar and Toggle terminal style commands or the hub's Top bar, Terminal style and First tab settings (`lib/top-bar.js`, `lib/terminal-tab.js`, `lib/first-tab.js`), and refuses when the file does not parse.
- **Page zoom:** `page-zoom.json` (`lib/page-zoom.js`), the zoom of each site shown in a URL or app pane, `{"<origin>": {zoom, at}}`. It holds only the sites that are not at 100%, at most 2000; past that, the site changed longest ago goes first. No sweep and no age rule: a site's zoom is the user's choice, and it does not belong to a session. A reset removes the entry.
- **cck-generated, short-lived:** `agent-activity/`. The sweep in the `CLEANUP` region of `server.js` runs every hour. It deletes a session folder older than 2 days, or an empty one older than 30 minutes, and the board's approval answers (`_decision-*.json`) older than 30 minutes. It skips `agent-activity/_task-maps/`, because the plugin mod rewrites those files in place and the folder's mtime does not change.
- **Task-list mappings:** `agent-activity/_task-maps/<task list id>.json`, written by the plugin mod, maps each session that runs with `CLAUDE_CODE_TASK_LIST_ID` to `{project, updatedAt}`. The per-session rule below drops a session by `updatedAt`, and a file with no sessions left is deleted.
- **cck-generated, per session:** dispatch markers (`dispatched.json`), fork markers (`forks.json`, the same store, for forks started from the board), pane layouts (`panes.json`, keyed by session with an `updatedAt` per layout and at most 50 panes each, with the session's tab row: the order, groups and splits; a layout with no panes left stays until this sweep, so its pane ids are not reused), add-on records (`addon-relay/<sid>/<add-on id>.json`, what the agent and the user sent through an add-on's contract, and `unsettled.json` beside them, the last number of unsettled items of each add-on, both by file age as the reviews), the values of add-on settings that a session has (`addon-settings.json`, by session and add-on with an `updatedAt`, under the same rules as the add-ons; the values of a project and of every session are user config and never expire), session add-ons and the rail order (`addons.json`, keyed by session with an `updatedAt`, at most 20 each; the `global` list, and the project lists in `addon-projects.json`, at most 100 projects, are user config and never expire, also when a project's folder is gone; a session with an add-on skips the age rule, so it goes with its transcript, or when it is not in the newest 500 sessions (`MAX_SESSIONS`), and one with only an order follows both rules; an add-on's server log, `addons/<id>.log`, is rewritten on each start and deleted once no entry and no server the board runs names it, on the next change to either file; the sweep's write stops the server of each expired session add-on), reviews (`reviews/<session id>/<ts>.md`, plus a `<ts>.pending` marker until the doorbell mod acks the review), the New session dialog's images (`attachments/<session id>/<ts>-<rand>.<ext>`, at most 10 MB each, swept like reviews), show indexes (`show/<session id>/index.json`, swept like reviews; each post rewrites the file, so its age is the age of the last post) and context status (`context-status/<session id>.json`, written by the plugin mod). They live as long as the session's transcript, so an idle session keeps its context, cost and prompt-cache row. The rest of this doc covers them.
- **cck-generated, per project:** worktrees (`worktrees.json`). See [Worktrees](#worktrees).
- **cck-generated, live state:** each holds only what is live, so it needs no sweep.
  - `terminals.json`: the open terminals and the ones still waiting to restore, at most `maxSessions` (`lib/terminal.js`). `CCK_TERMINALS_FILE` moves it out of `.cck`; a file there is the tester's to delete.
  - `<hub dir>/kept-terminals/<hash>.json` (outside `.cck/`; `HUB_KEPT_TERMINALS`, `lib/terminal-backends.js`): the terminals in a terminal backend, at most `maxSessions`. The board removes it when it lists none. A test board picks another backend server with `CCK_TERMINAL_SERVER`.
  - `server.json` and `terminal-tokens/<port>.json`: one per running board, and a second one for its port at the hub while it has terminals in a terminal backend. The server removes its own when it exits, and at start removes token files of boards that no longer run.
- **Swarm plugin:** `swarm/<list id>/` holds one swarm's `swarm.json`, `swarm.db` and worker specs, written by the opt-in `swarm` plugin, not by cck. Each `/swarm` start (`scripts/start.mjs`) deletes the folders with no file written for `cleanupPeriodDays` (default 30 days). The cost is one directory listing and a stat per file, on a start only.
- **Outside `.cck/`:** the files of show claims (`<session scratchpad>/.cck/show/<post id>.md|html`) live in Claude Code's scratchpad under the OS temp dir, so they go with the scratchpad and cck does not sweep them. Their index is under `.cck/show/`, below.
- **Per user, `~/.claude-code-kanban/addon-ports.json`:** the ports of the add-ons and the servers that boards started for them, over all config dirs (`lib/addon-ports.js`). `CCK_ADDON_PORTS_FILE` moves it; else, with `CCK_TERMINALS_FILE` set, it is beside that file. A port row lives as long as its add-on; when the add-on or the config dir goes, the row stays as `gone`, at most 200, so an add-on that comes back gets its port and its saved drafts. A server row goes when the server stops, or at the next start of a board on that config dir. It is written on a change of `addons.json` that moves a port, and on a server start or stop, so it needs no sweep.
- **Scratchpads app:** `scratchpads/history.json`, written by the Scratchpads hub app (`extensions/scratchpad`), not by cck. It holds the 50 pads opened last, so it needs no sweep.
- **Caches:** `session-cache.json` is rebuilt cold when it passes 8 MB (`lib/session-cache.js`).
- **Installer:** `plugin/`, a copy of the plugin, replaced on each `--install`.

## Rule for per-session data

`lib/retention.js` drops an entry when, after a one-hour grace period:

1. the session's transcript is gone, or
2. the entry is older than Claude Code's `cleanupPeriodDays` (read from `<config dir>/settings.json`, default 30 days).

Claude Code deletes transcripts on the same schedule, so cck never keeps state for a session that no longer exists. The user sets one retention value, not two.

- **Known transcripts** come from `scanTranscripts()`: the `.jsonl` names under `projects/*/`, read with async directory listings, with no stat and no parse. It does not use the session metadata cache, because that cache only updates when a board asks for sessions, so it can miss new transcripts while no board is open. When the list is empty (no `projects/` dir, or a failed read), the transcript check is skipped, so a bad read cannot delete everything; the age check still runs.
- **Grace period:** a started session writes its transcript a moment after cck records it, and a review folder exists a moment before its file. Entries younger than one hour are never dropped.
- **Resume:** `dispatch resume` sets a marker's `at` to now, so a resumed session's marker ages from the resume, and it writes a marker for a session that had none. Both stay under the same cap and sweep.
- **Cap:** for users who keep transcripts forever, `dispatched.json` and `forks.json` each keep only the newest 500 entries and `context-status/` the newest 2000 files by mtime (`MAX_CONTEXT_STATUS`). Past 2000 sessions in the retention window, the oldest idle ones lose their context status before their transcript goes.

## Groups

The sweep takes a session member out of its group when its transcript is not in `scanTranscripts()`, it does not run in the terminal, and it is not pinned. A member has no timestamp, so the grace period is one sweep: the member is taken out only when the previous sweep found it dead too (the set lives in memory, so a board restart starts it again). Project members stay. When the scan finds no transcripts, nothing is dropped.

A group the sweep empties is removed when no child group is left, and so is a parent it empties in the same pass. A group that was empty before the sweep stays, because the user may have made it to fill later. Each `/swarm` start adds one transient group, which the board deletes once none of its sessions shows as active; this rule removes it if no board did.

## Worktrees

`lib/worktrees.js` maps a project path to `{repo, name, at}` when the path is a linked worktree. The board folds a worktree into its repo in `/api/projects` and in the project filter. Claude Code deletes worktrees but keeps their transcripts, so the mapping must outlive the checkout:

- A hit comes from the `.git` pointer file and is saved at once. A saved hit is answered without reading the disk.
- A path in a subfolder of a worktree resolves too: the lookup walks up from the path the way git finds its repo, and stops at the first `.git`. A directory `.git` (an ordinary checkout) or a submodule pointer is a miss.
- On the way up, a saved ancestor answers for its subfolders, so a subfolder of a gone worktree in any layout resolves when the board saw a session at that ancestor.
- When the `.git` file is gone, a path under `<repo>/.claude/worktrees/<name>` (where `claude -w` puts it) still resolves, subfolders included. This covers worktrees deleted before the board saw them.
- A miss stays in memory only.

The sweep drops an entry when, after the one-hour grace period, no project dir under `projects/` with that path's encoded name holds a transcript. Claude Code deletes transcripts after `cleanupPeriodDays`, so this rule also applies that limit. When the scan finds no transcripts, nothing is dropped.

## The sweep

`runRetention()` in the `CLEANUP` region runs 5 minutes after startup, after the startup scan and prewarm, and then every hour.

- It uses async `fs.promises` calls, so the event loop keeps serving requests while it waits on the disk.
- Its cost is one directory listing per project plus one pass over the entries cck stores. It never opens a transcript.
- It writes `dispatched.json`, `forks.json`, `panes.json`, `addons.json`, `addon-settings.json` and `groups.json` only when an entry was dropped, and logs one `[retention]` line only when something was removed.
- Errors are caught per entry and per run; a failed run waits for the next one.

## Adding a store

For new per-session state, key it by session id, give each entry a time (`at`, or the file's `mtime`), and add it to `runRetention()` with the same `{known, maxAgeMs}` options. Update the list above in the same change.
