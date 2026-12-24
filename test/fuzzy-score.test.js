const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('fs');
const path = require('path');
const vm = require('vm');

const src = readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];

const { fuzzyScore, matchFields } = require('../public/text-match');
const { highlightHits } = vm.runInNewContext(
  `const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '\`': '&#96;' };
  ${fn('escapeHtml')}
  ${fn('highlightHits')}
  ({ highlightHits })`,
);

const TITLES = [
  'Fork session',
  'Fork session with name…',
  'New session',
  'New terminal shell',
  'Delete completed tasks',
  'Delete all tasks',
  'Open terminal manager',
];
const pick = (q) =>
  TITLES.map((t, i) => ({ t, i, m: fuzzyScore(t, q) }))
    .filter((r) => r.m)
    .sort((a, b) => b.m.score - a.m.score || a.i - b.i)
    .map((r) => r.t);

describe('fuzzyScore', () => {
  it('matches words that are not next to each other', () => {
    assert.equal(pick('fork with name')[0], 'Fork session with name…');
    assert.deepEqual(pick('with name fork'), ['Fork session with name…']);
  });

  it('matches word initials', () => {
    assert.deepEqual(pick('fswn'), ['Fork session with name…']);
    assert.deepEqual(pick('dct'), ['Delete completed tasks']);
  });

  it('matches letters in order inside a word', () => {
    assert.deepEqual(pick('termgr'), ['Open terminal manager']);
  });

  it('requires a fuzzy word to start at a word start', () => {
    assert.deepEqual(pick('ork'), ['Fork session', 'Fork session with name…']);
    assert.deepEqual(pick('rkss'), []);
  });

  it('ranks a word-start match above a match inside a word', () => {
    assert.deepEqual(pick('ter').slice(0, 2), ['New terminal shell', 'Open terminal manager']);
    assert.equal(pick('se')[0], 'Fork session');
  });

  it('keeps every title for an empty query', () => {
    assert.equal(pick('  ').length, TITLES.length);
  });

  it('rejects a query with a word that does not match', () => {
    assert.deepEqual(pick('fork zzz'), []);
  });

  it('highlights the matched letters and escapes the rest', () => {
    const m = fuzzyScore('Fork <session> with name', 'fork name');
    assert.equal(highlightHits('Fork <session> with name', m.hits), '<mark>Fork</mark> &lt;session&gt; with <mark>name</mark>');
    assert.equal(highlightHits('a&b', fuzzyScore('a&b', 'fswn')?.hits ?? []), 'a&amp;b');
  });
});

describe('matchFields', () => {
  const session = (name, project = '', branch = '') => ({
    name: { text: name, weight: 3 },
    project: { text: project, weight: 2 },
    branch: { text: branch, weight: 1 },
    id: { text: '9e036ae8-f9e4', weight: 0, exact: true },
  });
  const inboxSearch = session('Inbox search', 'claude-code-kanban', 'main');

  it('matches each word in any field and any order', () => {
    for (const q of ['kanban inbox', 'inbox kanban', 'MAIN search']) assert.ok(matchFields(inboxSearch, q), q);
    assert.equal(matchFields(inboxSearch, 'inbox login'), null);
    assert.deepEqual(matchFields(inboxSearch, ' '), { score: 0, hits: {} });
  });

  it('takes an abbreviation only at word starts or next to the letter before', () => {
    assert.deepEqual(matchFields(inboxSearch, 'cck').hits, { project: [0, 7, 12] });
    assert.deepEqual(matchFields(inboxSearch, 'inse').hits, { name: [0, 1, 6, 7] });
    assert.equal(matchFields(inboxSearch, 'ibx'), null);
    assert.equal(matchFields(session('Kanban board'), 'kanbna'), null);
  });

  it('goes back when the first letter place leads nowhere', () => {
    assert.deepEqual(matchFields(session('cost claude-code'), 'clc').hits, { name: [5, 6, 12] });
  });

  it('uses no abbreviation where the word itself is found, and none in an exact field', () => {
    assert.deepEqual(matchFields(session('Move an item now', '', 'main'), 'main').hits, { branch: [0, 1, 2, 3] });
    assert.deepEqual(matchFields(inboxSearch, '036ae').hits, { id: [2, 3, 4, 5, 6] });
    assert.equal(matchFields(inboxSearch, '9f9'), null);
  });

  it('ranks a name above a project, a project above a branch, and a word start above the middle', () => {
    const score = (...fields) => matchFields(session(...fields), 'login').score;
    const scores = [score('login page'), score('Fix login'), score('prelogin'), score('x', 'login'), score('x', 'y', 'login')];
    assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
    assert.equal(new Set(scores).size, scores.length);
  });
});
