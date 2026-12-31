'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { addonCatalog, pickerRows } = require('../lib/addon-catalog');

const ROOT = { key: 'root', type: 'folder', label: 'Notes folder', required: true };
const entry = (id, scope, over = {}) => ({ scope, addon: { id, url: 'http://localhost:1/?root={root}&s={sessionId}', title: 'Files', place: 'rail', settings: [ROOT], ...over } });
const list = (entries, over = {}) => addonCatalog(entries, { sessionId: 's1', sessionArg: null, isManifestOf: () => false, ...over });

describe('pickerRows', () => {
  it('gives one row per add-on, by its key, with its entry for the session and for every session', () => {
    const entries = [
      entry('a1', 's2', { key: 'files' }),
      entry('a2', 's1', { key: 'files', url: 'http://localhost:2/', place: 'pane' }),
      entry('a3', 'global', { key: 'daily', icon: 'D' }),
      entry('a4', 's2', { url: 'http://localhost:4/' }),
      entry('a5', 's3', { url: 'http://localhost:4/', run: 'node b.js' }),
      entry('a6', 's3', { url: 'http://localhost:2/' }),
    ];
    const missingAt = (_scope, { key }) => (key === 'daily' ? [ROOT] : []);
    assert.deepEqual(pickerRows(entries, { sessionId: 's1' }, missingAt), [
      { id: 'a2', key: 'files', url: 'http://localhost:2/', title: 'Files', icon: null, place: 'pane', needs: [], global: null, project: null, here: 'a2', projects: [], sessions: 3, projectSessions: 0 },
      { id: 'a3', key: 'daily', url: 'http://localhost:1/?root={root}&s={sessionId}', title: 'Files', icon: 'D', place: 'rail', needs: [{ ...ROOT, missing: ['session', 'global'] }], global: 'a3', project: null, here: null, projects: [], sessions: 0, projectSessions: 0 },
      { id: 'a4', key: null, url: 'http://localhost:4/', title: 'Files', icon: null, place: 'rail', needs: [], global: null, project: null, here: null, projects: [], sessions: 2, projectSessions: 0 },
    ]);
    assert.deepEqual(pickerRows(entries, { sessionId: null }).map((r) => r.here), [null, null, null]);
  });

  it('finds the entry of the project by any spelling of its folder, and does not count it as a session', () => {
    const inProject = (id, project, over) => ({ ...entry(id, 'project', over), project });
    const entries = [inProject('a1', 'C:\\App', { key: 'files' }), inProject('a2', 'C:\\Other', { key: 'files' }), entry('a3', 's2', { key: 'files' })];
    const [row] = pickerRows(entries, { sessionId: 's1', project: 'c:/app/' });
    assert.deepEqual([row.id, row.project, row.here, row.projects, row.sessions], ['a1', 'a1', null, ['C:\\App', 'C:\\Other'], 1]);
    assert.equal(pickerRows(entries, { sessionId: 's1' })[0].project, null);
    for (const root of ['C:\\', '/']) assert.equal(pickerRows(entries, { sessionId: 's1', project: root })[0].project, null);
    assert.equal(pickerRows([inProject('a1', '/', {})], { sessionId: 's1', project: '/' })[0].project, 'a1');
    const projectOf = (sid) => ({ s2: 'C:\\App', s3: 'C:\\Other' })[sid];
    const more = [...entries, entry('a4', 's3', { key: 'files' })];
    assert.deepEqual([undefined, 'c:/app/'].map((project) => pickerRows(more, { sessionId: 's1', project, projectOf })[0].projectSessions), [0, 1]);
    const [item] = list(entries, { project: 'c:/app' });
    assert.deepEqual([item.here, item.add, item.projects, item.sessions], ['a1', null, ['C:\\App', 'C:\\Other'], ['s2']]);
  });

  it('gives the line that describes an add-on, when there is one', () => {
    const entries = [entry('a1', 's1', { key: 'files' }), entry('a2', 's1', { key: 'daily' })];
    const taglineOf = ({ key }) => (key === 'files' ? 'Browse the files' : null);
    const rows = pickerRows(entries, { sessionId: 's1', taglineOf });
    assert.deepEqual(rows.map((r) => ['tagline' in r, r.tagline]), [[true, 'Browse the files'], [false, undefined]]);
  });

  it('names the scopes where a required setting has no value', () => {
    const missingAt = (scope) => (scope?.project ? [] : [ROOT]);
    const needs = (o) => pickerRows([entry('a1', 's2')], o, missingAt)[0].needs.map((s) => [s.label, s.missing]);
    assert.deepEqual(needs({ sessionId: 's1', project: 'C:/app' }), [['Notes folder', ['session', 'global']]]);
    assert.deepEqual(needs({ sessionId: null }), [['Notes folder', ['global']]]);
  });
});

describe('addonCatalog', () => {
  it('makes one item of the entries with the same URL, run and cwd', () => {
    const run = { run: 'node server.js', cwd: 'C:\\tools\\files' };
    const all = list([
      entry('a1', 's2', run),
      entry('a2', 's3', { ...run, title: 'Mine', place: 'pane' }),
      entry('a3', 's3', { ...run, cwd: 'C:\\tools\\copy' }),
      entry('a4', 's3', { ...run, run: 'node other.js' }),
    ]);
    assert.deepEqual(all.map((a) => [a.title, a.places, a.sessions]), [['Files', ['rail', 'pane'], ['s2', 's3']], ['Files', ['rail'], ['s3']], ['Files', ['rail'], ['s3']]]);
  });

  it('puts each value that is missing in the command', () => {
    const [a] = list([entry('a1', 's2')], { missingAt: () => [ROOT, { key: 'q' }] });
    assert.deepEqual(a.needs, ['root', 'q']);
    assert.match(a.add, / --set 'root=<value>' --set 'q=<value>'$/);
  });

  it('gives no command for one the session already has', () => {
    const own = [entry('a1', 's2'), entry('a2', 's1')];
    assert.deepEqual(list(own).map((a) => [a.here, a.add]), [['a2', null]]);
    assert.deepEqual(list([entry('a1', 's2'), entry('a3', 'global')], { sessionId: null }).map((a) => [a.here, a.global, a.sessions]), [['a3', true, ['s2']]]);
  });

  it('hides each literal value of the address, and keeps the path and the placeholders', () => {
    const address = (url) => /addon add '([^']*)'/.exec(list([entry('a1', 's2', { url })])[0].add)[1];
    for (const [url, shown] of [
      ['http://localhost:1/app?token=SECRET&s={sessionId}&k=', 'http://localhost:1/app?token=<value>&s={sessionId}&k='],
      ['http://me:SE@CRET@localhost:1/{root}#access_token=SECRET', 'http://<value>@localhost:1/{root}#access_token=<value>'],
      ['http://localhost:1/?SECRET&d={cwd}/SECRET;t=SEC=RET#SECRET', 'http://localhost:1/?<value>&d={cwd}<value>;t=<value>#<value>'],
      ['http://localhost:1/{cwd}?r={root}', 'http://localhost:1/{cwd}?r={root}'],
    ]) assert.equal(address(url), shown);
  });

  it('names the add-on of this session that the command would replace', () => {
    const run = { run: 'node server.js', cwd: 'C:/tools/files' };
    const replaces = (theirs, mine, over) => list([entry('a1', 's2', theirs), entry('a2', mine.scope ?? 's1', mine)], over).find((a) => a.add)?.replaces;
    assert.equal(replaces(run, { run: 'node other.js' }), 'a2');
    assert.equal(replaces(run, { ...run, cwd: 'C:/tools/copy' }), 'a2');
    assert.equal(replaces(run, { ...run, url: 'http://localhost:2/' }), undefined);
    assert.equal(replaces(run, { run: 'node other.js', scope: 's3' }), undefined);
    const manifest = { isManifestOf: () => true };
    assert.equal(replaces({ ...run, key: 'files' }, { ...run, key: 'files', url: 'http://localhost:2/' }, manifest), 'a2');
    assert.equal(replaces({ ...run, key: 'files' }, { run: 'node other.js', key: 'mine' }, manifest), undefined);
  });

  it('quotes the command for the shell', () => {
    const over = { url: 'http://localhost:1/?s={sessionId}', title: "Bob's $HOME", icon: 'B', run: 'node "my server.js"', cwd: 'C:\\my tools\\b' };
    assert.equal(
      list([entry('a1', 's2', over)], { sessionArg: 's1' })[0].add,
      `claude-code-kanban addon add 'http://localhost:1/?s={sessionId}' --title 'Bob'\\''s $HOME' --icon 'B' --run 'node "my server.js"' --cwd 'C:\\my tools\\b' --session 's1'`,
    );
    assert.equal(list([entry('a1', 's2', over)], { isManifestOf: (dir) => dir === over.cwd })[0].add, "claude-code-kanban addon add --manifest 'C:\\my tools\\b'");
  });
});
