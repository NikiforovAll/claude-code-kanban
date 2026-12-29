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
const page = fs.readFileSync(path.join(__dirname, 'index.html'));
http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(page);
  res.writeHead(404).end();
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/`));
```

The server binds to `127.0.0.1` and sends its pages with no `X-Frame-Options` or `frame-ancestors` header, so the board can frame them.

## 2. Read the context from the URL

Without a contract (step 7), the URL is the page's only input from the board. The page reads the values the board filled in, such as `?cwd={cwd}`, from `location.search`, and passes them to its server on each request. One server serves the page of every session that starts it the same way, so each request carries its session or folder, and the server keeps no "current" one.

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

While the page has focus, it gets every key press, so the board's keys (Alt+Enter to expand, Alt+W, Alt+↑/↓, the terminal and hub keys) stop working, and the board cannot tell that the dock has focus. Put this script in the page, as it is. The board sends the presses it wants (`hub:hostKeys`), the script hands only those back, and it reports focus so the dock lights up. The `hub:hostReady` line tells the board that its keys come back, so a tab can give the page the keyboard:

```js
let boardKeys = new Set();
let board = null;
const sigs = (e) => {
  const mods = [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', e.metaKey && 'meta'].filter(Boolean).join('+');
  return [e.code && `${mods}|c:${e.code}`, e.key && e.key !== 'Unidentified' && `${mods}|k:${e.key.toLowerCase()}`];
};
addEventListener('message', (e) => {
  if (e.source !== parent || e.data?.type !== 'hub:hostKeys') return;
  board = e.origin;
  boardKeys = new Set(e.data.keys.map((k) => sigs(k).find(Boolean)));
  parent.postMessage({ type: 'hub:hostReady' }, board);
});
addEventListener('keydown', (e) => {
  if (!board || !sigs(e).some((s) => boardKeys.has(s))) return;
  e.preventDefault();
  parent.postMessage({ type: 'hub:hostKey', key: e.key, code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey }, board);
}, true);
for (const on of [true, false]) addEventListener(on ? 'focus' : 'blur', () => parent.postMessage({ type: 'cck-show:focus', on }, '*'));
```

## 5. Push updates

When the content follows files, the server watches them (`fs.watch`) and pushes each change to the page over server-sent events (`text/event-stream`), and the page updates in place. A push costs nothing while nothing changes; the board unloads a rail page hidden for a minute, but a hidden tab keeps running.

## 6. Write the addon.json

Put an `addon.json` in the folder. When an agent uses the add-on, give it an `agent` text: when to use the add-on, what to send, and what to do with the answers, or the skill that says so. It holds at most 600 characters and takes the URL's placeholders. `addon add` and `addon list` print it.

`place` is where the add-on shows when it is first added: `rail` (the default) is a button beside the terminal, `pane` is a tab of the session. Use `pane` when the page needs the width of a tab. The user can move it, and a later add keeps that place.

```json
{ "manifest": 1, "kind": "addon", "id": "review", "title": "Review", "url": "http://localhost:4100/?session={sessionId}", "run": "node server.js", "place": "pane",
  "agent": "Send each finding as one `finding`. When the user has answered, fix the accepted ones." }
```

## 7. Talk to the session

Skip this when the page only shows things. An add-on talks to a session through a contract: the agent sends data and requests, the user answers on the page, and the board checks both, stores them for each session and delivers the answers. Your server needs no files, no watcher and no route for it. Add a `contract` to the `addon.json`:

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
- At most 20 inputs and 20 actions, each with a `description` of at most 200 characters.
- Not allowed in a schema: `pattern`, `patternProperties`, `format`, and a `$ref` that does not start with `#`. The contract holds at most 8 KB. After a change, run `addon add --manifest` again.

Copy `scripts/cck-addon.js` of this skill into the add-on, load it with a `<script>`, and use it:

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

The agent reads the contract and an example file with `addon describe`, sends with `addon send`, and reads the record with `addon read`. The user's answers arrive as a prompt that names a file.

## 8. Fit the dock

The dock is a narrow column beside the terminal, as tall as the terminal, and the user drags its width. A tab is as wide as the board. Lay the page out in normal flow that wraps to any width, and let the body scroll.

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
3. Register it with `claude-code-kanban addon add "<url>" --title <t> --run "<start command>" --cwd <server folder>`, so the board starts the server when the add-on opens, also after a restart. With an `addon.json`, use `claude-code-kanban addon add --manifest <folder>` instead. Add `--global` when the user asked for every session. The server reads its port from `PORT`. It also gets `CCK_URL`, the board's address for the CLI, and `CCK_ADDON_ID`, but not the board's terminal token.
4. Stop the server you started in step 1, so the board's run owns the port, then tell the user where it is: on the rail, or in a tab.
