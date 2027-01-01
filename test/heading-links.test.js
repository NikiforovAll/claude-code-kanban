const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
const fn = src.match(/^function headingNamed\([\s\S]*?^}/m)[0];
const headingNamed = new Function(`${fn}; return headingNamed;`)();

const find = (name, ...texts) => {
  const headings = texts.map((textContent, i) => ({ textContent, i }));
  return headingNamed({ querySelectorAll: () => headings }, name)?.i;
};

describe('the heading of a # link', () => {
  it('has the name that GitHub gives it', () => {
    for (const [name, text] of [
      ['review', ' Review '],
      ['what-is-new-in-v20', 'What is new in v2.0?'],
      ['a--b', 'A & B'],
      ['snake_case-and-kebab-case', 'snake_case and kebab-case'],
      ['огляд-змін', 'Огляд змін'],
      ['-start', '🚀 Start'],
      ['日本語', '日本語'],
    ]) assert.equal(find(name, 'Other', text), 1, name);
  });

  it('counts repeated headings, and skips a number that another heading has', () => {
    const texts = ['Foo', 'Foo 1', 'Foo', 'Foo'];
    assert.deepEqual(['foo', 'foo-1', 'foo-2', 'foo-3', 'foo-4'].map((h) => find(h, ...texts)), [0, 1, 2, 3, undefined]);
    assert.equal(find('constructor', 'Constructor'), 0);
  });

  it('is none for a name that no heading has, or an empty one', () => {
    for (const name of ['nothing', '', 'Review']) assert.equal(find(name, 'Review', '🚀'), undefined, name);
  });
});
