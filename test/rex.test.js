const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scratchConfigDir } = require('./helpers/server');
const { wait, until } = require('./helpers/wait');
const { createKeeper } = require('../lib/terminal-backends');
const { StreamSplitter } = require('../lib/rex/client');
const rex = require('../lib/rex');
const { pipes, sockets } = require('../lib/rex/transport');
const { startFakeRex } = require('./fixtures/fake-rex');

const launch = (terminalId) => ({ terminalId, file: 'bash.exe', args: ['-l'], cwd: os.tmpdir(), env: { A: '1' }, cols: 100, rows: 30 });

describe('rex stream', () => {
  const nonce = 7n;
  const apc = (o) => `\x1b_rex1;7;${JSON.stringify(o)}\x1b\\`;
  it('splits output from messages at any chunk size, and drops the snapshot', () => {
    const bytes = Buffer.from(`snapshot${apc({ type: 'resize', cols: 9, rows: 3 })}héllo\x1b[1m\x1b_other\x1b\\${apc({ type: 'theme' })}end`);
    for (const size of [1, 2, 7, 1000]) {
      const out = [];
      const types = [];
      const s = new StreamSplitter(nonce, { output: (b) => out.push(Buffer.from(b)), message: (m) => types.push(m.type) });
      for (let i = 0; i < bytes.length; i += size) s.push(bytes.subarray(i, i + size));
      assert.equal(Buffer.concat(out).toString(), 'héllo\x1b[1m\x1b_other\x1b\\end');
      assert.deepEqual(types, ['resize', 'theme']);
    }
  });
});

describe('rex backend', () => {
  let server;
  let opened;
  beforeEach(async () => {
    server = startFakeRex();
    opened = [];
    await server.listen();
  });
  afterEach(async () => {
    for (const b of opened) b.close();
    await server.stop();
  });

  function connect(known = new Set(), { key = 'k1', address = server.name, which = () => null } = {}) {
    const logs = [];
    const b = rex.create({ key, strip: ['HUB_URL', 'CCK_URL'], which, log: (l) => logs.push(l), isKnown: (id) => known.has(id), server: address }, {}, server.io);
    opened.push(b);
    b.logs = logs;
    return b;
  }
  const want = (proc, extra, id = 't1') => new Map([[id, { ref: proc.ref, pid: proc.pid, ...extra }]]);
  function read(proc) {
    const seen = { text: '', exit: null };
    proc.onData((d) => { seen.text += d; });
    proc.onExit((e) => { seen.exit = e; });
    return seen;
  }

  it('creates a terminal with the command, size and env, and passes output, input and exit', async () => {
    const b = connect(new Set(['t1']));
    await b.prepare();
    const p = await b.create(launch('t1'));
    const [block] = server.blocks();
    assert.deepEqual(block.options.command, ['bash.exe', '-l']);
    assert.deepEqual(block.options.env, { A: '1', HUB_URL: null, CCK_URL: null });
    assert.equal(p.pid, block.pid);
    assert.deepEqual([p.cols, p.rows], [100, 30]);
    const seen = read(p);
    server.print(block, 'héllo');
    await until(() => seen.text.endsWith('héllo'));
    p.write('a');
    p.write('b'.repeat(130000));
    await until(() => block.written.join('').length === 130001);
    assert.ok(block.written.every((w) => w.length <= 60000));
    p.resize(70, 20);
    await until(() => p.cols === 70 && block.size.rows === 20);
    p.setTheme({ foreground: '#111111', background: 'red' });
    await until(() => block.theme);
    assert.deepEqual(block.theme, { foreground: '#111111' });
    server.exitProgram(block, 3);
    await until(() => seen.exit);
    assert.equal(seen.exit.exitCode, 3);
    await until(() => server.sessions.size === 0);
  });

  it('finds a terminal again with its screen, and leaves it running on detach', async () => {
    const known = new Set(['t1']);
    const a = connect(known);
    await a.prepare();
    const p = await a.create(launch('t1'));
    const seen = read(p);
    server.print(server.blocks()[0], 'before');
    await until(() => seen.text.includes('before'));
    p.detach();
    a.close();
    assert.equal(seen.exit, null);
    const again = (await connect(known).attach(want(p))).get('t1');
    assert.ok(read(again).text.endsWith('\x1bcbefore'));
    assert.equal(server.blocks().length, 1);
  });

  it('closes the empty shell of a restarted server, and a terminal marked as ending', async () => {
    const known = new Set(['t1', 't2']);
    const a = connect(known);
    await a.prepare();
    const one = await a.create(launch('t1'));
    const two = await a.create(launch('t2'));
    a.close();
    server.blocks()[0].pid += 50;
    const found = await connect(known).attach(new Map([...want(one), ...want(two, { ending: true }, 't2')]));
    assert.equal(found.size, 0);
    assert.equal(server.sessions.size, 0);
  });

  it('closes what no board knows, and never a session or a block of someone else', async () => {
    const other = connect(new Set(['x1']), { key: 'k2' });
    await other.prepare();
    await other.create(launch('x1'));
    const a = connect(new Set());
    await a.prepare();
    await a.create(launch('t1'));
    a.close();
    server.sessions.set('session:user', { session_id: 'session:user', label: 'mine', blocks: [] });
    server.addBlock(server.sessions.get('session:user'));
    server.calls.length = 0;
    await connect(new Set()).prepare();
    assert.deepEqual([...server.sessions.values()].map((s) => s.label), ['cck:k2:x1', 'mine']);
    assert.ok(!server.calls.some((c) => c.payload.session_id === 'session:user'));
  });

  it('ignores blocks that the user added to the session', async () => {
    const known = new Set(['t1']);
    const a = connect(known);
    await a.prepare();
    const p = await a.create(launch('t1'));
    a.close();
    const [session] = server.sessions.values();
    const ours = session.blocks[0];
    session.blocks.length = 0;
    server.addBlock(session, { label: 'files', flavor: 'com.example.files' });
    session.blocks.push(ours);
    server.addBlock(session, { label: 'shell' });
    const again = (await connect(known).attach(want(p))).get('t1');
    server.calls.length = 0;
    again.resize(66, 22);
    again.write('x');
    await until(() => ours.written.length === 1 && ours.size.cols === 66);
    await again.end();
    assert.deepEqual(session.blocks.map((x) => x.label), ['files', 'shell']);
    const touched = new Set(server.calls.flatMap((c) => c.payload.block_id ?? c.payload.block_ids ?? []));
    assert.deepEqual([...touched], [ours.block_id]);
  });

  it('comes back after a lost connection, and reports a restart as gone', async () => {
    const b = connect(new Set(['t1']));
    await b.prepare();
    const p = await b.create(launch('t1'));
    const seen = read(p);
    server.dropControl();
    await until(() => server.controls.size === 1 && server.blocks()[0].streams.size >= 1 && b.ctl?.open && !b.recovering);
    server.print(server.blocks()[0], 'after');
    await until(() => seen.text.endsWith('after'));
    assert.equal(seen.exit, null);
    server.restartPrograms();
    await until(() => seen.exit);
    assert.equal(seen.exit.gone, true);
    await until(() => server.sessions.size === 0);
  });

  it('reports the terminals gone when the server stops, and lost when it hangs', async () => {
    const b = connect(new Set(['t1']));
    await b.prepare();
    const seen = read(await b.create(launch('t1')));
    await server.stop();
    await until(() => seen.exit, 8000);
    assert.equal(seen.exit.gone, true);

    server = startFakeRex();
    await server.listen();
    const c = connect(new Set(['t1']));
    await c.prepare();
    const hung = read(await c.create(launch('t1')));
    server.faults.connect = 'hang';
    server.dropControl();
    await until(() => hung.exit, 12000);
    assert.equal(hung.exit.lost, true);
  });

  it('comes back after the connection drops again during a reconnect', async () => {
    const b = connect(new Set(['t1', 't2']));
    await b.prepare();
    const seen = [read(await b.create(launch('t1'))), read(await b.create(launch('t2')))];
    const reopen = b.recover.bind(b);
    b.recover = () => { b.recover = reopen; const r = reopen(); setTimeout(() => until(() => b.ctl?.open).then(() => server.dropControl()), 10); return r; };
    server.dropControl();
    await wait(1500);
    await until(() => b.ctl?.open && !b.recovering && server.blocks().every((x) => x.streams.size === 1));
    for (const [i, block] of server.blocks().entries()) {
      server.print(block, 'after');
      await until(() => seen[i].exit || seen[i].text.endsWith('after'));
    }
  });

  it('gives an error and no crash when the data connection is refused', async () => {
    const b = connect(new Set(['t1']));
    await b.prepare();
    server.faults['data.connect'] = 'bad_request';
    await assert.rejects(b.create(launch('t1')), /asked to fail/);
    await wait(2100);
  });

  it('sends only the newest size while one is on its way', async () => {
    const b = connect(new Set(['t1']));
    await b.prepare();
    const p = await b.create(launch('t1'));
    for (const cols of [120, 110, 90]) p.resize(cols, 20);
    await until(() => server.blocks()[0].size.cols === 90);
    await wait(20);
    assert.equal(server.blocks()[0].size.cols, 90);
  });

  it('never looks for another server when one is named', async () => {
    const b = connect(new Set(), { address: server.name.replace('fake-rex', 'no-such-rex') });
    await assert.rejects(b.prepare(), /no Rex server runs at .*no-such-rex/);
    assert.equal((await b.attach(new Map())).size, 0);
    await assert.rejects(connect(new Set(), { address: 'rex2' }).prepare(), /neither a server address nor a full folder path/);
  });

  it('says what to install when Rex or koffi is missing', async () => {
    const dir = scratchConfigDir();
    await assert.rejects(connect(new Set(), { address: null }).prepare(), /rex is not on PATH.*start the hub again from a new terminal/);
    const noKoffi = rex.create({ key: 'k', strip: [], which: () => null, log() {}, isKnown: () => true, server: 'npipe:////./pipe/none' }, { PATH: dir }, pipes());
    await assert.rejects(noKoffi.prepare(), /npm install -g koffi/);
    const broken = path.join(dir, 'rex.exe');
    writeFileSync(broken, 'not a program');
    await assert.rejects(connect(new Set(), { which: () => broken, address: null }).prepare(), /spawn|rex server status failed/);
  });

  it('tells that it starts a server only when none runs', async () => {
    const dir = scratchConfigDir();
    const exe = path.join(dir, 'rex.cmd');
    const asked = [];
    const b = connect(new Set(), { which: () => exe, address: null });
    b.onStarting = () => asked.push('starting');
    let status = null;
    b.askServer = async (verb) => {
      asked.push(verb);
      return verb === 'start' ? server.name : status;
    };
    await b.prepare();
    assert.deepEqual(asked.splice(0), ['status', 'starting', 'start']);
    b.ctl.close();
    b.address = null;
    status = server.name;
    await until(() => !b.ctl?.open);
    await b.prepare();
    assert.ok(!asked.includes('start') && asked.includes('status'));
  });

  // Through the keeper, which holds the time limits: each fault leaves node-pty in time, with a reason.
  for (const [name, fault, reason] of [
    ['hangs on connect', { connect: 'hang' }, /did not answer/],
    ['hangs on hello', { hello: 'hang' }, /did not answer/],
    ['hangs during a create', { 'session.create': 'hang' }, /did not answer/],
    ['sends bad data', { hello: 'garbage' }, /closed the connection/],
    ['sends bad data during a create', { 'session.create': 'garbage' }, /closed/],
    ['refuses the version', { hello: 'refuse' }, /version of the protocol/],
    ['answers a create with an error', { 'session.create': 'bad_request' }, /asked to fail/],
  ]) {
    it(`gives up in time when the server ${name}`, async () => {
      Object.assign(server.faults, fault);
      const dir = scratchConfigDir();
      const keeper = createKeeper({
        file: path.join(dir, 'kept.json'), stableUrl: true, server: server.name, strip: [], which: () => null, log() {}, onNotice() {}, adopt: () => true, onGone() {},
        backends: { rex: () => ({ create: (o) => rex.create(o, {}, server.io) }) },
        limits: { attach: 400, prepare: 400, create: 400, end: 400 },
      });
      keeper.setBackend('rex');
      const t0 = Date.now();
      assert.equal(await keeper.open(launch('t1'), { id: 't1' }), null);
      assert.ok(Date.now() - t0 < 1500);
      assert.match(keeper.notice(), reason);
      const t1 = Date.now();
      await keeper.endAll();
      assert.ok(Date.now() - t1 < 1000);
      keeper.close();
    });
  }
});

describe('rex transport', () => {
  it('tells a pipe address from a folder', () => {
    const { isAddress, toAddress } = pipes();
    for (const s of ['\\\\.\\pipe\\rex-1', 'npipe:////./pipe/rex-1', '//./pipe/rex-1']) {
      assert.equal(isAddress(s), true);
      assert.equal(toAddress(s), '\\\\.\\pipe\\rex-1');
    }
    assert.equal(isAddress('C:\\rex'), false);
  });

  it('tells a socket address from a folder', () => {
    const { isAddress, toAddress } = sockets();
    for (const s of ['unix:///run/a%20b/rex.sock', '/run/a b/rex.sock']) {
      assert.equal(isAddress(s), true);
      assert.equal(toAddress(s), '/run/a b/rex.sock');
    }
    assert.equal(isAddress(os.tmpdir()), false);
    assert.equal(isAddress(''), false);
  });
});
