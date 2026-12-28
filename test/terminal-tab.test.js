const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { terminalTabEnabled } = require('../lib/terminal-tab');
const { scratchConfigDir, startServer } = require('./helpers/server');

const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];
const line = (name) => new RegExp(`^const ${name} = .*;$`, 'm').exec(src)[0];

describe('terminal style config', () => {
  it('is Quake only with an explicit false', () => {
    assert.equal(terminalTabEnabled({ terminalTab: { enabled: false } }), false);
    for (const cfg of [null, [], {}, { terminalTab: null }, { terminalTab: { enabled: 'false' } }, { terminalTab: { enabled: true } }]) assert.equal(terminalTabEnabled(cfg), true);
  });

  it('is the tab at first, is saved per config dir, and keeps the top bar', async (t) => {
    const dirs = [scratchConfigDir(), scratchConfigDir()];
    const [a, b] = await Promise.all(dirs.map((d) => startServer(t, d)));
    const get = async (base) => (await fetch(`${base}/api/config/terminal-tab`)).json();
    const post = (base, route, body) =>
      fetch(`${base}/api/config/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

    assert.deepEqual(await get(a), { value: 'tab' });
    assert.deepEqual(await (await post(a, 'terminal-tab', { value: 'quake' })).json(), { enabled: false });
    assert.deepEqual(await get(a), { value: 'quake' });
    assert.deepEqual(await get(b), { value: 'tab' });
    assert.equal((await post(a, 'top-bar', { hidden: true })).status, 200);
    assert.deepEqual(await (await post(a, 'terminal-tab', { value: 'tab' })).json(), { enabled: true });
    assert.deepEqual(await get(a), { value: 'tab' });
    const cfg = await (await fetch(`${a}/api/config`)).json();
    assert.deepEqual([cfg.terminalTab, cfg.topBar], [{ enabled: true }, { hidden: true }]);
    for (const bad of [{ value: true }, { value: 'constructor' }, {}]) assert.equal((await post(a, 'terminal-tab', bad)).status, 400);
    assert.deepEqual(await get(a), { value: 'tab' });
  });
});

const CONSTS = ['splitSideOf', 'otherSide', 'pairOf', 'withoutTabs', 'isFixedTab', 'focusedTabOf', 'lastPaneId', 'terminalSelected', 'terminalCovers', 'isIdleTerminal', 'paneStripItems', 'isOpenItem', 'openStripItems', 'unsplitTab'];
const FNS = ['paneTabIds', 'getPanePairs', 'getPaneGroups', 'groupOfTabs', 'paneStripStops', 'getActivePaneId', 'activeTabId', 'setActiveTab', 'dropTerminalPair', 'dropTerminalPairs', 'setActivePaneId', 'getPaneSplit', 'shownPaneSplit', 'notePairFocus', 'freePaneTabs', 'neighborPair', 'togglePaneSplit', 'unpairPanes', 'focusPaneSide', 'dropPaneOnSide', 'pairBeside', 'placeTab', 'noteTabShown', 'leaveTab', 'handlePaneShowEvent', 'revealPane', 'updatePaneGroup', 'togglePaneGroup', 'insertNear', 'selectTab', 'selectStripItem', 'selectTerminal', 'hideTerminal', 'toggleTerminal', 'tabBeforeTerminal', 'cyclePaneStrip', 'selectPaneByNumber', 'paneStop', 'paneNumberOf', 'hubModDown', 'terminalShortcut', 'movedItems', 'wantsTerminal', 'wantsTerminalFor'];

function board({ tab = true, panes = ['p1', 'p2'], place = 0, running = true, available = true, mode = false, active, pairs = [], groups = [], forwards = false } = {}) {
  const modes = new Set(mode ? ['s'] : []);
  const log = [];
  const ctx = {
    tabHistory: new Map(), log, modes, tab, viewMode: 'session', currentSessionId: 's', panes,
    panePairs: { s: pairs }, paneGroups: { s: groups }, paneActive: active ? { s: active } : {}, PANE_GROUP_COLORS: ['blue'],
    terminalTabPlace: place, termState: {}, paneStopCount: 9,
    runningTerminals: new Set(running ? ['s'] : []),
    hub: { forwards: () => forwards },
    hasTerminalTab: () => ctx.tab && available,
    terminalAvailable: () => available,
    terminalModes: () => modes,
    setTerminalMode: (sid, on) => (on ? modes.add(sid) : modes.delete(sid)),
    paneLayout: () => ({ panes: ctx.panes.map((id) => ({ id })) }),
    paneSessionId: () => 's',
    savePaneState: (_k, map, sid, value) => {
      const { [sid]: _, ...rest } = map;
      return value == null ? rest : { ...rest, [sid]: value };
    },
    setPanePairs: (sid, p) => {
      ctx.panePairs = { ...ctx.panePairs, [sid]: p };
    },
    setPaneGroups: (sid, g) => {
      ctx.paneGroups = { [sid]: g };
    },
    noteGroupFocus() {}, splitPaneFrameFocused: () => false, syncTabs() {}, syncPanes() {}, syncTerminal() {}, closePanePop() {},
    focusActivePane: () => log.push('focus pane'),
    focusTerminalPane: () => log.push('focus terminal'),
    terminalPaneFocused: () => modes.has('s'), zoomDelta: () => undefined, matchKey: () => false, inPageField: () => false, isAnyModalOpen: () => false,
    PANE_ACTIVE_KEY: '', PANE_PAIRS_KEY: '',
  };
  vm.createContext(ctx);
  vm.runInContext([...CONSTS.map(line), ...FNS.map(fn), `Object.assign(this, { ${CONSTS.join(', ')} });`].join('\n'), ctx);
  const plain = (v) => JSON.parse(JSON.stringify(v ?? null));
  ctx.now = () => {
    const split = ctx.shownPaneSplit();
    return plain({ tab: ctx.activeTabId('s'), shown: split ? [split.l, split.r] : [ctx.terminalCovers() ? 'terminal' : ctx.getActivePaneId('s')] });
  };
  ctx.items = () => plain(ctx.paneStripItems('s').map((it) => it.ids.join('|')));
  return ctx;
}
const digit = (n) => ({ ctrlKey: true, altKey: true, key: String(n), code: `Digit${n}`, target: null });
const TB = { l: 'terminal', r: 'board', f: 'l' };

describe('the place of the Terminal tab', () => {
  it('is first, then where the user put it, and last when there are fewer tabs', () => {
    assert.deepEqual(board().items(), ['terminal', 'board', 'p1', 'p2']);
    assert.deepEqual(board({ place: 2 }).items(), ['board', 'p1', 'terminal', 'p2']);
    assert.deepEqual(board({ place: 7 }).items(), ['board', 'p1', 'p2', 'terminal']);
    assert.deepEqual(board({ tab: false, place: 2 }).items(), ['board', 'p1', 'p2']);
    assert.deepEqual(board({ available: false }).items(), ['board', 'p1', 'p2']);
  });

  it('moves to either side of the board, and no pane goes before the board', () => {
    const b = board();
    const items = b.paneStripItems('s');
    const [terminal, home, p1] = items;
    const ids = (order) => order && Array.from(order, (it) => it.ids[0]);
    assert.deepEqual(ids(b.movedItems(items, terminal, home, true)), ['board', 'terminal', 'p1', 'p2']);
    assert.deepEqual(ids(b.movedItems(items, home, terminal, false)), ['board', 'terminal', 'p1', 'p2']);
    assert.equal(b.movedItems(items, p1, home, false), null);
  });
});

describe('closing the selected tab', () => {
  const visit = (b, ...ids) => ids.forEach((id) => {
    b.setActiveTab('s', id);
    b.noteTabShown('s');
  });

  it('goes back through the tabs that were on screen', () => {
    const b = board({ panes: ['p1', 'p2', 'p3'] });
    visit(b, 'p3', 'terminal', 'p1', 'p2');
    for (const [id, next] of [['p2', 'p1'], ['p1', 'terminal']]) {
      b.leaveTab('s', id);
      b.panes = b.panes.filter((p) => p !== id);
      assert.equal(b.now().tab, next);
    }
    assert.equal(b.getActivePaneId('s'), 'p3');
  });

  it('skips a closed tab and a terminal that does not run', () => {
    const b = board({ panes: ['p1', 'p2', 'p3'] });
    visit(b, 'p1', 'p3', 'terminal', 'p2');
    b.runningTerminals.clear();
    b.panes = ['p1', 'p2'];
    b.leaveTab('s', 'p2');
    assert.deepEqual(b.now(), { tab: 'p1', shown: ['p1'] });
  });

  it('brings back the split the last tab is in', () => {
    const b = board({ pairs: [{ l: 'terminal', r: 'p1', f: 'l' }] });
    visit(b, 'p1', 'p2');
    b.leaveTab('s', 'p2');
    assert.deepEqual(b.now(), { tab: 'p1', shown: ['terminal', 'p1'] });
  });

  it('goes back to the terminal in Quake style, and leaves a terminal on screen there', () => {
    const b = board({ tab: false, mode: true });
    b.noteTabShown('s');
    b.modes.clear();
    visit(b, 'p1');
    b.leaveTab('s', 'p1');
    assert.equal(b.terminalCovers(), true);
    b.leaveTab('s', 'board');
    assert.equal(b.terminalCovers(), true);
  });

  it('goes to the neighbor when no other tab was on screen', () => {
    const b = board({ active: 'p1' });
    b.leaveTab('s', 'p1');
    assert.equal(b.now().tab, 'p2');
  });
});

describe('tab numbers', () => {
  it('follow the order of the row, from the terminal too', () => {
    const b = board();
    for (const [n, tab] of [[1, 'terminal'], [2, 'board'], [3, 'p1'], [1, 'terminal'], [4, 'p2']]) {
      assert.equal(b.selectPaneByNumber(n), true);
      assert.deepEqual(b.now(), { tab, shown: [tab] });
    }
    assert.equal(b.selectPaneByNumber(5), false);
  });

  it('in Quake style go to the board and the panes, and hide the terminal', () => {
    const b = board({ tab: false, mode: true });
    b.selectPaneByNumber(2);
    assert.deepEqual([b.now(), b.wantsTerminal()], [{ tab: 'p1', shown: ['p1'] }, false]);
  });

  it('are claimed from the terminal only when they have a tab', () => {
    const claimed = (opts) => {
      const b = board(opts);
      b.paneStopCount = b.paneStripStops('s').length;
      return [0, 1, 2, 3, 4, 9].filter((n) => b.terminalShortcut(digit(n), true));
    };
    assert.deepEqual(claimed({ mode: true, panes: ['p1'] }), [1, 2, 3]);
    assert.deepEqual(claimed({ mode: true, panes: ['p1'], tab: false }), [1, 2]);
    assert.deepEqual(claimed({ mode: true, forwards: true }), []);
  });
});

describe('a split with the terminal', () => {
  it('opens from either side, and ends on the selected one', () => {
    const b = board({ mode: true });
    b.togglePaneSplit();
    assert.deepEqual([b.now(), b.wantsTerminal()], [{ tab: 'terminal', shown: ['terminal', 'board'] }, true]);
    b.toggleTerminal();
    assert.deepEqual(b.now(), { tab: 'board', shown: ['terminal', 'board'] });
    b.togglePaneSplit();
    assert.deepEqual([b.now(), b.wantsTerminal()], [{ tab: 'board', shown: ['board'] }, false]);
  });

  it('opens by a drop of a tab on a side', () => {
    const b = board({ active: 'p1' });
    b.dropPaneOnSide('terminal', 'r');
    assert.deepEqual(b.now(), { tab: 'terminal', shown: ['p1', 'terminal'] });
    b.dropPaneOnSide('p2', 'l');
    assert.deepEqual(b.now(), { tab: 'p2', shown: ['p2', 'terminal'] });
  });

  it('opens with a pane an agent puts beside the terminal, which stays selected', () => {
    const b = board({ mode: true });
    b.handlePaneShowEvent({ sessionId: 's', paneId: 'p1', beside: 'terminal' });
    assert.deepEqual([b.now(), b.wantsTerminal()], [{ tab: 'terminal', shown: ['terminal', 'p1'] }, true]);
    b.handlePaneShowEvent({ sessionId: 's', paneId: 'p2', beside: 'terminal' });
    assert.deepEqual(b.now(), { tab: 'terminal', shown: ['terminal', 'p2'] });
  });

  it('goes from the terminal back to the tab the user came from, not to the other side', () => {
    const b = board({ active: 'p2', pairs: [{ l: 'terminal', r: 'p1', f: 'l' }] });
    b.toggleTerminal();
    assert.deepEqual(b.now(), { tab: 'terminal', shown: ['terminal', 'p1'] });
    b.toggleTerminal();
    assert.deepEqual([b.now(), b.wantsTerminal()], [{ tab: 'p2', shown: ['p2'] }, false]);
    b.selectTab('p1');
    b.toggleTerminal();
    b.toggleTerminal();
    assert.deepEqual(b.now(), { tab: 'p1', shown: ['terminal', 'p1'] });
  });

  it('goes from the terminal to a pane that an agent has put beside it', () => {
    const b = board({ mode: true, active: 'p2' });
    b.handlePaneShowEvent({ sessionId: 's', paneId: 'p1', beside: 'terminal' });
    b.toggleTerminal();
    assert.deepEqual(b.now(), { tab: 'p1', shown: ['terminal', 'p1'] });
  });

  it('goes to the other side when the tab the user came from is closed', () => {
    const b = board({ mode: true, active: 'p2', pairs: [{ l: 'terminal', r: 'p1', f: 'l' }] });
    b.panes = ['p1'];
    b.toggleTerminal();
    assert.deepEqual(b.now(), { tab: 'p1', shown: ['terminal', 'p1'] });
  });

  it('moves a pane out of the terminal split, to another split or alone', () => {
    const b = board({ mode: true, pairs: [{ l: 'terminal', r: 'p1', f: 'l' }] });
    b.handlePaneShowEvent({ sessionId: 's', paneId: 'p1', beside: 'p2' });
    assert.deepEqual([b.now(), b.wantsTerminal()], [{ tab: 'p1', shown: ['p2', 'p1'] }, false]);
    b.handlePaneShowEvent({ sessionId: 's', paneId: 'p1', alone: true });
    assert.deepEqual([b.now(), b.items()], [{ tab: 'p1', shown: ['p1'] }, ['terminal', 'board', 'p1', 'p2']]);
  });

  it('starts no terminal for a pane beside one that does not run', () => {
    const b = board({ running: false });
    b.handlePaneShowEvent({ sessionId: 's', paneId: 'p1', beside: 'terminal' });
    assert.deepEqual([b.now(), b.wantsTerminal()], [{ tab: 'p1', shown: ['p1'] }, false]);
  });

  it('in Quake style shows the pane alone beside the terminal, and splits it with a pane', () => {
    const b = board({ tab: false, mode: true });
    b.handlePaneShowEvent({ sessionId: 's', paneId: 'p1', beside: 'terminal' });
    assert.deepEqual([b.now(), b.wantsTerminal()], [{ tab: 'p1', shown: ['p1'] }, false]);
    b.modes.add('s');
    b.handlePaneShowEvent({ sessionId: 's', paneId: 'p1', beside: 'p2' });
    assert.deepEqual([b.now(), b.wantsTerminal()], [{ tab: 'p1', shown: ['p2', 'p1'] }, false]);
  });

  it('shows another tab alone, and comes back with one of its own', () => {
    const b = board({ mode: true, pairs: [{ ...TB }] });
    assert.deepEqual(b.items(), ['terminal|board', 'p1', 'p2']);
    b.selectTab('p1');
    assert.deepEqual([b.now(), b.wantsTerminal()], [{ tab: 'p1', shown: ['p1'] }, false]);
    b.selectTab('board');
    assert.deepEqual([b.now(), b.wantsTerminal()], [{ tab: 'board', shown: ['terminal', 'board'] }, true]);
  });

  it('with no running terminal, its other side shows alone and starts nothing', () => {
    const b = board({ running: false, active: 'p1', pairs: [{ ...TB }] });
    b.selectPaneByNumber(1);
    assert.deepEqual([b.now(), b.wantsTerminal(), b.items()], [{ tab: 'board', shown: ['board'] }, false, ['terminal', 'board', 'p1', 'p2']]);
  });

  it('keeps the other side when the terminal ends', () => {
    const b = board({ mode: true, pairs: [{ l: 'p2', r: 'terminal', f: 'r' }] });
    b.dropTerminalPair('s');
    b.modes.clear();
    assert.deepEqual(b.now(), { tab: 'p2', shown: ['p2'] });
  });

  it('ends in Quake style, on the side that was selected', () => {
    for (const f of ['l', 'r']) {
      const b = board({ mode: true, pairs: [{ ...TB, f }] });
      b.dropTerminalPairs();
      b.tab = false;
      assert.deepEqual([b.wantsTerminal(), b.items()], [f === 'l', ['board', 'p1', 'p2']]);
    }
  });

  it('is left out while no terminal is available', () => {
    const b = board({ available: false, mode: true, pairs: [{ ...TB }] });
    assert.deepEqual([b.now(), b.items()], [{ tab: 'board', shown: ['board'] }, ['board', 'p1', 'p2']]);
  });
});

describe('collapsing a group that holds the selected tab', () => {
  for (const pair of [TB, { l: 'board', r: 'terminal', f: 'l' }]) {
    for (const running of [true, false]) {
      it(`goes to the split ${pair.l}|${pair.r}, ${running ? 'running' : 'with no running terminal'}`, () => {
        const b = board({ running, panes: ['p1'], active: 'p1', pairs: [{ ...pair }], groups: [{ id: 'g', name: 'g', ids: ['p1'] }] });
        b.togglePaneGroup('g');
        assert.deepEqual(b.now().shown, running ? [pair.l, pair.r] : ['board']);
      });
    }
  }
});

describe('[ and ]', () => {
  it('stop at a running terminal, and pass one that does not run', () => {
    const walk = (b) => [1, 1, 1].map(() => (b.cyclePaneStrip(1), b.now().tab));
    assert.deepEqual(walk(board({ panes: ['p1'] })), ['p1', 'terminal', 'board']);
    assert.deepEqual(walk(board({ panes: ['p1'], running: false })), ['p1', 'board', 'p1']);
  });
});

describe('the strip', () => {
  function strip(opts) {
    const b = board(opts);
    Object.assign(b, {
      panePin: {}, paneTabs: { querySelector: () => null }, paneDragId: null, stripRename: null, paneTabsHtml: '',
      pushTerminalClaims() {}, paneTitle: (p) => p.id, escapeHtml: String, PANE_ICONS: { shell: '', board: '' }, currentTasks: [], updateScrollFades() {},
    });
    vm.runInContext([line('PANE_SEP'), fn('renderPaneTabs')].join('\n'), b);
    b.renderPaneTabs('s', b.paneLayout());
    const html = b.panePin.innerHTML;
    return { html, tabs: [...html.matchAll(/class="(pane-tab[^"]*)"[^>]*data-pane="([^"]*)"/g)].map((m) => [m[2], m[1].replace(/\s+/g, ' ').trim()]) };
  }

  it('marks only the terminal while it covers the view', () => {
    const { tabs, html } = strip({ panes: [], mode: true });
    assert.deepEqual(tabs.map((t) => t[0]), ['terminal', 'board']);
    assert.match(tabs[0][1], /\bon\b/);
    assert.doesNotMatch(tabs[1][1], /\b(on|shown)\b/);
    assert.equal(html.split('class="pane-sep"').length - 1, 1);
  });

  it('dims the tab when no terminal runs', () => {
    const { tabs, html } = strip({ panes: [], running: false });
    assert.match(tabs[0][1], /\bidle\b/);
    assert.match(html, /title="Resume in terminal"/);
  });

  it('has no Terminal tab in Quake style', () => {
    assert.doesNotMatch(strip({ panes: [], tab: false }).html, /data-pane="terminal"|pane-sep/);
  });
});
