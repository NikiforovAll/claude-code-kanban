// The rail, the show card and the dock add-ons, on a click, a switch, a reload and beside the other panels, in both terminal styles.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { is, STYLES, terminalAttached, waitFor } from './board.mjs';
import { board, cardButton, click, clickTerminal, closePage, DOCK, one, onTerminal, openRail, page, press, RAIL, resizes, SIDEBAR, sees, settles, switchTo, TERMINAL, terminalShown, two, withScenario } from './rail-page.mjs';

for (const [name, style] of Object.entries(STYLES)) {
  describe(`the rail, ${name}`, () => {
    withScenario(style);

    it('opens, switches and closes the items with clicks', async () => {
      await sees('card collapsed');
      await click('Show');
      await sees('card floating');
      await click('Keys');
      await sees('Keys');
      await click('Plain');
      await sees('Plain');
      await click('Show');
      await sees('card floating');
      await click('Show');
      await sees(null);
      await click('Plain');
      await sees('Plain');
      await click('Plain');
      await sees(null);
      await click('Keys');
      await page.locator('#dock-addon [data-dock="close"]').click();
      await sees(null);
    });

    it('docks and floats the card with its button and its key', async () => {
      await click('Show');
      await cardButton('dock').click();
      await sees('card docked');
      await cardButton('dock').click();
      await sees('card floating');
      await press(DOCK);
      await sees('card docked', 'card');
      await press(DOCK);
      await sees('card floating', 'card');
    });

    it('keeps the open item per session over a switch', async () => {
      await click('Keys');
      await switchTo(two);
      await sees(null);
      await click('Keys');
      await sees('Keys');
      await click('Keys');
      await switchTo(one);
      await sees('Keys');
      await click('Show');
      await cardButton('dock').click();
      await switchTo(two);
      await sees(null);
      await switchTo(one);
      await sees('card docked');
    });

    it('keeps the open item over a reload', async () => {
      for (const [item, panel] of [['Plain', 'Plain'], ['Show', 'card floating']]) {
        await click(item);
        await page.reload();
        await onTerminal();
        await sees(panel);
      }
    });

    it('is on the side away from the sidebar', async () => {
      await click('Keys');
      const order = (panel = '#dock-addon') =>
        page.evaluate((panel) => {
          const left = (s) => document.querySelector(s).getBoundingClientRect().left;
          return ['.sidebar', panel, '#dock-rail', '#terminal-host'].sort((a, b) => left(a) - left(b));
        }, panel);
      assert.deepEqual(await order(), ['.sidebar', '#terminal-host', '#dock-addon', '#dock-rail']);
      await page.evaluate(() => applyHubSettings({ sidebarSide: 'right' }));
      await settles();
      assert.deepEqual(await order(), ['#dock-rail', '#dock-addon', '#terminal-host', '.sidebar']);
      const place = await page.locator('#dock-addon').boundingBox();
      await click('Show');
      await cardButton('dock').click();
      await sees('card docked');
      assert.deepEqual(await order('#show-card'), ['#dock-rail', '#show-card', '#terminal-host', '.sidebar']);
      assert.deepEqual(await page.locator('#show-card').boundingBox(), place);
      const edge = await page.locator('#show-card .show-dock-edge').boundingBox();
      await page.mouse.move(edge.x + 2, edge.y + 200);
      await page.mouse.down();
      await page.mouse.move(edge.x + 62, edge.y + 200, { steps: 4 });
      await page.mouse.up();
      await settles();
      assert.equal((await page.locator('#show-card').boundingBox()).width, place.width + 60);
      await page.locator('#show-card .show-dock-edge').dblclick();
      await click('Keys');
      await sees('Keys');
      await clickTerminal();
      await press(SIDEBAR);
      await sees('Keys', 'sidebar');
      await press(SIDEBAR);
      await sees('Keys', 'terminal');
    });

    const over = (selector) =>
      page.evaluate((s) => {
        const r = document.getElementById('dock-rail').getBoundingClientRect();
        return !!document.elementFromPoint(r.left + r.width / 2, r.top + 20)?.closest(s);
      }, selector);

    const beside = style === 'tab';

    it('the Session Log closes the open item, and the item closes the log', { skip: !beside }, async () => {
      const log = () => page.evaluate(() => messagePanelOpen);
      await click('Keys');
      await clickTerminal();
      await press('Control+Shift+l');
      await sees(null, 'terminal');
      assert.deepEqual([await log(), await over('#dock-rail')], [true, true]);
      await click('Keys');
      await sees('Keys');
      assert.equal(await log(), false);
      await press(RAIL);
      await press('Control+Shift+l');
      await sees(null, 'terminal');
      assert.equal(await log(), true);
      await press(RAIL);
      await sees('Keys');
      assert.equal(await log(), false);
    });

    it('the task details close the open item, and the item closes the details', { skip: !beside }, async () => {
      const details = () => page.evaluate(() => detailPanel.classList.contains('visible'));
      await click('Keys');
      await press(TERMINAL);
      if (await terminalShown()) await press(TERMINAL);
      await page.locator('.task-card').first().click();
      await sees(null);
      assert.deepEqual([await details(), await over('#dock-rail')], [true, true]);
      await click('Keys');
      await sees('Keys');
      assert.equal(await details(), false);
    });

    it('the Session Log covers the rail and leaves the open item', { skip: beside }, async () => {
      await click('Keys');
      await clickTerminal();
      resizes.length = 0;
      await press('Control+Shift+l');
      await waitFor(() => over('#message-panel'), 'the Session Log over the rail');
      await sees('Keys');
      await press('Control+Shift+l');
      await waitFor(() => over('#dock-rail'), 'the rail back');
      await sees('Keys');
      assert.deepEqual(resizes, []);
    });

    it('the task details cover the rail and leave the open item', { skip: beside }, async () => {
      await click('Keys');
      await clickTerminal();
      await press(TERMINAL);
      await page.locator('.task-card').first().click();
      await press(TERMINAL);
      await waitFor(() => over('#detail-panel'), 'the task details over the rail');
      await sees('Keys');
      await page.locator('#close-detail').click();
      await waitFor(() => over('#dock-rail'), 'the rail back');
      await sees('Keys');
    });

    it('does not resize the terminal when the terminal goes and comes back', async () => {
      for (const item of ['Keys', 'Show']) {
        await click(item);
        if (item === 'Show') await cardButton('dock').click();
        await settles();
        resizes.length = 0;
        for (let i = 0; i < 2; i++) {
          await press(TERMINAL);
          await press(TERMINAL);
        }
        assert.deepEqual(resizes, [], item);
      }
    });
  });

  describe(`/clear, ${name}`, () => {
    it('keeps an add-on of every session open, and drops one of the old session', async () => {
      const sid = await board.startSession('Cleared');
      const id = await board.addAddon('global', 'keys?everywhere', 'Everywhere');
      await board.addAddon(sid, 'plain', 'Plain');
      await openRail(style, sid, 2);
      try {
        await click('Everywhere');
        await clickTerminal();
        await page.keyboard.type('/clear');
        await waitFor(() => board.keysLog().endsWith('/clear'), 'the text in claude');
        await settles();
        const size = resizes.at(-1);
        resizes.length = 0;
        await page.keyboard.press('Enter');
        const next = await board.clearedTo(sid);
        await waitFor(() => page.evaluate((x) => currentSessionId === x, next), 'the page to follow');
        await is(() => page.locator('#dock-rail [data-rail]').count(), 1);
        await terminalAttached(page);
        await settles();
        await sees('Everywhere', 'terminal');
        // The page connects again under the new id, and sends the size it has.
        assert.deepEqual(resizes.filter((x) => x !== size), []);
      } finally {
        await closePage();
        await board.call('DELETE', `/api/addons/${id}?session=${sid}`);
      }
    });
  });
}
