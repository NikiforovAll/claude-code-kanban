// The keys of the rail, the show card and the dock add-ons, in both terminal styles.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { is, STYLES, terminalAttached, waitFor } from './board.mjs';
import { addonPage, board, cardButton, click, clickTerminal, focus, look, page, press, RAIL, SIDEBAR, sees, switchTo, TERMINAL, terminalShown, withScenario } from './rail-page.mjs';

for (const [name, style] of Object.entries(STYLES)) {
  // Where Ctrl+Alt+` puts the focus in an add-on that shares its keys.
  const opened = style === 'tab' ? 'page' : 'header';

  describe(`the keys of the rail, ${name}`, () => {
    withScenario(style);

    it('Ctrl+Alt+` goes to the last item and back to the terminal', async () => {
      await click('Keys');
      await clickTerminal();
      await press(RAIL);
      await sees('Keys', opened);
      await press(RAIL);
      await sees('Keys', 'terminal');
      await click('Keys');
      await clickTerminal();
      await press(RAIL);
      await sees('Keys', opened);
      await addonPage('keys').click();
      await sees('Keys', 'page');
      await press(RAIL);
      await sees('Keys', 'terminal');
      await click('Show');
      await clickTerminal();
      await press(RAIL);
      await sees('card floating', 'card');
      await press(RAIL);
      await sees('card floating', 'terminal');
    });

    it('Alt+` goes to the sidebar and back to the terminal', async () => {
      await click('Keys');
      await clickTerminal();
      await press(SIDEBAR);
      await sees('Keys', 'sidebar');
      await press(SIDEBAR);
      await sees('Keys', 'terminal');
      await press(RAIL);
      await press(SIDEBAR);
      await sees('Keys', 'sidebar');
      await press(SIDEBAR);
      await sees('Keys', 'terminal');
      await addonPage('keys').click();
      await press(SIDEBAR);
      await sees('Keys', 'sidebar');
      await press(SIDEBAR);
      await sees('Keys', 'terminal');
    });

    it('Ctrl+` goes from the sidebar to the terminal, then leaves the terminal', async () => {
      const onTerminal = () => page.evaluate(() => terminalSelected());
      await clickTerminal();
      await press(SIDEBAR);
      await sees('card collapsed', 'sidebar');
      await press(TERMINAL);
      await sees('card collapsed', 'terminal');
      assert.equal(await onTerminal(), true);
      await press(TERMINAL);
      await waitFor(async () => !(await onTerminal()), 'the terminal to go');
      await press(TERMINAL);
      await waitFor(onTerminal, 'the terminal');
      await sees('card collapsed', 'terminal');
      await press(SIDEBAR);
      await sees('card collapsed', 'sidebar');
      await press(TERMINAL);
      await press(TERMINAL);
      await waitFor(async () => !(await onTerminal()), 'the double press to leave the terminal');
    });

    it('Ctrl+` opens a closed terminal again, and Alt+` does not', async () => {
      const sid = await board.startSession('Closed');
      await switchTo(sid);
      await clickTerminal();
      await press('Alt+Shift+Backquote');
      await waitFor(() => page.evaluate(() => !wantsTerminal() && !runningTerminals.has(currentSessionId)), 'the close');
      for (let i = 0; i < 3; i++) {
        await press(SIDEBAR);
        assert.equal(await terminalShown(), false);
      }
      await press(TERMINAL);
      await terminalAttached(page);
      await is(focus, 'terminal');
    });

    it('Ctrl+` leaves the terminal and comes back to the same open panel', async () => {
      await click('Keys');
      await clickTerminal();
      await press(TERMINAL);
      assert.equal(await terminalShown(), false);
      await press(TERMINAL);
      assert.equal(await terminalShown(), true);
      await sees('Keys', 'terminal');
    });

    it('gives the terminal the full width under an expanded panel, and its place beside it again', async () => {
      const width = async () => (await page.locator('#terminal-pane').boundingBox()).width;
      const full = await page.evaluate(() => dockHostWidth());
      await click('Keys');
      const beside = await width();
      assert.ok(beside < full - 300, `${beside} of ${full}`);
      await page.locator('#dock-addon .show-title').click();
      await press('Alt+Enter');
      await sees('Keys expanded');
      assert.ok(Math.abs((await width()) - full) <= 1, `${await width()} of ${full}`);
      await press('Alt+Enter');
      await sees('Keys');
      assert.equal(await width(), beside);
    });

    it('Ctrl+` goes from an add-on to the terminal, and the add-on stays', async () => {
      await click('Keys');
      for (const from of ['header', 'page']) {
        for (const expanded of [false, true]) {
          await clickTerminal();
          await press(RAIL);
          if (expanded) await press('Alt+Enter');
          if (from === 'page') await addonPage('keys').click();
          else await page.locator('#dock-addon .show-title').click();
          await sees(expanded ? 'Keys expanded' : 'Keys', from);
          await press(TERMINAL);
          await sees('Keys', 'terminal');
          assert.equal(await terminalShown(), true);
        }
      }
    });

    it('Ctrl+` leaves the terminal after a click from the card into it', async () => {
      await click('Show');
      await cardButton('dock').click();
      await page.frameLocator('#show-card iframe').locator('p').click();
      await sees('card docked', 'card');
      await clickTerminal();
      const typed = board.keysLog().length;
      await press('q');
      await waitFor(() => board.keysLog().slice(typed).includes('q'), 'the key in claude');
      await press(TERMINAL);
      assert.equal(await terminalShown(), false);
    });

    it('Ctrl+` leaves the terminal after a click from an add-on into it', async () => {
      await click('Keys');
      await addonPage('keys').click();
      await sees('Keys', 'page');
      await clickTerminal();
      await press(TERMINAL);
      assert.equal(await terminalShown(), false);
    });

    it('Ctrl+` goes from the card to the terminal, and the card stays', async () => {
      const header = page.locator('#show-card .show-head [data-show="expand"]');
      await click('Show');
      for (const panel of ['card floating', 'card docked']) {
        if (panel === 'card docked') await cardButton('dock').click();
        for (const from of ['header', 'body']) {
          for (const expanded of [false, true]) {
            await clickTerminal();
            await press(RAIL);
            if (expanded) await press('Alt+Enter');
            if (from === 'header') await header.focus();
            await waitFor(() => page.evaluate((body) => isShowCardFocused() === body, from === 'body'), `the focus on the ${from}`);
            assert.match((await look()).panel, expanded ? /expanded/ : new RegExp(panel));
            await press(TERMINAL);
            await sees(panel, 'terminal');
            assert.equal(await terminalShown(), true);
          }
        }
      }
      await cardButton('collapse').click();
      await cardButton('collapse').focus();
      await press(TERMINAL);
      await sees('card collapsed', 'terminal');
      assert.equal(await terminalShown(), true);
    });

    it('Alt+W closes the panel that has the focus, and goes to claude from the terminal', async () => {
      await click('Keys');
      await clickTerminal();
      const typed = board.keysLog().length;
      await press('Alt+w');
      await sees('Keys', 'terminal');
      await waitFor(() => board.keysLog().slice(typed).includes('\x1bw'), 'Alt+W in claude');
      await press(RAIL);
      await press('Alt+w');
      await sees(null, 'terminal');
      await click('Keys');
      await addonPage('keys').click();
      await press('Alt+w');
      await sees(null, 'terminal');
      await click('Show');
      await page.locator('#show-card .show-head .show-title').click();
      await press('Alt+w');
      await sees(null, 'terminal');
    });

    it('Esc steps back from the panel, and goes to claude from the terminal', async () => {
      await click('Keys');
      await clickTerminal();
      const typed = board.keysLog().length;
      await press('Escape');
      await sees('Keys', 'terminal');
      await waitFor(() => board.keysLog().slice(typed).includes('\x1b'), 'Esc in claude');
      await press(RAIL);
      await page.locator('#dock-addon .show-title').click();
      await press('Alt+Enter');
      await sees('Keys expanded', 'header');
      await press('Escape');
      await sees('Keys', 'header');
      await press('Escape');
      await sees('Keys', 'terminal');
      await addonPage('keys').click();
      await press('Escape');
      await sees('Keys', 'page');
      await click('Show');
      await page.locator('#show-card .show-head .show-title').click();
      await press('Escape');
      await sees('card collapsed', 'terminal');
    });

    it('Alt+Down and Alt+Up step through the items from each place', async () => {
      await click('Keys');
      await clickTerminal();
      await press('Alt+ArrowDown');
      await sees('Plain', 'header');
      await press('Alt+ArrowDown');
      await sees('card floating', 'card');
      await press('Alt+ArrowUp');
      await sees('Plain', 'header');
      await press('Alt+ArrowUp');
      await sees('Keys', 'header');
      await addonPage('keys').click();
      await press('Alt+ArrowDown');
      await sees('Plain', 'header');
    });

    it('a page that does not share its keys keeps them', async () => {
      await click('Plain');
      await addonPage('plain').click();
      for (const key of [RAIL, SIDEBAR, 'Alt+w', 'Escape', 'Alt+ArrowDown']) {
        await press(key);
        await sees('Plain', 'page');
      }
    });
  });
}
