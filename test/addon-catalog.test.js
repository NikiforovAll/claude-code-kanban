'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { addonCatalog } = require('../lib/addon-catalog');

const entry = (id, scope, over = {}) => ({ scope, addon: { id, url: 'http://localhost:1/?root={root}&s={sessionId}', title: 'Files', place: 'rail', params: { root: 'C:/secret' }, ...over } });
const list = (entries, over = {}) => addonCatalog(entries, { sessionId: 's1', sessionArg: null, isManifestOf: () => false, ...over });

describe('addonCatalog', () => {
  it('makes one item of the entries with the same URL, run and cwd', () => {
    const run = { run: 'node server.js', cwd: 'C:\\tools\\files' };
    const all = list([
      entry('a1', 's2', run),
      entry('a2', 's3', { ...run, title: 'Mine', place: 'pane', params: { root: 'D:/other' } }),
      entry('a3', 's3', { ...run, cwd: 'C:\\tools\\copy' }),
      entry('a4', 's3', { ...run, run: 'node other.js' }),
    ]);
    assert.deepEqual(all.map((a) => [a.title, a.places, a.sessions]), [['Files', ['rail', 'pane'], ['s2', 's3']], ['Files', ['rail'], ['s3']], ['Files', ['rail'], ['s3']]]);
  });

  it('names the values it needs once, never one that a session set', () => {
    const [a] = list([entry('a1', 's2', { url: 'http://localhost:1/{root}/{cwd}/{project}/{sessionId}?r={root}&q={q}' })]);
    assert.deepEqual(a.needs, ['root', 'q']);
    assert.match(a.add, / --param 'root=<value>' --param 'q=<value>'$/);
    assert.doesNotMatch(JSON.stringify(a), /secret/);
  });

  it('gives no command for one the session already has', () => {
    const own = [entry('a1', 's2'), entry('a2', 's1')];
    assert.deepEqual(list(own).map((a) => [a.here, a.add]), [['a2', null]]);
    assert.deepEqual(list([entry('a1', 's2'), entry('a3', 'global')], { sessionId: null }).map((a) => [a.here, a.global, a.sessions]), [['a3', true, ['s2']]]);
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
