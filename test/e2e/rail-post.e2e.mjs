// A card that a session posts, in both terminal styles.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { STYLES, waitFor } from './board.mjs';
import { board, cardButton, click, clickTerminal, closePage, look, one, onTerminal, openRail, page, post, press, rail, resizes, sees, settles, switchTo, TERMINAL, terminalShown, two, withScenario } from './rail-page.mjs';

for (const [name, style] of Object.entries(STYLES)) {
  describe(`a post, ${name}`, () => {
    withScenario(style);

    const marked = () => rail('Show').evaluate((b) => b.classList.contains('dot'));
    const title = () => page.locator('#show-card .show-title').textContent();
    const pager = () => page.locator('#show-card .show-pos').evaluate((el) => [el.textContent, el.classList.contains('dot')]);

    async function opensOnClick() {
      assert.equal(await marked(), true);
      await click('Show');
      await sees('card floating');
      assert.equal(await title(), 'third');
      assert.equal(await marked(), false);
    }

    for (const docked of [false, true]) {
      const panel = docked ? 'card docked' : 'card floating';
      it(`opens the collapsed card on a new card, ${panel}, and keeps the keys in the terminal`, async () => {
        if (docked) {
          await click('Show');
          await cardButton('dock').click();
          await cardButton('collapse').click();
        }
        await clickTerminal();
        await sees('card collapsed', 'terminal');
        await post(one, 'third');
        await sees(panel, 'terminal');
        assert.equal(await title(), 'third');
        assert.equal(await marked(), false);
        const typed = board.keysLog().length;
        await page.keyboard.type('abc');
        await waitFor(() => board.keysLog().slice(typed) === 'abc', 'the keys in claude');
        await sees(panel, 'terminal');
      });
    }

    it('leaves the card collapsed on an update', async () => {
      await clickTerminal();
      await post(one, 'first');
      await sees('card collapsed', 'terminal');
      assert.equal(await marked(), true);
      await click('Show');
      assert.equal(await title(), 'first');
    });

    it('with the card closed', async () => {
      await click('Show');
      await click('Show');
      await clickTerminal();
      await post(one, 'third');
      await sees(null, 'terminal');
      await opensOnClick();
    });

    it('with an add-on in the dock', async () => {
      await click('Keys');
      await clickTerminal();
      resizes.length = 0;
      await post(one, 'third');
      await sees('Keys', 'terminal');
      assert.deepEqual(resizes, []);
      await opensOnClick();
    });

    it('with another card on screen, which stays', async () => {
      await click('Show');
      await clickTerminal();
      const reading = await title();
      await post(one, 'third');
      await sees('card floating', 'terminal');
      assert.equal(await title(), reading);
      assert.deepEqual(await pager(), ['2/3', true]);
      assert.equal(await marked(), true);
      await cardButton('next').click();
      assert.equal(await title(), 'third');
      assert.deepEqual(await pager(), ['3/3', false]);
      assert.equal(await marked(), false);
      await post(one, 'first');
      assert.equal(await title(), 'third');
      assert.deepEqual(await pager(), ['3/3', true]);
    });

    it('with the terminal out of view, and after a reload', async () => {
      await click('Keys');
      await clickTerminal();
      await press(TERMINAL);
      await post(one, 'third');
      assert.equal(await terminalShown(), false);
      await page.reload();
      await onTerminal();
      await sees('Keys');
      await opensOnClick();
    });

    it('with another session on screen', async () => {
      await click('Show');
      await click('Show');
      await switchTo(two);
      await post(one, 'third');
      assert.equal(await page.evaluate(() => currentSessionId), two);
      await sees(null);
      await switchTo(one);
      await sees(null);
      await opensOnClick();
    });

    it('opens the collapsed card of another session for when the user is back', async () => {
      await switchTo(two);
      await post(one, 'third');
      assert.equal(await page.evaluate(() => currentSessionId), two);
      await sees(null);
      await switchTo(one);
      await sees('card floating');
      assert.equal(await title(), 'third');
      assert.equal(await marked(), false);
    });

    it('while `card show` still opens it', async () => {
      const [id] = await board.post(one, 'third');
      await click('Keys');
      await board.call('POST', `/api/terminals/${await board.terminalOf(one)}/dock`, { item: 'card', action: 'show', id });
      await sees('card floating');
      assert.equal(await title(), 'third');
      assert.equal(await marked(), false);
    });
  });

  describe(`a post with no add-on, ${name}`, () => {
    it('opens the first card, then marks the button that opens it', async () => {
      const sid = await board.startSession('Bare');
      await openRail(style, sid, 0);
      try {
        const count = page.locator('#show-card .show-pos');
        await post(sid, 'one');
        assert.equal((await look()).panel, 'card floating');
        assert.equal(await count.evaluate((el) => el.classList.contains('dot')), false);
        await cardButton('close').click();
        const chip = style === 'tab' ? rail('Show') : page.locator('#show-reopen');
        assert.equal(await page.locator('#show-reopen').isVisible(), style !== 'tab');
        const dot = () => chip.evaluate((el) => el.classList.contains('dot'));
        assert.equal(await chip.isVisible(), true);
        await post(sid, 'two');
        assert.equal((await look()).panel, null);
        assert.equal(await dot(), true);
        await chip.click();
        await settles();
        assert.deepEqual([(await look()).panel, await page.locator('#show-card .show-title').textContent()], ['card floating', 'two']);
        assert.equal(await dot(), false);
      } finally {
        await closePage();
      }
    });
  });
}
