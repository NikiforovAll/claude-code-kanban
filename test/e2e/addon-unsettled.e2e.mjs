// The number of items that wait for the user, on the tab and on the rail icon of an add-on.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { startBoard, wait, waitFor } from './board.mjs';

const SERVER = `require('node:http').createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  res.setHeader('content-type', 'text/html');
  if (req.url !== '/unsettled') return res.end('<!doctype html><title>p</title><h1>Calls</h1>');
  res.end(JSON.stringify({ count: Object.values(JSON.parse(body).record.requests).filter((r) => r.state === 'open').length }));
}).listen(process.env.PORT, '127.0.0.1');`;
const contract = {
  version: 1,
  unsettled: '/unsettled',
  inputs: { ask: { description: 'A question', actions: ['answer'], schema: { type: 'object' } } },
  actions: { answer: { description: 'The answer' } },
};

let board;
let page;
let one;
let two;
let calls;
let errors;
let reads;

before(async () => {
  board = await startBoard();
  fs.writeFileSync(path.join(board.cwd, 'calls.js'), SERVER);
  one = await board.startSession('One');
  two = await board.startSession('Two');
  await board.addAddon('global', 'plain', 'Plain');
  calls = await board.addAddon('global', 'calls', 'Calls', { url: 'http://localhost:4390/', run: 'node calls.js', cwd: board.cwd, contract });
});
after(async () => {
  // The board stops the server with it, which would hold the scratch folder.
  if (calls) await board.call('DELETE', `/api/addons/${calls}?session=${one}`);
  await board?.stop();
});

const send = (sid, body) => board.call('POST', `/api/addons/${calls}/relay/${sid}`, body);
const ask = (...ids) => ({ requests: Object.fromEntries(ids.map((id) => [id, { input: 'ask', data: {} }])) });
const place = (to) => board.call('PUT', `/api/addons/${calls}/place`, { session: one, place: to });
const icon = () =>
  page.evaluate((id) => {
    const b = document.querySelector(`#dock-rail [data-rail="${id}"]`);
    return b && [b.title, b.getAttribute('aria-label'), b.classList.contains('waits'), b.classList.contains('dot')];
  }, calls);
const tab = () =>
  page.evaluate((id) => {
    const t = document.querySelector(`[role="tab"][data-pane="${id}"]`);
    return t && [[...t.querySelectorAll('.pane-title, .pin-meta')].map((x) => x.textContent).join(' '), t.title.split(' · add-on')[0]];
  }, calls);
const is = async (read, want) => {
  await waitFor(async () => JSON.stringify(await read()) === JSON.stringify(want), '', 8000).catch(() => {});
  assert.deepEqual(await read(), want);
};
const iconOf = (n) => {
  const title = n ? `Calls · ${n} ${n === 1 ? 'waits' : 'wait'} for you` : 'Calls';
  return [title, title, n > 0, false];
};
const tabOf = (n) => (n ? [`Calls (${n})`, `Calls · ${n} ${n === 1 ? 'waits' : 'wait'} for you`] : ['Calls', 'Calls']);
const ready = (sid) => waitFor(() => page.evaluate((id) => currentSessionId === id && addonLists.has(id) && !addonRequests.has(id), sid), 'the session');
const go = async (sid) => {
  await page.evaluate((id) => openSessionFromOutside(id), sid);
  await ready(sid);
};

describe('the number of an add-on', () => {
  beforeEach(async () => {
    await board.call('POST', '/api/config/terminal-tab', { value: 'tab' });
    await place('rail');
    for (const sid of [one, two]) await send(sid, { reset: true });
    const context = await board.browser.newContext({ viewport: { width: 1300, height: 800 } });
    page = await context.newPage();
    errors = [];
    reads = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (r) => /\/api\/addons\?/.test(r.url()) && reads.push(new URL(r.url()).searchParams.get('session')));
    await page.goto(`${board.url}/?session=${one}#t=${board.token}`);
    await ready(one);
  });
  afterEach(async () => {
    await page.context().close();
    assert.deepEqual(errors, []);
  });

  it('is on the rail icon, follows each write, and goes at 0', async () => {
    await is(icon, iconOf(0));
    await send(one, ask('q1', 'q2'));
    await is(icon, iconOf(2));
    await page.locator(`#dock-rail [data-rail="${calls}"]`).focus();
    await send(one, { withdraw: ['q1'] });
    await is(icon, iconOf(1));
    assert.equal(await page.evaluate(() => document.activeElement.dataset.rail), calls, 'the icon keeps the focus');
    await send(one, { reset: true });
    await is(icon, iconOf(0));
  });

  it('stays with an order change, a move to a tab and back, and a reload', async () => {
    await send(one, ask('q1', 'q2'));
    await is(icon, iconOf(2));
    const order = () => page.evaluate(() => [...document.querySelectorAll('#dock-rail [data-rail]')].map((b) => b.title.split(' · ')[0]));
    assert.deepEqual(await order(), ['Plain', 'Calls']);
    const from = await page.locator(`#dock-rail [data-rail="${calls}"]`).boundingBox();
    await page.mouse.move(from.x + 8, from.y + 8);
    await page.mouse.down();
    await page.mouse.move(from.x + 8, from.y - 10, { steps: 5 });
    await page.mouse.move(from.x + 8, from.y - 40, { steps: 5 });
    await send(one, ask('q3'));
    await wait(400);
    await page.mouse.up();
    await is(order, ['Calls', 'Plain']);
    await is(icon, iconOf(3));
    await place('pane');
    await is(tab, tabOf(3));
    assert.equal(await icon(), null);
    await send(one, { withdraw: ['q1'] });
    await is(tab, tabOf(2));
    await page.reload();
    await ready(one);
    await is(tab, tabOf(2));
    await send(one, { withdraw: ['q2', 'q3'] });
    await is(tab, tabOf(0));
    await send(one, ask('q4'));
    await place('rail');
    await is(icon, iconOf(1));
  });

  it('is of the session on screen, and a switch back reads nothing again', async () => {
    await send(one, ask('q1', 'q2'));
    await is(icon, iconOf(2));
    await go(two);
    await is(icon, iconOf(0));
    await send(one, ask('q3'));
    await send(two, ask('q1'));
    await is(icon, iconOf(1));
    await go(one);
    await is(icon, iconOf(3));
    await go(two);
    await is(icon, iconOf(1));
    assert.deepEqual(reads, [one, two]);
  });
});
