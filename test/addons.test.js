const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createAddonStore, fillAgent, MAX_ADDONS, MAX_SESSIONS } = require('../lib/addons');
const { GRACE_MS, DAY_MS } = require('../lib/retention');

function memoryStore() {
  const clock = { t: 1_000_000 };
  let disk = null;
  const open = (onChange) =>
    createAddonStore({
      load: () => (disk ? JSON.parse(disk) : null),
      save: (data) => {
        disk = JSON.stringify(data);
      },
      onChange,
      now: () => clock.t,
    });
  return { open, clock, disk: () => JSON.parse(disk) };
}

const code = (c) => (e) => e.code === c;

describe('add-on store', () => {
  it('adds a session add-on and a global one, with ids unique across scopes, and keeps them on disk', () => {
    const { open, clock } = memoryStore();
    const addons = open();
    const s = addons.add('s1', { url: 'http://localhost:4100/?cwd={cwd}', title: 'Changes', icon: '±' });
    const g = addons.add('global', { url: 'http://localhost:4200/{sessionId}' });
    assert.deepEqual(s, {
      added: true,
      addon: { id: 'a1', url: 'http://localhost:4100/?cwd={cwd}', title: 'Changes', icon: '±', params: {}, place: 'rail', addedAt: clock.t },
    });
    assert.equal(g.addon.id, 'a2');
    assert.equal(g.addon.title, 'localhost:4200');
    assert.deepEqual(open().list('s1'), { global: [g.addon], session: [s.addon], params: {}, order: [] });
    assert.deepEqual(open().list('s2').session, []);
    assert.deepEqual(addons.find('a2'), { addon: g.addon, scope: 'global' });
    assert.deepEqual(addons.find('a1'), { addon: s.addon, scope: 's1' });
    assert.equal(addons.find('a9'), null);
  });

  it('updates the entry for the same URL in the same scope with the fields it is given', () => {
    const { open } = memoryStore();
    const addons = open();
    const a = addons.add('s1', { url: 'http://localhost:4100/' });
    assert.deepEqual(addons.add('s1', { url: 'http://localhost:4100/' }), { added: false, updated: false, addon: a.addon });
    const b = addons.add('s1', { url: 'http://localhost:4100/', title: 'Other', icon: 'O' });
    assert.deepEqual(b, { added: false, updated: true, addon: { ...a.addon, title: 'Other', icon: 'O' } });
    assert.equal(addons.add('s1', { url: 'http://localhost:4100/' }).addon.title, 'Other');
    addons.add('s1', { url: 'http://localhost:4101/?x={x}', params: { x: '1' } });
    assert.deepEqual(addons.add('s1', { url: 'http://localhost:4101/?x={x}', params: { x: '2' } }).addon.params, { x: '2' });
    assert.equal(addons.add('s2', { url: 'http://localhost:4100/' }).addon.id, 'a3');
  });

  it('refuses a bad URL, a placeholder with no value and a bad param', () => {
    const addons = memoryStore().open();
    assert.throws(() => addons.add('s1', { url: 'not a url' }), code('bad_url'));
    assert.throws(() => addons.add('s1', { url: 'file:///C:/x.html' }), code('bad_url'));
    assert.throws(() => addons.add('s1', { url: 'http://localhost:1/{repo}' }), code('missing_param'));
    const own = createAddonStore({ load: () => null, save: () => {}, isOwnOrigin: (u) => u.startsWith('http://localhost:3541/') });
    assert.throws(() => own.add('s1', { url: 'http://localhost:3541/{sessionId}' }), code('own_origin'));
    assert.throws(() => addons.add('s1', { url: 'http://localhost:1/', params: { cwd: 'x' } }), code('bad_param'));
    assert.throws(() => addons.add('s1', { url: 'http://localhost:1/', params: { a: '' } }), code('bad_param'));
    assert.equal(addons.add('s1', { url: 'http://localhost:1/{repo}', params: { repo: 'cck' } }).addon.params.repo, 'cck');
  });

  it('caps each scope at the limit', () => {
    const addons = memoryStore().open();
    for (let i = 0; i < MAX_ADDONS; i++) addons.add('s1', { url: `http://localhost:${5000 + i}/` });
    assert.throws(() => addons.add('s1', { url: 'http://localhost:6000/' }), code('addon_limit'));
    assert.equal(addons.add('global', { url: 'http://localhost:6000/' }).added, true);
  });

  it('removes a global add-on with no session, and a session one only in its session', () => {
    const { open } = memoryStore();
    const addons = open();
    const g = addons.add('global', { url: 'http://localhost:1/{q}', params: { q: 'a' } }).addon;
    const s = addons.add('s1', { url: 'http://localhost:2/' }).addon;
    addons.setParams('s1', g.id, { q: 'b' });
    assert.equal(addons.remove('s2', s.id), null);
    assert.equal(addons.remove(null, g.id).scope, 'global');
    assert.deepEqual(addons.list('s1').params, {});
    assert.equal(addons.remove('s1', s.id).scope, 's1');
    assert.deepEqual(open().list('s1'), { global: [], session: [], params: {}, order: [] });
  });

  it('sets per-session params, and an empty value drops the override', () => {
    const addons = memoryStore().open();
    const g = addons.add('global', { url: 'http://localhost:1/{q}', params: { q: 'a' } }).addon;
    assert.deepEqual(addons.setParams('s1', g.id, { q: 'b' }).params, { [g.id]: { q: 'b' } });
    assert.deepEqual(addons.list('s2').params, {});
    assert.deepEqual(addons.setParams('s1', g.id, { q: '' }).params, {});
    assert.equal(addons.setParams('s1', 'a99', { q: 'x' }), null);
  });

  it('prunes expired sessions and keeps the global entries', () => {
    const { open, clock } = memoryStore();
    const addons = open();
    addons.add('global', { url: 'http://localhost:1/' });
    addons.add('s1', { url: 'http://localhost:2/' });
    addons.add('s2', { url: 'http://localhost:3/' });
    clock.t += GRACE_MS + 1;
    assert.equal(addons.prune({ known: new Set(['s2']), maxAgeMs: 30 * DAY_MS }), 1);
    assert.equal(addons.list('s1').session.length, 0);
    assert.equal(addons.list('s2').session.length, 1);
    assert.equal(addons.list('s1').global.length, 1);
  });

  it('moves an add-on and keeps the rest of its entry', () => {
    const { open } = memoryStore();
    let writes = 0;
    const addons = open(() => writes++);
    const g = addons.add('global', { url: 'http://localhost:1/{q}', params: { q: 'a' }, run: 'node a.js', cwd: process.cwd() }).addon;
    const s = addons.add('s1', { url: 'http://localhost:2/' }).addon;
    addons.setParams('s1', g.id, { q: 'b' });
    writes = 0;
    assert.deepEqual(addons.move(null, g.id, 'pane'), { addon: { ...g, place: 'pane' }, scope: 'global' });
    assert.deepEqual(addons.move('s1', s.id, 'pane'), { addon: { ...s, place: 'pane' }, scope: 's1' });
    addons.move('s1', s.id, 'pane');
    assert.equal(writes, 2);
    assert.equal(addons.move('s2', s.id, 'rail'), null);
    assert.throws(() => addons.move('s1', s.id, 'tab'), code('bad_place'));
    const { global, session, params } = open().list('s1');
    assert.deepEqual([global[0].place, session[0].place, params], ['pane', 'pane', { [g.id]: { q: 'b' } }]);
  });

  it('keeps the place on a repeat add, unless the add names one', () => {
    const addons = memoryStore().open();
    const url = 'http://localhost:1/';
    assert.equal(addons.add('s1', { url, place: 'pane' }).addon.place, 'pane');
    assert.equal(addons.add('s1', { url, title: 'New' }).addon.place, 'pane');
    addons.add('global', { url, key: 'k', place: 'pane' });
    assert.equal(addons.add('global', { url: 'http://localhost:2/', key: 'k' }).addon.place, 'pane');
    assert.equal(addons.add('global', { url: 'http://localhost:2/', key: 'k', place: 'rail' }).addon.place, 'rail');
    assert.throws(() => addons.add('s1', { url, place: 'dock' }), code('bad_place'));
  });

  it('uses the default place for a new entry only, and a named place wins over it', () => {
    const addons = memoryStore().open();
    const manifest = { url: 'http://localhost:1/', key: 'k', defaultPlace: 'pane' };
    for (const scope of ['s1', 'global']) {
      const { addon } = addons.add(scope, manifest);
      assert.equal(addon.place, 'pane');
      assert.equal('defaultPlace' in addon, false);
      addons.move(scope === 'global' ? null : scope, addon.id, 'rail');
      assert.deepEqual([addons.add(scope, manifest).addon.place, addons.add(scope, { ...manifest, url: 'http://localhost:2/' }).addon.place], ['rail', 'rail']);
      assert.equal(addons.add(scope, { ...manifest, place: 'pane' }).addon.place, 'pane');
    }
    assert.equal(addons.add('s2', { ...manifest, place: 'rail' }).addon.place, 'rail');
    addons.add('s3', { url: manifest.url });
    assert.equal(addons.add('s3', manifest).addon.place, 'rail', 'an entry that takes the key keeps its place');
    for (const bad of ['dock', null, '']) assert.throws(() => addons.add('s4', { ...manifest, defaultPlace: bad }), code('bad_place'));
  });

  it('keeps a session that has an add-on past the age limit, up to the cap', () => {
    const { open, clock } = memoryStore();
    const addons = open();
    const known = new Set(['kept', 'bare']);
    const { id } = addons.add('global', { url: 'http://localhost:1/{q}', params: { q: 'a' } }).addon;
    addons.add('kept', { url: 'http://localhost:2/' });
    addons.setParams('bare', id, { q: 'b' });
    clock.t += 90 * DAY_MS;
    assert.equal(addons.prune({ known, maxAgeMs: 30 * DAY_MS }), 1);
    assert.equal(addons.list('kept').session.length, 1);
    for (let i = 0; i < MAX_SESSIONS; i++) {
      clock.t++;
      known.add(`s${i}`);
      addons.add(`s${i}`, { url: 'http://localhost:2/' });
    }
    assert.equal(addons.prune({ known, maxAgeMs: 30 * DAY_MS }), 1);
    assert.equal(addons.list('kept').session.length, 0);
    assert.equal(addons.list('s0').session.length, 1);
  });

  it('reads a change another process wrote, and keeps ids rising past the ones on disk', () => {
    const { open } = memoryStore();
    const a = open();
    const b = open();
    a.add('s1', { url: 'http://localhost:1/' });
    let changed = 0;
    const c = open(() => changed++);
    assert.equal(b.add('s1', { url: 'http://localhost:2/' }).addon.id, 'a2');
    c.reload();
    assert.equal(changed, 2);
    assert.deepEqual(
      c.list('s1').session.map((e) => e.id),
      ['a1', 'a2'],
    );
  });

  it('keeps a run command on a localhost add-on, and takes a new one on a repeat add', () => {
    const { open } = memoryStore();
    const addons = open();
    const url = 'http://localhost:4117/?cwd={cwd}';
    const cwd = process.cwd();
    assert.throws(() => addons.add('global', { url: 'https://example.com/', run: 'node a.js' }), code('bad_run'));
    assert.throws(() => addons.add('global', { url, run: 'node a.js\nrm -rf x' }), code('bad_run'));
    assert.throws(() => addons.add('global', { url, run: 'node a.js', cwd: 'rel/dir' }), code('bad_run'));
    assert.throws(() => addons.add('global', { url, cwd }), code('bad_run'));
    assert.equal(memoryStore().open().add('global', { url, cwd, key: 'k' }).addon.cwd, cwd, 'the folder of a manifest with no run');
    assert.throws(() => addons.add('global', { url, cwd: 'rel/dir', key: 'k' }), code('bad_run'));
    const first = addons.add('global', { url, run: 'node a.js', cwd });
    assert.equal(first.addon.run, 'node a.js');
    assert.equal(first.addon.cwd, cwd);
    const again = addons.add('global', { url, run: 'node b.js' });
    assert.equal(again.added, false);
    assert.equal(open().list(null).global[0].run, 'node b.js');
    assert.equal(open().list(null).global[0].cwd, undefined);
    assert.equal(addons.add('global', { url }).addon.run, 'node b.js');
  });

  it('keeps a run command on a session add-on, replaces it on a repeat add, and lists every entry to onChange', () => {
    const { open } = memoryStore();
    let seen = null;
    const addons = open((all) => {
      seen = all;
    });
    const url = 'http://localhost:4180/?session={sessionId}';
    const cwd = process.cwd();
    assert.throws(() => addons.add('s1', { url: 'https://example.com/', run: 'node a.js' }), code('bad_run'));
    const first = addons.add('s1', { url, run: 'node a.js', cwd });
    assert.equal(first.addon.run, 'node a.js');
    assert.equal(first.addon.cwd, cwd);
    const again = addons.add('s1', { url, run: 'node b.js', cwd });
    assert.equal(again.added, false);
    assert.equal(again.addon.id, first.addon.id);
    assert.equal(open().list('s1').session[0].run, 'node b.js');
    addons.add('global', { url: 'http://localhost:4200/' });
    assert.deepEqual(seen.map((e) => e.id), ['a2', 'a1']);
    assert.deepEqual(addons.find('a1').scope, 's1');
    addons.remove('s1', 'a1');
    assert.deepEqual(seen.map((e) => e.id), ['a2']);
  });

  it('finds an entry by key, else adopts the same URL, and a repeat add replaces its fields and keeps its id', () => {
    const { open, clock } = memoryStore();
    const addons = open();
    const cwd = process.cwd();
    const old = addons.add('global', { url: 'http://localhost:4117/?cwd={cwd}', title: 'Changes', run: 'node old.js' });
    const adopted = addons.add('global', { key: 'git-changes', url: 'http://localhost:4117/?cwd={cwd}', title: 'Changes', icon: '±', run: 'node server.js', cwd });
    assert.deepEqual(adopted, {
      added: false,
      updated: true,
      addon: { id: old.addon.id, key: 'git-changes', url: 'http://localhost:4117/?cwd={cwd}', title: 'Changes', icon: '±', run: 'node server.js', cwd, params: {}, place: 'rail', addedAt: clock.t },
    });
    let writes = 0;
    const watched = open(() => writes++);
    writes = 0;
    const moved = watched.add('global', { key: 'git-changes', url: 'http://localhost:4118/?cwd={cwd}', title: 'Changes' });
    assert.equal(moved.addon.id, old.addon.id);
    assert.equal(moved.addon.run, undefined);
    assert.equal(moved.addon.icon, undefined);
    assert.equal(writes, 1);
    watched.add('global', { key: 'git-changes', url: 'http://localhost:4118/?cwd={cwd}', title: 'Changes' });
    assert.equal(writes, 1);
    assert.equal(open().list(null).global.length, 1);
    assert.equal(addons.add('global', { key: 'other', url: 'http://localhost:4118/?cwd={cwd}' }).added, true);
    assert.throws(() => addons.add('global', { key: 'Bad Key', url: 'http://localhost:1/' }), code('bad_key'));
  });

  it('keeps the agent text, refuses a long one, and fills only the placeholders that have a value', () => {
    const addons = memoryStore().open();
    const url = 'http://localhost:4100/?r={root}';
    const add = (over) => addons.add('s1', { url, params: { root: 'C:/a' }, ...over }).addon;
    assert.equal(add({ agent: 'Write {root}/x.json\nas {id, title}.' }).agent, 'Write {root}/x.json as {id, title}.');
    assert.equal(add({}).agent, 'Write {root}/x.json as {id, title}.');
    assert.throws(() => add({ agent: 'a'.repeat(601) }), code('bad_agent'));
    assert.throws(() => add({ agent: { text: 'x' } }), code('bad_agent'));
    assert.equal('agent' in add({ key: 'files' }), false);
    assert.equal(fillAgent('{root} {id, title} {cwd}', { root: 'C:/a b', cwd: undefined }), 'C:/a b {id, title} {cwd}');
  });

  it('moves the session entries of an add-on to every session in one write, with their values and places', () => {
    const { open } = memoryStore();
    let writes = 0;
    const addons = open(() => writes++);
    const url = 'http://localhost:4100/?r={root}';
    const at = (sid, root) => addons.add(sid, { url, key: 'daily', params: { root } }).addon;
    const [a, b] = [at('s1', 'C:/one'), at('s2', 'C:/all')];
    const other = addons.add('s1', { url: 'http://localhost:4300/' }).addon;
    addons.setOrder('s1', [other.id, a.id]);
    writes = 0;
    assert.throws(() => addons.add('s1', { url, params: { root: 'x' }, fromSessions: true }), code('bad_scope'));
    const g = addons.add('global', { url, key: 'daily', params: { root: 'C:/all' }, fromSessions: true }).addon;
    assert.equal(writes, 1);
    const [one, two] = [open().list('s1'), open().list('s2')];
    assert.deepEqual([one.session.map((x) => x.id), one.order, one.params], [[other.id], [other.id, g.id], { [g.id]: { root: 'C:/one' } }]);
    assert.deepEqual([two.session, two.params], [[], {}]);
    assert.equal(addons.find(b.id), null);
  });

  it('copies an entry to another scope without its values', () => {
    const addons = memoryStore().open();
    const { addon } = addons.add('s1', { url: 'http://localhost:4100/?r={root}', title: 'Log', params: { root: 'C:/one' }, run: 'node a.js', cwd: path.resolve('a') });
    assert.throws(() => addons.copyTo('s2', addon.id), code('missing_param'));
    const copied = addons.copyTo('s2', addon.id, { params: { root: 'C:/two' } }).addon;
    assert.deepEqual([copied.title, copied.run, copied.params], ['Log', 'node a.js', { root: 'C:/two' }]);
    assert.notEqual(copied.id, addon.id);
    assert.equal(addons.copyTo('s2', 'a99'), null);
  });

  it('keeps a rail order per session, without duplicates or bad ids, and an empty order resets it', () => {
    const { open } = memoryStore();
    let writes = 0;
    const addons = open(() => writes++);
    const g = addons.add('global', { url: 'http://localhost:4200/' }).addon;
    const s = addons.add('s1', { url: 'http://localhost:4100/' }).addon;
    writes = 0;
    assert.deepEqual(addons.setOrder('s1', ['p2', s.id, g.id, s.id, 7, '']).order, ['p2', s.id, g.id]);
    assert.equal(writes, 1);
    addons.setOrder('s1', ['p2', s.id, g.id]);
    assert.equal(writes, 1);
    assert.deepEqual(open().list('s1').order, ['p2', s.id, g.id]);
    assert.deepEqual(open().list('s2').order, []);
    assert.throws(() => addons.setOrder('s1', 'a1'), code('bad_order'));
    addons.setOrder('s1', []);
    assert.deepEqual(open().list('s1').order, []);
  });
});
