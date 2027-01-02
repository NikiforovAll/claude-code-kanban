# Build an add-on

An add-on is one HTML page and a small server that serves it. The board frames the page by its URL, so any stack works; this guide uses Node with no dependencies. The build is done when the theme check passes, the server answers 200 and `addon add` printed an id.

## 1. Write the server and the page

Put them in a folder of their own, outside the project when the add-on serves more than one project:

```js
// server.js: node server.js [port]
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const port = Number(process.env.PORT || process.argv[2]) || 4100;
const FILES = {
  '/': [fs.readFileSync(path.join(__dirname, 'index.html')), 'text/html'],
  '/cck-addon.js': [fs.readFileSync(path.join(__dirname, 'cck-addon.js')), 'text/javascript'],
};
http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (!Object.hasOwn(FILES, pathname)) return res.writeHead(404).end();
  const [body, type] = FILES[pathname];
  res.writeHead(200, { 'Content-Type': type }).end(body);
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/`));
```

The server binds to `127.0.0.1` and sends its pages with no `X-Frame-Options` or `frame-ancestors` header, so the board can frame them.

## 2. Read the context from the URL

Without a contract (step 7) or settings (step 6), the URL is the page's only input from the board. The page reads the values the board filled in, such as `?cwd={cwd}`, from `location.search`, and passes them to its server on each request. One server serves the page of every session that starts it the same way, so each request carries its session or folder, and the server keeps no "current" one.

`{cwd}` is the folder where the session is now: it changes when the session goes to another folder or into a worktree. `{project}` is the folder where the session started, and stays. An add-on that searches the project's folder uses `{project}`, because `{cwd}` can be in another repo.

## 3. Take the board's theme

Style the page with the variables of the HTML contract in [the show skill](../../show/SKILL.md#html-contract), in its flat style. Set fallback values for them in `:where(:root)`, and set `:root { color-scheme: var(--color-scheme, light dark); }` so scrollbars and form controls follow the board, not the OS. Scrollbars still take the OS shape, so copy the board's thin scrollbar:

```css
::-webkit-scrollbar { width: 6px; height: 6px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: var(--color-border); border-radius: 3px; }
::-webkit-scrollbar-thumb:hover { background: var(--color-text-muted); }
```

Apply the board's values from its message, which it sends on each load and each theme change:

```js
addEventListener('message', (e) => {
  if (e.source !== parent || e.data?.type !== 'cck-show:tokens') return;
  for (const [k, v] of Object.entries(e.data.tokens)) document.documentElement.style.setProperty(k, v);
});
```

## 4. Hand back the board's keys and focus

While the page has focus, it gets every key press, so the board's and the hub's keys stop working, and the board cannot tell that the page has focus. Copy `scripts/cck-addon.js` of this skill into the add-on, as it is, load it with a `<script>`, and call this at the end of the page's script:

```js
CckAddon.keys({ own: 'K, D, 1 to 6', scroll: 'main' });
```

The page then hands back the keys the board wants, and only those.

- `own` names the page's letter and digit keys. Leave it out when the page has none. Browser extensions such as Vimium take plain keys before the page, except while a text field has the focus. So with `own`, a hidden read-only field takes the focus when nothing else needs it, and a screen reader says the text. In a key handler, match `input:not([readonly])` when you skip text fields, because the hidden field is an `input`.
- `scroll` goes with `own`: the selector of the element that Page Down, Space, Home and End scroll.
- `plain` lists the plain keys the page gives to the board, by default `\`, `|`, `[`, `]`, `{` and `}`: they move between tabs, split them and toggle the sidebar. To use one in the page, pass a list without it.

For the page's own keys, use letters, digits, arrows, Enter, Space, Tab and Escape. Leave combinations with Ctrl, Alt or Meta to the board and the hub: a press they claim never reaches the page's handlers. When the page needs a combination, check that it is free: the `keys` of the `hub:hostKeys` message are the exact list for this user, so log them in the page. What each key does: [Kanban](https://nikiforovall.blog/claude-code-kanban/reference/keyboard-shortcuts/), [hub](https://nikiforovall.blog/claude-code-hub/reference/shortcuts/).

`CckAddon.keys()` also hands back Ctrl+Tab, the board's strip of recent sessions, and tells the board when Ctrl is released. It says so with `releases: true` in its `hub:hostReady` message. The board claims Ctrl+Tab only from a page that sends it, so with an older copy of `cck-addon.js` the key does nothing on the board while the page has the focus: copy the helper again. A hub app in a pane needs no helper: the hub's SDK does the same. In a page with its own key relay, do not send `releases: true` unless it also posts `{type: 'hub:hostKey', release}`, where `release` is `'key'` (Ctrl went up), `'blur'` (the page lost the focus) or `'lost'` (a key came without Ctrl).

## 5. Push updates

When the content follows files, the server watches them (`fs.watch`) and pushes each change to the page over server-sent events (`text/event-stream`), and the page updates in place. A push costs nothing while nothing changes; the board unloads a rail page hidden for a minute, but a hidden tab keeps running.

## 6. Write the addon.json

Put an `addon.json` in the folder. When an agent uses the add-on, give it an `agent` text: when to use the add-on, what to send, and what to do with the answers, or the skill that says so. It holds at most 600 characters and takes the URL's placeholders. `addon add` and `addon list` print it.

`place` is where the add-on shows when it is first added: `rail`, a button that opens the page in a side panel, or `pane`, a tab of the session. Always set it, by the rule at the top of the skill: a page to glance at goes on the rail, a page to read or work in goes in a tab. Without it, the add-on goes on the rail. The user can move it, and a later add keeps that place.

`icon` is what the button or the tab shows: one or two characters, or the path of an SVG file in the folder, such as `icon.svg`. Without it, the first letter of the title shows. Kanban draws the SVG at 13 px in one color, that of the text around it, so draw a line icon: `viewBox="0 0 24 24"`, a stroke of 2, `currentColor`, no text and no small detail. The file is at most 16 KB and needs `xmlns` and `viewBox`. When Kanban cannot use it, `addon add` prints `Icon not used:` with the reason. The entry holds a copy; section 10 says how to update it.

```json
{ "manifest": 1, "kind": "addon", "id": "review", "title": "Review", "icon": "icon.svg", "url": "http://localhost:4100/?session={sessionId}", "run": "node server.js", "place": "pane",
  "agent": "Send each finding as one `finding`. When the user has answered, fix the accepted ones." }
```

### Settings

A value that the user or the agent chooses, such as a folder or a view, is a setting. The board saves it outside the add-on, so it stays after a remove and a new add.

```json
"url": "http://localhost:4100/?session={sessionId}&notes={notes}",
"settings": [
  { "key": "notes", "type": "folder", "label": "Notes", "help": "The folder with your notes.", "required": true },
  { "key": "view", "type": "choice", "label": "View", "default": "list", "scopes": ["session", "global"],
    "options": [{ "value": "list", "label": "List" }, { "value": "board", "label": "Board" }] }
]
```

- `type` is `boolean`, `choice` (2 to 6 `options`), `text` or `folder`. `text` and `folder` are one line of at most 500 characters. A `folder` is a full path. The board does not check that the folder exists, so the page says when it does not.
- `boolean` and `choice` need a `default`. `text` and `folder` can have one, or `"required": true`: an add with no value is then refused. An optional one with no value is empty.
- `scopes` limits where a value can be set: `session`, `project`, `global`. Without it, all three. The session's value wins, then the project's, then the one of every session, then the default.
- A project value belongs to the folder where the session started. For a linked worktree, it is the main repo, so all worktrees of a repo share the value. This folder can differ from `{cwd}`.
- `{key}` in `url` takes the value, URL-encoded. A name in `url` that is not a setting or one of the board's own is an error. A change of a setting that is in `url` loads the page again. The page gets the other ones with no reload.
- Do not use a setting for a secret. The board saves values as plain text, prints them in `addon list` and puts them in the URL.

The page reads and changes its settings with `cck-addon.js` from step 4, with or without a contract:

```js
const addon = CckAddon.connect();
addon.onSettings(({ view }) => draw(view)); // now, and after each change
button.onclick = async () => {
  const r = await addon.setSettings({ view: 'board' });
  if (!r.ok) showStatus(r.errors[0].message);
};
```

`setSettings` sets the value for the session that the page shows, and counts as the user's choice. So the board takes it only just after a click or a key press on the page. An empty value (`''`) clears the session's value. The result has the value now in use and where it comes from: `{ok: true, values: {view: {value: 'board', from: 'session'}}}`.

`onSettings` also gives the saved value of each scope, for a page that shows where a value comes from: `onSettings((values, layers) => …)`, with `layers` such as `{view: {session: 'board', global: 'list'}}`. A scope with no value is not in it. The function also runs when only `layers` changes, such as a new value for every session under the session's own.

The user sees and changes the values in the board's Settings window: right-click the add-on's icon or tab, or the Settings button in its header. `addon.openSettings('view')` opens the window at that setting, and `addon.openSettings()` opens it at the first one. It needs a click or a key press too. Use it in place of your own form, for example when a folder is missing.

Call `connect` once and use the result for the settings and the contract.

## 7. Talk to the session

Skip this when the page only shows things. An add-on talks to a session through a contract: the agent sends data and requests, the user answers on the page, and the board checks both, stores them for each session and delivers the answers. Your server needs no files and no watcher for it, and no route unless you use `unsettled`. Add a `contract` to the `addon.json`:

```json
"contract": {
  "version": 1,
  "data": { "type": "object" },
  "inputs": {
    "finding": { "description": "One finding of the reviewer", "actions": ["decide"], "schema": { "type": "object", "required": ["title"], "properties": { "title": { "type": "string" } } } },
    "question": { "description": "A question for the user", "actions": ["reply"], "schema": { "type": "object", "required": ["text"], "properties": { "text": { "type": "string" } } } }
  },
  "actions": {
    "decide": { "description": "Fix or skip", "schema": { "type": "object", "required": ["choice"], "properties": { "choice": { "enum": ["fix", "skip"] } } } },
    "reply": { "description": "The user's reply", "schema": { "type": "object", "required": ["text"], "properties": { "text": { "type": "string" } } } },
    "close": { "description": "The user is done" }
  }
}
```

- `data` is the JSON Schema (draft-07) of what the page shows all the time. Leave it out when there is none.
- `inputs` are the kinds of request the agent can send, each with its own schema. Its `actions` are what the user can answer with. Leave `inputs` out when the agent asks nothing.
- `actions` are what the page can send. One that an input lists always answers a request, and one that no input lists never does. An action with no `schema` takes no data.
- `unsettled` is optional: a path on your server, such as `/unsettled`, that says how many items wait for the user (only for an add-on with `run`). The board shows the number on the add-on's tab and a mark on its rail icon. After each change of the record, the board sends `POST` with JSON `{sessionId, record}` there, and the server answers `{"count": 2}`. Count from that record only, with the same rule as the page, and answer fast. 0 shows nothing. Send no titles or other text.
- At most 20 inputs and 20 actions, each with a `description` of at most 200 characters.
- Not allowed in a schema: `pattern`, `patternProperties`, `format`, and a `$ref` that does not start with `#`. The contract holds at most 8 KB. After a change, run `addon add --manifest` again.

Connect with `cck-addon.js` from step 4:

```js
const addon = CckAddon.connect();
addon.onState(({ sessionId, record }) => render(sessionId, record));
addon.onAvailable((yes) => showOffline(!yes)); // false outside the board, or with no contract
button.onclick = async () => {
  const r = await addon.push([{ action: 'decide', request: 'r1', data: { choice: 'fix' } }]);
  showStatus(r.ok ? (r.delivered ? 'Sent' : 'Saved, not delivered') : r.errors.map((e) => `${e.at} ${e.message}`).join('\n'));
};
```

- `record` is `{ rev, data, requests: { <id>: { state, input, data, push?, response? } }, pushes }`. A request's state is `open`, `answered` or `withdrawn`. Draw the page from it each time, and pick how to draw a request by its `input`.
- A page on the rail can stay when the user goes to another session. The next state then has another `sessionId`, so key what the user typed by it.
- Call `push` from the click handler, with all answers in one call. With `delivered: false`, offer a button that calls `addon.deliver(r.push)`.

To let the user delete something for good, the page asks your own server, and the server posts to the board: `POST <CCK_URL>/api/addons/<id>/relay/<session>` with `{"rev": 7, "remove": {"requests": ["r1"], "items": [{"push": "p3", "item": 0}]}}`.

- A request takes its answer with it, and a push goes with its last item. An item that is not delivered yet never reaches the session. A delivered one is only gone from the record.
- `rev` is the one of the record that you read. `items` needs it, and with it no update of yours, such as one of `data`, writes over a newer record. 409 `changed`: read it again. 409 `busy`: a push is on its way to the session, so try again.
- The agent can still send a request about something deleted. Keep the deleted ids in `data`, in the same `POST`, and do not show or count those requests.

The agent reads the contract and an example file with `addon describe`, sends with `addon send`, and reads the record with `addon read`. The user's answers arrive as a prompt that names a file.

## 8. Fit the dock

The dock is a narrow column at the side of the session, as tall as the page, and the user drags its width. A tab is as wide as the board. Lay the page out in normal flow that wraps to any width, and let the body scroll.

## 9. Verify the theme

Run the static check, `scripts/theme-check.mjs` in this skill's base directory, on the page, and fix every error before you register it:

```bash
node <skill base dir>/scripts/theme-check.mjs <folder>/index.html
```

It fails on a literal color (hex, `rgb()`, `hsl()`, `oklch()`, a named color) in CSS, a `style` attribute, an SVG `fill` or `stroke`, or a JS string, and on a page with no `cck-show:tokens` listener. It warns on a variable that is not a board token, a token with no fallback, a literal font, a missing `color-scheme`, and a missing `::-webkit-scrollbar` rule. A literal color is allowed only as a token's fallback in `:where(:root)`. For a shade, mix a token: `color-mix(in srgb, var(--color-accent) 14%, transparent)`.

A pass does not prove the page follows the theme. The check reads one file, so it does not see colors built at runtime (`'#' + hex`, colors from the server), linked stylesheets, library CSS, canvas or images. Keep those on tokens too, and when the page has any of them, open it on the rail and switch the board between light and dark.

## 10. Run and register

1. Start the server where the user can see and stop it, such as a tmux window, or ask the user to start it.
2. Check that it answers 200: `curl -s -o /dev/null -w '%{http_code}' http://localhost:4100/`.
3. Stop the server you started in step 1. A port that answers is taken, so the add-on would get another one.
4. Register it with `claude-code-kanban addon add "<url>" --title <t> --run "<start command>" --cwd <server folder>`, so the board starts the server when the add-on opens, also after a restart. With an `addon.json`, use `claude-code-kanban addon add --manifest <folder>` instead. Add `--global` when the user asked for every session. The server must listen on the port in `PORT`: the port in `url` is only the one the add-on prefers, and when it is taken, the board gives the add-on the next free one and the command prints it. A page that needs its own address reads `location`. The server also gets `CCK_URL`, the board's address for the CLI, and `CCK_ADDON_ID`, but not the board's terminal token.
   After a change to `addon.json` or the icon file, run the same command again: it updates the add-on in every session and project that has it. A restart of its server from the hub's app launcher does so too.
5. Tell the user where it is: on the rail, or in a tab.

To work on the server by hand after that, start it on the port that `addon list` prints. The board then shows "Another program uses port 4100", and **Show anyway** loads your server until the board stops.
