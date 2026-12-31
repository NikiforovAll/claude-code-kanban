const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];

// `at` is where the real focus is: body, sidebar, terminal, pane, rail, drawer, dock or card. `rail` is also the
// frame of the card or an add-on that activeElement stays on after a click into the terminal.
function press({ at = 'body', zone = 'board', terminal = false, pane = null, drawer = false, modal = false, cards = true, closed = false }) {
  const calls = [];
  const active = { at, closest: (sel) => ({ sidebar: '.sidebar', rail: '#show-card, #dock-rail' }[at] === sel ? {} : null) };
  const ctx = vm.createContext({
    document: { activeElement: active, querySelector: () => (cards ? {} : null) },
    terminalPane: { contains: (el) => el.at === 'terminal' },
    paneViews: { contains: (el) => el.at === 'pane' },
    shellDrawerFocused: () => at === 'drawer',
    isDockFocused: () => at === 'dock',
    isShowCardFocused: () => at === 'card',
    shellDrawerEl: () => ({ hidden: !drawer }),
    shellDrawer: { frame: { el: 'drawer' } },
    viewMode: 'session',
    activePaneView: () => pane,
    paneFocusTarget: (view) => view,
    terminalSelected: () => terminal,
    terminalClosed: () => closed,
    toggleTerminal: () => calls.push('open terminal'),
    isAnyModalOpen: () => modal,
    focusZone: zone,
    dockFocusFrame: at === 'dock' ? 'dock frame' : null,
    showState: { frameFocused: at === 'card' },
    setDockFrameFocused: (_frame, on) => calls.push(`dock ${on}`),
    leaveTerminalPane: () => calls.push('sidebar'),
    setFocusZone: (to) => calls.push(to),
    dropSidebarZone: () => {},
    dropFocus: () => calls.push('blur'),
    focusPaneTarget: (to) => calls.push(to),
    focusTerminalPane: () => calls.push('terminal'),
  });
  vm.runInContext(`${['focusArea', 'focusContent', 'contentTarget', 'dropPanelFocus', 'toggleSidebarFocus'].map(fn).join('\n')}`, ctx);
  ctx.toggleSidebarFocus();
  assert.equal(at === 'card' && ctx.showState.frameFocused, modal && at === 'card');
  return calls;
}

describe('Alt+` moves between the sidebar and the content on screen', () => {
  it('goes from the content to the sidebar', () => {
    assert.deepEqual(press({ at: 'terminal', terminal: true }), ['sidebar']);
    assert.deepEqual(press({ at: 'pane', pane: 'doc' }), ['sidebar']);
    assert.deepEqual(press({ at: 'rail', terminal: true }), ['sidebar']);
    assert.deepEqual(press({ at: 'drawer', terminal: true, drawer: true }), ['sidebar']);
    assert.deepEqual(press({ at: 'card', terminal: true }), ['sidebar']);
    assert.deepEqual(press({ at: 'dock', terminal: true }), ['dock false', 'sidebar']);
    assert.deepEqual(press({ zone: 'board' }), ['sidebar']);
  });

  it('goes back to what is on screen, never to the terminal first', () => {
    assert.deepEqual(press({ zone: 'sidebar', pane: 'doc' }), ['doc']);
    assert.deepEqual(press({ zone: 'sidebar', terminal: true, pane: 'doc' }), ['terminal']);
    assert.deepEqual(press({ zone: 'sidebar', terminal: true, drawer: true }), ['drawer']);
    assert.deepEqual(press({ zone: 'sidebar' }), ['board']);
  });

  it('opens a closed terminal again, but not over another tab or behind a dialog', () => {
    assert.deepEqual(press({ zone: 'sidebar', closed: true }), ['open terminal']);
    assert.deepEqual(press({ zone: 'sidebar', closed: true, pane: 'doc' }), ['doc']);
    assert.deepEqual(press({ zone: 'sidebar', closed: true, modal: true }), []);
  });

  it('trusts the real focus over a stale zone', () => {
    assert.deepEqual(press({ at: 'pane', zone: 'sidebar', pane: 'doc' }), ['sidebar']);
    assert.deepEqual(press({ at: 'body', zone: 'board', pane: 'doc' }), ['doc']);
  });

  it('leaves a sidebar field', () => {
    assert.deepEqual(press({ at: 'sidebar', zone: 'board', pane: 'doc' }), ['blur', 'doc']);
  });

  it('does not reach the sidebar or the board behind a dialog', () => {
    assert.deepEqual(press({ at: 'body', zone: 'board', modal: true }), []);
    assert.deepEqual(press({ at: 'body', zone: 'sidebar', modal: true }), []);
  });

  it('stays in the sidebar when the board has nothing to select', () => {
    assert.deepEqual(press({ zone: 'sidebar', cards: false }), []);
  });
});
