// The menu of an add-on and its Settings window, with the keyboard only, in both terminal styles.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { focusOf, startBoard, wait, waitFor } from './board.mjs';

const STYLES = { 'Tab style': 'tab', 'Quake style': 'quake' };
const SETTINGS = [
  { key: 'notes', type: 'folder', label: 'Notes', help: 'The folder with your notes.' },
  {
    key: 'view',
    type: 'choice',
    label: 'View',
    default: 'list',
    scopes: ['session', 'global'],
    options: [
      { value: 'list', label: 'List' },
      { value: 'board', label: 'Board' },
    ],
  },
  { key: 'wide', type: 'boolean', label: 'Wide', default: false },
];

let board;
let page;
let sid;
let ids;
let errors = [];

before(async () => {
  board = await startBoard();
  sid = await board.startSession('One');
});
after(() => board?.stop());

const press = async (...keys) => {
  for (const key of keys) {
    await page.keyboard.press(key);
    await wait(120);
  }
};
const visible = () => page.evaluate(() => document.getElementById('addon-settings-modal').classList.contains('visible'));
const menu = () =>
  page.evaluate(() => {
    const el = document.getElementById('pane-menu');
    return el && [el.querySelector('.addon-menu-head').innerText.replace(/\s*\n\s*/g, ' | '), ...[...el.querySelectorAll('.pane-menu-item')].map((b) => b.textContent)];
  });
const railFocus = (name) => page.locator(`#dock-rail [data-rail][title^="${name}"]`).focus();
const focused = () => page.evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.title || document.activeElement.textContent);
const focusIs = (want) => waitFor(async () => (await focused()) === want, `the focus on ${want}`, 3000).catch(async () => assert.equal(await focused(), want));
// Each row of the window as "scope: value", with a star on the one in use.
const rows = (key) =>
  page.evaluate(
    (k) =>
      [...document.querySelectorAll(`.addon-layer[data-key="${k}"]`)].map((r) => {
        const value = r.querySelector('.addon-layer-name + *');
        return `${r.classList.contains('used') ? '*' : ''}${r.dataset.scope}: ${value.value ?? value.innerText.replace('in use', '').trim()}`;
      }),
    key,
  );
const rowsAre = async (key, want) => {
  await waitFor(async () => JSON.stringify(await rows(key)) === JSON.stringify(want), '', 3000).catch(() => {});
  assert.deepEqual(await rows(key), want);
};
const saved = async () => {
  const list = await board.call('GET', `/api/addons?session=${sid}`);
  return [...list.global, ...list.project, ...list.session].find((a) => a.id === ids.settings);
};
const choose = async (label) => {
  for (let i = 0; i < 8; i++) {
    if ((await focused()) === label) return press('Enter');
    await press('ArrowDown');
  }
  throw new Error(`no ${label} in the menu`);
};
const openWindow = async () => {
  await railFocus('Settings');
  await press('Shift+F10');
  await choose('Settings…');
  await waitFor(visible, 'the window');
};

async function scenario(style) {
  await board.call('POST', '/api/config/terminal-tab', { value: style });
  const { global, session, project } = await board.call('GET', `/api/addons?session=${sid}`);
  for (const a of [...global, ...session, ...project]) {
    if (a.settings) for (const scope of ['session', 'project', 'global']) {
      const values = Object.fromEntries(a.settings.filter((s) => !s.scopes || s.scopes.includes(scope)).map((s) => [s.key, '']));
      await board.call('PUT', `/api/addons/${a.id}/settings`, { session: sid, scope, values });
    }
    await board.call('DELETE', `/api/addons/${a.id}?session=${sid}`);
  }
  ids = {
    settings: await board.addAddon(sid, 'settings?n={notes}', 'Settings page', { key: 'settings-page', settings: SETTINGS }),
    plain: await board.addAddon('global', 'plain', 'Plain'),
  };
  const context = await board.browser.newContext({ viewport: { width: 1500, height: 900 } });
  page = await context.newPage();
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${board.url}/?session=${sid}#t=${board.token}`);
  await waitFor(() => page.evaluate((id) => currentSessionId === id && terminalIds.has(id), sid), 'the session');
  if (!(await page.evaluate(() => wantsTerminal()))) await press('Control+Backquote');
  await waitFor(() => page.evaluate(() => wantsTerminal() && termState.attached), 'the terminal');
  await waitFor(async () => (await page.locator('#dock-rail [data-rail]').count()) === 2, 'the rail');
  await wait(500);
}

for (const [name, style] of Object.entries(STYLES)) {
  describe(`the menu and the settings of an add-on, ${name}`, () => {
    beforeEach(() => scenario(style));
    afterEach(async () => {
      await page?.context().close();
      assert.deepEqual(errors, []);
    });

    it('copies the folder of an add-on that has one, from its icon and from its tab', async () => {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: board.url });
      const folder = board.cwd.replaceAll('\\', '/');
      const id = await board.addAddon(sid, 'keys', 'Keys', { run: 'node server.js', cwd: folder });
      const copied = async () => {
        assert.deepEqual((await menu()).slice(1, 4), ['Copy URL', 'Copy source path', 'Open in new tab']);
        await page.evaluate(() => navigator.clipboard.writeText(''));
        await choose('Copy source path');
        await waitFor(() => page.evaluate(() => navigator.clipboard.readText()), 'the copy');
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), path.normalize(folder));
        await waitFor(() => page.getByText('Copied path').first().isVisible(), 'the toast');
      };
      await waitFor(async () => (await page.locator('#dock-rail [data-rail]').count()) === 3, 'the icon');
      await railFocus('Keys');
      await press('Shift+F10');
      await copied();
      await board.call('PUT', `/api/addons/${id}/place`, { session: sid, place: 'pane' });
      const tab = page.locator(`.pane-tab[data-pane="${id}"]`).first();
      await tab.waitFor({ state: 'attached' });
      if (style === 'quake') {
        await press('Control+Backquote');
        await waitFor(async () => (await focusOf(page)) === 'terminal', 'the focus in the terminal');
        await press('Control+Backquote');
      }
      await tab.click({ button: 'right' });
      await copied();
    });

    it('has one menu for the icon and the tab, with Settings only for an add-on that has some', async () => {
      await railFocus('Settings');
      await press('Shift+F10');
      const items = ['Settings page | Installed for this session', 'Settings…', 'Copy URL', 'Open in new tab', 'Reload'];
      assert.deepEqual(await menu(), [...items, 'Move to a tab', 'Remove from this session']);
      await press('Escape');
      await focusIs('Settings page');
      await railFocus('Plain');
      await press('ContextMenu');
      assert.deepEqual(await menu(), ['Plain | Installed for every session', 'Copy URL', 'Open in new tab', 'Reload', 'Move to a tab', 'Remove from every session']);
      await choose('Remove from every session');
      await waitFor(() => page.evaluate(() => document.getElementById('confirm-modal').classList.contains('visible')), 'the confirm');
      await press('Escape');
      await focusIs('Plain');
      await railFocus('Settings');
      await press('Shift+F10');
      await choose('Move to a tab');
      await waitFor(async () => (await saved()).place === 'pane', 'the move');
      await waitFor(() => page.evaluate((id) => !!document.querySelector(`#pane-tabs [data-pane="${id}"], [role="tab"][data-pane="${id}"]`), ids.settings), 'the tab');
      await page.evaluate((id) => {
        const tab = document.querySelector(`[role="tab"][data-pane="${id}"]`) || document.querySelector(`[data-pane="${id}"]`);
        tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 80 }));
      }, ids.settings);
      assert.deepEqual(await menu(), [...items, 'Move to the rail', 'Close tab', 'Remove from this session', '−', '100%', '+']);
      const zoom = () => page.evaluate(() => document.querySelector('.pane-menu-zoom [data-arg="0"]')?.textContent);
      await page.locator('.pane-menu-zoom [aria-label="Larger"]').click();
      await page.locator('.pane-menu-zoom [aria-label="Larger"]').click();
      assert.equal(await zoom(), '120%');
      await page.locator('.pane-menu-zoom [aria-label="Reset size"]').click();
      assert.equal(await zoom(), '100%');
      await choose('Move to the rail');
      await waitFor(async () => (await saved()).place !== 'pane', 'the move back');
    });

    it('zooms a tab and opens its menu with the keys, and leaves its corner to the page', { skip: style !== STYLES['Tab style'] }, async () => {
      const id = await board.addAddon(sid, 'keys', 'Keys');
      await board.call('PUT', `/api/addons/${id}/place`, { session: sid, place: 'pane' });
      await page.locator(`[role="tab"][data-pane="${id}"]`).click();
      const frame = page.locator('.pane-view.on .pane-url-frame');
      await frame.contentFrame().locator('h1').click();
      const zoomIs = (want) => waitFor(() => frame.evaluate((el, z) => el.style.getPropertyValue('--url-zoom') === z, want), `the zoom ${want}`, 3000);
      await waitFor(async () => !(await page.locator('.pane-view.on .pane-url-bar').isVisible()), 'the free corner', 3000);
      await press('Control+Equal');
      await zoomIs('1.1');
      await press('Control+0');
      await zoomIs('1');
      for (const key of ['Shift+F10', 'ContextMenu']) {
        await press(key);
        await waitFor(async () => (await menu())?.includes('Move to the rail'), `the menu with ${key}`, 3000);
        await press('Escape');
        assert.equal(await menu(), null);
        await waitFor(() => frame.evaluate((el) => document.activeElement === el), 'the focus back in the page', 3000);
      }
      await board.call('PUT', `/api/addons/${id}/place`, { session: sid, place: 'rail' });
      await page.locator('#dock-rail [data-rail][title^="Keys"]').click();
      await page.locator('#dock-addon .dock-addon-frame').contentFrame().locator('h1').click();
      await press('Shift+F10');
      await waitFor(async () => (await menu())?.includes('Move to a tab'), 'the menu in the panel', 3000);
      await press('Escape');
    });

    it('opens the menu with a right-click, and Show has none', async () => {
      await page.locator('#dock-rail [data-rail][title^="Settings"]').click({ button: 'right' });
      assert.equal((await menu())[1], 'Settings…');
      await press('Escape');
      const { sessions } = await board.call('GET', '/api/terminals');
      const { terminalId } = sessions.find((t) => t.id === sid);
      const body = { sessionId: sid, title: 'Post', key: 'post', kind: 'html' };
      await waitFor(() => board.call('POST', `/api/terminals/${terminalId}/show`, body), 'the post');
      await page.locator('#dock-rail [data-rail][title^="Show"]').click({ button: 'right' });
      assert.equal(await menu(), null);
      await board.call('DELETE', `/api/terminals/${terminalId}/show`);
    });

    it('sets, changes and clears a value at each scope with the keyboard', async () => {
      await openWindow();
      await focusIs('Set Notes, this session');
      await rowsAre('notes', ['session: not set', 'project: not set', 'global: not set', '*default: none']);
      await rowsAre('view', ['session: not set', 'global: not set', '*default: List']);
      await press('ArrowDown', 'ArrowDown', 'Enter');
      await focusIs('Notes, every session');
      const all = board.cwd;
      await page.keyboard.type(all);
      await press('Enter');
      await rowsAre('notes', ['session: not set', 'project: not set', `*global: ${all}`, 'default: none']);
      await focusIs('Change Notes, every session');
      await press('ArrowUp', 'ArrowUp', 'Enter');
      await page.keyboard.type(`${all}2`);
      await press('Enter');
      await rowsAre('notes', [`*session: ${all}2`, 'project: not set', `global: ${all}`, 'default: none']);
      await focusIs('Change Notes, this session');
      await press('ArrowRight');
      await focusIs('Clear Notes, this session');
      await press('Enter');
      await rowsAre('notes', ['session: not set', 'project: not set', `*global: ${all}`, 'default: none']);
      await focusIs('Set Notes, this session');
      await press('ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter');
      await focusIs('View, this session');
      await press('ArrowDown', 'Enter');
      await rowsAre('view', ['*session: Board', 'global: not set', 'default: List']);
      assert.equal((await saved()).values.view.value, 'board');
      await press('Escape');
      assert.equal(await visible(), false);
      await focusIs('Settings page');
      assert.equal((await saved()).place ?? 'rail', 'rail');
    });

    it('keeps the window open on the first Escape with a bad value, and closes on the second', async () => {
      await openWindow();
      await press('Enter');
      await page.keyboard.type('not a full path');
      await press('Escape');
      await waitFor(() => page.evaluate(() => /full path/.test(document.querySelector('.addon-layer .ns-error:not([hidden])')?.textContent)), 'the error');
      assert.equal(await visible(), true);
      await focusIs('Notes, this session');
      await press('Escape');
      assert.equal(await visible(), false);
      assert.equal((await saved()).values.notes.value, '');
      await openWindow();
      await press('Enter');
      await page.keyboard.type(board.cwd);
      await press('Escape');
      await waitFor(async () => !(await visible()), 'the window to close');
      assert.equal((await saved()).values.notes.value, board.cwd);
    });

    it('keeps Tab inside, and an open field through a change from another place', async () => {
      await openWindow();
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => !!document.activeElement.closest('#addon-settings-modal')), true);
      }
      await page.locator('.addon-layer[data-key="notes"][data-scope="session"] button').focus();
      await press('Enter');
      await page.keyboard.type('half');
      await board.call('PUT', `/api/addons/${ids.settings}/settings`, { session: sid, scope: 'global', values: { wide: true } });
      await rowsAre('wide', ['session: not set', 'project: not set', '*global: On', 'default: Off']);
      await rowsAre('notes', ['session: half', 'project: not set', 'global: not set', '*default: none']);
      await focusIs('Notes, this session');
    });

    it('fills the field from the folder dialog', async () => {
      await page.route('**/api/terminal/pick-folder', (r) => r.fulfill({ json: { path: board.cwd } }));
      await openWindow();
      await press('Enter', 'Tab');
      await focusIs('Browse…');
      await press('Enter');
      await rowsAre('notes', [`*session: ${board.cwd}`, 'project: not set', 'global: not set', 'default: none']);
    });

    it('opens the window from the dock header and from the page, and answers the page with the value in use', async () => {
      await railFocus('Settings');
      await press('Enter');
      const frame = page.frameLocator('#dock-addon iframe[data-target*="/settings"]');
      await frame.locator('#values').filter({ hasText: 'view' }).waitFor();
      const answer = async (button) => {
        await frame.locator(button).focus();
        await press('Enter');
        await waitFor(() => frame.locator('#answer').textContent(), 'the answer');
        await wait(300);
        return JSON.parse(await frame.locator('#answer').textContent());
      };
      assert.deepEqual(await answer('#set'), { ok: true, values: { view: { value: 'board', from: 'session' } } });
      const layersOf = (text) => frame.locator('#layers').filter({ hasText: text }).waitFor();
      await layersOf('"view":{"session":"board"}');
      const setGlobal = (view) => board.call('PUT', `/api/addons/${ids.settings}/settings`, { session: sid, scope: 'global', values: { view } });
      await setGlobal('board');
      await layersOf('"view":{"session":"board","global":"board"}');
      await setGlobal('');
      await layersOf('"view":{"session":"board"}');
      assert.deepEqual(await answer('#clear'), { ok: true, values: { view: { value: 'list', from: 'default' } } });
      assert.equal((await answer('#wrong')).ok, false);
      assert.equal(await visible(), false);
      assert.deepEqual(await answer('#open'), { ok: true });
      assert.equal(await visible(), true);
      await focusIs('Set View, this session');
      await press('Escape');
      await waitFor(() => page.evaluate(() => dockFrameFocused() || !!document.activeElement.closest('#dock-addon iframe')), 'the focus back on the page');
      await page.locator('#dock-addon [data-dock="settings"]').focus();
      await press('Enter');
      assert.equal(await visible(), true);
      await press('Escape');
      await focusIs('Settings');
      await press('Shift+F10');
      assert.equal((await menu())[1], 'Settings…');
    });
  });
}
