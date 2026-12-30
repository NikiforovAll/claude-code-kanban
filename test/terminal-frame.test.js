const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTerminalFrame, claimSig, isClaimed, parentOriginOf, tailOf, pathsIn, relativePathsIn } = require('../public/terminal-frame.js');

const BOARD = 'http://localhost:3541';
const app = readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

function appFunction(name, globals = {}) {
  const src = new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(app)[0];
  const context = vm.createContext(globals);
  vm.runInContext(src, context);
  return context[name];
}

const press = (init) => ({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...init });

describe('terminalFrameOrigin', () => {
  const origin = appFunction('terminalFrameOrigin');
  const at = (url) => {
    const u = new URL(url);
    return origin({ protocol: u.protocol, hostname: u.hostname, port: u.port, origin: u.origin });
  };

  it('picks another loopback name so the frame is another site', () => {
    assert.equal(at('http://localhost:3541/'), 'http://[::1]:3541');
    assert.equal(at('http://127.0.0.1:3741/'), 'http://localhost:3741');
  });

  it('keeps any other host', () => {
    assert.equal(at('http://[::1]:3541/'), 'http://[::1]:3541');
    assert.equal(at('http://192.168.1.5:3541/'), 'http://192.168.1.5:3541');
  });
});

describe('parentOriginOf', () => {
  it('reads the board origin from the fragment', () => {
    assert.equal(parentOriginOf(`#p=${encodeURIComponent(BOARD)}`), BOARD);
    assert.equal(parentOriginOf(`#x=1&p=${encodeURIComponent(`${BOARD}/path`)}`), BOARD);
  });

  it('gives null without a valid origin', () => {
    assert.equal(parentOriginOf(''), null);
    assert.equal(parentOriginOf('#p=not%20a%20url'), null);
  });
});

describe('key claims', () => {
  it('matches a press by code or, for a code-less claim, by key', () => {
    const claims = new Set([
      claimSig(press({ ctrlKey: true, altKey: true, key: 's', code: 'KeyS' })),
      claimSig(press({ ctrlKey: true, altKey: true, key: 'p', code: '' })),
    ]);
    const claimed = (e) => isClaimed(claims, press(e));
    assert.equal(claimed({ ctrlKey: true, altKey: true, key: 'ß', code: 'KeyS' }), true);
    assert.equal(claimed({ ctrlKey: true, altKey: true, key: 'P', code: 'KeyR' }), true);
    assert.equal(claimed({ ctrlKey: true, key: 's', code: 'KeyS' }), false);
    assert.equal(claimed({ ctrlKey: true, altKey: true, key: 'x', code: 'KeyX' }), false);
  });

  it('leaves an AltGr character to the terminal', () => {
    const claims = new Set([
      claimSig(press({ ctrlKey: true, altKey: true, key: 's', code: 'KeyS' })),
      claimSig(press({ ctrlKey: true, altKey: true, key: 'p', code: '' })),
    ]);
    const altGr = (key, code) => press({ ctrlKey: true, altKey: true, key, code, getModifierState: (m) => m === 'AltGraph' });
    assert.equal(isClaimed(claims, altGr('ś', 'KeyS')), false);
    assert.equal(isClaimed(claims, altGr('p', 'KeyP')), true);
  });
});

describe('terminalClaims', () => {
  const src = [
    /^const TERMINAL_PROBE_KEYS = [\s\S]*?^\];/m.exec(app)[0],
    /^function terminalClaims\(\) \{[\s\S]*?^\}/m.exec(app)[0],
  ].join('\n');

  function claimsFor(shortcut) {
    const context = vm.createContext({ terminalShortcut: shortcut, hub: { forwards: () => false } });
    vm.runInContext(src, context);
    return new Set(context.terminalClaims().map(claimSig));
  }

  it('leaves Ctrl+_ to the terminal while Ctrl+- zooms', () => {
    const zoom = (e) => (e.ctrlKey && !e.altKey && (e.key === '-' || e.key === '+' || e.key === '=') ? 1 : null);
    const claims = claimsFor(zoom);
    const claimed = (e) => isClaimed(claims, press(e));
    assert.equal(claimed({ ctrlKey: true, key: '-', code: 'Minus' }), true);
    assert.equal(claimed({ ctrlKey: true, shiftKey: true, key: '_', code: 'Minus' }), false);
    assert.equal(claimed({ ctrlKey: true, shiftKey: true, key: '+', code: 'Equal' }), true);
  });

  it('passes the probe flag to terminalShortcut', () => {
    const seen = [];
    claimsFor((_e, probe) => {
      seen.push(probe);
      return null;
    });
    assert.ok(seen.length > 0 && seen.every((p) => p === true));
  });
});

describe('tailOf', () => {
  const buffer = (lines) => ({
    length: lines.length,
    getLine: (i) => ({ translateToString: () => lines[i] }),
  });

  it('gives the last lines and skips trailing blank rows', () => {
    assert.equal(tailOf(buffer(['a', 'b', 'c', '', '']), 2), 'b\nc');
    assert.equal(tailOf(buffer(['', '']), 3), '');
    assert.equal(tailOf(null, 3), '');
  });
});

describe('createTerminalFrame', () => {
  function stubWindow(extra = {}) {
    const posted = [];
    const listeners = {};
    const docListeners = {};
    const textareaListeners = {};
    const hostListeners = {};
    const host = { offsetWidth: 0, offsetHeight: 0, addEventListener: (type, fn) => (hostListeners[type] = fn) };
    const frames = [];
    const parent = { postMessage: (message, origin) => posted.push({ message, origin }) };
    const terms = [];
    const focus = { frame: false, element: null };
    const microtasks = [];
    const webLinks = [];
    class Terminal {
      constructor(options) {
        this.options = { ...options };
        this.cols = 80;
        this.rows = 24;
        this.unicode = {};
        this.modes = { sendFocusMode: false };
        this.csiHandlers = [];
        this.linkProviders = [];
        this.parser = {
          registerOscHandler() {},
          registerCsiHandler: (id, fn) => this.csiHandlers.push({ id, fn }),
        };
        this.textarea = { addEventListener: (type, fn) => (textareaListeners[type] = fn) };
        this.buffer = { active: { getLine() {}, getNullCell: () => ({}) } };
        terms.push(this);
      }
      loadAddon() {}
      registerLinkProvider(provider) {
        this.linkProviders.push(provider);
      }
      open() {}
      attachCustomKeyEventHandler(fn) {
        this.keyFilter = fn;
      }
      onData() {}
      onResize() {}
      onRender(fn) {
        this.rendered = fn;
      }
      refresh() {}
      focus() {
        this.focused = true;
      }
      hasSelection() {
        return false;
      }
    }
    const win = {
      parent,
      location: { hash: `#p=${encodeURIComponent(BOARD)}`, protocol: 'http:', host: '127.0.0.1:3541' },
      document: {
        getElementById: () => host,
        body: {},
        documentElement: { style: { setProperty() {} } },
        hasFocus: () => focus.frame,
        get activeElement() {
          return focus.element;
        },
        addEventListener: (type, fn) => {
          docListeners[type] = fn;
        },
      },
      queueMicrotask: (fn) => microtasks.push(fn),
      addEventListener: (type, fn) => {
        listeners[type] = fn;
      },
      Terminal,
      FitAddon: { FitAddon: class {} },
      Unicode11Addon: { Unicode11Addon: class {} },
      WebLinksAddon: {
        WebLinksAddon: class {
          constructor(handler) {
            webLinks.push(handler);
          }
        },
      },
      WebglAddon: {
        WebglAddon: class {
          onContextLoss() {}
        },
      },
      ResizeObserver: class {
        observe() {}
      },
      requestAnimationFrame: (fn) => frames.push(fn),
      setTimeout: () => 0,
      clearTimeout() {},
      navigator: {},
      ...extra,
    };
    createTerminalFrame(win);
    const send = (data, from = {}) =>
      listeners.message({ source: from.source ?? parent, origin: from.origin ?? BOARD, data });
    const flush = () => microtasks.splice(0).forEach((fn) => { fn(); });
    return { posted, terms, send, docListeners, listeners, textareaListeners, host, hostListeners, frames, win, focus, flush, webLinks };
  }

  it('uses names that the installed xterm still has', () => {
    const xterm = readFileSync(require.resolve('@xterm/xterm'), 'utf8');
    for (const name of ['get linkifier()', '_activeLine', '_lastBufferCell', '_currentLink']) assert.ok(xterm.includes(name), name);
  });

  it('looks for links again when the row under the pointer was drawn again', () => {
    const f = stubWindow({ MouseEvent: class { constructor(type, init) { Object.assign(this, { type }, init); } } });
    f.send(init);
    const term = f.terms[0];
    const linkifier = { _activeLine: 4, _lastBufferCell: {}, _currentLink: undefined };
    term._core = { linkifier };
    const sent = [];
    const press = { clientX: 5, clientY: 6, target: { dispatchEvent: (e) => sent.push(e) } };

    f.hostListeners.mousemove({});
    assert.equal(linkifier._activeLine, 4, 'nothing drawn: the answer still holds');
    term.rendered();
    f.hostListeners.mousemove({});
    assert.equal(linkifier._activeLine, -1);
    assert.equal(linkifier._lastBufferCell, undefined);
    f.hostListeners.mousedown(press);
    assert.equal(sent.length, 0);
    term.rendered();
    f.hostListeners.mousedown(press);
    assert.deepEqual([sent[0].type, sent[0].clientX, sent[0].clientY], ['mousemove', 5, 6]);

    Object.assign(linkifier, { _activeLine: 4, _currentLink: {} });
    term.rendered();
    f.hostListeners.mousemove({});
    assert.equal(linkifier._activeLine, 4, 'xterm refreshes a link it has');
  });

  const init = { type: 'cck-term:init', fontFamily: 'mono', fontSize: 13, scrollback: 1000, themeOptions: { theme: {} } };

  it('ignores messages from anything but the board', () => {
    const w = stubWindow();
    w.send(init, { origin: 'http://evil.example' });
    w.send(init, { source: {} });
    assert.equal(w.terms.length, 0);
    w.send(init);
    assert.equal(w.terms.length, 1);
    assert.deepEqual(
      w.posted.map((p) => [p.message.type, p.origin]),
      [
        ['cck-term:loaded', BOARD],
        ['cck-term:term', BOARD],
      ],
    );
  });

  it('fits again on a window resize the ResizeObserver does not report', () => {
    let fits = 0;
    const w = stubWindow({
      FitAddon: {
        FitAddon: class {
          fit() {
            fits++;
          }
        },
      },
    });
    w.send(init);
    Object.assign(w.host, { offsetWidth: 566, offsetHeight: 400 });
    w.frames.length = 0;
    fits = 0;
    w.listeners.resize();
    w.listeners.resize();
    assert.equal(w.frames.length, 1);
    w.frames[0]();
    assert.equal(fits, 1);
  });

  it('hands OSC 8 and plain-text links to the board, with no confirm', () => {
    const w = stubWindow();
    w.send(init);
    const { linkHandler } = w.terms[0].options;
    assert.equal(linkHandler.allowNonHttpProtocols, true);
    linkHandler.activate({}, 'file:///C:/x.md');
    w.webLinks[0]({}, 'https://git.example.com/mr/1');
    assert.deepEqual(
      w.posted.slice(-2).map((p) => p.message),
      [
        { type: 'cck-term:link', href: 'file:///C:/x.md' },
        { type: 'cck-term:link', href: 'https://git.example.com/mr/1' },
      ],
    );
  });

  it('links absolute paths on a line, in cells, without the line number', () => {
    const w = stubWindow();
    w.send(init);
    const term = w.terms[0];
    const cells = [...'界 see C:/a/b.js:12, then /'].flatMap((c) =>
      c === '界' ? [{ getChars: () => c, getWidth: () => 2 }, { getChars: () => '', getWidth: () => 0 }] : [{ getChars: () => c, getWidth: () => 1 }],
    );
    const line = { getCell: (x) => cells[x], translateToString: () => cells.map((c) => c.getChars()).join('') };
    term.buffer.active.getLine = (i) => (i === 4 ? line : undefined);
    let links;
    term.linkProviders[0].provideLinks(5, (l) => {
      links = l;
    });
    assert.deepEqual(
      links.map((l) => [l.text, l.range]),
      [['C:/a/b.js:12', { start: { x: 8, y: 5 }, end: { x: 19, y: 5 } }]],
    );
    links[0].activate();
    assert.deepEqual(w.posted.at(-1).message, { type: 'cck-term:link', href: 'C:/a/b.js' });
    links[0].activate({ ctrlKey: true });
    assert.deepEqual(w.posted.at(-1).message, { type: 'cck-term:link', href: 'C:/a/b.js', ctrl: true });
    links[0].activate({ ctrlKey: true, shiftKey: true });
    assert.deepEqual(w.posted.at(-1).message, { type: 'cck-term:link', href: 'C:/a/b.js', ctrl: true, shift: true });
    links[0].activate({ shiftKey: true });
    assert.deepEqual(w.posted.at(-1).message, { type: 'cck-term:link', href: 'C:/a/b.js' });
    term.linkProviders[0].provideLinks(1, (l) => {
      links = l;
    });
    assert.equal(links, undefined);
  });

  it('finds paths but not URLs or bare slashes', () => {
    const paths = (s) => pathsIn(s).map((p) => p.path);
    assert.deepEqual(paths('open C:\\Users\\me\\notes.md.'), ['C:\\Users\\me\\notes.md']);
    assert.deepEqual(paths('(see /home/me/src/app.js:3:7)'), ['/home/me/src/app.js']);
    assert.deepEqual(paths('https://example.com/a/b and a/b/c and 1/2 and /api'), []);
    assert.deepEqual(paths('as "C:\\Program Files\\x.txt" and \'/home/my docs/a b.md:4\''), [
      'C:\\Program Files\\x.txt',
      '/home/my docs/a b.md',
    ]);
    assert.deepEqual(pathsIn('x "C:/a b"')[0].index, 3);
    assert.deepEqual(paths('at \\\\nas01\\share\\notes.md and "\\\\nas01\\my share\\a.md"'), [
      '\\\\nas01\\share\\notes.md',
      '\\\\nas01\\my share\\a.md',
    ]);
    assert.deepEqual(paths('regex \\\\d and \\\\'), []);
    assert.deepEqual(paths('and ~/.claude-eom, ~\\x.md; not a~/b or ~5 or ~/'), ['~/.claude-eom', '~\\x.md']);
    assert.deepEqual(paths('C:/Program Files/x and "say C:/a b"'), ['C:/Program', 'C:/a']);
  });

  it('finds relative candidates but not parts of absolute paths or URLs', () => {
    const paths = (s) => relativePathsIn(s).map((p) => p.path);
    assert.deepEqual(paths('Update(public/app.js:12:3) in ./lib, ../x/y.md. and docs/'), ['public/app.js', './lib', '../x/y.md', 'docs/']);
    assert.deepEqual(paths('src\\a.cs документи/план.md'), ['src\\a.cs', 'документи/план.md']);
    assert.deepEqual(paths('https://example.com/a/b C:/a/b.js /home/me/x ~/dev/x $HOME/x app.js'), []);
    assert.equal(relativePathsIn('see public/app.js:12').at(0).text, 'public/app.js:12');
    assert.equal(relativePathsIn('a/b '.repeat(50)).length, 20);
  });

  describe('relative links', () => {
    function hover(rows) {
      const timers = new Map();
      let next = 0;
      const w = stubWindow({
        setTimeout: (fn) => {
          timers.set(++next, fn);
          return next;
        },
        clearTimeout: (id) => timers.delete(id),
      });
      w.send(init);
      const term = w.terms[0];
      term.buffer.active.getLine = (i) => ({
        getCell: (x) => rows[i][x] && { getChars: () => rows[i][x], getWidth: () => 1 },
        translateToString: () => rows[i],
      });
      const replies = [];
      return {
        w,
        replies,
        ask: (y) => term.linkProviders[1].provideLinks(y, (l) => replies.push([y, l?.map((x) => x.text)]) && (w.links = l)),
        tick: () => {
          const due = [...timers.values()];
          timers.clear();
          for (const fn of due) fn();
        },
        asked: () => w.posted.map((p) => p.message).filter((m) => m.type === 'cck-term:paths'),
      };
    }

    it('links only what the board finds, and asks once', () => {
      const h = hover(['on origin/main see lib/a.js:3']);
      h.ask(1);
      assert.equal(h.asked().length, 0);
      h.tick();
      const [{ id, paths }] = h.asked();
      assert.deepEqual(paths, ['origin/main', 'lib/a.js']);
      h.w.send({ type: 'cck-term:paths', id, paths, found: { 'lib/a.js': 'C:/p/lib/a.js' } });
      assert.deepEqual(h.replies, [[1, ['lib/a.js:3']]]);
      h.w.links[0].activate();
      assert.deepEqual(h.w.posted.at(-1).message, { type: 'cck-term:link', href: 'C:/p/lib/a.js' });
      h.ask(1);
      h.tick();
      assert.equal(h.replies.length, 2);
      assert.equal(h.asked().length, 1);
    });

    it('asks nothing for rows the pointer only passes, and keeps a late reply for later', () => {
      const h = hover(['a/b', 'c/d', 'plain']);
      h.ask(1);
      h.ask(2);
      h.tick();
      assert.deepEqual(h.asked().map((m) => m.paths), [['c/d']]);
      h.ask(3);
      h.w.send({ type: 'cck-term:paths', id: h.asked()[0].id, paths: ['c/d'], found: { 'c/d': 'C:/c/d' } });
      assert.deepEqual(h.replies, [[3, undefined]]);
      h.ask(2);
      assert.deepEqual(h.replies.at(-1), [2, ['c/d']]);
      assert.equal(h.asked().length, 1);
    });

    it('forgets paths when another session opens', () => {
      const h = hover(['a/b']);
      h.w.win.WebSocket = class {};
      h.ask(1);
      h.tick();
      h.w.send({ type: 'cck-term:open', socketId: 1, hello: {} });
      h.w.send({ type: 'cck-term:paths', id: h.asked()[0].id, paths: ['a/b'], found: { 'a/b': 'C:/old/a/b' } });
      h.ask(1);
      h.tick();
      assert.equal(h.asked().length, 2);
      assert.deepEqual(h.replies, []);
    });

    it('answers xterm when the board does not', () => {
      const h = hover(['a/b']);
      h.ask(1);
      h.tick();
      h.tick();
      assert.deepEqual(h.replies, [[1, undefined]]);
    });
  });

  it('hands a claimed key to the board and keeps the rest', () => {
    const w = stubWindow();
    w.send(init);
    w.send({ type: 'cck-term:claims', keys: [press({ ctrlKey: true, key: '`', code: 'Backquote' })] });
    const term = w.terms[0];
    let prevented = false;
    const ev = (e) => ({ type: 'keydown', preventDefault: () => (prevented = true), ...press(e) });
    assert.equal(term.keyFilter(ev({ ctrlKey: true, key: '`', code: 'Backquote', repeat: true })), false);
    assert.ok(prevented);
    assert.deepEqual(w.posted.at(-1).message, {
      type: 'cck-term:key',
      key: '`',
      code: 'Backquote',
      ctrl: true,
      alt: false,
      shift: false,
      meta: false,
      repeat: true,
    });
    assert.equal(term.keyFilter(ev({ ctrlKey: true, key: 'l', code: 'KeyL' })), true);
  });

  it('keeps a claimed Option press that types a kept character', () => {
    const w = stubWindow();
    w.send(init);
    const claim = press({ altKey: true, key: 'Unidentified', code: 'BracketLeft' });
    const ev = (key, mods) => ({ type: 'keydown', preventDefault() {}, ...press({ altKey: true, key, code: 'BracketLeft', ...mods }) });
    const goesToProgram = (key) => w.terms[0].keyFilter(ev(key));
    w.send({ type: 'cck-term:claims', keys: [claim], keepTyped: '[]{}|€' });
    assert.deepEqual(['[', '“'].map(goesToProgram), [true, false]);
    w.send({ type: 'cck-term:claims', keys: [claim] });
    assert.equal(goesToProgram('['), false);
  });

  it('hands back a hub key the way the SDK names it', () => {
    const { comboOf } = require('./vendor/claude-hub-sdk.js');
    const w = stubWindow({ ClaudeHub: { comboOf } });
    w.send(init);
    w.send({ type: 'cck-term:claims', keys: [], forward: ['ctrl+alt+a'] });
    const term = w.terms[0];
    const ev = (e) => ({ type: 'keydown', preventDefault() {}, ...press({ ctrlKey: true, altKey: true, ...e }) });
    assert.equal(term.keyFilter(ev({ key: 'a', code: 'KeyA' })), false);
    assert.equal(term.keyFilter(ev({ key: 'ф', code: 'KeyA' })), false);
    assert.equal(term.keyFilter(ev({ key: 'q', code: 'KeyA' })), true);
  });

  it('hands a claimed key to the board when the frame has focus but xterm does not', () => {
    const w = stubWindow();
    w.send(init);
    w.send({ type: 'cck-term:claims', keys: [press({ altKey: true, key: '`', code: 'Backquote' })] });
    const term = w.terms[0];
    const ev = (target) => ({ target, preventDefault() {}, ...press({ altKey: true, key: '`', code: 'Backquote' }) });
    w.docListeners.keydown(ev(term.textarea));
    assert.equal(w.posted.at(-1).message.type, 'cck-term:term');
    w.docListeners.keydown(ev({}));
    assert.equal(w.posted.at(-1).message.type, 'cck-term:key');
  });

  function openFrame(WebSocket, socketId = 1) {
    const w = stubWindow();
    w.send(init);
    w.terms[0].write = () => {};
    w.terms[0].buffer = { active: null };
    w.win.WebSocket = WebSocket;
    w.send({ type: 'cck-term:open', socketId, hello: {}, reset: false });
    return w;
  }

  it('tells the board an open arrived before the socket connects', () => {
    const sockets = [];
    const w = openFrame(
      class {
        constructor(url) {
          this.url = url;
          sockets.push(this);
        }
      },
      7,
    );
    assert.deepEqual(w.posted.at(-1).message, { type: 'cck-term:opening', socketId: 7 });
    assert.equal(sockets.length, 1);
  });

  it('sends the Escape that Vimium ate, but not when the board takes the focus and gives it back', () => {
    const sent = [];
    let ws;
    const w = openFrame(
      class {
        static OPEN = 1;
        readyState = 1;
        constructor() {
          ws = this;
        }
        send(data) {
          sent.push(JSON.parse(data));
        }
      },
    );
    ws.onmessage({ data: JSON.stringify({ t: 'ready' }) });
    w.host.offsetWidth = 100;
    w.focus.frame = true;
    w.focus.element = w.win.document.body;
    const blur = (boardTook) => {
      sent.length = 0;
      w.frames.length = 0;
      w.terms[0].focused = false;
      w.textareaListeners.blur();
      if (boardTook) w.listeners.blur();
      for (const fn of w.frames) fn();
      return [sent.filter((m) => m.t === 'in').map((m) => m.d), w.terms[0].focused];
    };
    assert.deepEqual(blur(false), [['\x1b'], true]);
    assert.deepEqual(blur(true), [[], true]);
  });

  describe('focus reporting', () => {
    function setup() {
      const sent = [];
      const w = openFrame(
        class {
          static OPEN = 1;
          readyState = 1;
          send(data) {
            sent.push(JSON.parse(data));
          }
        },
      );
      const term = w.terms[0];
      const handler = term.csiHandlers.find((h) => h.id.prefix === '?' && h.id.final === 'h').fn;
      const enable = (params = [1004]) => {
        const swallowed = handler(params);
        term.modes.sendFocusMode = params.includes(1004) || term.modes.sendFocusMode;
        w.flush();
        return swallowed;
      };
      return { w, term, sent, enable };
    }

    it('sends focus-in when the app turns reporting on while the terminal has focus', () => {
      const { w, term, sent, enable } = setup();
      w.focus.frame = true;
      w.focus.element = term.textarea;
      assert.equal(enable(), false);
      assert.deepEqual(sent, [{ t: 'in', d: '\x1b[I' }]);
    });

    it('sends nothing when the frame or xterm does not have focus', () => {
      const { w, term, sent, enable } = setup();
      w.focus.frame = false;
      w.focus.element = term.textarea;
      enable();
      term.modes.sendFocusMode = false;
      w.focus.frame = true;
      w.focus.element = {};
      enable();
      assert.deepEqual(sent, []);
    });

    it('sends once while reporting stays on, and ignores other modes', () => {
      const { w, term, sent, enable } = setup();
      w.focus.frame = true;
      w.focus.element = term.textarea;
      enable([25]);
      assert.deepEqual(sent, []);
      enable();
      enable();
      assert.equal(sent.length, 1);
    });
  });
});

describe('ending a terminal from the board', () => {
  function closeWith(termSessionId) {
    const calls = [];
    const exitTerminalMode = appFunction('exitTerminalMode', {
      termState: { sessionId: termSessionId },
      terminalPaneFocused: () => false,
      leaveTerminalPane: () => {},
      detachTerminal: () => calls.push('detach'),
      leaveTerminalSplit: (id) => calls.push(`mode ${id} false`),
      syncTerminal: () => calls.push('sync'),
    });
    const close = appFunction('closeTerminalSession', {
      exitTerminalMode,
      terminalFetch: async (url, method) => calls.push(`${method} ${url}`),
      dropPlaceholder: () => {},
      apiPath: appFunction('apiPath', { encodeURIComponent }),
    });
    return { close, calls };
  }

  it('turns terminal mode off, so opening the session again does not resume it', async () => {
    const { close, calls } = closeWith('a');
    await close('b');
    assert.deepEqual(calls, ['mode b false', 'sync', 'DELETE /api/terminals/b']);
  });

  it('detaches the pane first when it shows that session', async () => {
    const { close, calls } = closeWith('a');
    await close('a');
    assert.deepEqual(calls, ['detach', 'mode a false', 'sync', 'DELETE /api/terminals/a']);
  });
});

describe('the installed xterm', () => {
  it('has the private method the frame calls to measure a font that loaded late', () => {
    const frame = readFileSync(path.join(__dirname, '..', 'public', 'terminal-frame.js'), 'utf8');
    assert.match(frame, /_charSizeService\?\.measure\(\)/);
    assert.match(readFileSync(require.resolve('@xterm/xterm'), 'utf8'), /_charSizeService\.measure\(\)/);
  });
});
