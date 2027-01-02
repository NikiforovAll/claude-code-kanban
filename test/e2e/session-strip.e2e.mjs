// Ctrl+Tab: a quick press goes back, and a hold shows the strip of recent sessions.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { clickTab, is, openPage, sessionReady, settled, showTerminal, startBoard, waitFor } from './board.mjs';

const HTML = '<!doctype html><title>Page</title><body><p>A page</p><input>';

let board;
let one;
let two;
let three;
let names;
let keys;
let old;
let doc;
let page;
let closePage;

before(async () => {
  board = await startBoard();
  await board.setStyle('tab');
  three = await board.startSession('Three');
  two = await board.startSession('Two');
  one = await board.startSession('One');
  names = { [one]: 'One', [two]: 'Two', [three]: 'Three' };
  keys = await board.addAddon(one, 'keys', 'Keys', { place: 'pane' });
  old = await board.addAddon(one, 'old', 'Old', { place: 'pane' });
  doc = await board.addDocument(one, 'page.html', HTML);
});
after(() => board?.stop());

// Each test starts on One with Two before it.
beforeEach(async () => {
  ({ page, closePage } = await openPage(board, two));
  await waitFor(() => page.evaluate((ids) => ids.every((id) => sessions.some((s) => s.id === id)), [one, two, three]), 'the sessions');
  await page.evaluate((id) => revealSession(id), one);
  await sessionReady(page, one);
  await settled(page);
});
afterEach(async () => {
  await page?.keyboard.up('Control');
  await closePage?.();
});

const current = async () => names[await page.evaluate(() => currentSessionId)];
// The stand-in sessions have no name, so a tile shows the short id.
const tileOf = (id) => page.locator('#session-strip .st-tile', { hasText: id.slice(0, 8) });
const strip = () =>
  page.evaluate((known) => {
    const el = document.getElementById('session-strip');
    if (el.hidden) return null;
    const tiles = [...el.querySelectorAll('.st-tile')];
    return { names: tiles.map((t) => known[t.querySelector('.st-name').textContent]), on: tiles.findIndex((t) => t.classList.contains('on')) };
  }, Object.fromEntries(Object.entries(names).map(([id, name]) => [id.slice(0, 8), name])));
const marked = async () => (await strip())?.names[(await strip()).on];
const closed = () => is(strip, null);
const hold = async () => {
  await page.keyboard.down('Control');
  await page.keyboard.press('Tab');
  await waitFor(strip, 'the strip');
};
const release = async () => {
  await page.keyboard.up('Control');
  await settled(page);
};
const quick = async () => {
  await page.keyboard.down('Control');
  await page.keyboard.press('Tab');
  await release();
};
// Playwright keeps the page focused, so the test plays the loss of the window's focus.
const leaveWindow = async (frame) => {
  await page.evaluate(() => {
    document.hasFocus = () => false;
  });
  await frame.evaluate(() => window.dispatchEvent(new Event('blur')));
};
const focusedPath = async () => {
  for (const f of page.frames()) {
    const at = await f.evaluate(() => document.hasFocus() && document.activeElement.tagName !== 'IFRAME' && location.href).catch(() => null);
    if (at) return at;
  }
};

describe('a quick press', () => {
  it('goes to the session used before, and the next one returns, with no strip', async () => {
    await page.evaluate(() => {
      window.shown = 0;
      new MutationObserver(() => shown++).observe(document.getElementById('session-strip'), { attributes: true });
    });
    await quick();
    await is(current, 'Two');
    await quick();
    await is(current, 'One');
    assert.equal(await page.evaluate(() => shown), 0);
  });

  it('works with the keys of a session still on their way', async () => {
    for (let n = 0; n < 4; n++) await page.keyboard.press('Control+Tab');
    await settled(page);
    await is(current, 'One');
    await closed();
  });
});

describe('a hold', () => {
  it('shows the strip after 150 ms, with the current session first and the one before it marked', async () => {
    await page.evaluate(() => {
      addEventListener(
        'keydown',
        (e) => {
          if (e.key === 'Tab') window.pressedAt = performance.now();
        },
        true,
      );
      const el = document.getElementById('session-strip');
      new MutationObserver(() => (window.waited ??= performance.now() - pressedAt)).observe(el, { attributes: true });
    });
    await hold();
    assert.deepEqual(await strip(), { names: ['One', 'Two', 'Three'], on: 1 });
    const waited = await page.evaluate(() => window.waited);
    assert.ok(waited >= 149, `shown after ${waited} ms`);
    assert.equal(await current(), 'One');
    await release();
    await closed();
    await is(current, 'Two');
  });

  it('moves with Tab and Shift+Tab, and wraps at both ends', async () => {
    await hold();
    for (const [key, want] of [['Tab', 'Three'], ['Tab', 'One'], ['Shift+Tab', 'Three'], ['Shift+Tab', 'Two'], ['Shift+Tab', 'One'], ['Shift+Tab', 'Three']]) {
      await page.keyboard.press(key);
      assert.equal(await marked(), want);
    }
    await release();
    await is(current, 'Three');
  });

  it('starts at the last one with Shift+Tab', async () => {
    await page.keyboard.down('Control');
    await page.keyboard.press('Shift+Tab');
    await waitFor(strip, 'the strip');
    assert.equal(await marked(), 'Three');
  });

  it('closes on Esc and changes nothing, also after the release', async () => {
    await hold();
    await page.keyboard.press('Escape');
    await closed();
    await release();
    assert.equal(await current(), 'One');
  });

  it('closes when the window loses the focus', async () => {
    await hold();
    await leaveWindow(page.mainFrame());
    await closed();
    await release();
    assert.equal(await current(), 'One');
  });

  it('opens the session of a tile on a click', async () => {
    await hold();
    await tileOf(three).click();
    await closed();
    await is(current, 'Three');
    await release();
    assert.equal(await current(), 'Three');
  });

  it('keeps the order while it is held, and updates the states', async () => {
    await hold();
    await page.evaluate((id) => {
      const s = sessions.find((x) => x.id === id);
      s.modifiedAt = new Date(Date.now() + 60_000).toISOString();
      s.hasWaitingForUser = true;
      sessions.reverse();
      renderSessions();
    }, three);
    assert.deepEqual((await strip()).names, ['One', 'Two', 'Three']);
    assert.match(await tileOf(three).innerText(), /needs you/);
  });

  it('shows seven sessions at most, in one row', async () => {
    await page.evaluate((id) => {
      const s = sessions.find((x) => x.id === id);
      for (let n = 0; n < 9; n++) sessions.push({ ...s, id: crypto.randomUUID(), modifiedAt: new Date(n).toISOString() });
    }, three);
    await hold();
    const tops = await page.locator('#session-strip .st-tile').evaluateAll((tiles) => tiles.map((t) => t.getBoundingClientRect().top));
    assert.equal(tops.length, 7);
    assert.equal(new Set(tops).size, 1);
  });

  it('cuts a long name in the middle, so names that differ at the end stay apart', async () => {
    const name = 'Fix the flaky checkout test that fails only on';
    await page.evaluate(({ name, two, three }) => {
      sessions.find((s) => s.id === two).name = `${name} Windows`;
      sessions.find((s) => s.id === three).name = `${name} Linux`;
    }, { name, two, three });
    await hold();
    const names = await page.locator('#session-strip .st-name').evaluateAll((els) => els.map((e) => [e.textContent, e.title, e.scrollHeight <= e.clientHeight]));
    const cut = (end) => names.find(([, title]) => title === `${name} ${end}`);
    assert.match(cut('Windows')[0], /^Fix the .*…on Windows$/);
    assert.match(cut('Linux')[0], /^Fix the .*…on Linux$/);
    assert.ok(names.every(([, , fits]) => fits));
  });

  it('shows a stopped session that left the list', async () => {
    await page.evaluate((id) => {
      sessions = sessions.filter((s) => s.id !== id);
    }, two);
    await hold();
    assert.equal(await marked(), 'Two');
  });
});

describe('the focus in a frame', () => {
  const goesBack = async (from) => {
    const at = await focusedPath();
    assert.match(at ?? '', from);
    await hold();
    assert.equal(await marked(), 'Two');
    await page.keyboard.press('Escape');
    await closed();
    await release();
    assert.equal(await current(), 'One');
    assert.equal(await focusedPath(), at, 'the focus stays');
    await hold();
    await page.keyboard.press('Tab');
    await is(marked, 'Three');
    await page.keyboard.press('Shift+Tab');
    await is(marked, 'Two');
    await release();
    await is(current, 'Two');
    await closed();
  };
  const focusTerminal = async () => {
    await showTerminal(page);
    await page.locator('#terminal-host').click({ position: { x: 60, y: 60 } });
    await is(async () => /terminal\.html/.test((await focusedPath()) ?? ''), true);
  };
  const terminalFrame = () => page.frames().find((f) => f.url().includes('/terminal.html'));
  const inFrame = (selector) => page.frameLocator('.pane-view.on iframe').locator(selector);

  it('works in the terminal, which gets no Tab and no Esc and keeps the focus', async () => {
    await focusTerminal();
    const before = board.keysLog();
    await goesBack(/terminal\.html/);
    await showTerminal(page);
    await is(async () => /terminal\.html/.test((await focusedPath()) ?? ''), true);
    await quick();
    await is(current, 'One');
    await settled(page);
    // xterm reports its focus with ESC [ I and ESC [ O only when the program asks for it, and the stand-in does not.
    await page.keyboard.type('x');
    await waitFor(() => board.keysLog().length > before.length, 'the typed key');
    assert.equal(board.keysLog().slice(before.length), 'x');
  });

  it('opens the session of a tile on a click from the terminal', async () => {
    await focusTerminal();
    await hold();
    await tileOf(three).click();
    await is(current, 'Three');
    await release();
    assert.equal(await current(), 'Three');
    await closed();
  });

  it('closes when the terminal loses the focus', async () => {
    await focusTerminal();
    await hold();
    await leaveWindow(terminalFrame());
    await closed();
    await release();
    assert.equal(await current(), 'One');
  });

  it('opens the marked session when the terminal takes the focus during the hold', async () => {
    await showTerminal(page);
    await page.locator('#session-list, .sidebar').first().click({ position: { x: 5, y: 5 } });
    await page.evaluate(() => document.activeElement.blur());
    await hold();
    await page.evaluate(() => focusTerminalPane());
    await settled(page);
    assert.equal(await marked(), 'Two');
    await release();
    await is(current, 'Two');
    await closed();
  });

  for (const first of ['', 'Shift', 'Escape']) {
    it(`gives the terminal its keys when the hold comes after the release of Ctrl${first && `, with ${first} first`}`, async () => {
      await focusTerminal();
      const before = board.keysLog().length;
      await terminalFrame().evaluate(() => window.dispatchEvent(new Event('blur')));
      await page.evaluate(() => {
        startSessionStrip(1);
        terminalFrameSend('hold');
      });
      await waitFor(strip, 'the strip');
      if (first) await page.keyboard.press(first);
      await page.keyboard.type('ab');
      await waitFor(() => board.keysLog().length >= before + 2, 'the typed keys');
      assert.equal(board.keysLog().slice(before), 'ab');
      await closed();
      assert.equal(await current(), 'One');
    });
  }

  it('opens the marked session when Ctrl goes up in the terminal before the hold gets there', async () => {
    await focusTerminal();
    await page.evaluate(() => startSessionStrip(1));
    await page.keyboard.press('Control');
    await page.evaluate(() => terminalFrameSend('hold'));
    await is(current, 'Two');
    await closed();
  });

  for (const first of ['', 'Shift', 'Escape']) {
    it(`gives an HTML pane its keys when the release of Ctrl is lost${first && `, with ${first} first`}`, async () => {
      await clickTab(page, doc);
      await inFrame('input').click();
      await inFrame('input').evaluate((el) =>
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true, bubbles: true, cancelable: true })),
      );
      await waitFor(strip, 'the strip');
      if (first) await page.keyboard.press(first);
      await page.keyboard.type('ab');
      await is(() => inFrame('input').inputValue(), 'ab');
      await closed();
      assert.equal(await current(), 'One');
    });
  }

  it('works in an add-on', async () => {
    await clickTab(page, keys);
    await inFrame('h1').click();
    await goesBack(/\/keys$/);
  });

  it('works in an HTML pane', async () => {
    await clickTab(page, doc);
    await inFrame('p').click();
    await goesBack(/^about:srcdoc/);
  });

  it('works in a text field of an HTML pane', async () => {
    await clickTab(page, doc);
    await inFrame('input').click();
    await goesBack(/^about:srcdoc/);
  });

  it('leaves the key to an add-on whose helper cannot tell of the release', async () => {
    await clickTab(page, old);
    await inFrame('h1').click();
    await page.keyboard.down('Control');
    await page.keyboard.press('Tab');
    await settled(page);
    await closed();
    await release();
    assert.equal(await current(), 'One');
  });
});

describe('with one session or none', () => {
  for (const [what, keep] of [['one session', 1], ['none', 0]]) {
    it(`does nothing with ${what}`, async () => {
      await page.evaluate(
        ([id, n]) => {
          setSwapHistory([]);
          sessions = sessions.filter((s) => n && s.id === id);
          if (!n) currentSessionId = null;
        },
        [one, keep],
      );
      await page.keyboard.down('Control');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await settled(page);
      assert.equal(await strip(), null);
      await release();
      assert.equal(await current(), keep ? 'One' : undefined);
    });
  }
});
