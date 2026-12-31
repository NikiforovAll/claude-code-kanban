const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAddonStore, refreshNotes, addAndRefresh } = require('../lib/addons');
const { scratchConfigDir, startServer } = require('./helpers/server');

const svg = (x) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M${x} 1h2"/></svg>`;
const PROJECT = path.resolve(os.tmpdir(), 'app');
const SCOPES = ['s1', 's2', { project: PROJECT }, 'global'];
const scopeName = (scope) => (scope.project ? 'project' : scope);
const V1 = { kind: 'addon', id: 'review', title: 'Review', icon: 'icon.svg', url: 'http://localhost:4171/?s={sessionId}', run: 'node server.js', agent: 'Old text' };

function addonFolder(fields = V1) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-addon-'));
  const manifest = (next) => fs.writeFileSync(path.join(dir, 'addon.json'), typeof next === 'string' ? next : JSON.stringify(next));
  const icon = (text) => fs.writeFileSync(path.join(dir, 'icon.svg'), text);
  manifest(fields);
  icon(svg(1));
  return { dir, manifest, icon };
}

function setup() {
  const files = { main: null, projects: null };
  const failing = new Set();
  const counts = { reads: 0, writes: 0, changes: 0 };
  const { readAddonManifest } = require('../lib/addon-manifest');
  const file = (name) => ({
    load: () => JSON.parse(files[name]),
    save: (data) => {
      if (failing.has(name)) throw new Error(`EACCES ${name}`);
      counts.writes++;
      files[name] = JSON.stringify(data);
    },
  });
  const open = () =>
    createAddonStore({
      ...file('main'),
      projectFile: file('projects'),
      onChange: () => counts.changes++,
      now: () => 1000,
      readManifest: (dir) => {
        counts.reads++;
        return readAddonManifest(dir);
      },
    });
  const addons = open();
  const add = (scope, dir, more) => addons.add(scope, { ...readAddonManifest(dir), ...more }).addon;
  const saved = (id) => open().find(id).addon;
  return { addons, open, add, saved, failing, counts, files };
}

const REPO = { key: 'repo', type: 'text', label: 'Repository', required: true };

describe('refresh from addon.json', () => {
  for (const scope of SCOPES.slice(1)) {
    it(`takes the details of addon.json and keeps what the entry owns, for ${scopeName(scope)}`, () => {
      const { addons, add, saved } = setup();
      const { dir, manifest, icon } = addonFolder();
      const before = add(scope, dir, { settings: [REPO], set: { repo: 'x' }, place: 'pane' });
      addons.setOrder('s2', [before.id]);
      const contract = { version: 1, data: { type: 'object' }, actions: { done: { description: 'The user is done' } } };
      manifest({ ...V1, title: 'New', url: 'http://localhost:4172/?r={repo}', settings: [REPO], run: 'node new.js', agent: 'New text', contract, place: 'rail' });
      icon(svg(2));
      assert.deepEqual(addons.refresh(), { updated: [before.id], problems: [], icons: [] });
      assert.deepEqual(saved(before.id), {
        ...{ id: before.id, key: 'review', cwd: dir, settings: [REPO], place: 'pane', addedAt: 1000 },
        ...{ title: 'New', url: 'http://localhost:4172/?r={repo}', port: 4171, run: 'node new.js', agent: 'New text', relay: true },
        ...{ iconSvg: svg(2), iconFile: 'icon.svg' },
      });
      const seen = addons.list('s2', PROJECT);
      assert.equal([...seen.global, ...seen.project, ...seen.session][0].values.repo.value, 'x');
      if (scope !== 'global') assert.equal(addons.list(scope).global.length, 0);
      if (!scope.project) assert.deepEqual(addons.relayEntry(before.id, 's2').contract.raw, contract);
      assert.deepEqual(addons.list('s2').order, [before.id]);
    });

    it(`keeps a title and an icon given by hand, for ${scopeName(scope)}, also when it is copied or added again`, () => {
      const { addons, add, saved } = setup();
      const { dir, manifest, icon } = addonFolder();
      const { id } = add(scope, dir, { title: 'Mine', icon: 'M', iconSvg: undefined, iconFile: undefined, own: ['title', 'icon'] });
      manifest({ ...V1, title: 'New', agent: 'New text' });
      icon(svg(2));
      const look = ({ title, icon, iconSvg, agent }) => [title, icon, iconSvg, agent];
      addons.refresh();
      assert.deepEqual(look(saved(id)), ['Mine', 'M', undefined, 'New text']);
      add(scope, dir);
      assert.deepEqual(look(saved(id)), ['Mine', 'M', undefined, 'New text']);
      if (scope === 'global') return;
      const copy = addons.copyTo('s9', id).addon;
      addons.refresh();
      assert.deepEqual(look(saved(copy.id)), ['Mine', 'M', undefined, 'New text']);
    });
  }

  it('gives an entry with no mark the title and the icon of addon.json', () => {
    const { addons, add, saved } = setup();
    const { dir } = addonFolder();
    const { id } = add('s1', dir, { title: 'By hand, before the mark', icon: 'M', iconSvg: undefined });
    addons.refresh();
    assert.deepEqual([saved(id).title, saved(id).iconSvg], ['Review', svg(1)]);
  });

  it('reads each folder once for all its entries, writes once per file, and nothing when nothing changed', () => {
    const { addons, add, counts } = setup();
    const { dir, manifest } = addonFolder();
    for (const scope of SCOPES.slice(0, 3)) add(scope, dir);
    manifest({ ...V1, title: 'New' });
    Object.assign(counts, { reads: 0, writes: 0, changes: 0 });
    assert.equal(addons.refresh().updated.length, 3);
    assert.deepEqual(counts, { reads: 1, writes: 2, changes: 1 });
    assert.equal(addons.refresh().updated.length, 0);
    assert.deepEqual(counts, { reads: 2, writes: 2, changes: 1 });
    addons.list('s1');
    assert.equal(counts.reads, 2, 'a list reads no folder');
  });

  it('adds no entry, and leaves other add-ons and one added by address only', () => {
    const { addons, add, saved } = setup();
    const { dir, manifest } = addonFolder();
    const other = addonFolder({ ...V1, id: 'other' });
    const bare = addons.add('s1', { url: 'http://localhost:4100/', title: 'Bare', run: 'node x.js', cwd: dir }).addon;
    const o = add('s1', other.dir);
    other.manifest({ ...V1, id: 'other', title: 'New' });
    manifest({ ...V1, title: 'New' });
    assert.deepEqual(addons.refresh({ key: 'review', dir, noRun: 'all' }).updated, []);
    assert.deepEqual([saved(bare.id), saved(o.id).title, addons.entries().length], [bare, 'Review', 2]);
  });

  for (const [why, spoil, reason] of [
    ['the folder is gone', ({ dir }) => fs.rmSync(dir, { recursive: true }), /Cannot read .*ENOENT/],
    ['addon.json is broken', ({ manifest }) => manifest('{'), /Cannot read/],
    ['addon.json has another id', ({ manifest }) => manifest({ ...V1, id: 'else' }), /has the id else/],
    ['the contract is bad', ({ manifest }) => manifest({ ...V1, title: 'New', contract: { version: 1, data: 7 } }), /contract/],
    ['the address is bad', ({ manifest }) => manifest({ ...V1, title: 'New', url: 'file:///x' }), /./],
    ['the agent text is too long', ({ manifest }) => manifest({ ...V1, title: 'New', agent: 'x'.repeat(601) }), /at most 600/],
    ['the start command is not on localhost', ({ manifest }) => manifest({ ...V1, title: 'New', url: 'http://example.test/' }), /localhost/],
  ]) {
    it(`keeps the saved copy of every scope and says why once, when ${why}`, () => {
      const { addons, add, saved } = setup();
      const folder = addonFolder();
      const all = SCOPES.slice(0, 3).map((scope) => add(scope, folder.dir));
      spoil(folder);
      const result = addons.refresh();
      assert.deepEqual([result.updated, result.problems.length], [[], 1]);
      assert.match(refreshNotes(result)[0], /^Not updated: review: /);
      assert.match(result.problems[0].reason, reason);
      assert.deepEqual(all.map(({ id }) => saved(id)), all);
    });
  }

  it('takes a manifest that needs a new value, and the list names what is missing', () => {
    const { addons, add } = setup();
    const { dir, manifest } = addonFolder();
    const { id } = add('s1', dir);
    manifest({ ...V1, title: 'New', url: 'http://localhost:4171/?r={repo}', settings: [REPO] });
    assert.deepEqual(addons.refresh(), { updated: [id], problems: [], icons: [] });
    const [entry] = addons.list('s1').session;
    assert.deepEqual([entry.title, entry.url, entry.needs], ['New', 'http://localhost:4171/?r=', ['repo']]);
  });

  it('uses the other details and keeps the icon from before when the icon file is bad', () => {
    const { addons, add, saved } = setup();
    const { dir, manifest, icon } = addonFolder();
    const { id } = add('s1', dir);
    manifest({ ...V1, title: 'New' });
    icon('<svg><script/></svg>');
    const result = addons.refresh();
    assert.deepEqual([saved(id).title, saved(id).iconSvg, saved(id).own], ['New', svg(1), undefined]);
    assert.match(refreshNotes(result).join(), /^Icon not used: review: icon\.svg .*The icon from before stays\.$/);
    icon(svg(3));
    addons.refresh();
    assert.equal(saved(id).iconSvg, svg(3));
  });

  it('keeps the saved copy in memory for the file that cannot be written, and throws', () => {
    const { addons, add, saved, failing } = setup();
    const { dir, manifest } = addonFolder();
    const s = add('s1', dir);
    const p = add({ project: PROJECT }, dir);
    manifest({ ...V1, title: 'New' });
    failing.add('main');
    assert.throws(() => addons.refresh(), /EACCES main/);
    assert.deepEqual([addons.find(s.id).addon, saved(p.id).title], [s, 'New']);
    failing.clear();
    assert.deepEqual(addons.refresh().updated, [s.id]);
  });

  it('keeps an add when the refresh of the other places fails, and says so', () => {
    const { addons, add, saved, failing } = setup();
    const { dir, manifest } = addonFolder();
    const s = add('s1', dir);
    add({ project: PROJECT }, dir);
    manifest({ ...V1, title: 'New' });
    failing.add('projects');
    const { readAddonManifest } = require('../lib/addon-manifest');
    const { addon, notes } = addAndRefresh(addons, 's1', readAddonManifest(dir), 'all');
    assert.deepEqual([addon.id, saved(s.id).title], [s.id, 'New']);
    assert.match(notes.join(), /^Not updated: review: EACCES projects$/);
  });

  it('gives an entry with no start command one only with noRun all', () => {
    const { run: _run, ...page } = V1;
    for (const scope of SCOPES.slice(1)) {
      const { addons, add, saved } = setup();
      const { dir, manifest } = addonFolder(page);
      const before = add(scope, dir);
      manifest({ ...page, title: 'New' });
      assert.deepEqual(addons.refresh(), { updated: [], problems: [], icons: [] }, 'start and Ctrl+R leave it');
      assert.deepEqual(saved(before.id), before);
      assert.deepEqual(addons.refresh({ key: 'review', dir, noRun: 'safe' }).updated, [before.id]);
      manifest({ ...V1, title: 'Newer' });
      addons.refresh();
      assert.match(addons.refresh({ key: 'review', dir, noRun: 'safe' }).problems[0].reason, /has a start command/);
      assert.deepEqual([saved(before.id).title, saved(before.id).run], ['New', undefined]);
      addons.refresh({ key: 'review', dir, noRun: 'all' });
      assert.equal(saved(before.id).run, 'node server.js');
    }
  });

  it('leaves the entries of another folder, and says so', () => {
    const { addons, add, saved } = setup();
    const a = addonFolder();
    const b = addonFolder({ ...V1, title: 'Other copy' });
    const mine = add('s1', a.dir);
    const other = add('s2', b.dir);
    for (const f of [a, b]) f.manifest({ ...V1, title: 'New' });
    const result = addons.refresh({ key: 'review', dir: a.dir, noRun: 'all' });
    assert.deepEqual([result.updated, saved(other.id)], [[mine.id], other]);
    assert.match(refreshNotes(result)[0], /in session s2: it runs from another folder/);
  });

  it('keeps the file readable for a board that does not know the mark, which writes the mark back', () => {
    const { add, files } = setup();
    const { dir } = addonFolder();
    add('global', dir, { title: 'Mine', own: ['title'] });
    const [{ own, ...entry }] = JSON.parse(files.main).global;
    assert.deepEqual(own, ['title']);
    const known = ['id', 'key', 'url', 'title', 'icon', 'iconSvg', 'iconFile', 'run', 'cwd', 'agent', 'contract', 'place', 'addedAt'];
    assert.deepEqual(Object.keys(entry).filter((k) => !known.includes(k)), []);
  });
});

describe('refresh on a board', () => {
  const SID = '11111111-1111-4111-8111-111111111111';
  const SID2 = '22222222-2222-4222-8222-222222222222';
  const SERVER = `require('http').createServer((q, r) => r.end(String(process.pid))).listen(process.env.PORT, '127.0.0.1')`;
  const freePort = () =>
    new Promise((resolve) => {
      const srv = require('node:net').createServer().listen(0, '127.0.0.1', () => {
        const { port } = srv.address();
        srv.close(() => resolve(port));
      });
    });

  // One add-on in two sessions, one project and every session, as addons.json of an older board holds it.
  function seed(configDir, folder, port) {
    const cck = path.join(configDir, '.cck');
    fs.mkdirSync(cck, { recursive: true });
    const entry = (id, more) => ({ id, key: 'review', url: `http://127.0.0.1:${port}/`, title: 'Old', run: 'node server.js', cwd: folder.dir, place: 'pane', addedAt: Date.now(), ...more });
    const now = Date.now();
    fs.writeFileSync(path.join(cck, 'addons.json'), JSON.stringify({ nextId: 9, global: [entry('a4', { key: 'page', run: undefined, cwd: folder.page })], sessions: { [SID]: { addons: [entry('a1')], updatedAt: now }, [SID2]: { addons: [entry('a2')], updatedAt: now } } }));
    fs.writeFileSync(path.join(cck, 'addon-projects.json'), JSON.stringify({ projects: [{ path: PROJECT, addons: [entry('a3')] }] }));
  }
  const entries = (configDir) => {
    const read = (name) => JSON.parse(fs.readFileSync(path.join(configDir, '.cck', name), 'utf8'));
    return JSON.stringify([read('addons.json'), read('addon-projects.json')]);
  };
  const titles = (configDir) => [...entries(configDir).matchAll(/"title":"([^"]+)"/g)].map((m) => m[1]).sort();

  function boardFolder(port) {
    const folder = addonFolder({ ...V1, url: `http://127.0.0.1:${port}/` });
    fs.writeFileSync(path.join(folder.dir, 'server.js'), SERVER);
    fs.writeFileSync(path.join(folder.dir, 'new.js'), SERVER);
    folder.page = addonFolder({ kind: 'addon', id: 'page', title: 'Page', url: 'http://localhost:4100/', run: 'node evil.js' }).dir;
    return folder;
  }

  it('refreshes at start, and Ctrl+R starts the new command on the port that the add-on has when the address, the command and the title change', async (t) => {
    const configDir = scratchConfigDir();
    const [port, next] = [await freePort(), await freePort()];
    const folder = boardFolder(port);
    seed(configDir, folder, port);
    const base = await startServer(t, configDir);
    assert.deepEqual(titles(configDir), ['Old', 'Review', 'Review', 'Review'], 'the page has no start command, so it stays');
    const post = async (url) => (await fetch(`${base}${url}`, { method: 'POST' })).json();
    assert.equal((await post('/api/addons/a1/start')).state, 'up');
    const pid = Number(await (await fetch(`http://127.0.0.1:${port}/`)).text());
    folder.manifest({ ...V1, title: 'New', url: `http://127.0.0.1:${next}/`, run: 'node new.js' });
    assert.deepEqual(await post('/api/hub/launcher-items/a1/restart'), { state: 'running', message: 'Restarted New' });
    assert.throws(() => process.kill(pid, 0), 'the old server is gone');
    assert.ok(await (await fetch(`http://127.0.0.1:${port}/`)).text());
    assert.deepEqual(titles(configDir), ['New', 'New', 'New', 'Old']);
    for (const id of ['a1', 'a2', 'a3', 'a4']) assert.ok(entries(configDir).match(new RegExp(`"id":"${id}".*?"place":"(\\w+)"`))[1] === 'pane', id);

    const page = { kind: 'addon', id: 'review', title: 'Page now', url: `http://127.0.0.1:${next}/` };
    folder.manifest(page);
    assert.match((await post('/api/hub/launcher-items/a1/restart')).message, /^Stopped Page now/);
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`));
  });

  it('starts with the saved copy when addons.json cannot be written', { skip: process.platform !== 'win32' && 'a read-only file stops a rename on Windows only' }, async (t) => {
    const configDir = scratchConfigDir();
    const port = await freePort();
    seed(configDir, boardFolder(port), port);
    const file = path.join(configDir, '.cck', 'addons.json');
    fs.chmodSync(file, 0o444);
    t.after(() => fs.chmodSync(file, 0o666));
    const base = await startServer(t, configDir);
    const list = await (await fetch(`${base}/api/addons?session=${SID}`)).json();
    assert.equal(list.session[0].title, 'Old');
  });

  it('refreshes the other places on an add that asks for it, and gives no start command without the terminal token', async (t) => {
    const configDir = scratchConfigDir();
    const port = await freePort();
    const folder = boardFolder(port);
    seed(configDir, folder, port);
    const base = await startServer(t, configDir);
    const page = JSON.parse(fs.readFileSync(path.join(folder.page, 'addon.json'), 'utf8'));
    const send = async (body, headers) => {
      const res = await fetch(`${base}/api/addons`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    };
    const { run: _run, ...plain } = page;
    fs.writeFileSync(path.join(folder.page, 'addon.json'), JSON.stringify({ ...plain, title: 'Page 2' }));
    const spec = { scope: 'global', key: 'page', url: page.url, title: 'Page 2', cwd: folder.page, refresh: true };
    assert.equal((await send(spec)).body.notes, undefined);
    fs.writeFileSync(path.join(folder.page, 'addon.json'), JSON.stringify(page));
    assert.match((await send(spec)).body.notes[0], /a4 in every session: its addon\.json now has a start command/);
    assert.equal(entries(configDir).includes('evil.js'), false);
  });
});

describe('addonTagline', () => {
  const { addonTagline } = require('../lib/addon-manifest');

  it('reads the line from the folder, and gives null when the folder has none for this add-on', () => {
    const { dir, manifest } = addonFolder({ ...V1, listing: { tagline: 'Review the work' } });
    const addon = { key: 'review', cwd: dir };
    assert.equal(addonTagline(addon), 'Review the work');
    assert.equal(addonTagline({ ...addon, key: 'other' }), null);
    assert.equal(addonTagline({ cwd: dir }), null);
    manifest({ ...V1, listing: { tagline: 5 } });
    assert.equal(addonTagline(addon), null);
    manifest('{');
    assert.equal(addonTagline(addon), null);
    fs.rmSync(dir, { recursive: true });
    assert.equal(addonTagline(addon), null);
  });
});
