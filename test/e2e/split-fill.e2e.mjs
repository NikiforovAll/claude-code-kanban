// Fill a split with one side, and show both sides again.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { is, openPage, press, startBoard, terminalAttached, waitFor } from './board.mjs';

let board;
let page;
let sid;
let keys;
let closePage;

before(async () => {
  board = await startBoard();
  sid = await board.startSession('One');
  await board.setStyle('tab');
  keys = await board.addAddon(sid, 'keys', 'Keys', { place: 'pane' });
});
after(() => board?.stop());

const row = (change) => board.row(sid, change);
// The sides that show, by their share of the width, the selected tab, and the width of the terminal.
const look = () =>
  page.evaluate(() => {
    const box = document.getElementById('pane-split').getBoundingClientRect();
    const share = (el) => {
      if (!el?.checkVisibility({ visibilityProperty: true })) return 0;
      return Math.round((el.getBoundingClientRect().width / box.width) * 10) / 10;
    };
    return {
      l: share(document.querySelector('#pane-split .side-l')),
      r: share(document.querySelector('#pane-split .side-r')),
      on: activeTabId(paneSessionId()),
    };
  });
const termWidth = () => page.evaluate(() => termFrame.el.offsetWidth);
const tab = (id) => page.locator(`#pane-strip .pane-tab[data-pane="${id}"]`);
const both = (on) => ({ l: 0.5, r: 0.5, on });
const split = async (l, r, on) => {
  await row({ kind: 'split', l, r });
  await tab(on).click();
  await is(look, both(on));
};

describe('a side that fills its split', () => {
  beforeEach(async () => {
    for (const id of ['board', keys]) await row({ kind: 'unsplit', id });
    ({ page, closePage } = await openPage(board, sid));
    await tab('terminal').click();
    await terminalAttached(page);
  });
  afterEach(() => closePage());

  it('covers the terminal with Alt+Enter, and the terminal keeps its width', async () => {
    await split('terminal', 'board', 'board');
    const width = await termWidth();
    await press(page, 'Alt+Enter');
    await is(look, { l: 0, r: 1, on: 'board' });
    assert.equal(await termWidth(), width);
    await press(page, 'Alt+Enter');
    await is(look, both('board'));
    await press(page, 'Alt+Enter');
    await is(look, { l: 0, r: 1, on: 'board' });
    await press(page, 'Alt+ArrowLeft');
    await is(look, both('terminal'));
    assert.equal(await termWidth(), width);
  });

  it('is the terminal with Alt+Enter from it, and without a split the key stays in the terminal', async () => {
    const inFrame = () => waitFor(() => page.evaluate(() => document.activeElement === termFrame.el), 'the focus');
    const presses = () => page.evaluate(() => window.enters);
    await page.evaluate(() => {
      window.enters = 0;
      window.addEventListener('message', (e) => {
        if (e.data?.type === 'cck-term:key' && e.data.key === 'Enter') window.enters++;
      });
    });
    await inFrame();
    await press(page, 'Alt+Enter');
    assert.equal(await presses(), 0);
    await split('terminal', 'board', 'terminal');
    const width = await termWidth();
    await inFrame();
    await press(page, 'Alt+Enter');
    await is(look, { l: 1, r: 0, on: 'terminal' });
    await waitFor(async () => (await termWidth()) > width * 1.8, 'the wide terminal');
    await inFrame();
    await press(page, 'Alt+Enter');
    await is(look, both('terminal'));
    await inFrame();
    await page.keyboard.down('Alt');
    for (let i = 0; i < 4; i++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.keyboard.up('Alt');
    await waitFor(async () => (await presses()) === 6, 'the held key');
    await is(look, { l: 1, r: 0, on: 'terminal' });
    await press(page, 'Alt+ArrowRight');
    await is(look, both('board'));
  });

  it('works from an add-on that shares its keys, and only while the split is on screen', async () => {
    await split('board', keys, keys);
    await page.frameLocator('.pane-view.on iframe').locator('button').first().click();
    await press(page, 'Alt+Enter');
    await is(look, { l: 0, r: 1, on: keys });
    await press(page, 'Alt+Enter');
    await is(look, both(keys));
    await press(page, 'Alt+Enter');
    await is(look, { l: 0, r: 1, on: keys });
    const { screen } = await board.call('GET', '/api/screen');
    assert.deepEqual(screen.shown, [keys]);
    await tab('terminal').click();
    await tab(keys).click();
    await is(look, { l: 0, r: 1, on: keys });
    await press(page, 'Alt+Enter');
    await is(look, both(keys));
    await press(page, 'Alt+Enter');
    await is(look, { l: 0, r: 1, on: keys });
    await row({ kind: 'unsplit', id: keys });
    await row({ kind: 'split', l: 'board', r: keys });
    await is(look, both(keys));
  });

  it('ends when an agent shows the side below', async () => {
    await split('terminal', keys, 'terminal');
    await press(page, 'Alt+Enter');
    await is(look, { l: 1, r: 0, on: 'terminal' });
    await board.call('POST', `/api/panes/${sid}/${keys}/show`, {});
    await is(look, both('terminal'));
  });

  it('takes the show card with the terminal, and shows it over the page where the user opens it', async () => {
    await split('terminal', 'board', 'board');
    await board.post(sid, 'card');
    const card = () => page.evaluate(() => document.getElementById('show-card').checkVisibility({ visibilityProperty: true }));
    await is(card, true);
    await press(page, 'Alt+Enter');
    await is(card, false);
    await page.locator('#dock-rail [data-rail][title^="Show"]').click();
    await is(card, true);
    assert.equal(await page.evaluate(() => terminalPane.contains(document.getElementById('show-card'))), false);
    await page.locator('#dock-rail [data-rail][title^="Show"]').click();
    await is(card, false);
  });

  it('gives the session log of the board the whole width too', async () => {
    await split('board', keys, 'board');
    const log = () => page.evaluate(() => {
      const r = (el) => el.getBoundingClientRect();
      const [l, box] = [r(document.getElementById('message-panel')), r(document.getElementById('pane-split'))];
      return { atRight: Math.round(box.right - l.right) <= 1, atLeft: Math.round(l.left - box.left) <= 1 };
    });
    await press(page, 'Shift+L');
    await is(log, { atRight: false, atLeft: true });
    await press(page, 'Alt+Enter');
    await is(look, { l: 1, r: 0, on: 'board' });
    await is(log, { atRight: true, atLeft: false });
    await press(page, 'Shift+L');
  });

  it('keeps the widths of the divider', async () => {
    await split('board', keys, 'board');
    const at = await page.locator('#pane-divider').boundingBox();
    await page.mouse.move(at.x + 3, 400);
    await page.mouse.down();
    await page.mouse.move(at.x - 170, 400, { steps: 5 });
    await page.mouse.up();
    const before = await look();
    assert.ok(before.l < 0.5, JSON.stringify(before));
    await press(page, 'Alt+Enter');
    await is(look, { l: 1, r: 0, on: 'board' });
    assert.equal(await page.locator('#pane-divider').isVisible(), false);
    await press(page, 'Alt+Enter');
    await is(look, before);
  });
});
