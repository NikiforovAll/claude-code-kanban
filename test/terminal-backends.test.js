const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');
const { fakePty } = require('./helpers/fake-pty');
const { scratchConfigDir } = require('./helpers/server');
const { wait, until } = require('./helpers/wait');
const { createKeeper } = require('../lib/terminal-backends');
const { createTerminalService, readTerminalConfig } = require('../lib/terminal');

const TOKEN = 'a'.repeat(64);
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'aaaaaaaa-0000-4000-8000-000000000002';
const SHELL = process.platform === 'win32' ? 'cmd.exe' : 'sh';
const PUBLIC = 'http://127.0.0.1:3541';
const LIMITS = { attach: 80, prepare: 80, start: 400, create: 80, end: 80, retry: 60, slow: 50, coolDown: 200 };

const never = () => new Promise(() => {});

// The server of a backend: its terminals outlive the service under test.
function fakeBackend() {
  const world = { terminals: new Map(), made: [], faults: {}, loads: 0, nextPid: 500 };
  const procOf = (t) => {
    const exits = [];
    const proc = {
      pid: t.pid, ref: { n: t.pid }, cols: 90, rows: 25, answersQueries: true,
      onData: (fn) => { t.emit = fn; }, onExit: (fn) => exits.push(fn), write: (d) => t.written.push(d), resize() {}, pause() {}, resume() {},
      setTheme: (theme) => { t.theme = theme; }, detach: () => { exits.length = 0; },
      end: async () => {
        if (world.faults.end) return world.faults.end();
        t.finish({ exitCode: 0 });
      },
      kill: () => proc.end().catch(() => {}),
    };
    t.finish = (event) => {
      world.terminals.delete(t.terminalId);
      for (const fn of exits) fn(event);
    };
    return proc;
  };
  world.module = () => {
    world.loads++;
    return {
      label: 'Fake',
      create: (o) => ({
        prepare: async () => { world.strip = o.strip; world.starting = o.onStarting; await world.faults.prepare?.(); },
        create: async (launch) => {
          await world.faults.create?.();
          const t = { ...launch, pid: world.nextPid++, written: [] };
          world.terminals.set(launch.terminalId, t);
          world.made.push(t);
          return procOf(t);
        },
        attach: async (wanted) => {
          await world.faults.attach?.();
          world.isKnown = o.isKnown;
          return new Map([...wanted].filter(([id]) => world.terminals.has(id)).map(([id]) => [id, procOf(world.terminals.get(id))]));
        },
        close() {},
      }),
    };
  };
  return world;
}

describe('kept terminals', () => {
  let file;
  let world;
  let store;
  beforeEach(() => {
    file = path.join(scratchConfigDir(), 'kept.json');
    world = fakeBackend();
    store = { data: null };
  });

  function board({ backend = 'fake', live = [], config = {} } = {}) {
    const pty = fakePty();
    const disk = store;
    const t = createTerminalService({
      config: { enabled: true, restore: true, shell: SHELL, maxSessions: 30, scrollback: 100, backend, keptFile: file, publicUrl: PUBLIC, ...config },
      net: { EXPOSED: false }, pty, token: TOKEN, load: () => disk.data, save: (data) => { disk.data = data; },
      restoreGapMs: 10, saveDelayMs: 5, exitPollMs: 10, claudeDir: os.tmpdir(), which: (n) => n, isLiveElsewhere: () => false,
      resolveCwd: (id) => (store.data?.sessions.includes(id) || live.some((l) => l.sessionId === id) ? os.tmpdir() : null), isAllowedFolder: () => true, liveSessions: () => live, isPidAlive: () => true, serverUrl: () => 'http://127.0.0.1:50000', log() {},
      createKeeper: (o) => createKeeper({ ...o, backends: { fake: world.module }, limits: LIMITS }),
    });
    return { t, pty, live };
  }
  const records = () => (existsSync(file) ? Object.values(JSON.parse(readFileSync(file, 'utf8')).terminals) : []);
  const ids = (b) => b.t.list().map((s) => s.id);
  const claude = (id, pid) => ({ sessionId: id, pid, startedAt: Date.now() });

  it('runs a new terminal in the backend, with the same shell and args and the public address', async () => {
    const b = board();
    assert.equal((await b.t.startNew({ id: A, cwd: os.tmpdir() })).id, A);
    const plain = board({ backend: null });
    store.data = null;
    await plain.t.startNew({ id: A, cwd: os.tmpdir() });
    const [kept] = world.made;
    const [own] = plain.pty.spawned;
    assert.equal(b.pty.spawned.length, 0);
    assert.deepEqual([kept.file, kept.args], [own.file, own.args]);
    assert.equal(kept.env.CCK_URL, PUBLIC);
    assert.equal(own.env.CCK_URL, 'http://127.0.0.1:50000');
    assert.equal(b.t.list()[0].survivesRestart, true);
    assert.equal(plain.t.list()[0].survivesRestart, false);
    assert.deepEqual(records().map((r) => r.id), [A]);
  });

  it('keeps the config dir of a board out of the backend server', async () => {
    const b = board();
    await b.t.startNew({ id: A, cwd: os.tmpdir() });
    assert.ok(world.strip.includes('CLAUDE_CONFIG_DIR'));
  });

  it('loads no backend while the setting is off', async () => {
    const b = board({ backend: null });
    await b.t.restore();
    await b.t.startNew({ id: A, cwd: os.tmpdir() });
    assert.equal(world.loads, 0);
    assert.equal(existsSync(file), false);
  });

  it('takes back a running session after a restart, and starts nothing for it', async () => {
    const live = [];
    const first = board({ live });
    await first.t.startNew({ id: A, cwd: os.tmpdir(), name: 'one' });
    live.push(claude(A, 42));
    await until(() => records()[0]?.claudePid === 42 && store.data?.sessions.length === 1);
    const { terminalId } = first.t.list()[0];
    first.t.shutdown();
    assert.deepEqual(first.pty.treeKills, []);

    const next = board({ live });
    await next.t.restore();
    await wait(50);
    assert.deepEqual(ids(next), [A]);
    assert.equal(next.t.list()[0].terminalId, terminalId);
    assert.equal(next.t.list()[0].name, 'one');
    assert.equal(next.pty.spawned.length + world.made.length, 1);
  });

  it('follows a /clear that happened while the board was down', async () => {
    const live = [];
    const first = board({ live });
    await first.t.startNew({ id: A, cwd: os.tmpdir() });
    live.push(claude(A, 42));
    await until(() => records()[0]?.claudePid === 42);
    first.t.shutdown();
    live[0].sessionId = B;
    const next = board({ live });
    await next.t.restore();
    await until(() => ids(next)[0] === B);
    await until(() => records()[0].id === B && store.data.sessions.join() === B);
    assert.equal(world.made.length, 1);
  });

  it('closes an empty shell and resumes its session once', async () => {
    const live = [];
    const first = board({ live });
    await first.t.startNew({ id: A, cwd: os.tmpdir() });
    live.push(claude(A, 42));
    await until(() => records()[0]?.claudePid === 42 && store.data);
    first.t.shutdown();
    live.length = 0;
    const next = board({ live });
    await next.t.restore();
    await until(() => world.made.length === 2 && world.terminals.size === 1);
    await wait(50);
    assert.deepEqual(ids(next), [A]);
    assert.equal(next.t.list()[0].mode, 'resume');
    assert.equal(world.made.length, 2);
  });

  it('resumes a session whose server stopped under it, and lets a plain shell go', async () => {
    const live = [];
    const b = board({ live });
    await b.t.startNew({ id: A, cwd: os.tmpdir() });
    live.push(claude(A, 42));
    await until(() => records()[0]?.claudePid === 42);
    live.length = 0;
    world.made[0].finish({ exitCode: 0, gone: true });
    await until(() => world.made.length === 2);
    assert.deepEqual(ids(b), [A]);
    await wait(50);
    assert.equal(world.made.length, 2);
  });

  it('resumes sessions from the saved list when nothing is left of the kept ones', async () => {
    const first = board();
    await first.t.startNew({ id: A, cwd: os.tmpdir() });
    await until(() => store.data);
    first.t.shutdown();
    world.terminals.clear();
    const next = board({ backend: null });
    await next.t.restore();
    await until(() => next.pty.spawned.length === 1);
    assert.deepEqual(ids(next), [A]);
    assert.equal(existsSync(file), false);
  });

  it('shows and ends kept terminals after the setting is turned off', async () => {
    const first = board();
    await first.t.startNew({ id: A, cwd: os.tmpdir() });
    first.t.shutdown();
    const next = board({ backend: null });
    await next.t.restore();
    assert.deepEqual(ids(next), [A]);
    await next.t.startNew({ id: B, cwd: os.tmpdir() });
    assert.equal(next.pty.spawned.length, 1);
    assert.equal(next.t.end(A, TOKEN), null);
    await until(() => world.terminals.size === 0 && !existsSync(file));
  });

  it('ends every kept terminal before a stop, and leaves the saved list for the next start', async () => {
    const b = board();
    await b.t.startNew({ id: A, cwd: os.tmpdir() });
    await b.t.startNew({ id: B, cwd: os.tmpdir() });
    await b.t.endKept();
    assert.deepEqual(records(), []);
    assert.equal(world.terminals.size, 0);
    assert.equal(existsSync(file), false);
    await wait(20);
    assert.deepEqual(store.data.sessions.sort(), [A, B]);
  });

  it('names the sessions that may still run when the backend does not answer a stop, and ends them later', async () => {
    const b = board();
    await b.t.startNew({ id: A, cwd: os.tmpdir() });
    world.faults.end = never;
    const t0 = Date.now();
    await b.t.endKept();
    assert.deepEqual(records().map((r) => r.id), [A]);
    assert.ok(Date.now() - t0 < 500);
    assert.equal(records()[0].ending, true);
    b.t.shutdown();
    world.faults.end = null;
    const next = board();
    await next.t.restore();
    await until(() => world.made.length === 2 && world.terminals.size === 1);
  });

  it('does not count a terminal as surviving while its first prompt waits', async () => {
    const b = board();
    await b.t.startNew({ id: A, cwd: os.tmpdir(), prompt: 'hi' });
    assert.equal(b.t.list()[0].survivesRestart, false);
  });

  it('starts one terminal for two starts of one id', async () => {
    const b = board();
    const r = await Promise.all([b.t.startNew({ id: A, cwd: os.tmpdir() }), b.t.startNew({ id: A, cwd: os.tmpdir() })]);
    assert.equal(r.filter((x) => x.error).length, 1);
    assert.equal(world.made.length, 1);
  });

  for (const [name, faults] of Object.entries({
    'is not installed': { prepare: () => { throw new Error('not installed'); } },
    'hangs while it starts': { prepare: never },
    'refuses a terminal': { create: () => { throw new Error('refused'); } },
    'hangs during a create': { create: never },
  })) {
    it(`falls back to node-pty with a notice when the backend ${name}`, async () => {
      const b = board();
      world.faults = faults;
      const t0 = Date.now();
      assert.equal((await b.t.startNew({ id: A, cwd: os.tmpdir() })).id, A);
      assert.ok(Date.now() - t0 < 500);
      assert.equal(b.pty.spawned.length, 1);
      assert.match(b.t.backendNotice(), /^Fake is not used for new terminals: ./);
      assert.equal(b.t.list()[0].survivesRestart, false);
    });
  }

  it('waits for a server that starts slowly, with every terminal that is asked for meanwhile', async () => {
    const b = board();
    world.faults = { prepare: async () => { world.starting(); await wait(200); } };
    const made = await Promise.all([b.t.startNew({ id: A, cwd: os.tmpdir() }), b.t.startNew({ id: B, cwd: os.tmpdir() })]);
    assert.deepEqual(made.map((r) => r.id), [A, B]);
    assert.equal(world.made.length, 2);
    assert.equal(b.pty.spawned.length, 0);
    assert.equal(b.t.backendNotice(), null);
  });

  it('gives up on a server that never starts, and the next terminal does not wait', async () => {
    const b = board();
    world.faults = { prepare: () => { world.starting(); return never(); } };
    const t0 = Date.now();
    await b.t.startNew({ id: A, cwd: os.tmpdir() });
    const took = Date.now() - t0;
    assert.ok(took >= 380 && took < 900, `${took} ms`);
    assert.match(b.t.backendNotice(), /Fake did not start in 0\.4 s/);
    const t1 = Date.now();
    await b.t.startNew({ id: B, cwd: os.tmpdir() });
    assert.ok(Date.now() - t1 < 100);
    assert.equal(b.pty.spawned.length, 2);
  });

  it('falls back when the backend does not load, or the public address is not stable', async () => {
    world.module = () => { throw new Error('deleted'); };
    const b = board();
    await b.t.startNew({ id: A, cwd: os.tmpdir() });
    const c = board({ config: { publicUrl: null } });
    await c.t.startNew({ id: A, cwd: os.tmpdir() });
    assert.equal(b.pty.spawned.length + c.pty.spawned.length, 2);
    assert.match(c.t.backendNotice(), /port/);
  });

  it('does not wait for a hung backend at the start, and takes the terminals back once it answers', async () => {
    const first = board();
    await first.t.startNew({ id: A, cwd: os.tmpdir() });
    first.t.shutdown();
    store.data = null;
    world.faults.attach = never;
    const next = board();
    const t0 = Date.now();
    await next.t.restore();
    assert.ok(Date.now() - t0 < 500);
    assert.deepEqual(ids(next), []);
    assert.equal(records().length, 1);
    world.faults.attach = () => { throw new Error('still down'); };
    await next.t.restore();
    world.faults.attach = null;
    await until(() => ids(next)[0] === A);
  });

  it('keeps the record of a session that starts again while its last terminal still ends', async () => {
    const keeper = createKeeper({
      file, stableUrl: true, strip: [], which: () => null, log() {}, onNotice() {}, adopt: () => true, onGone() {},
      backends: { fake: world.module }, limits: LIMITS,
    });
    keeper.setBackend('fake');
    const launch = { terminalId: 't1', file: SHELL, args: [], cwd: os.tmpdir(), env: {}, cols: 80, rows: 24 };
    const last = await keeper.open(launch, { id: A });
    world.faults.end = () => wait(30).then(() => world.made[0].finish({ exitCode: 0 }));
    last.kill();
    const next = await keeper.open(launch, { id: A });
    await wait(40);
    assert.equal(keeper.isKept('t1', next), true);
    assert.deepEqual(records().map((r) => [r.id, r.pid, !!r.ending]), [[A, next.pid, false]]);
    keeper.close();
  });

  it('leaves a terminal alone that still opens when it looks for the others again', async () => {
    const b = board();
    world.faults.create = () => wait(40);
    const started = b.t.startNew({ id: A, cwd: os.tmpdir() });
    await until(() => records().length === 1);
    await b.t.restore();
    assert.equal(records().length, 1);
    await started;
    assert.equal(world.made.length, 1);
    assert.equal(records()[0].id, A);
  });

  it('ends a terminal that still opens at a stop', async () => {
    const b = board();
    world.faults.create = () => wait(40);
    const started = b.t.startNew({ id: A, cwd: os.tmpdir() });
    await until(() => records().length === 1);
    await b.t.endKept();
    assert.equal((await started).status, 503);
    assert.deepEqual([world.made.length, world.terminals.size, existsSync(file)], [1, 0, false]);
  });

  it('ends terminals that a stop right after the start has not taken back yet', async () => {
    const first = board();
    await first.t.startNew({ id: A, cwd: os.tmpdir() });
    first.t.shutdown();
    await board().t.endKept();
    assert.deepEqual([world.terminals.size, existsSync(file)], [0, false]);
  });

  it('holds parallel starts to the limit', async () => {
    const b = board({ config: { maxSessions: 1 } });
    const r = await Promise.all([A, B].map((id) => b.t.startNew({ id, cwd: os.tmpdir() })));
    assert.deepEqual(r.map((x) => x.status), [undefined, 429]);
  });

  it('survives a damaged records file', async () => {
    require('node:fs').writeFileSync(file, '{"terminals": [null, 3');
    const b = board();
    await b.t.restore();
    assert.equal((await b.t.startNew({ id: A, cwd: os.tmpdir() })).id, A);
  });
});

describe('blocks', () => {
  const PANE = 'aaaaaaaa-0000-4000-8000-00000000000a';
  let file;
  let world;
  beforeEach(() => {
    file = path.join(scratchConfigDir(), 'not-there-yet', 'kept.json');
    world = { opened: [], ended: [], all: 0, open: () => blockProc(), types: async () => [{ type: 'x.files', title: 'Files' }] };
  });
  const blockProc = () => {
    const proc = { exits: [], detached: 0, onData() {}, onExit: (fn) => proc.exits.push(fn), write() {}, resize() {}, pause() {}, resume() {}, kill() {}, setTheme() {}, detach: () => { proc.detached++; } };
    return proc;
  };
  const backends = {
    fake: () => ({
      label: 'Fake',
      create: (o) => {
        world.say = o.onBlock;
        return {
          prepare: async () => {}, attach: async () => new Map(), close() {},
          blockTypes: () => world.types(), openBlock: async (want) => { world.opened.push(want); return world.open(); },
          endBlock: async (ref) => world.ended.push(ref), endBlocks: async () => { world.all++; world.say({ t: 'empty' }); },
        };
      },
    }),
    plain: () => ({ label: 'Plain', create: () => ({ prepare: async () => {}, attach: async () => new Map(), close() {} }) }),
  };
  function board({ backend = 'fake', config = {}, block = { type: 'x.files' } } = {}) {
    const pty = fakePty();
    const events = [];
    const t = createTerminalService({
      config: { enabled: true, restore: true, shell: SHELL, maxSessions: 2, scrollback: 100, backend, keptFile: file, publicUrl: PUBLIC, ...config },
      net: { EXPOSED: false, upgradeVerdict: () => null }, pty, token: TOKEN, load: () => null, save() {}, claudeDir: os.tmpdir(), which: (n) => n, isLiveElsewhere: () => false,
      resolveCwd: () => os.tmpdir(), isAllowedFolder: () => true, liveSessions: () => [], isPidAlive: () => true, serverUrl: () => PUBLIC, log() {},
      shellRun: async () => null, shellBlock: async () => block, knownBlocks: async () => [PANE], onBlock: (e) => events.push(e),
      createKeeper: (o) => createKeeper({ ...o, backends, limits: { ...LIMITS, blocks: 50 } }),
    });
    return { t, pty, events };
  }
  const open = [];
  afterEach(() => {
    for (const close of open.splice(0)) close();
  });
  async function connect(t, id = PANE) {
    const server = http.createServer().on('upgrade', (req, socket, head) => t.handleUpgrade(req, socket, head));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/terminal/ws`, { headers: { origin: `http://localhost:${port}` } });
    open.push(() => { ws.terminate(); server.close(); });
    const sent = [];
    const shown = [];
    ws.on('message', (data, isBinary) => { if (isBinary) shown.push(data.toString()); else sent.push(JSON.parse(data.toString())); });
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ t: 'hello', token: TOKEN, id, mode: 'shell', cols: 70, rows: 20 }));
    return { sent, shown };
  }

  it('shows the first viewer what the block drew before it came', async () => {
    world.open = () => ({ ...blockProc(), onData: (fn) => fn('drawn before') });
    const ws = await connect(board().t);
    await until(() => ws.shown.length);
    assert.equal(ws.shown.join(''), 'drawn before');
  });

  it('tells the progress to a viewer that comes later', async () => {
    const b = board();
    const ready = (ws) => until(() => ws.sent.find((m) => m.t === 'ready'));
    await ready(await connect(b.t));
    world.say({ t: 'progress', id: PANE, state: 'set', progress: 40 });
    const late = await connect(b.t);
    await ready(late);
    assert.deepEqual(late.sent.find((m) => m.t === 'ready').progress, { state: 'set', progress: 40 });
  });

  it('runs the block of a pane with its folder, never a shell, and marks it for the hub', async () => {
    const b = board();
    const ws = await connect(b.t);
    await until(() => ws.sent.some((m) => m.t === 'ready'));
    assert.deepEqual(world.opened, [{ id: PANE, type: 'x.files', parent: undefined, cwd: os.tmpdir(), cols: 70, rows: 20 }]);
    assert.equal(readFileSync(`${file}.blocks`, 'utf8'), 'fake');
    assert.equal(existsSync(file), false);
    const [s] = b.t.list();
    assert.deepEqual([s.block, s.survivesRestart], [true, true]);
    assert.equal(b.pty.spawned.length, 0);
    world.say({ t: 'empty' });
    assert.equal(existsSync(`${file}.blocks`), false);
  });

  for (const [name, opts, fail] of [
    ['the setting is off', { backend: null }],
    ['the backend has no blocks', { backend: 'plain' }],
    ['the board runs without the hub', { config: { keptFile: null } }],
    ['the block fails', {}, () => { throw new Error('no such block'); }],
    ['the block does not answer', {}, never],
  ]) {
    it(`says why and starts no shell when ${name}`, async () => {
      if (fail) world.open = fail;
      const b = board(opts);
      const ws = await connect(b.t);
      await until(() => ws.sent.some((m) => m.t === 'error'));
      assert.ok(ws.sent.find((m) => m.t === 'error').msg);
      assert.equal(b.pty.spawned.length, 0);
      assert.equal(b.t.list().length, 0);
    });
  }

  it('closes the pane of a block that is gone', async () => {
    const b = board({ block: { type: 'x.view', parent: PANE } });
    world.open = () => null;
    await connect(b.t);
    await until(() => b.events.length === 1);
    assert.deepEqual(b.events[0], { t: 'closed', id: PANE });
  });

  it('lists the blocks in time, and none without a backend', async () => {
    assert.deepEqual(await board().t.blockTypes(), { label: 'Fake blocks', badge: 'Fake', types: [{ type: 'x.files', title: 'Files' }] });
    assert.equal(await board({ backend: null }).t.blockTypes(), null);
    assert.equal(await board({ backend: 'plain' }).t.blockTypes(), null);
    world.types = never;
    await assert.rejects(board().t.blockTypes(), /Fake/);
  });

  it('ends blocks with the stop of the hub and with the setting, and leaves them in a restart', async () => {
    const b = board();
    await connect(b.t);
    await until(() => b.t.list().length === 1);
    b.t.shutdown();
    assert.equal(world.all, 0);
    assert.ok(existsSync(`${file}.blocks`));
    await board().t.endKept();
    assert.equal(world.all, 1);
    assert.equal(existsSync(`${file}.blocks`), false);
    const c = board();
    await connect(c.t);
    await until(() => c.t.list().length === 1);
    c.t.setBackend('off');
    await until(() => world.all === 2);
  });
});

describe('terminal backend config', () => {
  const env = { HUB_KEPT_TERMINALS: 'C:/kept.json', HUB_APP_URL: PUBLIC, HUB_APP_SETTINGS: '{"terminalBackend":"x"}' };
  it('reads the setting and the file from the hub', () => {
    const c = readTerminalConfig({ argv: [], env });
    assert.deepEqual([c.backend, c.keptFile, c.publicUrl], ['x', 'C:/kept.json', PUBLIC]);
    assert.equal(readTerminalConfig({ argv: [], env: { ...env, HUB_APP_SETTINGS: '{"terminalBackend":"builtin"}' } }).backend, null);
  });
  it('takes the server of the hub before CCK_TERMINAL_SERVER', () => {
    const server = (e) => readTerminalConfig({ argv: [], env: { ...env, ...e } }).backendServer;
    assert.equal(server({}), null);
    assert.equal(server({ CCK_TERMINAL_SERVER: 'b' }), 'b');
    assert.equal(server({ CCK_TERMINAL: '{"server":"a"}', CCK_TERMINAL_SERVER: 'b' }), 'a');
  });
  it('is off with CCK_TERMINAL_BACKEND=off', () => {
    assert.equal(readTerminalConfig({ argv: [], env: { ...env, CCK_TERMINAL_BACKEND: 'off' } }).keptFile, null);
  });
});
