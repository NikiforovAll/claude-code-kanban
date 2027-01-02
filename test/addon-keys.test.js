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
  const released = (type, e) => {
    sent.length = 0;
    for (const fn of on[type]) fn(e);
    return sent.filter((m) => m.release).map((m) => m.release);
  };
  const press = (e) => {
    sent.length = 0;
    let taken = false;
    const event = { ...NONE, target: { matches: () => true }, getModifierState: () => false, ...e, preventDefault: () => (taken = true) };
    for (const fn of on.keydown) fn(event);
    assert.equal(sent.some((m) => m.type === 'hub:hostKey' && !m.release), taken);
    press.told = sent.filter((m) => m.release).map((m) => m.release);
    return taken;
  };
  return Object.assign(press, { up: () => released('keyup', { key: 'Control' }), blur: () => released('blur') });
}

describe('the release of Ctrl after Ctrl+Tab, from an add-on', () => {
  const tab = { ctrlKey: true, key: 'Tab', code: 'Tab' };
  const open = () => helperPage([{ ...NONE, ctrlKey: true, key: 'Unidentified', code: 'Tab' }]);

  it('goes to the board once, and the keys before it too', () => {
    const press = open();
    assert.equal(press({ ctrlKey: true, key: 'c', code: 'KeyC' }), false);
    assert.deepEqual(press.up(), []);
    assert.equal(press(tab), true);
    assert.equal(press({ ctrlKey: true, key: 'c', code: 'KeyC' }), true);
    assert.deepEqual(press.up(), ['key']);
    assert.deepEqual(press.up(), []);
  });

  it('is not told after Esc, and a lost focus is told as one', () => {
    const press = open();
    press(tab);
    assert.equal(press({ ctrlKey: true, key: 'Escape', code: 'Escape' }), true);
    assert.deepEqual(press.up(), []);
    press(tab);
    assert.deepEqual(press.blur(), ['blur']);
  });

  for (const [name, e] of [['a letter', { key: 'a', code: 'KeyA' }], ['Shift', { shiftKey: true, key: 'Shift', code: 'ShiftLeft' }]]) {
    it(`is told as lost at ${name} without Ctrl, which stays in the page`, () => {
      const press = open();
      press(tab);
      assert.equal(press(e), false);
      assert.deepEqual(press.told, ['lost']);
      assert.equal(press({ key: 'b', code: 'KeyB' }), false);
      assert.deepEqual(press.told, []);
    });
  }

  it('leaves no hold after Esc without Ctrl', () => {
    const press = open();
    press(tab);
    assert.equal(press({ key: 'Escape', code: 'Escape' }), true);
    assert.equal(press({ key: 'b', code: 'KeyB' }), false);
  });
});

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
