// A block of the terminal backend that the hub's app launcher opens with session.open.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { focusOf, is, openPage, settled, showTerminal, startBoard, waitFor } from './board.mjs';

const TYPE = 'x.files';

let board;
let page;
let closePage;
let one;
let two;
let asked;

before(async () => {
  board = await startBoard();
  one = await board.startSession('One');
  two = await board.startSession('Two');
});
after(() => board?.stop());

// The scratch board has no backend with blocks, so a plain shell takes the place of the block.
const listen = (p) =>
  p.route(
    (url) => url.pathname.startsWith('/api/panes/'),
    (route) => {
      const body = route.request().method() === 'POST' ? route.request().postDataJSON() : null;
      if (!body?.block) return route.continue();
      asked.push([new URL(route.request().url()).pathname.split('/').pop(), body]);
      const { block, ...shell } = body;
      return route.continue({ postData: JSON.stringify(shell) });
    },
  );

const openBlock = (sid, place) => page.evaluate(([s, t, p]) => openBlockTab(s, t, p), [sid, TYPE, place]);
const active = () => page.evaluate(() => activePane(paneSessionId())?.kind);
const pairs = () => page.locator('#pane-strip .pane-pair').count();
const shells = () => page.evaluate(() => paneLayout(paneSessionId()).panes.map((p) => p.id));

describe('a block from the app launcher', () => {
  beforeEach(async () => {
    asked = [];
    ({ page, closePage } = await openPage(board, one, { listen }));
  });
  afterEach(async () => {
    for (const sid of [one, two])
      for (const { id } of (await board.call('GET', `/api/panes/${sid}`)).panes) await board.call('DELETE', `/api/panes/${sid}/${id}`);
    await closePage();
  });

  it('opens in a new tab each time, over the terminal, with the keyboard in it', async () => {
    await showTerminal(page);
    await openBlock(one);
    await is(active, 'shell');
    const [first] = await shells();
    await is(() => focusOf(page), first);
    await openBlock(one);
    await is(async () => (await shells()).length, 2);
    assert.equal(await pairs(), 0);
    const call = [one, { kind: 'shell', target: board.cwd, block: TYPE }];
    assert.deepEqual(asked, [call, call]);
  });

  it('opens beside the current tab', async () => {
    await openBlock(one, 'beside');
    await is(pairs, 1);
    await is(active, 'shell');
  });

  it('opens in the named session when another one is on screen', async () => {
    await openBlock(two);
    await is(() => page.evaluate(() => paneSessionId()), two);
    await is(active, 'shell');
    assert.equal(asked[0][0], two);
  });
});

describe('what the program in a block asks for', () => {
  let ids;
  let frames;
  const toasts = () => page.evaluate(() => window.toasts);
  // What the server sends over the socket of the block.
  const sends = (frame, msg) => frame.evaluate((data) => sockets.at(-1).onmessage({ data }), JSON.stringify(msg));
  const clipboard = () => frames[1].evaluate(() => navigator.clipboard.readText());
  const keysIn = (i) => is(() => focusOf(page), ids[i]);

  before(async () => {
    asked = [];
    ({ page, closePage } = await openPage(board, one, {
      listen: async (p) => {
        await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        await p.addInitScript(() => {
          window.sockets = [];
          window.WebSocket = class extends WebSocket {
            constructor(...args) {
              super(...args);
              window.sockets.push(this);
            }
          };
        });
        await listen(p);
      },
    }));
    frames = [];
    for (let i = 0; i < 2; i++) {
      await openBlock(one);
      await is(async () => (await shells()).length, i + 1);
      ids = await shells();
      const el = await page.waitForSelector(`.pane-view[data-key="${one}/${ids[i]}"] iframe`);
      frames.push(await el.contentFrame());
      await waitFor(() => frames[i].evaluate(() => window.sockets?.at(-1)?.readyState === 1), 'the socket');
    }
    await keysIn(1);
    await page.evaluate(() => {
      for (const s of shellFrames.values()) s.block = 'x.files';
      const real = showToast;
      window.toasts = [];
      showToast = (text, ...rest) => {
        window.toasts.push(text);
        return real(text, ...rest);
      };
    });
  });
  after(async () => {
    for (const { id } of (await board.call('GET', `/api/panes/${one}`)).panes) await board.call('DELETE', `/api/panes/${one}/${id}`);
    await closePage();
  });
  beforeEach(() => page.evaluate(() => { window.toasts.length = 0; }));

  it('copies text for the tab with the keyboard only', async () => {
    await sends(frames[1], { t: 'copy', text: 'C:/a.txt' });
    await is(toasts, ['Copied to the clipboard']);
    assert.equal(await clipboard(), 'C:/a.txt');
    await sends(frames[0], { t: 'copy', text: 'stolen' });
    await settled(page);
    assert.equal(await clipboard(), 'C:/a.txt');
  });

  it('says that a copy failed', async () => {
    await page.evaluate((id) => focusPaneTarget(document.querySelector(`.pane-view[data-key$="/${id}"] iframe`)), ids[1]);
    await sends(frames[1], { t: 'copy' });
    await is(async () => /^Failed to copy/.test((await toasts())[0]), true);
  });

  it('shows a notification of another tab, as text, and none of the tab with the keyboard', async () => {
    await sends(frames[1], { t: 'notify', title: '', body: 'seen' });
    await sends(frames[0], { t: 'notify', title: 'Build', body: '<b>done</b>' });
    await is(toasts, ['Build: <b>done</b>']);
    await page.click('#toast button');
    await keysIn(0);
  });

  it('shows the progress on the tab until it is removed', async () => {
    const bar = () => page.evaluate((id) => {
      const el = document.querySelector(`.pane-tab[data-pane="${id}"] .progress`);
      return el && [el.className, el.style.width];
    }, ids[1]);
    await sends(frames[1], { t: 'progress', state: 'set', progress: 41 });
    await is(bar, ['progress set', '40%']);
    await sends(frames[1], { t: 'progress', state: 'error' });
    await is(bar, ['progress error', '100%']);
    await sends(frames[1], { t: 'progress', state: 'remove' });
    await is(bar, null);
    await sends(frames[1], { t: 'ready', progress: { state: 'set', progress: 60 } });
    await is(bar, ['progress set', '60%']);
    await sends(frames[1], { t: 'ready' });
    await is(bar, null);
  });

  it('moves the keyboard to a tab that a block with the keyboard opened, and not from another tab', async () => {
    await page.click(`#pane-strip .pane-tab[data-pane="${ids[0]}"]`);
    await frames[0].evaluate(() => document.querySelector('textarea').focus());
    await keysIn(0);
    await page.evaluate(([s, from, id]) => handlePaneShowEvent({ sessionId: s, paneId: id, title: 'x', from: [from] }), [one, ids[0], ids[1]]);
    await keysIn(1);
  });

  it('opens no file of another computer', async () => {
    await page.evaluate(() => openTerminalLink({ href: 'file:///C:/a.txt', ctrl: true }, 'build-box'));
    assert.deepEqual(await toasts(), ['That file is on build-box, not on this computer']);
    assert.equal((await shells()).length, 2);
  });
});

describe('a click on a link in a block', () => {
  let frame;
  let file;
  const previews = () => page.evaluate(() => window.previews);
  const keepTerminal = (p) =>
    p.addInitScript(() => {
      let Terminal;
      Object.defineProperty(window, 'Terminal', {
        get: () => Terminal,
        set(T) {
          Terminal = class extends T {
            constructor(...args) {
              super(...args);
              window.term = this;
            }
          };
        },
      });
    });

  before(async () => {
    file = path.join(board.cwd, 'linked.md');
    fs.writeFileSync(file, 'linked');
    ({ page, closePage } = await openPage(board, one, {
      listen: async (p) => {
        await keepTerminal(p);
        await listen(p);
      },
    }));
    asked = [];
    await openBlock(one);
    await is(active, 'shell');
    const [id] = await shells();
    const el = await page.waitForSelector(`.pane-view[data-key="${one}/${id}"] iframe`);
    frame = await el.contentFrame();
    await waitFor(() => frame.evaluate(() => window.term?.buffer.active.getLine(0)?.translateToString(true).length > 0), 'the shell');
    // The link that a program writes names the computer: file://my-pc/C:/dir/linked.md
    const href = pathToFileURL(file).href.replace('file://', `file://${os.hostname()}`);
    await frame.evaluate(([h, f]) => new Promise((r) => term.write(`\x1b[2J\x1b[H\x1b]8;;${h}\x07first\x1b]8;;\x07\r\n${f}\r\n`, r)), [href, file]);
    await page.evaluate(() => {
      const real = openPreviewByPath;
      window.previews = [];
      openPreviewByPath = (...args) => {
        window.previews.push(args[4]);
        return real(...args);
      };
    });
  });
  after(async () => {
    for (const { id } of (await board.call('GET', `/api/panes/${one}`)).panes) await board.call('DELETE', `/api/panes/${one}/${id}`);
    await closePage();
  });

  const setBlock = (block) =>
    page.evaluate((b) => {
      for (const s of shellFrames.values()) s.block = b;
    }, block);
  // Until xterm shows the link under the pointer, a click is not on it.
  const clickRow = async (row, modifiers = []) => {
    const box = await frame.locator('.xterm-screen').boundingBox();
    const size = await frame.evaluate(() => [term.cols, term.rows]);
    const at = [box.x + (2.5 * box.width) / size[0], box.y + ((row + 0.5) * box.height) / size[1]];
    await page.mouse.move(at[0], at[1] + (2 * box.height) / size[1]);
    await page.mouse.move(...at);
    await waitFor(() => frame.evaluate(() => !!term._core.linkifier._currentLink), 'the link');
    for (const key of modifiers) await page.keyboard.down(key);
    await page.mouse.down();
    await page.mouse.up();
    for (const key of modifiers) await page.keyboard.up(key);
    await settled(page);
  };

  it('opens nothing on the board, for a link of the program and a path in the text', async () => {
    await setBlock(TYPE);
    await clickRow(0);
    await clickRow(1);
    assert.deepEqual(await previews(), []);
    assert.equal(await page.evaluate(() => isAnyModalOpen()), false);
  });

  it('opens the preview in a shell', async () => {
    await setBlock(undefined);
    for (const row of [0, 1]) {
      await clickRow(row);
      await is(() => page.evaluate(() => isAnyModalOpen()), true);
      await page.evaluate(() => closeTopModal());
    }
    assert.deepEqual(await previews(), [null, null]);
  });

  it('opens the file as a pane with Ctrl', async () => {
    await setBlock(TYPE);
    await clickRow(0, ['Control']);
    await is(async () => (await page.evaluate(() => paneLayout(paneSessionId()).panes.map((p) => p.target))).includes(file), true);
  });
});
