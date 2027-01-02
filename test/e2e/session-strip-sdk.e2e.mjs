// Ctrl+Tab from a page of a hub app in a pane. The SDK answers the board only when the hub is around both.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { clickTab, is, openPage, sessionReady, settled, startBoard, waitFor } from './board.mjs';

let board;
let one;
let two;
let sdk;
let page;
let app;
let closePage;

before(async () => {
  board = await startBoard({ inHub: true });
  await board.setStyle('tab');
  two = await board.startSession('Two');
  one = await board.startSession('One');
  sdk = await board.addAddon(one, 'sdk', 'Sdk', { place: 'pane' });
});
after(() => board?.stop());

beforeEach(async () => {
  ({ page, app, closePage } = await openPage(board, two));
  await waitFor(() => app.evaluate((ids) => ids.every((id) => sessions.some((s) => s.id === id)), [one, two]), 'the sessions');
  await app.evaluate((id) => revealSession(id), one);
  await sessionReady(app, one);
  await settled(app);
  await clickTab(app, sdk);
  await waitFor(() => app.evaluate(() => [...document.querySelectorAll('iframe')].some((f) => f.hostReleases)), 'the answer of the SDK');
  await settled(app);
  await input().click();
});
afterEach(async () => {
  await page?.keyboard.up('Control');
  await closePage?.();
});

const input = () => app.locator('.pane-view.on iframe').contentFrame().locator('input');
const current = () => app.evaluate(() => currentSessionId);
const open = () => app.evaluate(() => !document.getElementById('session-strip').hidden);
const hold = async () => {
  await page.keyboard.down('Control');
  await page.keyboard.press('Tab');
  await is(open, true);
};

describe('the focus in a page with the hub SDK', () => {
  it('goes back with a quick press', async () => {
    await page.keyboard.press('Control+Tab');
    await is(current, two);
    assert.equal(await open(), false);
  });

  it('shows the strip on a hold and opens the marked session on the release', async () => {
    await hold();
    await page.keyboard.up('Control');
    await is(current, two);
    await is(open, false);
  });

  it('closes on Esc, and the page has its keys again', async () => {
    await hold();
    await page.keyboard.press('Escape');
    await is(open, false);
    await page.keyboard.up('Control');
    await page.keyboard.type('ab');
    await is(() => input().inputValue(), 'ab');
    assert.equal(await current(), one);
  });

  it('closes on a key without Ctrl, which the page gets', async () => {
    await hold();
    await input().evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', bubbles: true })));
    await is(open, false);
    await page.keyboard.up('Control');
    await page.keyboard.type('ab');
    await is(() => input().inputValue(), 'ab');
    assert.equal(await current(), one);
  });
});
