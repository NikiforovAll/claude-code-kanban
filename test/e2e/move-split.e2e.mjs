// Move the tab with Ctrl+Alt+[ and ], and show a tab beside it with Ctrl+Enter in the @ list.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { focusOf, is, openPage, startBoard, waitFor } from './board.mjs';

const LEFT = 'Control+Alt+BracketLeft';
const RIGHT = 'Control+Alt+BracketRight';

let board;
let page;
let sid;
let keys;
let shut;
let rail;
let files;
let closePage;

before(async () => {
  board = await startBoard();
  sid = await board.startSession('One');
  keys = await board.addAddon(sid, 'keys', 'Keys', { place: 'pane' });
  shut = await board.addAddon(sid, 'keys2', 'Shut', { place: 'pane' });
  rail = await board.addAddon(sid, 'keys3', 'Changes');
  files = [];
  for (const name of ['one.md', 'two.md', 'three.md']) files.push(await board.addDocument(sid, name));
});
after(() => board?.stop());

const row = (change) => board.call('POST', `/api/panes/${sid}/row`, change);
const saved = async () => (await board.call('GET', `/api/panes/${sid}`)).row;
const group = (...ids) => row({ kind: 'group', ids, to: 'g1', name: 'Docs', create: true });

// The row on screen: (…) is a group, | a split.
const strip = () =>
  page.evaluate((names) => {
    const name = (t) => names[t.dataset.pane] ?? t.dataset.pane;
    const item = (el) => (el.matches('.pane-pair') ? [...el.querySelectorAll('.pane-tab')].map(name).join('|') : name(el));
    const items = (box) => [...box.children].filter((el) => el.matches('.pane-tab, .pane-pair, .pane-group'));
    const text = (el) => (el.matches('.pane-group') ? `(${items(el).map(item).join(' ')})` : item(el));
    return [...document.querySelectorAll('#pane-pin, #pane-tabs')].flatMap((box) => items(box).map(text)).join(' ');
  }, { [keys]: 'keys', [files[0]]: 'f1', [files[1]]: 'f2', [files[2]]: 'f3', [shut]: 'shut' });
const focused = () => focusOf(page);
const active = () => page.evaluate(() => activeTabId(paneSessionId()));
const go = async (id) => {
  await page.locator(`#pane-strip .pane-tab[data-pane="${id}"]`).click();
  await page.evaluate(() => focusActivePane());
  await is(active, id);
  await is(focused, id);
};
const beside = async (query) => {
  await page.keyboard.press('Control+Shift+KeyP');
  await is(focused, 'session-picker-input');
  await page.keyboard.type(`@${query}`);
  await page.keyboard.press('Control+Enter');
  await is(() => page.evaluate(() => isSessionPickerOpen()), false);
};

const open = async (style) => {
  await board.call('POST', '/api/config/terminal-tab', { value: style });
  const { splits, groups, closed } = await saved();
  for (const { l } of splits) await row({ kind: 'unsplit', id: l });
  if (groups.length) await row({ kind: 'ungroup', group: 'g1' });
  const order = style === 'tab' ? ['terminal', 'board', keys, ...files] : ['board', keys, ...files];
  if (!closed.includes(shut)) await row({ kind: 'close', id: shut });
  for (let i = 1; i < order.length; i++) await row({ kind: 'move', id: order[i], near: order[i - 1], after: true });
  ({ page, closePage } = await openPage(board, sid, { width: 1400, height: 800 }));
};
const openInTerminal = async () => {
  await open('tab');
  await go('terminal');
  await waitFor(() => page.evaluate(() => termState.attached), 'the terminal');
};

describe('the move keys, Tab style', () => {
  beforeEach(openInTerminal);
  afterEach(() => closePage());

  it('move the terminal from inside it, and it keeps the focus', async () => {
    await is(strip, 'terminal board keys f1 f2 f3');
    await page.keyboard.press(RIGHT);
    await is(strip, 'board terminal keys f1 f2 f3');
    await is(focused, 'terminal');
    await page.keyboard.press(LEFT);
    await page.keyboard.press(LEFT);
    await is(strip, 'terminal board keys f1 f2 f3');
    await is(focused, 'terminal');
  });

  it('move an add-on from its page, past a group and a split, with its page still loaded', async () => {
    await group(files[0]);
    await row({ kind: 'split', l: files[1], r: files[2] });
    await is(strip, 'terminal board keys (f1) f2|f3');
    await go(keys);
    const mark = () => page.evaluate(() => document.querySelector('.pane-view.on iframe').dataset.mark);
    await page.evaluate(() => { document.querySelector('.pane-view.on iframe').dataset.mark = 'same'; });
    await page.keyboard.press(RIGHT);
    await is(strip, 'terminal board (f1) keys f2|f3');
    await page.keyboard.press(RIGHT);
    await is(strip, 'terminal board (f1) f2|f3 keys');
    await is(focused, keys);
    assert.equal(await mark(), 'same');
  });

  it('take a file into a group, through it and out, each fast press counted', async () => {
    await group(files[1], files[2]);
    await is(strip, 'terminal board keys f1 (f2 f3)');
    await go(files[0]);
    await page.keyboard.press(RIGHT);
    await is(strip, 'terminal board keys (f1 f2 f3)');
    for (let i = 0; i < 3; i++) await page.keyboard.press(RIGHT);
    await is(strip, 'terminal board keys (f2 f3) f1');
    await waitFor(async () => !(await page.evaluate(() => rowSends.size)), 'the saves');
    assert.deepEqual((await saved()).order.filter((id) => files.includes(id)), [files[1], files[2], files[0]]);
    for (let i = 0; i < 4; i++) await page.keyboard.press(LEFT);
    await is(strip, 'terminal board keys f1 (f2 f3)');
    await is(focused, files[0]);
  });

  it('go past a collapsed group', async () => {
    await group(files[1]);
    await is(strip, 'terminal board keys f1 (f2) f3');
    await go(files[0]);
    await page.locator('.pane-group-chip').click();
    await is(strip, 'terminal board keys f1 () f3');
    await page.evaluate(() => focusActivePane());
    await page.keyboard.press(RIGHT);
    await is(strip, 'terminal board keys () f1 f3');
  });

  it('are in the > list, and only where the tab can move', async () => {
    await page.keyboard.press('Control+Shift+KeyP');
    await is(focused, 'session-picker-input');
    await page.keyboard.type('>move tab');
    await is(() => page.locator('#session-picker-list .sp-name').allTextContents(), ['Move tab right']);
    await page.keyboard.press('Enter');
    await is(strip, 'board terminal keys f1 f2 f3');
    await is(focused, 'terminal');
  });

  it('leave AltGr+[ to the terminal, which types it', async () => {
    const typed = board.keysLog().length;
    const frame = await (await page.evaluateHandle(() => termFrame.el)).contentFrame();
    await frame.evaluate(() => {
      const init = { key: '[', code: 'BracketLeft', ctrlKey: true, altKey: true, modifierAltGraph: true, bubbles: true, cancelable: true };
      const input = document.activeElement;
      input.dispatchEvent(new KeyboardEvent('keydown', init));
      input.dispatchEvent(new KeyboardEvent('keypress', { ...init, charCode: 91, keyCode: 91 }));
    });
    await waitFor(() => board.keysLog().slice(typed).includes('['), 'the [ in claude');
    assert.equal(await strip(), 'terminal board keys f1 f2 f3');
  });
});

describe('Ctrl+Enter in the @ list, Tab style', () => {
  beforeEach(openInTerminal);
  afterEach(() => closePage());

  it('puts the tab beside the terminal, then in place of it on the other side', async () => {
    await beside('one');
    await is(strip, 'terminal|f1 board keys f2 f3');
    await is(focused, files[0]);
    await beside('board');
    await is(strip, 'terminal board|f1 keys f2 f3');
    await is(active, 'board');
  });

  it('works from a text field of an add-on, which keeps its text and never gets the Ctrl+Enter', async () => {
    await go(keys);
    const el = await page.locator(`.pane-view[data-key$="/${keys}"] iframe`).elementHandle();
    const frame = await el.contentFrame();
    await frame.evaluate(() => {
      const field = document.createElement('textarea');
      field.value = 'half a comment';
      document.body.append(field);
      field.focus();
      window.enters = 0;
      addEventListener('keydown', (e) => (window.enters += e.key === 'Enter'), true);
    });
    const field = () => frame.evaluate(() => [document.querySelector('textarea')?.value, document.activeElement.matches('textarea')]);
    await page.keyboard.press(RIGHT);
    await is(strip, 'terminal board f1 keys f2 f3');
    await is(focused, keys);
    assert.deepEqual(await field(), ['half a comment', true]);
    await beside('three');
    await is(strip, 'terminal board f1 keys|f3 f2');
    await is(focused, files[2]);
    assert.equal((await field())[0], 'half a comment');
    assert.equal(await frame.evaluate(() => window.enters), 0);
  });

  it('brings a closed tab back from an add-on page, and only moves the focus in the same split', async () => {
    await go(keys);
    await beside('shut');
    await is(strip, 'terminal board keys|shut f1 f2 f3');
    await is(focused, shut);
    await beside('keys');
    await is(focused, keys);
    assert.equal(await strip(), 'terminal board keys|shut f1 f2 f3');
  });

  it('shows both sides of a filled split', async () => {
    await beside('one');
    await is(focused, files[0]);
    await page.keyboard.press('Alt+Enter');
    await is(() => page.evaluate(() => splitFills.size), 1);
    await beside('two');
    await is(strip, 'terminal board keys f2|f1 f3');
    await is(() => page.evaluate(() => splitFills.size), 0);
    await is(focused, files[1]);
    await page.keyboard.press('Alt+Enter');
    await is(() => page.evaluate(() => splitFills.size), 1);
    await beside('one');
    await is(() => page.evaluate(() => splitFills.size), 0);
    await is(focused, files[0]);
    assert.equal(await strip(), 'terminal board keys f2|f1 f3');
  });

  it('shows a split of two groups in the group of the tab you were on, for a drag too', async () => {
    await group(files[0]);
    await row({ kind: 'group', ids: [files[1]], to: 'g2', name: 'More', create: true });
    await is(strip, 'terminal board keys (f1) (f2) f3');
    const chip = () => page.locator('.pane-group-chip').allTextContents();
    await go(files[0]);
    await beside('two');
    await is(strip, 'terminal board keys (f1|f2) f3');
    await is(chip, ['Docs']);
    await page.evaluate(() => togglePaneSplit());
    await is(strip, 'terminal board keys (f1) (f2) f3');
    await go(files[1]);
    await page.evaluate((id) => dropPaneOnSide(id, 'l'), files[0]);
    await is(strip, 'terminal board keys (f1|f2) f3');
    await is(chip, ['More']);
    await row({ kind: 'unsplit', id: files[0] });
    await row({ kind: 'ungroup', group: 'g2' });
  });

  it('does nothing on the current tab, and opens a rail add-on as Enter does', async () => {
    await beside('terminal');
    await is(focused, 'terminal');
    assert.equal(await strip(), 'terminal board keys f1 f2 f3');
    await beside('changes');
    await is(focused, 'rail');
    assert.equal(await page.evaluate(() => dockOnScreen()), rail);
    assert.equal(await strip(), 'terminal board keys f1 f2 f3');
  });

  it('opens the collapsed group that the split shows in', async () => {
    await group(files[1]);
    await is(strip, 'terminal board keys f1 (f2) f3');
    await go(files[0]);
    await page.locator('.pane-group-chip').click();
    await is(strip, 'terminal board keys f1 () f3');
    await page.evaluate(() => focusActivePane());
    await beside('two');
    await is(strip, 'terminal board keys (f1|f2) f3');
    await is(focused, files[1]);
  });
});

describe('the move keys and Ctrl+Enter, Quake style', () => {
  beforeEach(() => open('quake'));
  afterEach(() => closePage());
  const terminal = async (on) => {
    if ((await page.evaluate(() => wantsTerminal())) !== on) await page.keyboard.press('Control+Backquote');
    await is(() => page.evaluate(() => wantsTerminal()), on);
  };

  it('move and split only the tabs under the terminal', async () => {
    await terminal(false);
    await go(keys);
    await page.keyboard.press(RIGHT);
    await is(strip, 'board f1 keys f2 f3');
    await beside('two');
    await is(strip, 'board f1 keys|f2 f3');
    await is(focused, files[1]);
    await beside('terminal');
    await is(() => page.evaluate(() => wantsTerminal()), true);
    await page.keyboard.press(LEFT);
    await beside('three');
    await is(() => page.evaluate(() => wantsTerminal()), false);
    await is(strip, 'board f1 keys|f2 f3');
    await is(active, files[2]);
  });
});
