// The scroll keys in an HTML tab whose page has keys of its own.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { is, openPage, settled, startBoard, waitFor } from './board.mjs';

const html = `<!doctype html><html><head><title>Keys</title></head><body style="height:4000px"><p>A page</p><input style="position:fixed;top:60px"><script>
window.got = [];
document.addEventListener('keydown', (e) => {
  got.push(e.key);
  if (e.key === 'k') e.preventDefault();
  e.stopPropagation();
});
</script></body></html>`;

let board;
let page;
let closePage;
let frame;

before(async () => {
  board = await startBoard();
  const sid = await board.startSession('One');
  const doc = await board.addDocument(sid, 'keys.html', html);
  ({ page, closePage } = await openPage(board, sid));
  await page.locator(`#pane-strip .pane-tab[data-pane="${doc}"]`).click();
  await settled(page);
  frame = await waitFor(async () => {
    for (const f of page.frames()) if (await f.evaluate(() => Array.isArray(window.got)).catch(() => false)) return f;
  }, 'the page');
  await frame.locator('p').click();
});
after(async () => {
  try {
    await closePage?.();
  } finally {
    await board?.stop();
  }
});

const top = () => frame.evaluate(() => document.scrollingElement.scrollTop);

describe('an HTML page with its own key listener', () => {
  it('scrolls with the keys it does not handle, and still gets them', async () => {
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    await is(top, 120);
    assert.deepEqual(await frame.evaluate(() => got), ['j', 'j']);
  });

  it('keeps the key it handles', async () => {
    await page.keyboard.press('k');
    await page.keyboard.press('j');
    await is(top, 180);
  });

  it('types in a text field', async () => {
    await frame.locator('input').evaluate((el) => el.focus({ preventScroll: true }));
    await page.keyboard.press('j');
    await is(() => frame.evaluate(() => document.querySelector('input').value), 'j');
    assert.equal(await top(), 180);
  });
});
