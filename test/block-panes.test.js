const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createBlockPanes } = require('../lib/block-panes');
const { createPaneStore, MAX_PANES } = require('../lib/panes');

const MAIN = 'aaaaaaaa-0000-4000-8000-00000000000a';
const VIEWER = 'aaaaaaaa-0000-4000-8000-00000000000b';

describe('block panes', () => {
  let panes;
  let blocks;
  let ended;
  let sent;
  let list;
  let disk;
  // Also what a restart of the board does.
  function start() {
    panes = createPaneStore({ load: () => disk, save: (data) => { disk = structuredClone(data); } });
    blocks = createBlockPanes({
      panes, broadcast: (e) => sent.push(e), placeBeside: (sid, id, beside) => panes.changeRow(sid, { addonIds: [], hidden: ['terminal'] }, { kind: 'beside', id, beside }),
      terminal: { blockTypes: () => list(), endBlock: async (ref) => ended.push(ref) },
    });
  }
  beforeEach(() => {
    disk = null;
    ended = [];
    sent = [];
    list = async () => ({ label: 'Fake blocks', types: [{ type: 'x.files', title: 'Files' }] });
    start();
  });
  const open = () => panes.add('s1', { kind: 'shell', target: MAIN, title: 'Files', cwd: '/w', block: 'x.files' }).pane;
  const titles = () => panes.get('s1').panes.map((p) => p.title);
  const opened = { t: 'opened', id: VIEWER, parent: MAIN, type: 'x.view', title: 'Viewer', beside: MAIN, focus: true };

  it('takes only a type of the list, and no options', async () => {
    const body = { kind: 'shell', target: '/w', block: 'x.files' };
    assert.deepEqual(await blocks.resolve(body), { block: 'x.files', title: 'Files' });
    for (const block of ['com.superlogical.terminal.shell', 'com.superlogical.tunnel.dial', 'nothing', '', null, { type: 'x.files' }]) {
      await assert.rejects(blocks.resolve({ ...body, block }), { status: 400 });
    }
    for (const extra of [{ run: 'ls' }, { options: { command: ['ls'] } }, { parent: MAIN }, { working_dir: '/' }]) {
      await assert.rejects(blocks.resolve({ ...body, ...extra }), { status: 400 });
    }
    list = async () => null;
    await assert.rejects(blocks.resolve(body), { status: 409 });
    list = async () => { throw new Error('no answer'); };
    await assert.rejects(blocks.resolve(body), { status: 503, message: 'no answer' });
  });

  it('opens a pane beside the one whose block opened another, and closes it with that block', () => {
    const main = open();
    blocks.onEvent(opened);
    const viewer = panes.get('s1').panes.find((p) => p.parent);
    assert.deepEqual(blocks.blockOf(VIEWER), { type: 'x.view', parent: MAIN });
    assert.deepEqual(panes.blockTargets(), [MAIN, VIEWER]);
    assert.equal(viewer.cwd, '/w');
    assert.deepEqual(panes.get('s1').row.splits.map((p) => [p.l, p.r]), [[main.id, viewer.id]]);
    assert.deepEqual(sent, [{ type: 'pane:show', sessionId: 's1', paneId: viewer.id, title: 'Viewer', beside: main.id, from: [main.id] }]);
    blocks.onEvent({ t: 'closed', id: VIEWER });
    assert.deepEqual(titles(), ['Files']);
    blocks.onEvent(opened);
    panes.remove('s1', main.id);
    assert.deepEqual(titles(), []);
  });

  it('gives a block in a window of its own a tab, which stays without the one that opened it', () => {
    const main = open();
    const talk = { ...opened, beside: undefined, title: 'Fix the cart' };
    blocks.onEvent(talk);
    const pane = panes.get('s1').panes[1];
    assert.deepEqual(panes.get('s1').row.splits, []);
    assert.deepEqual(sent.map((e) => [e.paneId, e.beside, e.from]), [[pane.id, undefined, [main.id]]]);
    panes.remove('s1', main.id);
    assert.deepEqual(titles(), ['Fix the cart']);
    const next = { ...opened, id: `${VIEWER.slice(0, -1)}c`, beside: VIEWER, focus: false };
    blocks.onEvent(next);
    assert.deepEqual(panes.get('s1').row.splits.length, 1);
    assert.deepEqual(sent[1].from, []);
    blocks.onEvent({ ...talk, id: `${VIEWER.slice(0, -1)}d`, focus: false });
    assert.equal(sent.length, 2);
    assert.equal(titles().length, 3);
    assert.deepEqual(ended, []);
  });

  it('follows the title of the block until the user renames the pane', () => {
    open();
    blocks.onEvent(opened);
    blocks.onEvent({ t: 'title', id: VIEWER, title: 'a.txt' });
    assert.deepEqual(titles(), ['Files', 'a.txt']);
    start();
    blocks.onEvent({ t: 'title', id: VIEWER, title: 'after.txt' });
    assert.deepEqual(titles(), ['Files', 'after.txt']);
    panes.rename('s1', panes.get('s1').panes[1].id, 'mine');
    blocks.onEvent({ t: 'title', id: VIEWER, title: 'b.txt' });
    assert.deepEqual(titles(), ['Files', 'mine']);
    blocks.onEvent({ t: 'title', id: MAIN, title: 'other' });
    assert.deepEqual(titles(), ['Files', 'mine']);
  });

  it('ends a block that gets no pane', () => {
    blocks.onEvent(opened);
    open();
    for (let i = 1; i < MAX_PANES; i++) panes.add('s1', { kind: 'url', target: `http://h/${i}` });
    blocks.onEvent(opened);
    assert.deepEqual(ended, [{ id: VIEWER, parent: MAIN }, { id: VIEWER, parent: MAIN }]);
    assert.deepEqual(sent, []);
  });
});
