const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createAddonStore, fillAgent, MAX_ADDONS, MAX_SESSIONS } = require('../lib/addons');
const { GRACE_MS, DAY_MS } = require('../lib/retention');

function memoryStore() {
  const clock = { t: 1_000_000 };
  let disk = null;
  let projects = null;
  let settings = null;
  const open = (onChange, projectOf, onMove, onValues) =>
    createAddonStore({
      onValues,
      projectOf,
      onMove,
      projectFile: {
        load: () => (projects ? JSON.parse(projects) : null),
        save: (data) => {
          projects = JSON.stringify(data);
        },
      },
      settingsFile: {
        load: () => (settings ? JSON.parse(settings) : null),
        save: (data) => {
          settings = JSON.stringify(data);
        },
      },
      load: () => (disk ? JSON.parse(disk) : null),
      save: (data) => {
        disk = JSON.stringify(data);
      },
      onChange,
      now: () => clock.t,
    });
  return { open, clock, disk: () => ({ ...JSON.parse(disk), ...(projects && JSON.parse(projects)) }), values: () => JSON.parse(settings), rewrite: (change) => { disk = JSON.stringify(change(JSON.parse(disk))); } };
}

const code = (c) => (e) => e.code === c;
const setting = (key, more) => ({ key, type: 'text', label: key, ...more });
const ROOT = [setting('root', { required: true })];
const inUseOf = (entry, key = 'root') => [entry.values[key].value, entry.values[key].from];

describe('add-on store', () => {
  it('adds a session add-on and a global one, with ids unique across scopes, and keeps them on disk', () => {
    const { open, clock } = memoryStore();
    const addons = open();
    const s = addons.add('s1', { url: 'http://localhost:4100/?cwd={cwd}', title: 'Changes', icon: '±' });
    const g = addons.add('global', { url: 'http://localhost:4200/{sessionId}' });
    assert.deepEqual(s, {
      added: true,
      addon: { id: 'a1', url: 'http://localhost:4100/?cwd={cwd}', title: 'Changes', icon: '±', place: 'rail', addedAt: clock.t },
    });
    assert.equal(g.addon.id, 'a2');
    assert.equal(g.addon.title, 'localhost:4200');
    assert.deepEqual(open().list('s1'), { global: [g.addon], project: [], projectPath: null, session: [s.addon], order: [] });
    assert.deepEqual(open().list('s2').session, []);
    assert.deepEqual(addons.find('a2'), { addon: g.addon, scope: 'global' });
    assert.deepEqual(addons.find('a1'), { addon: s.addon, scope: 's1' });
    assert.equal(addons.find('a9'), null);
  });

  it('keeps an SVG icon in its own field with no short icon, and either one replaces the other', () => {
    const addons = memoryStore().open();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"/>';
    const look = ({ addon: { icon, iconSvg, iconFile } }) => ({ icon, iconSvg, iconFile });
    const drawn = { icon: undefined, iconSvg: svg, iconFile: 'icon.svg' };
    const short = { icon: 'O', iconSvg: undefined, iconFile: undefined };
    for (const id of [{ key: 'k' }, {}]) {
      const add = (more) => addons.add('s1', { ...id, url: `http://localhost:4100/${id.key ?? ''}`, title: 'T', ...more });
      assert.deepEqual(look(add({ icon: 'O' })), short);
      assert.deepEqual(look(add({ iconSvg: svg, iconFile: 'icon.svg' })), drawn);
      assert.equal(add({ iconSvg: svg, iconFile: 'icon.svg' }).updated, false);
      assert.deepEqual(look(add({ icon: 'O' })), short);
    }
    assert.deepEqual(look(addons.add('s1', { key: 'k', url: 'http://localhost:4100/k', icon: 'icon.svg' })), { ...short, icon: undefined }, 'the path that an older CLI sends');
    assert.throws(() => addons.add('s1', { url: 'http://localhost:4100/', iconSvg: '<p/>' }), code('bad_icon'));
    addons.add('s1', { key: 'k', url: 'http://localhost:4100/k', iconSvg: svg });
    assert.equal(addons.copyTo('s2', addons.list('s1').session.find((a) => a.key === 'k').id).addon.iconSvg, svg);
  });

  it('updates the entry for the same URL in the same scope with the fields it is given', () => {
    const { open } = memoryStore();
    const addons = open();
    const a = addons.add('s1', { url: 'http://localhost:4100/' });
    assert.deepEqual(addons.add('s1', { url: 'http://localhost:4100/' }), { added: false, updated: false, addon: a.addon });
    const b = addons.add('s1', { url: 'http://localhost:4100/', title: 'Other', icon: 'O' });
    assert.deepEqual(b, { added: false, updated: true, addon: { ...a.addon, title: 'Other', icon: 'O' } });
    assert.equal(addons.add('s1', { url: 'http://localhost:4100/' }).addon.title, 'Other');
    assert.equal(addons.add('s2', { url: 'http://localhost:4100/' }).addon.id, 'a2');
  });

  it('refuses a bad URL, a placeholder that no setting declares, and bad settings', () => {
    const addons = memoryStore().open();
    assert.throws(() => addons.add('s1', { url: 'not a url' }), code('bad_url'));
    assert.throws(() => addons.add('s1', { url: 'file:///C:/x.html' }), code('bad_url'));
    assert.throws(() => addons.add('s1', { url: 'http://localhost:1/{repo}' }), code('unknown_setting'));
    const own = createAddonStore({ load: () => null, save: () => {}, isOwnOrigin: (u) => u.startsWith('http://localhost:3541/') });
    assert.throws(() => own.add('s1', { url: 'http://localhost:3541/{sessionId}' }), code('own_origin'));
    const add = (settings, more) => addons.add('s1', { url: 'http://localhost:1/', key: 'k', settings, ...more });
    assert.throws(() => add([setting('cwd')]), code('bad_settings'));
    assert.throws(() => add([{ key: 'a', type: 'text' }]), code('bad_settings'));
    assert.throws(() => add([setting('a')], { key: undefined }), code('bad_settings'));
    assert.equal(add([setting('repo')], { url: 'http://localhost:1/{repo}', set: { repo: 'a b' } }).addon.url, 'http://localhost:1/a%20b');
  });

  it('encodes a setting in the address, on Windows and on POSIX', () => {
    const page = { url: 'http://localhost:1/{repo}/?root={repo}&c={cwd}', key: 'k', settings: [setting('repo')] };
    const addons = memoryStore().open();
    const ofPath = (repo) => addons.add('s1', { ...page, set: { repo } }).addon.url;
    for (const repo of ['C:\\Work\\a b#1 & 50% {cwd} \u043d\u043e\u0442\u0430\u0442\u043a\u0438', '/home/me/a b#1 & 50%?x=1 \u65e5\u672c']) {
      const url = ofPath(repo);
      assert.ok(url.endsWith('&c={cwd}'), url);
      const { pathname, searchParams, hash } = new URL(url);
      assert.deepEqual([decodeURIComponent(pathname.slice(1, -1)), searchParams.get('root'), searchParams.get('c'), hash], [repo, repo, '{cwd}', '']);
    }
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
    const g = addons.add('global', { url: 'http://localhost:1/' }).addon;
    const s = addons.add('s1', { url: 'http://localhost:2/' }).addon;
    assert.equal(addons.remove('s2', s.id), null);
    assert.equal(addons.remove(null, g.id).scope, 'global');
    assert.equal(addons.remove('s1', s.id).scope, 's1');
    assert.deepEqual(open().list('s1'), { global: [], project: [], projectPath: null, session: [], order: [] });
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
    const g = addons.add('global', { url: 'http://localhost:1/', run: 'node a.js', cwd: process.cwd() }).addon;
    const s = addons.add('s1', { url: 'http://localhost:2/' }).addon;
    writes = 0;
    assert.deepEqual(addons.move(null, g.id, 'pane'), { addon: { ...g, place: 'pane' }, scope: 'global' });
    assert.deepEqual(addons.move('s1', s.id, 'pane'), { addon: { ...s, place: 'pane' }, scope: 's1' });
    addons.move('s1', s.id, 'pane');
    assert.equal(writes, 2);
    assert.equal(addons.move('s2', s.id, 'rail'), null);
    assert.throws(() => addons.move('s1', s.id, 'tab'), code('bad_place'));
    const { global, session } = open().list('s1');
    assert.deepEqual([global[0].place, session[0].place], ['pane', 'pane']);
  });

  it('keeps the place on a repeat add, unless the add names one', () => {
    const addons = memoryStore().open();
    const url = 'http://localhost:1/';
    assert.equal(addons.add('s1', { url, place: 'pane' }).addon.place, 'pane');
    assert.equal(addons.add('s1', { url, title: 'New' }).addon.place, 'pane');
    addons.add('global', { url: 'http://localhost:3/', key: 'k', place: 'pane' });
    assert.equal(addons.add('global', { url: 'http://localhost:2/', key: 'k' }).addon.place, 'pane');
    assert.equal(addons.add('global', { url: 'http://localhost:2/', key: 'k', place: 'rail' }).addon.place, 'rail');
    assert.throws(() => addons.add('s1', { url, place: 'dock' }), code('bad_place'));
  });

  it('uses the default place for a new entry only, and a named place wins over it', () => {
    const addons = memoryStore().open();
    const manifest = { url: 'http://localhost:1/', key: 'k', defaultPlace: 'pane' };
    for (const scope of ['s1', 'global']) {
      if (scope === 'global') addons.remove('s1', addons.list('s1').session[0].id);
      const { addon } = addons.add(scope, manifest);
      assert.equal(addon.place, 'pane');
      assert.equal('defaultPlace' in addon, false);
      addons.move(scope === 'global' ? null : scope, addon.id, 'rail');
      assert.deepEqual([addons.add(scope, manifest).addon.place, addons.add(scope, { ...manifest, url: 'http://localhost:2/' }).addon.place], ['rail', 'rail']);
      assert.equal(addons.add(scope, { ...manifest, place: 'pane' }).addon.place, 'pane');
    }
    addons.remove(null, addons.list(null).global[0].id);
    assert.equal(addons.add('s2', { ...manifest, place: 'rail' }).addon.place, 'rail');
    addons.add('s3', { url: manifest.url });
    assert.equal(addons.add('s3', manifest).addon.place, 'rail', 'an entry that takes the key keeps its place');
    for (const bad of ['dock', null, '']) assert.throws(() => addons.add('s4', { ...manifest, defaultPlace: bad }), code('bad_place'));
  });

  it('keeps a session that has an add-on past the age limit, up to the cap', () => {
    const { open, clock } = memoryStore();
    const addons = open();
    const known = new Set(['kept', 'bare']);
    const { id } = addons.add('global', { url: 'http://localhost:1/', key: 'k', settings: [setting('q')] }).addon;
    addons.add('kept', { url: 'http://localhost:2/' });
    addons.setValues('bare', id, { values: { q: 'b' } });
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

  it('reports a change of only values apart from a change of the add-ons, also from another process', () => {
    const { open } = memoryStore();
    const seen = [];
    const a = open(() => seen.push('addons'), undefined, undefined, () => seen.push('values'));
    const { id } = a.add('s1', { url: 'http://localhost:1/?r={root}', key: 'notes', settings: ROOT, set: { root: 'a' } }).addon;
    const b = open();
    seen.length = 0;
    a.setValues('s1', id, { values: { root: 'b' } });
    b.setValues('s1', id, { values: { root: 'c' } });
    a.reload();
    assert.deepEqual(seen, ['values', 'values']);
    assert.deepEqual(inUseOf(a.list('s1').session[0]), ['c', 'session']);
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
      addon: { id: old.addon.id, key: 'git-changes', url: 'http://localhost:4117/?cwd={cwd}', title: 'Changes', icon: '±', run: 'node server.js', cwd, place: 'rail', addedAt: clock.t },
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
    const add = (over) => addons.add('s1', { url, key: 'log', settings: ROOT, set: { root: 'C:/a' }, ...over }).addon;
    assert.equal(add({ agent: 'Write {root}/x.json\nas {id, title}.' }).agent, 'Write {root}/x.json as {id, title}.');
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
    const daily = { url, key: 'daily', settings: ROOT };
    const at = (sid, root) => addons.add(sid, { ...daily, set: { root } }).addon;
    const [a, b] = [at('s1', 'C:/one'), at('s2', 'C:/two')];
    const other = addons.add('s1', { url: 'http://localhost:4300/' }).addon;
    addons.setOrder('s1', [other.id, a.id]);
    writes = 0;
    assert.throws(() => addons.add('s1', { ...daily, fromSessions: true }), code('bad_scope'));
    const g = addons.add('global', { ...daily, set: { root: 'C:/all' }, fromSessions: true }).addon;
    assert.equal(writes, 1);
    const [one, two] = [open().list('s1'), open().list('s2')];
    assert.deepEqual([one.session.map((x) => x.id), one.order, inUseOf(one.global[0])], [[other.id], [other.id, g.id], ['C:/one', 'session']]);
    assert.deepEqual([two.session, inUseOf(two.global[0]), inUseOf(addons.list('s3').global[0])], [[], ['C:/two', 'session'], ['C:/all', 'global']]);
    assert.equal(addons.find(b.id), null);
  });

  it('copies an entry to another scope without its values', () => {
    const addons = memoryStore().open();
    const { addon } = addons.add('s1', { url: 'http://localhost:4100/?r={root}', title: 'Log', key: 'log', settings: ROOT, set: { root: 'C:/one' }, run: 'node a.js', cwd: path.resolve('a') });
    assert.throws(() => addons.copyTo('s2', addon.id), code('missing_setting'));
    const copied = addons.copyTo('s2', addon.id, { set: { root: 'C:/two' } }).addon;
    assert.deepEqual([copied.title, copied.run, inUseOf(copied)], ['Log', 'node a.js', ['C:/two', 'session']]);
    assert.notEqual(copied.id, addon.id);
    assert.equal(addons.copyTo('s2', 'a99'), null);
  });

  describe('project scope', () => {
    const APP = 'C:\\Work\\App';
    const folders = { s1: APP, s2: 'c:/work/app/', other: 'C:\\Work\\App2', lost: null };
    const url = 'http://localhost:4100/?r={root}';
    const page = { url, key: 'k', settings: ROOT };
    const setup = () => {
      const disk = memoryStore();
      const open = () => disk.open(undefined, (sid) => folders[sid]);
      return { ...disk, open, addons: open(), openWith: (onMove) => disk.open(undefined, (sid) => folders[sid], onMove) };
    };
    const ids = (list) => list.map((x) => x.id);

    it('shows a project entry in the sessions of that project only, by any spelling of its folder', () => {
      const { addons, open, disk } = setup();
      const { addon } = addons.add({ project: APP }, { ...page, set: { root: 'x' } });
      assert.deepEqual([addons.list('s1').project, addons.list('s1').projectPath], [[addon], APP]);
      assert.deepEqual(ids(open().list('s2').project), [addon.id]);
      for (const sid of ['other', 'lost', null]) assert.deepEqual(addons.list(sid).project, []);
      assert.deepEqual(disk().projects.map((p) => p.path), [APP]);
      assert.equal(addons.add({ project: 'c:/work/app' }, { ...page, title: 'New' }).added, false);
      assert.deepEqual(addons.find(addon.id).project, APP);
      assert.equal(addons.relayEntry(addon.id, 's2').id, addon.id);
      assert.equal(addons.relayEntry(addon.id, 'other'), null);
    });

    it("shows a session's own entry, from before its project was known, in place of the project's", () => {
      const disk = memoryStore();
      let known = null;
      const addons = disk.open(undefined, (sid) => (sid === 's1' ? known : APP));
      const own = addons.add('s1', { ...page, set: { root: 'mine' } }).addon;
      const { addon } = addons.add({ project: APP }, { ...page, set: { root: 'x' } });
      known = APP;
      assert.deepEqual([ids(addons.list('s1').session), addons.list('s1').project], [[own.id], []]);
      assert.deepEqual(ids(addons.list('s2').project), [addon.id]);
    });

    it('takes a value for one session, and a removal takes it out of the whole project', () => {
      const { addons, disk } = setup();
      const { id } = addons.add({ project: APP }, { ...page, set: { root: 'x' } }).addon;
      assert.deepEqual(inUseOf(addons.setValues('s1', id, { values: { root: 'mine' } }).project[0]), ['mine', 'session']);
      assert.equal(addons.setValues('other', id, { values: { root: 'no' } }), null);
      assert.deepEqual(inUseOf(addons.list('s2').project[0]), ['x', 'project']);
      assert.deepEqual(addons.move('s2', id, 'pane').project, APP);
      assert.equal(addons.remove('other', id), null);
      const gone = addons.remove('s2', id);
      assert.deepEqual([gone.scope, gone.project], ['project', APP]);
      assert.deepEqual([addons.list('s1').project, disk().projects], [[], []]);
    });

    it('refuses the narrow scope when a wider one has the add-on, and the wide one until it moves the others', () => {
      const { addons } = setup();
      const add = (scope, more) => addons.add(scope, { ...page, set: { root: 'x' }, ...more });
      const p = add({ project: APP }).addon;
      assert.throws(() => add('s1'), (e) => e.code === 'in_project' && e.message.includes(APP) && e.message.includes(`addon rm ${p.id}`));
      add('other');
      assert.throws(() => add('global'), (e) => e.code === 'in_sessions' && e.message.includes(APP));
      add('global', { fromSessions: true });
      for (const scope of ['s1', { project: APP }]) assert.throws(() => add(scope), code('in_every_session'));
    });

    it('moves the entries of the sessions of that project only, with their values', () => {
      const { addons } = setup();
      const own = addons.add('s1', { ...page, set: { root: 'one' } }).addon;
      const far = addons.add('other', { ...page, set: { root: 'far' } }).addon;
      addons.setOrder('s1', ['p1', own.id]);
      assert.throws(() => addons.add({ project: APP }, { ...page, set: { root: 'x' } }), code('in_sessions'));
      const { addon } = addons.add({ project: APP }, { ...page, set: { root: 'x' }, fromSessions: true });
      const list = addons.list('s1');
      assert.deepEqual([list.session, inUseOf(list.project[0]), list.order], [[], ['one', 'session'], ['p1', addon.id]]);
      assert.deepEqual(ids(addons.list('other').session), [far.id]);
    });

    it('moves a project entry to every session, and the project keeps its values', () => {
      const { addons, disk } = setup();
      const more = { url: `${url}&b={branch}`, settings: [...ROOT, setting('branch', { default: 'main' })] };
      const own = addons.add({ project: APP }, { ...page, ...more, set: { root: 'app' } }).addon;
      addons.setValues('s1', own.id, { values: { branch: 'dev' } });
      addons.setOrder('s2', [own.id, 'p1']);
      const { addon } = addons.add('global', { ...page, ...more, set: { root: 'all' }, fromSessions: true });
      assert.deepEqual(disk().projects, []);
      const inUse = (sid) => addons.list(sid).global.map((x) => [x.id, inUseOf(x), inUseOf(x, 'branch')])[0];
      assert.deepEqual(inUse('s1'), [addon.id, ['app', 'project'], ['dev', 'session']]);
      assert.deepEqual(inUse('s2'), [addon.id, ['app', 'project'], ['main', 'default']]);
      assert.deepEqual(inUse('other'), [addon.id, ['all', 'global'], ['main', 'default']]);
      assert.deepEqual(addons.list('s2').order, [addon.id, 'p1']);
    });

    it('does not expire, and drops an entry of any scope by its id', () => {
      const { addons, clock } = setup();
      const p = addons.add({ project: APP }, { url: 'http://localhost:1/' }).addon;
      const s = addons.add('other', { url: 'http://localhost:2/' }).addon;
      clock.t += 400 * DAY_MS;
      addons.prune({ known: new Set(), maxAgeMs: DAY_MS });
      assert.deepEqual(ids(addons.list('s1').project), [p.id]);
      addons.add('other', { url: 'http://localhost:2/' });
      const s2 = addons.list('other').session[0] ?? s;
      assert.deepEqual([addons.drop(p.id).project, addons.drop(s2.id).scope, addons.drop('a99')], [APP, 'other', null]);
    });

    it('keeps the project entries when a board that does not know them writes its file, with no other board running', () => {
      const { addons, disk, rewrite, open } = setup();
      const p = addons.add({ project: APP }, { url: 'http://localhost:1/' }).addon;
      rewrite((file) => {
        assert.equal('projects' in file, false);
        return { version: 1, nextId: file.nextId, global: [], sessions: {} };
      });
      assert.deepEqual(ids(open().list('s1').project), [p.id]);
      addons.reload();
      assert.deepEqual(disk().projects.map((x) => ids(x.addons)), [[p.id]]);
      assert.notEqual(addons.add('s1', { url: 'http://localhost:2/' }).addon.id, p.id);
      addons.remove('s1', p.id);
      addons.reload();
      assert.deepEqual([disk().projects, open().list('s1').project], [[], []]);
    });
  });

  describe('project scope beside the others', () => {
    const url = 'http://localhost:4100/?r={root}';
    const page = { url, key: 'k', settings: ROOT };
    const setup = () => {
      const store = memoryStore();
      const moves = [];
      const addons = store.open(undefined, (sid) => ({ s1: 'C:\\App', s2: 'C:\\App' })[sid], (m) => moves.push(...m));
      return { ...store, addons, moves };
    };

    it('shows the global entry only, when an older board added what the project has', () => {
      const { addons, rewrite } = setup();
      const p = addons.add({ project: 'C:\\App' }, { ...page, set: { root: 'x' } }).addon;
      rewrite((file) => ({ ...file, nextId: 9, global: [{ ...p, id: 'a8' }] }));
      addons.reload();
      const list = addons.list('s1');
      assert.deepEqual([list.global.map((a) => a.id), list.project], [['a8'], []]);
    });

    it('never puts a session with no known project in a project at the root folder', () => {
      const { addons } = setup();
      addons.add('lost', { url: 'http://localhost:1/' });
      const { addon } = addons.add({ project: '/' }, { url: 'http://localhost:1/' });
      assert.ok(addon);
      assert.deepEqual([addons.list('lost').project, addons.list(null).project], [[], []]);
    });

    it('keeps the values of an idle session that a move takes from', () => {
      const { addons, clock } = setup();
      addons.add('s1', { ...page, set: { root: 'one' } });
      clock.t += 100 * DAY_MS;
      const { addon } = addons.add({ project: 'C:\\App' }, { ...page, set: { root: 'x' }, fromSessions: true });
      clock.t += GRACE_MS + 1;
      addons.prune({ known: new Set(['s1']), maxAgeMs: 30 * DAY_MS });
      assert.deepEqual(inUseOf(addons.list('s1').project.find((x) => x.id === addon.id)), ['one', 'session']);
    });

    it('tells which entries a move took, and only updates with `existing`', () => {
      const { addons, moves } = setup();
      const own = addons.add('s1', { ...page, set: { root: 'one' } }).addon;
      const p = addons.add({ project: 'C:\\App' }, { ...page, set: { root: 'x' }, fromSessions: true }).addon;
      assert.deepEqual(moves.map((m) => [m.sid, m.from.id, m.to.id]), [['s1', own.id, p.id]]);
      assert.equal(addons.add('global', { ...page, existing: true }), null);
      assert.deepEqual(addons.list('s2').global, []);
      const g = addons.add('global', { ...page, set: { root: 'y' }, fromSessions: true }).addon;
      assert.deepEqual(moves.slice(1).map((m) => [m.sid, m.from.id, m.to.id]), [[null, p.id, g.id]]);
      assert.equal(addons.add('global', { ...page, title: 'New', existing: true }).updated, true);
      assert.deepEqual(inUseOf(addons.list('other').global[0]), ['y', 'global']);
    });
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
