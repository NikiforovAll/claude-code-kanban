const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAddonPorts, addWithPort, portsFile } = require('../lib/addon-ports');
const { addressOf, targetOf } = require('../lib/addon-address');
const { createAddonStore } = require('../lib/addons');
const { addonCatalog, pickerRows } = require('../lib/addon-catalog');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cck-ports-'));
const folder = (name) => path.resolve(os.tmpdir(), name);
const addon = (id, port, more) => ({ key: id, title: id, url: `http://localhost:${port}/{cwd}?s={sessionId}`, run: 'node server.js', cwd: folder(id), ...more });

// Boards of one user: `board(dir)` opens a store on the dir's own file, as a restart or a second process does.
function computer() {
  const root = tmpDir();
  const file = path.join(root, 'addon-ports.json');
  const busy = new Set();
  const clock = { t: 1_000_000 };
  const disks = new Map();
  const board = (dir = 'a', saved) => {
    if (saved) disks.set(`${dir} main`, JSON.stringify(saved));
    const configDir = path.join(root, dir);
    fs.mkdirSync(configDir, { recursive: true });
    const ports = createAddonPorts({ configDir, file, isFree: async (p) => !busy.has(p), now: () => clock.t });
    const disk = (name) => {
      const key = `${dir} ${name}`;
      return { load: () => (disks.has(key) ? JSON.parse(disks.get(key)) : null), save: (d) => disks.set(key, JSON.stringify(d)) };
    };
    const manifests = new Map();
    const addons = createAddonStore({
      ...disk('main'),
      projectFile: disk('projects'),
      onChange: ports.sync,
      now: () => clock.t,
      readManifest: (d) => {
        if (!manifests.has(d)) throw new Error('no addon.json');
        return manifests.get(d);
      },
    });
    const add = (scope, fields) => addWithPort(addons, ports, scope, fields);
    return { addons, ports, add, manifests, configDir, saved: (id) => addons.find(id).addon };
  };
  return { board, busy, clock, file, read: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}

describe('add-on address', () => {
  it('puts the chosen port in the text of the URL and leaves the placeholders', () => {
    const at = (url, more) => addressOf({ url, port: 4174, run: 'x', ...more });
    assert.equal(at('http://localhost:4172/{cwd}?s={sessionId}'), 'http://localhost:4174/{cwd}?s={sessionId}');
    assert.equal(at('http://localhost'), 'http://localhost:4174');
    assert.equal(at('http://[::1]:80/a:1'), 'http://[::1]:4174/a:1');
    assert.equal(at('http://u:p@localhost?x=1:2'), 'http://u:p@localhost:4174?x=1:2');
    assert.equal(at('http://localhost:4172/', { run: undefined }), 'http://localhost:4172/');
    assert.equal(at('http://localhost:4172/', { port: undefined }), 'http://localhost:4172/');
    assert.equal(targetOf({ url: 'http://localhost:bad/' }), null);
  });
});

describe('add-on ports', () => {
  it('keeps the test files away from the file of the user', () => {
    assert.equal(portsFile({ CCK_ADDON_PORTS_FILE: '/x/p.json' }), path.resolve('/x/p.json'));
    assert.equal(portsFile({ CCK_TERMINALS_FILE: '/x/terminals.json' }), path.resolve('/x/addon-ports.json'));
    assert.equal(portsFile({}), path.join(os.homedir(), '.claude-code-kanban', 'addon-ports.json'));
  });

  it("takes the author's port, else the next free one, and says why", async () => {
    const { board, busy } = computer();
    const { add, addons } = board();
    const first = await add('s1', addon('review', 4172));
    assert.deepEqual([first.addon.port, first.notes, first.addon.authorUrl], [4172, undefined, undefined]);
    busy.add(4173);
    const second = await add('s2', addon('other', 4172));
    assert.equal(second.addon.port, 4174);
    assert.deepEqual(second.notes, ['Port 4172 is used by review. This add-on got 4174.']);
    assert.equal(second.addon.url, 'http://localhost:4174/{cwd}?s={sessionId}');
    assert.equal(second.addon.authorUrl, addon('other', 4172).url);
    assert.equal(addons.list('s2').session[0].url, second.addon.url);
    assert.equal(addons.find(second.addon.id).addon.url, addon('other', 4172).url);
    busy.add(4180);
    assert.deepEqual((await add('global', addon('third', 4180))).notes, ['Port 4180 is used by another program. This add-on got 4181.']);
  });

  it('gives no port that a browser refuses, and none to an add-on without a server', async () => {
    const { board, busy } = computer();
    const { add } = board();
    busy.add(5059);
    assert.equal((await add('global', addon('x', 5059))).addon.port, 5062);
    const bare = await add('global', { url: 'http://localhost:5059/', title: 'Bare' });
    assert.equal('port' in bare.addon, false);
  });

  it('shares the port of the same server in every scope, and keeps an entry from before the ports as it is', async () => {
    const { board } = computer();
    const { add, addons } = board();
    const one = await add('s1', addon('review', 4172));
    const two = await add('s2', addon('review', 4172));
    assert.equal(two.addon.port, one.addon.port);
    const old = addons.add('s1', addon('old', 4190)).addon;
    assert.equal('port' in old, false);
    assert.equal('port' in (await add('s2', addon('old', 4190))).addon, false);
    assert.equal((await add('s3', addon('old', 4195))).addon.port, 4190);
  });

  it('keeps two old entries with one command and two ports apart', async () => {
    const { board } = computer();
    const { key: _key, ...bare } = addon('twin', 4200);
    const entry = (id, port) => ({ ...bare, id, url: `http://localhost:${port}/`, addedAt: 1 });
    const session = (e) => ({ addons: [e], updatedAt: 1 });
    const { add, addons } = board('a', { sessions: { s1: session(entry('a1', 4200)), s2: session(entry('a2', 4201)) } });
    assert.deepEqual(addons.entries().map((e) => targetOf(e.addon).port), [4200, 4201]);
    assert.equal(targetOf((await add('s3', { ...bare, url: 'http://localhost:4201/' })).addon).port, 4201);
  });

  it('keeps the port on a second add, a refresh, a restart, a copy and a move to a wider scope', async () => {
    const pc = computer();
    const { add, addons, manifests, saved } = pc.board();
    await add('s1', addon('review', 4172));
    const { addon: mine } = await add('s1', addon('other', 4172));
    assert.equal(mine.port, 4173);
    const next = addon('other', 4300, { run: 'node new.js' });
    assert.equal((await add('s1', next)).addon.port, 4173);
    manifests.set(next.cwd, addon('other', 4400));
    addons.refresh({ key: 'other' });
    assert.deepEqual([saved(mine.id).port, saved(mine.id).url], [4173, addon('other', 4400).url]);
    assert.equal(pc.board().addons.find(mine.id).addon.port, 4173);
    assert.equal(addons.copyTo('s2', mine.id).addon.port, 4173);
    const moved = await add('global', { ...addon('other', 4500), fromSessions: true });
    assert.equal(moved.added, true);
    assert.equal(moved.addon.port, 4173);
    assert.equal(addons.move('s1', moved.addon.id, 'pane').addon.port, 4173);
  });

  it('keeps the address of an old entry when its author changes the port', () => {
    const { addons, saved, manifests } = computer().board();
    const { id } = addons.add('s1', addon('old', 4190)).addon;
    manifests.set(folder('old'), addon('old', 4191));
    addons.refresh();
    assert.equal(saved(id).port, 4190);
    assert.equal(targetOf(saved(id)).port, 4190);
  });

  it('gives a removed add-on its port back, and lets another add-on have it meanwhile', async () => {
    const { board, clock, busy } = computer();
    const { add, addons } = board();
    busy.add(4172);
    const { addon: first } = await add('s1', addon('review', 4172));
    assert.equal(first.port, 4173);
    clock.t += 120_000;
    addons.remove('s1', first.id);
    busy.delete(4172);
    const again = await add('s2', addon('review', 4172));
    assert.equal(again.addon.port, 4173);
    assert.match(again.notes[0], /^Port 4173 is the one that this add-on had before/);
    addons.remove('s2', again.addon.id);
    clock.t += 120_000;
    addons.reload();
    assert.equal((await add('s1', addon('other', 4173))).addon.port, 4173);
    assert.equal((await add('s1', addon('review', 4172))).addon.port, 4172);
  });

  it('gives each config dir its own port, and frees the ports of a dir that is gone', async () => {
    const { board, read } = computer();
    const a = board('a');
    const b = board('b');
    await a.add('s1', addon('review', 4172));
    const inB = await b.add('s1', addon('review', 4172));
    assert.equal(inB.addon.port, 4173);
    assert.equal(inB.notes[0], `Port 4172 is used by review in ${a.configDir}. This add-on got 4173.`);
    fs.rmSync(a.configDir, { recursive: true });
    assert.equal((await b.add('s1', addon('other', 4172))).addon.port, 4172);
    assert.equal(read().ports.filter((r) => !r.gone).length, 2);
  });

  it('gives adds at the same time different ports, also from two stores on one config dir', async () => {
    const { board } = computer();
    const boards = [board('a'), board('a'), board('b')];
    const got = await Promise.all(Array.from({ length: 12 }, (_, i) => boards[i % 3].ports.claim(addon(`x${i}`, 4172))));
    assert.equal(new Set(got.map((g) => g.port)).size, 12);
  });

  it('moves the entries that share a server to another port', async () => {
    const { board } = computer();
    const { add, addons, ports, saved } = board();
    const { addon: a } = await add('s1', addon('review', 4172));
    const { addon: b } = await add('s2', addon('review', 4172));
    const { port } = await ports.claim(saved(a.id), { avoid: 4172, usedBy: (p) => addons.portUser(p, a) });
    assert.equal(port, 4173);
    assert.equal(addons.setPort(a.id, port).port, 4173);
    assert.equal(saved(b.id).port, 4173);
    assert.equal(addons.setPort('a99', 1), null);
  });

  it('takes a bare add of the printed address as an update, and an add with a server as another add-on', async () => {
    const { board, busy } = computer();
    const { add, addons } = board();
    busy.add(4172);
    const { addon: a } = await add('s1', addon('review', 4172, { key: undefined }));
    const again = await add('s1', { url: a.url, title: 'Notes' });
    assert.deepEqual([again.added, again.addon.id, again.addon.title, again.addon.port], [false, a.id, 'Notes', 4173]);
    const other = await add('s1', { url: a.url, title: 'Other', run: 'node other.js' });
    assert.deepEqual([other.added, other.addon.port], [true, 4174]);
    assert.equal(addons.list('s1').session.length, 2);
  });

  it('does not wait for the lock of a process that was killed', async () => {
    const { board, file } = computer();
    const { add } = board();
    fs.writeFileSync(`${file}.lock`, String(2 ** 31 - 2));
    const start = Date.now();
    assert.equal((await add('s1', addon('review', 4172))).addon.port, 4172);
    assert.ok(Date.now() - start < 2000);
  });

  it('refuses an add when the file is not readable, and replaces no file of the user', async () => {
    const { board, file } = computer();
    const { add } = board();
    fs.writeFileSync(file, '{ broken');
    await assert.rejects(add('s1', addon('review', 4172)), (e) => e.status === 503);
    assert.equal(fs.readFileSync(file, 'utf8'), '{ broken');
  });

  it("matches and prints the author's URL in the catalog and the picker", async () => {
    const { board, busy } = computer();
    busy.add(4172);
    const { add, addons } = board();
    await add('s1', { ...addon('review', 4172), key: undefined });
    const { url } = addon('review', 4172);
    assert.equal(pickerRows(addons.entries(), { sessionId: 's2' })[0].url, url);
    assert.match(addonCatalog(addons.entries(), { sessionId: 's2', isManifestOf: () => false })[0].add, /localhost:4172/);
    assert.equal((await add('s1', { ...addon('review', 4172), key: undefined })).added, false);
  });
});
