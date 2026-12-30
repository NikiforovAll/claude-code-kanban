// The rail, the show card and the dock add-ons, with real keys and clicks in Chrome, in both terminal styles.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { startBoard, wait, waitFor } from './board.mjs';

const STYLES = { 'Tab style': 'tab', 'Quake style': 'quake' };
const DOCK = 'Alt+Shift+Enter';
const TERMINAL = 'Control+Backquote';
const RAIL = 'Control+Alt+Backquote';
const SIDEBAR = 'Alt+Backquote';

let board;
let page;
let errors = [];
let resizes = [];
let one;
let two;

before(async () => {
  board = await startBoard();
  one = await board.startSession('One');
  two = await board.startSession('Two');
  await board.addAddon(one, 'keys', 'Keys');
  await board.addAddon(one, 'plain', 'Plain');
  await board.addAddon(two, 'keys', 'Keys');
});
after(() => board?.stop());

const terminalOf = async (sid) => {
  const { sessions } = await board.call('GET', '/api/terminals');
  return sessions.find((t) => t.id === sid)?.terminalId;
};

async function writePost(sid, key, html = `<p>${key}</p>`) {
  const tid = await waitFor(() => terminalOf(sid), 'the terminal id');
  // The board refuses a post until it has read the new session's transcript.
  const { id, path } = await waitFor(
    () => board.call('POST', `/api/terminals/${tid}/show`, { sessionId: sid, title: key, key, kind: 'html' }),
    'the post',
  );
  fs.writeFileSync(path, html);
  return id;
}

// The board sends the post, then the save of its file.
const postSettles = () => wait(700);

async function post(...args) {
  const id = await writePost(...args);
  await postSettles();
  return id;
}

async function clearPosts(sid) {
  const tid = await waitFor(() => terminalOf(sid), 'the terminal id');
  await board.call('DELETE', `/api/terminals/${tid}/show`).catch(() => {});
}

const press = async (key) => {
  await page.keyboard.press(key);
  await wait(250);
};

const rail = (name) => page.locator(`#dock-rail [data-rail][title^="${name}"]`);
const cardButton = (name) => page.locator(`#show-card [data-show="${name}"]`);
const click = async (name) => {
  await rail(name).click();
  await wait(200);
};
const addonPage = (name) => page.frameLocator(`#dock-addon iframe[data-target$="/${name}"]`).locator('h1');

// What the user sees: the open panel, the rail buttons that are on, and where the keys go.
const look = () =>
  page.evaluate(() => {
    const card = document.getElementById('show-card');
    const addon = document.getElementById('dock-addon');
    const seen = (el) => el.checkVisibility() && el.getBoundingClientRect().width > 0;
    let panel = null;
    if (seen(addon)) panel = addon.querySelector('.show-title').textContent + (addon.classList.contains('expanded') ? ' expanded' : '');
    else if (seen(card)) {
      const how = ['collapsed', 'expanded', 'docked'].filter((c) => card.classList.contains(c)).join(' ') || 'floating';
      panel = `card ${how}`;
    }
    return { panel, on: [...document.querySelectorAll('#dock-rail .on')].map((b) => b.title.split(' ')[0]).join() };
  });

const focus = () =>
  page.evaluate(() => {
    const el = document.activeElement;
    // From one frame to another, the board's activeElement stays; the page and the card report their focus.
    if (dockFrameFocused() || el.closest('#dock-addon iframe')) return 'page';
    if (el.closest('#dock-addon')) return 'header';
    if (isShowCardFocused() || (el.tagName !== 'IFRAME' && el.closest('#show-card'))) return 'card';
    if (el.closest('#pane-views')) return 'document';
    if (el.closest('#terminal-pane, #show-card')) return 'terminal';
    return focusZone === 'sidebar' ? 'sidebar' : 'other';
  });

async function sees(panel, where) {
  const on = !panel ? '' : panel.startsWith('card') ? 'Show' : panel.split(' ')[0];
  const want = { panel, on, ...(where && { focus: where }) };
  const get = async () => ({ ...(await look()), ...(where && { focus: await focus() }) });
  await waitFor(async () => JSON.stringify(await get()) === JSON.stringify(want), '', 3000).catch(() => {});
  assert.deepEqual(await get(), want);
}

const terminalShown = () => page.evaluate(() => wantsTerminal());

async function onTerminal() {
  await waitFor(() => page.evaluate(() => terminalIds.has(currentSessionId)), 'the session');
  if (!(await terminalShown())) await press(TERMINAL);
  await waitFor(() => page.evaluate(() => wantsTerminal() && termState.attached), 'the terminal');
}

async function clickTerminal() {
  const { width } = await page.locator('#terminal-host').boundingBox();
  const right = await page.evaluate(() => document.documentElement.classList.contains('sidebar-right'));
  await page.locator('#terminal-host').click({ position: { x: right ? width - 60 : 60, y: 60 } });
  await waitFor(async () => (await focus()) === 'terminal', 'the focus on the terminal');
}

async function openPage(style, sid = one, buttons = 3, terminal = true) {
  await board.call('POST', '/api/config/terminal-tab', { value: style });
  const context = await board.browser.newContext({ viewport: { width: 1500, height: 900 } });
  page = await context.newPage();
  errors = [];
  resizes = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('websocket', (ws) =>
    ws.on('framesent', ({ payload }) => {
      if (String(payload).includes('"t":"resize"')) resizes.push(String(payload));
    }),
  );
  await page.goto(`${board.url}/?session=${sid}#t=${board.token}`);
  await waitFor(() => page.evaluate(([id, t]) => currentSessionId === id && terminalIds.has(id) === t, [sid, terminal]), 'the session');
  if (terminal) await onTerminal();
  await waitFor(async () => (await page.locator('#dock-rail [data-rail]').count()) === buttons, 'the rail');
  if (terminal) await clickTerminal();
}

async function switchTo(sid) {
  await page.locator(`.session-item[data-session-id="${sid}"]`).first().click();
  await waitFor(() => page.evaluate((id) => currentSessionId === id, sid), 'the session switch');
  await onTerminal();
  await wait(700);
}

async function scenario(style) {
  await clearPosts(one);
  await writePost(one, 'first');
  await writePost(one, 'second');
  await postSettles();
  await openPage(style);
}

function withScenario(style) {
  beforeEach(() => scenario(style));
  afterEach(async () => {
    await page?.context().close();
    assert.deepEqual(errors, []);
  });
}

for (const [name, style] of Object.entries(STYLES)) {
  // Where Ctrl+Alt+` puts the focus in an add-on that shares its keys.
  const opened = style === 'tab' ? 'page' : 'header';

  describe(`the rail, ${name}`, () => {
    withScenario(style);

    it('opens, switches and closes the items with clicks', async () => {
      await sees('card collapsed');
      await click('Show');
      await sees('card floating');
      await click('Keys');
      await sees('Keys');
      await click('Plain');
      await sees('Plain');
      await click('Show');
      await sees('card floating');
      await click('Show');
      await sees(null);
      await click('Plain');
      await sees('Plain');
      await click('Plain');
      await sees(null);
      await click('Keys');
      await page.locator('#dock-addon [data-dock="close"]').click();
      await sees(null);
    });

    it('docks and floats the card with its button and its key', async () => {
      await click('Show');
      await cardButton('dock').click();
      await sees('card docked');
      await cardButton('dock').click();
      await sees('card floating');
      await press(DOCK);
      await sees('card docked', 'card');
      await press(DOCK);
      await sees('card floating', 'card');
    });

    it('Ctrl+Alt+` goes to the last item and back to the terminal', async () => {
      await click('Keys');
      await clickTerminal();
      await press(RAIL);
      await sees('Keys', opened);
      await press(RAIL);
      await sees('Keys', 'terminal');
      await click('Keys');
      await clickTerminal();
      await press(RAIL);
      await sees('Keys', opened);
      await addonPage('keys').click();
      await sees('Keys', 'page');
      await press(RAIL);
      await sees('Keys', 'terminal');
      await click('Show');
      await clickTerminal();
      await press(RAIL);
      await sees('card floating', 'card');
      await press(RAIL);
      await sees('card floating', 'terminal');
    });

    it('Alt+` goes to the sidebar and back to the terminal', async () => {
      await click('Keys');
      await clickTerminal();
      await press(SIDEBAR);
      await sees('Keys', 'sidebar');
      await press(SIDEBAR);
      await sees('Keys', 'terminal');
      await press(RAIL);
      await press(SIDEBAR);
      await sees('Keys', 'sidebar');
      await press(SIDEBAR);
      await sees('Keys', 'terminal');
      await addonPage('keys').click();
      await press(SIDEBAR);
      await sees('Keys', 'sidebar');
      await press(SIDEBAR);
      await sees('Keys', 'terminal');
    });

    it('Ctrl+` goes from the sidebar to the terminal, then leaves the terminal', async () => {
      const onTerminal = () => page.evaluate(() => terminalSelected());
      await clickTerminal();
      await press(SIDEBAR);
      await sees('card collapsed', 'sidebar');
      await press(TERMINAL);
      await sees('card collapsed', 'terminal');
      assert.equal(await onTerminal(), true);
      await press(TERMINAL);
      await waitFor(async () => !(await onTerminal()), 'the terminal to go');
      await press(TERMINAL);
      await waitFor(onTerminal, 'the terminal');
      await sees('card collapsed', 'terminal');
      await press(SIDEBAR);
      await sees('card collapsed', 'sidebar');
      await press(TERMINAL);
      await press(TERMINAL);
      await waitFor(async () => !(await onTerminal()), 'the double press to leave the terminal');
    });

    for (const [name, key] of Object.entries({ 'Ctrl+`': TERMINAL, 'Alt+`': SIDEBAR })) {
      it(`${name} opens a closed terminal again`, async () => {
        const sid = await board.startSession('Closed');
        await switchTo(sid);
        await clickTerminal();
        await press('Alt+Shift+Backquote');
        await waitFor(() => page.evaluate(() => !wantsTerminal() && !runningTerminals.has(currentSessionId)), 'the close');
        await press(key);
        await waitFor(() => page.evaluate(() => wantsTerminal() && termState.attached), 'the terminal');
        assert.equal(await focus(), 'terminal');
      });
    }

    it('Ctrl+` leaves the terminal and comes back to the same open panel', async () => {
      await click('Keys');
      await clickTerminal();
      await press(TERMINAL);
      assert.equal(await terminalShown(), false);
      await press(TERMINAL);
      assert.equal(await terminalShown(), true);
      await sees('Keys', 'terminal');
    });

    it('gives the terminal the full width under an expanded panel, and its place beside it again', async () => {
      const width = async () => (await page.locator('#terminal-pane').boundingBox()).width;
      const full = await page.evaluate(() => dockHostWidth());
      await click('Keys');
      const beside = await width();
      assert.ok(beside < full - 300, `${beside} of ${full}`);
      await page.locator('#dock-addon .show-title').click();
      await press('Alt+Enter');
      await sees('Keys expanded');
      assert.ok(Math.abs((await width()) - full) <= 1, `${await width()} of ${full}`);
      await press('Alt+Enter');
      await sees('Keys');
      assert.equal(await width(), beside);
    });

    it('Ctrl+` goes from an add-on to the terminal, and the add-on stays', async () => {
      await click('Keys');
      for (const from of ['header', 'page']) {
        for (const expanded of [false, true]) {
          await clickTerminal();
          await press(RAIL);
          if (expanded) await press('Alt+Enter');
          if (from === 'page') await addonPage('keys').click();
          else await page.locator('#dock-addon .show-title').click();
          await sees(expanded ? 'Keys expanded' : 'Keys', from);
          await press(TERMINAL);
          await sees('Keys', 'terminal');
          assert.equal(await terminalShown(), true);
        }
      }
    });

    it('Ctrl+` leaves the terminal after a click from the card into it', async () => {
      await click('Show');
      await cardButton('dock').click();
      await page.frameLocator('#show-card iframe').locator('p').click();
      await sees('card docked', 'card');
      await clickTerminal();
      const typed = board.keysLog().length;
      await press('q');
      await waitFor(() => board.keysLog().slice(typed).includes('q'), 'the key in claude');
      await press(TERMINAL);
      assert.equal(await terminalShown(), false);
    });

    it('Ctrl+` leaves the terminal after a click from an add-on into it', async () => {
      await click('Keys');
      await addonPage('keys').click();
      await sees('Keys', 'page');
      await clickTerminal();
      await press(TERMINAL);
      assert.equal(await terminalShown(), false);
    });

    it('Ctrl+` goes from the card to the terminal, and the card stays', async () => {
      const header = page.locator('#show-card .show-head [data-show="expand"]');
      await click('Show');
      for (const panel of ['card floating', 'card docked']) {
        if (panel === 'card docked') await cardButton('dock').click();
        for (const from of ['header', 'body']) {
          for (const expanded of [false, true]) {
            await clickTerminal();
            await press(RAIL);
            if (expanded) await press('Alt+Enter');
            if (from === 'header') await header.focus();
            await waitFor(() => page.evaluate((body) => isShowCardFocused() === body, from === 'body'), `the focus on the ${from}`);
            assert.match((await look()).panel, expanded ? /expanded/ : new RegExp(panel));
            await press(TERMINAL);
            await sees(panel, 'terminal');
            assert.equal(await terminalShown(), true);
          }
        }
      }
      await cardButton('collapse').click();
      await cardButton('collapse').focus();
      await press(TERMINAL);
      await sees('card collapsed', 'terminal');
      assert.equal(await terminalShown(), true);
    });

    it('Alt+W closes the panel that has the focus, and goes to claude from the terminal', async () => {
      await click('Keys');
      await clickTerminal();
      const typed = board.keysLog().length;
      await press('Alt+w');
      await sees('Keys', 'terminal');
      await waitFor(() => board.keysLog().slice(typed).includes('\x1bw'), 'Alt+W in claude');
      await press(RAIL);
      await press('Alt+w');
      await sees(null, 'terminal');
      await click('Keys');
      await addonPage('keys').click();
      await press('Alt+w');
      await sees(null, 'terminal');
      await click('Show');
      await page.locator('#show-card .show-head .show-title').click();
      await press('Alt+w');
      await sees(null, 'terminal');
    });

    it('Esc steps back from the panel, and goes to claude from the terminal', async () => {
      await click('Keys');
      await clickTerminal();
      const typed = board.keysLog().length;
      await press('Escape');
      await sees('Keys', 'terminal');
      await waitFor(() => board.keysLog().slice(typed).includes('\x1b'), 'Esc in claude');
      await press(RAIL);
      await page.locator('#dock-addon .show-title').click();
      await press('Alt+Enter');
      await sees('Keys expanded', 'header');
      await press('Escape');
      await sees('Keys', 'header');
      await press('Escape');
      await sees('Keys', 'terminal');
      await addonPage('keys').click();
      await press('Escape');
      await sees('Keys', 'page');
      await click('Show');
      await page.locator('#show-card .show-head .show-title').click();
      await press('Escape');
      await sees('card collapsed', 'terminal');
    });

    it('Alt+Down and Alt+Up step through the items from each place', async () => {
      await click('Keys');
      await clickTerminal();
      await press('Alt+ArrowDown');
      await sees('Plain', 'header');
      await press('Alt+ArrowDown');
      await sees('card floating', 'card');
      await press('Alt+ArrowUp');
      await sees('Plain', 'header');
      await press('Alt+ArrowUp');
      await sees('Keys', 'header');
      await addonPage('keys').click();
      await press('Alt+ArrowDown');
      await sees('Plain', 'header');
    });

    it('a page that does not share its keys keeps them', async () => {
      await click('Plain');
      await addonPage('plain').click();
      for (const key of [RAIL, SIDEBAR, 'Alt+w', 'Escape', 'Alt+ArrowDown']) {
        await press(key);
        await sees('Plain', 'page');
      }
    });

    it('keeps the open item per session over a switch', async () => {
      await click('Keys');
      await switchTo(two);
      await sees(null);
      await click('Keys');
      await sees('Keys');
      await click('Keys');
      await switchTo(one);
      await sees('Keys');
      await click('Show');
      await cardButton('dock').click();
      await switchTo(two);
      await sees(null);
      await switchTo(one);
      await sees('card docked');
    });

    it('keeps the open item over a reload', async () => {
      for (const [item, panel] of [['Plain', 'Plain'], ['Show', 'card floating']]) {
        await click(item);
        await page.reload();
        await onTerminal();
        await sees(panel);
      }
    });

    it('is on the side away from the sidebar', async () => {
      await click('Keys');
      const order = (panel = '#dock-addon') =>
        page.evaluate((panel) => {
          const left = (s) => document.querySelector(s).getBoundingClientRect().left;
          return ['.sidebar', panel, '#dock-rail', '#terminal-host'].sort((a, b) => left(a) - left(b));
        }, panel);
      assert.deepEqual(await order(), ['.sidebar', '#terminal-host', '#dock-addon', '#dock-rail']);
      await page.evaluate(() => applyHubSettings({ sidebarSide: 'right' }));
      await wait(300);
      assert.deepEqual(await order(), ['#dock-rail', '#dock-addon', '#terminal-host', '.sidebar']);
      const place = await page.locator('#dock-addon').boundingBox();
      await click('Show');
      await cardButton('dock').click();
      await sees('card docked');
      assert.deepEqual(await order('#show-card'), ['#dock-rail', '#show-card', '#terminal-host', '.sidebar']);
      assert.deepEqual(await page.locator('#show-card').boundingBox(), place);
      const edge = await page.locator('#show-card .show-dock-edge').boundingBox();
      await page.mouse.move(edge.x + 2, edge.y + 200);
      await page.mouse.down();
      await page.mouse.move(edge.x + 62, edge.y + 200, { steps: 4 });
      await page.mouse.up();
      await wait(200);
      assert.equal((await page.locator('#show-card').boundingBox()).width, place.width + 60);
      await page.locator('#show-card .show-dock-edge').dblclick();
      await click('Keys');
      await sees('Keys');
      await clickTerminal();
      await press(SIDEBAR);
      await sees('Keys', 'sidebar');
      await press(SIDEBAR);
      await sees('Keys', 'terminal');
    });

    const over = (selector) =>
      page.evaluate((s) => {
        const r = document.getElementById('dock-rail').getBoundingClientRect();
        return !!document.elementFromPoint(r.left + r.width / 2, r.top + 20)?.closest(s);
      }, selector);

    const beside = style === 'tab';

    it('the Session Log closes the open item, and the item closes the log', { skip: !beside }, async () => {
      const log = () => page.evaluate(() => messagePanelOpen);
      await click('Keys');
      await clickTerminal();
      await press('Control+Shift+l');
      await sees(null, 'terminal');
      assert.deepEqual([await log(), await over('#dock-rail')], [true, true]);
      await click('Keys');
      await sees('Keys');
      assert.equal(await log(), false);
      await press(RAIL);
      await press('Control+Shift+l');
      await sees(null, 'terminal');
      assert.equal(await log(), true);
      await press(RAIL);
      await sees('Keys');
      assert.equal(await log(), false);
    });

    it('the task details close the open item, and the item closes the details', { skip: !beside }, async () => {
      const details = () => page.evaluate(() => detailPanel.classList.contains('visible'));
      await click('Keys');
      await press(TERMINAL);
      if (await terminalShown()) await press(TERMINAL);
      await page.locator('.task-card').first().click();
      await sees(null);
      assert.deepEqual([await details(), await over('#dock-rail')], [true, true]);
      await click('Keys');
      await sees('Keys');
      assert.equal(await details(), false);
    });

    it('the Session Log covers the rail and leaves the open item', { skip: beside }, async () => {
      await click('Keys');
      await clickTerminal();
      resizes.length = 0;
      await press('Control+Shift+l');
      await waitFor(() => over('#message-panel'), 'the Session Log over the rail');
      await sees('Keys');
      await press('Control+Shift+l');
      await waitFor(() => over('#dock-rail'), 'the rail back');
      await sees('Keys');
      assert.deepEqual(resizes, []);
    });

    it('the task details cover the rail and leave the open item', { skip: beside }, async () => {
      await click('Keys');
      await clickTerminal();
      await press(TERMINAL);
      await page.locator('.task-card').first().click();
      await press(TERMINAL);
      await waitFor(() => over('#detail-panel'), 'the task details over the rail');
      await sees('Keys');
      await page.locator('#close-detail').click();
      await waitFor(() => over('#dock-rail'), 'the rail back');
      await sees('Keys');
    });

    it('does not resize the terminal when the terminal goes and comes back', async () => {
      for (const item of ['Keys', 'Show']) {
        await click(item);
        if (item === 'Show') await cardButton('dock').click();
        await wait(500);
        resizes.length = 0;
        for (let i = 0; i < 2; i++) {
          await press(TERMINAL);
          await wait(300);
          await press(TERMINAL);
          await wait(500);
        }
        assert.deepEqual(resizes, [], item);
      }
    });
  });

  describe(`a peek from the rail, ${name}`, () => {
    withScenario(style);

    const PEEK = '.rail-peek';
    const peeks = async () => (await page.locator(PEEK).count()) > 0;
    const onRail = async () => {
      const r = await page.locator('#dock-rail').boundingBox();
      await page.mouse.move(r.x + 12, r.y + r.height - 200);
      await page.mouse.move(r.x + 12, r.y + r.height - 150);
      await wait(400);
    };
    // To the header of the page: the driver sends a move over a frame only to the frame, so the board would not see it.
    const onPage = async () => {
      await page.mouse.move(700, 8, { steps: 4 });
      await wait(600);
    };
    const inPanel = async (selector = '#dock-addon') => {
      const p = await page.locator(selector).boundingBox();
      await page.mouse.move(p.x + p.width / 2, p.y + p.height / 2, { steps: 6 });
      await wait(600);
    };
    const record = () => page.evaluate(() => JSON.stringify(railOf(railOwner())));

    it('shows the last add-on over the page, and goes with the pointer', async () => {
      await click('Plain');
      await click('Plain');
      await clickTerminal();
      await wait(400);
      resizes.length = 0;
      const [was, width] = [await record(), (await page.locator('#terminal-pane').boundingBox()).width];
      await onRail();
      await sees('Plain', 'terminal');
      await inPanel();
      await sees('Plain', 'terminal');
      assert.equal((await page.locator('#terminal-pane').boundingBox()).width, width);
      const typed = board.keysLog().length;
      await press('q');
      await waitFor(() => board.keysLog().slice(typed).includes('q'), 'the key in claude');
      await onPage();
      await sees(null, 'terminal');
      assert.equal(await record(), was);
      assert.deepEqual(resizes, []);
    });

    it('keeps the size of the page of the terminal', async () => {
      const frame = page.frames().find((f) => f.url().includes('terminal.html'));
      for (const name of ['Keys', 'Show']) {
        await click(name);
        await click(name);
        await wait(600);
        await frame.evaluate(() => {
          window.sizes = [];
          addEventListener('resize', () => window.sizes.push(innerWidth));
        });
        resizes.length = 0;
        await onRail();
        assert.equal(await peeks(), true);
        await onPage();
        assert.equal(await peeks(), false);
        assert.deepEqual([await frame.evaluate(() => window.sizes), resizes], [[], []], name);
      }
    });

    it('comes neither from an icon, nor on the way past the rail, nor over an open panel', async () => {
      await click('Keys');
      await clickTerminal();
      await onRail();
      await sees('Keys');
      assert.equal(await peeks(), false);
      await click('Keys');
      await rail('Plain').hover();
      await wait(400);
      await sees(null);
      const r = await page.locator('#dock-rail').boundingBox();
      await page.mouse.move(r.x + 12, r.y + r.height - 150);
      await onPage();
      await sees(null);
      await click('Show');
      await onRail();
      await sees('card floating');
      assert.equal(await peeks(), false);
    });

    it('opens for real with a click on an icon', async () => {
      for (const name of ['Keys', 'Plain']) {
        await click('Keys');
        await click('Keys');
        await onRail();
        await sees('Keys');
        await click(name);
        assert.equal(await peeks(), false);
        await onPage();
        await sees(name);
        await click(name);
        await sees(null);
      }
    });

    it('stays while the user works in it', async () => {
      await click('Keys');
      await click('Keys');
      await clickTerminal();
      await onRail();
      await addonPage('keys').click();
      await onPage();
      await sees('Keys', 'page');
      await clickTerminal();
      await waitFor(async () => !(await peeks()), 'the end of the peek');
      await sees(null, 'terminal');
      await onRail();
      await page.locator('#dock-addon [data-dock="expand"]').click();
      await sees('Keys expanded');
      assert.equal(await peeks(), false);
      await page.locator('#dock-addon [data-dock="expand"]').click();
      await onPage();
      await sees('Keys');
    });

    it('goes with its close button and its key, and does not come back by itself', async () => {
      await click('Keys');
      await click('Keys');
      await onRail();
      await page.locator('#dock-addon [data-dock="close"]').click();
      await wait(500);
      await sees(null);
      await click('Keys');
      await clickTerminal();
      await press(RAIL);
      await onRail();
      await press('Alt+w');
      await wait(500);
      await sees(null);
    });

    it('shows the card in the panel when it was last, and changes nothing of it', async () => {
      for (const [open, icon] of [['card floating', null], ['card docked', 'dock']]) {
        await click('Show');
        if (icon) await cardButton(icon).click();
        await sees(open);
        await click('Show');
        await sees(null);
        await clickTerminal();
        const was = await record();
        await onRail();
        await sees('card docked', 'terminal');
        await inPanel('#show-card');
        await sees('card docked', 'terminal');
        await onPage();
        await sees(null, 'terminal');
        assert.equal(await record(), was);
        await onRail();
        await click('Show');
        await sees(open);
        await click('Show');
      }
    });

    it('takes the collapsed card and gives it back', async () => {
      await sees('card collapsed');
      await onRail();
      await sees('card docked');
      await cardButton('collapse').click();
      await sees('card collapsed');
      await onPage();
      await onRail();
      await cardButton('expand').click();
      await sees('card expanded');
      assert.equal(await page.evaluate(() => showState.docked), false);
    });

    it('works with the sidebar on the right', async () => {
      await click('Keys');
      await click('Keys');
      await page.evaluate(() => document.documentElement.classList.add('sidebar-right'));
      await wait(300);
      await onRail();
      await inPanel();
      await sees('Keys');
      const [r, p] = [await page.locator('#dock-rail').boundingBox(), await page.locator('#dock-addon').boundingBox()];
      assert.equal(p.x, r.x + r.width);
      await onPage();
      await sees(null);
    });

    it('comes on the Board too', { skip: style !== 'tab' }, async () => {
      await click('Plain');
      await click('Plain');
      await press(TERMINAL);
      await onRail();
      await inPanel();
      await sees('Plain');
      await onPage();
      await sees(null);
    });

    it('goes when the session changes', async () => {
      await click('Keys');
      await click('Keys');
      await onRail();
      await page.evaluate((sid) => document.querySelector(`.session-item[data-session-id="${sid}"]`).click(), two);
      await waitFor(() => page.evaluate((id) => currentSessionId === id, two), 'the session switch');
      await wait(500);
      await sees(null);
      assert.equal(await peeks(), false);
    });
  });

  describe(`/clear, ${name}`, () => {
    it('keeps an add-on of every session open, and drops one of the old session', async () => {
      const sid = await board.startSession('Cleared');
      const id = await board.addAddon('global', 'keys?everywhere', 'Everywhere');
      await board.addAddon(sid, 'plain', 'Plain');
      await openPage(style, sid, 2);
      try {
        await click('Everywhere');
        await clickTerminal();
        await page.keyboard.type('/clear');
        await wait(500);
        const size = resizes.at(-1);
        resizes.length = 0;
        await page.keyboard.press('Enter');
        const next = await board.clearedTo(sid);
        await waitFor(() => page.evaluate((x) => currentSessionId === x, next), 'the page to follow');
        await waitFor(async () => (await page.locator('#dock-rail [data-rail]').count()) === 1, 'the new rail');
        await sees('Everywhere', 'terminal');
        await wait(500);
        // The page connects again under the new id, and sends the size it has.
        assert.deepEqual(resizes.filter((x) => x !== size), []);
      } finally {
        await page.context().close();
        await board.call('DELETE', `/api/addons/${id}?session=${sid}`);
      }
    });
  });

  describe(`a post, ${name}`, () => {
    withScenario(style);

    const marked = () => rail('Show').evaluate((b) => b.classList.contains('dot'));
    const title = () => page.locator('#show-card .show-title').textContent();
    const pager = () => page.locator('#show-card .show-pos').evaluate((el) => [el.textContent, el.classList.contains('dot')]);

    async function opensOnClick() {
      assert.equal(await marked(), true);
      await click('Show');
      await sees('card floating');
      assert.equal(await title(), 'third');
      assert.equal(await marked(), false);
    }

    for (const docked of [false, true]) {
      const panel = docked ? 'card docked' : 'card floating';
      it(`opens the collapsed card on a new card, ${panel}, and keeps the keys in the terminal`, async () => {
        if (docked) {
          await click('Show');
          await cardButton('dock').click();
          await cardButton('collapse').click();
        }
        await clickTerminal();
        await sees('card collapsed', 'terminal');
        await post(one, 'third');
        await sees(panel, 'terminal');
        assert.equal(await title(), 'third');
        assert.equal(await marked(), false);
        await page.keyboard.type('abc', { delay: 60 });
        await sees(panel, 'terminal');
      });
    }

    it('leaves the card collapsed on an update', async () => {
      await clickTerminal();
      await post(one, 'first');
      await sees('card collapsed', 'terminal');
      assert.equal(await marked(), true);
      await click('Show');
      assert.equal(await title(), 'first');
    });

    it('with the card closed', async () => {
      await click('Show');
      await click('Show');
      await clickTerminal();
      await post(one, 'third');
      await sees(null, 'terminal');
      await opensOnClick();
    });

    it('with an add-on in the dock', async () => {
      await click('Keys');
      await clickTerminal();
      resizes.length = 0;
      await post(one, 'third');
      await sees('Keys', 'terminal');
      assert.deepEqual(resizes, []);
      await opensOnClick();
    });

    it('with another card on screen, which stays', async () => {
      await click('Show');
      await clickTerminal();
      const reading = await title();
      await post(one, 'third');
      await sees('card floating', 'terminal');
      assert.equal(await title(), reading);
      assert.deepEqual(await pager(), ['2/3', true]);
      assert.equal(await marked(), true);
      await cardButton('next').click();
      assert.equal(await title(), 'third');
      assert.deepEqual(await pager(), ['3/3', false]);
      assert.equal(await marked(), false);
      await post(one, 'first');
      assert.equal(await title(), 'third');
      assert.deepEqual(await pager(), ['3/3', true]);
    });

    it('with the terminal out of view, and after a reload', async () => {
      await click('Keys');
      await clickTerminal();
      await press(TERMINAL);
      await post(one, 'third');
      assert.equal(await terminalShown(), false);
      await page.reload();
      await onTerminal();
      await sees('Keys');
      await opensOnClick();
    });

    it('with another session on screen', async () => {
      await click('Show');
      await click('Show');
      await switchTo(two);
      await post(one, 'third');
      assert.equal(await page.evaluate(() => currentSessionId), two);
      await sees(null);
      await switchTo(one);
      await sees(null);
      await opensOnClick();
    });

    it('opens the collapsed card of another session for when the user is back', async () => {
      await switchTo(two);
      await post(one, 'third');
      assert.equal(await page.evaluate(() => currentSessionId), two);
      await sees(null);
      await switchTo(one);
      await sees('card floating');
      assert.equal(await title(), 'third');
      assert.equal(await marked(), false);
    });

    it('while `card show` still opens it', async () => {
      const id = await post(one, 'third');
      await click('Keys');
      await board.call('POST', `/api/terminals/${await terminalOf(one)}/dock`, { item: 'card', action: 'show', id });
      await sees('card floating');
      assert.equal(await title(), 'third');
      assert.equal(await marked(), false);
    });
  });

  describe(`a post with no add-on, ${name}`, () => {
    it('opens the first card, then marks the button that opens it', async () => {
      const sid = await board.startSession('Bare');
      await openPage(style, sid, 0);
      try {
        const count = page.locator('#show-card .show-pos');
        await post(sid, 'one');
        assert.equal((await look()).panel, 'card floating');
        assert.equal(await count.evaluate((el) => el.classList.contains('dot')), false);
        await cardButton('close').click();
        const chip = style === 'tab' ? rail('Show') : page.locator('#show-reopen');
        assert.equal(await page.locator('#show-reopen').isVisible(), style !== 'tab');
        const dot = () => chip.evaluate((el) => el.classList.contains('dot'));
        assert.equal(await chip.isVisible(), true);
        await post(sid, 'two');
        assert.equal((await look()).panel, null);
        assert.equal(await dot(), true);
        await chip.click();
        await wait(200);
        assert.deepEqual([(await look()).panel, await page.locator('#show-card .show-title').textContent()], ['card floating', 'two']);
        assert.equal(await dot(), false);
      } finally {
        await page.context().close();
      }
    });
  });
}

describe('the rail on the other tabs, Tab style', () => {
  let doc;
  before(async () => {
    doc = await board.addDocument(one);
  });
  withScenario('tab');

  const box = async (selector) => page.locator(selector).boundingBox();
  const showTab = async (id, body = {}) => {
    await board.call('POST', `/api/panes/${one}/${id}/show`, body);
    await wait(500);
  };

  it('keeps the panel on the Board and a document, and resizes no terminal', async () => {
    await click('Keys');
    await wait(500);
    resizes.length = 0;
    await press(TERMINAL);
    await sees('Keys');
    await showTab(doc);
    await sees('Keys');
    const [left, panel] = [await box('#pane-split'), await box('#dock-addon')];
    assert.ok(left.x + left.width <= panel.x + 1);
    await press(TERMINAL);
    await sees('Keys', 'terminal');
    assert.deepEqual(resizes, []);
  });

  it('goes with Ctrl+Alt+` to the panel and back to the tab, and with Ctrl+` to the terminal', async () => {
    await click('Keys');
    await click('Keys');
    await showTab(doc);
    await page.locator('.pane-view:visible').first().click();
    await press(RAIL);
    await sees('Keys', 'page');
    await press(RAIL);
    await sees('Keys', 'document');
    assert.equal(await terminalShown(), false);
    await showTab('board');
    await press(RAIL);
    await sees('Keys', 'page');
    await press(RAIL);
    await sees('Keys', 'other');
    assert.equal(await page.evaluate(() => focusZone), 'board');
    await press(RAIL);
    await press(TERMINAL);
    await sees('Keys', 'terminal');
    await press(TERMINAL);
    assert.equal(await terminalShown(), false);
    await sees('Keys');
  });

  it('closes the panel with Alt+W and Esc leaves it, back to the tab', async () => {
    await click('Keys');
    await showTab('board');
    await page.locator('#dock-addon .show-title').click();
    await press('Escape');
    await sees('Keys', 'other');
    assert.equal(await terminalShown(), false);
    await page.locator('#dock-addon .show-title').click();
    await press('Alt+w');
    await sees(null, 'other');
    assert.equal(await terminalShown(), false);
  });

  it('floats the card on a tab where the user opens it, at the place and size of the terminal, and resizes nothing', async () => {
    await click('Show');
    await sees('card floating');
    await wait(400);
    const [host, over] = [await box('#terminal-host'), await box('#show-card')];
    resizes.length = 0;
    await press(TERMINAL);
    await sees(null);
    await click('Show');
    await sees('card floating');
    await wait(400);
    const [split, card] = [await box('#pane-split'), await box('#show-card')];
    const inset = (area, r) => [area.x + area.width - r.x - r.width, r.y - area.y];
    assert.deepEqual(inset(split, card), inset(host, over));
    assert.ok(Math.abs(card.width - over.width) <= 8, `${card.width} ${over.width}`);
    await showTab(doc);
    await sees('card floating');
    await press(TERMINAL);
    await sees('card floating', 'terminal');
    await press(TERMINAL);
    await sees('card floating');
    assert.deepEqual(resizes, []);
  });

  it('closes and leaves the floating card there with its keys', async () => {
    await press(TERMINAL);
    await click('Show');
    await page.locator('#show-card .show-title').click();
    await sees('card floating', 'card');
    await press('Alt+Enter');
    await sees('card expanded');
    await showTab(doc);
    await sees('card floating');
    await showTab('board');
    await page.locator('#show-card .show-title').click();
    await press('Escape');
    await sees(null, 'other');
    await click('Show');
    await sees('card floating');
    await page.locator('#show-card .show-title').click();
    await press('Alt+w');
    await sees(null, 'other');
    await press(TERMINAL);
    await click('Show');
    await sees('card floating');
    await press(TERMINAL);
    await sees(null);
  });

  it('opens the card in the way last used, and an add-on takes its place', async () => {
    await press(TERMINAL);
    await click('Show');
    await click('Keys');
    await sees('Keys');
    await click('Show');
    await sees('card floating');
    await page.locator('#show-card .show-title').click();
    await press(DOCK);
    await sees('card docked');
    await click('Keys');
    await click('Show');
    await sees('card docked');
    await press(TERMINAL);
    await sees('card docked', 'terminal');
    await press(TERMINAL);
    await page.locator('#show-card .show-title').click();
    await press(DOCK);
    await sees('card floating');
  });

  it('keeps the floating card over the side of the terminal in a split, and over the page in a split without it', async () => {
    await click('Show');
    await showTab(doc, { beside: 'terminal' });
    await sees('card floating');
    const within = async (selector) => {
      const [area, card] = [await box(selector), await box('#show-card')];
      return card.x >= area.x && card.x + card.width <= area.x + area.width;
    };
    assert.equal(await within('#terminal-pane'), true);
    await showTab(doc, { beside: 'board' });
    await sees(null);
    await click('Show');
    await sees('card floating');
    const card = await box('#show-card');
    const [area, divider] = [await box('#pane-split'), await box('#pane-divider')];
    assert.ok(divider && area.x + area.width - card.x - card.width <= 9);
    await page.locator('#show-card .show-title').click();
    await press('Alt+Enter');
    const onTop = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y).closest('#show-card'), { x: divider.x + 3, y: divider.y + 200 });
    assert.equal(onTop, true);
    await board.call('POST', `/api/panes/${one}/${doc}/show`, { alone: true });
    await wait(300);
  });

  it('opens on a new card only when the terminal shows', async () => {
    await press(TERMINAL);
    await click('Show');
    await page.locator('#show-card .show-title').click();
    await press('Escape');
    await post(one, 'third');
    await sees(null);
    assert.equal(await rail('Show').evaluate((b) => b.classList.contains('dot')), true);
    await press(TERMINAL);
    await sees('card floating', 'terminal');
    assert.equal(await page.locator('#show-card .show-title').textContent(), 'third');
    await press(TERMINAL);
    await sees(null);
  });

  it('leaves each side of a split 320 px, else lies over it', async () => {
    await click('Keys');
    await showTab(doc, { beside: 'terminal' });
    const sides = async () => {
      const [t, p] = [await box('#terminal-pane'), await box('.pane-view:visible')];
      return [t.width, p.width];
    };
    assert.ok(Math.min(...(await sides())) >= 319, String(await sides()));
    await sees('Keys');
    await page.setViewportSize({ width: 1000, height: 800 });
    await wait(500);
    assert.equal(await page.evaluate(() => railBox.classList.contains('panel-over')), true);
    await sees('Keys');
    await board.call('POST', `/api/panes/${one}/${doc}/show`, { alone: true });
  });

  it('takes an expanded panel back to its size on another tab', async () => {
    await click('Keys');
    await page.locator('#dock-addon .show-title').click();
    await press('Alt+Enter');
    await sees('Keys expanded');
    await showTab(doc);
    await sees('Keys');
  });

  it('has the add-ons of a session with no terminal, and keeps what was open', async () => {
    const sid = await board.startSession('Idle', { terminal: false });
    const id = await board.addAddon(sid, 'keys', 'Keys');
    await page.context().close();
    await openPage('tab', sid, 1, false);
    await click('Keys');
    await sees('Keys');
    await page.reload();
    await sees('Keys');
    await board.call('POST', `/api/sessions/${sid}/dock`, { item: 'addon', action: 'hide' });
    await sees(null);
    const answer = await board.call('POST', `/api/sessions/${sid}/dock`, { item: 'addon', action: 'show', id });
    assert.equal(answer.status, 'shown');
    await sees('Keys');
  });
});
