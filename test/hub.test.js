const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('fs');
const path = require('path');
const vm = require('vm');
const { claimSig, handsBack } = require('../public/terminal-frame.js');

const HUB = 'http://localhost:3540';
const read = (file) => readFileSync(path.join(__dirname, '..', file), 'utf8');

// Runs the vendored SDK and the page's HUB_INTEGRATION region against stub browser globals.
async function loadShim({ enabled = true, costUrl = null, marketplaceUrl = null, memoryUrl = null } = {}) {
  const region = /\/\/ #region HUB_INTEGRATION\n([\s\S]*?)\/\/ #endregion/.exec(read('public/app.js'))[1];
  const listeners = { keydown: [], message: [], click: [], load: [] };
  const on = (type, fn) => listeners[type]?.push(fn);
  const posted = [];
  const opened = [];
  const timers = [];
  const calls = [];
  const hubSettings = [];
  let light = false;
  const body = { classList: { contains: () => light }, dataset: {}, style: { setProperty() {}, removeProperty() {} } };
  const parent = { postMessage: (message, origin) => posted.push({ message, origin }) };
  const context = vm.createContext({
    parent,
    top: parent,
    URL,
    URLSearchParams,
    console,
    document: { readyState: 'complete', addEventListener: on, getElementById: () => null, body },
    addEventListener: on,
    fetch: async () => ({ json: async () => ({ enabled, url: enabled ? HUB : null }) }),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: (fn) => timers.push(fn),
    clearTimeout() {},
    open: (...args) => opened.push(args),
    appConfig: { costUrl, marketplaceUrl, memoryUrl },
    onHubActive: (active) => calls.push(['active', active]),
    pushTerminalClaims() {},
    applyHubSettings: (s) => hubSettings.push({ ...s }),
    openBlockTab: (...a) => calls.push(['block', ...a]),
    openSessionFromOutside: (...a) => calls.push(['open', ...a]),
    sessions: [],
    trustWaiting: new Set(),
    currentSessionId: null,
    isSessionActive: (s) => !!s.live,
    filterProject: 'C:/p',
    filterByProject: (p) => calls.push(['filter', p]),
    setColorTheme: (id) => {
      body.dataset.colorTheme = id;
      calls.push(['color', id]);
    },
    toggleTheme: () => {
      light = !light;
      calls.push(['toggle', light ? 'light' : 'dark']);
    },
    MutationObserver: class {
      observe() {}
    },
  });
  context.window = context;
  vm.runInContext(read('test/vendor/claude-hub-sdk.js'), context);
  vm.runInContext(region, context);
  const app = read('public/app.js');
  const probeKeys = /^const TERMINAL_PROBE_KEYS = [\s\S]*?^\];/m.exec(app)[0];
  const claims = /^function terminalClaims\(\) \{[\s\S]*?^\}/m.exec(app)[0];
  vm.runInContext(`const terminalShortcut = () => false;\n${probeKeys}\n${claims}`, context);
  await new Promise((r) => setImmediate(r));

  return {
    calls,
    hubSettings,
    context,
    hub: vm.runInContext('hub', context),
    terminalKeeps: (init) => {
      const claimed = new Set(context.terminalClaims().map(claimSig));
      const forward = new Set(vm.runInContext('hub.forwardCombos()', context));
      const e = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...init };
      return !handsBack(claimed, forward, context.ClaudeHub.comboOf, e);
    },
    opened,
    endWait: () => {
      for (const fn of timers.splice(0)) fn();
    },
    sent: () => posted.map((p) => p.message),
    press(init) {
      const before = posted.length;
      let prevented = false;
      const e = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, code: '', ...init };
      e.preventDefault = () => {
        prevented = true;
      };
      for (const fn of listeners.keydown) fn(e);
      const sent = posted.slice(before).filter((p) => p.message.type === 'hub:keydown');
      return sent.length === 1 && prevented;
    },
    receive(data, { source = parent, origin = HUB } = {}) {
      for (const fn of listeners.message) fn({ data, source, origin });
    },
  };
}

const KEYS = ['ctrl+alt+p', 'ctrl+alt+w', 'ctrl+alt+ArrowLeft', 'ctrl+alt+ArrowRight', 'alt+1', 'alt+2'];
const welcome = (actions) => ({ type: 'hub:welcome', protocol: 1, forward: KEYS, themes: [], actions });

describe('hub key forwarding', () => {
  it('forwards nothing until welcome', async () => {
    const shim = await loadShim();
    assert.equal(shim.press({ ctrlKey: true, altKey: true, key: 'p', code: 'KeyP' }), false);
    assert.equal(shim.press({ altKey: true, key: '1', code: 'Digit1' }), false);
  });

  it('forwards only the listed combos after welcome', async () => {
    const shim = await loadShim();
    shim.receive(welcome([]));
    assert.equal(shim.press({ ctrlKey: true, altKey: true, key: 'p', code: 'KeyP' }), true);
    assert.equal(shim.press({ ctrlKey: true, altKey: true, key: 'ArrowRight', code: 'ArrowRight' }), true);
    assert.equal(shim.press({ altKey: true, key: '2', code: 'Digit2' }), true);
    assert.equal(shim.press({ ctrlKey: true, altKey: true, key: 'q', code: 'KeyQ' }), false);
    assert.equal(shim.press({ ctrlKey: true, altKey: true, key: 'n', code: 'KeyN' }), false);
    assert.equal(shim.press({ altKey: true, key: '3', code: 'Digit3' }), false);
    assert.equal(shim.press({ ctrlKey: true, altKey: true, shiftKey: true, key: 'P', code: 'KeyP' }), false);
  });

  it('names macOS composed characters by the physical key', async () => {
    const shim = await loadShim();
    shim.receive(welcome([]));
    assert.equal(shim.press({ ctrlKey: true, altKey: true, key: 'π', code: 'KeyP' }), true);
    assert.equal(shim.press({ altKey: true, key: '¡', code: 'Digit1' }), true);
  });

  it('keeps an AltGr character in the app and the terminal', async () => {
    const shim = await loadShim();
    shim.receive(welcome([]));
    const altGr = { ctrlKey: true, altKey: true, key: 'ł', code: 'KeyP', getModifierState: (m) => m === 'AltGraph' };
    assert.equal(shim.press(altGr), false);
    assert.equal(shim.terminalKeeps(altGr), true);
  });

  it('ignores a welcome from another origin or frame', async () => {
    const shim = await loadShim();
    shim.receive(welcome([]), { origin: 'http://evil.example' });
    shim.receive(welcome([]), { source: {} });
    assert.equal(shim.press({ ctrlKey: true, altKey: true, key: 'p', code: 'KeyP' }), false);
  });

  it('hands the terminal back only the keys the hub gets', async () => {
    const shim = await loadShim();
    shim.receive(welcome([]));
    assert.equal(shim.terminalKeeps({ ctrlKey: true, altKey: true, key: 'p', code: 'KeyP' }), false);
    assert.equal(shim.terminalKeeps({ ctrlKey: true, altKey: true, key: 'n', code: 'KeyN' }), true);
    assert.equal(shim.terminalKeeps({ ctrlKey: true, key: 'l', code: 'KeyL' }), true);
    // AZERTY: Ctrl+Alt+Q sits where a US keyboard has A.
    assert.equal(shim.terminalKeeps({ ctrlKey: true, altKey: true, key: 'q', code: 'KeyA' }), true);
    assert.equal(shim.terminalKeeps({ ctrlKey: true, altKey: true, key: 'w', code: 'KeyZ' }), false);
    const alone = await loadShim({ enabled: false });
    assert.equal(alone.terminalKeeps({ ctrlKey: true, altKey: true, key: 'p', code: 'KeyP' }), true);
  });

  it('forwards nothing standalone', async () => {
    const shim = await loadShim({ enabled: false });
    assert.equal(shim.press({ ctrlKey: true, altKey: true, key: 'q', code: 'KeyQ' }), false);
  });
});

describe('hub settings', () => {
  it('applies the settings from welcome and from each change', async () => {
    const shim = await loadShim();
    shim.receive({ ...welcome([]), settings: { zenCentered: true } });
    shim.receive({ type: 'hub:settings', settings: { zenCentered: false } });
    assert.deepEqual(shim.hubSettings, [{ zenCentered: true }, { zenCentered: false }]);
  });

  it('keeps the defaults with no hub', async () => {
    const shim = await loadShim({ enabled: false });
    assert.deepEqual(shim.hubSettings, []);
  });
});

describe('hub state', () => {
  it('applies the project, theme and active state, and skips the project it already shows', async () => {
    const shim = await loadShim();
    shim.receive(welcome([]));
    const event = (topic, payload) => shim.receive({ type: 'hub:event', topic, payload });
    event('project.changed', { project: 'C:/p', encoded: 'C--p', name: 'p' });
    event('project.changed', { project: 'C:/q', encoded: 'C--q', name: 'q' });
    event('project.changed', null);
    event('theme.changed', { theme: 'light', colorTheme: 'nord' });
    shim.receive({ type: 'hub:active', active: false });
    assert.deepEqual(shim.calls, [['filter', 'C:/q'], ['color', 'nord'], ['toggle', 'light'], ['active', false]]);
    const hello = shim.sent().find((m) => m.type === 'hub:hello');
    assert.deepEqual([...hello.subscribes].sort(), ['project.changed', 'theme.changed']);
  });

  it('ignores the v0 project and theme messages', async () => {
    const shim = await loadShim();
    shim.receive({ type: 'hub:project', project: 'C:/q', encoded: 'C--q', name: 'q' });
    shim.receive({ type: 'hub:theme', theme: 'light', colorTheme: 'nord' });
    assert.deepEqual(shim.calls, []);
  });
});

describe('session.changed', () => {
  const show = (shim, id) => {
    shim.context.currentSessionId = id;
    vm.runInContext('publishSession()', shim.context);
    shim.endWait();
  };
  const published = (shim) => JSON.parse(JSON.stringify(shim.sent().filter((m) => m.type === 'hub:publish')));

  it('publishes each new session once, a placeholder only once it is real, and null for none', async () => {
    const shim = await loadShim();
    shim.receive(welcome([]));
    shim.context.sessions = [
      { id: 's1', project: 'C:/p', name: 'one', gitBranch: 'main', live: true },
      { id: 's2', project: 'C:/q' },
      { id: 'new', placeholder: true },
    ];
    show(shim, 's1');
    show(shim, 's1');
    show(shim, 'new');
    vm.runInContext("cliOpenedId = 's2'", shim.context);
    show(shim, 's2');
    show(shim, null);
    assert.deepEqual(published(shim), [
      {
        type: 'hub:publish',
        topic: 'session.changed',
        payload: { sessionId: 's1', project: 'C:/p', name: 'one', gitBranch: 'main', live: true, source: 'user' },
      },
      {
        type: 'hub:publish',
        topic: 'session.changed',
        payload: { sessionId: 's2', project: 'C:/q', name: null, gitBranch: null, live: false, source: 'cli' },
      },
      { type: 'hub:publish', topic: 'session.changed', payload: null },
    ]);
  });
});

describe('session.changed after a rename', () => {
  it('publishes the new name once and keeps the source', async () => {
    const shim = await loadShim();
    shim.receive(welcome([]));
    const c = shim.context;
    c.sessions = [{ id: 's1', project: 'C:/p', name: 'one' }];
    c.currentSessionId = 's1';
    const publish = () => {
      vm.runInContext('publishSession()', c);
      shim.endWait();
    };
    vm.runInContext("cliOpenedId = 's1'", c);
    publish();
    c.sessions = [{ id: 's1', project: 'C:/p', name: 'two' }];
    publish();
    publish();
    const sent = shim.sent().filter((m) => m.topic === 'session.changed');
    assert.deepEqual(
      sent.map((m) => [m.payload.name, m.payload.source]),
      [
        ['one', 'cli'],
        ['two', 'cli'],
      ],
    );
  });
});

describe('voice.context', () => {
  it('publishes a permission or plan ask as the title, and no ask for a question', async () => {
    const shim = await loadShim();
    shim.receive(welcome([]));
    const c = shim.context;
    Object.assign(c, {
      dismissedSessionIds: new Set(['gone']),
      isWaitingSession: (s) => !!s.waiting,
      sessionBarClass: (s) => (s.unread ? 'unread' : ''),
      isPlanAsk: (kind) => kind === 'plan',
      getWaitingPill: (kind) => (kind === 'plan' ? 'Plan awaiting approval' : 'Question pending'),
      isWaitingAnswerable: () => !!c.currentWaiting?.id,
      parseWaitingInput: () => JSON.parse(c.currentWaiting?.toolInput || 'null'),
      deriveWaitingDetail: (_tool, p) => p?.command || p?.questions?.[0]?.question || '',
      currentWaiting: null,
      currentSessionId: 's1',
      sessions: [
        { id: 's1', waiting: true },
        { id: 's2', waiting: true },
        { id: 's3', unread: true },
        { id: 'gone', waiting: true },
        { id: 'new', placeholder: true, waiting: true },
      ],
    });
    const publish = (waiting) => {
      c.currentWaiting = waiting;
      vm.runInContext('publishVoiceContext()', c);
    };
    publish(null);
    publish(null);
    publish({ id: 'r1', kind: 'permission', toolName: 'Bash', toolInput: '{"command":"npm test"}' });
    publish({ id: 'r2', kind: 'plan', toolName: 'ExitPlanMode' });
    publish({ id: 'r3', kind: 'question', toolInput: JSON.stringify({ questions: [{ question: 'Which db?' }] }) });
    c.sessions = c.sessions.filter((s) => s.id !== 's2');
    publish(null);
    const payloads = JSON.parse(JSON.stringify(shim.sent().filter((m) => m.topic === 'voice.context'))).map(
      (m) => m.payload,
    );
    const rows = (answer, next) => ({ 'session.approve': answer, 'session.deny': answer, 'session.next': next });
    assert.deepEqual(payloads, [
      { title: null, rows: rows(false, '2 more need you') },
      { title: 'Bash npm test', rows: rows(true, '2 more need you') },
      { title: 'Plan awaiting approval', rows: rows(true, '2 more need you') },
      { title: null, rows: rows(false, '2 more need you') },
      { title: null, rows: rows(false, '1 more needs you') },
    ]);
  });
});

describe('inbox.open', () => {
  it('opens the inbox and leaves an open one open', async () => {
    const shim = await loadShim();
    const c = shim.context;
    let open = false;
    let toggles = 0;
    Object.assign(c, {
      isInboxOpen: () => open,
      toggleInbox: () => {
        toggles++;
        open = !open;
      },
    });
    shim.receive(welcome({}));
    for (const id of ['1', '2']) shim.receive({ type: 'hub:action', id, action: 'inbox.open', params: {} });
    assert.deepEqual([toggles, open], [1, true]);
  });
});

describe('session.open', () => {
  it('opens a session, an add-on of it or a block in it', async () => {
    const shim = await loadShim();
    shim.receive(welcome({}));
    const open = (params) => shim.receive({ type: 'hub:action', id: '1', action: 'session.open', params });
    open({ session: 's1' });
    open({ session: 's1', addon: 'a1' });
    open({ session: 's1', block: 'x.files', place: 'beside' });
    assert.deepEqual(shim.calls.filter(([name]) => name === 'open' || name === 'block'), [
      ['open', 's1', undefined],
      ['open', 's1', 'a1'],
      ['block', 's1', 'x.files', 'beside'],
    ]);
  });
});

describe('session.next', () => {
  it('goes to a placeholder that waits on the folder-trust prompt', async () => {
    const shim = await loadShim();
    const c = shim.context;
    const revealed = [];
    Object.assign(c, {
      dismissedSessionIds: new Set(),
      trustWaiting: new Set(['trust']),
      isWaitingSession: (s) => !!s.waiting || c.trustWaiting.has(s.id),
      revealSession: (id) => revealed.push(id),
      terminalPaneFocused: () => false,
      isShowCardFocused: () => false,
      showToast() {},
      currentSessionId: 's1',
      sessions: [
        { id: 's1', waiting: true },
        { id: 'new', placeholder: true },
        { id: 'trust', placeholder: true },
      ],
    });
    vm.runInContext('nextNeedsYou()', c);
    assert.deepEqual(revealed, ['trust']);
  });

  it('goes to unread and reported sessions after the waiting ones', async () => {
    const shim = await loadShim();
    const c = shim.context;
    const revealed = [];
    const bar = { unread: 'unread', done: 'unread', error: 'reported-error' };
    Object.assign(c, {
      dismissedSessionIds: new Set(),
      trustWaiting: new Set(),
      isWaitingSession: (s) => !!s.waiting,
      sessionBarClass: (s) => bar[s.state] || '',
      revealSession: (id) => {
        revealed.push(id);
        c.currentSessionId = id;
        const s = c.sessions.find((x) => x.id === id);
        if (s.state !== 'error') delete s.state;
      },
      terminalPaneFocused: () => false,
      isShowCardFocused: () => false,
      showToast() {},
      currentSessionId: 'idle',
      sessions: [
        { id: 'idle' },
        { id: 'done', state: 'done' },
        { id: 'unread', state: 'unread' },
        { id: 'error', state: 'error' },
        { id: 'ask', waiting: true },
      ],
    });
    for (let i = 0; i < 5; i++) vm.runInContext('nextNeedsYou()', c);
    assert.deepEqual(revealed, ['ask', 'done', 'unread', 'error', 'ask'], 'opening one marks it read');
  });
});

describe('session.cost', () => {
  it('invokes the action when the hub lists it, and cannot when it does not', async () => {
    const shim = await loadShim();
    shim.receive(welcome(['session.cost']));
    assert.equal(shim.hub.can('session.cost'), true);
    shim.hub.invoke('session.cost', { session: 's1' });
    const call = shim.sent().find((m) => m.type === 'hub:invoke');
    assert.deepEqual({ ...call, id: 0 }, { type: 'hub:invoke', id: 0, action: 'session.cost', params: { session: 's1' } });

    const off = await loadShim();
    off.receive(welcome([]));
    assert.equal(off.hub.can('session.cost'), false);
  });

  it('cannot call it when the hub sends no welcome', async () => {
    const shim = await loadShim({ costUrl: 'http://localhost:3543/' });
    const result = shim.hub.invoke('session.cost', { session: 's1' });
    shim.endWait();
    assert.equal((await result).ok, false);
    assert.equal(shim.hub.can('session.cost'), false);
    assert.deepEqual(shim.opened, []);
  });

  it('opens --cost-url standalone, and cannot without it', async () => {
    const shim = await loadShim({ enabled: false, costUrl: 'http://localhost:3543/' });
    assert.equal(shim.hub.can('session.cost'), true);
    await shim.hub.invoke('session.cost', { session: 's1' });
    assert.equal(shim.opened[0][0], 'http://localhost:3543/?view=detail&session=s1');
    const bare = await loadShim({ enabled: false });
    assert.equal(bare.hub.can('session.cost'), false);
  });
});

describe('project.plugins and project.memory', () => {
  it('invokes each action only when the hub lists it', async () => {
    const shim = await loadShim();
    shim.receive(welcome(['project.plugins']));
    assert.equal(shim.hub.can('project.plugins'), true);
    assert.equal(shim.hub.can('project.memory'), false);
    shim.hub.invoke('project.plugins', { project: 'C:/p' });
    const call = shim.sent().find((m) => m.type === 'hub:invoke');
    assert.deepEqual({ ...call, id: 0 }, { type: 'hub:invoke', id: 0, action: 'project.plugins', params: { project: 'C:/p' } });
  });

  it('opens the --*-url flags standalone, and cannot without them', async () => {
    const shim = await loadShim({
      enabled: false,
      marketplaceUrl: 'http://localhost:3542/',
      memoryUrl: 'http://localhost:3544/?x=1',
    });
    await shim.hub.invoke('project.plugins', { project: 'C:/p' });
    await shim.hub.invoke('project.memory', { project: 'C:/p' });
    await shim.hub.invoke('project.memory', {});
    assert.deepEqual(
      shim.opened.map((a) => a[0]),
      ['http://localhost:3542/?project=C%3A%2Fp', 'http://localhost:3544/?project=C%3A%2Fp'],
    );
    const bare = await loadShim({ enabled: false });
    assert.equal(bare.hub.can('project.plugins'), false);
    assert.equal(bare.hub.can('project.memory'), false);
  });
});
