# Session states

How the board decides what state a session is in, and how the sidebar card and the session picker draw each state. The server computes the signals; the client maps them to the Active filter, the card classes and the dots.

Change a signal, a window, the filter or a drawn state, and update this doc in the same change.

## Signals

The server builds these fields on every session object (`buildSessionObject` and the agent pass in `/api/sessions`, `server.js`).

"Written" below means the transcript's size or inode changed (`transcriptActivityMs`). A new mtime alone is not a write, because other processes set it without writing (#50). An append of only lines with no `timestamp` is not a write either: Claude Code adds such a block (`cost-state`, `last-prompt`, …) when the session exits, so closing a terminal does not wake its card.

| Field | True when | Window |
|---|---|---|
| `hasMessages` | The transcript is larger than 1000 bytes. A session without messages is never active. | none |
| `pending`, `inProgress` | Counts of tasks with that status. They say what was planned, not what runs, so no state uses them. | none |
| `hasRecentLog` | The live-session registry marks the session `busy`, however old the transcript is; or the transcript was written in the window **and** the registry does not mark it `idle`. See [session-scanning.md §3b](session-scanning.md#3b-cheap-probe-on-filteractive). | `SESSION_STALE_MS`, 5 min |
| `hasRecentActivity` | The transcript was written in the grace window, or `hasRecentLog`. The grace window ignores registry-idle, so a session stays listed for 2 min after its turn ends. | `SESSION_GRACE_MS`, 2 min |
| `hasRunningAgents` | A subagent has `status: 'active'` and is fresh (teams skip the freshness check). Idle agents never count. | `AGENT_TTL_MS`, 60 min |
| `hasWaitingForUser` | A `_waiting.json` marker exists (permission prompt or question), and the transcript did not move on after it. | `PERMISSION_TTL_MS`, 30 min; resolved when the log is written more than `WAITING_RESOLVE_GRACE_MS` (15 s) after the marker |
| `hasActiveAgents` | `hasRunningAgents` or `hasWaitingForUser`. | as above |
| `unread` | A `_stop.json` marker exists (the plugin's mod writes it when a main turn completes; opening the session deletes it), and the transcript did not move on after it. | resolved when the log is written more than `WAITING_RESOLVE_GRACE_MS` (15 s) after the marker |

When the transcript is older than `AGENT_STALE_MS` (30 min), the server skips the agent check for a non-team session. The waiting check still runs.

`/clear` and `/resume` keep the claude process and its registry file and change the file's `sessionId`. When a registry read shows a pid with a new id, the server marks the id that pid had before as replaced (`noteReplacedSessions`, `lib/live-sessions.js`). A replaced session has `hasRecentLog` and `hasRecentActivity` false, so its card leaves Active at once, not after the recency windows. The mark is kept for `SESSION_STALE_MS` and goes when the id shows in the registry again. It is in memory: a board that starts after the `/clear` falls back to the windows. The embedded terminal follows the same change: it moves to the new id once that id has a transcript, so the terminal icon goes to the new card.

The client adds one more signal. `isSessionLive` (`public/app.js`) is `hasRecentLog` with a transcript write in the last `LIVE_INDICATOR_MS` (10 s).

### Reported status (OSC 7501)

A session in the board's embedded terminal can say what it is doing with the [Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status) (OSC 7501, revision 0.4). Claude Code 2.1.295 and later sends it, but only after the terminal answers its `OSC 7501 ; ?` query before the DA1 reply. So the terminal host answers it, with no viewer attached and before the board's xterm answers DA1: it finds the query in each raw PTY chunk (`answerQueries` in `lib/terminal.js`, also across chunk borders) and writes the reply before the bytes go to a viewer, because the headless xterm that sees every PTY byte (`watchProgramStatus`) parses on a later tick. `lib/program-status.js` parses and checks each report and keeps the records. A record is replaced whole by each report. `clear` removes a record and the records under it. OSC 133 `A` and claude's exit drop `working` and `blocked`. RIS drops all records.

Each terminal reports one summary, `{state, kind, app, msg}` (plus `seen: true` for a done or error the user opened): the record that needs the most attention (blocked, then working, then done or error, then idle; the newest wins a tie). `msg` loses bidi and invisible format characters and is cut to 160 characters. `progress` is parsed and checked but left out of the summary: Claude Code sends the share of its task list that is done, which the card's task bar already draws, so a change in it sends nothing. It rides `terminals-update` and `/api/terminals` as `programStatus`, next to `awaitingTrust`, and reaches cck only when the summary changes, not on each report. The client keeps it in `reportedStatus`.

The sidebar card draws the summary in its footer, in place of the time, which moves to the tooltip: a kind chip for `blocked` (Permission, Question, Sign-in), the `app` when it is not claude-code, and the `msg` on one line (the full text on hover). With no chip and no `msg` the footer shows the time. The picker row draws the kind chip after the session name. The hub's "Live status on session cards" setting (`cardStatus`, on by default) turns the footer summary off; the card then shows the time, and the drawn states below still follow the summary. A reported `done` draws the unread bar and `error` a danger bar until the user opens the session; the open session counts as seen. Opening it posts `/api/sessions/:id/read`, which also sets `seen: true` on the terminal's summary (`markStatusSeen`), so the mark holds across reloads and board tabs. The next done or error clears it, and so does a reset of the terminal.

The board's HUB_INTEGRATION region publishes `attention.changed` with the blocked sessions (`{blocked: [{id, name, kind}]}`, 20 at most, no `msg`), deduped inside the 150 ms publish debounce. The hub draws it as a title count, the app badge, a toast and a desktop notification. It takes the first payload as what already waited, so the board also sends an empty list once its terminals are loaded.

On a terminal that runs on Windows' own ConPTY (`systemConpty`, set by `spawnPty`), the first `OSC 7501 ; ?` query starts one 3 s timer. With no report by then, the terminal gets `statusSilent`, which rides `terminals-update`, and the board shows one hint per page to set Terminal host to Bundled; "Don't show again" keeps it off (`silent-status-hint` in local storage).

While a session has a summary, it wins over the hook and transcript signals for the drawn state: Waiting is `blocked` (or the trust dialog), Working is `working`, and Live needs `working` too. Every other state draws from the signals above as before. A session outside the board's terminal, a Claude Code before 2.1.295, or one with `CLAUDE_CODE_DISABLE_TERMINAL_TITLE` set reports nothing and draws from the signals alone.

On Windows the reply reaches claude only through the ConPTY that node-pty bundles (the terminal's `conptyDll` setting: the hub's Terminal host setting, which the hub passes at spawn in `HUB_APP_SETTINGS` so restored terminals get it too, and the board page relays on a change). Windows' own ConPTY answers DA1 itself and drops the reply, so claude decides the terminal has no support.

## Active filter

A session is in the **Active** list when it has messages and at least one of these is true:

- `hasActiveAgents`;
- `hasWaitingForUser`;
- `hasRecentActivity`.

Open tasks do not count: a closed session with unfinished tasks leaves Active when the windows pass.

The server applies this rule on `?filter=active` (`/api/sessions`), and the client applies it again in `getFilteredSessions`. On both sides, some sessions skip the rule:

- pinned and sticky sessions, and the open session;
- sessions with a terminal running in the board.

The client also hides a session the user dismissed, for `DISMISS_TTL_MS` (24 h).

The server also writes the result on every session object as `active` (true for a session with a terminal running too), with or without the filter. The CLI's `session list`, `group list` and STATUS column read it, so the CLI keeps no copy of the rule.

The 24h project filter is a separate filter. It keeps sessions of projects with any transcript written in the last 24 h. Pinned and sticky sessions skip it. An explicit project filter still hides them.

## Drawn states

The client maps the signals to one state per session. The order matters: the first match wins.

| State | Rule (client) | Sidebar card | Picker dot |
|---|---|---|---|
| Waiting | `hasWaitingForUser`, or a reported `blocked` | `warm permission-pending`: yellow time and dot, waiting badge | `waiting`: yellow, filled |
| Live | `isSessionLive` | `warm`: green time and dot, pulse | `live`: green, filled |
| Working | `hasRecentLog` or `hasRunningAgents`, or a reported `working` (`isActiveSession`) | `warm`: green time and dot; agent badge and pulse when agents run | `active`: accent, filled |
| Just finished | `hasRecentActivity` and a transcript write in the last `JUST_NOW_MS` (1 min), nothing above (`isJustFinished`) | `warm idle just-finished`: soft green time and dot | `justFinished`: soft green, filled |
| Recently active, idle | `hasRecentActivity`, nothing above | `warm idle`: gray time and filled gray dot | `recent`: gray, filled |
| Inactive | none of the above | `stale`: muted time, hollow ring, card at 0.85 opacity | `idle`: hollow ring |

A stale card returns to full opacity on hover, when it is the open session, when the keyboard selects it, or when it is sticky.

The sidebar card and the picker row share a left bar (`.unread`, `.permission-pending`): pulsing yellow when the session waits on the user, else accent when it is `unread`.

The sidebar computes `warm`/`stale` and `idle` in `renderSessions` (`tempClass`, `idleClass`). The picker picks the state in `spState` and draws it with `spDotHtml`: a 14px `.sp-state` slot from `SP_STATES` sets the state color, and holds a dot, or the terminal glyph for a session with a terminal running in the board (`runningTerminals`). The slot keeps the names aligned. Rerenders go through `renderSessionViews`, which redraws the sidebar and the open picker.

Soft green is `--success-faded`, `color-mix(in srgb, var(--success) 35%, var(--text-muted))`, declared on the just-finished elements so it follows the theme's `--success`. It stays apart from the Working green in both themes.

The 1 min mark is a client-side boundary. No server update arrives when a session crosses it, and `fetchSessions` redraws only when the data changes. So `renderSessions` calls `scheduleJustFinishedExpiry`, which sets one timer for the next session to leave the Just finished state and redraws the sidebar, and the picker when it is open.

`formatDate` matches these steps: "just now" under `JUST_NOW_MS`, then "Nm ago".

The sidebar's `warm` rule does not include `hasRunningAgents`. A session that the registry does not mark `busy` and whose subagents run longer than 5 min with no write to the main transcript draws as `stale` in the sidebar, with the agent badge and pulse on it, while the picker shows it as Working.

The activity chips above the sidebar use `ACTIVITY_PREDICATES`: `waiting` counts `isWaitingSession`, `active` counts `isActiveSession` (Live and Working), and `terminal` counts sessions with a terminal running in the board. Just finished and Recently active, idle sessions are in no chip.

## Reach

`session map` (`lib/session-map.js`) gives each session a reach, which says what an agent can do with it. It is a CLI value; the board does not draw it.

| Reach | Rule | Action |
|---|---|---|
| `live` | `peerName` is set: the live-session registry has a named entry with a live pid | `SendMessage` to the name |
| `unnamed` | `running` is true and `peerName` is not: a live registry entry with no name | None for an agent |
| `stopped` | A session row with neither | `dispatch resume` |
| `starting` | A group member with no session row that `GET /api/dispatch` lists as running | Wait |
| `gone` | A group member with no session row and no running dispatch; listed only with `--all` | None |

The status column of the map is the badge rule (`sessionStatus`: `idle`, `active` or `wait`), and a group's `active/total` counts sessions whose status is not `idle` over all sessions of its subtree, as the sidebar's group count does. Two differences: `total` also counts `starting` members, and the map still counts a session that a browser dismissed.

## Constants

| Constant | Value | File |
|---|---|---|
| `SESSION_GRACE_MS` | 2 min | `server.js` |
| `SESSION_STALE_MS` | 5 min | `server.js` |
| `BUSY_MAX_AGE_MS` | 12 h | `lib/live-sessions.js` |
| `AGENT_STALE_MS` | 30 min | `server.js` |
| `AGENT_TTL_MS` | 60 min | `server.js` |
| `PERMISSION_TTL_MS` | 30 min | `server.js` |
| `WAITING_RESOLVE_GRACE_MS` | 15 s | `server.js` |
| `LIVE_INDICATOR_MS` | 10 s | `public/app.js` |
| `JUST_NOW_MS` | 1 min | `public/app.js` |
| `RECENT_PROJECT_HOURS` | 24 h | `public/app.js` |
| `DISMISS_TTL_MS` | 24 h | `public/app.js` |

## Session Inbox dialog

`inboxState()` in `public/app.js` maps the same signals to one state: waiting, else working, else unread (`sessionBarClass`), else idle (`running`) or closed. `public/inbox.js` then groups the rows: an idle or closed session whose last reply waits for the user (`replySummary()` in `lib/inbox.js`) joins the waiting group. A reply waits when its last three paragraphs hold a question to the user, or they or its first paragraph hand a decision or a step over in a statement ("yours to do", "waits for your OK", "tell me when …, and I'll …"). A list counts with the paragraph above it. Quoted text and polite offers ("Want me to also …?", "Anything else?") do not count. An offer to do more in other words still counts, because the text does not show whether the task is done. A reply the user has answered does not wait. Neither does a snoozed one: the browser keeps the id of the reply per session (`inbox-snoozed`), so the next reply counts again. A reply the user marked as waiting (kept in the same list, as `inbox.markId()`) counts whatever it says, also in an unread session; `inbox.switchOf()` gives what <kbd>Ctrl+S</kbd> does to a row. A permission or question prompt (`isWaitingSession`) always counts.

A reply sent from the Inbox marks the reply it answers (`ibSent`), and `inbox.isSent()` shows that session as working while its last reply is still that one, for at most 60 s (`INBOX_SENT_MS`). So a list or a last message read before Claude Code wrote the prompt does not put the session back in the waiting group. A permission or question prompt still counts.

The Inbox sends with `POST /api/terminal/paste/:id` and `onlyIfEmpty: true`. `submitReply()` in `lib/terminal.js` then reads the prompt box from the headless screen (`lib/prompt-box.js`) and answers 409 with a `reason`: `draft` when the box has text, `dialog` when no box shows, `ended` when Claude exited. Claude Code draws placeholders and suggestions dim, so only other text counts. A reply waits until one second after the last text the board sent to that box (a reply, a paste, dictation), because the screen does not show it at once. A paste without the flag, such as the hub's voice text, skips these checks.

The count on the Inbox button in the Sessions header is the size of that waiting group: `refreshInboxCount()` runs the same `inboxState()` and `inbox.markOf()` over the rows the Inbox lists, whatever the sidebar's filters show. It runs after each session list, and on a snooze or a mark, a dismiss and a terminal status change. See `docs/session-scanning.md` for what it reads.
