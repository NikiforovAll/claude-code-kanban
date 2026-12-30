// Go to a tab, a rail add-on or a closed tab from the @ list of the session picker.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { focusOf, is, openPage, startBoard, waitFor } from './board.mjs';

const PICKER = 'Control+Shift+KeyP';

let board;
let page;
let sid;
let keys;
let shut;
let rail;
let file;
let closePage;

before(async () => {
  board = await startBoard();
  sid = await board.startSession('One');
  keys = await board.addAddon(sid, 'keys', 'Keys', { place: 'pane' });
  shut = await board.addAddon(sid, 'keys2', 'Shut <b>', { place: 'pane' });
  rail = await board.addAddon(sid, 'keys3', 'Changes');
  file = await board.addDocument(sid);
});
after(() => board?.stop());

const row = (change) => board.call('POST', `/api/panes/${sid}/row`, change);
const tab = (id) => page.locator(`#pane-strip .pane-tab[data-pane="${id}"]`);

const focused = () => focusOf(page);
const active = () => page.evaluate(() => (terminalSelected() ? 'terminal' : getActivePaneId(paneSessionId())));
const at = async (id, focus = id) => {
  await is(active, id);
  await is(focused, focus);
};
const list = () =>
  page.evaluate(() => {
    const open = document.getElementById('session-picker-modal').classList.contains('visible');
    const rows = [...document.querySelectorAll('#session-picker-list .sp-row')];
    return open && { names: rows.map((r) => r.querySelector('.sp-name').textContent), on: rows.findIndex((r) => r.classList.contains('selected')) };
  });
const openList = async (query = '') => {
  await page.keyboard.press(PICKER);
  await is(focused, 'session-picker-input');
  await page.keyboard.type(`@${query}`);
};
const pick = async (query) => {
  await openList(query);
  await page.keyboard.press('Enter');
  await is(list, false);
};

const open = async () => {
  ({ page, closePage } = await openPage(board, sid));
};

for (const [name, style] of Object.entries({ 'Tab style': 'tab', 'Quake style': 'quake' })) {
  describe(`the @ list, ${name}`, () => {
    beforeEach(async () => {
      await board.call('POST', '/api/config/terminal-tab', { value: style });
      for (const id of ['board', keys]) await row({ kind: 'unsplit', id });
      await row({ kind: 'close', id: shut });
      await open();
      if (await page.evaluate(() => !wantsTerminal())) await page.keyboard.press('Control+Backquote');
      await waitFor(() => page.evaluate(() => termState.attached), 'the terminal');
      await is(focused, 'terminal');
    });
    afterEach(() => closePage());

    it('lists the tabs, the rail and the closed tabs, and the peek and scope keys do nothing', async () => {
      await openList();
      const names = ['Terminal', 'Board', 'Keys', 'notes.md', 'Changes', 'Shut <b>'];
      await is(async () => (await list()).names, names);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Control+Space');
      assert.deepEqual([await focused(), (await list()).names], ['session-picker-input', names]);
      assert.equal(await page.evaluate(() => spIsPeeking() || spScope !== 'board'), false);
      await page.keyboard.press('Backspace');
      await is(() => page.evaluate(() => spMode), 'sessions');
    });

    it('goes from the terminal to an add-on, a file and the board, and back', async () => {
      await pick('keys');
      await at(keys);
      await pick('notes');
      await at(file);
      await pick('board');
      await is(active, 'board');
      await is(() => page.evaluate(() => document.querySelector('.kanban-column').offsetParent !== null), true);
      await pick('term');
      await at('terminal');
    });

    it('goes back and forth with only Enter', async () => {
      await pick('keys');
      await at(keys);
      await pick('');
      await at('terminal');
      await pick('');
      await at(keys);
    });

    it('brings a closed tab back to its place', async () => {
      await pick('shut');
      await at(shut);
      await is(() => page.evaluate(() => [...document.querySelectorAll('#pane-strip .pane-tab')].map((t) => t.dataset.pane).filter((id) => id !== 'terminal')), ['board', keys, shut, file]);
    });

    it('opens an add-on on the rail, and only moves the focus when it is open', async () => {
      const where = style === 'tab' ? 'rail' : 'rail header';
      await pick('changes');
      await is(focused, where);
      await is(() => page.evaluate(() => dockOnScreen()), rail);
      await page.keyboard.press('Control+Backquote');
      await is(focused, 'terminal');
      await pick('changes');
      await is(focused, where);
      assert.equal(await page.evaluate(() => dockOnScreen()), rail);
      await openList();
      await page.keyboard.press('Escape');
      await is(focused, where);
    });

    it('gives the focus back on Esc', async () => {
      await openList();
      await page.keyboard.press('Escape');
      await at('terminal');
      await pick('keys');
      await at(keys);
      await openList('ch');
      await page.keyboard.press('Escape');
      await at(keys);
    });

    it('opens from the > list, by a click too, and a click on a row goes to it', async () => {
      await page.keyboard.press(PICKER);
      await is(focused, 'session-picker-input');
      await page.keyboard.type('>go to tab');
      await page.keyboard.press('Enter');
      await is(() => page.locator('#session-picker-input').inputValue(), '@');
      await is(focused, 'session-picker-input');
      await page.locator('#session-picker-list .sp-row', { hasText: 'Keys' }).click();
      await at(keys);
    });

    it('drops a row that goes while it is open, and keeps the cursor on its row', async () => {
      await openList();
      await is(async () => (await list()).on >= 0, true);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      const before = await list();
      const name = before.names[before.on];
      const gone = name === 'Keys' ? 'board' : keys;
      await row({ kind: 'close', id: gone });
      await is(async () => { const l = await list(); return [l.names[l.on], l.names.at(-1)]; }, [name, gone === keys ? 'Keys' : 'Board']);
      await row({ kind: 'open', id: gone });
    });
  });
}

describe('the @ list with a split', () => {
  beforeEach(async () => {
    await board.call('POST', '/api/config/terminal-tab', { value: 'tab' });
    await row({ kind: 'split', l: 'terminal', r: keys });
    await open();
    await tab('terminal').click();
    await waitFor(() => page.evaluate(() => termState.attached), 'the terminal');
  });
  afterEach(() => closePage());
  const shown = () => page.evaluate(() => { const s = shownPaneSplit(); return s && !splitFillSide(paneSessionId(), s); });

  it('moves the focus to the side, from the other side and from another tab', async () => {
    await is(focused, 'terminal');
    await pick('keys');
    await at(keys);
    await pick('board');
    await is(shown, null);
    await pick('term');
    await at('terminal');
    assert.equal(await shown(), true);
  });

  it('brings both sides back when the other one fills the split', async () => {
    await is(focused, 'terminal');
    await page.keyboard.press('Alt+Enter');
    await is(shown, false);
    await pick('keys');
    await at(keys);
    assert.equal(await shown(), true);
  });
});
