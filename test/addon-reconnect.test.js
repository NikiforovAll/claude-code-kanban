const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (file) => readFileSync(path.join(__dirname, '..', file), 'utf8');
const fn = (name) => new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(read('public/app.js'))[0];

// `answers` is what the start request of each add-on gives after the connection is back.
async function reloaded(views, answers) {
  const dropped = [];
  const asked = [];
  const ctx = vm.createContext({
    paneFrames: new Map(
      Object.entries(views).map(([id, { run = '1', page = true, serverStartedAt = 5 }]) => [
        id,
        { dataset: { key: id, addon: id, run }, serverStartedAt, querySelector: () => (page ? {} : null) },
      ]),
    ),
    requestAddonStart: async (id) => {
      asked.push(id);
      return answers[id];
    },
    dropPaneView: (key) => dropped.push(key),
    syncPanes: () => {},
  });
  vm.runInContext([fn('reloadAddonTabs'), fn('reloadRestartedAddons')].join('\n'), ctx);
  await ctx.reloadRestartedAddons();
  return { dropped, asked };
}

describe('add-on tabs after a lost connection', () => {
  it('keeps a page whose server still runs', async () => {
    const { dropped } = await reloaded({ a1: {}, a2: { serverStartedAt: null } }, { a1: { state: 'up', startedAt: 5 }, a2: { state: 'up', startedAt: null } });
    assert.deepEqual(dropped, []);
  });

  it('loads a page again when its server started anew, or does not start', async () => {
    const { dropped } = await reloaded({ a1: {}, a2: {}, a3: {} }, { a1: { state: 'up', startedAt: 9 }, a2: { state: 'failed', startedAt: 9 }, a3: { state: 'up', startedAt: null } });
    assert.deepEqual(dropped, ['a1', 'a2', 'a3']);
  });

  it('keeps the page when the board is gone again', async () => {
    assert.deepEqual((await reloaded({ a1: {} }, { a1: { error: 'The board is not reachable', code: 'network' } })).dropped, []);
  });

  it('asks nothing for a page the board does not start, and tries a card again', async () => {
    assert.deepEqual(await reloaded({ a1: { run: '' }, a2: { page: false } }, {}), { dropped: ['a2'], asked: [] });
  });
});
