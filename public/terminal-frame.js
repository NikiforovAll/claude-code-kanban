// The terminal half of the board's TERMINAL region. The board frames this page from the other
// loopback name (see terminalFrameOrigin in app.js), a different site, so Chrome runs it in its own
// renderer process: keys, output and acks never wait behind board work. The board keeps every decision
// (when to open, retries, prompts, focus); this page keeps xterm and the socket.
((root) => {
  'use strict';

  const ACK_BATCH_BYTES = 32 * 1024;
  const MSG = 'cck-term:';

  const modsOf = (e) =>
    [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', e.metaKey && 'meta'].filter(Boolean).join('+');

  // A claim names a key by its physical code, or by its character when the layout moves it. A press
  // that AltGr turns into a character (Polish AltGr+S is 'ś') is matched by its character only.
  function keySigs(e) {
    const mods = modsOf(e);
    return [
      e.code && !e.getModifierState?.('AltGraph') && `${mods}|c:${e.code}`,
      typeof e.key === 'string' && `${mods}|k:${e.key.toLowerCase()}`,
    ].filter(Boolean);
  }

  const claimSig = (c) => keySigs(c)[0];

  const isClaimed = (claims, e) => keySigs(e).some((s) => claims.has(s));

  // Hub keys are matched the way the SDK matches them, so a layout that moves a key agrees on both sides.
  const handsBack = (claims, forward, comboOf, e) => (!!comboOf && forward.has(comboOf(e))) || isClaimed(claims, e);

  function parentOriginOf(hash) {
    const m = /[#&]p=([^&]*)/.exec(hash || '');
    if (!m) return null;
    try {
      return new URL(decodeURIComponent(m[1])).origin;
    } catch (_) {
      return null;
    }
  }

  function tailOf(buf, count) {
    if (!buf) return '';
    const lines = [];
    for (let i = buf.length - 1; i >= 0 && lines.length < count; i--) {
      const text = buf.getLine(i)?.translateToString(true) ?? '';
      if (text.trim() || lines.length) lines.unshift(text);
    }
    return lines.join('\n');
  }

  const PATH_ROOT = String.raw`(?:[A-Za-z]:[\\/]|~[\\/]|\/(?=[\w.@+-]+\/)|\\\\(?=[\w.$-]+\\))`;
  // A quoted path may hold spaces; a bare one ends at the first.
  const PATH_RE = new RegExp(
    [
      String.raw`"(${PATH_ROOT}[^"<>|*?]*[^\s"<>|*?])"`,
      String.raw`'(${PATH_ROOT}[^'<>|*?]*[^\s'<>|*?])'`,
      String.raw`(?<![\w/\\:.~-])${PATH_ROOT}[^\s"'<>|*?${'`'}]*[^\s"'<>|*?${'`'}.,;:!)\]}]`,
    ].join('|'),
    'g',
  );

  function pathsIn(text) {
    return Array.from(text.matchAll(PATH_RE), (m) => {
      const quoted = m[1] ?? m[2];
      const found = quoted ?? m[0];
      return { index: m.index + (quoted ? 1 : 0), text: found, path: found.replace(/(?::\d+){1,2}$/, '') };
    });
  }

  // Text alone cannot tell `public/app.js` from `origin/main`, so the board checks these on disk.
  const REL_CHARS = String.raw`\p{L}\p{N}_.@+\-`;
  const REL_RE = new RegExp(
    String.raw`(?<![${REL_CHARS}/\\:~$%])((?:[${REL_CHARS}]+[\\/])+(?:[${REL_CHARS}]*[\p{L}\p{N}_@+\-])?)(?::\d+){0,2}`,
    'gu',
  );
  const REL_MAX_PER_LINE = 20;
  const REL_HOVER_MS = 60;
  const REL_REPLY_MS = 1000;
  const REL_FOUND_TTL_MS = 60_000;
  const REL_MISSING_TTL_MS = 3000;
  const REL_CACHE_MAX = 500;

  function relativePathsIn(text) {
    return Array.from(text.matchAll(REL_RE), (m) => ({ index: m.index, text: m[0], path: m[1] })).slice(
      0,
      REL_MAX_PER_LINE,
    );
  }

  // Cell x of each character, because a wide character spans two cells and translateToString counts it once.
  function lineCells(line, cols, reuse) {
    let text = '';
    const xs = [];
    for (let x = 0; x < cols; x++) {
      const cell = line.getCell(x, reuse);
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars() || ' ';
      for (let i = 0; i < chars.length; i++) xs.push(x);
      text += chars;
    }
    return { text, xs };
  }

  function oscColor(hex) {
    const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return null;
    return `rgb:${[0, 2, 4].map((i) => m[1].slice(i, i + 2).repeat(2)).join('/')}`;
  }

  function createTerminalFrame(win) {
    const doc = win.document;
    const parentOrigin = parentOriginOf(win.location.hash);
    const host = doc.getElementById('host');
    const state = {
      term: null,
      fit: null,
      webgl: null,
      ws: null,
      attached: false,
      ackPending: 0,
      ackTimer: null,
      claims: new Set(),
      forward: new Set(),
    };
    const comboOf = win.ClaudeHub?.comboOf;

    function up(t, data) {
      if (parentOrigin) win.parent.postMessage({ ...data, type: MSG + t }, parentOrigin);
    }

    function linksOn(term, y, cellReuse, find) {
      const line = term.buffer.active.getLine(y - 1);
      if (!line || !/[\\/]/.test(line.translateToString(true))) return [];
      const { text, xs } = lineCells(line, term.cols, cellReuse);
      return find(text).map((p) => ({
        path: p.path,
        text: p.text,
        range: { start: { x: xs[p.index] + 1, y }, end: { x: xs[p.index + p.text.length - 1] + 1, y } },
      }));
    }

    const rel = { cache: new Map(), id: 0, oldestId: 0, timer: 0, pending: null };

    function relCached(p) {
      const hit = rel.cache.get(p);
      return hit && hit.until > Date.now() ? hit : null;
    }

    // Only the row under the pointer is asked for, and only once the pointer rests on it.
    function relativeLinks(links, done) {
      win.clearTimeout(rel.timer);
      rel.pending = null;
      const unknown = () => [...new Set(links.map((l) => l.path))].filter((p) => !relCached(p));
      const finish = () => {
        rel.pending = null;
        const real = links.flatMap((l) => {
          const abs = relCached(l.path)?.abs;
          return abs ? [{ ...l, activate: (e) => upLink(e, abs) }] : [];
        });
        done(real.length ? real : undefined);
      };
      if (!unknown().length) return finish();
      rel.timer = win.setTimeout(() => {
        const paths = unknown();
        if (!paths.length) return finish();
        rel.pending = { id: ++rel.id, finish };
        up('paths', { id: rel.id, paths });
        // xterm holds back the other links of a row until every provider has answered.
        rel.timer = win.setTimeout(finish, REL_REPLY_MS);
      }, REL_HOVER_MS);
    }

    function onPathsReply({ id, paths, found }) {
      if (id < rel.oldestId) return;
      if (rel.cache.size > REL_CACHE_MAX) rel.cache.clear();
      for (const p of paths) {
        const abs = found[p];
        rel.cache.set(p, { abs, until: Date.now() + (abs ? REL_FOUND_TTL_MS : REL_MISSING_TTL_MS) });
      }
      if (rel.pending?.id !== id) return;
      win.clearTimeout(rel.timer);
      rel.pending.finish();
    }

    // Another session has other folders, so an answer still on its way is for the wrong ones.
    function forgetPaths() {
      rel.cache.clear();
      rel.oldestId = rel.id + 1;
    }

    // Ctrl+click (Cmd on macOS) opens a file as a pane, and a folder without the board's toast. Shift asks for no split.
    function upLink(e, href) {
      const ctrl = e?.ctrlKey || e?.metaKey;
      up('link', { href, ...(ctrl && { ctrl: true }), ...(ctrl && e.shiftKey && { shift: true }) });
    }

    function send(msg) {
      if (state.ws?.readyState === win.WebSocket.OPEN) state.ws.send(JSON.stringify(msg));
    }

    // The WebGL renderer keeps its last frame and glyph atlas while the frame is 0×0, and comes back
    // showing stale cells or backgrounds with no text. xterm does not repaint on its own.
    function repaint() {
      const term = state.term;
      if (!term) return;
      try {
        state.webgl?.clearTextureAtlas();
      } catch (_) {}
      term.refresh(0, term.rows - 1);
    }

    // A resize clears the WebGL canvas, and xterm 6 draws it again only on the next animation frame,
    // so the terminal shows one blank frame. Its private _renderRows draws in this frame instead.
    function paintNow() {
      const rs = state.term?._core?._renderService;
      if (typeof rs?._renderRows !== 'function') return;
      try {
        rs._renderRows(0, state.term.rows - 1);
      } catch (_) {}
    }

    // ConPTY drops DEC 2026, so the app's redraw after a resize lands over several frames and shows
    // as a sweep. Turning the mode on locally keeps the old screen until the output goes quiet.
    const HOLD_CAP_MS = 250;
    const HOLD_QUIET_MS = 40;
    const hold = { cap: 0, quiet: 0 };

    function holdForRedraw() {
      if (!state.attached || !state.holdRedraw || hold.cap) return;
      state.term.write('\x1b[?2026h');
      hold.cap = win.setTimeout(releaseHold, HOLD_CAP_MS);
    }

    function releaseHold() {
      win.clearTimeout(hold.cap);
      win.clearTimeout(hold.quiet);
      hold.cap = 0;
      hold.quiet = 0;
      state.term.write('\x1b[?2026l');
    }

    function noteOutput() {
      if (!hold.cap) return;
      win.clearTimeout(hold.quiet);
      hold.quiet = win.setTimeout(releaseHold, HOLD_QUIET_MS);
    }

    // The fit addon measures 0×0 while the board's pane (or the hub's iframe) is display:none.
    function fit() {
      if (!state.fit || !host.offsetWidth || !host.offsetHeight) return;
      const { cols, rows } = state.term;
      try {
        state.fit.fit();
      } catch (_) {}
      if (state.term.cols === cols && state.term.rows === rows) return false;
      paintNow();
      return true;
    }

    function setBg(options) {
      doc.documentElement.style.setProperty('--bg', options?.theme?.background || '');
    }

    // The server side answers the program's color queries then, from these colors.
    function sendTheme() {
      if (!state.answersQueries || !state.attached) return;
      const { foreground, background, cursor } = state.term.options.theme;
      send({ t: 'theme', theme: { foreground, background, cursor } });
    }

    // A second answer from here would reach the program as typed text.
    function leaveQueries({ parser }) {
      if (!state.answersQueries || state.leavesQueries) return;
      state.leavesQueries = true;
      const answered = () => state.answersQueries;
      for (const id of [
        { final: 'c' },
        { prefix: '>', final: 'c' },
        { final: 'n' },
        { prefix: '?', final: 'n' },
        { intermediates: '$', final: 'p' },
        { prefix: '?', intermediates: '$', final: 'p' },
      ]) {
        parser.registerCsiHandler(id, answered);
      }
      parser.registerDcsHandler({ intermediates: '$', final: 'q' }, answered);
      for (const code of [4, 12]) parser.registerOscHandler(code, (data) => answered() && data.endsWith('?'));
    }

    function applyTheme(options) {
      Object.assign(state.term.options, options);
      sendTheme();
      setBg(options);
      repaint();
    }

    function applyFont(size) {
      const term = state.term;
      term.options.fontSize = size;
      if (!fit()) paintNow();
      doc.fonts
        ?.load(`${size}px ${term.options.fontFamily}`)
        .then(() => {
          // xterm measures the fallback font when it opens before this one loads, and measures again only
          // on a resize, after fit() has counted the rows with the old height.
          term._core?._charSizeService?.measure();
          fit();
          repaint();
        })
        .catch(() => {});
    }

    // On some macOS layouts Option with a claimed key types a character that code needs.
    const typesKept = (e) => e.altKey && !e.ctrlKey && !e.metaKey && !!state.keepTyped?.includes(e.key);

    // From Ctrl+Tab until the release of Ctrl, every key is for the board's strip of sessions.
    let held = false;
    // The release can come before the board's `hold`.
    let ctrlUp = false;
    function release(how) {
      if (held) up('key', { release: how });
      held = false;
    }

    function forwardClaimed(e) {
      if (!e.ctrlKey && e.key !== 'Escape') release('lost');
      if (!held && (typesKept(e) || !handsBack(state.claims, state.forward, comboOf, e))) return false;
      held = e.key === 'Tab' || (held && e.key !== 'Escape');
      e.preventDefault();
      up('key', {
        key: e.key,
        code: e.code,
        ctrl: e.ctrlKey,
        alt: e.altKey,
        shift: e.shiftKey,
        meta: e.metaKey,
        repeat: e.repeat,
      });
      return true;
    }

    function keyFilter(e) {
      if (e.type !== 'keydown') return true;
      if (forwardClaimed(e)) return false;
      const ctrlOnly = e.ctrlKey && !e.altKey && !e.metaKey;
      if (ctrlOnly && e.code === 'KeyC' && (e.shiftKey || state.term.hasSelection())) {
        e.preventDefault();
        win.navigator.clipboard?.writeText(state.term.getSelection()).catch(() => {});
        state.term.clearSelection();
        return false;
      }
      // The browser's own paste event reaches xterm's textarea.
      return !(ctrlOnly && e.code === 'KeyV');
    }

    // xterm keeps the links of the row under the pointer until the pointer leaves that row. When the
    // row is drawn again meanwhile, a link that came with it is dead. It has no public call to forget them.
    function refreshLinksUnderPointer(term) {
      let drawn = false;
      term.onRender(() => {
        drawn = true;
      });
      const forget = () => {
        const linkifier = term._core?.linkifier;
        if (!drawn || !linkifier || linkifier._currentLink) return false;
        drawn = false;
        linkifier._activeLine = -1;
        linkifier._lastBufferCell = undefined;
        return true;
      };
      host.addEventListener('mousemove', forget, true);
      host.addEventListener(
        'mousedown',
        (e) => {
          if (!forget()) return;
          const { clientX, clientY } = e;
          e.target.dispatchEvent(new win.MouseEvent('mousemove', { clientX, clientY, bubbles: true }));
        },
        true,
      );
    }

    function init(o) {
      if (state.term) return;
      const term = new win.Terminal({
        fontFamily: o.fontFamily,
        fontSize: o.fontSize,
        scrollback: o.scrollback,
        cursorBlink: true,
        allowProposedApi: true,
        // xterm's default asks with confirm() and opens a window, which the installed hub window blocks.
        linkHandler: { activate: upLink, allowNonHttpProtocols: true },
        ...o.themeOptions,
      });
      state.term = term;
      state.fit = new win.FitAddon.FitAddon();
      term.loadAddon(state.fit);
      term.loadAddon(new win.Unicode11Addon.Unicode11Addon());
      term.unicode.activeVersion = '11';
      // Link providers scan a line only when the pointer moves onto it, never on output.
      term.loadAddon(new win.WebLinksAddon.WebLinksAddon(upLink));
      const cellReuse = term.buffer.active.getNullCell();
      term.registerLinkProvider({
        provideLinks(y, done) {
          const links = linksOn(term, y, cellReuse, pathsIn).map((l) => ({ ...l, activate: (e) => upLink(e, l.path) }));
          done(links.length ? links : undefined);
        },
      });
      term.registerLinkProvider({
        provideLinks: (y, done) => relativeLinks(linksOn(term, y, cellReuse, relativePathsIn), done),
      });
      term.open(host);
      refreshLinksUnderPointer(term);
      try {
        const gl = new win.WebglAddon.WebglAddon();
        gl.onContextLoss(() => {
          gl.dispose();
          state.webgl = null;
          repaint();
        });
        term.loadAddon(gl);
        state.webgl = gl;
      } catch (_) {
        // No WebGL: xterm falls back to its DOM renderer.
      }
      setBg(o.themeOptions);
      applyFont(o.fontSize);
      term.attachCustomKeyEventHandler(keyFilter);
      // After a click on the scrollbar, or before the board's focus message lands, the frame has focus
      // but xterm's textarea does not, and the board's keys must still get out.
      doc.addEventListener('keydown', (e) => {
        if (e.target !== term.textarea) forwardClaimed(e);
      });
      doc.addEventListener(
        'keyup',
        (e) => {
          if (e.key !== 'Control') return;
          ctrlUp = true;
          release('key');
        },
        true,
      );
      term.textarea.addEventListener('focus', () => up('focused'));
      // xterm reports focus only when its textarea gains or loses it, not when an app turns focus reporting
      // (DECSET 1004) on. After a reload xterm is focused before the replayed output sets the mode, so the
      // app never gets a focus-in and draws its cursor as unfocused.
      term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
        if (!params.includes(1004) || term.modes.sendFocusMode) return false;
        win.queueMicrotask(() => {
          if (term.modes.sendFocusMode && doc.hasFocus() && doc.activeElement === term.textarea) {
            send({ t: 'in', d: '\x1b[I' });
          }
        });
        return false;
      });
      // xterm leaves OSC 10/11 color queries unanswered, so apps that pick a palette from the
      // background (Claude Code's Auto theme) assume dark even on a light theme.
      for (const [code, key] of [
        [10, 'foreground'],
        [11, 'background'],
      ]) {
        term.parser.registerOscHandler(code, (data) => {
          if (data !== '?') return false;
          if (state.answersQueries) return true;
          const rgb = oscColor(term.options.theme[key]);
          if (rgb) send({ t: 'in', d: `\x1b]${code};${rgb}\x1b\\` });
          return true;
        });
      }
      term.onData((d) => send({ t: 'in', d }));
      term.onResize(({ cols, rows }) => {
        send({ t: 'resize', cols, rows });
        holdForRedraw();
      });
      // One fit per frame while a drag resizes the pane. The atlas is rebuilt only when the frame comes
      // back from 0×0, which is also how a hidden hub iframe or pane shows again.
      let frame = 0;
      let visible = false;
      const queueFit = () => {
        if (frame) return;
        frame = win.requestAnimationFrame(() => {
          frame = 0;
          const nowVisible = host.offsetWidth > 0;
          fit();
          if (nowVisible && !visible) repaint();
          visible = nowVisible;
        });
      };
      new win.ResizeObserver(queueFit).observe(host);
      // The observer compares with the size it saw last, so it stays silent when a 'refresh' fits a size
      // that is gone again by the next frame.
      win.addEventListener('resize', queueFit);
      // Vimium eats Escape inside a text field and only blurs it, so the key never reaches Claude.
      // A blur no click caused, while this frame keeps focus, is that Escape. When the board takes
      // focus back, this document loses it, so that blur is not one, also when the board gives the
      // focus straight back.
      let windowBlurs = 0;
      win.addEventListener('blur', () => {
        windowBlurs++;
        ctrlUp = false;
        release('blur');
      });
      let pointerDown = false;
      doc.addEventListener('mousedown', () => (pointerDown = true), true);
      doc.addEventListener('mouseup', () => (pointerDown = false), true);
      term.textarea.addEventListener('blur', () => {
        if (pointerDown) return;
        const blursBefore = windowBlurs;
        win.requestAnimationFrame(() => {
          if (!state.attached || !host.offsetWidth) return;
          if (!doc.hasFocus() || doc.activeElement !== doc.body) return;
          if (windowBlurs === blursBefore) send({ t: 'in', d: '\x1b' });
          term.focus();
        });
      });
      up('term');
    }

    function ack(ws, n) {
      if (state.ws !== ws) return;
      state.ackPending += n;
      const flush = () => {
        win.clearTimeout(state.ackTimer);
        state.ackTimer = null;
        if (state.ws === ws && state.ackPending) send({ t: 'ack', n: state.ackPending });
        state.ackPending = 0;
      };
      if (state.ackPending >= ACK_BATCH_BYTES) flush();
      else if (!state.ackTimer) state.ackTimer = win.setTimeout(flush, 50);
    }

    // RIS through the write queue, not term.reset(): reset() runs at once, and output the previous
    // session had already queued would still be drawn after it.
    function clearScreen() {
      state.term.write('\x1bc', repaint);
    }

    function detach() {
      const ws = state.ws;
      state.ws = null;
      state.attached = false;
      win.clearTimeout(state.ackTimer);
      state.ackTimer = null;
      state.ackPending = 0;
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
    }

    function open({ socketId, hello, reset }) {
      detach();
      forgetPaths();
      up('opening', { socketId });
      const term = state.term;
      let outputSent = false;
      if (reset) clearScreen();
      fit();
      const proto = win.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new win.WebSocket(`${proto}//${win.location.host}/api/terminal/ws`);
      ws.binaryType = 'arraybuffer';
      state.ws = ws;
      ws.onopen = () => ws.send(JSON.stringify({ ...hello, t: 'hello', cols: term.cols, rows: term.rows }));
      ws.onmessage = (ev) => {
        if (state.ws !== ws) return;
        if (typeof ev.data !== 'string') {
          const bytes = new Uint8Array(ev.data);
          term.write(bytes, () => {
            ack(ws, bytes.length);
            noteOutput();
            if (!outputSent && state.ws === ws && tailOf(term.buffer.active, 1)) {
              outputSent = true;
              up('output', { socketId });
            }
          });
          return;
        }
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch (_) {
          return;
        }
        if (msg.t === 'ready') {
          state.attached = true;
          state.holdRedraw = !!msg.holdRedraw;
          state.answersQueries = !!msg.answersQueries;
          leaveQueries(term);
          // A retry keeps the last screen until the replay arrives.
          if (!reset) clearScreen();
          send({ t: 'resize', cols: term.cols, rows: term.rows });
          sendTheme();
        } else if (msg.t === 'exit') state.attached = false;
        else if (msg.t === 'copy') {
          // Only the tab with the keyboard may write, and the board gets no text.
          if (!doc.hasFocus()) return;
          const copied = msg.text ? win.navigator.clipboard?.writeText(msg.text) : null;
          Promise.resolve(copied ?? Promise.reject()).then(
            () => up('copied', { socketId, ok: true }),
            () => up('copied', { socketId, ok: false }),
          );
          return;
        } else if (msg.t === 'notify' && doc.hasFocus()) return;
        up('ws', { socketId, msg, ...(msg.t === 'exit' && { tail: tailOf(term.buffer.active, 6) }) });
      };
      ws.onclose = (ev) => {
        if (state.ws !== ws) return;
        state.ws = null;
        state.attached = false;
        up('close', { socketId, code: ev.code });
      };
    }

    function onMessage(e) {
      if (e.source !== win.parent || e.origin !== parentOrigin) return;
      const m = e.data;
      if (typeof m?.type !== 'string' || !m.type.startsWith(MSG)) return;
      if (m.type === `${MSG}init`) return init(m);
      if (!state.term) return;
      switch (m.type.slice(MSG.length)) {
        case 'open':
          return open(m);
        case 'detach':
          return detach();
        case 'theme':
          return applyTheme(m.options);
        case 'font':
          return applyFont(m.size);
        case 'claims':
          state.claims = new Set((m.keys || []).map(claimSig));
          state.forward = new Set(m.forward || []);
          state.keepTyped = m.keepTyped;
          return;
        case 'paths':
          return onPathsReply(m);
        case 'focus':
          return state.term.focus();
        case 'hold':
          if (held) return;
          held = true;
          if (ctrlUp) release('key');
          return;
        case 'refresh':
          fit();
          return repaint();
      }
    }

    win.addEventListener('message', onMessage);
    up('loaded');
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = {
      createTerminalFrame,
      claimSig,
      isClaimed,
      handsBack,
      parentOriginOf,
      tailOf,
      pathsIn,
      relativePathsIn,
    };
  } else {
    createTerminalFrame(root);
  }
})(typeof window === 'undefined' ? globalThis : window);
