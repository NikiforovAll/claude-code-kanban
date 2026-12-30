// A scratch board with the terminal on, a stand-in for claude, and add-on pages of another origin.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const CCK_ADDON = path.join(ROOT, 'plugin/plugins/claude-code-kanban/skills/addon/scripts/cck-addon.js');
const WINDOWS = process.platform === 'win32';

// playwright-core is not a dependency of cck: PLAYWRIGHT_CORE is the folder of a copy, else the hub's, one folder up.
// CHROME_PATH is a Chrome to run, else the installed one.
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || path.join(ROOT, '../node_modules/playwright-core'));

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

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

function freePort() {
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

// /keys shares its keys with the board, /plain does not. /settings has buttons that set a value and open the Settings window,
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

async function addonPages() {
  const helper = fs.readFileSync(CCK_ADDON);
  const server = http.createServer((req, res) => {
    const js = req.url.startsWith('/cck-addon.js');
    res.setHeader('content-type', js ? 'text/javascript' : 'text/html');
    const keys = '<script src="/cck-addon.js"></script><script>CckAddon.keys()</script>';
    res.end(js ? helper : `<!doctype html><title>p</title><h1>${req.url.slice(1)}</h1><button>b</button>${req.url.startsWith('/keys') ? keys : req.url.startsWith('/settings') ? SETTINGS_PAGE : ''}`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

export const is = async (read, want) => {
  await waitFor(async () => JSON.stringify(await read()) === JSON.stringify(want), '', 8000).catch(() => {});
  assert.deepEqual(await read(), want);
};

// Where the keys go: an add-on in the rail reports its focus, because the board's activeElement can stay behind.
export const focusOf = (page) =>
  page.evaluate(() => {
    if (dockFrameFocused()) return 'rail';
    const el = document.activeElement;
    if (el.closest('#dock-addon')) return 'rail header';
    if (el === termFrame.el) return 'terminal';
    return el.closest('.pane-view')?.dataset.key.split('/')[1] ?? (el.id || 'page');
  });

// The board on a session, once its row, its add-ons and its terminal state are there. `closePage` fails on a page error.
export async function openPage(board, sid, viewport = { width: 1300, height: 800 }) {
  const page = await (await board.browser.newContext({ viewport })).newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${board.url}/?session=${sid}#t=${board.token}`);
  await waitFor(() => page.evaluate((s) => currentSessionId === s && addonLists.has(s) && !addonRequests.has(s) && paneLayouts.has(s) && runningTerminals.has(s), sid), 'the session');
  const closePage = async () => {
    await page.context().close();
    assert.deepEqual(errors, []);
  };
  return { page, closePage };
}

export async function startBoard() {
  // os.tmpdir() can be an 8.3 short path on Windows, and a watcher under one crashes the server.
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cck-rail-e2e-'));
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
  const args = ['server.js', '--enable-terminal', ...(WINDOWS ? ['--terminal-shell', 'cmd'] : [])];
  const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const pages = await addonPages();
  const url = `http://localhost:${port}`;
  const tokenFile = path.join(config, '.cck', 'terminal-tokens', `${port}.json`);
  let browser;

  async function stop() {
    await browser?.close();
    // /clear changes a terminal's id, so the list gives the ids to end. A live stand-in would hold the folder.
    const running = async () => (await call('GET', '/api/terminals')).sessions;
    for (const { id } of await running().catch(() => [])) await call('DELETE', `/api/terminals/${id}`).catch(() => {});
    await waitFor(async () => !(await running()).length, 'the terminals to end', 5000).catch(() => {});
    pages.server.close();
    if (child.exitCode === null) {
      const gone = new Promise((r) => child.once('exit', r));
      child.kill();
      await gone;
    }
    // The terminal host ends a moment after its board.
    await waitFor(() => fs.rmSync(dir, { recursive: true, force: true }) ?? true, 'the scratch folder to go');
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

  return {
    url,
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
    async addDocument(sid, name = 'notes.md') {
      const file = path.join(cwd, name);
      fs.writeFileSync(file, '# Notes\n\ntext\n');
      await call('POST', `/api/panes/${sid}`, { target: file });
      const { panes } = await call('GET', `/api/panes/${sid}`);
      return panes.find((p) => p.target.endsWith(name)).id;
    },
    addAddon: async (scope, page, title, more) => (await call('POST', '/api/addons', { url: `${pages.url}/${page}`, title, scope, ...more })).addon.id,
  };
}
