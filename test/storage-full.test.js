const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];
const line = (start) => new RegExp(`^${start}.*$`, 'm').exec(src)[0];

function board() {
  const page = { full: false, saved: new Map(), toasts: [], visible: false, timers: new Set() };
  const write = (k, v) => {
    if (page.full) return false;
    page.saved.set(k, v);
    return true;
  };
  const ctx = vm.createContext({
    store: {
      getItem: (k) => page.saved.get(k) ?? null,
      setItem: write,
      writeJson: (k, v) => write(k, JSON.stringify(v)),
      removeItem: (k) => page.saved.delete(k),
    },
    pinsKey: (id) => `pins-${id}`,
    readStoredList: (k) => JSON.parse(page.saved.get(k) ?? '[]'),
    showToast: (msg, type, action) => page.toasts.push({ msg, type, action }),
    renderSessions() {},
    clearTimeout: (id) => page.timers.delete(id),
    _syncScratchpadEmojiBtn() {},
    _closeScratchpadEmojiPicker() {},
    _scratchpadTextarea: { value: '', focus() {} },
    _scratchpadCharcount: {},
    _scratchpadModal: {
      classList: {
        add: () => {
          page.visible = true;
        },
        remove: () => {
          page.visible = false;
        },
      },
    },
  });
  vm.runInContext(
    `let currentSessionId = 's1', currentPins = [], _scratchpadSaveTimer = null, _openScratchpadKey = null;
    ${["const STORAGE_FAILED", "const SESSION_PAD_PREFIX"].map(line).join('\n')}
    ${['_sessionScratchpadKey', '_hasScratchpad', 'showScratchpad', 'closeScratchpad', 'hideScratchpad', 'saveScratchpad', 'loadPins', 'savePins'].map(fn).join('\n')}`,
    ctx,
  );
  page.run = (code) => vm.runInContext(code, ctx);
  page.type = (text) => {
    ctx._scratchpadTextarea.value = text;
  };
  page.text = () => ctx._scratchpadTextarea.value;
  return page;
}

describe('a note when browser storage is full', () => {
  it('stays open with its text and shows an error', () => {
    const b = board();
    b.run('showScratchpad()');
    b.type('draft');
    b.full = true;
    b.run('closeScratchpad()');
    assert.equal(b.visible, true);
    assert.equal(b.text(), 'draft');
    assert.equal(b.toasts[0].type, 'error');
    assert.match(b.toasts[0].msg, /^Note not saved: /);
    b.full = false;
    b.run('closeScratchpad()');
    assert.equal(b.visible, false);
    assert.equal(b.saved.get('scratchpad-s1'), 'draft');
  });

  it('keeps its session when the board opens another one', () => {
    const b = board();
    b.run('showScratchpad()');
    b.type('draft');
    b.full = true;
    b.run("closeScratchpad(); currentSessionId = 's2'");
    b.full = false;
    b.run('closeScratchpad()');
    assert.deepEqual([...b.saved], [['scratchpad-s1', 'draft']]);
  });

  it('closes without saving on the button of the error, and keeps the last saved text', () => {
    const b = board();
    b.saved.set('scratchpad-s1', 'before');
    b.run('showScratchpad()');
    b.type('draft');
    b.full = true;
    b.run('closeScratchpad()');
    b.toasts[0].action.onClick();
    assert.equal(b.visible, false);
    assert.equal(b.saved.get('scratchpad-s1'), 'before');
  });

  it('drops a save that waits when it closes without saving', () => {
    const b = board();
    b.run("showScratchpad('scratchpad-s2')");
    b.type('draft');
    b.full = true;
    b.run('closeScratchpad()');
    b.timers.add(7);
    b.run('_scratchpadSaveTimer = 7');
    b.toasts[0].action.onClick();
    assert.equal(b.timers.size, 0);
    b.full = false;
    b.run('saveScratchpad()');
    assert.equal(b.saved.size, 0);
  });

  it('ignores the button of an old error when another note is open', () => {
    const b = board();
    b.run('showScratchpad()');
    b.type('draft');
    b.full = true;
    b.run('closeScratchpad()');
    b.full = false;
    b.run("closeScratchpad(); showScratchpad('scratchpad-s2')");
    b.toasts[0].action.onClick();
    assert.equal(b.visible, true);
  });

  it('can be emptied and closed', () => {
    const b = board();
    b.saved.set('scratchpad-s1', 'before');
    b.run('showScratchpad()');
    b.type('');
    b.full = true;
    b.run('closeScratchpad()');
    assert.equal(b.visible, false);
    assert.equal(b.saved.size, 0);
  });
});

describe('a pin when browser storage is full', () => {
  it('shows an error and goes back to the saved pins', () => {
    const b = board();
    b.run("savePins('s1', [{ id: 'a' }])");
    assert.deepEqual(b.toasts, []);
    b.full = true;
    b.run("currentPins = [{ id: 'a' }, { id: 'b' }]; savePins('s1', currentPins)");
    assert.equal(b.toasts[0].type, 'error');
    assert.equal(b.run('JSON.stringify(currentPins)'), '[{"id":"a"}]');
  });
});
