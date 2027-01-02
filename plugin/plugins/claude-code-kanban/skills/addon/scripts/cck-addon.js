// What an add-on page shares with the board: its keys, the relay and its settings (message version 1). Copy it into the add-on
// and load it with a plain <script>. See references/build.md.
globalThis.CckAddon = {
  connect() {
    const CONNECT_MS = 3000;
    const RESULT_MS = 10000;
    const onState = [];
    const onAvailable = [];
    const onSettings = [];
    const waiting = new Map();
    let state = null;
    let settings = null;
    let available = null;
    let board = null;
    let lastCall = 0;

    const setAvailable = (yes) => {
      if (yes === available) return;
      available = yes;
      for (const fn of onAvailable) fn(yes);
    };
    const failed = (message) => ({ ok: false, errors: [{ at: '', message }] });

    const isOlder = ({ sessionId, record }) =>
      state?.sessionId === sessionId && state.record.addedAt === record.addedAt && record.rev < state.record.rev;

    addEventListener('message', (e) => {
      if (e.source !== parent || e.source === window) return;
      const { type, n, ...body } = e.data || {};
      if (type === 'cck-addon:state') {
        board = e.origin;
        if (body.relay && !isOlder(body)) {
          state = body;
          for (const fn of onState) fn(state);
        }
        setAvailable(body.relay);
      } else if (type === 'cck-addon:settings') {
        board = e.origin;
        const isNew = JSON.stringify(settings) !== JSON.stringify(body);
        settings = body;
        if (isNew) for (const fn of onSettings) fn(settings.values, settings.layers ?? {});
      } else if (type === 'cck-addon:pushResult' && e.origin === board) {
        waiting.get(n)?.(body);
        waiting.delete(n);
      }
    });

    const call = (type, body, from = available && state) => {
      if (!from) return Promise.resolve(failed('The board is not available'));
      const n = ++lastCall;
      return new Promise((resolve) => {
        waiting.set(n, resolve);
        setTimeout(() => {
          if (waiting.delete(n)) resolve(failed('No answer from the board. The next state shows whether it was saved'));
        }, RESULT_MS);
        parent.postMessage({ type, n, sessionId: from.sessionId, ...body }, board);
      });
    };

    const connect = () => parent.postMessage({ type: 'cck-addon:connect', v: 1 }, '*');
    connect();
    setTimeout(() => {
      if (available === null) setAvailable(false);
    }, CONNECT_MS);
    // The board cannot see the focus move here from another frame, so the page asks for the state again.
    addEventListener('focus', connect);

    return {
      onState(fn) {
        onState.push(fn);
        if (state) fn(state);
      },
      onAvailable(fn) {
        onAvailable.push(fn);
        if (available !== null) fn(available);
      },
      // `fn` gets the values in use as {key: value}, and the saved value of each scope as {key: {session, project, global}},
      // now and after each change of either.
      onSettings(fn) {
        onSettings.push(fn);
        if (settings) fn(settings.values, settings.layers ?? {});
      },
      // The result's `values` has the value now in use for each key, and its scope: {key: {value, from}}.
      setSettings: (values) => call('cck-addon:set', { values }, settings),
      // Opens the board's window with the settings, at the setting `key` when it is given.
      openSettings: (key) => call('cck-addon:openSettings', { key }, settings),
      push: (items) => call('cck-addon:push', { items }),
      deliver: (push) => call('cck-addon:deliver', { push }),
    };
  },
  // Hands the board's keys back and reports the focus. `own` names the page's letter and digit keys and keeps them
  // from extensions such as Vimium; `scroll` is the selector of what Page Down, Space, Home and End then move.
  keys({ own, scroll, plain = ['\\', '|', '[', ']', '{', '}'] } = {}) {
    const TYPING = 'input:not([readonly]), textarea, select, [contenteditable]';
    let claimed = new Set();
    let board = null;
    const sigs = (e) => {
      const mods = ['ctrlKey', 'altKey', 'shiftKey', 'metaKey'].filter((m) => e[m]).join('+');
      return [e.code && !e.getModifierState?.('AltGraph') && `${mods}|c:${e.code}`, e.key && e.key !== 'Unidentified' && `${mods}|k:${e.key.toLowerCase()}`];
    };
    // From Ctrl+Tab until the release of Ctrl, every key is for the board's strip of sessions.
    let held = false;
    const release = (how) => {
      if (held) parent.postMessage({ type: 'hub:hostKey', release: how }, board);
      held = false;
    };
    const isPlain = (e) => !e.ctrlKey && !e.altKey && !e.metaKey;

    addEventListener('message', (e) => {
      if (e.source !== parent || e.data?.type !== 'hub:hostKeys') return;
      board = e.origin;
      claimed = new Set(e.data.keys.map((k) => sigs(k).find(Boolean)));
      parent.postMessage({ type: 'hub:hostReady', plainKeys: plain, releases: true }, board);
    });
    addEventListener(
      'keydown',
      (e) => {
        if (!e.ctrlKey && e.key !== 'Escape') release('lost');
        if (!held) {
          if (!board || !sigs(e).some((s) => claimed.has(s))) return;
          if (isPlain(e) && e.target.matches?.(TYPING)) return;
        }
        held = (e.key === 'Tab' && e.ctrlKey) || (held && e.key !== 'Escape');
        e.preventDefault();
        const { key, code, ctrlKey: ctrl, altKey: alt, shiftKey: shift, metaKey: meta } = e;
        parent.postMessage({ type: 'hub:hostKey', key, code, ctrl, alt, shift, meta }, board);
      },
      true,
    );
    addEventListener('keyup', (e) => e.key === 'Control' && release('key'), true);
    addEventListener('blur', () => release('blur'));
    for (const on of [true, false]) {
      addEventListener(on ? 'focus' : 'blur', () => parent.postMessage({ type: 'cck-show:focus', on }, '*'));
    }
    if (!own) return;

    // Vimium takes plain keys before the page does, except while a text field has the focus.
    const field = document.createElement('input');
    field.readOnly = true;
    field.tabIndex = -1;
    field.setAttribute('aria-label', `Keys: ${own}`);
    field.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;pointer-events:none';
    document.body.append(field);
    let mouseDown = false;
    const hold = () => {
      if (getSelection().isCollapsed && !document.activeElement?.matches(`${TYPING}, pre, iframe`)) field.focus({ preventScroll: true });
    };
    const holdIfFree = () => !mouseDown && document.hasFocus() && document.activeElement === document.body && hold();
    addEventListener('pointerdown', () => (mouseDown = true), true);
    for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => (mouseDown = false), true);
    addEventListener('focus', holdIfFree);
    // `detail` is 0 for a click from the keyboard, which must leave the focus on its button.
    addEventListener('click', (e) => e.detail && hold());
    // Vimium also takes Escape in a text field, and only removes the focus.
    addEventListener('focusout', (e) => (e.target === field || e.target.matches?.(TYPING)) && setTimeout(holdIfFree));
    field.addEventListener('keydown', (e) => {
      const area = scroll && isPlain(e) && document.querySelector(scroll);
      if (!area || e.defaultPrevented) return;
      const page = area.clientHeight * 0.9;
      const by = { PageDown: page, PageUp: -page, ' ': e.shiftKey ? -page : page, Home: -area.scrollHeight, End: area.scrollHeight }[e.key];
      if (!by) return;
      e.preventDefault();
      area.scrollBy({ top: by });
    });
    holdIfFree();
  },
};
