const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { topBarHidden, saveTopBar } = require('../lib/top-bar');
const { stampedJsonFile } = require('../lib/stamped-json-file');
const { writeJsonAtomic } = require('../lib/write-json-atomic');
const { scratchConfigDir, startServer } = require('./helpers/server');

const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];

function board({ drawerOpen = false, respond = (body) => ({ ok: true, json: async () => body }) } = {}) {
  const classes = new Set();
  const placed = [];
  const toasts = [];
  const sent = [];
  const context = vm.createContext({
    sessionView: {
      classList: {
        contains: (c) => classes.has(c),
        toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
      },
    },
    api: async (url, { method, body }) => {
      sent.push({ url, method, body: { ...body } });
      return respond(body);
    },
    showToast: (msg) => toasts.push(msg),
    shellDrawerEl: () => ({ hidden: !drawerOpen }),
    shellDrawer: { frame: drawerOpen ? { session: 's1' } : null },
    placeShellDrawer: (session) => placed.push(session),
    terminalAvailable: () => false,
    openTerminalManager() {},
    toggleTerminalTab() {},
  });
  const commands = /^const SP_COMMANDS = \[[\s\S]*?^\];/m.exec(src)[0];
  vm.runInContext(`${['setTopBarHidden', 'toggleTopBar', 'saveDirSetting'].map(fn).join('\n')}\n${commands}`, context);
  const command = vm.runInContext('SP_COMMANDS', context).find((c) => c.id === 'view.toggleTopBar');
  return {
    placed,
    toasts,
    sent,
    offered: () => command.general && command.when(null),
    run: () => command.run(null),
    hidden: () => classes.has('top-bar-hidden'),
  };
}

describe('top bar command', () => {
  it('saves and applies each toggle, with no session open', async () => {
    const b = board();
    assert.equal(b.offered(), true);
    await b.run();
    assert.equal(b.hidden(), true);
    await b.run();
    assert.equal(b.hidden(), false);
    assert.deepEqual(b.sent, [true, false].map((hidden) => ({ url: '/api/config/top-bar', method: 'POST', body: { hidden } })));
    assert.deepEqual(b.toasts, []);
  });

  it('leaves the bar as it is and shows a toast when the save fails', async () => {
    const refused = board({ respond: () => ({ ok: false, status: 503, json: async () => ({ error: 'config.json cannot be read' }) }) });
    await refused.run();
    assert.equal(refused.hidden(), false);
    assert.match(refused.toasts[0], /config\.json cannot be read/);

    const offline = board({
      respond: () => {
        throw new Error('Failed to fetch');
      },
    });
    await offline.run();
    assert.equal(offline.hidden(), false);
    assert.equal(offline.toasts.length, 1);
  });

  it('moves an open shell drawer', async () => {
    const b = board({ drawerOpen: true });
    await b.run();
    assert.deepEqual(b.placed, ['s1']);
  });
});

describe('top bar config', () => {
  function configDir(t, text) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-top-bar-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, '.cck', 'config.json');
    fs.mkdirSync(path.dirname(file));
    if (text !== undefined) fs.writeFileSync(file, text);
    return {
      file,
      save: (hidden) => saveTopBar(stampedJsonFile(file, writeJsonAtomic), hidden),
      read: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    };
  }

  it('hides only on an explicit true', () => {
    assert.equal(topBarHidden({ topBar: { hidden: true } }), true);
    for (const cfg of [null, [], {}, { topBar: null }, { topBar: { hidden: 'true' } }]) assert.equal(topBarHidden(cfg), false);
  });

  it('creates the file', (t) => {
    const c = configDir(t);
    assert.deepEqual(c.save(true), { hidden: true });
    assert.deepEqual(c.read(), { topBar: { hidden: true } });
  });

  it('keeps the other sections', (t) => {
    const c = configDir(t, '{"approvals":{"enabled":false},"topBar":{"other":1}}');
    c.save(true);
    assert.deepEqual(c.read(), { approvals: { enabled: false }, topBar: { other: 1, hidden: true } });
  });

  it('does not replace a file that is not a JSON object', (t) => {
    for (const text of ['{"approvals": {', '', '[1]', '"x"']) {
      const c = configDir(t, text);
      assert.throws(() => c.save(true), { status: 503, expose: true });
      assert.equal(fs.readFileSync(c.file, 'utf8'), text);
    }
  });

  it('refuses a bad value and writes nothing', (t) => {
    const c = configDir(t);
    for (const bad of [undefined, null, 'true', 1, {}]) assert.throws(() => c.save(bad), { status: 400 });
    assert.equal(fs.existsSync(c.file), false);
  });
});

describe('top bar route', () => {
  it('serves the command and the hub setting from one value, and tells the open boards', async (t) => {
    const base = await startServer(t, scratchConfigDir());
    const abort = new AbortController();
    t.after(() => abort.abort());
    const url = `${base}/api/config/top-bar`;
    const get = async (u) => (await fetch(u)).json();
    const post = (body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

    const events = (await fetch(`${base}/api/events`, { signal: abort.signal })).body.pipeThrough(new TextDecoderStream()).getReader();
    let seen = '';
    const waitEvent = async (hidden) => {
      const want = JSON.stringify({ type: 'top-bar:changed', hidden });
      while (!seen.includes(want)) {
        const { value, done } = await events.read();
        assert.equal(done, false);
        seen += value;
      }
      seen = '';
    };

    assert.deepEqual(await get(url), { value: true });
    assert.equal((await post({ value: false })).status, 200);
    await waitEvent(true);
    assert.deepEqual((await get(`${base}/api/config`)).topBar, { hidden: true });
    assert.equal((await post({ hidden: false })).status, 200);
    await waitEvent(false);
    assert.deepEqual(await get(url), { value: true });
    for (const bad of [{ value: 'false' }, { value: 0 }, {}]) assert.equal((await post(bad)).status, 400);
    assert.deepEqual(await get(url), { value: true });
  });
});
