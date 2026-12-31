// The rail beside the Board and a document, in Tab style.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { afterEvent } from './board.mjs';
import { board, click, closePage, DOCK, one, openRail, page, post, press, RAIL, rail, resizes, sees, settles, TERMINAL, terminalShown, withScenario } from './rail-page.mjs';

describe('the rail on the other tabs, Tab style', () => {
  let doc;
  before(async () => {
    doc = await board.addDocument(one);
  });
  withScenario('tab');

  const box = async (selector) => page.locator(selector).boundingBox();
  const showTab = async (id, body = {}) => {
    await afterEvent(page, 'pane:show', () => board.call('POST', `/api/panes/${one}/${id}/show`, body));
  };

  it('keeps the panel on the Board and a document, and resizes no terminal', async () => {
    await click('Keys');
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
    const [host, over] = [await box('#terminal-host'), await box('#show-card')];
    resizes.length = 0;
    await press(TERMINAL);
    await sees(null);
    await click('Show');
    await sees('card floating');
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
    await showTab(doc, { alone: true });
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
    await settles();
    assert.equal(await page.evaluate(() => railBox.classList.contains('panel-over')), true);
    await sees('Keys');
    await showTab(doc, { alone: true });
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
    await closePage();
    await openRail('tab', sid, 1, false);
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
