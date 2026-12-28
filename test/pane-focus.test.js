const { beforeEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];

function setup() {
  const body = { name: 'body', blur() {} };
  const doc = new EventTarget();
  Object.assign(doc, { body, activeElement: body, hasFocus: () => page.windowFocus });
  const page = { windowFocus: true, modal: false, view: null, focused: [], doc };
  const ctx = vm.createContext({
    AbortController,
    document: doc,
    paneViews: { contains: () => false },
    hasTerminalTab: () => false,
    terminalPane: { contains: () => false },
    activePaneView: () => page.view,
    isAnyModalOpen: () => page.modal,
    focusPaneTarget: (t) => page.focused.push(t),
  });
  vm.runInContext(
    `let paneFocusWait = null;
    ${['paneFocusTarget', 'dropPaneFocusWait', 'focusActivePane', 'grantPaneFocus'].map(fn).join('\n')}`,
    ctx,
  );
  page.focusActivePane = ctx.focusActivePane;
  page.grantPaneFocus = ctx.grantPaneFocus;
  return page;
}

function urlView(key) {
  const view = {
    bridged: false,
    dataset: { key },
    firstElementChild: {},
    classList: { contains: () => view.bridged },
    querySelector: (sel) => (sel.includes(':not(.pane-url-frame)') ? null : `${key} frame`),
  };
  return view;
}

describe('focus of a pane that cannot take it yet', () => {
  let page;
  beforeEach(() => {
    page = setup();
    page.view = urlView('pad');
    page.focusActivePane();
  });
  const answer = (view = page.view) => {
    view.bridged = true;
    page.grantPaneFocus(view);
  };

  it('waits for the page to say that it hands keys back', () => {
    assert.deepEqual(page.focused, []);
    answer();
    assert.deepEqual(page.focused, ['pad frame']);
  });

  it('goes straight in once the page has said so', () => {
    answer();
    page.focusActivePane();
    assert.deepEqual(page.focused, ['pad frame', 'pad frame']);
  });

  it('is granted once', () => {
    answer();
    answer();
    assert.equal(page.focused.length, 1);
  });

  for (const type of ['keydown', 'pointerdown', 'focusin']) {
    it(`is dropped by the user's next ${type}`, () => {
      page.doc.dispatchEvent(new Event(type));
      answer();
      assert.deepEqual(page.focused, []);
    });
  }

  const moves = {
    'the focus is in another frame': () => (page.doc.activeElement = { name: 'terminal frame' }),
    'the window lost the focus': () => (page.windowFocus = false),
    'a dialog is open': () => (page.modal = true),
    'another pane is on screen': () => (page.view = urlView('other')),
  };
  for (const [when, move] of Object.entries(moves)) {
    it(`is dropped when ${when}`, () => {
      const pad = page.view;
      move();
      answer(pad);
      assert.deepEqual(page.focused, []);
    });
  }

  it('does not start on a page that loads without a request', () => {
    const fresh = setup();
    fresh.view = urlView('pad');
    fresh.view.bridged = true;
    fresh.grantPaneFocus(fresh.view);
    assert.deepEqual(fresh.focused, []);
  });
});
