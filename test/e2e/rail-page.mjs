// The board, the page and the helpers that the test files of the rail share.
import { after, afterEach, before, beforeEach } from 'node:test';
import { afterEvent, is, openPage, press as pressKeys, settled, showTerminal, startBoard, waitFor } from './board.mjs';

export const DOCK = 'Alt+Shift+Enter';
export const TERMINAL = 'Control+Backquote';
export const RAIL = 'Control+Alt+Backquote';
export const SIDEBAR = 'Alt+Backquote';

export let board;
export let page;
export let closePage;
export let resizes = [];
export let one;
export let two;

before(async () => {
  board = await startBoard();
  one = await board.startSession('One');
  two = await board.startSession('Two');
  await board.addAddon(one, 'keys', 'Keys');
  await board.addAddon(one, 'plain', 'Plain');
  await board.addAddon(two, 'keys', 'Keys');
});
after(() => board?.stop());

export const press = (...keys) => pressKeys(page, ...keys);
export const settles = () => settled(page);

export async function post(sid, key) {
  await afterEvent(page, 'show:posted', () => board.post(sid, key), 2);
}

export const rail = (name) => page.locator(`#dock-rail [data-rail][title^="${name}"]`);
export const cardButton = (name) => page.locator(`#show-card [data-show="${name}"]`);
export const click = async (name) => {
  await rail(name).click();
  await settles();
};
export const addonPage = (name) => page.frameLocator(`#dock-addon iframe[data-target$="/${name}"]`).locator('h1');

// What the user sees: the open panel, the rail buttons that are on, and where the keys go.
export const look = () =>
  page.evaluate(() => {
    const card = document.getElementById('show-card');
    const addon = document.getElementById('dock-addon');
    const seen = (el) => el.checkVisibility() && el.getBoundingClientRect().width > 0;
    let panel = null;
    if (seen(addon)) panel = addon.querySelector('.show-title').textContent + (addon.classList.contains('expanded') ? ' expanded' : '');
    else if (seen(card)) {
      const how = ['collapsed', 'expanded', 'docked'].filter((c) => card.classList.contains(c)).join(' ') || 'floating';
      panel = `card ${how}`;
    }
    return { panel, on: [...document.querySelectorAll('#dock-rail .on')].map((b) => b.title.split(' ')[0]).join() };
  });

export const focus = () =>
  page.evaluate(() => {
    const el = document.activeElement;
    // From one frame to another, the board's activeElement stays; the page and the card report their focus.
    if (dockFrameFocused() || el.closest('#dock-addon iframe')) return 'page';
    if (el.closest('#dock-addon')) return 'header';
    if (isShowCardFocused() || (el.tagName !== 'IFRAME' && el.closest('#show-card'))) return 'card';
    if (el.closest('#pane-views')) return 'document';
    if (el.closest('#terminal-pane, #show-card')) return 'terminal';
    return focusZone === 'sidebar' ? 'sidebar' : 'other';
  });

export async function sees(panel, where) {
  const on = !panel ? '' : panel.startsWith('card') ? 'Show' : panel.split(' ')[0];
  const want = { panel, on, ...(where && { focus: where }) };
  await is(async () => ({ ...(await look()), ...(where && { focus: await focus() }) }), want);
}

export const terminalShown = () => page.evaluate(() => wantsTerminal());

export async function onTerminal() {
  await waitFor(() => page.evaluate(() => terminalIds.has(currentSessionId)), 'the session');
  await showTerminal(page);
}

export async function clickTerminal() {
  const { width } = await page.locator('#terminal-host').boundingBox();
  const right = await page.evaluate(() => document.documentElement.classList.contains('sidebar-right'));
  await page.locator('#terminal-host').click({ position: { x: right ? width - 60 : 60, y: 60 } });
  await is(focus, 'terminal');
  await settles();
}

export async function openRail(style, sid = one, buttons = 3, terminal = true) {
  await board.setStyle(style);
  resizes = [];
  const listen = (p) =>
    p.on('websocket', (ws) =>
      ws.on('framesent', ({ payload }) => {
        if (String(payload).includes('"t":"resize"')) resizes.push(String(payload));
      }),
    );
  ({ page, closePage } = await openPage(board, sid, { width: 1500, height: 900, terminal, listen }));
  if (terminal) await onTerminal();
  await is(() => page.locator('#dock-rail [data-rail]').count(), buttons);
  if (terminal) await clickTerminal();
  else await settles();
}

export async function switchTo(sid) {
  await page.locator(`.session-item[data-session-id="${sid}"]`).first().click();
  await waitFor(() => page.evaluate((id) => currentSessionId === id, sid), 'the session switch');
  await onTerminal();
}

export function withScenario(style) {
  beforeEach(async () => {
    await board.clearPosts(one);
    await board.post(one, 'first', 'second');
    await openRail(style);
  });
  afterEach(() => closePage());
}
