// The last panel, shown while the pointer is on the rail, in both terminal styles.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { STYLES, waitFor } from './board.mjs';
import { addonPage, board, cardButton, click, clickTerminal, page, press, RAIL, rail, resizes, sees, settles, TERMINAL, two, withScenario } from './rail-page.mjs';

for (const [name, style] of Object.entries(STYLES)) {
  describe(`a peek from the rail, ${name}`, () => {
    withScenario(style);

    const PEEK = '.rail-peek';
    const peeks = async () => (await page.locator(PEEK).count()) > 0;
    const onRail = async () => {
      const r = await page.locator('#dock-rail').boundingBox();
      await page.mouse.move(r.x + 12, r.y + r.height - 200);
      await page.mouse.move(r.x + 12, r.y + r.height - 150);
      await settles();
    };
    // To the header of the page: the driver sends a move over a frame only to the frame, so the board would not see it.
    const onPage = async () => {
      await page.mouse.move(700, 8, { steps: 4 });
      await settles();
    };
    const inPanel = async (selector = '#dock-addon') => {
      const p = await page.locator(selector).boundingBox();
      await page.mouse.move(p.x + p.width / 2, p.y + p.height / 2, { steps: 6 });
      await settles();
    };
    const record = () => page.evaluate(() => JSON.stringify(railOf(railOwner())));

    it('shows the last add-on over the page, and goes with the pointer', async () => {
      await click('Plain');
      await click('Plain');
      await clickTerminal();
      resizes.length = 0;
      const [was, width] = [await record(), (await page.locator('#terminal-pane').boundingBox()).width];
      await onRail();
      await sees('Plain', 'terminal');
      await inPanel();
      await sees('Plain', 'terminal');
      assert.equal((await page.locator('#terminal-pane').boundingBox()).width, width);
      const typed = board.keysLog().length;
      await press('q');
      await waitFor(() => board.keysLog().slice(typed).includes('q'), 'the key in claude');
      await onPage();
      await sees(null, 'terminal');
      assert.equal(await record(), was);
      assert.deepEqual(resizes, []);
    });

    it('keeps the size of the page of the terminal', async () => {
      const frame = page.frames().find((f) => f.url().includes('terminal.html'));
      for (const name of ['Keys', 'Show']) {
        await click(name);
        await click(name);
        await frame.evaluate(() => {
          window.sizes = [];
          addEventListener('resize', () => window.sizes.push(innerWidth));
        });
        resizes.length = 0;
        await onRail();
        assert.equal(await peeks(), true);
        await onPage();
        assert.equal(await peeks(), false);
        assert.deepEqual([await frame.evaluate(() => window.sizes), resizes], [[], []], name);
      }
    });

    it('comes neither from an icon, nor on the way past the rail, nor over an open panel', async () => {
      await click('Keys');
      await clickTerminal();
      await onRail();
      await sees('Keys');
      assert.equal(await peeks(), false);
      await click('Keys');
      await rail('Plain').hover();
      await settles();
      await sees(null);
      const r = await page.locator('#dock-rail').boundingBox();
      await page.mouse.move(r.x + 12, r.y + r.height - 150);
      await onPage();
      await sees(null);
      await click('Show');
      await onRail();
      await sees('card floating');
      assert.equal(await peeks(), false);
    });

    it('opens for real with a click on an icon', async () => {
      for (const name of ['Keys', 'Plain']) {
        await click('Keys');
        await click('Keys');
        await onRail();
        await sees('Keys');
        await click(name);
        assert.equal(await peeks(), false);
        await onPage();
        await sees(name);
        await click(name);
        await sees(null);
      }
    });

    it('stays while the user works in it', async () => {
      await click('Keys');
      await click('Keys');
      await clickTerminal();
      await onRail();
      await addonPage('keys').click();
      await onPage();
      await sees('Keys', 'page');
      await clickTerminal();
      await waitFor(async () => !(await peeks()), 'the end of the peek');
      await sees(null, 'terminal');
      await onRail();
      await page.locator('#dock-addon [data-dock="expand"]').click();
      await sees('Keys expanded');
      assert.equal(await peeks(), false);
      await page.locator('#dock-addon [data-dock="expand"]').click();
      await onPage();
      await sees('Keys');
    });

    it('goes with its close button and its key, and does not come back by itself', async () => {
      await click('Keys');
      await click('Keys');
      await onRail();
      await page.locator('#dock-addon [data-dock="close"]').click();
      await settles();
      await sees(null);
      await click('Keys');
      await clickTerminal();
      await press(RAIL);
      await onRail();
      await press('Alt+w');
      await sees(null);
    });

    it('shows the card in the panel when it was last, and changes nothing of it', async () => {
      for (const [open, icon] of [['card floating', null], ['card docked', 'dock']]) {
        await click('Show');
        if (icon) await cardButton(icon).click();
        await sees(open);
        await click('Show');
        await sees(null);
        await clickTerminal();
        const was = await record();
        await onRail();
        await sees('card docked', 'terminal');
        await inPanel('#show-card');
        await sees('card docked', 'terminal');
        await onPage();
        await sees(null, 'terminal');
        assert.equal(await record(), was);
        await onRail();
        await click('Show');
        await sees(open);
        await click('Show');
      }
    });

    it('takes the collapsed card and gives it back', async () => {
      await sees('card collapsed');
      await onRail();
      await sees('card docked');
      await cardButton('collapse').click();
      await sees('card collapsed');
      await onPage();
      await onRail();
      await cardButton('expand').click();
      await sees('card expanded');
      assert.equal(await page.evaluate(() => showState.docked), false);
    });

    it('works with the sidebar on the right', async () => {
      await click('Keys');
      await click('Keys');
      await page.evaluate(() => document.documentElement.classList.add('sidebar-right'));
      await settles();
      await onRail();
      await inPanel();
      await sees('Keys');
      const [r, p] = [await page.locator('#dock-rail').boundingBox(), await page.locator('#dock-addon').boundingBox()];
      assert.equal(p.x, r.x + r.width);
      await onPage();
      await sees(null);
    });

    it('comes on the Board too', { skip: style !== 'tab' }, async () => {
      await click('Plain');
      await click('Plain');
      await press(TERMINAL);
      await onRail();
      await inPanel();
      await sees('Plain');
      await onPage();
      await sees(null);
    });

    it('goes when the session changes', async () => {
      await click('Keys');
      await click('Keys');
      await onRail();
      await page.evaluate((sid) => document.querySelector(`.session-item[data-session-id="${sid}"]`).click(), two);
      await waitFor(() => page.evaluate((id) => currentSessionId === id, two), 'the session switch');
      await settles();
      await sees(null);
      assert.equal(await peeks(), false);
    });
  });
}
