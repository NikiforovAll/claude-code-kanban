const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HELPER = path.join(__dirname, '../plugin/plugins/claude-code-kanban/skills/addon/scripts/cck-addon.js');
const NONE = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };

function helperPage(keys) {
  const on = {};
  const sent = [];
  const parent = { postMessage: (data) => sent.push(data) };
  const page = vm.createContext({ parent, addEventListener: (type, fn) => (on[type] ??= []).push(fn) });
  vm.runInContext(fs.readFileSync(HELPER, 'utf8'), page);
  page.CckAddon.keys();
  for (const fn of on.message) fn({ source: parent, origin: 'http://board', data: { type: 'hub:hostKeys', keys } });
  return (e) => {
    sent.length = 0;
    let taken = false;
    const press = { ...NONE, target: { matches: () => true }, getModifierState: () => false, ...e, preventDefault: () => (taken = true) };
    for (const fn of on.keydown) fn(press);
    assert.equal(sent.some((m) => m.type === 'hub:hostKey'), taken);
    return taken;
  };
}

describe('the keys an add-on hands back, in its text field', () => {
  const ctrlAlt = { ...NONE, ctrlKey: true, altKey: true };
  const codes = ['BracketLeft', 'BracketRight', 'Digit8', 'KeyS'];
  const press = helperPage([...codes.map((code) => ({ ...ctrlAlt, code })), { ...NONE, key: '[' }]);

  for (const [code, key] of [['BracketLeft', '['], ['BracketRight', '~'], ['Digit8', '['], ['KeyS', 'ś']]) {
    it(`keeps AltGr+${code}, which types ${key}`, () => {
      assert.equal(press({ ...ctrlAlt, code, key, getModifierState: (m) => m === 'AltGraph' }), false);
    });
    it(`hands back Ctrl+Alt+${code}`, () => assert.equal(press({ ...ctrlAlt, code, key }), true));
  }

  it('keeps a plain key', () => assert.equal(press({ code: 'BracketLeft', key: '[' }), false));
});
