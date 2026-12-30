const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { compileContract } = require('../lib/addon-contract');
const { createAddonRelay, formatPushMarkdown, MAX_REQUESTS, MAX_PUSHES, MAX_RECORD } = require('../lib/addon-relay');
const { createAddonStore } = require('../lib/addons');
const { formatAddonPush } = require('../lib/session-events');
const { scratchConfigDir, startServer } = require('./helpers/server');

const PUBLISH = path.join(__dirname, 'fixtures', 'publish-addon');
const manifest = JSON.parse(fs.readFileSync(path.join(PUBLISH, 'addon.json'), 'utf8'));
const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const version = (title) => ({ input: 'version', data: { title } });
const yes = (request) => ({ action: 'answer', request, data: { choice: 'yes' } });

describe('the add-on relay record', () => {
  const dirs = [];
  after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
  const addon = { id: 'a1', addedAt: 5, contract: compileContract(manifest.contract) };
  function open() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-relay-'));
    dirs.push(dir);
    const changes = [];
    return { dir, changes, relay: createAddonRelay({ dir, onChange: (c) => changes.push(c), now: () => 9 }) };
  }
  const faults = (fn) => {
    try {
      fn();
    } catch (e) {
      assert.equal(e.status, 400);
      return e.errors.map((x) => `${x.at}: ${x.message}`);
    }
    assert.fail('not refused');
  };
  const two = { data: { results: {} }, requests: { q1: version('One?'), q2: version('Two?') } };

  it('takes an update, tells the open count, and the same file again writes nothing', () => {
    const { relay, changes } = open();
    assert.deepEqual(relay.read(S1, addon), { rev: 0, addedAt: 5, data: null, requests: {}, pushes: [] });
    relay.update(S1, addon, two);
    relay.update(S1, addon, two);
    assert.deepEqual(changes, [{ sessionId: S1, addonId: 'a1', rev: 1, open: 2 }]);
    relay.push(S1, addon, [yes('q1')]);
    relay.update(S1, addon, two);
    assert.equal(relay.read(S1, addon).requests.q1.state, 'answered');
    assert.deepEqual(relay.read(S2, addon).requests, {});
  });

  it('saves all of an update or none, and names each fault', () => {
    const { relay, changes } = open();
    relay.update(S1, addon, two);
    relay.push(S1, addon, [yes('q1')]);
    const before = relay.read(S1, addon);
    const bad = { more: 1, requests: { q3: version('Three?') } };
    assert.deepEqual(faults(() => relay.update(S1, addon, bad)), ['more: is not a known field']);
    assert.deepEqual(faults(() => relay.update(S1, addon, { data: { x: 1 }, requests: { q2: version('New?'), 'a b': {}, q3: version(3) }, withdraw: ['q1', 'q9'] })), [
      'data: must NOT have additional properties: x',
      'requests.q2: was sent before with other content: withdraw it and send a new id',
      'requests.a b: must be 1 to 64 letters, digits, ".", "_" or "-"',
      'requests.q3.data.title: must be string',
      'withdraw.0: q1 is already answered',
      'withdraw.1: no request q9',
    ]);
    assert.deepEqual(faults(() => relay.update(S1, addon, JSON.parse('{"requests":{"__proto__":{"title":"x"}}}'))).length, 1);
    assert.deepEqual(relay.read(S1, addon), before);
    assert.equal(changes.length, 2);
  });

  it('takes two inputs in one send, each checked with its own schema, or saves none', () => {
    const { relay } = open();
    const both = { requests: { q1: version('One?'), t1: { input: 'question', data: { text: 'Which tag?' } } } };
    assert.deepEqual(faults(() => relay.update(S1, addon, { requests: {
      ...both.requests,
      b1: { input: 'nope', data: {} },
      b2: { input: 'question', data: { title: 'One?' } },
      b3: { data: {} },
      b4: { input: 'version' },
      b5: { ...version('x'), more: 1 },
      b6: 'x',
    } })), [
      'requests.b1.input: must be one of version, question',
      "requests.b2.data: must have required property 'text'",
      'requests.b2.data: must NOT have additional properties: title',
      'requests.b3.input: must be one of version, question',
      'requests.b4.data: is required',
      'requests.b5.more: is not a known field',
      'requests.b6: must be an object with input and data',
    ]);
    assert.equal(relay.read(S1, addon).rev, 0);
    assert.deepEqual(relay.update(S1, addon, both).requests.t1, { state: 'open', input: 'question', data: { text: 'Which tag?' } });
    assert.match(faults(() => relay.update(S1, addon, { requests: { t1: { input: 'version', data: { text: 'Which tag?' } } } }))[0], /other content/);

    const reply = { action: 'reply', request: 't1', data: { text: 'v2' } };
    assert.deepEqual(faults(() => relay.push(S1, addon, [yes('t1'), { ...reply, request: 'q1' }, { action: 'reply', data: { text: 'x' } }, { action: 'later', request: 'zz' }])), [
      'items.0.action: must be one of reply for the input question',
      'items.1.action: must be one of answer for the input version',
      'items.2.request: must be the id of an open request',
      'items.3.request: later answers no request',
    ]);
    const { record } = relay.push(S1, addon, [yes('q1'), reply]);
    assert.deepEqual([record.requests.q1.response.action, record.requests.t1.response], ['answer', { action: 'reply', data: { text: 'v2' } }]);
  });

  it('lets two inputs share an action, and refuses an answer to an input that the contract lost', () => {
    const { relay } = open();
    const shared = structuredClone(manifest.contract);
    shared.inputs.question.actions = ['answer', 'reply'];
    relay.update(S1, addon, { requests: { q1: version('One?'), t1: { input: 'question', data: { text: 'x' } } } });
    relay.push(S1, { ...addon, contract: compileContract(shared) }, [yes('t1')]);
    delete shared.inputs.version;
    assert.deepEqual(faults(() => relay.push(S1, { ...addon, contract: compileContract(shared) }, [yes('q1')])), ['items.0.request: has an input that the contract no longer has']);
  });

  it('takes no requests for a contract with no inputs', () => {
    const { relay } = open();
    const { inputs, ...rest } = manifest.contract;
    const plain = { ...addon, contract: compileContract(rest) };
    assert.deepEqual(faults(() => relay.update(S1, plain, { requests: { q1: version('One?') } })), ['requests.q1: the contract takes no requests']);
    assert.equal(relay.push(S1, plain, [{ action: 'answer', data: { choice: 'yes' } }]).push.items.length, 1);
  });

  it('withdraws an open request once, and a reset starts again with a higher rev and new push ids', () => {
    const { relay } = open();
    relay.update(S1, addon, two);
    const { push } = relay.push(S1, addon, [yes('q1')]);
    relay.update(S1, addon, { withdraw: ['q2'] });
    const { rev } = relay.update(S1, addon, { withdraw: ['q2'] });
    assert.deepEqual(faults(() => relay.push(S1, addon, [yes('q2')])), ['items.0.request: is already withdrawn']);
    const fresh = relay.update(S1, addon, { reset: true, requests: { q1: version('Again?') } });
    assert.deepEqual(fresh, { rev: rev + 1, addedAt: 5, data: null, requests: { q1: { state: 'open', ...version('Again?') } }, pushes: [] });
    assert.notEqual(relay.push(S1, addon, [yes('q1')]).push.id, push.id);
  });

  it('removes requests with their answers, and items with the push that they leave empty', () => {
    const { relay, changes } = open();
    relay.update(S1, addon, two);
    const mixed = relay.push(S1, addon, [{ action: 'later' }, yes('q1'), { action: 'later' }]).push.id;
    const alone = relay.push(S1, addon, [yes('q2')]).push.id;
    const { rev } = relay.read(S1, addon);
    const after = relay.update(S1, addon, { rev, data: { results: {} }, remove: { requests: ['q1', 'q2'], items: [{ push: mixed, item: 0 }] } });
    assert.deepEqual(after.requests, {});
    assert.deepEqual(after.pushes.map((p) => [p.id, p.items]), [[mixed, [{ action: 'later' }]]]);
    assert.notEqual(alone, mixed);
    assert.equal(changes.at(-1).rev, rev + 1);
    relay.update(S1, addon, { rev: rev + 1, remove: {} });
    assert.equal(relay.read(S1, addon).rev, rev + 1);
    assert.equal(relay.update(S1, addon, { requests: { q1: version('Later?') } }).requests.q1.state, 'open');
  });

  it('refuses to remove what is not in the record, an answer without its request, and from an older rev', () => {
    const { relay } = open();
    relay.update(S1, addon, two);
    const { id } = relay.push(S1, addon, [{ action: 'later' }, yes('q1')]).push;
    const before = relay.read(S1, addon);
    const { rev } = before;
    assert.deepEqual(faults(() => relay.update(S1, addon, { rev, remove: { requests: ['q2', 'q9'], items: [{ push: id, item: 1 }, { push: id, item: 2 }, { push: 'p9', item: 0 }, { push: id, item: 'length' }, null] } })), [
      'remove.requests.1: no request q9',
      'remove.items.0: answers q1: remove that request, and its answer goes with it',
      ...[1, 2, 3, 4].map((i) => `remove.items.${i}: must be {push, item}: the id of a push and the index of an item in it`),
    ]);
    assert.deepEqual(faults(() => relay.update(S1, addon, { remove: { requests: 'q1', more: 1 } })), ['remove.more: is not a known field', 'remove.requests: must be a list of request ids']);
    assert.deepEqual(faults(() => relay.update(S1, addon, { remove: ['q1'] })), ['remove: must be an object with requests and items']);
    assert.deepEqual(faults(() => relay.update(S1, addon, { remove: { items: [{ push: id, item: 0 }] } })), ['rev: must be the rev of the record that the indexes in remove.items are from']);
    for (const change of [{ remove: { requests: ['q1'] } }, { data: { results: {} } }]) assert.throws(() => relay.update(S1, addon, { rev: rev - 1, ...change }), (e) => e.status === 409 && e.code === 'changed');
    assert.deepEqual(relay.read(S1, addon), before);
  });

  it('a removed push is never delivered, and one on its way keeps its items', async () => {
    const { relay } = open();
    const { id } = relay.push(S1, addon, [{ action: 'later' }, { action: 'later' }]).push;
    const remove = (...items) => relay.update(S1, addon, { rev: relay.read(S1, addon).rev, remove: { items: items.map((item) => ({ push: id, item })) } });
    await relay.deliver(S1, addon, id, async () => {
      assert.throws(() => remove(0), (e) => e.status === 409 && e.code === 'busy');
      return null;
    });
    remove(0);
    await relay.deliver(S1, addon, id, async (_record, push) => assert.equal(push.items.length, 1));
    remove(0);
    await assert.rejects(relay.deliver(S1, addon, id, assert.fail), (e) => e.code === 'no_push');
  });

  it('gives each written record with its change, and says when it was a reset', () => {
    const written = [];
    const { dir } = open();
    const relay = createAddonRelay({ dir, onChange: ({ rev }, { record, reset }) => written.push([rev, record.rev, reset]) });
    relay.update(S1, addon, two);
    relay.update(S1, addon, two);
    relay.push(S1, addon, [yes('q1')]);
    relay.update(S1, addon, { reset: true });
    assert.deepEqual(written, [[1, 1, false], [2, 2, false], [3, 3, true]]);
  });

  it('delivers a saved push once, keeps it after a failure, and marks nothing after a reset', async () => {
    const { relay } = open();
    const { push } = relay.push(S1, addon, [{ action: 'later' }]);
    const state = () => relay.read(S1, addon).pushes.map((p) => p.delivered);
    await assert.rejects(relay.deliver(S1, addon, push.id, async () => { throw new Error('gone'); }), /gone/);
    assert.equal(await relay.deliver(S1, addon, push.id, async () => null), false);
    assert.deepEqual(state(), [false]);
    const first = relay.deliver(S1, addon, push.id, async (record, p) => (record.rev === 1 && p.id === push.id ? 'doorbell' : null));
    await assert.rejects(relay.deliver(S1, addon, push.id, assert.fail), (e) => e.status === 409);
    assert.equal(await first, 'doorbell');
    assert.deepEqual(state(), ['doorbell']);
    assert.equal(await relay.deliver(S1, addon, push.id, assert.fail), 'doorbell');
    await assert.rejects(relay.deliver(S1, addon, 'p99', assert.fail), (e) => e.code === 'no_push');

    const second = relay.push(S1, addon, [{ action: 'later' }]).push;
    await relay.deliver(S1, addon, second.id, async () => { relay.update(S1, addon, { reset: true }); return 'doorbell'; });
    assert.deepEqual(state(), []);
  });

  it('refuses a push whole for one bad item, a second answer and an id twice', () => {
    const { relay } = open();
    relay.update(S1, addon, two);
    const before = relay.read(S1, addon);
    assert.deepEqual(faults(() => relay.push(S1, addon, [yes('q1'), { action: 'answer', request: 'q2', data: { choice: 'maybe' } }])), [
      'items.1.data.choice: must be equal to one of the allowed values: "yes", "no"',
    ]);
    assert.deepEqual(faults(() => relay.push(S1, addon, [yes('q1'), yes('q1'), yes('q7'), yes(['q2'])])), [
      'items.1.request: is twice in this push',
      'items.2.request: must be the id of an open request',
      'items.3.request: must be the id of an open request',
    ]);
    assert.deepEqual(faults(() => relay.push(S1, addon, [{ action: 'nope' }, { action: 'later', request: 'q1', data: {}, x: 1 }, 7])), [
      'items.0.action: must be one of answer, reply, later',
      'items.1.x: is not a known field',
      'items.1.action: must be one of answer for the input version',
      'items.2: must be an object',
    ]);
    assert.equal(faults(() => relay.push(S1, addon, [])).length, 1);
    assert.equal(faults(() => relay.push(S1, addon, Array(51).fill({ action: 'later' }))).length, 1);
    assert.deepEqual(relay.read(S1, addon), before);
    relay.push(S1, addon, [yes('q1')]);
    assert.deepEqual(faults(() => relay.push(S1, addon, [yes('q1')])), ['items.0.request: is already answered']);
  });

  it('holds its limits, and old pushes make room for a new answer', () => {
    const { relay } = open();
    const many = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`q${i}`, version('x')]));
    assert.match(faults(() => relay.update(S1, addon, { requests: many(MAX_REQUESTS + 1) }))[0], /at most 200 requests/);
    for (let i = 0; i <= MAX_PUSHES; i++) relay.push(S1, addon, [{ action: 'later' }]);
    assert.equal(relay.read(S1, addon).pushes.length, MAX_PUSHES);

    const loose = { ...addon, contract: compileContract({ version: 1, data: { type: 'string' }, inputs: { text: { description: 'x', actions: ['reply'], schema: { type: 'string' } } }, actions: { reply: { description: 'x' }, say: { description: 'x', schema: { type: 'string' } } } }) };
    assert.match(faults(() => relay.update(S2, loose, { requests: { q: { input: 'text', data: 'x'.repeat(17000) } } }))[0], /^requests\.q\.data: holds at most/);
    assert.match(faults(() => relay.update(S2, loose, { data: 'x'.repeat(MAX_RECORD) }))[0], /^: the record holds at most/);
    assert.match(faults(() => relay.push(S2, loose, [{ action: 'say', data: 'x'.repeat(65536) }]))[0], /^items: holds at most/);
    relay.update(S2, loose, { data: 'x'.repeat(MAX_RECORD - 100_000) });
    for (let i = 0; i < 4; i++) relay.push(S2, loose, [{ action: 'say', data: `${i}${'x'.repeat(60000)}` }]);
    assert.deepEqual(relay.read(S2, loose).pushes.map((p) => p.items[0].data[0]), ['3']);
  });

  it('drops the record of an older entry with the same id, and never writes over one it cannot read', () => {
    const { relay, dir } = open();
    relay.update(S1, addon, two);
    assert.deepEqual(relay.read(S1, { ...addon, addedAt: 6 }).requests, {});
    const file = path.join(dir, S1, 'a1.json');
    fs.writeFileSync(file, '{"rev":');
    assert.throws(() => relay.push(S1, addon, [{ action: 'later' }]), (e) => e.status === 503);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"rev":');
  });

  it('moves the records to the entry that took the place of others, and the one of a session that had its own wins', () => {
    const { relay, dir } = open();
    const [own, project, to] = [['a1', 5], ['a2', 6], ['a3', 7]].map(([id, addedAt]) => ({ ...addon, id, addedAt }));
    relay.update(S1, own, { data: { results: {} }, requests: { q1: version('Own') } });
    relay.update(S1, project, { data: { results: {} }, requests: { q1: version('Project') } });
    relay.update(S2, project, two);
    relay.push(S2, project, [yes('q1')]);
    relay.move([{ sid: S1, from: own, to }, { sid: null, from: project, to }]);
    assert.equal(relay.read(S1, to).requests.q1.data.title, 'Own');
    assert.deepEqual([relay.read(S2, to).requests.q1.state, relay.read(S2, to).pushes.length], ['answered', 1]);
    for (const sid of [S1, S2]) assert.deepEqual(fs.readdirSync(path.join(dir, sid)), ['a3.json']);
  });

  it('formats a push for the session', () => {
    const { relay } = open();
    relay.update(S1, addon, two);
    const { record, push } = relay.push(S1, addon, [yes('q1'), { action: 'later' }]);
    const md = formatPushMarkdown({ title: 'Publish?', contract: addon.contract, record, push });
    assert.match(md, /^# Push p2 from the add-on "Publish\?"\n\nThis is what the user chose or typed/);
    assert.match(md, /## 1\. answer on q1\n\nPublish this version or not\n\nRequest q1 \(version\):\n\n```json\n\{\n {2}"title": "One\?"\n\}\n```\n\nThe user's data:\n\n```json\n\{\n {2}"choice": "yes"\n\}\n```\n\n## 2\. later\n\nAsk again tomorrow\n$/);
    assert.equal(formatAddonPush({ id: 'p2', items: [yes('q1'), yes('q2')] }, 'Publish?', 'C:/f.md'), '[kanban board] User sent 2 answers from the add-on "Publish?" (push p2): C:/f.md');
    assert.match(formatAddonPush(push, 'P', 'f'), /sent 2 actions/);
    assert.match(formatAddonPush({ id: 'p1', items: [yes('q1')] }, 'P', 'f'), /sent 1 answer from/);
  });
});

describe('an add-on with a contract in the store', () => {
  function memory() {
    let disk = null;
    const log = [];
    const make = () => createAddonStore({ load: () => disk && JSON.parse(disk), save: (d) => { disk = JSON.stringify(d); }, log: (m) => log.push(m) });
    return { make, log, disk: () => JSON.parse(disk), edit: (fn) => { const d = JSON.parse(disk); fn(d); disk = JSON.stringify(d); } };
  }
  const { url, title, contract } = manifest;

  it('is checked in add(), kept on disk, replaced and dropped by an update by key, and in no list', () => {
    const m = memory();
    const store = m.make();
    assert.throws(() => store.add('global', { url, key: 'publish', contract: { version: 2 } }), (e) => e.code === 'bad_contract');
    assert.equal(store.entries().length, 0);
    const { addon } = store.add('global', { url, title, key: 'publish', contract });
    assert.deepEqual([addon.relay, 'contract' in addon], [true, false]);
    assert.deepEqual(m.disk().global[0].contract, contract);
    assert.equal(store.list('s1').global[0].relay, true);
    assert.equal(JSON.stringify([store.list('s1'), store.entries(), store.find('a1')]).includes('"actions"'), false);
    assert.deepEqual(m.make().relayEntry('a1', 's1').contract.actions, ['answer', 'reply', 'later']);

    const next = structuredClone(contract);
    delete next.actions.later;
    assert.equal(store.add('global', { url, title, key: 'publish', contract: next }).updated, true);
    assert.deepEqual(store.relayEntry('a1', 's1').contract.actions, ['answer', 'reply']);
    store.add('global', { url, title, key: 'publish' });
    assert.equal(store.relayEntry('a1', 's1').contract, null);
    assert.equal('relay' in store.list('s1').global[0], false);
  });

  it('is seen only from its own session, and with a bad contract in the file it stays a plain page', () => {
    const m = memory();
    const store = m.make();
    store.add('s1', { url, contract });
    assert.equal(store.relayEntry('a1', 's2'), null);
    assert.ok(store.relayEntry('a1', 's1').contract);
    m.edit((d) => { d.sessions.s1.addons[0].contract = { version: 7 }; });
    const again = m.make();
    assert.equal(again.list('s1').session[0].url, url);
    assert.equal(again.relayEntry('a1', 's1').contract, null);
    again.setOrder('s1', ['a1']);
    assert.deepEqual(m.disk().sessions.s1.addons[0].contract, { version: 7 });
    assert.deepEqual(m.log, ['[addons] a1: relay off, contract.version: must be 1']);
  });
});

describe('the add-on relay routes and CLI', () => {
  const stops = [];
  let dir;
  let base;
  before(async () => {
    dir = scratchConfigDir();
    const project = path.join(dir, 'projects', 'demo');
    fs.mkdirSync(project, { recursive: true });
    for (const id of [S1, S2]) fs.writeFileSync(path.join(project, `${id}.jsonl`), `${JSON.stringify({ type: 'user', uuid: id, sessionId: id, cwd: dir, timestamp: new Date().toISOString(), message: { role: 'user', content: 'Demo' } })}\n`);
    base = await startServer({ after: (fn) => stops.push(fn) }, dir);
  });
  after(async () => { for (const stop of stops) await stop(); });

  const api = async (method, url, body) => {
    const res = await fetch(base + url, { method, ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
    return { status: res.status, ...(await res.json()) };
  };
  const cli = (args, { input, session = S1 } = {}) => new Promise((resolve) => {
    const env = { ...process.env, CLAUDE_CONFIG_DIR: dir, CCK_ADDON_PORTS_FILE: path.join(dir, 'addon-ports.json'), CCK_URL: base, CLAUDE_CODE_SESSION_ID: session };
    for (const k of ['PREVIEW_SESSION', 'PORT', 'CLAUDE_DIR']) delete env[k];
    const child = execFile(process.execPath, [path.join(__dirname, '..', 'server.js'), 'addon', ...args], { env }, (e, out, err) => resolve({ code: e?.code ?? 0, out, err }));
    child.stdin.end(input ?? '');
  });
  const add = async (scope, extra = {}) => (await api('POST', '/api/addons', { scope, url: manifest.url, title: manifest.title, contract: manifest.contract, ...extra })).addon.id;

  it('answer 404 without the add-on, the session or a contract, and 400 for a bad session id or contract', async () => {
    const own = await add(S1, { url: 'http://localhost:4301/' });
    const plain = await add(S1, { url: 'http://localhost:4302/', contract: undefined });
    const statuses = await Promise.all([
      api('GET', `/api/addons/${own}/relay/${S1}`), api('GET', `/api/addons/${own}/relay/${S2}`), api('GET', `/api/addons/${plain}/relay/${S1}`),
      api('GET', `/api/addons/${own}/relay/abc`), api('GET', `/api/addons/a99/relay/${S1}/contract`), api('GET', `/api/addons/${own}/relay/${S1}/contract`),
      api('POST', '/api/addons', { scope: S1, url: 'http://localhost:4303/', contract: { version: 1, actions: { a: {} } } }),
    ]);
    assert.deepEqual(statuses.map((r) => [r.status, r.code]), [[200, undefined], [404, 'no_addon'], [404, 'no_contract'], [400, 'bad_session'], [404, 'no_addon'], [200, undefined], [400, 'bad_contract']]);
    assert.deepEqual(statuses[5].contract, manifest.contract);
  });

  it('save a push that no session takes, send it once with deliver, and tell each open page', async () => {
    const id = await add('global', { url: 'http://localhost:4304/' });
    const relay = `/api/addons/${id}/relay/${S2}`;
    const events = await fetch(`${base}/api/events`);
    let seen = '';
    const reading = (async () => { for await (const chunk of events.body.pipeThrough(new TextDecoderStream())) seen += chunk; })().catch(() => {});

    assert.deepEqual(await api('POST', relay, { requests: { q1: version('One?'), q2: version('Two?') } }), { status: 200, rev: 1, open: 2 });
    const failed = await api('POST', `${relay}/push`, { items: [yes('q1')] });
    assert.deepEqual([failed.status, failed.push, failed.delivered], [200, 'p2', false]);
    assert.match(failed.markdown, /Push p2 from the add-on/);
    assert.deepEqual((await api('GET', relay)).record.pushes.map((p) => p.delivered), [false]);
    const twice = await api('POST', `${relay}/push`, { items: [yes('q1')] });
    assert.deepEqual([twice.status, twice.code, twice.errors], [400, 'bad_push', [{ at: 'items.0.request', message: 'is already answered' }]]);

    await fetch(`${base}/api/sessions/${S2}/events?first=1&wait=1`).then((r) => r.text());
    const sent = await Promise.all([api('POST', `${relay}/push/p2/deliver`), api('POST', `${relay}/push/p2/deliver`)]);
    assert.equal(sent.filter((r) => r.delivered === 'doorbell' && r.markdown).length, 1);
    const again = await api('POST', `${relay}/push/p2/deliver`);
    assert.deepEqual(again, { status: 200, push: 'p2', delivered: 'doorbell' });
    const line = await fetch(`${base}/api/sessions/${S2}/events?wait=1`).then((r) => r.text());
    assert.equal(line.split('(push p2)').length, 2);
    assert.equal(fs.readdirSync(path.join(dir, '.cck', 'reviews', S2)).filter((f) => f.endsWith('.md')).length, 2);
    assert.equal((await api('POST', `${relay}/push/p9/deliver`)).code, 'no_push');

    assert.deepEqual((await api('GET', `/api/addons?session=${S2}`)).global.find((a) => a.id === id).relay, true);
    assert.ok(seen.includes(JSON.stringify({ type: 'addon:relay', sessionId: S2, addonId: id, rev: 1, open: 2 })));
    await events.body.cancel?.().catch(() => {});
    void reading;
  });

  it('deliver a push that was saved when the board stopped before the delivery', async () => {
    const id = await add(S1, { url: 'http://localhost:4305/' });
    const { addedAt } = JSON.parse(fs.readFileSync(path.join(dir, '.cck', 'addons.json'), 'utf8')).sessions[S1].addons.find((a) => a.id === id);
    const stopped = createAddonRelay({ dir: path.join(dir, '.cck', 'addon-relay') });
    const { push } = stopped.push(S1, { id, addedAt, contract: compileContract(manifest.contract) }, [{ action: 'later' }]);
    await fetch(`${base}/api/sessions/${S1}/events?first=1&wait=1`).then((r) => r.text());
    assert.equal((await api('POST', `/api/addons/${id}/relay/${S1}/push/${push.id}/deliver`)).delivered, 'doorbell');
    assert.equal((await api('GET', `/api/addons/${id}/relay/${S1}`)).record.pushes[0].delivered, 'doorbell');
  });

  it('saves a project named by another path of its folder as the sessions spell it', async () => {
    const link = path.join(os.tmpdir(), `cck-link-${process.pid}`);
    fs.symlinkSync(dir, link, 'junction');
    try {
      const url = 'http://localhost:4999/';
      assert.equal((await api('GET', '/api/sessions?limit=all')).status, 200);
      const added = await api('POST', '/api/addons', { scope: { project: link }, url });
      assert.equal(added.project, dir);
      const seen = await api('GET', `/api/addons?session=${S1}`);
      assert.deepEqual(seen.project.map((a) => a.url), [url]);
      const removed = await api('DELETE', `/api/addons/${added.addon.id}?project=${encodeURIComponent(link)}`);
      assert.equal(removed.project, dir);
      const out = await cli(['add', url, '--project', link]);
      assert.match(out.out, new RegExp(`Project: ${dir.replaceAll('\\', '\\\\')}`), out.err);
      const id = out.out.split(' ')[0];
      assert.equal((await cli(['add', url, '--global', '--offline', '--existing'])).out, 'Not in every session, so there is nothing to update.\n');
      assert.equal((await cli(['rm', id])).code, 0);
    } finally {
      fs.unlinkSync(link);
    }
  });

  it('CLI: describe, send and read by key, with the session entry before the global one', async () => {
    const own = await add(S1, { key: 'publish', url: 'http://localhost:4306/', agent: 'For {sessionId}, {who}', settings: [{ key: 'who', type: 'text', label: 'Who' }], set: { who: 'me' } });
    // The store refuses this pair now, but an addons.json from before can hold it.
    const shared = 'a900';
    const storeFile = path.join(dir, '.cck', 'addons.json');
    const store = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
    store.global.push({ id: shared, key: 'publish', url: 'http://localhost:4307/', title: manifest.title, place: 'rail', contract: manifest.contract, addedAt: Date.now() });
    fs.writeFileSync(storeFile, JSON.stringify(store));
    await api('PUT', `/api/addons/${own}/settings`, { session: S1, scope: 'session', values: { who: 'you' } });
    const file = path.join(dir, 'update.json');
    fs.writeFileSync(file, JSON.stringify({ requests: { q1: version('One?') } }));
    const [describe, sent, other] = await Promise.all([cli(['describe', 'publish']), cli(['send', 'publish', file]), cli(['send', 'publish', '-'], { input: '{"data":{}}', session: S2 })]);
    assert.match(describe.out, new RegExp(`^${own} {2}Publish\\?\\n {2}For the agent: For ${S1}, you\\nData, shown all the time:\\n`));
    assert.match(describe.out, /Input question: A question for the user\n {2}The user answers with: reply\n[\s\S]*"r2": \{\n {6}"input": "question"/);
    assert.equal(sent.out, `Sent to ${own} "Publish?": 1 open request\n`);
    assert.equal(other.out, `Sent to ${shared} "Publish?": 0 open requests\n`);
    fs.writeFileSync(path.join(dir, 'bad.json'), '{"requests":{"q2":{"input":"version","data":{"titel":"x"}}},"withdraw":["q8"]}');
    const [read, open, bad, gone, noFile, list] = await Promise.all([
      cli(['read', own]), cli(['read', 'publish', '--open']), cli(['send', 'publish', path.join(dir, 'bad.json')]), cli(['read', 'nope']), cli(['send', 'publish', 'missing.json']), cli(['list']),
    ]);
    assert.deepEqual(JSON.parse(read.out).requests, { q1: { state: 'open', ...version('One?') } });
    assert.deepEqual(JSON.parse(open.out), { q1: { state: 'open', ...version('One?') } });
    assert.equal(bad.code, 1);
    assert.equal(bad.err, "Add-on send failed (400): The update was refused, and nothing was saved\n  requests.q2.data: must have required property 'title'\n  requests.q2.data: must NOT have additional properties: titel\n  withdraw.0: no request q8\n");
    assert.match(gone.err, /^No add-on nope in session 11111111\./);
    assert.match(noFile.err, /^Cannot read missing\.json as JSON/);
    assert.match(list.out, new RegExp(`Takes data and requests: claude-code-kanban addon describe ${own}`));
  });

  it('CLI: add --manifest --offline stores the contract, and refuses a bad one', async () => {
    const added = await cli(['add', '--manifest', PUBLISH, '--global', '--offline', '--from-sessions']);
    assert.equal(added.code, 0, added.err);
    const stored = JSON.parse(fs.readFileSync(path.join(dir, '.cck', 'addons.json'), 'utf8')).global.find((a) => a.key === 'publish');
    assert.deepEqual(stored.contract, manifest.contract);
    const bad = path.join(dir, 'bad-addon');
    fs.mkdirSync(bad);
    fs.writeFileSync(path.join(bad, 'addon.json'), JSON.stringify({ ...manifest, id: 'bad', contract: { ...manifest.contract, version: 3 } }));
    const refused = await cli(['add', '--manifest', bad, '--global', '--offline']);
    assert.deepEqual([refused.code, refused.err], [1, 'contract.version: must be 1\n']);
  });
});
