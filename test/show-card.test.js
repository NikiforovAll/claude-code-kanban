const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const rail = require('../public/rail');

const fnSource = (name) => new RegExp(`^(?:async )?function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(app)[0];

function appFunction(name, globals = {}) {
  const src = fnSource(name);
  const context = vm.createContext(globals);
  vm.runInContext(src, context);
  return context[name];
}

const constSource = (name) => new RegExp(`^const ${name} =[\\s\\S]*?;$`, 'm').exec(app)[0];

function appConst(name) {
  const m = new RegExp(`^const ${name} =\\s*([\\s\\S]*?);$`, 'm').exec(app);
  return vm.runInNewContext(`(${m[1]})`);
}

const SHOW_INSET = appConst('SHOW_INSET');

describe('showFitSize', () => {
  const fit = appFunction('showFitSize', { SHOW_INSET });

  it('takes 40% of the terminal width between 360 and 640', () => {
    assert.equal(fit(1200, 800).w, 480);
    assert.equal(fit(2000, 800).w, 640);
    assert.equal(fit(700, 800).w, 360);
  });

  it('never passes the terminal width less the insets', () => {
    assert.equal(fit(300, 800).w, 300 - 2 * SHOW_INSET);
  });

  it('caps the height at 60% of the terminal', () => {
    assert.equal(fit(1200, 500).h, 300);
  });
});

describe('showDockWidth', () => {
  const SHOW_MIN_W = appConst('SHOW_MIN_W');
  const SHOW_DOCK_TERM_MIN = appConst('SHOW_DOCK_TERM_MIN');
  const showDockWidth = appFunction('showDockWidth', { SHOW_MIN_W });
  const dock = (want, w) => showDockWidth(want, w, SHOW_DOCK_TERM_MIN);

  it('takes 40% of the terminal until dragged', () => {
    assert.equal(dock(null, 1200), 480);
    assert.equal(dock(600, 1200), 600);
  });

  it('leaves the terminal its minimum, but never goes under the card minimum', () => {
    assert.equal(dock(1100, 1200), 1200 - SHOW_DOCK_TERM_MIN);
    assert.equal(dock(100, 1200), SHOW_MIN_W);
    assert.equal(dock(null, 400), SHOW_MIN_W);
  });
});

describe('the card on screen per terminal', () => {
  function viewStore(saved = {}) {
    const writes = [];
    const rails = structuredClone(saved);
    const ctx = vm.createContext({ ...rail, RAILS_KEY: 'k', rails, store: { writeJson: (_k, v) => writes.push(structuredClone(v)) } });
    vm.runInContext([constSource('railOf'), fnSource('saveRail'), fnSource('setShowView')].join('\n'), ctx);
    return { set: ctx.setShowView, rails, writes };
  }

  it('saves the shown post with the flags', () => {
    const v = viewStore();
    v.set('t1', { collapsed: true }, 'p2');
    assert.deepEqual(v.rails.t1, { open: 'show', collapsed: true, post: 'p2' });
  });

  it('keeps the saved post when the view has none, and writes nothing for no change', () => {
    const v = viewStore({ t1: { open: 'a1', last: 'a1', collapsed: true, post: 'p2' } });
    v.set('t1', { collapsed: true });
    assert.equal(v.writes.length, 0);
    v.set('t1', {});
    assert.deepEqual(v.rails.t1, { open: 'a1', last: 'a1', post: 'p2' });
  });

  it('writes when only the post changes', () => {
    const v = viewStore({ t1: { open: 'a1', last: 'a1', collapsed: true, post: 'p2' } });
    v.set('t1', { collapsed: true }, 'p3');
    assert.deepEqual(v.writes, [{ t1: { open: 'a1', last: 'a1', collapsed: true, post: 'p3' } }]);
  });

  it('keeps the dock per terminal, with the other flags', () => {
    const v = viewStore({ t2: { open: 'show', collapsed: true } });
    v.set('t1', { docked: true, collapsed: true });
    assert.deepEqual(v.rails.t1, { open: 'show', collapsed: true, docked: true });
    assert.deepEqual(v.rails.t2, { open: 'show', collapsed: true });
  });

  function loader(posts, state) {
    const showState = { listSeq: 0, terminalId: 't1', posts: [], idx: 0, marked: {}, ...state };
    const load = appFunction('loadShowPosts', {
      showState,
      railOf: rail.newRail,
      apiPath: (s, ...v) => s.reduce((a, p, i) => a + p + (v[i] ?? ''), ''),
      getJson: async () => ({ sessionId: 's1', posts }),
    });
    return { load, showState };
  }

  const posts = [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }];

  it('opens the saved post when the list still holds it', async () => {
    const l = loader(posts);
    assert.equal(await l.load('t1', { shownId: 'p2' }), true);
    assert.equal(l.showState.idx, 1);
  });

  it('opens the newest post when the saved one is gone', async () => {
    const l = loader(posts);
    await l.load('t1', { shownId: 'p9' });
    assert.equal(l.showState.idx, 2);
  });

  it('keeps the card on screen on a reload of the same terminal', async () => {
    const l = loader(posts, { posts: [{ id: 'p1' }], idx: 0 });
    await l.load('t1');
    assert.equal(l.showState.idx, 0);
  });
});

describe('showClampSize', () => {
  const clamp = appFunction('showClampSize', {
    SHOW_INSET,
    SHOW_MIN_W: appConst('SHOW_MIN_W'),
    SHOW_MIN_H: appConst('SHOW_MIN_H'),
  });

  it('keeps at least 280 x 120', () => {
    assert.deepEqual({ ...clamp({ w: 100, h: 50 }, 1000, 800) }, { w: 280, h: 120 });
  });

  it('keeps the card inside the terminal', () => {
    assert.deepEqual({ ...clamp({ w: 5000, h: 5000 }, 1000, 800) }, { w: 1000 - 2 * SHOW_INSET, h: 800 - 2 * SHOW_INSET });
  });
});

describe('showSrcdoc', () => {
  const csp = appConst('SHOW_CSP');
  const srcdoc = appFunction('showSrcdoc', {
    SHOW_CSP: csp,
    SHOW_FRAME_BASE: 'body{base}',
    REVIEW_BRIDGE_TAG: '<script>review</script>',
    SCROLL_KEYS_TAG: '<script>scroll</script>',
    FRAME_SCROLLBAR_CSS: 'html{bar}',
    showTokenCss: () => '--color-bg:#111',
    withHeadFirst: appFunction('withHeadFirst'),
    showBridge: function showBridge() {},
  });
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${csp}">`;

  it('wraps a fragment with the CSP, the tokens and the base styles', () => {
    const doc = srcdoc('<p>hi</p>', 0, 1.2);
    assert.ok(doc.startsWith('<!doctype html><html><head><meta charset="utf-8">'));
    assert.ok(doc.indexOf(cspMeta) < doc.indexOf(':root{--color-bg:#111}'));
    assert.ok(doc.includes(':root{--color-bg:#111}body{base}html{bar}</style><script>scroll</script></head>'));
    assert.match(doc, /<body><p>hi<\/p><script>\(function showBridge\(\) \{\}\)\(0, 1\.2\);<\/script><script>review<\/script><\/body>/);
  });

  it('puts the CSP and base styles first in the head of a whole document, before its own', () => {
    const doc = srcdoc('<!DOCTYPE html><html lang="en"><head><style>body{own}</style></head><body>b</body></html>', 0);
    assert.ok(doc.startsWith(`<!DOCTYPE html><html lang="en"><head>${cspMeta}`));
    assert.ok(doc.indexOf('body{base}') < doc.indexOf('body{own}'));
    assert.ok(doc.endsWith('<script>review</script>'));
  });

  it('adds a head to a document that has none', () => {
    const doc = srcdoc('<html><body>b</body></html>', 0);
    assert.ok(doc.startsWith(`<html><head>${cspMeta}`));
  });

  it('passes the scroll to restore and the text zoom', () => {
    assert.ok(srcdoc('<p>x</p>', 97.4, 1.2).includes('(97, 1.2);'));
  });

  it('blocks script channels and remote sub-resources', () => {
    for (const d of ["default-src 'none'", "connect-src 'none'", "form-action 'none'", "frame-src 'none'", 'img-src data:']) {
      assert.ok(csp.includes(d), d);
    }
  });
});

describe('themedSrcdoc', () => {
  const themed = appFunction('themedSrcdoc', {
    showTokenCss: () => '--color-bg:#111',
    withHeadFirst: appFunction('withHeadFirst'),
    THEME_BRIDGE_TAG: '<script>theme</script>',
    REVIEW_BRIDGE_TAG: '<script>review</script>',
    SCROLL_KEYS_TAG: '<script>scroll</script>',
    FRAME_SCROLLBAR_CSS: 'html{bar}',
  });
  const style = '<style id="cck-tokens">:root{--color-bg:#111}html{bar}</style><script>scroll</script>';

  it('puts only the tokens first in the head, before the page styles', () => {
    const doc = themed('<!doctype html><html><head><meta charset="utf-8"><style>:root{--color-bg:#fff}</style></head><body>b</body></html>');
    assert.ok(doc.startsWith(`<!doctype html><html><head>${style}<meta charset="utf-8">`));
    assert.ok(!doc.includes('Content-Security-Policy'));
    assert.ok(doc.endsWith('<script>theme</script><script>review</script>'));
  });

  it('keeps the doctype first when the document has no html or head tag', () => {
    assert.ok(themed('<!doctype html><body>b</body>').startsWith(`<!doctype html><head>${style}</head><body>b`));
  });

  it('does not wrap a fragment, so its rendering mode stays', () => {
    assert.ok(themed('<p>x</p>').startsWith(`<head>${style}</head><p>x</p>`));
  });
});

describe('themeBridge', () => {
  it('rewrites the injected rule from a parent message only', () => {
    let onMessage;
    const props = {};
    const rule = { style: { setProperty: (k, v) => (props[k] = v) } };
    const parent = {};
    const bridge = appFunction('themeBridge', {
      parent,
      addEventListener: (_t, fn) => {
        onMessage = fn;
      },
      Object,
      document: { getElementById: (id) => (id === 'cck-tokens' ? { sheet: { cssRules: [rule] } } : null) },
    });
    bridge('cck-show:');
    onMessage({ source: {}, data: { type: 'cck-show:tokens', tokens: { '--color-bg': '#000' } } });
    assert.deepEqual(props, {});
    onMessage({ source: parent, data: { type: 'cck-show:tokens', tokens: { '--color-bg': '#000', '--color-text': '#fff' } } });
    assert.deepEqual(props, { '--color-bg': '#000', '--color-text': '#fff' });
  });

  it('runs as source text in the preview, so it closes over nothing', () => {
    const src = appFunction('themeBridge').toString();
    for (const name of ['showState', 'SHOW_MSG', 'showTokens']) assert.doesNotMatch(src, new RegExp(`\\b${name}\\b`), name);
  });
});

describe('showBridge', () => {
  it('runs as source text in the card, so it closes over nothing', () => {
    const src = appFunction('showBridge').toString();
    for (const name of ['showState', 'SHOW_MSG', 'escapeHtml', 'store']) assert.doesNotMatch(src, new RegExp(`\\b${name}\\b`), name);
  });
});

const press = (key, mods = {}) => ({ key, code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

describe('showCardKey', () => {
  const { comboOf } = require('./vendor/claude-hub-sdk.js');
  function setup(state = {}, dockExpanded = false) {
    const log = [];
    const showState = { idx: 0, posts: [{ id: 'p1', title: 'T' }], expanded: false, ...state };
    const key = appFunction('showCardKey', {
      ClaudeHub: { comboOf },
      showState,
      showExpanded: () => (showState.docked ? dockExpanded : showState.expanded),
      SHOW_KEY_COMMANDS: appConst('SHOW_KEY_COMMANDS'),
      matchKey: appFunction('matchKey'),
      focusShowBody: () => log.push('focus body'),
      showCommand: (cmd) => log.push(cmd),
      leavePanel: () => log.push('focus terminal'),
      confirmModal: () => new Promise(() => {}),
    });
    return { key, log };
  }

  it('toggles expand on Alt+Enter and keeps focus on the body', () => {
    const { key, log } = setup();
    assert.equal(key(press('Enter', { altKey: true })), true);
    assert.deepEqual(log, ['expand', 'focus body']);
  });

  it('goes back from expand on Esc, else collapses and focuses the terminal', () => {
    const expanded = setup({ expanded: true });
    expanded.key(press('Escape'));
    assert.deepEqual(expanded.log, ['expand', 'focus body']);
    const card = setup();
    card.key(press('Escape'));
    assert.deepEqual(card.log, ['collapse', 'focus terminal']);
  });

  it('closes on Alt+W and focuses the terminal', () => {
    const { key, log } = setup();
    assert.equal(key(press('w', { altKey: true, code: 'KeyW' })), true);
    assert.deepEqual(log, ['close', 'focus terminal']);
  });

  it('toggles the dock on Alt+Shift+Enter and keeps focus on the body', () => {
    const { key, log } = setup();
    assert.equal(key(press('Enter', { altKey: true, shiftKey: true })), true);
    assert.deepEqual(log, ['dock', 'focus body']);
  });

  it("docked, follows the dock's expand, not the card's", () => {
    const docked = setup({ docked: true, expanded: true });
    docked.key(press('Escape'));
    assert.deepEqual(docked.log, ['collapse', 'focus terminal']);
    assert.equal(docked.key(press('Enter', { altKey: true })), true);
    assert.deepEqual(docked.log, ['collapse', 'focus terminal', 'expand', 'focus body']);
    const wide = setup({ docked: true }, true);
    wide.key(press('Escape'));
    assert.deepEqual(wide.log, ['expand', 'focus body']);
  });

  it('pages with the plain arrows as with the brackets', () => {
    for (const [k, cmd] of [['ArrowLeft', 'prev'], ['[', 'prev'], ['ArrowRight', 'next'], [']', 'next']]) {
      const { key, log } = setup();
      assert.equal(key(press(k)), true, k);
      assert.deepEqual(log, [cmd, 'focus body'], k);
    }
  });

  it('leaves arrows with a modifier alone', () => {
    const { key, log } = setup();
    for (const mod of ['altKey', 'shiftKey', 'ctrlKey']) assert.equal(key(press('ArrowRight', { [mod]: true })), false, mod);
    assert.deepEqual(log, []);
  });

  it('leaves Enter, Ctrl+Enter and plain letters alone', () => {
    const { key, log } = setup();
    for (const e of [press('Enter'), press('Enter', { ctrlKey: true }), press('f')]) assert.equal(key(e), false);
    assert.deepEqual(log, []);
  });
});

const toggleShowFocus = () => {};
const toggleSidebarFocus = () => {};
const toggleMessagePanel = () => {};
const toggleLastMessage = () => {};
const stickied = [];
const swapToPreviousSession = () => {};
const nextNeedsYou = () => {};
const toggleInbox = () => {};
const shortcut = appFunction('terminalShortcut', {
  swapToPreviousSession,
  nextNeedsYou,
  toggleInbox,
  toggleShowFocus,
  toggleSidebarFocus,
  toggleMessagePanel,
  toggleLastMessage,
  toggleSessionSticky: (id) => stickied.push(id),
  currentSessionId: 's1',
  hubModDown: appFunction('hubModDown'),
  paneNumberOf: () => 0,
  bracketStep: () => 0,
  zoomDelta: () => undefined,
  matchKey: () => false,
});

describe('Ctrl+Alt+` focuses the show card', () => {
  const tick = (mods) => press('`', { code: 'Backquote', getModifierState: () => false, ...mods });

  it('maps Ctrl+Alt+` to the card and leaves Alt+` on the sidebar toggle', () => {
    assert.equal(shortcut(tick({ ctrlKey: true, altKey: true })), toggleShowFocus);
    assert.equal(shortcut(tick({ altKey: true })), toggleSidebarFocus);
  });

  it('leaves AltGr+` to the terminal', () => {
    assert.equal(shortcut(tick({ ctrlKey: true, altKey: true, getModifierState: (m) => m === 'AltGraph' })), null);
  });
});

describe('Ctrl+` with a dock item open', () => {
  const terminalKey = () => {};
  const leaveDockItem = () => {};
  const openTerminalManager = () => {};
  const map = ({ dock, terminal = true, ...mods }) =>
    appFunction('terminalShortcut', {
      terminalKey,
      leaveDockItem,
      openTerminalManager,
      hubModDown: () => false,
      paneNumberOf: () => 0,
      bracketStep: () => 0,
      zoomDelta: () => undefined,
      matchKey: () => false,
      focusArea: () => (dock ? 'panel' : 'content'),
      wantsTerminal: () => terminal,
      terminalInView: () => terminal,
    })(press('`', { code: 'Backquote', ctrlKey: true, getModifierState: () => false, ...mods }));

  it('goes to the terminal from the item, and runs the terminal key from anywhere else', () => {
    assert.equal(map({ dock: true }), leaveDockItem);
    assert.equal(map({ dock: false }), terminalKey);
    assert.equal(map({ dock: true, terminal: false }), leaveDockItem);
    assert.equal(map({ dock: true, shiftKey: true }), openTerminalManager);
  });

  function leave({ addon = null, docked = false, collapsed = false, expanded = false, terminal = true }) {
    const log = [];
    appFunction('leaveDockItem', {
      dockActivePane: () => addon,
      panelExpanded: () => expanded,
      showExpanded: () => expanded,
      showState: { docked, collapsed },
      setDockExpanded: (on) => log.push(`dock ${on}`),
      showCommand: (cmd) => log.push(cmd),
      wantsTerminal: () => terminal,
      terminalInView: () => terminal,
      focusTerminalPane: () => log.push('terminal'),
      dropPanelFocus: () => log.push('drop'),
      selectTerminal: () => log.push('open terminal'),
    })();
    return log;
  }

  it('takes an expanded item back to its size first, and leaves a collapsed card collapsed', () => {
    assert.deepEqual(leave({}), ['terminal']);
    assert.deepEqual(leave({ expanded: true }), ['expand', 'terminal']);
    assert.deepEqual(leave({ expanded: true, collapsed: true }), ['terminal']);
    assert.deepEqual(leave({ addon: {} }), ['terminal']);
    assert.deepEqual(leave({ addon: {}, expanded: true }), ['dock false', 'terminal']);
  });

  it('opens the terminal from another tab', () => {
    assert.deepEqual(leave({ addon: {}, terminal: false }), ['drop', 'open terminal']);
  });
});

describe('Ctrl+Alt+S and Ctrl+Alt+Shift+S', () => {
  const s = (mods) => press('s', { code: 'KeyS', getModifierState: () => false, ...mods });

  it('swaps to the previous session, and with Shift goes to the next one that needs the user', () => {
    assert.equal(shortcut(s({ ctrlKey: true, altKey: true })), swapToPreviousSession);
    assert.equal(shortcut(s({ ctrlKey: true, altKey: true, shiftKey: true })), nextNeedsYou);
  });

  it('leaves AltGr+Shift+S, which types Ś on Polish, to the terminal', () => {
    const altGr = { getModifierState: (m) => m === 'AltGraph' };
    assert.equal(shortcut(s({ ctrlKey: true, altKey: true, shiftKey: true, ...altGr })), null);
  });
});

describe('Ctrl+Alt+Shift+P', () => {
  const p = (mods) => press('p', { code: 'KeyP', getModifierState: () => false, ctrlKey: true, altKey: true, ...mods });

  it('opens the Inbox, and leaves Ctrl+Alt+P to the hub and AltGr to the terminal', () => {
    assert.equal(shortcut(p({ shiftKey: true })), toggleInbox);
    assert.equal(shortcut(p({})), null);
    assert.equal(shortcut(p({ shiftKey: true, getModifierState: (m) => m === 'AltGraph' })), null);
  });
});

describe('Ctrl+Shift+L and Ctrl+Shift+M from the terminal', () => {
  const key = (code, mods) => press(code.at(-1), { code, getModifierState: () => false, ...mods });

  it('maps them to the session log and the last message', () => {
    assert.equal(shortcut(key('KeyL', { ctrlKey: true, shiftKey: true })), toggleMessagePanel);
    assert.equal(shortcut(key('KeyM', { ctrlKey: true, shiftKey: true })), toggleLastMessage);
  });

  it('leaves Shift+L, Shift+M and Ctrl+L to the terminal', () => {
    assert.equal(shortcut(key('KeyL', { shiftKey: true })), null);
    assert.equal(shortcut(key('KeyM', { shiftKey: true })), null);
    assert.equal(shortcut(key('KeyL', { ctrlKey: true })), null);
  });
});

describe('Ctrl+Shift+. from the terminal', () => {
  const key = (mods) => press('>', { code: 'Period', getModifierState: () => false, ...mods });

  it('toggles sticky on the open session', () => {
    shortcut(key({ ctrlKey: true, shiftKey: true }))();
    assert.deepEqual(stickied, ['s1']);
  });

  it('leaves Shift+. and Ctrl+. to the terminal', () => {
    assert.equal(shortcut(key({ shiftKey: true })), null);
    assert.equal(shortcut(key({ ctrlKey: true })), null);
  });
});

describe('keepsArrow', () => {
  const keeps = appFunction('keepsArrow', { getComputedStyle: (el) => ({ overflowX: el.overflowX ?? 'visible' }) });
  const el = (tag, { widget = false, wide = false, overflowX, parent = null } = {}) => ({
    scrollWidth: wide ? 900 : 300,
    clientWidth: 300,
    overflowX,
    parentElement: parent,
    matches: (sel) => sel.split(', ').includes(tag),
    closest: () => (widget ? {} : null),
  });
  const arrow = (target, mods) => ({ ...press('ArrowRight', mods), target });
  const body = el('body', { wide: true, overflowX: 'auto' });

  it('keeps the arrow for a widget and for a block that scrolls sideways', () => {
    const pre = el('pre', { wide: true, overflowX: 'auto', parent: body });
    assert.equal(keeps(arrow(el('input', { widget: true, parent: body }))), true);
    assert.equal(keeps(arrow(pre)), true);
    assert.equal(keeps(arrow(el('a', { parent: pre }))), true);
  });

  it('gives it up on the page itself, on a block that fits, and with a modifier', () => {
    assert.equal(keeps(arrow(body)), false);
    assert.equal(keeps(arrow(el('pre', { overflowX: 'auto', parent: body }))), false);
    assert.equal(keeps(arrow(el('input', { widget: true, parent: body }), { ctrlKey: true, altKey: true })), false);
  });
});

describe('scrollKeys', () => {
  const { comboOf } = require('./vendor/claude-hub-sdk.js');
  function setup() {
    const scrolled = [];
    let onKey;
    class Target {}
    Target.prototype.addEventListener = function (type, fn) {
      if (type === 'keydown' && this === window) onKey ??= fn;
    };
    class Element extends Target {
      constructor(field = false) {
        super();
        this.field = field;
      }
      matches() {
        return this.field;
      }
      closest() {
        return this.field ? this : null;
      }
    }
    const window = new Target();
    const document = new Target();
    const page = { scrollHeight: 5000, clientHeight: 400, scrollBy: (o) => scrolled.push(o.top) };
    Object.assign(document, { body: new Element(), documentElement: new Element(), scrollingElement: page, currentScript: null });
    appFunction('scrollKeys', { window, document, Element, EventTarget: Target, getComputedStyle: () => ({ overflowY: 'visible' }) })(comboOf, 'input', appFunction('scrollStep'), appFunction('scrollBoxOf', { getComputedStyle: () => ({ overflowY: 'visible' }) }));
    const key = (k, over = {}) => {
      let prevented = false;
      onKey({ ...press(k), target: document.body, preventDefault: () => (prevented = true), ...over });
      return prevented;
    };
    return { scrolled, key, window, document, Element };
  }

  it('scrolls the page with j, k, d, u, g and G, on any keyboard layout', () => {
    const { scrolled, key } = setup();
    for (const k of ['j', 'k', 'd', 'u', 'g']) assert.equal(key(k), true);
    key('G', { shiftKey: true });
    key('о', { code: 'KeyJ' });
    assert.deepEqual(scrolled, [60, -60, 200, -200, -5000, 5000, 60]);
  });

  it('leaves other keys, modifiers, text fields and handled keys alone', () => {
    const { scrolled, key, Element } = setup();
    assert.equal(key('m'), false);
    assert.equal(key('d', { ctrlKey: true }), false);
    assert.equal(key('j', { target: new Element(true) }), false);
    key('j', { defaultPrevented: true });
    assert.deepEqual(scrolled, []);
  });

  it('is off in a page with its own key listener, not for one on a text field or from the board', () => {
    const { scrolled, key, document, Element } = setup();
    new Element(true).addEventListener('keydown', () => {});
    document.currentScript = { hasAttribute: (n) => n === 'data-cck' };
    document.addEventListener('keydown', () => {});
    document.currentScript = null;
    key('j');
    assert.equal(scrolled.length, 1);
    document.addEventListener('keyup', () => {});
    assert.equal(key('j'), false);
    assert.equal(scrolled.length, 1);
  });

  it('is off in a page that sets onkeydown', () => {
    const { key, document } = setup();
    document.onkeydown = () => {};
    assert.equal(key('j'), false);
  });

  it('uses no key the board claims', () => {
    const claims = [...appConst('PANE_CLAIMS'), ...appConst('SHOW_CLAIMS')].map((c) => comboOf({ ...press(c.key), ...c }));
    const codes = [...appConst('PANE_CLAIMS'), ...appConst('SHOW_CLAIMS')].filter((c) => !c.ctrlKey && !c.altKey && !c.metaKey);
    for (const k of ['j', 'k', 'd', 'u', 'g', 'shift+g']) assert.ok(!claims.includes(k), k);
    for (const c of codes) assert.doesNotMatch(c.code, /^Key[JKDUG]$/);
  });
});

describe('SHOW_CLAIMS', () => {
  it('claims only the plain Left and Right arrows', () => {
    const arrows = appConst('SHOW_CLAIMS').filter((c) => /^Arrow/.test(c.key));
    assert.deepEqual(JSON.parse(JSON.stringify(arrows)), [{ key: 'ArrowLeft', code: '' }, { key: 'ArrowRight', code: '' }]);
  });

  it('claims Alt+Enter and Esc from the card frame, not Ctrl+Enter', () => {
    const claims = [...appConst('PANE_CLAIMS'), ...appConst('SHOW_CLAIMS')];
    assert.ok(claims.some((c) => c.altKey && c.key === 'Enter' && !c.ctrlKey));
    assert.ok(claims.some((c) => c.key === 'Escape' && !c.altKey && !c.ctrlKey));
    assert.ok(!claims.some((c) => c.ctrlKey && c.key === 'Enter'));
  });
});

describe('PANE_CLAIMS', () => {
  it('claims Ctrl+Alt+1 to 9 by code, so an HTML pane hands the tab keys back', () => {
    const digits = appConst('PANE_CLAIMS').filter((c) => c.ctrlKey && c.altKey && /^Digit/.test(c.code));
    assert.deepEqual(
      [...digits.map((c) => c.code)].sort(),
      [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `Digit${n}`),
    );
  });
});

// The gates of the dataviz skill's validate_palette.js, run against every cck theme's surface.
describe('show chart palette', () => {
  const palette = appConst('SHOW_PALETTE');
  const series = { light: palette.light.series, dark: palette.dark.series };
  const ramp = { light: palette.light.ramp, dark: palette.dark.ramp };
  const themes = JSON.parse(readFileSync(path.join(__dirname, '..', 'website', 'src', 'kit', 'themes.json'), 'utf8'));
  const surfaces = {
    light: themes.map((t) => [t.id, t.light.surface]),
    dark: themes.map((t) => [t.id, t.dark.surface]),
  };

  const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const rgb = (h) => [1, 3, 5].map((i) => lin(Number.parseInt(h.slice(i, i + 2), 16) / 255));
  const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const contrast = (a, b) => {
    const [hi, lo] = [lum(rgb(a)), lum(rgb(b))].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const oklab = ([r, g, b]) => {
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  // Machado, Oliveira and Fernandes (2009) at severity 1.0, the model the dataviz thresholds assume.
  const CVD = [
    [
      [0.152286, 1.052583, -0.204868],
      [0.114503, 0.786281, 0.099216],
      [-0.003882, -0.048116, 1.051998],
    ],
    [
      [0.367322, 0.860646, -0.227968],
      [0.280085, 0.672501, 0.047413],
      [-0.01182, 0.04294, 0.968881],
    ],
  ];
  const simulate = (c, m) => m.map((row) => Math.min(1, Math.max(0, row[0] * c[0] + row[1] * c[1] + row[2] * c[2])));
  const deltaE = (a, b) => 100 * Math.hypot(...a.map((v, i) => v - b[i]));
  const BAND = { light: [0.43, 0.77], dark: [0.48, 0.67] };

  it('reads the color themes', () => {
    assert.ok(themes.length > 0);
  });

  for (const mode of ['light', 'dark']) {
    it(`${mode}: 8 series colors clear 3:1 on every theme surface`, () => {
      assert.equal(series[mode].length, 8);
      for (const c of series[mode]) {
        for (const [theme, s] of surfaces[mode]) assert.ok(contrast(c, s) >= 3, `${c} on ${theme}: ${contrast(c, s).toFixed(2)}`);
      }
    });

    it(`${mode}: series sit in the lightness band and read as color`, () => {
      for (const c of series[mode]) {
        const [L, a, b] = oklab(rgb(c));
        assert.ok(L >= BAND[mode][0] && L <= BAND[mode][1], `${c} L ${L.toFixed(3)}`);
        assert.ok(Math.hypot(a, b) >= 0.1, `${c} chroma`);
      }
    });

    it(`${mode}: neighbors stay apart, with and without color blindness`, () => {
      for (let i = 0; i < series[mode].length - 1; i++) {
        const p = rgb(series[mode][i]);
        const q = rgb(series[mode][i + 1]);
        assert.ok(deltaE(oklab(p), oklab(q)) >= 15, `slots ${i + 1}-${i + 2}`);
        const cvd = Math.min(...CVD.map((m) => deltaE(oklab(simulate(p, m)), oklab(simulate(q, m)))));
        assert.ok(cvd >= 8, `slots ${i + 1}-${i + 2} CVD ${cvd.toFixed(1)}`);
      }
    });

    it(`${mode}: the ramp steps away from the surface and its first step clears 2:1`, () => {
      const L = ramp[mode].map((c) => oklab(rgb(c))[0]);
      const sign = mode === 'light' ? -1 : 1;
      for (let i = 0; i < L.length - 1; i++) assert.ok(sign * (L[i + 1] - L[i]) >= 0.06, `steps ${i + 1}-${i + 2}`);
      for (const [theme, s] of surfaces[mode]) assert.ok(contrast(ramp[mode][0], s) >= 2, theme);
    });
  }
});

describe('card and addon commands on the page', () => {
  const POSTS = [{ id: 'p1' }, { id: 'p2' }];
  const FNS = ['saveRail', 'setShowView', 'saveShowView', 'loadShowPosts', 'onShowPosted', 'postOpensCard', 'rememberShowPost', 'markShowPost', 'showCardInView', 'resetShowPosts', 'openShowCard', 'handleDockView', 'drawDockView', 'moveDockFocus', 'railOwner', 'railOnScreen'];

  function page({ live = true, view = { collapsed: true }, addon, focused = false, posts = POSTS, loading = false } = {}) {
    const lists = [];
    const ctx = {
      ...rail, RAILS_KEY: 'r', log: [], renders: 0, lists,
      store: { writeJson() {} },
      rails: { t1: { open: addon ?? 'show', ...view } },
      terminalIds: new Map([['p', 't1']]),
      runningTerminals: new Set(),
      showState: { terminalId: live ? 't1' : 't2', sessionId: 's', posts: loading ? [] : [...posts], idx: 0, collapsed: false, docked: false, expanded: false, ...(live && view), loading, listSeq: loading ? 1 : 0, listDone: 0, marked: {}, rendered: null },
      apiPath: () => '',
      getJson: () => new Promise((resolve) => lists.push((p) => resolve({ sessionId: 's', posts: p }))),
      isOnScreen: () => true,
      wantsTerminal: () => true,
      terminalInView: () => true,
      closeSidePanels: () => false,
      dockOnScreen: () => rail.shownItem(ctx.rails.t1, rail.railItems(['a1'], ctx.showState.posts.length > 0)),
      dockItemHasFocus: () => focused,
      railPeek: null,
      railPeekCard: null,
      endRailPeek() {},
      dropRailPeek() {},
      renderShow: () => {
        ctx.renders++;
        ctx.saveShowView();
        const p = ctx.showState.posts[ctx.showState.idx];
        ctx.showState.rendered = p && ctx.rails.t1.open === 'show' ? { id: p.id } : null;
      },
      leavePanel: () => ctx.log.push('terminal'),
      focusShowBody: () => ctx.log.push('card'),
    };
    vm.createContext(ctx);
    vm.runInContext(['railOf', 'cardChosen', 'cardOpen', 'cardPlaced'].map(constSource).join('\n'), ctx);
    for (const f of FNS) vm.runInContext(fnSource(f), ctx);
    if (live && !loading) ctx.renderShow();
    ctx.renders = 0;
    ctx.run = (item, action, target, place) => JSON.parse(JSON.stringify(ctx.handleDockView({ terminalId: 't1', item, action, target, place })));
    ctx.flags = () => ['collapsed', 'docked'].filter((f) => ctx.showState[f]);
    ctx.open = () => ctx.rails.t1.open;
    ctx.card = () => ctx.showState.posts[ctx.showState.idx]?.id;
    ctx.saved = () => ({ ...ctx.rails.t1 });
    ctx.answer = async (p) => {
      lists.shift()(p);
      await new Promise((r) => setImmediate(r));
    };
    return ctx;
  }

  it('docks, floats and closes, and a repeat changes nothing', () => {
    const p = page();
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(p.run('card', 'show', 'p2', 'dock'), { onScreen: true, shown: true, post: 'p2', docked: true });
      assert.deepEqual([p.flags(), p.card()], [['docked'], 'p2']);
    }
    p.run('card', 'show');
    assert.deepEqual([p.flags(), p.card()], [['docked'], 'p2']);
    for (let i = 0; i < 2; i++) assert.deepEqual([p.run('card', 'show', undefined, 'float').docked, p.flags()], [false, []]);
    for (let i = 0; i < 2; i++) assert.deepEqual([p.run('card', 'hide').shown, p.open()], [true, null]);
    assert.equal(p.renders, 7);
    assert.equal(p.lists.length, 0);
  });

  it('only saves for a terminal that is not on screen', () => {
    const p = page({ live: false, view: { open: null, docked: true, post: 'p1' } });
    assert.deepEqual(p.run('card', 'show', 'p2'), { onScreen: true, shown: false, post: 'p2', docked: true });
    assert.deepEqual([p.saved(), p.renders], [{ open: 'show', docked: true, post: 'p2' }, 0]);
    p.run('addon', 'show', 'a1');
    assert.deepEqual(p.saved(), { open: 'a1', docked: true, post: 'p2' });
    p.run('addon', 'hide');
    assert.deepEqual([p.saved(), p.renders], [{ open: null, docked: true, post: 'p2' }, 0]);
  });

  it('sets the add-on of a session with no terminal, and of its terminal when that runs by now', () => {
    const p = page({ live: false });
    const show = (sessionId) => p.handleDockView({ sessionId, item: 'addon', action: 'show', target: 'a1' }).shown;
    assert.equal(show('other'), false);
    assert.equal(p.rails['s:other'].open, 'a1');
    assert.equal(show('p'), false);
    assert.equal(p.open(), 'a1');
    p.showState.terminalId = null;
    p.showState.pty = 'other';
    assert.equal(show('other'), true);
    assert.equal(p.renders, 1);
    p.handleDockView({ sessionId: 'other', item: 'addon', action: 'hide' });
    assert.equal(p.rails['s:other'].open, null);
  });

  it('asks once more for a card that its list lacks, with one redraw', async () => {
    const p = page({ view: {} });
    p.run('card', 'show', 'p3', 'dock');
    assert.deepEqual([p.renders, p.saved()], [0, { open: 'show', docked: true, post: 'p3' }]);
    await p.answer([...POSTS, { id: 'p3' }]);
    assert.deepEqual([p.card(), p.flags(), p.renders], ['p3', ['docked'], 1]);
  });

  it('ends on the wanted card when the first list is still on its way', async () => {
    const p = page({ loading: true });
    p.run('card', 'show', 'p1', 'dock');
    assert.deepEqual([p.showState.loading, p.flags()], [true, ['docked']]);
    await p.answer(POSTS);
    assert.deepEqual([p.card(), p.flags(), p.showState.loading], ['p1', ['docked'], false]);
  });

  it('is not undone by a post whose list comes later', async () => {
    const p = page({ view: {} });
    const posted = p.onShowPosted({ terminalId: 't1', sessionId: 's', id: 'p3' });
    p.run('card', 'hide');
    await p.answer([...POSTS, { id: 'p3' }]);
    await p.answer([...POSTS, { id: 'p3' }]);
    await posted;
    assert.deepEqual([p.open(), p.showState.posts.length], [null, 3]);
  });

  it('is not undone by a new card that was about to open', async () => {
    const p = page();
    const list = [...POSTS, { id: 'p3' }];
    const post = (replaced) => p.onShowPosted({ terminalId: 't1', sessionId: 's', id: 'p3', replaced, count: 3 });
    const posted = post(false);
    p.run('card', 'hide');
    await p.answer(list);
    await p.answer(list);
    await posted;
    const saved = post(true);
    await p.answer(list);
    await saved;
    assert.equal(p.open(), null);
  });

  it('puts an add-on over a docked card, and closes it as the rail does', () => {
    const p = page({ view: { docked: true } });
    for (let i = 0; i < 2; i++) p.run('addon', 'show', 'a1');
    assert.deepEqual([p.open(), p.flags()], ['a1', ['docked']]);
    p.run('addon', 'hide');
    assert.deepEqual([p.open(), p.flags()], [null, ['docked']]);
    p.run('addon', 'show', 'a1');
    p.run('card', 'hide');
    assert.equal(p.open(), 'a1');
    p.run('card', 'show');
    p.run('addon', 'hide');
    assert.deepEqual([p.open(), p.flags()], ['show', ['docked']]);
  });

  it('gives the focus to the terminal when what had it goes, and else leaves it', () => {
    const p = page({ view: {}, focused: true });
    p.run('card', 'show', 'p1', 'dock');
    assert.deepEqual(p.log, []);
    p.run('card', 'show', 'p2');
    assert.deepEqual(p.log, ['card']);
    p.run('card', 'hide');
    assert.deepEqual(p.log, ['card', 'terminal']);
    const idle = page({ view: {} });
    idle.run('card', 'show', 'p2', 'dock');
    idle.run('card', 'hide');
    assert.deepEqual(idle.log, []);
  });
});
