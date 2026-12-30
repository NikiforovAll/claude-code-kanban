// Close the board and add-on tabs, and bring them back.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { is, startBoard, wait, waitFor } from './board.mjs';

const contract = {
  version: 1,
  inputs: { ask: { description: 'A question', actions: ['answer'], schema: { type: 'object' } } },
  actions: { answer: { description: 'The answer' } },
};

let board;
let page;
let one;
let two;
let calls;
let plain;
let errors;

before(async () => {
  board = await startBoard();
  one = await board.startSession('One');
  two = await board.startSession('Two');
  calls = await board.addAddon('global', 'plain', 'Calls', { place: 'pane', contract });
  plain = await board.addAddon('global', 'plain2', 'Plain', { place: 'pane' });
});
after(() => board?.stop());

const strip = () =>
  page.evaluate(() => {
    const ids = (sel, key) => [...document.querySelectorAll(sel)].map((el) => el.dataset[key]);
    return {
      tabs: ids('#pane-strip .pane-tab', 'pane'),
      closed: ids('#pane-closed button', 'reopen'),
      on: document.querySelector('#pane-strip .pane-tab.on')?.dataset.pane,
    };
  });
const row = (change) => board.call('POST', `/api/panes/${one}/row`, change);
const ready = (sid) =>
  waitFor(
    () => page.evaluate((id) => currentSessionId === id && addonLists.has(id) && !addonRequests.has(id) && paneLayouts.has(id) && runningTerminals.has(id), sid),
    'the session',
  );
const go = async (sid) => {
  await page.evaluate((id) => openSessionFromOutside(id), sid);
  await ready(sid);
};
const pick = async (id) => {
  await page.locator(`#pane-strip .pane-tab[data-pane="${id}"]`).click();
  await is(async () => (await strip()).on, id);
};
const close = async (id) => {
  await page.locator(`#pane-strip .pane-tab[data-pane="${id}"]`).hover();
  await page.locator(`#pane-strip [data-close="${id}"]`).click();
};
const frames = () => page.evaluate(() => [...paneFrames.keys()]);

describe('a closed tab', () => {
  let all;
  beforeEach(async () => {
    await board.call('POST', '/api/config/terminal-tab', { value: 'tab' });
    for (const id of ['board', calls, plain]) await row({ kind: 'open', id });
    await row({ kind: 'unsplit', id: calls });
    const context = await board.browser.newContext({ viewport: { width: 1300, height: 800 } });
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${board.url}/?session=${one}#t=${board.token}`);
    await ready(one);
    all = ['terminal', 'board', calls, plain];
    await is(async () => (await strip()).tabs, all);
  });
  afterEach(async () => {
    await page.context().close();
    assert.deepEqual(errors, []);
  });

  it('goes to the right end, unloads its page, and a click brings it back to its place', async () => {
    await pick('board');
    await pick(calls);
    await is(frames, [`addon/${calls}`]);
    await close(calls);
    await is(strip, { tabs: ['terminal', 'board', plain], closed: [calls], on: 'board' });
    assert.deepEqual(await frames(), []);
    const at = await page.evaluate(() => {
      const x = (sel) => document.querySelector(sel).getBoundingClientRect();
      return [x('#pane-add').right <= x('#pane-closed').left, x('#pane-closed').right <= x('.pane-tools').left, x('.pane-tools').left - x('#pane-closed').right < 10];
    });
    assert.deepEqual(at, [true, true, true]);
    await page.reload();
    await ready(one);
    await is(async () => (await strip()).closed, [calls]);
    await page.locator(`[data-reopen="${calls}"]`).click();
    await is(strip, { tabs: all, closed: [], on: calls });
    await is(async () => (await board.call('GET', `/api/panes/${one}/row`)).closed, []);
  });

  it('is of its session only', async () => {
    await close(calls);
    await go(two);
    await is(async () => (await strip()).tabs, all);
    await go(one);
    await is(async () => (await strip()).closed, [calls]);
  });

  it('closes with Alt+W and the middle button, the numbers skip it, and the terminal stays', async () => {
    await pick(calls);
    await page.keyboard.press('Alt+KeyW');
    await is(async () => (await strip()).closed, [calls]);
    await page.keyboard.press('Control+Alt+Digit3');
    await is(async () => (await strip()).on, plain);
    await pick('board');
    await page.locator('#pane-strip .pane-tab[data-pane="board"]').click({ button: 'middle' });
    await is(async () => (await strip()).closed, [calls, 'board']);
    assert.equal(await page.locator('#pane-strip [data-close="terminal"]').count(), 0);
    await pick('terminal');
    await page.keyboard.press('Alt+KeyW');
    await wait(300);
    assert.deepEqual((await strip()).tabs, ['terminal', plain]);
  });

  it('ends its split, and Undo brings the split back', async () => {
    await pick(calls);
    await row({ kind: 'split', l: calls, r: plain });
    await waitFor(() => page.evaluate(() => !!shownPaneSplit()), 'the split');
    await close(calls);
    await is(async () => [(await strip()).on, await page.evaluate(() => !!shownPaneSplit())], [plain, false]);
    assert.match(await page.locator('#toast').textContent(), /^Calls closed/);
    await page.locator('#toast .toast-action').click();
    await is(async () => [await strip(), await page.evaluate(() => shownPaneSplit())], [{ tabs: all, closed: [], on: calls }, { l: calls, r: plain }]);
  });

  it('gets a dot from new data and stays closed, and `pane show` brings it back', async () => {
    await pick('board');
    await close(calls);
    await is(async () => (await strip()).closed, [calls]);
    const news = () => page.locator(`[data-reopen="${calls}"]`).evaluate((b) => b.classList.contains('dot'));
    assert.equal(await news(), false);
    await board.call('POST', `/api/addons/${calls}/relay/${one}`, { requests: { q1: { input: 'ask', data: {} } } });
    await is(news, true);
    await page.reload();
    await ready(one);
    await is(news, true);
    const { screen } = await board.call('GET', '/api/screen');
    assert.deepEqual(screen.closed, [{ id: calls, title: 'Calls' }]);
    await board.call('POST', `/api/panes/${one}/${calls}/show`, {});
    await is(strip, { tabs: all, closed: [], on: calls });
  });

  it('has a menu, and the tab has "Close tab"', async () => {
    await page.locator(`#pane-strip .pane-tab[data-pane="${calls}"]`).click({ button: 'right' });
    await page.locator('#pane-menu [data-pane-act="close"]').click();
    await is(async () => (await strip()).closed, [calls]);
    await page.locator(`[data-reopen="${calls}"]`).click({ button: 'right' });
    assert.equal(await page.locator('#pane-menu [data-pane-act="reload"]').count(), 0);
    await page.locator('#pane-menu [data-pane-act="reopen"]').click();
    await is(strip, { tabs: all, closed: [], on: calls });
    await pick('board');
    await page.locator('#pane-strip .pane-tab[data-pane="board"]').click({ button: 'right' });
    await page.locator('#pane-menu [data-pane-act="close"]').click();
    await page.locator('[data-reopen="board"]').click({ button: 'right' });
    await page.locator('#pane-menu [data-pane-act="reopen"]').click();
    await is(strip, { tabs: all, closed: [], on: 'board' });
  });

  it('is the board only while another tab can show, in Quake style too', async () => {
    await board.call('POST', '/api/config/terminal-tab', { value: 'quake' });
    await waitFor(() => page.evaluate(() => !hasTerminalTab()), 'Quake style');
    if (await page.evaluate(() => wantsTerminal())) await page.keyboard.press('Control+Backquote');
    await pick('board');
    await close('board');
    await is(async () => (await strip()).tabs, [calls, plain]);
    await close(calls);
    await is(async () => (await strip()).tabs, [plain]);
    await close(plain);
    await is(strip, { tabs: ['board'], closed: [calls, plain], on: 'board' });
    assert.equal(await page.locator('[data-close="board"]').count(), 0);
    await is(async () => (await board.call('GET', `/api/panes/${one}/row`)).closed, [calls, plain]);
  });

  it('is the board again when the terminal that was the only tab ends', async () => {
    const sid = await board.startSession('Ends');
    await go(sid);
    for (const id of ['board', calls, plain]) await close(id);
    await is(async () => (await strip()).tabs, ['terminal']);
    await board.call('DELETE', `/api/terminals/${sid}`).catch(() => {});
    await is(async () => [(await strip()).tabs, (await strip()).closed], [['terminal', 'board'], [calls, plain]]);
    await is(() => page.evaluate(() => [getActivePaneId(), document.querySelector('.kanban-column').offsetParent !== null]), ['board', true]);
  });
});
