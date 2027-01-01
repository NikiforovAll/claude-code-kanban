const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { firstTabOf } = require('../lib/first-tab');
const { launchServer, scratchConfigDir, startServer } = require('./helpers/server');

const api = async (base, route, body) => {
  const res = await fetch(`${base}/api/config${route}`, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, ...(await res.json()) };
};
const get = async (base) => (await api(base, '/first-tab')).value;
const set = (base, value) => api(base, '/first-tab', { value });

// The first event of a new connection.
async function connected(base) {
  const stop = new AbortController();
  const res = await fetch(`${base}/api/events`, { signal: stop.signal });
  const { value } = await res.body.getReader().read();
  stop.abort();
  return JSON.parse(new TextDecoder().decode(value).split('\n')[0].replace('data: ', ''));
}

describe('the First tab setting', () => {
  it('is the board only with an explicit true', () => {
    assert.equal(firstTabOf({ firstTab: { board: true } }), 'board');
    for (const cfg of [undefined, null, [], {}, { firstTab: null }, { firstTab: 'board' }, { firstTab: { board: 'true' } }, { firstTab: { board: false } }]) assert.equal(firstTabOf(cfg), 'terminal');
  });

  it('is saved per config dir beside the other settings, and a bad value changes nothing', async (t) => {
    const dirs = [scratchConfigDir(), scratchConfigDir()];
    const [a, b] = await Promise.all(dirs.map((d) => startServer(t, d)));
    assert.equal(await get(a), 'terminal');
    await api(a, '/top-bar', { hidden: true });
    assert.deepEqual(await set(a, 'board'), { status: 200, value: 'board' });
    for (const bad of ['p1', true, undefined]) assert.equal((await set(a, bad)).status, 400);
    assert.deepEqual([await get(a), await get(b)], ['board', 'terminal']);
    assert.deepEqual([(await api(a, '')).firstTab, (await connected(a)).firstTab, (await connected(b)).firstTab], ['board', 'board', 'terminal']);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dirs[0], '.cck', 'config.json'), 'utf8')), { topBar: { hidden: true }, firstTab: { board: true } });
    await set(a, 'terminal');
    assert.equal(await get(a), 'terminal');
  });

  it('survives a restart of the server', async (t) => {
    const dir = scratchConfigDir();
    const first = await launchServer(dir);
    try {
      await set(first.base, 'board');
    } finally {
      await first.stop();
    }
    assert.equal(await get(await startServer(t, dir)), 'board');
  });
});
