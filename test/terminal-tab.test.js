const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { terminalTabEnabled } = require('../lib/terminal-tab');
const { orderTabs } = require('../public/tab-order');
const { scratchConfigDir, startServer } = require('./helpers/server');

const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];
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

const CONSTS = ['splitSideOf', 'otherSide', 'pairOf', 'withoutTabs', 'isAddonId', 'isFixedTab', 'joinsNoGroup', 'addonsOf', 'savesTabOrder', 'addonsLoaded', 'paneViewKey', 'focusedTabOf', 'lastPaneId', 'terminalSelected', 'terminalCovers', 'isIdleTerminal', 'paneStripItems', 'isOpenItem', 'openStripItems', 'unsplitTab', 'boardPlaceIn', 'groupAfterMove'];
const FNS = ['tabPanes', 'movePaneItem', 'stripOrder', 'handlePaneMoveEvent', 'movePanesToGroup', 'saveAddonOrder', 'leaveGoneTab', 'applyPaneLayout', 'applyAddons', 'addonItems', 'fillAddonUrl', 'closeFocusedPane', 'focusedPaneId', 'activePane', 'paneById', 'paneTabIds', 'getPanePairs', 'setPanePairs', 'getPaneGroups', 'groupOfTabs', 'paneStripStops', 'getActivePaneId', 'activeTabId', 'setActiveTab', 'dropTerminalPair', 'dropTerminalPairs', 'setActivePaneId', 'getPaneSplit', 'shownPaneSplit', 'notePairFocus', 'freePaneTabs', 'neighborPair', 'togglePaneSplit', 'unpairPanes', 'focusPaneSide', 'dropPaneOnSide', 'pairBeside', 'placeTab', 'noteTabShown', 'leaveTab', 'handlePaneShowEvent', 'handleTerminalShowEvent', 'offerTab', 'revealPane', 'updatePaneGroup', 'togglePaneGroup', 'insertNear', 'selectTab', 'selectStripItem', 'selectTerminal', 'hideTerminal', 'toggleTerminal', 'tabBeforeTerminal', 'cyclePaneStrip', 'selectPaneByNumber', 'paneStop', 'paneNumberOf', 'hubModDown', 'terminalShortcut', 'paneDropAction', 'saveFixedTabPlaces', 'wantsTerminal', 'wantsTerminalFor'];

function board({ tab = true, panes = ['p1', 'p2'], place = 0, boardPlace = 0, running = true, available = true, mode = false, active, pairs = [], groups = [], forwards = false, addons, loadedPanes = true } = {}) {
  const modes = new Set(mode ? ['s'] : []);
  const plain = (v) => JSON.parse(JSON.stringify(v ?? null));
  const log = [];
  const ctx = {
    tabHistory: new Map(), log, modes, tab, viewMode: 'session', currentSessionId: 's', panes,
    panePairs: { s: pairs }, paneGroups: { s: groups }, paneActive: active ? { s: active } : {}, PANE_GROUP_COLORS: ['blue'],
    terminalTabPlace: place, boardTabPlace: boardPlace, store: { setItem() {} }, termState: {}, paneStopCount: 9,
    runningTerminals: new Set(running ? ['s'] : []),
    hub: { forwards: () => forwards },
    hasTerminalTab: () => ctx.tab && available,
    terminalAvailable: () => available,
    terminalModes: () => modes,
    setTerminalMode: (sid, on) => (on ? modes.add(sid) : modes.delete(sid)),
    paneLayout: () => ({ panes: ctx.panes.map((id) => ({ id })) }),
    paneLayouts: new Map(loadedPanes ? [['s', { rev: 0, panes: panes.map((id) => ({ id })) }]] : []),
    addonLists: new Map(addons === null ? [] : [['s', { global: [], session: [], params: {}, ...addons }]]), addonRequests: new Map(), lastGlobalAddons: [], ADDON_VIEW: 'addon',
    addonValues: (sid) => ({ sessionId: sid }), dockSid: null, previewSessionId: null, _planSessionId: null,
    unmountPane: (_sid, id) => log.push(`unmount ${id}`), closePane: (id) => log.push(`close ${id}`), showToast: (text) => log.push(text), syncMsgDetailPaneBtn() {},
    paneSessionId: () => 's', apiPath: String.raw, fetchAddons: () => log.push('fetch add-ons'),
    paneRequest: async (method, _path, body) => {
      log.push(plain({ [method]: body.order || body.tabs }));
      if (ctx.refuse === method) return { error: `${method} refused` };
      if (method === 'PATCH') ctx.panes = body.order;
      return {};
    },
    savePaneState: (_k, map, sid, value) => {
      const { [sid]: _, ...rest } = map;
      return value == null ? rest : { ...rest, [sid]: value };
    },
    setPaneGroups: (sid, g) => {
      ctx.paneGroups = { [sid]: g };
    },
    orderTabs, PANE_GROUPS_KEY: '', loadPaneState: () => ctx.paneGroups, fetchPaneLayout: () => log.push('fetch panes'),
    noteGroupFocus() {}, splitPaneFrameFocused: () => false, syncTabs() {}, syncPanes() {}, syncTerminal() {}, closePanePop() {},
    focusActivePane: () => log.push('focus pane'),
    focusTerminalPane: () => log.push('focus terminal'),
    terminalPaneFocused: () => modes.has('s'), zoomDelta: () => undefined, matchKey: () => false, inPageField: () => false, isAnyModalOpen: () => false,
    PANE_ACTIVE_KEY: '', PANE_PAIRS_KEY: '', BOARD_TAB_PLACE_KEY: '', TERMINAL_TAB_PLACE_KEY: '',
  };
  vm.createContext(ctx);
  vm.runInContext([...CONSTS.map(line), ...FNS.map(fn), `Object.assign(this, { ${CONSTS.join(', ')} });`].join('\n'), ctx);
  ctx.now = () => {
    const split = ctx.shownPaneSplit();
    return plain({ tab: ctx.activeTabId('s'), shown: split ? [split.l, split.r] : [ctx.terminalCovers() ? 'terminal' : ctx.getActivePaneId('s')] });
  };
  ctx.items = () => plain(ctx.paneStripItems('s').map((it) => it.ids.join('|')));
  return ctx;
}
const digit = (n) => ({ ctrlKey: true, altKey: true, key: String(n), code: `Digit${n}`, target: null });
const TB = { l: 'terminal', r: 'board', f: 'l' };

const addon = (id, over) => ({ id, title: `T${id}`, url: `http://localhost:1/${id}?s={sessionId}`, place: 'pane', params: {}, ...over });

describe('add-on tabs', () => {
  it('come after Terminal and Board and before the panes, the global ones first, and leave rail add-ons out', () => {
    const b = board({ addons: { global: [addon('a4'), addon('a5', { place: 'rail' }), addon('a6', { place: undefined })], session: [addon('a2')] } });
    assert.deepEqual(b.items(), ['terminal', 'board', 'a4', 'a2', 'p1', 'p2']);
    assert.equal(b.tabPanes('s')[1].target, 'http://localhost:1/a2?s=s');
    assert.deepEqual(board({ boardPlace: 1, addons: { session: [addon('a2')] } }).items(), ['terminal', 'a2', 'board', 'p1', 'p2']);
  });

  it('close with no key', () => {
    const b = board({ active: 'a2', addons: { session: [addon('a2')] } });
    assert.equal(b.closeFocusedPane(), true);
    assert.deepEqual(b.log, ['Ta2 is an add-on. Remove it from its tab menu.']);
    b.setActiveTab('s', 'p1');
    b.closeFocusedPane();
    assert.deepEqual(b.log.slice(1), ['close p1', 'focus pane']);
  });

  const list = { global: [], session: [addon('a2')], params: {} };
  const pairs = [{ l: 'a2', r: 'p1', f: 'l' }];

  it('keep the selection and a split until a late list is here', () => {
    const b = board({ active: 'a2', pairs, panes: [], loadedPanes: false, addons: null });
    b.addonRequests.set('s', {});
    assert.deepEqual([b.items(), b.tabPanes('s')[0].loading], [['terminal', 'board', 'a2'], true]);
    b.setActiveTab('s', 'a2');
    b.panes = ['p1', 'p2'];
    b.applyPaneLayout('s', { rev: 1, panes: [{ id: 'p1' }, { id: 'p2' }] });
    assert.deepEqual(b.now(), { tab: 'a2', shown: ['a2', 'p1'] });
    b.addonRequests.clear();
    b.applyAddons('s', list);
    assert.deepEqual([b.now(), b.tabPanes('s')[0].title], [{ tab: 'a2', shown: ['a2', 'p1'] }, 'Ta2']);
  });

  it('keep them too when the panes come last, also when another split takes the focus', () => {
    const b = board({ active: 'a2', pairs: [...pairs, { l: 'board', r: 'a3', f: 'l' }], panes: [], loadedPanes: false, addons: null });
    b.applyAddons('s', { ...list, session: [addon('a2'), addon('a3')] });
    b.setActiveTab('s', 'a3');
    b.setActiveTab('s', 'a2');
    b.panes = ['p1'];
    b.applyPaneLayout('s', { rev: 1, panes: [{ id: 'p1' }] });
    assert.deepEqual(b.now(), { tab: 'a2', shown: ['a2', 'p1'] });
  });

  it('keep a saved split through a change to another one while the panes load', () => {
    const b = board({ active: 'board', pairs: [...pairs, { l: 'board', r: 'a3', f: 'l' }], panes: [], loadedPanes: false, addons: null });
    b.applyAddons('s', { ...list, session: [addon('a2'), addon('a3')] });
    b.unsplitTab('s', 'a3');
    assert.equal(b.panePairs.s.map((p) => `${p.l}|${p.r}`).join(), 'a2|p1');
    b.applyPaneLayout('s', { rev: 1, panes: [] });
    b.unsplitTab('s', 'a3');
    assert.equal(b.panePairs.s, undefined);
  });

  it('go when the loaded list lacks them, as with an older server that sends no place', () => {
    for (const session of [[], [addon('a2', { place: undefined })]]) {
      const b = board({ active: 'a2', addons: { session: [addon('a2')] } });
      b.applyAddons('s', { ...list, session });
      assert.deepEqual([b.now().tab, b.log], ['board', ['unmount a2']]);
    }
  });
});

describe('the place of the Board and Terminal tabs', () => {
  it('is first, then where the user put it, and last when there are fewer tabs', () => {
    assert.deepEqual(board().items(), ['terminal', 'board', 'p1', 'p2']);
    assert.deepEqual(board({ place: 2 }).items(), ['board', 'p1', 'terminal', 'p2']);
    assert.deepEqual(board({ place: 7 }).items(), ['board', 'p1', 'p2', 'terminal']);
    assert.deepEqual(board({ tab: false, place: 2 }).items(), ['board', 'p1', 'p2']);
    assert.deepEqual(board({ available: false }).items(), ['board', 'p1', 'p2']);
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
    await b.movePaneItem(dropOn(b, ...drop));
    return b.items();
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

  it('counts add-ons as tabs, and with a server that saves no tab order the add-ons stay first', async () => {
    const b = board({ addons: { session: [addon('a2')] } });
    assert.deepEqual(await move(b, 'p2', 'a2', false), ['terminal', 'board', 'a2', 'p2', 'p1']);
    assert.deepEqual(b.log, [{ PATCH: ['p2', 'p1'] }]);
    assert.deepEqual(await move(b, 'board', 'a2', true), ['terminal', 'a2', 'board', 'p2', 'p1']);
    const split = board({ pairs: [{ l: 'a2', r: 'p1', f: 'l' }], addons: { session: [addon('a2')] } });
    split.paneDragId = 'p1';
    assert.equal(split.paneDropAction({ target: { closest: (sel) => (sel.includes(',') ? {} : null) } }), null);
  });

  describe('an add-on dragged', () => {
    const tabs = (ids, over) => ({ addons: { global: [addon('a1')], session: [addon('a2')], tabs: ids }, ...over });

    it('goes before, between and after the panes, past Board and Terminal, with one write that is no pane order', async () => {
      const b = board(tabs([]));
      assert.deepEqual(b.items(), ['terminal', 'board', 'a1', 'a2', 'p1', 'p2']);
      assert.deepEqual(await move(b, 'a1', 'p1', true), ['terminal', 'board', 'a2', 'p1', 'a1', 'p2']);
      assert.deepEqual(b.log, [{ PUT: ['a2', 'p1', 'a1', 'p2'] }]);
      assert.deepEqual(await move(b, 'a2', 'p2', true), ['terminal', 'board', 'p1', 'a1', 'p2', 'a2']);
      assert.deepEqual(await move(b, 'a1', 'terminal', false), ['a1', 'terminal', 'board', 'p1', 'p2', 'a2']);
      assert.deepEqual(await move(b, 'p2', 'p1', false), ['a1', 'terminal', 'board', 'p2', 'p1', 'a2']);
      assert.deepEqual(b.log, [{ PATCH: ['p2', 'p1'] }, { PUT: ['a1', 'p2', 'p1', 'a2'] }]);
      await move(b, 'board', 'terminal', false);
      assert.deepEqual(b.log, []);
    });

    it('keeps its place through a closed pane, a new pane and a removed add-on; a new add-on goes first', () => {
      const saved = ['p1', 'a1', 'p2', 'a2', 'p3'];
      const items = (over, more) => board(tabs(saved, { place: 9, boardPlace: 9, ...over, ...more })).items().slice(0, -2);
      assert.deepEqual(items({ panes: ['p1', 'p2', 'p3', 'p4'] }), ['p1', 'a1', 'p2', 'a2', 'p3', 'p4']);
      assert.deepEqual(items({ panes: ['p1', 'p3'] }), ['p1', 'a1', 'a2', 'p3']);
      assert.deepEqual(items({ panes: ['p3'] }), ['a1', 'a2', 'p3']);
      assert.deepEqual(items({ panes: ['p3', 'p2', 'p1'] }), ['p3', 'p2', 'a2', 'p1', 'a1']);
      assert.deepEqual(items({ panes: ['p1', 'p2', 'p3'], addons: { global: [], session: [addon('a2'), addon('a7')], tabs: saved } }), ['a7', 'p1', 'p2', 'a2', 'p3']);
    });

    it('goes past a group and joins none, and a split with one moves as one item', async () => {
      const groups = [{ id: 'g', color: 'blue', ids: ['p1', 'p2'] }];
      const b = board(tabs([], { panes: ['p1', 'p2', 'p3'], groups }));
      assert.deepEqual(await move(b, 'a1', 'p1', true, 'g'), ['terminal', 'board', 'a2', 'p1', 'p2', 'a1', 'p3']);
      assert.equal(dropOn(b, 'a2', 'p1', true, 'g').group, null);
      const split = board(tabs([], { pairs: [{ l: 'a2', r: 'p1', f: 'l' }] }));
      assert.deepEqual(await move(split, 'p1', 'p2', true), ['terminal', 'board', 'a1', 'p2', 'a2|p1']);
      assert.deepEqual(split.log, [{ PATCH: ['p2', 'p1'] }, { PUT: ['a1', 'p2', 'a2', 'p1'] }]);
    });

    it('saves nothing when the pane order is refused, and loads the list again when its own order is', async () => {
      const b = board(tabs([]));
      b.refuse = 'PATCH';
      const was = b.items();
      assert.deepEqual(await move(b, 'p2', 'a1', false), was);
      assert.deepEqual(b.log, [{ PATCH: ['p2', 'p1'] }, 'PATCH refused']);
      b.refuse = 'PUT';
      await move(b, 'a1', 'p2', true);
      await new Promise(setImmediate);
      assert.deepEqual(b.log.slice(1), ['PUT refused', 'fetch add-ons']);
    });
  });

  describe('moved by the CLI, with the plain order saved before the page hears of it', () => {
    const P = ['p1', 'p2', 'p3', 'p4'];
    const group = [{ id: 'g', name: 'G', color: 'blue', ids: ['p1', 'p2'] }];
    async function told(over, paneId, near, after) {
      const moved = (ids) => {
        const rest = ids.filter((id) => id !== paneId);
        rest.splice(rest.indexOf(near) + (after ? 1 : 0), 0, paneId);
        return rest;
      };
      const saved = { panes: P, ...over };
      if (saved.addons?.tabs) {
        const tabs = moved(saved.addons.tabs);
        Object.assign(saved, { addons: { ...saved.addons, tabs }, panes: tabs.filter((id) => id.startsWith('p')) });
      } else saved.panes = moved(saved.panes);
      const b = board(saved);
      await b.handlePaneMoveEvent({ sessionId: 's', paneId, near, after });
      return { items: b.items(), log: b.log, groups: Array.from(b.getPaneGroups('s'), (g) => Array.from(g.ids).join()), active: b.getActivePaneId('s') };
    }

    it('writes nothing when neither tab is in a split or a group', async () => {
      assert.deepEqual((await told({}, 'p1', 'p3', true)).log, []);
      assert.deepEqual((await told({ pairs: [{ l: 'p1', r: 'p2', f: 'l' }] }, 'p4', 'p3', false)).log, []);
    });

    it('takes a split as one tab, on either side of the move', async () => {
      const pairs = [{ l: 'p2', r: 'p3', f: 'l' }];
      assert.deepEqual((await told({ pairs, active: 'p4' }, 'p2', 'p4', true)).items, ['terminal', 'board', 'p1', 'p4', 'p2|p3']);
      const before = await told({ panes: ['p2', 'p1', 'p3', 'p4'], pairs, active: 'p4' }, 'p1', 'p3', false);
      assert.deepEqual([before.items, before.active], [['terminal', 'board', 'p1', 'p2|p3', 'p4'], 'p4']);
      assert.deepEqual((await told({ pairs }, 'p2', 'p3', true)).log, []);
    });

    it('takes a split with the board along, and keeps Board and Terminal in place otherwise', async () => {
      assert.deepEqual((await told({ pairs: [{ l: 'p1', r: 'board', f: 'l' }] }, 'p1', 'p3', true)).items, ['terminal', 'p2', 'p3', 'p1|board', 'p4']);
      assert.deepEqual((await told({ boardPlace: 1, pairs: [{ l: 'p3', r: 'p4', f: 'l' }] }, 'p3', 'p1', false)).items, ['terminal', 'p3|p4', 'board', 'p1', 'p2']);
    });

    it('joins the group it lands in, and leaves its own', async () => {
      const join = await told({ groups: group }, 'p4', 'p1', true);
      assert.deepEqual([join.items, join.groups], [['terminal', 'board', 'p1', 'p4', 'p2', 'p3'], ['p1,p2,p4']]);
      const leave = await told({ groups: group }, 'p1', 'p3', true);
      assert.deepEqual([leave.items, leave.groups], [['terminal', 'board', 'p2', 'p3', 'p1', 'p4'], ['p2']]);
      const first = await told({ groups: [{ ...group[0], ids: ['p2', 'p3'] }] }, 'p3', 'p1', false);
      assert.deepEqual([first.items, first.groups, first.log], [['terminal', 'board', 'p3', 'p1', 'p2', 'p4'], ['p2'], []]);
    });

    it('puts an add-on past the whole group', async () => {
      const addons = { global: [], session: [addon('a2')], tabs: ['p1', 'a2', 'p2', 'p3', 'p4'] };
      const r = await told({ groups: group, addons }, 'a2', 'p1', true);
      assert.deepEqual([r.items, r.groups, r.log], [['terminal', 'board', 'p1', 'p2', 'a2', 'p3', 'p4'], ['p1,p2'], [{ PUT: ['p1', 'p2', 'a2', 'p3', 'p4'] }]]);
    });

    it('saves nothing while the lists are not here', async () => {
      const r = await told({ groups: group, addons: null }, 'p1', 'p3', true);
      assert.deepEqual(r.log, ['fetch add-ons']);
      assert.deepEqual((await told({ groups: group, addons: null }, 'p4', 'p3', true)).log, []);
    });
  });

  it('is beside a group, never in it', async () => {
    const groups = [{ id: 'g', color: 'blue', ids: ['p1', 'p2'] }];
    const b = () => board({ panes: ['p1', 'p2', 'p3'], groups });
    assert.deepEqual(await move(b(), 'board', 'p1', true, 'g'), ['terminal', 'p1', 'p2', 'board', 'p3']);
    assert.deepEqual(await move(b(), 'terminal', 'p2', false, 'g'), ['board', 'terminal', 'p1', 'p2', 'p3']);
  });

  it('is kept when a session with few tabs moves other tabs', async () => {
    const b = board({ place: 7, boardPlace: 5 });
    assert.deepEqual(await move(b, 'p1', 'p2', true), ['p2', 'p1', 'board', 'terminal']);
    assert.deepEqual([b.boardTabPlace, b.terminalTabPlace], [5, 7]);
  });

  it('gives the number keys the order in the row', () => {
    const b = board({ boardPlace: 1 });
    assert.deepEqual(b.items(), ['terminal', 'p1', 'board', 'p2']);
    b.selectPaneByNumber(3);
    assert.equal(b.now().tab, 'board');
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
    const c = board({ active: 'p1', boardPlace: 1 });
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

  it('shows the terminal for an agent in both styles, with no change on a repeat and no focus', () => {
    for (const tab of [true, false]) {
      const b = board({ tab, active: 'p1' });
      for (let i = 0; i < 2; i++) {
        b.handlePaneShowEvent({ sessionId: 's', paneId: 'terminal' });
        assert.deepEqual([b.now().shown, b.wantsTerminal(), b.lastPaneId('s')], [['terminal'], true, 'p1']);
      }
      assert.deepEqual([...b.log], []);
    }
  });

  it('puts the terminal beside a tab, takes it out again, and in Quake style shows it alone', () => {
    const b = board({ active: 'p1' });
    for (let i = 0; i < 2; i++) {
      b.handlePaneShowEvent({ sessionId: 's', paneId: 'terminal', beside: 'p2' });
      assert.deepEqual(b.now().shown, ['terminal', 'p2']);
    }
    b.handlePaneShowEvent({ sessionId: 's', paneId: 'terminal', alone: true });
    assert.deepEqual([b.now(), b.items()], [{ tab: 'terminal', shown: ['terminal'] }, ['terminal', 'board', 'p1', 'p2']]);
    const quake = board({ tab: false });
    quake.handlePaneShowEvent({ sessionId: 's', paneId: 'terminal', beside: 'p2' });
    assert.deepEqual(quake.now().shown, ['terminal']);
  });

  it('offers the terminal of another session in a toast', () => {
    const b = board();
    const toasts = [];
    Object.assign(b, { sessionCardOf: () => ({ name: 'api' }), showToast: (text) => toasts.push(text) });
    b.handlePaneShowEvent({ sessionId: 'x', paneId: 'terminal' });
    assert.deepEqual([toasts, [...b.modes]], [['The terminal of api is ready to view'], ['x']]);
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
      pushTerminalClaims() {}, paneTitle: (p) => p.id, escapeHtml: String, PANE_ICONS: { shell: '', board: '' }, TERMINAL_MARKS: {}, terminalMark: () => null, terminalTabTip: () => (b.runningTerminals.has('s') ? 'Terminal' : 'Resume in terminal'), currentTasks: [], updateScrollFades() {},
    });
    vm.runInContext(fn('renderPaneTabs'), b);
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

  it('has no Terminal tab in Quake style', () => {
    assert.doesNotMatch(strip({ panes: [], tab: false }).html, /data-pane="terminal"/);
  });
});

describe('the mark on the Terminal tab', () => {
  function page(session = {}, report, shown = false) {
    const ctx = {
      sessions: [{ id: 's', ...session }], trustWaiting: new Set(), runningTerminals: new Set(['s']),
      reportedStatus: new Map(report ? [['s', report]] : []), currentSessionId: 's', wantsTerminal: () => shown, syncTerminalTab() {},
      document: { querySelector: () => null }, CSS: { escape: String }, apiPath: String.raw, api: async () => {}, renderSessionViews() {},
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
