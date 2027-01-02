// The "Add a pane" dialog behind the + of the tab strip.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { is, openPage, startBoard } from './board.mjs';

let board;
let page;
let closePage;
let sid;

before(async () => {
  board = await startBoard();
  sid = await board.startSession('One');
});
after(() => board?.stop());

const openDialog = async (docs) => {
  await page.evaluate(
    ([id, paths]) => {
      window.getSessionPreviewPaths = (s) => (s === id ? paths : []);
    },
    [sid, docs],
  );
  await page.click('#pane-add');
};
const linked = () => page.locator('#pane-pop-linked').isVisible();

describe('linked docs in the Add a pane dialog', () => {
  beforeEach(async () => {
    ({ page, closePage } = await openPage(board, sid));
  });
  afterEach(() => closePage());

  it('a session without linked docs has no section for them', async () => {
    await openDialog([]);
    await is(linked, false);
    await is(() => page.getAttribute('#pane-pop-input', 'placeholder'), 'Paste a URL or a file path');
    await page.keyboard.type('x');
    await is(linked, false);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  });

  it('a session with linked docs lists them, also when none matches', async () => {
    await openDialog(['C:/a/notes.md']);
    await is(linked, true);
    await is(() => page.locator('#pane-pop-docs [data-doc]').count(), 1);
    await page.keyboard.type('zzz');
    await is(() => page.locator('#pane-pop-docs').textContent(), 'No linked doc matches. Enter adds what you typed.');
  });
});
