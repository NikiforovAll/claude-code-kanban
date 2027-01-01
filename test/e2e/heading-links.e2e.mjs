// Links to a heading in a markdown tab and the preview dialog.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { is, openPage, settled, startBoard } from './board.mjs';

const fill = 'text\n\n'.repeat(60);
const guide = (title) => `# ${title}

[Review](#review) [Second](#review-1) [Ukrainian](#%D0%BE%D0%B3%D0%BB%D1%8F%D0%B4) [Toast](#toast) [None](#no-%3Cb%3Eheading%3C/b%3E) [Bad](#%E0%A4%A)

${fill}
## Review

${fill}
## Review

${fill}
## Огляд

${fill}
## Toast

${fill}`;

let board;
let page;
let closePage;
let one;
let two;
let url;
// Requests for sessions, and changes of the address.
const loads = [];

before(async () => {
  board = await startBoard();
  const sid = await board.startSession('One');
  one = await board.addDocument(sid, 'one.md', guide('One'));
  two = await board.addDocument(sid, 'two.md', guide('Two'));
  ({ page, closePage } = await openPage(board, sid));
  await show(two, 'two.md');
  await show(one, 'one.md');
  url = page.url();
  await page.exposeFunction('noteLoad', (what) => loads.push(what));
  await page.evaluate(() => window.addEventListener('popstate', () => noteLoad('popstate')));
  page.on('request', (r) => r.url().includes('/api/sessions') && loads.push(r.url()));
});
after(async () => {
  try {
    await closePage?.();
  } finally {
    await board?.stop();
  }
});

async function show(id, name) {
  await page.locator(`#pane-strip .pane-tab[data-pane="${id}"]`).click();
  await settled(page);
  await body(name).locator('h1').waitFor();
}
const body = (name = 'one.md') => page.locator(`.pane-doc[data-path$="${name}"] .pane-doc-body`);
const link = (name, from = body()) => from.getByRole('link', { name, exact: true });
const top = (from = body()) => from.evaluate((el) => Math.round(el.scrollTop));
// How far the nth heading with this text is below the top of its box.
const below = (text, n = 0, from = body()) =>
  from.evaluate(
    (el, [t, i]) => Math.abs(Math.round([...el.querySelectorAll('h2')].filter((h) => h.textContent === t)[i].getBoundingClientRect().top - el.getBoundingClientRect().top)) < 3,
    [text, n],
  );
const sameBoard = async () => {
  assert.equal(page.url(), url);
  assert.deepEqual(loads, []);
  assert.equal(page.context().pages().length, 1);
  assert.deepEqual(await page.evaluate(() => [activeTabId(paneSessionId()), document.scrollingElement.scrollTop, sessionView.scrollTop, paneViews.scrollTop]), [one, 0, 0, 0]);
};

describe('a link to a heading in a markdown tab', () => {
  beforeEach(async () => {
    await body().evaluate((el) => (el.scrollTop = 0));
    loads.length = 0;
  });

  it('scrolls to the heading in its own tab only', async () => {
    for (const [name, text, n] of [['Review', 'Review', 0], ['Second', 'Review', 1], ['Ukrainian', 'Огляд', 0], ['Toast', 'Toast', 0]]) {
      await body().evaluate((el) => (el.scrollTop = 0));
      await link(name).click();
      await is(() => below(text, n), true);
      await sameBoard();
    }
    assert.equal(await top(body('two.md')), 0);
  });

  it('says that no heading matches, with the name as text', async () => {
    for (const [name, text] of [['None', 'No heading "no-<b>heading</b>" here'], ['Bad', 'No heading "%E0%A4%A" here']]) {
      await link(name).click();
      await is(() => page.locator('#toast').textContent().then((t) => t.includes(text)), true);
      await settled(page);
      assert.equal(await top(), 0);
      await sameBoard();
    }
  });

  it('scrolls and opens no second board with Ctrl, Shift or the middle button', async () => {
    for (const how of [{ modifiers: ['Control'] }, { modifiers: ['Shift'] }, { button: 'middle' }]) {
      await body().evaluate((el) => (el.scrollTop = 0));
      await link('Review').click(how);
      await is(() => below('Review'), true);
      await settled(page);
      await sameBoard();
    }
  });

  it('works with Enter, and j and k scroll from there', async () => {
    await link('Review').focus();
    await page.keyboard.press('Enter');
    await is(() => below('Review'), true);
    await sameBoard();
    const at = await top();
    await page.keyboard.press('j');
    await is(async () => (await top()) > at, true);
    await page.keyboard.press('k');
    await is(top, at);
  });
});

it('scrolls in the preview dialog', async () => {
  const file = path.join(await page.evaluate(() => sessions.find((s) => s.id === currentSessionId).cwd || sessions.find((s) => s.id === currentSessionId).project), 'one.md');
  assert.ok(fs.existsSync(file));
  await page.evaluate((f) => openPreviewByPath(f), file);
  const modal = page.locator('#preview-modal-body');
  await link('Review', modal).click();
  await is(() => modal.evaluate((el) => {
    const r = el.querySelector('h2').getBoundingClientRect();
    return r.top >= 0 && r.top < innerHeight / 2;
  }), true);
  await page.keyboard.press('Escape');
});
