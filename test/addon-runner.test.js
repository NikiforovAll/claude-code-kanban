const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { urlPort } = require('../lib/addon-address');
const { createAddonPorts } = require('../lib/addon-ports');
const { createAddonRunner } = require('../lib/addon-runner');
const { isPidAlive } = require('../lib/live-sessions');
const { listeners, startTime, parseNetstat, parseSs } = require('../lib/port-owner');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cck-addon-runner-'));

describe('add-on runner', () => {
  it('reads the port of a URL, with the protocol default', () => {
    assert.deepEqual(urlPort('http://localhost:4117/?cwd=x'), { host: 'localhost', port: 4117 });
    assert.deepEqual(urlPort('http://127.0.0.1/'), { host: '127.0.0.1', port: 80 });
    assert.deepEqual(urlPort('http://[::1]:5000/'), { host: '::1', port: 5000 });
  });

  it('starts nothing for an entry with no run, or when another program answers the port', async () => {
    const logDir = tmpDir();
    const runner = createAddonRunner({ logDir, probe: async () => true });
    assert.deepEqual(await runner.ensure({ id: 'a1', url: 'http://localhost:4117/' }), { state: 'none' });
    assert.deepEqual(await runner.ensure({ id: 'a1', url: 'http://localhost:4117/', run: 'node -e "process.exit(1)"' }), { state: 'conflict', port: 4117, error: 'Another program uses port 4117' });
    assert.equal(fs.existsSync(path.join(logDir, 'a1.log')), false);
  });

  it('runs the command with PORT set and is up once the port answers', async () => {
    const logDir = tmpDir();
    const log = path.join(logDir, 'a2.log');
    const probe = async () => fs.existsSync(log) && fs.readFileSync(log, 'utf8').includes('port ');
    const runner = createAddonRunner({ logDir, probe });
    const entry = {
      id: 'a2',
      url: 'http://localhost:4118/{cwd}',
      run: `node -e "console.log('port ' + process.env.PORT); setInterval(() => {}, 1000)"`,
    };
    const pending = runner.ensure(entry);
    const second = runner.ensure(entry);
    assert.deepEqual(await pending, { state: 'up' });
    assert.deepEqual(await second, { state: 'up' });
    runner.shutdown();
    assert.match(fs.readFileSync(log, 'utf8'), /port 4118/);
    runner.retain([]);
    assert.equal(fs.existsSync(log), false);
  });

  it('restarts its own server and leaves one it did not start', async () => {
    const logDir = tmpDir();
    const runner = createAddonRunner({ logDir });
    const entry = {
      id: 'a4',
      url: 'http://127.0.0.1:4121/',
      run: `node -e "console.log(process.pid); require('net').createServer().listen(+process.env.PORT, '127.0.0.1')"`,
    };
    const pid = () => fs.readFileSync(path.join(logDir, 'a4.log'), 'utf8').trim();
    try {
      assert.equal(await runner.status(entry), 'stopped');
      assert.deepEqual(await runner.ensure(entry), { state: 'up' });
      assert.equal(await runner.status(entry), 'running');
      const first = pid();
      const started = runner.startedAt(entry);
      await runner.ensure(entry);
      assert.equal(runner.startedAt(entry), started);
      assert.deepEqual(await runner.restart(entry), { state: 'up' });
      assert.notEqual(pid(), first);
      assert.ok(runner.startedAt(entry) > started);
      const other = createAddonRunner({ logDir: tmpDir() });
      assert.equal(await other.status(entry), 'external');
      assert.equal(other.startedAt(entry), null);
      assert.equal((await other.restart(entry)).state, 'external');
    } finally {
      runner.shutdown();
    }
  });

  it('stops a server and frees its port, so an entry with another run and port starts in its place', async () => {
    const runner = createAddonRunner({ logDir: tmpDir() });
    const run = (text) => `node -e "/* ${text} */ require('net').createServer().listen(+process.env.PORT, '127.0.0.1')"`;
    const old = { id: 'a6', url: 'http://127.0.0.1:4123/', run: run('old') };
    const next = { id: 'a6', url: 'http://127.0.0.1:4124/', run: run('new') };
    try {
      await runner.ensure(old);
      assert.equal(await runner.stop(old), null);
      assert.deepEqual([runner.owns(old), await runner.status(old)], [false, 'stopped']);
      runner.retain([next]);
      assert.equal((await runner.ensure(next)).state, 'up');
      assert.equal(await runner.status(next), 'running');
    } finally {
      runner.shutdown();
    }
  });

  it('keeps a server whose entry is the same, and stops it once the entry changes or goes', async () => {
    const runner = createAddonRunner({ logDir: tmpDir() });
    const entry = {
      id: 'a5',
      url: 'http://127.0.0.1:4122/',
      run: `node -e "require('net').createServer().listen(+process.env.PORT, '127.0.0.1')"`,
    };
    const gone = async () => {
      for (let i = 0; i < 30 && (await runner.status(entry)) !== 'stopped'; i++) await new Promise((r) => setTimeout(r, 100));
      return runner.status(entry);
    };
    try {
      assert.deepEqual(await runner.ensure(entry), { state: 'up' });
      runner.retain([{ ...entry, title: 'Renamed' }]);
      assert.equal(await runner.status(entry), 'running');
      runner.retain([{ ...entry, cwd: os.tmpdir() }]);
      assert.equal(await gone(), 'stopped');
      assert.deepEqual(await runner.ensure(entry), { state: 'up' });
      runner.retain([]);
      assert.equal(await gone(), 'stopped');
    } finally {
      runner.shutdown();
    }
  });

  it('shares one server between entries that start it the same way, and stops it once none does', async () => {
    const logDir = tmpDir();
    const runner = createAddonRunner({ logDir });
    const run = `node -e "require('net').createServer().listen(+process.env.PORT, '127.0.0.1')"`;
    const mine = { id: 'a6', url: 'http://127.0.0.1:4123/?session=s1', run };
    const theirs = { id: 'a7', url: 'http://127.0.0.1:4123/?session=s2', run };
    const gone = async (entry) => {
      for (let i = 0; i < 30 && (await runner.status(entry)) !== 'stopped'; i++) await new Promise((r) => setTimeout(r, 100));
      return runner.status(entry);
    };
    try {
      const [a, b] = await Promise.all([runner.ensure(mine), runner.ensure(theirs)]);
      assert.deepEqual([a, b], [{ state: 'up' }, { state: 'up' }]);
      assert.equal(runner.owns(mine), true);
      assert.equal(runner.owns(theirs), true);
      runner.retain([theirs]);
      assert.equal(await runner.status(theirs), 'running');
      assert.equal(fs.existsSync(path.join(logDir, 'a6.log')), true);
      runner.retain([{ ...mine, run: 'node other.js' }]);
      assert.equal(await gone(theirs), 'stopped');
      assert.equal(runner.owns(theirs), false);
      assert.equal(fs.existsSync(path.join(logDir, 'a6.log')), true);
      runner.retain([]);
      assert.equal(fs.existsSync(path.join(logDir, 'a6.log')), false);
    } finally {
      runner.shutdown();
    }
  });

  it('fails with the exit code and the log when the command exits, and stops after 3 starts a minute', async () => {
    const logDir = tmpDir();
    const runner = createAddonRunner({ logDir, probe: async () => false });
    const entry = { id: 'a3', url: 'http://localhost:4119/', run: 'node -e "process.exit(3)"' };
    const r = await runner.ensure(entry);
    assert.equal(r.state, 'failed');
    assert.match(r.error, /code 3/);
    assert.equal(r.log, path.join(logDir, 'a3.log'));
    await runner.ensure(entry);
    await runner.ensure(entry);
    assert.match((await runner.ensure(entry)).error, /3 times in a minute/);
  });

  it('deletes the logs no entry names, also those of an earlier board run', () => {
    const logDir = tmpDir();
    for (const id of ['a1', 'a2']) fs.writeFileSync(path.join(logDir, `${id}.log`), 'old');
    fs.writeFileSync(path.join(logDir, 'notes.txt'), 'keep');
    createAddonRunner({ logDir }).retain([{ id: 'a1', url: 'http://localhost:4130/', run: 'x' }]);
    assert.deepEqual(fs.readdirSync(logDir).sort(), ['a1.log', 'notes.txt']);
  });

  it('takes an entry whose URL does not parse without throwing', async () => {
    const runner = createAddonRunner({ logDir: tmpDir(), probe: async () => false });
    const bad = { id: 'a9', url: 'http://localhost:bad/', run: 'node server.js' };
    runner.retain([bad]);
    assert.equal(runner.owns(bad), false);
    assert.equal(await runner.status(bad), 'stopped');
    assert.match((await runner.ensure(bad)).error, /Not a URL/);
    assert.equal((await runner.restart(bad)).state, 'failed');
  });

  it('starts the server with the env it is given, and tells which entries share a server', async () => {
    const logDir = tmpDir();
    const runner = createAddonRunner({ logDir, probe: async () => false, env: (entry) => ({ ...process.env, CCK_ADDON_ID: entry.id }) });
    const run = 'node -e "console.log(process.env.CCK_ADDON_ID, process.env.PORT); process.exit(3)"';
    const entry = { id: 'a5', url: 'http://localhost:4131/', run };
    await runner.ensure(entry);
    assert.match(fs.readFileSync(path.join(logDir, 'a5.log'), 'utf8'), /a5 4131/);
    assert.equal(runner.sameServer(entry, { ...entry, id: 'a6', url: 'http://localhost:4131/?s=2' }), true);
    assert.equal(runner.sameServer(entry, { ...entry, id: 'a7', run: 'node other.js' }), false);
    assert.equal(runner.sameServer({ id: 'a8', url: entry.url }, { id: 'a9', url: entry.url }), false);
  });
});

describe('the server on the port of an add-on', () => {
  const DEAD = 2 ** 31 - 2;
  const listen = `require('net').createServer().listen(+process.env.PORT, '127.0.0.1')`;
  const run = `node -e "${listen}"`;
  const freePort = () =>
    new Promise((resolve) => {
      const srv = require('node:net').createServer().listen(0, '127.0.0.1', () => {
        const { port } = srv.address();
        srv.close(() => resolve(port));
      });
    });
  const until = async (test) => {
    for (let i = 0; i < 100; i++) {
      if (await test()) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.fail(`timed out: ${test}`);
  };

  // Boards on the config dirs of one user, with a count of the process queries. `boardPid` of one that is "killed" is dead.
  function computer(t) {
    const root = tmpDir();
    const calls = { listeners: 0, startTime: 0 };
    const owner = {
      listeners: (port) => (calls.listeners++, listeners(port)),
      startTime: (pid) => (calls.startTime++, startTime(pid)),
    };
    const board = (dir = 'a', boardPid = process.pid) => {
      fs.mkdirSync(path.join(root, dir), { recursive: true });
      const records = createAddonPorts({ configDir: path.join(root, dir), file: path.join(root, 'ports.json') });
      const runner = createAddonRunner({ logDir: path.join(root, dir, 'logs'), records, owner, boardPid, exitMs: 1000 });
      t.after(() => runner.shutdown());
      return { ...runner, records, recorded: () => until(() => records.servers().some((r) => r.pid && r.boardPid === boardPid)) };
    };
    return { board, calls };
  }

  // A server that no board knows, as a developer starts it.
  async function foreign(t, port) {
    const child = spawn(process.execPath, ['-e', listen], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
    t.after(() => child.kill());
    await until(async () => (await listeners(port))?.length);
    return child;
  }

  it('reads who listens from the tools of each system', () => {
    const netstat = ['  TCP    127.0.0.1:4172     0.0.0.0:0      LISTENING    77', '  TCP    [::1]:4172     [::]:0      ABHÖREN    78', '  TCP    [::1]:4172    [::1]:9    ESTABLISHED    79', '  TCP    0.0.0.0:14172     0.0.0.0:0      LISTENING    80'];
    assert.deepEqual(parseNetstat(netstat.join('\r\n'), 4172), [77, 78]);
    assert.deepEqual(parseSs('LISTEN 0 511 127.0.0.1:4172 0.0.0.0:* users:(("node",pid=77,fd=18))'), [77]);
  });

  it('shows no page of another program, until the user says so, and only on that board', async (t) => {
    const { board, calls } = computer(t);
    const port = await freePort();
    const entry = { id: 'a1', title: 'Review', url: `http://127.0.0.1:${port}/`, port, run };
    await foreign(t, port);
    const one = board();
    const conflict = { state: 'conflict', port, error: `Another program uses port ${port}` };
    assert.deepEqual(await one.ensure(entry), conflict);
    assert.deepEqual(await one.conflictOf(entry), conflict);
    assert.deepEqual(await one.ensure(entry, { anyway: true }), { state: 'up' });
    assert.deepEqual(await one.ensure(entry), { state: 'up' });
    assert.equal(await one.conflictOf(entry), null);
    assert.equal((await board('a', process.ppid).ensure(entry)).state, 'conflict');
    assert.equal(calls.startTime, 0, 'an unknown program costs no PowerShell');
  });

  it('names another add-on on the port, and never shows it', async (t) => {
    const { board } = computer(t);
    const port = await freePort();
    const mine = { id: 'a1', title: 'Review', url: `http://127.0.0.1:${port}/`, run };
    const other = { ...mine, id: 'a2', title: 'Notes', cwd: os.tmpdir() };
    const one = board();
    await one.ensure(mine);
    await one.recorded();
    assert.deepEqual(await one.ensure(other, { anyway: true }), { state: 'conflict', port, by: 'Review', error: `Review uses port ${port}` });
    assert.equal((await one.ensure(mine)).state, 'up');
  });

  it("shares the server of another board of its config dir, and of another dir only without a port of its own", async (t) => {
    const { board, calls } = computer(t);
    const port = await freePort();
    const entry = { id: 'a1', title: 'Review', url: `http://127.0.0.1:${port}/`, port, run };
    const one = board('a');
    await one.ensure(entry);
    await one.recorded();
    const asked = { ...calls };
    await one.ensure(entry);
    assert.deepEqual(calls, asked, 'its own server costs no process query');
    const second = board('a', process.ppid);
    assert.deepEqual(await second.ensure(entry), { state: 'up' });
    assert.deepEqual(await second.ensure(entry), { state: 'up' });
    assert.equal(calls.startTime - asked.startTime, 1, 'the start time is asked once for a process');
    const other = board('b', process.ppid);
    assert.match((await other.ensure(entry)).error, /^Review in .* uses port/);
    assert.deepEqual(await other.ensure({ ...entry, port: undefined }), { state: 'up' });
    for (const b of [second, other]) {
      await b.sweep([]);
      b.retain([]);
      b.shutdown();
    }
    assert.equal(await one.status(entry), 'running');
    assert.equal((await listeners(port)).length, 1);
  });

  it('knows its server after the shell has ended, and stops it', async (t) => {
    const { board } = computer(t);
    const port = await freePort();
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, 'server.js'), listen);
    fs.writeFileSync(path.join(dir, 'start.js'), `require('child_process').spawn(process.execPath, ['server.js'], { detached: true, stdio: 'ignore' }).unref(); setTimeout(() => process.exit(), 1500)`);
    const entry = { id: 'a1', title: 'Review', url: `http://127.0.0.1:${port}/`, port, run: 'node start.js', cwd: dir };
    const one = board();
    assert.deepEqual(await one.ensure(entry), { state: 'up' });
    await one.recorded();
    await new Promise((r) => setTimeout(r, 2500));
    assert.deepEqual(await one.ensure(entry), { state: 'up' });
    assert.deepEqual([one.owns(entry), await one.status(entry)], [true, 'running']);
    assert.equal(await one.stop(entry), null);
    assert.deepEqual([await one.status(entry), one.records.servers()], ['stopped', []]);
  });

  const slowExit = "const s = require('net').createServer().listen(+process.env.PORT, '127.0.0.1'); process.on('SIGTERM', () => { s.close(); setTimeout(() => process.exit(), 600); });";
  const noExit = `${listen}; process.on('SIGTERM', () => {});`;
  const stops = [
    { name: 'closes its port before it exits, after the shell has ended', server: slowExit, shell: 'ended' },
    { name: 'ignores SIGTERM, after the shell has ended', server: noExit, shell: 'ended' },
    { name: 'ignores SIGTERM and is the child', server: noExit },
    { name: 'ignores SIGTERM while its shell does not', server: noExit, shell: 'running' },
  ];
  for (const { name, server, shell } of stops) {
    it(`is stopped once stop() is done, for a server that ${name}`, { timeout: 15_000 }, async (t) => {
      const { board } = computer(t);
      const port = await freePort();
      const dir = tmpDir();
      const file = (f) => path.join(dir, f);
      fs.writeFileSync(file('server.js'), server);
      fs.writeFileSync(
        file('start.js'),
        `require('fs').writeFileSync('shell.pid', String(process.pid));
        require('child_process').spawn(process.execPath, ['server.js'], { detached: ${shell === 'ended'}, stdio: 'ignore' }).unref();
        setInterval(() => require('fs').existsSync('end') && process.exit(), 50);`,
      );
      const entry = { id: 'a1', title: 'Review', url: `http://127.0.0.1:${port}/`, port, run: shell ? 'node start.js' : 'node server.js', cwd: dir };
      const one = board();
      assert.deepEqual(await one.ensure(entry), { state: 'up' });
      await one.recorded();
      const [{ pid }] = one.records.servers();
      t.after(() => isPidAlive(pid) && process.kill(pid, 'SIGKILL'));
      if (shell === 'ended') {
        fs.writeFileSync(file('end'), '');
        await until(() => !isPidAlive(Number(fs.readFileSync(file('shell.pid'), 'utf8'))));
      }
      assert.equal(await one.stop(entry), null);
      assert.deepEqual([await one.status(entry), isPidAlive(pid), one.records.servers()], ['stopped', false, []]);
    });
  }

  // What a board that was killed leaves: its server, and the record with the pid of a board that is gone.
  async function leftover(t, records, port, more) {
    const child = await foreign(t, port);
    const record = { port, pid: child.pid, startedAt: await startTime(child.pid), run, cwd: '', title: 'Review', boardPid: DEAD, ...more };
    records.putServer(record);
    return child;
  }

  it('starts the server of a killed board again on the same port', async (t) => {
    const { board } = computer(t);
    const port = await freePort();
    const entry = { id: 'a1', title: 'Review', url: `http://127.0.0.1:${port}/`, port, run };
    const one = board();
    const old = await leftover(t, one.records, port);
    const gone = once(old, 'exit');
    await one.sweep([entry]);
    assert.equal(old.exitCode, null, 'an entry needs it, so it waits for the open');
    assert.deepEqual(await one.ensure(entry), { state: 'up' });
    await gone;
    assert.equal(one.owns(entry), true);
  });

  it('stops the server of a killed board that no entry needs, and never one it cannot be sure of', async (t) => {
    const { board } = computer(t);
    const one = board();
    const ports = [await freePort(), await freePort(), await freePort()];
    const mine = await leftover(t, one.records, ports[0]);
    const otherStart = await leftover(t, one.records, ports[1], { startedAt: 1000 });
    const otherDir = await leftover(t, board('b').records, ports[2]);
    const gone = once(mine, 'exit');
    await one.sweep([]);
    await gone;
    assert.deepEqual([otherStart.exitCode, otherDir.exitCode], [null, null]);
    const entry = { id: 'a1', title: 'Review', url: `http://127.0.0.1:${ports[1]}/`, port: ports[1], run };
    assert.equal((await one.ensure(entry)).error, `Another program uses port ${ports[1]}`);
  });

  it('names the PORT rule when the server listens on another port', async () => {
    let time = 0;
    const runner = createAddonRunner({ logDir: tmpDir(), probe: async () => false, now: () => (time += 5000) });
    const r = await runner.ensure({ id: 'a1', url: 'http://127.0.0.1:4140/', run: 'node -e "setInterval(() => {}, 1000)"' });
    assert.match(r.error, /^No answer on port 4140 in 20 s\. The server must listen on the port in the PORT variable$/);
  });
});
