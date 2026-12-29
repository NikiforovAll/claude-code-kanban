// The page's side of the add-on relay, message version 1. Copy it into the add-on and load it with a plain
// <script>. See references/build.md.
globalThis.CckAddon = {
  connect() {
    const CONNECT_MS = 3000;
    const RESULT_MS = 10000;
    const onState = [];
    const onAvailable = [];
    const waiting = new Map();
    let state = null;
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
      } else if (type === 'cck-addon:pushResult' && e.origin === board) {
        waiting.get(n)?.(body);
        waiting.delete(n);
      }
    });

    const call = (type, body) => {
      if (!available) return Promise.resolve(failed('The board is not available'));
      const n = ++lastCall;
      return new Promise((resolve) => {
        waiting.set(n, resolve);
        setTimeout(() => {
          if (waiting.delete(n)) resolve(failed('No answer from the board. The next state shows whether it was saved'));
        }, RESULT_MS);
        parent.postMessage({ type, n, sessionId: state.sessionId, ...body }, board);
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
      push: (items) => call('cck-addon:push', { items }),
      deliver: (push) => call('cck-addon:deliver', { push }),
    };
  },
};
