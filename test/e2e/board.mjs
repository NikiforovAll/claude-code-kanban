// A scratch board with the terminal on, a stand-in for claude, and add-on pages of another origin.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { probe } from './probe.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const CCK_ADDON = path.join(ROOT, 'plugin/plugins/claude-code-kanban/skills/addon/scripts/cck-addon.js');
const SDK = path.join(ROOT, 'test/vendor/claude-hub-sdk.js');
const WINDOWS = process.platform === 'win32';

// playwright-core is not a dependency of cck: PLAYWRIGHT_CORE is the folder of a copy, else the hub's, one folder up.
// CHROME_PATH is a Chrome to run, else the installed one.
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || path.join(ROOT, '../node_modules/playwright-core'));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(fn, what, ms = 15000) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e.message;
    }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
    await wait(50);
  }
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

const transcriptLine = (sessionId, cwd) =>
  `${JSON.stringify({ type: 'user', uuid: crypto.randomUUID(), sessionId, cwd, timestamp: new Date().toISOString(), message: { role: 'user', content: 'hello' } })}\n`;

// Keeps claude's live registry entry, echoes its input to `keys.log`, and on /clear swaps its session id as claude does.
function writeStandIn(dir, projectDir, cwd) {
  const bin = path.join(dir, 'bin');
  const js = path.join(bin, 'claude.js');
  fs.mkdirSync(bin);
  fs.writeFileSync(
    js,
    `const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
let id = args.find((a) => /^[0-9a-f-]{36}$/i.test(a)) || require('node:crypto').randomUUID();
const dir = ${JSON.stringify(dir)};
const entry = path.join(dir, 'config/sessions', process.pid + '.json');
const startedAt = Date.now();
const live = () => {
  const tmp = entry + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ kind: 'interactive', sessionId: id, pid: process.pid, cwd: ${JSON.stringify(cwd)}, startedAt, status: 'idle', statusUpdatedAt: Date.now() }));
  fs.renameSync(tmp, entry);
};
live();
process.stdout.write('stand-in for claude\\r\\n> ');
let typed = '';
process.stdin.setRawMode?.(true);
process.stdin.on('data', (d) => {
  const s = String(d);
  fs.appendFileSync(path.join(dir, 'keys.log'), JSON.stringify(s) + '\\n');
  typed = (typed + s).slice(-20);
  if (!typed.endsWith('/clear\\r')) return;
  const from = id;
  id = require('node:crypto').randomUUID();
  const line = { type: 'user', uuid: require('node:crypto').randomUUID(), sessionId: id, cwd: ${JSON.stringify(cwd)}, timestamp: new Date().toISOString(), message: { role: 'user', content: 'after clear' } };
  fs.writeFileSync(path.join(${JSON.stringify(projectDir)}, id + '.jsonl'), JSON.stringify(line) + '\\n');
  live();
  fs.writeFileSync(path.join(dir, 'cleared-' + from), id);
});
setInterval(() => {}, 1e6);
`,
  );
  if (WINDOWS) fs.writeFileSync(path.join(bin, 'claude.cmd'), `@"${process.execPath}" "${js}" %*\r\n`);
  else fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
  return bin;
}

// `/sdk` is a page of a hub app, which shares its keys through the hub's SDK.
const SDK_PAGE = `<input><script src="/claude-hub-sdk.js"></script><script>ClaudeHub.connect()</script>`;

// /keys shares its keys with the board, /plain does not. /old has the helper from before it told of a release. /settings has buttons that set a value and open the Settings window,
// and shows the values, the saved value of each scope and the last answer.
const SETTINGS_PAGE = `<pre id="values"></pre><pre id="layers"></pre><pre id="answer"></pre>
<button id="set">Set</button><button id="clear">Clear</button><button id="open">Open</button><button id="wrong">Wrong</button>
<script src="/cck-addon.js"></script><script>
const addon = CckAddon.connect();
const show = (id, v) => (document.getElementById(id).textContent = JSON.stringify(v));
addon.onSettings((v, layers) => {
  show('values', v);
  show('layers', layers);
});
const on = (id, fn) => (document.getElementById(id).onclick = async () => show('answer', await fn()));
on('set', () => addon.setSettings({ view: 'board' }));
on('clear', () => addon.setSettings({ view: '' }));
on('open', () => addon.openSettings('view'));
on('wrong', () => addon.openSettings('nothing'));
</script>`;

// Stands in for the hub: it shows one of two frames and gives it the focus as `switchTab` in the hub's app.js does, and
// makes the board inert for its palette. Its host is the board's, as in the hub, so Chrome runs both in one process.
const HUB_PAGE = `<style>iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0 } .hidden { visibility: hidden }</style>
<iframe id="board"></iframe><iframe id="other" class="hidden" src="/other"></iframe><input id="palette" style="position: absolute">
<script>
const frames = [...document.querySelectorAll('iframe')];
frames[0].src = new URLSearchParams(location.search).get('board') + location.hash;
frames[0].focus();
function show(id) {
  for (const f of frames) f.classList.toggle('hidden', f.id !== id);
  document.getElementById(id).focus();
}
function openPalette() {
  for (const f of frames) f.inert = true;
  palette.focus();
}
function closePalette() {
  for (const f of frames) f.inert = false;
  frames[0].focus();
}
</script>`;

async function serve(answer) {
  const server = http.createServer(answer);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: server.address().port };
}

async function hubPage() {
  const { server, port } = await serve((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html>${req.url.startsWith('/other') ? '<h1>other</h1>' : HUB_PAGE}`);
  });
  return { server, url: `http://localhost:${port}` };
}

async function addonPages() {
  const helper = fs.readFileSync(CCK_ADDON, 'utf8');
  const oldHelper = helper.replace(', releases: true', '');
  const scripts = { '/cck-addon.js': helper, '/cck-addon.js?old': oldHelper, '/claude-hub-sdk.js': fs.readFileSync(SDK) };
  const keys = (query = '') => `<script src="/cck-addon.js${query}"></script><script>CckAddon.keys()</script>`;
  const bodies = { '/keys': keys(), '/old': keys('?old'), '/settings': SETTINGS_PAGE, '/sdk': SDK_PAGE };
  const { server, port } = await serve((req, res) => {
    const js = scripts[req.url];
    res.setHeader('content-type', js ? 'text/javascript' : 'text/html');
    const body = Object.entries(bodies).find(([p]) => req.url.startsWith(p))?.[1] ?? '';
    res.end(js ?? `<!doctype html><title>p</title><h1>${req.url.slice(1)}</h1><button>b</button>${body}`);
  });
  return { server, url: `http://127.0.0.1:${port}` };
}

// Waits until `read` gives `want`, and fails with the last value it gave.
export async function is(read, want, message) {
  let last;
  const same = async () => {
    last = await read();
    return JSON.stringify(last) === JSON.stringify(want);
  };
  await waitFor(same, '', 8000).catch(() => {});
  assert.deepEqual(last, want, message);
}

// Until the page has done all that the last key, click or server event started (see probe.mjs).
export async function settled(page) {
  const busy = await page.evaluate(() => e2e.settled(8000));
  assert.equal(busy, '', 'the page did not settle');
}

export async function press(page, ...keys) {
  for (const key of keys) {
    await page.keyboard.press(key);
    await settled(page);
  }
}

export async function clickTab(page, id) {
  await page.locator(`#pane-strip .pane-tab[data-pane="${id}"]`).click();
  await settled(page);
}

// Runs `act` and waits until the page has got `times` more server events of this type.
export async function untilEvent(page, type, act, times = 1) {
  const count = () => page.evaluate((t) => e2e.events[t] ?? 0, type);
  const before = await count();
  await act();
  await waitFor(async () => (await count()) >= before + times, `the event ${type}`);
}

// The same, and until the page has done all that the events started.
export async function afterEvent(page, type, act, times) {
  await untilEvent(page, type, act, times);
  await settled(page);
}

// Where the keys go: an add-on in the rail reports its focus, because the board's activeElement can stay behind.
export const focusOf = (page) =>
  page.evaluate(() => {
    if (dockFrameFocused()) return 'rail';
    const el = document.activeElement;
    if (el.closest('#dock-addon')) return 'rail header';
    if (el === termFrame.el) return 'terminal';
    return el.closest('.pane-view')?.dataset.key.split('/')[1] ?? (el.id || 'page');
  });

export const sessionReady = (page, sid, { terminal = true } = {}) =>
  waitFor(
    () =>
      page.evaluate(
        ([s, t]) => currentSessionId === s && addonLists.has(s) && !addonRequests.has(s) && paneLayouts.has(s) && runningTerminals.has(s) === t && terminalIds.has(s) === t,
        [sid, terminal],
      ),
    'the session',
  );

export const STYLES = { 'Tab style': 'tab', 'Quake style': 'quake' };

export const terminalAttached = (page) => waitFor(() => page.evaluate(() => wantsTerminal() && termState.attached), 'the terminal');

export async function showTerminal(page) {
  if (!(await page.evaluate(() => wantsTerminal()))) await press(page, 'Control+Backquote');
  await terminalAttached(page);
  await settled(page);
}

export const boardFrame = (board, page, sid) =>
  waitFor(() => page.frames().find((f) => f.url().startsWith(`${board.url}/?session=${sid}`)), 'the board');

// An empty page with the probe. `closePage` fails on a page error.
export async function newPage(board, { width = 1300, height = 800 } = {}) {
  const context = await board.browser.newContext({ viewport: { width, height } });
  await context.addInitScript(probe);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const closePage = async () => {
    await context.close();
    assert.deepEqual(errors, []);
  };
  return { page, closePage };
}

// The board on a session, once its row, its add-ons and its terminal state are there. `app` is the board's frame when
// the board is in the stand-in for the hub, else the page. `closePage` fails on a page error.
// `listen` gets the page before it loads.
export async function openPage(board, sid, { width, height, terminal = true, listen } = {}) {
  const { page, closePage } = await newPage(board, { width, height });
  await listen?.(page);
  const url = `${board.url}/?session=${sid}`;
  await page.goto(`${board.hubUrl ? `${board.hubUrl}/?board=${encodeURIComponent(url)}` : url}#t=${board.token}`);
  const app = board.hubUrl ? await boardFrame(board, page, sid) : page;
  await sessionReady(app, sid, { terminal });
  await settled(app);
  return { page, app, closePage };
}

// The server and all it started: the terminal host, the stand-ins and the servers of the add-ons.
export function killTree(pid) {
  if (WINDOWS) spawnSync('taskkill', ['/f', '/t', '/pid', String(pid)], { windowsHide: true, stdio: 'ignore' });
  else {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {}
  }
}

// os.tmpdir() can be an 8.3 short path on Windows, and a watcher under one crashes the server.
export const scratchDir = (prefix) => fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), prefix));
// A process that was ended holds its folder for a moment.
export const removeDir = (dir) => waitFor(() => fs.rmSync(dir, { recursive: true, force: true }) ?? true, `the end of ${dir}`);

// With `inHub` the board lets the stand-in for the hub at `hubUrl` frame it.
export async function startBoard({ inHub = false } = {}) {
  const dir = scratchDir('cck-rail-e2e-');
  const config = path.join(dir, 'config');
  const cwd = path.join(dir, 'work');
  const projectDir = path.join(config, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  for (const d of [projectDir, path.join(config, 'sessions'), cwd]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(config, 'settings.json'), '{}');
  const bin = writeStandIn(dir, projectDir, cwd);
  const port = await freePort();
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CCK|HUB|CLAUDE)/.test(k)) delete env[k];
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path');
  env[pathKey] = `${bin}${path.delimiter}${env[pathKey]}`;
  Object.assign(env, { CLAUDE_CONFIG_DIR: config, CCK_TERMINALS_FILE: path.join(dir, 'terminals.json'), PORT: String(port) });
  const pages = await addonPages();
  const hub = inHub && (await hubPage());
  if (hub) env.HUB_URL = hub.url;
  const args = ['server.js', '--enable-terminal', ...(WINDOWS ? ['--terminal-shell', 'cmd'] : [])];
  const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  // The runner ends each process that has its id in a .pid file here, when the test file could not do it.
  fs.writeFileSync(path.join(dir, 'server.pid'), String(child.pid));
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const url = `http://localhost:${port}`;
  const tokenFile = path.join(config, '.cck', 'terminal-tokens', `${port}.json`);
  let browser;

  async function stop() {
    await browser?.close();
    pages.server.close();
    if (hub) hub.server.close();
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((r) => child.once('exit', r));
      killTree(child.pid);
      await gone;
    }
    await removeDir(dir);
  }

  let token;
  async function call(method, route, body) {
    const res = await fetch(url + route, {
      method,
      headers: { 'content-type': 'application/json', 'x-terminal-token': token },
      body: body && JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${JSON.stringify(json)}`);
    return json;
  }

  try {
    token = await waitFor(() => fs.existsSync(tokenFile) && JSON.parse(fs.readFileSync(tokenFile, 'utf8')).token, `the board\n${log}`);
    browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  } catch (e) {
    await stop();
    throw e;
  }

  const terminalOf = async (sid) => (await call('GET', '/api/terminals')).sessions.find((t) => t.id === sid)?.terminalId;

  return {
    url,
    hubUrl: hub?.url,
    browser,
    call,
    stop,
    token,
    cwd,
    keysLog: () => (fs.existsSync(path.join(dir, 'keys.log')) ? fs.readFileSync(path.join(dir, 'keys.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).join('') : ''),
    clearedTo: (id) => waitFor(() => fs.existsSync(path.join(dir, `cleared-${id}`)) && fs.readFileSync(path.join(dir, `cleared-${id}`), 'utf8'), 'the /clear'),
    async startSession(name, { terminal = true } = {}) {
      const id = crypto.randomUUID();
      const tasks = path.join(config, 'tasks', id);
      fs.mkdirSync(tasks, { recursive: true });
      fs.writeFileSync(path.join(tasks, '1.json'), JSON.stringify({ id: '1', subject: 'A task', description: 'd', status: 'pending', blocks: [], blockedBy: [] }));
      if (terminal) await call('POST', '/api/terminal/start', { id, cwd, name });
      // A new session has no transcript, and the board refuses the start of an id that has one.
      fs.writeFileSync(path.join(projectDir, `${id}.jsonl`), transcriptLine(id, cwd));
      return id;
    },
    async addDocument(sid, name = 'notes.md', text = '# Notes\n\ntext\n') {
      const file = path.join(cwd, name);
      fs.writeFileSync(file, text);
      await call('POST', `/api/panes/${sid}`, { target: file });
      const { panes } = await call('GET', `/api/panes/${sid}`);
      return panes.find((p) => p.target.endsWith(name)).id;
    },
    changeDocument: (text, name = 'notes.md') => fs.writeFileSync(path.join(cwd, name), `# Notes\n\n${text}\n`),
    terminalOf,
    setStyle: (value) => call('POST', '/api/config/terminal-tab', { value }),
    row: (sid, change) => call('POST', `/api/panes/${sid}/row`, change),
    async clearPosts(sid) {
      await call('DELETE', `/api/terminals/${await terminalOf(sid)}/show`).catch(() => {});
    },
    // Gives the ids of the posts. The board sends each post twice: when it is made, and when it has seen the file.
    async post(sid, ...keys) {
      const tid = await waitFor(() => terminalOf(sid), 'the terminal id');
      const route = `/api/terminals/${tid}/show`;
      const made = [];
      for (const key of keys) {
        // The board refuses a post until it has read the new session's transcript.
        made.push(await waitFor(() => call('POST', route, { sessionId: sid, title: key, key, kind: 'html' }), 'the post'));
      }
      const ids = made.map((p) => p.id);
      const savedAt = async () => {
        const { posts } = await call('GET', route);
        return ids.map((id) => posts.find((p) => p.id === id).updatedAt);
      };
      const before = await savedAt();
      for (const [n, p] of made.entries()) fs.writeFileSync(p.path, `<p>${keys[n]}</p>`);
      await waitFor(async () => (await savedAt()).every((t, n) => t !== before[n]), 'the board to see the files');
      return ids;
    },
    addAddon: async (scope, page, title, more) => (await call('POST', '/api/addons', { url: `${pages.url}/${page}`, title, scope, ...more })).addon.id,
  };
}
