// What a post does to the card (docs/show.md, Posts and the view).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const rail = require('../public/rail');
const fnSource = (name) => new RegExp(`^(?:async )?function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(app)[0];
const constSource = (name) => new RegExp(`^const ${name} =[\\s\\S]*?;$`, 'm').exec(app)[0];

const FUNCTIONS = [
  'onShowPosted', 'postOpensCard', 'rememberShowPost', 'markShowPost', 'showCardInView', 'seeShowCard', 'loadShowPosts', 'setShowView',
  'saveShowView', 'resetShowPosts', 'dropShowPost', 'onShowRemoved', 'onShowCleared', 'syncShowCard', 'renderShow', 'drawShowCard',
  'showTicksHtml', 'openShowCard', 'openCardHere', 'saveRail', 'cardItem', 'dockActivePane', 'itemShowing', 'openRailItem', 'dockRailCommand', 'closeRailPanel', 'dockOnScreen', 'railOwner',
  'railOnScreen', 'setRailPeekTimer', 'openRailPeek', 'dropRailPeek', 'endRailPeek', 'keepRailPeek', 'leaveRailTo', 'takeSessionRail', 'movedTerminalOf', 'rememberTerminalIds', 'forgetEndedTerminals', 'setRunningTerminals',
];

function element() {
  const classes = new Set();
  const el = {
    classes, style: {}, firstChild: {}, hidden: false, innerHTML: '', offsetWidth: 0,
    classList: {
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
    },
    replaceChildren() {},
  };
  const inner = new Map();
  el.querySelector = (s) => inner.get(s) || inner.set(s, element()).get(s);
  return el;
}

const post = (id) => ({ id, title: id.toUpperCase(), updatedAt: '1' });

// A board that shows terminal t1 of session s1. `view` is the saved view, `posts` the server's list.
async function board({ view, posts = ['p1', 'p2'], terminals = { s1: 't1', s2: 't2' }, views = {}, others = [], tabStyle = false, terminalUp = true } = {}) {
  const els = { 'show-card': element(), 'show-reopen': element(), 'terminal-host': element() };
  const server = { t1: { sessionId: 's1', posts: posts.map(post) }, t2: { sessionId: 's2', posts: others.map(post) } };
  const bodies = [];
  const saved = [];
  const ctx = vm.createContext({
    showState: { terminalId: null, sessionId: null, posts: [], idx: 0, marked: {}, rendered: null, opening: null, listSeq: 0, listDone: 0 },
    ...rail,
    RAILS_KEY: 'rails',
    rails: { ...(view && { t1: view }), ...views },
    terminalIds: new Map(Object.entries(terminals)),
    runningTerminals: new Set(Object.keys(terminals)),
    addons: [{ id: 'a1' }],
    currentSessionId: 's1',
    onScreen: true,
    terminalUp,
    terminalFinish: new Map(),
    railDrawn: '',
    railTab: null,
    dockExpanded: false,
    paneLayouts: new Map(),
    store: { writeJson: (k, v) => saved.push([k, structuredClone(v)]) },
    document: { getElementById: (id) => els[id] },
    ResizeObserver: class { observe() {} disconnect() {} },
    apiPath: (s, ...v) => s.reduce((a, p, i) => a + p + (v[i] ?? ''), ''),
    escapeHtml: String,
    structuredClone,
  });
  Object.assign(ctx, {
    isOnScreen: () => ctx.onScreen,
    wantsTerminal: () => ctx.terminalUp && ctx.runningTerminals.has(ctx.currentSessionId),
    terminalInView: () => ctx.wantsTerminal(),
    hasTerminalTab: () => tabStyle,
    paneSessionId: () => ctx.currentSessionId,
    shownPaneSplit: () => null,
    placeShowCard() {},
    paneSplitBox: null,
    railBox: element(),
    sidePanels: () => ({}),
    clearTimeout,
    closeSidePanels: () => false,
    dockItems: () => ctx.addons,
    getJson: async (url) => structuredClone(server[/terminals\/(\w+)\//.exec(url)[1]]),
    showCardEl: () => els['show-card'],
    renderShowBody: (p) => {
      ctx.showState.rendered = { id: p.id, updatedAt: p.updatedAt };
      bodies.push(p.id);
    },
    showHeaderHtml: () => '',
    showExpanded: () => false,
    renderDockRail() {},
    setShowReview() {},
    layoutShow() {},
    syncAsk() {},
    loadTerminals: async () => {},
    noteRunningTerminals: (ids) => { ctx.runningTerminals = new Set(ids); },
    markOpenSessionRead() {},
    setTrustWaiting() {},
    syncTerminalTab() {},
    pushTerminalClaims() {},
    renderSessionViews() {},
    renderActivityChip() {},
    refreshInboxCount() {},
    fetchSessions: async () => {},
    sessions: [],
    ibRows: null,
  });
  vm.runInContext(
    [
      'let showHostObserver = null, railPeek = null, railPeekCard = null, railPeekTimer = null;',
      ...['railOf', 'railIds', 'cardChosen', 'cardOpen', 'cardPlaced', 'railWanted', 'hasShowMarks', 'terminalMoved'].map(constSource),
      ...FUNCTIONS.map(fnSource),
      'Object.assign(this, { dockOnScreen, openRailPeek, endRailPeek, keepRailPeek });',
    ].join('\n'),
    ctx,
  );
  const settle = () => new Promise((r) => setImmediate(r));
  ctx.syncShowCard();
  await settle();
  const b = {
    ctx, els, bodies, saved, settle,
    state: ctx.showState,
    selected: () => ctx.showState.posts[ctx.showState.idx]?.id,
    marks: () => ({ ...ctx.showState.marked }),
    savedView: (tid) => structuredClone(ctx.rails[tid]),
    flags: () => {
      const { collapsed, docked } = ctx.showState;
      return { open: ctx.rails.t1.open, collapsed: !!collapsed, docked: !!docked };
    },
    // The server stores the post, then every page gets the event.
    async post(id, { tid = 't1', sessionId = server[tid].sessionId } = {}) {
      if (server[tid].sessionId !== sessionId) server[tid] = { sessionId, posts: [] };
      const { posts: list } = server[tid];
      const at = list.findIndex((p) => p.id === id);
      const replaced = at >= 0;
      if (replaced) list[at] = { ...list[at], updatedAt: `${list[at].updatedAt}+` };
      else list.push(post(id));
      await ctx.onShowPosted({ terminalId: tid, sessionId, id, replaced, count: list.length });
      await settle();
    },
    async empty() {
      server.t1.posts = [];
      ctx.onShowCleared({ terminalId: 't1', sessionId: 's1' });
      await settle();
    },
  };
  return b;
}

const OPEN = { open: 'show', post: 'p1' };
const NOTHING = { open: 'show', collapsed: false, docked: false };

describe('a post while the card is in view', () => {
  for (const [name, view] of [['floating', OPEN], ['docked', { ...OPEN, docked: true }]]) {
    it(`keeps the ${name} card and marks the new one`, async () => {
      const b = await board({ view });
      await b.post('p3');
      assert.equal(b.selected(), 'p1');
      assert.deepEqual(b.marks(), { p3: 'new' });
      assert.deepEqual(b.bodies, ['p1']);
      assert.match(b.els['show-card'].querySelector('.show-ticks').innerHTML, /show-tick dot" data-go="2" title="P3 · new"/);
    });
  }

  it('keeps the card and marks an updated one', async () => {
    const b = await board({ view: OPEN });
    await b.post('p2');
    assert.equal(b.selected(), 'p1');
    assert.deepEqual(b.marks(), { p2: 'updated' });
  });

  it('loads the card again, with no mark, when it is the one that changed', async () => {
    const b = await board({ view: OPEN });
    await b.post('p1');
    assert.deepEqual(b.bodies, ['p1', 'p1']);
    assert.deepEqual(b.marks(), {});
  });

  it('keeps a new card new when its file is saved', async () => {
    const b = await board({ view: OPEN });
    await b.post('p3');
    await b.post('p3');
    assert.deepEqual(b.marks(), { p3: 'new' });
  });

  it('marks both of two posts that come together', async () => {
    const b = await board({ view: OPEN });
    await Promise.all([b.post('p3'), b.post('p4')]);
    assert.equal(b.selected(), 'p1');
    assert.deepEqual(b.marks(), { p3: 'new', p4: 'new' });
  });

  it('clears the mark when the user goes to the card', async () => {
    const b = await board({ view: OPEN });
    await b.post('p3');
    b.state.idx = 2;
    b.ctx.renderShow();
    assert.deepEqual(b.marks(), {});
    assert.equal(b.savedView('t1').marked, undefined);
  });

  it('after /clear shows the first post of the new session in the open card', async () => {
    const b = await board({ view: { ...OPEN, docked: true } });
    await b.post('n1', { sessionId: 's9' });
    assert.equal(b.selected(), 'n1');
    assert.deepEqual(b.flags(), { ...NOTHING, docked: true });
    assert.deepEqual(b.marks(), {});
  });
});

describe('a post while the card is not in view', () => {
  for (const [name, view, flags] of [
    ['closed', { ...OPEN, open: null }, { ...NOTHING, open: null }],
    ['closed and docked', { ...OPEN, open: null, docked: true }, { open: null, collapsed: false, docked: true }],
    ['collapsed', { ...OPEN, collapsed: true }, { ...NOTHING, collapsed: true }],
  ]) {
    for (const [what, id, mark] of [['new', 'p3', 'new'], ['updated', 'p2', 'updated']]) {
      if (name === 'collapsed' && what === 'new') continue;
      it(`selects the ${what} card and leaves the card ${name}`, async () => {
        const b = await board({ view });
        await b.post(id);
        assert.equal(b.selected(), id);
        assert.deepEqual(b.flags(), flags);
        assert.deepEqual(b.marks(), { [id]: mark });
        assert.deepEqual(b.bodies, []);
      });
    }
  }

  it('marks the reopen chip of a closed card until the user opens it', async () => {
    const b = await board({ view: { ...OPEN, open: null } });
    const chip = b.els['show-reopen'];
    await b.post('p3');
    assert.equal(chip.hidden, false);
    assert.ok(chip.classes.has('dot'));
    b.ctx.openShowCard();
    b.ctx.renderShow();
    assert.equal(b.selected(), 'p3');
    assert.deepEqual(b.marks(), {});
    assert.ok(!chip.classes.has('dot'));
  });

  it('leaves an add-on in the dock', async () => {
    const b = await board({ view: { ...OPEN, docked: true } });
    b.ctx.dockRailCommand('a1');
    await b.post('p3');
    assert.equal(b.ctx.dockOnScreen(), 'a1');
    assert.equal(b.selected(), 'p3');
    assert.deepEqual(b.marks(), { p3: 'new' });
    b.ctx.dockRailCommand('show');
    assert.equal(b.ctx.dockOnScreen(), 'show');
    assert.deepEqual(b.marks(), {});
  });

  it('opens a collapsed card on the first click on the rail', async () => {
    const b = await board({ view: { ...OPEN, collapsed: true } });
    await b.post('p1');
    assert.equal(b.state.collapsed, true);
    b.ctx.dockRailCommand('show');
    assert.deepEqual(b.flags(), NOTHING);
    assert.deepEqual(b.marks(), {});
    b.ctx.dockRailCommand('show');
    assert.equal(b.ctx.dockOnScreen(), null);
  });

  it('selects it on a page off screen, and clears the mark when the page is back', async () => {
    const b = await board({ view: OPEN });
    b.ctx.onScreen = false;
    await b.post('p3');
    assert.equal(b.selected(), 'p3');
    assert.deepEqual(b.marks(), { p3: 'new' });
    b.ctx.onScreen = true;
    b.ctx.seeShowCard();
    assert.deepEqual(b.marks(), {});
  });

});

describe('a new card while the card is collapsed', () => {
  const COLLAPSED = { ...OPEN, collapsed: true };

  for (const docked of [false, true]) {
    it(`opens on it, ${docked ? 'docked' : 'floating'} as it was`, async () => {
      const b = await board({ view: { ...COLLAPSED, docked } });
      await b.post('p3');
      assert.equal(b.selected(), 'p3');
      assert.deepEqual(b.flags(), { ...NOTHING, docked });
      assert.deepEqual(b.marks(), {});
      assert.deepEqual(b.bodies, ['p3']);
    });
  }

  it('stays collapsed when the user collapses it before the file is saved', async () => {
    const b = await board({ view: COLLAPSED });
    await b.post('p3');
    b.state.collapsed = true;
    b.ctx.renderShow();
    await b.post('p3');
    assert.equal(b.state.collapsed, true);
    assert.deepEqual(b.marks(), { p3: 'updated' });
  });

  it('opens when the save, or an update of another card, overtakes the list of the new card', async () => {
    for (const next of ['p3', 'p1']) {
      const b = await board({ view: COLLAPSED });
      await Promise.all([b.post('p3'), b.post(next)]);
      assert.equal(b.selected(), 'p3', next);
      assert.deepEqual(b.flags(), NOTHING, next);
    }
  });

  it('opens on the last of two that come together', async () => {
    const b = await board({ view: COLLAPSED });
    await Promise.all([b.post('p3'), b.post('p4')]);
    assert.equal(b.selected(), 'p4');
    assert.deepEqual(b.marks(), { p3: 'new' });
  });

  it('opens off screen too, and keeps the mark until the page is back', async () => {
    const b = await board({ view: COLLAPSED });
    b.ctx.onScreen = false;
    await b.post('p3');
    assert.deepEqual(b.flags(), NOTHING);
    assert.deepEqual(b.marks(), { p3: 'new' });
    b.ctx.onScreen = true;
    b.ctx.seeShowCard();
    assert.deepEqual(b.marks(), {});
  });
});

describe('the first card of a session', () => {
  it('opens', async () => {
    const b = await board({ posts: [] });
    await b.post('p1');
    assert.deepEqual(b.flags(), NOTHING);
    assert.deepEqual(b.bodies, ['p1']);
  });

  it('opens after the user closed the card and removed every post', async () => {
    const b = await board({ view: { ...OPEN, open: null, docked: true }, posts: ['p1'] });
    await b.empty();
    await b.post('p3');
    assert.deepEqual(b.flags(), { ...NOTHING, docked: true });
  });

  it('opens after an add-on was opened and closed', async () => {
    const b = await board({ posts: [] });
    b.ctx.dockRailCommand('a1');
    b.ctx.dockRailCommand('a1');
    assert.equal(b.ctx.dockOnScreen(), null);
    await b.post('p1');
    assert.deepEqual(b.flags(), NOTHING);
  });

  it('leaves an add-on in the dock', async () => {
    const b = await board({ posts: [] });
    b.ctx.dockRailCommand('a1');
    await b.post('p1');
    assert.equal(b.ctx.dockOnScreen(), 'a1');
    assert.deepEqual(b.marks(), { p1: 'new' });
  });
});

describe('a post to a terminal that is not on screen', () => {
  it('leaves the saved view closed, and saves the card and its mark', async () => {
    const b = await board({ view: OPEN, views: { t2: { open: null, docked: true, post: 'q0' } }, others: ['q0'] });
    await b.post('q1', { tid: 't2' });
    assert.deepEqual(b.savedView('t2'), { open: null, docked: true, post: 'q1', marked: { q1: 'new' } });
    assert.equal(b.selected(), 'p1');
    assert.deepEqual(b.marks(), {});
  });

  it('opens the saved view on a new card, and not on an update', async () => {
    const views = { t2: { open: 'show', collapsed: true, docked: true, post: 'q0' } };
    const b = await board({ view: OPEN, views, others: ['q0'] });
    await b.post('q0', { tid: 't2' });
    assert.deepEqual(b.savedView('t2'), { open: 'show', collapsed: true, docked: true, post: 'q0', marked: { q0: 'updated' } });
    await b.post('q1', { tid: 't2' });
    assert.deepEqual(b.savedView('t2'), { open: 'show', docked: true, post: 'q1', marked: { q0: 'updated', q1: 'new' } });
    assert.equal(b.selected(), 'p1');
  });

  it('opens on the first card, unless an add-on is in its place', async () => {
    const b = await board({ view: OPEN });
    await b.post('q1', { tid: 't2' });
    assert.deepEqual(b.savedView('t2'), { open: 'show', post: 'q1', marked: { q1: 'new' } });
    const c = await board({ view: OPEN, views: { t2: { open: 'a1' } } });
    await c.post('q1', { tid: 't2' });
    assert.deepEqual(c.savedView('t2'), { open: 'a1', post: 'q1', marked: { q1: 'new' } });
  });

  it('shows the mark when the user goes to that session', async () => {
    const b = await board({ view: OPEN, views: { t2: { open: null } }, others: ['q0'] });
    await b.post('q1', { tid: 't2' });
    b.ctx.currentSessionId = 's2';
    b.ctx.syncShowCard();
    await b.settle();
    assert.equal(b.selected(), 'q1');
    assert.equal(b.savedView('t2').open, null);
    assert.deepEqual(b.marks(), { q1: 'new' });
    b.ctx.dockRailCommand('show');
    assert.deepEqual(b.savedView('t2'), { open: 'show', post: 'q1' });
  });

  it('counts the terminal behind another tab as not on screen', async () => {
    const b = await board({ view: OPEN });
    b.ctx.terminalUp = false;
    b.ctx.syncShowCard();
    await b.post('p3');
    assert.deepEqual(b.savedView('t1'), { open: 'show', post: 'p3', marked: { p3: 'new' } });
    b.ctx.terminalUp = true;
    b.ctx.syncShowCard();
    await b.settle();
    assert.equal(b.selected(), 'p3');
    assert.deepEqual(b.marks(), {});
  });

  it('keeps the mark of a post whose list was still loading when the user left', async () => {
    const b = await board({ view: { ...OPEN, open: null } });
    const posting = b.post('p3');
    b.ctx.currentSessionId = 's2';
    b.ctx.syncShowCard();
    await posting;
    assert.deepEqual(b.savedView('t1'), { open: null, post: 'p3', marked: { p3: 'new' } });
  });

  it('writes nothing when neither the card nor a mark changed', async () => {
    const b = await board({ view: OPEN });
    await b.post('q1', { tid: 't2' });
    const n = b.saved.length;
    await b.post('q1', { tid: 't2' });
    assert.equal(b.saved.length, n);
  });
});

describe('the marks', () => {
  it('drop the posts that are gone from the list', async () => {
    const b = await board({ view: { open: null, post: 'p1', marked: { p2: 'updated', gone: 'new' } } });
    assert.deepEqual(b.marks(), { p2: 'updated' });
    b.ctx.onShowRemoved({ terminalId: 't1', sessionId: 's1', id: 'p2' });
    assert.deepEqual(b.marks(), {});
  });
});

describe('the rail on a tab without the terminal, Tab style', () => {
  const away = (over) => board({ tabStyle: true, terminalUp: false, ...over });
  const go = async (b, terminal) => {
    b.ctx.terminalUp = terminal;
    b.ctx.syncShowCard();
    await b.settle();
  };

  it('shows a docked card and an add-on, and not a floating card', async () => {
    assert.equal((await away({ view: { ...OPEN, docked: true } })).ctx.dockOnScreen(), 'show');
    assert.equal((await away({ view: { open: 'a1' } })).ctx.dockOnScreen(), 'a1');
    const b = await away({ view: OPEN });
    assert.deepEqual([b.ctx.dockOnScreen(), b.bodies], [null, []]);
    await go(b, true);
    assert.deepEqual([b.ctx.dockOnScreen(), b.bodies], ['show', ['p1']]);
  });

  it('opens the card on a click on the rail in the way last used', async () => {
    for (const docked of [false, true]) {
      const b = await away({ view: { ...OPEN, open: null, docked } });
      b.ctx.dockRailCommand('show');
      assert.deepEqual([b.ctx.dockOnScreen(), b.flags()], ['show', { ...NOTHING, docked }]);
      await go(b, true);
      await go(b, false);
      assert.equal(b.ctx.dockOnScreen(), 'show');
    }
  });

  it('keeps a card opened over the terminal, by a click or a post, off the other tabs', async () => {
    const b = await away({ view: OPEN });
    b.ctx.dockRailCommand('show');
    b.ctx.dockRailCommand('show');
    await go(b, true);
    b.ctx.dockRailCommand('show');
    await go(b, false);
    assert.equal(b.ctx.dockOnScreen(), null);
    const c = await away({ view: { ...OPEN, collapsed: true, away: true } });
    await c.post('p3');
    assert.equal(c.ctx.dockOnScreen(), null);
    await go(c, true);
    assert.equal(c.ctx.dockOnScreen(), 'show');
    await go(c, false);
    assert.equal(c.ctx.dockOnScreen(), null);
  });

  it('opens a collapsed docked card on a new post only when the terminal shows', async () => {
    const b = await away({ view: { ...OPEN, docked: true, collapsed: true } });
    await b.post('p3');
    assert.deepEqual([b.ctx.dockOnScreen(), b.marks(), b.bodies], [null, { p3: 'new' }, []]);
    await go(b, true);
    assert.deepEqual([b.ctx.dockOnScreen(), b.selected(), b.marks()], ['show', 'p3', {}]);
  });

  it('keeps the rail of a session with no terminal, without the server', async () => {
    const b = await away({ terminals: {}, views: { 's:s1': { open: 'a1' } } });
    assert.deepEqual([b.ctx.railOwner(), b.ctx.dockOnScreen(), b.state.sessionId], ['s:s1', 'a1', null]);
    b.ctx.dockRailCommand('a1');
    assert.equal(b.savedView('s:s1').open, null);
  });

  it('goes on with the open add-on when a terminal starts and when it ends', async () => {
    const b = await away({ terminals: {}, views: { 's:s1': { open: 'a1', last: 'a1' } } });
    b.ctx.runningTerminals.add('s1');
    b.ctx.rememberTerminalIds([{ id: 's1', terminalId: 't1' }]);
    await go(b, true);
    assert.deepEqual([b.ctx.railOwner(), b.ctx.dockOnScreen(), b.savedView('s:s1')], ['t1', 'a1', undefined]);
    b.ctx.runningTerminals.clear();
    b.ctx.forgetEndedTerminals();
    await go(b, false);
    assert.deepEqual([b.ctx.railOwner(), b.ctx.dockOnScreen()], ['s:s1', 'a1']);
  });

  it('leaves nothing on the old session when /clear moves its terminal to a new one', async () => {
    const b = await away({ view: { open: 'a1', last: 'a1' } });
    b.ctx.rememberTerminalIds([{ id: 's2', terminalId: 't1' }]);
    assert.deepEqual([b.savedView('s:s1'), b.savedView('t1').open], [undefined, 'a1']);
  });

  // The list and the terminal's own message come over two connections, so either can be first.
  for (const [first, told] of [['message', (b) => b.ctx.terminalIds.set('s2', 't1')], ['list', () => {}]]) {
    it(`keeps the add-on open until the page shows the session that /clear made, with the ${first} first`, async () => {
      const b = await away({ view: { open: 'a1', last: 'a1' }, terminals: { s1: 't1' } });
      told(b);
      b.ctx.setRunningTerminals(['s2'], [], {}, ['t1']);
      assert.deepEqual([b.ctx.railOwner(), b.ctx.dockOnScreen(), b.savedView('s:s1')], ['t1', 'a1', undefined]);
      b.ctx.currentSessionId = 's2';
      b.ctx.syncShowCard();
      assert.deepEqual([b.ctx.railOwner(), b.ctx.dockOnScreen()], ['t1', 'a1']);
      b.ctx.currentSessionId = 's1';
      b.ctx.syncShowCard();
      assert.deepEqual([b.ctx.railOwner(), b.ctx.dockOnScreen()], ['s:s1', null]);
    });
  }

  it('leaves the card with the terminal when it ends', async () => {
    const b = await away({ view: { ...OPEN, docked: true } });
    b.ctx.runningTerminals.clear();
    b.ctx.rememberTerminalIds([]);
    await go(b, false);
    assert.deepEqual([b.savedView('s:s1').open, b.ctx.dockOnScreen()], [null, null]);
  });
});

describe('a peek at the card from the rail', () => {
  const view = { open: null, last: 'show', post: 'p1', collapsed: true };

  it('docks the card without a change of its record', async () => {
    const b = await board({ view });
    const before = b.savedView('t1');
    b.ctx.openRailPeek();
    assert.deepEqual([b.ctx.dockOnScreen(), b.state.docked, b.state.collapsed, b.bodies], ['show', true, false, ['p1']]);
    assert.deepEqual(b.savedView('t1'), before);
    b.ctx.endRailPeek();
    assert.deepEqual([b.ctx.dockOnScreen(), b.state.docked, b.state.collapsed], [null, false, true]);
    assert.deepEqual(b.savedView('t1'), before);
  });

  it('only marks a new card', async () => {
    const b = await board({ view });
    b.ctx.openRailPeek();
    await b.post('p3');
    assert.deepEqual([b.selected(), b.marks()], ['p1', { p3: 'new' }]);
    b.ctx.endRailPeek();
    assert.equal(b.ctx.dockOnScreen(), null);
  });

  it('opens it for real in the way it was last used', async () => {
    const b = await board({ view });
    b.ctx.openRailPeek();
    b.ctx.keepRailPeek();
    b.ctx.renderShow();
    assert.deepEqual(b.flags(), NOTHING);
  });
});
