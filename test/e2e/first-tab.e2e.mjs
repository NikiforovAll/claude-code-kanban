// The First tab setting, changed while the board is open.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { afterEvent, is, openPage, press, sessionReady, settled, startBoard } from './board.mjs';

let board;
let sid;
let moved;
let keys;
let file;

before(async () => {
  board = await startBoard();
  sid = await board.startSession('One');
  moved = await board.startSession('Two');
  keys = await board.addAddon(sid, 'keys', 'Keys', { place: 'pane' });
  file = await board.addDocument(sid);
  await board.row(moved, { kind: 'move', id: 'terminal', near: 'board', after: true });
  await board.row(moved, { kind: 'move', id: 'terminal', near: 'board', after: false });
});
after(() => board?.stop());

const strip = (page) => page.evaluate(() => [...document.querySelectorAll('#pane-strip .pane-tab')].map((t) => t.dataset.pane));
const active = (page) => page.evaluate(() => activeTabId(paneSessionId()));
const served = async (id = sid) => (await board.call('GET', `/api/panes/${id}/row`)).order;
// The request that the hub sends.
const set = (value) => board.call('POST', '/api/config/first-tab', { value });

it('changes the order at once in every window and on the server, and a move after it lands where it showed', async () => {
  const { page, closePage } = await openPage(board, sid);
  const other = await openPage(board, sid);
  const before = [await active(page), await active(other.page)];
  await is(() => strip(page), ['terminal', 'board', keys, file]);

  const boardFirst = ['board', 'terminal', keys, file];
  await afterEvent(other.page, 'first-tab:changed', () => set('board'));
  await is(() => strip(page), boardFirst);
  await is(() => strip(other.page), boardFirst);
  await is(served, boardFirst);
  assert.deepEqual([await active(page), await active(other.page)], before);
  assert.deepEqual((await board.call('GET', `/api/panes/${sid}`)).row.order, []);

  await press(page, 'Control+Alt+Digit2');
  await is(() => active(page), 'terminal');
  await press(page, 'Control+Alt+Digit1');
  await is(() => active(page), 'board');

  await page.evaluate((id) => openSessionFromOutside(id), moved);
  await sessionReady(page, moved);
  await is(() => strip(page), ['terminal', 'board']);
  assert.deepEqual(await served(moved), ['terminal', 'board']);
  await page.evaluate((id) => openSessionFromOutside(id), sid);
  await sessionReady(page, sid);

  await page.reload();
  await sessionReady(page, sid);
  await settled(page);
  await is(() => strip(page), boardFirst);

  await afterEvent(page, 'first-tab:changed', () => set('terminal'));
  await page.evaluate((id) => changeTabRow(paneSessionId(), { kind: 'move', id, near: 'board', after: false }), file);
  const last = ['terminal', file, 'board', keys];
  await is(() => strip(page), last);
  await settled(page);
  await is(served, last);
  await is(() => strip(page), last);
  await is(() => strip(other.page), last);
  await other.closePage();
  await closePage();
});
