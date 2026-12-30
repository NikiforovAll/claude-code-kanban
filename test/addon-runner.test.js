const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAddonRunner, urlPort } = require('../lib/addon-runner');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cck-addon-runner-'));

describe('add-on runner', () => {
  it('reads the port of a URL, with the protocol default', () => {
    assert.deepEqual(urlPort('http://localhost:4117/?cwd=x'), { host: 'localhost', port: 4117 });
    assert.deepEqual(urlPort('http://127.0.0.1/'), { host: '127.0.0.1', port: 80 });
    assert.deepEqual(urlPort('http://[::1]:5000/'), { host: '::1', port: 5000 });
  });

  it('starts nothing for an entry with no run, or when the port answers', async () => {
    const logDir = tmpDir();
    const runner = createAddonRunner({ logDir, probe: async () => true });
    assert.deepEqual(await runner.ensure({ id: 'a1', url: 'http://localhost:4117/' }), { state: 'none' });
    assert.deepEqual(await runner.ensure({ id: 'a1', url: 'http://localhost:4117/', run: 'node -e "process.exit(1)"' }), { state: 'up' });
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
