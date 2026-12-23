const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { linkUrl } = require('../public/link-url');

const src = readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];

const PANES = [
  { id: 'win', kind: 'markdown', target: 'C:\\repo\\docs\\Plan.md' },
  { id: 'posix', kind: 'text', target: '/repo/a.txt' },
  { id: 'url', kind: 'url', target: 'https://example.com/' },
  { id: 'pad', kind: 'scratchpad', target: 'C:\\repo\\pad\\scratchpad.json' },
  { id: 'msg', kind: 'message', target: 'user|t1|hello' },
];

const page = (cwd) =>
  vm.runInNewContext(
    `${/^const FILE_PANE_KINDS = .*$/m.exec(src)[0]}
    ${['canonicalPath', 'isAbsolutePath', 'resolvePath', 'paneKey', 'findPane', 'linkedDocPane', 'getPinId'].map(fn).join('\n')}
    ({ findPane, linkedDocPane, getPinId })`,
    { linkUrl, paneLayout: (sid) => ({ panes: sid === 's1' ? PANES : [] }), getSessionBaseDir: () => cwd },
  );

describe('pane of a document', () => {
  const { findPane, linkedDocPane, getPinId } = page('C:\\repo');
  const filePane = (sid, p) => findPane(sid, 'file', p);
  const messagePane = (sid, m) => findPane(sid, 'message', getPinId(m));
  const doc = (d, p = linkedDocPane) => p('s1', d)?.id ?? null;

  it('finds a Windows file in any slashes and letter case', () => {
    assert.equal(filePane('s1', 'c:/repo/docs/plan.md').id, 'win');
    assert.equal(doc('c:/repo/docs/plan.md'), 'win');
  });

  it('keeps letter case on a POSIX path', () => {
    assert.equal(filePane('s1', '/repo/a.txt').id, 'posix');
    assert.equal(filePane('s1', '/repo/A.txt'), null);
  });

  it('answers null for another session, no session and no path', () => {
    assert.equal(filePane('s2', 'C:\\repo\\docs\\Plan.md'), null);
    assert.equal(filePane(null, 'C:\\repo\\docs\\Plan.md'), null);
    assert.equal(filePane('s1', null), null);
  });

  it('does not take a scratchpad pane for its manifest file', () => {
    assert.equal(filePane('s1', 'C:\\repo\\pad\\scratchpad.json'), null);
  });

  it('resolves a relative linked doc against the session folder', () => {
    assert.equal(doc('docs/Plan.md'), 'win');
    assert.equal(doc('.\\pad\\..\\docs\\Plan.md'), 'win');
    assert.equal(doc('Plan.md'), null);
    assert.equal(doc('./a.txt', page('/repo').linkedDocPane), 'posix');
  });

  it('matches a URL by its normalized form', () => {
    assert.equal(doc('https://example.com'), 'url');
    assert.equal(doc('https://example.com/other'), null);
  });

  it('matches a message by its pin id', () => {
    assert.equal(messagePane('s1', { type: 'user', timestamp: 't1', text: 'hello' }).id, 'msg');
    assert.equal(messagePane('s1', { type: 'user', timestamp: 't2', text: 'hello' }), null);
  });
});
