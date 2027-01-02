const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { terminalTabEnabled } = require('../lib/terminal-tab');
const { changeRow, defaultTabs } = require('../public/tab-order');
const { scratchConfigDir, startServer } = require('./helpers/server');

const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const TAB_ORDER = fs.readFileSync(path.join(__dirname, '..', 'public/tab-order.js'), 'utf8').replace(/^if \(typeof module[\s\S]*/m, '');
const fn = (name) => new RegExp(`^(?:async )?function ${name}\\(.*\\) \\{$[\\s\\S]*?^\\}`, 'm').exec(src)[0];
const line = (name) => new RegExp(`^const ${name} = [\\s\\S]*?;$`, 'm').exec(src)[0];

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

const CONSTS = ['pairOf', 'splitFills', 'partnerIn', 'paneTabIds', 'getPanePairs', 'getPaneGroups', 'withClosed', 'addonsOf', 'allAddons', 'addonsLoaded', 'paneViewKey', 'lastSeenTab', 'focusedTabOf', 'lastPaneId', 'terminalSelected', 'terminalCovers', 'isIdleTerminal', 'paneStripItems', 'isOpenItem', 'openStripItems', 'unsplitTab', 'inSplit', 'terminalHidesRow', 'selectedTabId', 'canSplit', 'bracketStep', 'terminalModeOn', 'TAB_HISTORY_CAP'];
const FNS = ['setFirstTab', 'tabList', 'savedTabRow', 'openClosedTab', 'canCloseTab', 'takeTabOff', 'closeTab', 'setClosedNews', 'noteClosedNews', 'closedTabItems', 'tabRow', 'tabPanes', 'withRowChange', 'changeTabRow', 'holdTab', 'leaveGoneTab', 'applyPaneLayout', 'applyAddons', 'addonItems', 'fillAddonUrl', 'closeFocusedPane', 'closePane', 'focusedPaneId', 'activePane', 'paneById', 'paneLayout', 'setGroupClosed', 'openGroupOf', 'openGrownGroups', 'paneStripStops', 'getActivePaneId', 'activeTabId', 'setActiveTab', 'noteTab', 'leaveTerminalSplit', 'showTerminalSplit', 'setTerminalTab', 'noteRunningTerminals', 'setActivePaneId', 'getPaneSplit', 'shownPaneSplit', 'freePaneTabs', 'neighborPair', 'togglePaneSplit', 'unpairPanes', 'focusPaneSide', 'dropPaneOnSide', 'selectBeside', 'leaveTab', 'handlePaneShowEvent', 'handleTerminalShowEvent', 'offerTab', 'revealPane', 'togglePaneGroup', 'selectTab', 'selectStripItem', 'selectTerminal', 'hideTerminal', 'toggleTerminal', 'terminalKey', 'contentTarget', 'focusContent', 'tabBeforeTerminal', 'cyclePaneStrip', 'selectPaneByNumber', 'paneStop', 'paneNumberOf', 'hubModDown', 'terminalShortcut', 'paneDropAction', 'wantsTerminal', 'wantsTerminalFor', 'setTerminalMode'];

// A page with one session, 's', and a stand-in for the server, which keeps the row in `served`. `mode` is whether the
// terminal is on screen, and `f: 'r'` in a split says that its right side was selected last.
function board({ tab = true, panes = ['p1', 'p2'], order = [], running = true, available = true, mode = false, active, pairs = [], groups = [], closed = [], closedTabs = [], forwards = false, addons, loadedPanes = true } = {}) {
  const plain = (v) => JSON.parse(JSON.stringify(v ?? null));
  const log = [];
  const classes = new Set(tab ? ['terminal-tab'] : []);
  const list = (ids) => ids.map((id) => ({ id }));
  const row = { order, groups: groups.map((g) => ({ name: g.id, color: 'blue', ...g })), splits: pairs.map(({ l, r }) => ({ l, r })), closed: closedTabs };
  const served = { rev: 1, panes: list(panes), ...((order.length || groups.length || pairs.length || closedTabs.length) && { row }) };
  const seen = [...(active ? [active] : []), ...pairs.filter((p) => p.f === 'r').map((p) => p.r)];
  const kept = {};
  const area = { readJson: (k) => kept[k] ?? null, writeJson: (k, v) => { kept[k] = v; } };
  const ctx = {
    log, served, area, viewMode: 'session', currentSessionId: 's',
    paneActive: active ? { s: active } : {}, tabHistory: seen.length ? { s: seen } : {}, closedGroups: closed.length ? { s: closed } : {},
    terminalShown: mode ? { s: true } : {}, rowChanges: new Map(), rowSends: new Map(), firstTab: null,
    store: area, tabStore: area, readStoredList: () => [], termState: {}, paneStopCount: 9,
    runningTerminals: new Set(running ? ['s'] : []),
    hub: { forwards: () => forwards },
    sessionView: { classList: { contains: (c) => classes.has(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } },
    hasTerminalTab: () => classes.has('terminal-tab') && available,
    terminalAvailable: () => available,
    PANE_EMPTY_LAYOUT: { rev: 0, panes: [] },
    paneLayouts: new Map(loadedPanes ? [['s', structuredClone(served)]] : []),
    addonLists: new Map(addons === null ? [] : [['s', { global: [], session: [], ...addons }]]), addonRequests: new Map(), lastGlobalAddons: [], ADDON_VIEW: 'addon',
    addonValues: (sid) => ({ sessionId: sid }), dockSid: null, previewSessionId: null, _planSessionId: null,
    refreshSettings() {}, redrawAddonSettings() {}, unmountPane: (_sid, id) => log.push(`unmount ${id}`), showToast: (text, _type, action) => { log.push(text); ctx.toast = action; }, closedNews: {}, CLOSED_NEWS_KEY: '', renderPaneTabs: () => log.push('draw tabs'), syncMsgDetailPaneBtn() {},
    paneSessionId: () => 's', apiPath: String.raw, fetchAddons: () => log.push('fetch add-ons'),
    paneRequest: async (method, _path, body) => {
      log.push(method === 'DELETE' ? 'DELETE' : body.kind);
      if (ctx.refuse) return ctx.refuse;
      const ids = served.panes.map((p) => p.id);
      if (method === 'DELETE') served.panes = served.panes.filter((p) => !_path.endsWith(p.id));
      else served.row = changeRow(served.row, { ids: defaultTabs([...ctx.addonIds(), ...ids], ctx.servedFirst), hidden: ctx.hasTerminalTab() ? [] : ['terminal'] }, plain(body));
      served.rev++;
      return { layout: structuredClone(served) };
    },
    addonIds: () => { const l = ctx.addonLists.get('s'); return l ? [...l.global, ...l.session].filter((a) => a.place === 'pane').map((a) => a.id) : []; },
    savePaneState: (_k, map, sid, value) => {
      const { [sid]: _, ...rest } = map;
      return value == null ? rest : { ...rest, [sid]: value };
    },
    loadPaneState: () => ctx.closedGroups, fetchPaneLayout: () => log.push('fetch panes'),
    splitPaneFrameFocused: () => false, syncTabs() {}, syncPanes() {}, syncTerminal() {}, closePanePop() {},
    focusActivePane: () => log.push('focus pane'),
    focusTerminalPane: () => log.push('focus terminal'),
    terminalPaneFocused: () => ctx.wantsTerminalFor('s'), shellDrawerEl: () => ({ hidden: !ctx.drawer }), shellDrawer: { frame: { el: 'drawer' } }, activePaneView: () => null, paneFocusTarget: () => null, dropFocus() {}, dropSidebarZone: () => log.push('leave sidebar'), zoomDelta: () => undefined, matchKey: () => false, IS_MAC: false, inPageField: () => false, isAnyModalOpen: () => !!ctx.modal,
    PANE_ACTIVE_KEY: '', CLOSED_GROUPS_KEY: '', TAB_HISTORY_KEY: '', TERMINAL_SHOWN_KEY: '', TERMINAL_MODES_KEY: '',
  };
  vm.createContext(ctx);
  vm.runInContext([TAB_ORDER, ...CONSTS.map(line), ...FNS.map(fn), `Object.assign(this, { ${CONSTS.join(', ')} });`].join('\n'), ctx);
  ctx.now = () => {
    const split = ctx.shownPaneSplit();
    return plain({ tab: ctx.activeTabId('s'), shown: split ? [split.l, split.r] : [ctx.terminalCovers() ? 'terminal' : ctx.getActivePaneId('s')] });
  };
  ctx.items = () => plain(ctx.paneStripItems('s').map((it) => it.ids.join('|')));
  ctx.setPanes = (ids) => { served.panes = list(ids); ctx.arrive(); };
  // A layout from the server, as `pane:changed` brings it. With a change, another window or the CLI made it.
  ctx.arrive = (change) => {
    if (change) served.row = changeRow(served.row, { ids: defaultTabs([...ctx.addonIds(), ...served.panes.map((p) => p.id)]) }, change);
    served.rev++;
    ctx.applyPaneLayout('s', structuredClone(served));
  };
  // `pane show`: the server saves the split, sends the layout, then asks the page to show the tab.
  ctx.agentShows = (paneId, { beside, alone } = {}) => {
    if (beside && (beside !== 'terminal' && paneId !== 'terminal' || ctx.hasTerminalTab())) ctx.arrive(paneId === 'terminal' ? { kind: 'beside', id: beside, beside: 'terminal' } : { kind: 'beside', id: paneId, beside });
    else if (beside || alone) ctx.arrive({ kind: 'unsplit', id: paneId });
    ctx.handlePaneShowEvent({ sessionId: 's', paneId, beside, alone });
  };
  return ctx;
}
const settled = () => new Promise(setImmediate);
const digit = (n) => ({ ctrlKey: true, altKey: true, key: String(n), code: `Digit${n}`, target: null });
const TB = { l: 'terminal', r: 'board', f: 'l' };

describe('Ctrl+`', () => {
  const key = { ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, key: '`', code: 'Backquote', target: null };
  const press = (b, area) => {
    b.log.length = 0;
    b.focusArea = () => area;
    b.terminalShortcut(key)();
    return [b.wantsTerminal(), ...b.log];
  };
  const REACH = [true, 'leave sidebar', 'focus terminal'];

  for (const tab of [true, false]) {
    it(`goes to the terminal on screen from outside it, then leaves it, ${tab ? 'Tab' : 'Quake'} style`, () => {
      for (const from of ['sidebar', null]) {
        const b = board({ tab, mode: true, active: 'p1' });
        if (tab) b.selectTab('terminal');
        assert.deepEqual(press(b, from), REACH);
        assert.equal(b.terminalSelected(), true);
        assert.deepEqual(press(b, 'content'), [false, 'focus pane']);
        assert.equal(b.now().tab, 'p1');
      }
    });

    it(`opens a terminal that is not on screen, ${tab ? 'Tab' : 'Quake'} style`, () => {
      const b = board({ tab, active: 'p1' });
      press(b, 'sidebar');
      assert.equal(b.terminalSelected(), true);
    });
  }

  it('goes to the terminal of a split from the sidebar and from the other side', () => {
    const b = board({ mode: true, active: 'terminal', pairs: [TB] });
    assert.deepEqual(press(b, 'sidebar'), REACH);
    b.selectTab('board');
    press(b, 'content');
    assert.deepEqual([b.now(), b.log.at(-1)], [{ tab: 'terminal', shown: ['terminal', 'board'] }, 'focus terminal']);
  });

  it('does not go to a terminal behind a dialog or the shell drawer', () => {
    for (const over of ['modal', 'drawer']) {
      const b = board({ mode: true, active: 'p1' });
      b.selectTab('terminal');
      b[over] = true;
      assert.deepEqual(press(b, 'sidebar'), [false, 'focus pane']);
    }
  });
});

describe('Alt+Left and Alt+Right', () => {
  const arrow = (d) => ({ altKey: true, key: `Arrow${d}`, code: `Arrow${d}`, target: null });

  it('move to the side of the split, and stay on it when pressed again', () => {
    const b = board({ mode: true, active: 'board', pairs: [TB] });
    const tabs = ['Right', 'Right', 'Left'].map((d) => {
      b.terminalShortcut(arrow(d))();
      return b.now().tab;
    });
    assert.deepEqual(tabs, ['board', 'board', 'terminal']);
    assert.deepEqual(b.log, ['focus pane', 'focus pane', 'focus pane']);
  });

  it('stay with the terminal and the page when no split is on screen, on macOS, and with another modifier', () => {
    const split = { mode: true, active: 'board', pairs: [TB] };
    assert.equal(board({ mode: true }).terminalShortcut(arrow('Left'), true), null);
    assert.equal(board({ mode: true, tab: false, active: 'p1', pairs: [{ l: 'p1', r: 'p2' }] }).terminalShortcut(arrow('Left'), true), null);
    const mac = board(split);
    mac.IS_MAC = true;
    assert.equal(mac.terminalShortcut(arrow('Left'), true), null);
    assert.equal(board(split).terminalShortcut({ ...arrow('Left'), shiftKey: true }, true), null);
  });
});

const addon = (id, over) => ({ id, title: `T${id}`, url: `http://localhost:1/${id}?s={sessionId}`, place: 'pane', params: {}, ...over });

describe('add-on tabs', () => {
  it('come after Terminal and Board and before the panes, the global ones first, and leave rail add-ons out', () => {
    const b = board({ addons: { global: [addon('a4'), addon('a5', { place: 'rail' })], session: [addon('a2')] } });
    assert.deepEqual(b.items(), ['terminal', 'board', 'a4', 'a2', 'p1', 'p2']);
    assert.equal(b.tabPanes('s')[1].target, 'http://localhost:1/a2?s=s');
    assert.deepEqual(board({ order: ['terminal', 'p1', 'board', 'p2'], addons: { session: [addon('a2')] } }).items(), ['terminal', 'p1', 'board', 'a2', 'p2']);
  });

  it('close with Alt+W to the tab before, and Undo brings the tab and its split back', async () => {
    const b = board({ active: 'a2', pairs: [{ l: 'a2', r: 'p1' }], addons: { session: [addon('a2')] } });
    assert.equal(b.closeFocusedPane(), true);
    assert.deepEqual([b.now(), b.items()], [{ tab: 'p1', shown: ['p1'] }, ['terminal', 'board', 'p1', 'p2']]);
    await settled();
    assert.deepEqual(b.log, ['unmount a2', 'focus pane', 'Ta2 closed', 'focus pane', 'close', 'unmount a2']);
    assert.deepEqual(b.served.row.closed, ['a2']);
    b.toast.onClick();
    await settled();
    assert.deepEqual([b.now(), b.served.row.closed], [{ tab: 'a2', shown: ['a2', 'p1'] }, []]);
  });

  it('that are closed come back when they are selected, and the board fills in while no other tab shows', async () => {
    const b = board({ panes: [], running: false, closedTabs: ['board'], active: 'a2', addons: { session: [addon('a2')] } });
    assert.deepEqual(b.items(), ['terminal', 'a2']);
    b.closePane('a2');
    await settled();
    assert.deepEqual([b.items(), b.now().tab, b.served.row.closed], [['terminal', 'board'], 'board', ['board', 'a2']]);
    b.selectTab('a2');
    await settled();
    assert.deepEqual([b.items(), b.now().tab], [['terminal', 'a2'], 'a2']);
    b.selectTab('board');
    assert.deepEqual([b.items(), b.now().tab], [['terminal', 'board', 'a2'], 'board']);
  });

  it('get a dot when data comes while they are closed, until they are closed again', () => {
    const b = board({ closedTabs: ['a2'], addons: { session: [addon('a2'), addon('a3')] } });
    for (const addonId of ['a2', 'a3']) b.noteClosedNews({ sessionId: 's', addonId });
    assert.deepEqual([JSON.stringify(b.closedNews), b.log], ['{"s":["a2"]}', ['draw tabs']]);
    b.selectTab('a2');
    b.closePane('a2');
    assert.equal(JSON.stringify(b.closedNews), '{}');
  });

  it('let the board close only when another tab can take its place', async () => {
    assert.equal(board({ panes: [], running: false }).closeFocusedPane(), false);
    assert.equal(board({ panes: [], tab: false }).closeFocusedPane(), false);
    const b = board({ panes: ['p1'] });
    assert.equal(b.closeFocusedPane(), true);
    await settled();
    assert.deepEqual([b.items(), b.now().tab], [['terminal', 'p1'], 'p1']);
  });

  it('closed in another window leave the screen here', () => {
    const b = board({ active: 'a2', addons: { session: [addon('a2')] } });
    b.arrive({ kind: 'close', id: 'a2' });
    assert.deepEqual([b.now().tab, b.log.slice(-1)], ['board', ['unmount a2']]);
  });

  const list = { global: [], session: [addon('a2')], params: {} };


  const row = { order: [], groups: [], splits: [{ l: 'a2', r: 'p1' }, { l: 'board', r: 'a3' }] };
  const layout = { rev: 1, panes: [{ id: 'p1' }, { id: 'p2' }], row };
  const both = { ...list, session: [addon('a2'), addon('a3')] };

  it('keep the selection and a split until a late list is here', () => {
    const b = board({ active: 'a2', loadedPanes: false, addons: null });
    b.addonRequests.set('s', {});
    assert.deepEqual([b.items(), b.tabPanes('s')[0].loading], [['terminal', 'board', 'a2'], true]);
    b.applyPaneLayout('s', layout);
    assert.deepEqual([b.now(), b.items()], [{ tab: 'a2', shown: ['a2', 'p1'] }, ['terminal', 'board|a3', 'a2|p1', 'p2']]);
    b.addonRequests.clear();
    b.applyAddons('s', both);
    assert.deepEqual([b.now(), b.tabPanes('s')[0].title], [{ tab: 'a2', shown: ['a2', 'p1'] }, 'Ta2']);
  });

  it('keep them too when the panes come last', () => {
    const b = board({ active: 'a2', loadedPanes: false, addons: null });
    b.applyAddons('s', both);
    b.applyPaneLayout('s', layout);
    assert.deepEqual(b.now(), { tab: 'a2', shown: ['a2', 'p1'] });
  });

  it('go when the loaded list lacks them, or has them on the rail', () => {
    for (const session of [[], [addon('a2', { place: 'rail' })]]) {
      const b = board({ active: 'a2', addons: { session: [addon('a2')] } });
      b.applyAddons('s', { ...list, session });
      assert.deepEqual([b.now().tab, b.log], ['board', ['unmount a2']]);
    }
  });
});

describe('the place of the Board and Terminal tabs', () => {
  it('is first, then where the user put it', () => {
    const order = ['board', 'p1', 'terminal', 'p2'];
    assert.deepEqual(board().items(), ['terminal', 'board', 'p1', 'p2']);
    assert.deepEqual(board({ order }).items(), order);
    assert.deepEqual(board({ order, tab: false }).items(), ['board', 'p1', 'p2']);
    assert.deepEqual(board({ order, available: false }).items(), ['board', 'p1', 'p2']);
  });

  // The drop of `from` on the left or right half of the tab `to`.
  function dropOn(b, from, to, after, group) {
    const box = { getBoundingClientRect: () => ({ left: 0, width: 100 }) };
    const over = {
      '.pane-tab': { ...box, dataset: { pane: to }, closest: () => null },
      '.pane-group': group && { ...box, querySelector: () => ({ dataset: { group } }) },
    };
    const closest = (sel) => (sel.includes(',') ? {} : over[sel] || null);
    b.paneDragId = from;
    return b.paneDropAction({ target: { closest }, clientX: after ? 90 : 10 });
  }

  // Drops it, saves the move and reads the strip again.
  async function move(b, ...drop) {
    b.log.length = 0;
    const { near, after } = dropOn(b, ...drop);
    const saved = b.changeTabRow('s', { kind: 'move', id: b.paneDragId, near, after });
    const shown = b.items();
    await saved;
    assert.deepEqual(b.items(), shown, 'the saved row is the one that was on screen');
    return shown;
  }

  it('is anywhere in the row, for each tab', async () => {
    assert.deepEqual(await move(board(), 'terminal', 'board', true), ['board', 'terminal', 'p1', 'p2']);
    assert.deepEqual(await move(board(), 'board', 'terminal', false), ['board', 'terminal', 'p1', 'p2']);
    assert.deepEqual(await move(board(), 'p1', 'board', false), ['terminal', 'p1', 'board', 'p2']);
    assert.deepEqual(await move(board(), 'p2', 'terminal', false), ['p2', 'terminal', 'board', 'p1']);
    assert.deepEqual(await move(board(), 'board', 'p2', true), ['terminal', 'p1', 'p2', 'board']);
    assert.deepEqual(await move(board({ tab: false }), 'board', 'p1', true), ['p1', 'board', 'p2']);
  });

  it('moves a split with the board as one item', async () => {
    const pairs = [{ l: 'p1', r: 'board', f: 'l' }];
    assert.deepEqual(await move(board({ pairs }), 'board', 'p2', true), ['terminal', 'p2', 'p1|board']);
  });

  it('takes an add-on before, between and after the panes, with one request a move', async () => {
    const b = board({ addons: { global: [addon('a1')], session: [addon('a2')] } });
    assert.deepEqual(await move(b, 'a1', 'p1', true), ['terminal', 'board', 'a2', 'p1', 'a1', 'p2']);
    assert.deepEqual(await move(b, 'a1', 'terminal', false), ['a1', 'terminal', 'board', 'a2', 'p1', 'p2']);
    assert.deepEqual(await move(b, 'p2', 'a2', false), ['a1', 'terminal', 'board', 'p2', 'a2', 'p1']);
    assert.deepEqual(b.log, ['move']);
  });

  it('starts from the First tab setting, which changes no selection', async () => {
    const b = board({ mode: true });
    const was = b.now();
    b.servedFirst = 'board';
    b.setFirstTab('board');
    assert.deepEqual([b.items(), b.now()], [['board', 'terminal', 'p1', 'p2'], was]);
    assert.deepEqual(await move(b, 'p2', 'terminal', false), ['board', 'p2', 'terminal', 'p1']);
    b.setFirstTab('terminal');
    assert.deepEqual(b.items(), ['board', 'p2', 'terminal', 'p1']);
  });

  it('goes back when the server refuses the move, and says so', async () => {
    const b = board();
    b.refuse = { error: 'No', code: 'bad_change' };
    b.changeTabRow('s', { kind: 'move', id: 'p1', near: 'p2', after: true });
    assert.deepEqual(b.items(), ['terminal', 'board', 'p2', 'p1']);
    await settled();
    assert.deepEqual([b.items(), b.log], [['terminal', 'board', 'p1', 'p2'], ['move', 'No']]);
  });

  it('keeps moves made one after another, and one from another window between them', async () => {
    const b = board({ panes: ['p1', 'p2', 'p3'] });
    b.changeTabRow('s', { kind: 'move', id: 'p1', near: 'p3', after: true });
    b.changeTabRow('s', { kind: 'move', id: 'board', near: 'p1', after: true });
    b.arrive({ kind: 'split', l: 'p2', r: 'p3' });
    assert.deepEqual(b.items(), ['terminal', 'p2|p3', 'p1', 'board']);
    await settled();
    assert.deepEqual([b.items(), b.rowChanges.size, b.rowSends.size], [['terminal', 'p2|p3', 'p1', 'board'], 0, 0]);
  });

  it('is beside a group, never in it', async () => {
    const groups = [{ id: 'g', color: 'blue', ids: ['p1', 'p2'] }];
    const b = () => board({ panes: ['p1', 'p2', 'p3'], groups });
    assert.deepEqual(await move(b(), 'board', 'p1', true, 'g'), ['terminal', 'p1', 'p2', 'board', 'p3']);
    assert.deepEqual(await move(b(), 'terminal', 'p2', false, 'g'), ['board', 'terminal', 'p1', 'p2', 'p3']);
  });

  it('gives the number keys the order in the row', () => {
    const b = board({ order: ['terminal', 'p1', 'board', 'p2'] });
    b.selectPaneByNumber(3);
    assert.equal(b.now().tab, 'board');
  });
});

describe('closing the selected tab', () => {
  const visit = (b, ...ids) => ids.forEach((id) => {
    b.setActiveTab('s', id);
  });

  it('goes back through the tabs that were on screen', () => {
    const b = board({ panes: ['p1', 'p2', 'p3'] });
    visit(b, 'p3', 'terminal', 'p1', 'p2');
    for (const [id, next] of [['p2', 'p1'], ['p1', 'terminal']]) {
      b.leaveTab('s', id);
      b.setPanes(b.paneLayout('s').panes.map((p) => p.id).filter((p) => p !== id));
      assert.equal(b.now().tab, next);
    }
    assert.equal(b.getActivePaneId('s'), 'p3');
  });

  it('skips a closed tab and a terminal that does not run', () => {
    const b = board({ panes: ['p1', 'p2', 'p3'] });
    visit(b, 'p1', 'p3', 'terminal', 'p2');
    b.runningTerminals.clear();
    b.setPanes(['p1', 'p2']);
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
    b.noteTab('s', 'terminal');
    b.setTerminalMode('s', false);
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
    const c = board({ active: 'p1', order: ['terminal', 'p1', 'board', 'p2'] });
    c.leaveTab('s', 'p1');
    assert.equal(c.now().tab, 'board');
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

  it('keeps the order of the row: with the next tab, and from the last tab with the one before it', () => {
    const split = (active, mode) => {
      const b = board({ active, mode });
      b.togglePaneSplit();
      return b.now();
    };
    assert.deepEqual(split('p1'), { tab: 'p1', shown: ['p1', 'p2'] });
    assert.deepEqual(split('p2'), { tab: 'p2', shown: ['p1', 'p2'] });
    assert.deepEqual(split('p2', true), { tab: 'terminal', shown: ['terminal', 'board'] });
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
    b.agentShows('p1', { beside: 'terminal' });
    assert.deepEqual([b.now(), b.wantsTerminal()], [{ tab: 'terminal', shown: ['terminal', 'p1'] }, true]);
    b.agentShows('p2', { beside: 'terminal' });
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
    b.agentShows('p1', { beside: 'terminal' });
    b.toggleTerminal();
    assert.deepEqual(b.now(), { tab: 'p1', shown: ['terminal', 'p1'] });
  });

  it('goes to the other side when the tab the user came from is closed', () => {
    const b = board({ mode: true, active: 'p2', pairs: [{ l: 'terminal', r: 'p1', f: 'l' }] });
    b.setPanes(['p1']);
    b.toggleTerminal();
    assert.deepEqual(b.now(), { tab: 'p1', shown: ['terminal', 'p1'] });
  });

  it('moves a pane out of the terminal split, to another split or alone', () => {
    const b = board({ mode: true, pairs: [{ l: 'terminal', r: 'p1', f: 'l' }] });
    b.agentShows('p1', { beside: 'p2' });
    assert.deepEqual([b.now(), b.wantsTerminal()], [{ tab: 'p1', shown: ['p2', 'p1'] }, false]);
    b.agentShows('p1', { alone: true });
    assert.deepEqual([b.now(), b.items()], [{ tab: 'p1', shown: ['p1'] }, ['terminal', 'board', 'p1', 'p2']]);
  });

  it('starts no terminal for a pane beside one that does not run', () => {
    const b = board({ running: false });
    b.agentShows('p1', { beside: 'terminal' });
    assert.deepEqual([b.now(), b.wantsTerminal()], [{ tab: 'p1', shown: ['p1'] }, false]);
  });

  it('shows the terminal for an agent in both styles, with no change on a repeat and no focus', () => {
    for (const tab of [true, false]) {
      const b = board({ tab, active: 'p1' });
      for (let i = 0; i < 2; i++) {
        b.agentShows('terminal');
        assert.deepEqual([b.now().shown, b.wantsTerminal(), b.lastPaneId('s')], [['terminal'], true, 'p1']);
      }
      assert.deepEqual([...b.log], []);
    }
  });

  it('puts the terminal beside a tab, takes it out again, and in Quake style shows it alone', () => {
    const b = board({ active: 'p1' });
    for (let i = 0; i < 2; i++) {
      b.agentShows('terminal', { beside: 'p2' });
      assert.deepEqual(b.now().shown, ['terminal', 'p2']);
    }
    b.agentShows('terminal', { alone: true });
    assert.deepEqual([b.now(), b.items()], [{ tab: 'terminal', shown: ['terminal'] }, ['terminal', 'board', 'p1', 'p2']]);
    const quake = board({ tab: false });
    quake.agentShows('terminal', { beside: 'p2' });
    assert.deepEqual(quake.now().shown, ['terminal']);
  });

  it('offers the terminal of another session in a toast', () => {
    const b = board();
    const toasts = [];
    Object.assign(b, { sessionCardOf: () => ({ name: 'api' }), showToast: (text) => toasts.push(text) });
    b.handlePaneShowEvent({ sessionId: 'x', paneId: 'terminal' });
    assert.deepEqual([toasts, b.terminalShown.x], [['The terminal of api is ready to view'], true]);
  });

  it('in Quake style shows the pane alone beside the terminal, and splits it with a pane', () => {
    const b = board({ tab: false, mode: true });
    b.agentShows('p1', { beside: 'terminal' });
    assert.deepEqual([b.now(), b.wantsTerminal()], [{ tab: 'p1', shown: ['p1'] }, false]);
    b.setTerminalMode('s', true);
    b.agentShows('p1', { beside: 'p2' });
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
    assert.deepEqual([b.now(), b.wantsTerminal(), b.items()], [{ tab: 'board', shown: ['board'] }, false, ['terminal|board', 'p1', 'p2']]);
  });

  it('keeps the other side when the terminal ends', () => {
    const b = board({ mode: true, pairs: [{ l: 'p2', r: 'terminal', f: 'r' }] });
    b.runningTerminals.clear();
    b.leaveTerminalSplit('s');
    assert.deepEqual(b.now(), { tab: 'p2', shown: ['p2'] });
  });

  it('ends in Quake style, on the side that was selected', () => {
    for (const f of ['l', 'r']) {
      const b = board({ mode: true, pairs: [{ ...TB, f }] });
      b.setTerminalTab(false);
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
      panePin: {}, paneClosed: {}, paneTabs: { querySelector: () => null }, paneDragId: null, stripRename: null, paneTabsHtml: '', paneClosedHtml: '',
      pushTerminalClaims() {}, paneTitle: (p) => p.id, escapeHtml: String, PANE_ICONS: { shell: '', board: '' }, TERMINAL_MARKS: {}, terminalMark: () => null, terminalTabTip: () => (b.runningTerminals.has('s') ? 'Terminal' : 'Resume in terminal'), currentTasks: [], updateScrollFades() {},
    });
    vm.runInContext([fn('renderPaneTabs'), fn('closedTabsHtml'), fn('terminalIconHtml'), 'function refreshPickerTabs() {}'].join('\n'), b);
    b.renderPaneTabs('s', b.paneLayout());
    const html = b.panePin.innerHTML;
    return { html, tabs: [...html.matchAll(/class="(pane-tab[^"]*)"[^>]*data-pane="([^"]*)"/g)].map((m) => [m[2], m[1].replace(/\s+/g, ' ').trim()]) };
  }

  it('marks only the terminal while it covers the view', () => {
    const { tabs } = strip({ panes: [], mode: true });
    assert.deepEqual(tabs.map((t) => t[0]), ['terminal', 'board']);
    assert.match(tabs[0][1], /\bon\b/);
    assert.doesNotMatch(tabs[1][1], /\b(on|shown)\b/);
  });

  it('dims the tab when no terminal runs', () => {
    const { tabs, html } = strip({ panes: [], running: false });
    assert.match(tabs[0][1], /\bidle\b/);
    assert.match(html, /title="Resume in terminal"/);
  });

  it('has no close button on the board while it is the only tab to show, and none on the terminal', () => {
    assert.doesNotMatch(strip({ panes: [], running: false }).html, /data-close/);
    assert.deepEqual(strip({ panes: [] }).html.match(/data-close="[^"]*"/g), ['data-close="board"']);
  });

  it('has no Terminal tab in Quake style', () => {
    assert.doesNotMatch(strip({ panes: [], tab: false }).html, /data-pane="terminal"/);
  });
});

describe('the @ list of the session picker', () => {
  // `rail` is what the rail shows, and `open` its item on screen.
  function picker({ rail = [], open = null, news = [], names = {}, ...opts } = {}) {
    const b = board(opts);
    const textMatch = require('../public/text-match');
    Object.assign(b, {
      textMatch, sessions: [{ id: 's' }], currentTasks: [1, 2], closedNews: { s: news }, terminalMark: () => null, escapeHtml: (t) => String(t).replace(/</g, '&lt;'),
      PANE_ICONS: { shell: '', board: '', file: '' }, TERMINAL_MARKS: {}, addonIconHtml: () => '', paneLabel: (p) => p.target ?? p.title, highlightHits: (t) => b.escapeHtml(t),
      spTargetHtml: (session) => (session ? 'Session' : 'No current session'), railWanted: () => true, dockItems: () => rail, dockOnScreen: () => open,
      spMode: 'tabs', spRows: [], spIdx: 0, spRowEls: [], spRenderedQuery: null, spTabsHtml: '', spSelect: (i) => { b.spIdx = Math.min(Math.max(i, 0), b.spRows.length - 1); },
    });
    vm.runInContext([...['SP_RAIL', 'SP_CLOSED', 'SP_PARTS', 'paneIconHtml', 'closedTabHasNews'].map(line), ...['tabsInView', 'splitFillSide', 'terminalIconHtml', 'pickerTabs', 'pickerTabStart', 'renderPickerTabs'].map(fn)].join('\n'), b);
    const panes = b.tabPanes;
    b.tabPanes = (sid) => panes(sid).map((p) => ({ title: names[p.id] ?? p.id, ...p }));
    const list = { querySelectorAll: () => [] };
    b.type = (query) => {
      b.renderPickerTabs(list, query);
      b.html = list.innerHTML;
      return { rows: b.spRows.map((r) => r.id).join(' '), on: b.spRows[b.spIdx]?.id };
    };
    b.inView = () => b.spRows.filter((r) => r.onScreen).map((r) => r.id).join(' ');
    return b;
  }
  const global = [addon('a1'), addon('a2')];
  const rail = [{ id: 'a7', title: 'Changes', addon: true, unsettled: 3 }, { id: 'a8', title: 'Files', addon: true }];

  it('has the tabs in the order of the row, then the rail, then the closed tabs, with their marks', () => {
    const b = picker({ addons: { global, unsettled: { a1: 2 } }, order: ['p2', 'terminal', 'board', 'a1', 'a2', 'p1'], closedTabs: ['a2'], news: ['a2'], rail, open: 'a7', active: 'p1' });
    assert.equal(b.type('').rows, 'p2 terminal board a1 p1 a7 a8 a2');
    assert.deepEqual([...b.html.matchAll(/sp-section">([^<]+)/g)].map((m) => m[1]), ['On the rail', 'Closed']);
    const marks = Object.fromEntries(b.spRows.map((r) => [r.id, r.dot ? 'dot' : r.count || '']));
    assert.deepEqual(marks, { p2: '', terminal: '', board: 2, a1: 2, p1: '', a7: 3, a8: '', a2: 'dot' });
    assert.equal(b.inView(), 'p1 a7');
  });

  it('filters by the name, the best match first in each part', () => {
    const b = picker({ names: { p1: 'my files', p2: 'files' }, rail });
    assert.deepEqual(b.type('files'), { rows: 'p2 p1 a8', on: 'p2' });
    assert.equal(b.type('zzz').rows, '');
    assert.match(b.html, /No tab matches/);
  });

  it('starts on the tab used before this one', () => {
    const b = picker({ active: 'p1' });
    b.tabHistory = { s: ['board', 'terminal', 'p2', 'p1'] };
    assert.equal(b.type('').on, 'p2');
    b.tabHistory = { s: ['board', 'terminal', 'p1'] };
    b.spRenderedQuery = null;
    assert.equal(b.type('').on, 'terminal');
  });

  it('starts on the first row off screen with no earlier tab, and never on a terminal that does not run', () => {
    assert.equal(picker({ active: 'board' }).type('').on, 'terminal');
    const b = picker({ active: 'board', running: false });
    assert.equal(b.type('').on, 'p1');
    b.tabHistory = { s: ['terminal', 'board'] };
    b.spRenderedQuery = null;
    assert.equal(b.type('').on, 'p1');
  });

  it('stays on the open tab when the only other row would start Claude', () => {
    const b = picker({ panes: [], active: 'board', running: false });
    assert.deepEqual(b.type(''), { rows: 'terminal board', on: 'board' });
    assert.equal(picker({ panes: [], active: 'board', running: false, tab: false }).type('').on, 'board');
  });

  it('keeps the cursor on its row when a tab goes, and near its place when the row itself goes', () => {
    const b = picker({ panes: ['p1', 'p2', 'p3'] });
    b.type('');
    b.spIdx = 3;
    b.setPanes(['p2', 'p3']);
    assert.equal(b.type('').on, 'p2');
    b.setPanes(['p3']);
    assert.equal(b.type('').on, 'p3');
  });

  it('draws again only when a row changed', () => {
    const b = picker();
    let draws = 0;
    const list = { querySelectorAll: () => [], set innerHTML(_) { draws++; } };
    b.renderPickerTabs(list, '');
    b.renderPickerTabs(list, '');
    assert.equal(draws, 1);
    b.setPanes(['p1']);
    b.renderPickerTabs(list, '');
    assert.equal(draws, 2);
  });

  it('marks both sides of a split, or the one that fills it', () => {
    const b = picker({ mode: true, active: 'board', pairs: [TB] });
    b.type('');
    assert.equal(b.inView(), 'terminal board');
    b.splitFills.set('s', { ...TB, id: 'board' });
    b.type('');
    assert.equal(b.inView(), 'board');
  });

  it('has the terminal in Quake style too, but not when it is off', () => {
    const quake = picker({ tab: false, mode: true });
    assert.equal(quake.type('').rows, 'terminal board p1 p2');
    assert.equal(quake.inView(), 'terminal');
    assert.equal(picker({ available: false }).type('').rows, 'board p1 p2');
  });

  it('escapes the names, and says when no session is open', () => {
    const b = picker({ names: { p1: '<img src=x>' }, rail: [{ id: 'a7', title: '<b>x', addon: true }] });
    b.type('');
    assert.doesNotMatch(b.html, /<img|<b>/);
    b.paneSessionId = () => null;
    assert.equal(b.type('').rows, '');
    assert.equal(b.html, 'No current session');
  });
});

describe('the mark on the Terminal tab', () => {
  function page(session = {}, report, shown = false) {
    const ctx = {
      sessions: [{ id: 's', ...session }], trustWaiting: new Set(), runningTerminals: new Set(['s']),
      reportedStatus: new Map(report ? [['s', report]] : []), currentSessionId: 's', terminalInView: () => shown, syncTerminalTab() {},
      document: { querySelector: () => null }, CSS: { escape: String }, apiPath: String.raw, api: async () => {}, renderSessionViews() {}, renderActivityChip() {},
    };
    vm.createContext(ctx);
    vm.runInContext(
      [...['REPORT_KIND_LABELS', 'isFinishState', 'terminalFinish', 'TERMINAL_MARK_TIPS'].map(line),
        ...['isWaitingSession', 'isActiveSession', 'sessionState', 'reportedFinish', 'markSessionRead', 'terminalMark', 'terminalTabTip'].map(fn),
        'Object.assign(this, { terminalFinish });'].join('\n'), ctx);
    return ctx;
  }

  it('follows the session, and is empty when idle or with no terminal', () => {
    assert.equal(page({ hasRecentLog: true }).terminalMark('s'), 'working');
    assert.equal(page({ hasRecentLog: true, hasWaitingForUser: true }).terminalMark('s'), 'waiting');
    assert.equal(page().terminalMark('s'), null);
    const none = page({ hasRecentLog: true });
    none.runningTerminals.clear();
    assert.deepEqual([none.terminalMark('s'), none.terminalTabTip('s')], [null, 'Resume in terminal']);
  });

  it('names what the session waits for', () => {
    assert.match(page({}, { state: 'blocked', kind: 'permission' }).terminalTabTip('s'), /Waiting for you: Permission/);
    assert.match(page({ hasWaitingForUser: true }).terminalTabTip('s'), /Waiting for you ·/);
  });

  it('keeps a finish that came while the terminal was off screen, below new work', () => {
    const b = page({ unread: true });
    b.markSessionRead('s');
    assert.equal(b.terminalMark('s'), 'done');
    b.sessions[0].hasRecentLog = true;
    assert.equal(b.terminalMark('s'), 'working');
    const failed = page({}, { state: 'error' });
    failed.markSessionRead('s');
    assert.equal(failed.terminalMark('s'), 'error');
    const seen = page({ unread: true }, null, true);
    seen.markSessionRead('s');
    assert.equal(seen.terminalMark('s'), null);
  });
});
