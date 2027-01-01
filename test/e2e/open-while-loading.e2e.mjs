// A session opened from outside while the board still loads.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { is, newPage, settled, startBoard, untilEvent, waitFor } from './board.mjs';

let board;
let a;
let b;
let c;

before(async () => {
  board = await startBoard();
  a = await board.startSession('A');
  b = await board.startSession('B', { terminal: false });
  c = await board.startSession('C', { terminal: false });
});
after(() => board?.stop());

const open = (id) => board.call('POST', '/api/session/open', { id });

// The board at the point where it waits for its session list, which has been read but not answered.
async function loadingBoard(start, { breakBoot = false } = {}) {
  const { page, closePage } = await newPage(board);
  if (breakBoot)
    await page.addInitScript(() => {
      window.requestIdleCallback = () => {
        throw new Error('broken boot');
      };
    });
  const logs = [];
  page.on('console', (m) => m.type() === 'error' && logs.push(m.text()));
  let release;
  const released = new Promise((r) => (release = r));
  let held = 0;
  await page.route(
    (url) => url.pathname === '/api/sessions' && url.searchParams.get('limit') !== '1',
    async (route) => {
      const response = await route.fetch();
      held++;
      await released;
      await route.fulfill({ response });
    },
  );
  await page.goto(`${board.url}/${start ? `?session=${start}` : ''}#t=${board.token}`);
  await waitFor(() => held, 'the session list');
  await waitFor(() => page.evaluate(() => e2e.events.connected), 'the event stream');

  return {
    page,
    logs,
    // Until an open that does not wait for the boot would be over: the page has made the same requests after it.
    passed: (id) =>
      page.evaluate(async (sid) => {
        await fetchSessionById(sid);
        await (await api(`/api/sessions/${sid}`)).json();
      }, id),
    async finish() {
      release();
      await waitFor(() => page.evaluate(() => !document.body.classList.contains('booting')), 'the end of the boot');
    },
    close: closePage,
  };
}

const shown = (page) =>
  page.evaluate(() => ({
    session: currentSessionId,
    view: viewMode,
    title: sessionTitle.textContent,
    tabs: document.querySelectorAll('#pane-strip .pane-tab').length > 0,
  }));
const titled = (page, id) => page.evaluate((sid) => {
  const s = sessions.find((x) => x.id === sid);
  return s?.name || s?.description || sid;
}, id);
async function isOpen(page, id) {
  await settled(page);
  await is(() => shown(page), { session: id, view: 'session', title: await titled(page, id), tabs: true });
}

for (const [name, start] of [['the home view', () => null], ['another session', () => a]]) {
  describe(`on a board that loads ${name}`, () => {
    it('shows the session of an open', async () => {
      const { page, passed, finish, close } = await loadingBoard(start());
      await untilEvent(page, 'session:open', () => open(b));
      await passed(b);
      await finish();
      await isOpen(page, b);
      await close();
    });

    it('shows the session that `new` has started', async () => {
      const { page, passed, finish, close } = await loadingBoard(start());
      const id = crypto.randomUUID();
      await board.call('POST', '/api/terminal/start', { id, cwd: board.cwd, name: 'New', show: true });
      await passed(id);
      await finish();
      await settled(page);
      await is(() => page.evaluate(() => [currentSessionId, viewMode]), [id, 'session']);
      await close();
    });
  });
}

it('shows the last of two opens', async () => {
  const { page, passed, finish, close } = await loadingBoard(null);
  await untilEvent(page, 'session:open', () => open(b));
  await untilEvent(page, 'session:open', () => open(c));
  await passed(c);
  await finish();
  await isOpen(page, c);
  await close();
});

describe('the last open wins over one that waits for', () => {
  for (const [name, isSlow, openFirst] of [
    [
      'its session',
      (url) => url.pathname === '/api/sessions' && url.searchParams.get('include') === b,
      (page) => untilEvent(page, 'session:open', () => open(b)),
    ],
    [
      'its add-ons',
      (url) => url.pathname === '/api/addons' && url.searchParams.get('session') === b,
      (page) => page.evaluate((id) => void openSessionFromOutside(id, 'none'), b),
    ],
  ]) {
    it(name, async () => {
      const { page, finish, close } = await loadingBoard(null);
      await finish();
      await settled(page);
      let answer;
      const slow = new Promise((r) => (answer = r));
      let asked = false;
      await page.route(isSlow, async (route) => {
        asked = true;
        await slow;
        await route.continue();
      });
      await openFirst(page);
      await waitFor(() => asked, 'the slow request');
      await untilEvent(page, 'session:open', () => open(c));
      await is(() => page.evaluate(() => currentSessionId), c);
      answer();
      await isOpen(page, c);
      await close();
    });
  }
});

it('opens the session after a boot that failed, and logs the error', async () => {
  const { page, logs, finish, close } = await loadingBoard(null, { breakBoot: true });
  await untilEvent(page, 'session:open', () => open(b));
  await finish();
  await isOpen(page, b);
  assert.ok(logs.some((l) => l.includes('broken boot')), logs.join('\n'));
  await close();
});
