const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createAddonUnsettled, MAX_COUNT } = require('../lib/addon-unsettled');
const { scratchConfigDir, startServer } = require('./helpers/server');

const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const entry = { id: 'a1', addedAt: 5, run: 'node x.js', url: 'http://localhost:4100/page?s={sessionId}', port: 4200 };
const record = (rev, more) => ({ rev, addedAt: 5, data: null, requests: {}, pushes: [], ...more });

describe('the number of unsettled items', () => {
  const dirs = [];
  after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

  function open({ answer = () => ({ count: 1 }), state = { state: 'up' }, source = { entry, path: '/unsettled' }, dir } = {}) {
    if (!dir) {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-unsettled-'));
      dirs.push(dir);
    }
    const posts = [];
    const changes = [];
    const log = [];
    const unsettled = createAddonUnsettled({
      dir,
      sourceOf: () => source,
      ensure: async () => state,
      post: async (url, body) => { posts.push([url, body]); return answer(body); },
      onChange: (c) => changes.push(c),
      log: (m) => log.push(m),
    });
    return { dir, posts, changes, log, ...unsettled };
  }

  it('is what the server of the add-on answers for the record, and is there after a restart', async () => {
    const u = open({ answer: ({ record: r }) => ({ count: r.rev + 1 }) });
    await u.update(S1, 'a1', record(1));
    assert.deepEqual(u.posts, [['http://localhost:4200/unsettled', { sessionId: S1, record: record(1) }]]);
    assert.deepEqual(u.changes, [{ sessionId: S1, addonId: 'a1', count: 2 }]);
    const again = open({ dir: u.dir });
    assert.deepEqual(again.counts(S1, [entry]), { a1: 2 });
    assert.deepEqual(again.counts(S2, [entry]), {});
    assert.deepEqual(again.counts(S1, [{ ...entry, addedAt: 6 }]), {});
    assert.deepEqual(open({ dir: u.dir, source: null }).counts(S1, [entry]), {});
    assert.equal(again.posts.length, 0);
  });

  it('asks once at a time, then only for the newest record, and drops the answer for an older one', async () => {
    const waits = [];
    const u = open({ answer: ({ record: r }) => new Promise((done) => waits.push(() => done({ count: r.rev * 10 }))) });
    const tick = () => new Promise((r) => setImmediate(r));
    const first = u.update(S1, 'a1', record(1));
    u.update(S1, 'a1', record(2));
    u.update(S1, 'a1', record(3));
    await tick();
    assert.equal(waits.length, 1);
    waits[0]();
    await tick();
    assert.deepEqual([u.posts.map(([, b]) => b.record.rev), u.changes], [[1, 3], []]);
    waits[1]();
    await first;
    assert.deepEqual(u.changes.map((c) => c.count), [30]);
    assert.equal(u.posts.length, 2);
  });

  it('keeps the number of a later write that another board has saved', async () => {
    const u = open({ answer: () => ({ count: 4 }) });
    await u.update(S1, 'a1', record(7));
    await open({ dir: u.dir, answer: () => ({ count: 9 }) }).update(S1, 'a1', record(6));
    assert.deepEqual(u.counts(S1, [entry]), { a1: 4 });
  });

  it('stays as it was after a bad answer or no server, with one log line, and has a maximum', async () => {
    const u = open({ answer: () => ({ count: 3 }) });
    await u.update(S1, 'a1', record(1));
    const answers = [-1, 1.5, '2', null, undefined].map((count) => ({ count })).concat([null, []]);
    const all = [...answers.map((a) => ({ answer: () => a })), { answer: () => { throw new Error('gone'); } }, { state: { state: 'conflict', error: 'Another program uses port 4200' } }, { state: { state: 'none' } }];
    for (const o of all) {
      const bad = open({ dir: u.dir, ...o });
      await bad.update(S1, 'a1', record(2));
      assert.deepEqual([bad.log.length, bad.changes, bad.counts(S1, [entry])], [1, [], { a1: 3 }]);
      if (o.state) assert.equal(bad.posts.length, 0);
    }
    const many = open({ dir: u.dir, answer: () => ({ count: 5000 }) });
    await many.update(S1, 'a1', record(3));
    assert.deepEqual(many.counts(S1, [entry]), { a1: MAX_COUNT });
  });

  it('goes to 0 with a reset, also when the server then does not answer', async () => {
    const u = open({ answer: () => ({ count: 3 }) });
    await u.update(S1, 'a1', record(1));
    const off = open({ dir: u.dir, state: { state: 'failed', error: 'Exited' } });
    await off.update(S1, 'a1', record(2), { reset: true });
    assert.deepEqual([off.changes.map((c) => c.count), off.counts(S1, [entry])], [[0], { a1: 0 }]);
  });

  it('asks nothing for an add-on that gives no number', async () => {
    const u = open({ source: null });
    await u.update(S1, 'a1', record(1));
    assert.deepEqual([u.posts, u.log, fs.readdirSync(u.dir)], [[], [], []]);
  });
});

// Its number is of the open requests. The file is for the test: each question it got.
const SERVER = `
const fs = require('node:fs');
require('node:http').createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  if (req.url === '/stop') return res.end(() => process.exit());
  if (req.url !== '/unsettled') return res.end('page');
  const { sessionId, record } = JSON.parse(body);
  fs.appendFileSync('asked.txt', sessionId + ' ' + record.rev + '\\n');
  res.end(JSON.stringify({ count: Object.values(record.requests).filter((r) => r.state === 'open').length }));
}).listen(process.env.PORT, '127.0.0.1');
`;

describe('the number of unsettled items on a board', () => {
  const stops = [];
  const got = [];
  const other = http.createServer((req, res) => { got.push(req.url); res.end('{"count":7}'); });
  let dir;
  let base;
  let folder;
  let own;
  let events;
  let seen = '';
  const contract = {
    version: 1,
    unsettled: '/unsettled',
    inputs: { ask: { description: 'A question', actions: ['answer'], schema: { type: 'object' } } },
    actions: { answer: { description: 'The answer' } },
  };
  const ask = { input: 'ask', data: {} };
  const listen = async (server) => {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return server.address().port;
  };
  before(async () => {
    dir = scratchConfigDir();
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-unsettled-'));
    fs.writeFileSync(path.join(folder, 'server.js'), SERVER);
    const project = path.join(dir, 'projects', 'demo');
    fs.mkdirSync(project, { recursive: true });
    for (const id of [S1, S2]) fs.writeFileSync(path.join(project, `${id}.jsonl`), `${JSON.stringify({ type: 'user', uuid: id, sessionId: id, cwd: dir, timestamp: new Date().toISOString(), message: { role: 'user', content: 'Demo' } })}\n`);
    const probe = http.createServer();
    own = await listen(probe);
    await new Promise((r) => probe.close(r));
    // In the file, because an add over the API needs the token of a terminal, which is off here.
    const stored = (id, port, run) => ({ id, url: `http://localhost:${port}/`, title: id, place: 'rail', run, cwd: folder, contract, addedAt: Date.now() });
    fs.mkdirSync(path.join(dir, '.cck'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.cck', 'addons.json'), JSON.stringify({ nextId: 9, global: [stored('a1', own, 'node server.js'), stored('a2', await listen(other), 'node other.js')], sessions: {} }));
    base = await startServer({ after: (fn) => stops.push(fn) }, dir);
    events = await fetch(`${base}/api/events`);
    (async () => { for await (const chunk of events.body.pipeThrough(new TextDecoderStream())) seen += chunk; })().catch(() => {});
  });
  after(async () => {
    other.closeAllConnections();
    other.close();
    await events?.body.cancel?.().catch(() => {});
    // The end of the test kills the board, which then cannot stop the server it started.
    await fetch(`http://127.0.0.1:${own}/stop`).then((r) => r.text()).catch(() => {});
    for (const stop of stops) await stop();
    // Not rmSync: on Windows it does not wait between its retries, and the server can hold its folder a moment longer.
    await fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  const api = async (method, url, body) =>
    (await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) })).json();
  const until = async (test) => {
    for (let i = 0; !(await test()); i++) {
      assert.ok(i < 200, `not in time: ${seen.slice(-500)}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const numbers = async (sid = S1) => (await api('GET', `/api/addons?session=${sid}`)).unsettled;

  it('starts the server for the first record, follows each write, and does not write the record', async () => {
    const relay = `/api/addons/a1/relay/${S1}`;
    assert.deepEqual(await numbers(), {});
    const event = (count) => () => seen.includes(JSON.stringify({ type: 'addon:unsettled', sessionId: S1, addonId: 'a1', count }));

    await api('POST', relay, { requests: { q1: ask, q2: ask } });
    await until(event(2));
    assert.deepEqual([await numbers(), await numbers(S2)], [{ a1: 2 }, {}]);
    assert.equal((await api('GET', relay)).record.rev, 1);
    assert.equal(fs.readFileSync(path.join(folder, 'asked.txt'), 'utf8'), `${S1} 1\n`);

    await api('POST', `${relay}/push`, { items: [{ action: 'answer', request: 'q1' }] });
    await until(event(1));
    assert.deepEqual((await api('PUT', '/api/addons/a1/settings', { session: S1, scope: 'session', values: {} })).unsettled, { a1: 1 });
    assert.deepEqual((await api('GET', '/api/addons?session=..')).unsettled, {});

    await api('POST', relay, { reset: true });
    await until(event(0));
  });

  it('sends no record to another program on the port', async () => {
    assert.equal((await api('POST', '/api/addons/a2/start')).state, 'conflict');
    assert.equal((await api('POST', `/api/addons/a2/relay/${S2}`, { requests: { q1: ask } })).rev, 1);
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual([got, await numbers(S2)], [[], {}]);
  });
});
