const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { bridgeScript } = require('../lib/bridge');

const SDK = path.join(__dirname, '../../../test/vendor/claude-hub-sdk.js');
const TAB = { ctrlKey: true, key: 'Tab', code: 'Tab', isTrusted: true };

function viewer(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // The bundle starts with keys.js, which is all the bridge reads.
  fs.copyFileSync(SDK, path.join(dir, 'keys.js'));
  const on = {};
  const sent = [];
  const parent = { postMessage: (m) => sent.push(m) };
  const fire = (type, e) => {
    for (const fn of on[type] ?? []) fn(e);
  };
  const script = bridgeScript(path.join(dir, 'server.js'));
  vm.runInContext(script, vm.createContext({ parent, addEventListener: (type, fn) => (on[type] ??= []).push(fn) }));
  fire('message', { source: parent, data: { type: 'scratchpads:keys', combos: [], sigs: ['ctrl|c:Tab', '|k:\\'] } });
  const told = () => sent.splice(0).map((m) => m.event ?? m.key);
  told();
  const press = (e) => {
    let taken = false;
    fire('keydown', { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, stopImmediatePropagation() {}, ...e, preventDefault: () => (taken = true) });
    return taken;
  };
  return { press, told, up: () => fire('keyup', { key: 'Control' }), blur: () => fire('blur', {}) };
}

describe('Ctrl+Tab in the scratch viewer', () => {
  it('goes up with every key until the release of Ctrl, from a text field too', (t) => {
    const v = viewer(t);
    const field = { closest: () => ({}) };
    v.up();
    assert.equal(v.press({ ...TAB, target: field }), true);
    assert.equal(v.press({ ctrlKey: true, key: 'c', code: 'KeyC', target: field }), true);
    v.up();
    v.up();
    assert.deepEqual(v.told(), ['Tab', 'c', 'keyup']);
    assert.equal(v.press({ ctrlKey: true, key: 'c', code: 'KeyC' }), false);
  });

  it('tells of a lost focus, and of nothing after Esc', (t) => {
    const v = viewer(t);
    v.press(TAB);
    v.blur();
    v.press(TAB);
    assert.equal(v.press({ key: 'Escape', code: 'Escape' }), true);
    v.up();
    assert.deepEqual(v.told(), ['Tab', 'blur', 'Tab', 'Escape']);
  });

  it('tells of a lost release on a key without Ctrl, which then is an ordinary key', (t) => {
    const v = viewer(t);
    v.press(TAB);
    assert.equal(v.press({ key: '\\', code: 'Backslash' }), true);
    assert.deepEqual(v.told(), ['Tab', 'keydown', '\\']);
    v.press(TAB);
    assert.equal(v.press({ key: 'a', code: 'KeyA' }), false);
    assert.equal(v.press({ key: 'b', code: 'KeyB' }), false);
    assert.deepEqual(v.told(), ['Tab', 'keydown']);
  });

  it('stays in the viewer when it comes from a frame inside it, which tells no release', (t) => {
    const v = viewer(t);
    assert.equal(v.press({ ...TAB, isTrusted: false }), false);
    assert.deepEqual(v.told(), []);
  });
});
