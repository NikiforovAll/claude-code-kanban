const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('fs');
const path = require('path');
const vm = require('vm');

const src = readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];

const { fuzzyScore, highlightHits } = vm.runInNewContext(
  `const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '\`': '&#96;' };
  ${fn('escapeHtml')}
  ${fn('fuzzyScore')}
  ${fn('highlightHits')}
  ({ fuzzyScore, highlightHits })`,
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
