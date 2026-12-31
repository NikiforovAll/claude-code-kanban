// Runs in each frame before the page's own code, and tells when the page has nothing more to do. A test can then say
// "this did not happen" without a guess at how long it would have taken.
export function probe() {
  const isBoard = window === top;
  // Work that starts later than this is not an answer to a key or a click: a toast that goes, a reconnect, the cursor of xterm.
  const longest = isBoard ? 1000 : 300;
  const start = window.setTimeout.bind(window);
  const cancel = window.clearTimeout.bind(window);
  const timers = new Set();
  const pongs = new Map();
  let seen = 0;
  let requests = 0;
  let chain = 0;
  let pings = 0;
  const e2e = { events: {}, settled };
  window.e2e = e2e;

  // A timer that starts itself again and again is a poll, and only its first runs count.
  window.setTimeout = (fn, ms, ...args) => {
    const depth = chain + 1;
    if (typeof fn !== 'function' || ms > longest || depth > 3) return start(fn, ms, ...args);
    seen++;
    const id = start(() => {
      timers.delete(id);
      seen++;
      chain = depth;
      try {
        fn(...args);
      } finally {
        chain = 0;
      }
    }, ms);
    timers.add(id);
    return id;
  };
  window.clearTimeout = (id) => {
    timers.delete(id);
    cancel(id);
  };

  const counted = (fn) =>
    async function (...args) {
      requests++;
      seen++;
      try {
        return await fn.apply(this, args);
      } finally {
        requests--;
        seen++;
      }
    };
  window.fetch = counted(window.fetch);
  for (const read of ['json', 'text']) Response.prototype[read] = counted(Response.prototype[read]);

  window.EventSource = class extends window.EventSource {
    constructor(...args) {
      super(...args);
      this.addEventListener('message', (e) => {
        seen++;
        const { type } = JSON.parse(e.data);
        e2e.events[type] = (e2e.events[type] ?? 0) + 1;
      });
    }
  };

  window.addEventListener('message', (e) => {
    const { e2ePing, e2ePong, quiet } = e.data ?? {};
    if (!e2ePing && !e2ePong) return void seen++;
    e.stopImmediatePropagation();
    if (e2ePong) return pongs.get(e2ePong)?.(quiet);
    e.source.postMessage({ e2ePong: e2ePing, quiet: !timers.size && !requests }, '*');
  });

  // Messages between two windows keep their order, so an answer also says that each one before it has arrived.
  function ping(frame) {
    const id = ++pings;
    return new Promise((resolve) => {
      pongs.set(id, resolve);
      frame.contentWindow.postMessage({ e2ePing: id }, '*');
      start(resolve, 200, false);
    }).finally(() => pongs.delete(id));
  }

  const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
  const moves = (a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY;

  // Resolves with what still goes on after `ms`, else with an empty string.
  async function settled(ms) {
    const end = performance.now() + ms;
    for (;;) {
      const before = seen;
      const frames = [...document.querySelectorAll('iframe')];
      const quiet = await Promise.all(frames.map(ping));
      await nextFrame();
      await nextFrame();
      const busy = [
        timers.size && 'a timer',
        requests && 'a request',
        document.getAnimations().some(moves) && 'an animation',
        ...frames.map((f, i) => !quiet[i] && `the frame ${f.src || f.className || f.id}`),
        seen !== before && 'an event',
      ].filter(Boolean);
      if (!busy.length) return '';
      if (performance.now() > end) return busy.join(', ');
    }
  }
}
