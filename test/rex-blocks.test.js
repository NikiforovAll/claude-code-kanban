const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { until, wait } = require('./helpers/wait');
const rex = require('../lib/rex');
const { startFakeRex } = require('./fixtures/fake-rex');

const FILES = 'com.example.files.browser';
const ID = 'aaaaaaaa-0000-4000-8000-00000000000a';
const ID2 = 'aaaaaaaa-0000-4000-8000-00000000000b';
const want = (extra) => ({ id: ID, type: FILES, cwd: os.tmpdir(), cols: 90, rows: 25, ...extra });
const idOf = (block) => block.block_id.slice('block:'.length);

describe('rex blocks', () => {
  let server;
  let made;
  beforeEach(async () => {
    server = startFakeRex();
    made = [];
    await server.listen();
  });
  afterEach(async () => {
    for (const b of made) b.close();
    await server.stop();
  });

  // `panes` is what the boards show, null when nobody can tell.
  function connect({ key = 'k1', panes = [] } = {}) {
    const logs = [];
    const events = [];
    const b = rex.create({
      key, strip: [], which: () => null, log: (l) => logs.push(l), isKnown: () => false, server: server.name,
      knownBlocks: async () => board.panes, onBlock: (e) => events.push(e),
    }, {}, server.io);
    b.blocks.sweepMs = 100;
    made.push(b);
    const board = { b, panes, logs, events };
    return board;
  }
  const only = () => {
    assert.equal(server.sessions.size, 1);
    return [...server.sessions.values()][0];
  };
  function read(proc) {
    const seen = { text: '', exit: null };
    proc.onData((d) => { seen.text += d; });
    proc.onExit((e) => { seen.exit = e; });
    return seen;
  }

  it('lists only what draws in a terminal, needs no input, and is no shell or tunnel', async () => {
    const { b } = connect();
    await b.prepare();
    assert.deepEqual(await b.blockTypes(), [{ type: 'local.mine.hello', title: 'Hello' }, { type: FILES, title: 'Files' }]);
  });

  it('runs a block in its own session with the folder, and passes output, keys, size and colors', async () => {
    const { b } = connect({ panes: [ID] });
    const p = await b.openBlock(want());
    const [block] = only().blocks;
    assert.equal(only().label, block.label);
    assert.deepEqual(block.options, { working_dir: os.tmpdir() });
    assert.deepEqual(block.size, { cols: 90, rows: 25 });
    const seen = read(p);
    server.print(block, 'list');
    await until(() => seen.text.endsWith('list'));
    p.write('\x1b[<0;3;4M');
    await until(() => block.written.join('') === '\x1b[<0;3;4M');
    p.resize(60, 20);
    await until(() => block.size.cols === 60);
    p.setTheme({ background: '#ffffff' });
    await until(() => block.theme?.background === '#ffffff');
  });

  it('opens a block without a folder option, and refuses a shell, a tunnel and an unknown type', async () => {
    const { b } = connect({ panes: [ID, ID2] });
    await b.openBlock(want({ id: ID2, type: 'local.mine.hello' }));
    assert.deepEqual(only().blocks[0].options, {});
    for (const type of ['com.superlogical.terminal.shell', 'com.superlogical.tunnel.dial', 'nothing.here']) {
      await assert.rejects(b.openBlock(want({ type })), /has no block/);
    }
    assert.equal(server.sessions.size, 1);
  });

  it('attaches to the block of the pane after a restart of the board', async () => {
    const first = connect({ panes: [ID] });
    await first.b.openBlock(want());
    const [block] = only().blocks;
    server.print(block, 'kept');
    first.b.close();
    const p = await connect({ panes: [ID] }).b.openBlock(want());
    const seen = read(p);
    await until(() => seen.text.endsWith('kept'));
    assert.deepEqual(only().blocks, [block]);
  });

  it('reports a block that this one opened, its title and its end, and attaches to it', async () => {
    const { b, events, panes } = connect({ panes: [ID] });
    await b.openBlock(want());
    const session = only();
    const viewer = server.openFrom(session);
    const id = idOf(viewer);
    await until(() => events.length === 1);
    assert.deepEqual(events[0], { t: 'opened', id, parent: ID, type: 'com.example.view.file', title: 'Viewer', beside: ID, focus: true });
    await until(() => viewer.label.endsWith(`${ID}:opened`));
    panes.push(id);
    const p = await b.openBlock(want({ id, parent: ID, type: viewer.flavor }));
    const seen = read(p);
    server.title(session, viewer, 'a.txt');
    await until(() => events.length === 2);
    assert.deepEqual(events[1], { t: 'title', id, title: 'a.txt' });
    server.closeBlock(session, viewer);
    await until(() => seen.exit && events.length === 3);
    assert.deepEqual(events[2], { t: 'closed', id });
    assert.equal(session.blocks.length, 1);
    assert.equal(await b.openBlock(want({ id, parent: ID, type: viewer.flavor })), null);
  });

  it('closes a viewer alone, and with the block that opened it', async () => {
    const { b, events, panes } = connect({ panes: [ID] });
    const main = read(await b.openBlock(want()));
    const session = only();
    const one = server.openFrom(session);
    const two = server.openFrom(session);
    await until(() => events.length === 2 && one.label && two.label);
    panes.push(idOf(one), idOf(two));
    await b.endBlock({ id: idOf(one), parent: ID });
    assert.equal(session.blocks.length, 2);
    assert.equal(main.exit, null);
    await b.endBlock({ id: ID });
    assert.equal(server.sessions.size, 0);
    assert.ok(events.some((e) => e.t === 'closed' && e.id === idOf(two)));
    assert.equal(events.at(-1).t, 'empty');
  });

  it('ends the session and its viewers when the block ends by itself', async () => {
    const { b, events } = connect({ panes: [ID] });
    await b.openBlock(want());
    const session = only();
    const viewer = server.openFrom(session);
    await until(() => viewer.label);
    server.closeBlock(session, session.blocks[0]);
    await until(() => !server.sessions.size && events.some((e) => e.t === 'empty'));
    assert.deepEqual(events.filter((e) => e.t === 'closed').map((e) => e.id).sort(), [ID, idOf(viewer)].sort());
  });

  it('takes a block that nobody owns, in a window of its own or beside the one it was split from', async () => {
    const { b, events, panes } = connect({ panes: [ID] });
    await b.openBlock(want());
    const session = only();
    const shell = 'com.superlogical.terminal.shell';
    const talk = server.openFrom(session, { by: null, flavor: shell, label: 'Fix the cart', beside: null, focus: true });
    await until(() => events.length === 1);
    assert.deepEqual(events[0], { t: 'opened', id: idOf(talk), parent: ID, type: shell, title: 'Fix the cart', focus: true });
    await until(() => talk.label === `${session.label}:window`);
    assert.match(talk.owner, /^client:/);
    const split = server.openFrom(session, { by: null, flavor: shell, label: 'shell', beside: talk });
    await until(() => events.length === 2);
    assert.deepEqual(events[1], { t: 'opened', id: idOf(split), parent: ID, type: shell, title: 'Terminal', beside: idOf(talk), focus: false });
    panes.push(idOf(talk));
    const seen = read(await b.openBlock(want({ id: idOf(talk), parent: ID, type: shell })));
    server.print(talk, 'hi');
    await until(() => seen.text.endsWith('hi'));
    server.title(session, talk, 'spinner');
    server.title(session, session.blocks[0], 'folder');
    await wait(50);
    assert.equal(events.length, 2);
  });

  it('keeps a window when the block that opened it closes, also for the next board, and ends it in a stop', async () => {
    const first = connect({ panes: [ID] });
    await first.b.openBlock(want());
    const session = only();
    const talk = server.openFrom(session, { by: null, beside: null });
    const viewer = server.openFrom(session);
    await until(() => first.events.length === 2 && talk.label && viewer.label);
    first.panes.splice(0, 1, idOf(talk));
    await first.b.endBlock({ id: ID });
    assert.deepEqual(only().blocks, [talk]);
    assert.deepEqual(first.events.filter((e) => e.t === 'closed').map((e) => e.id), [idOf(viewer)]);
    first.b.close();
    const next = connect({ panes: [idOf(talk)] });
    assert.ok(await next.b.openBlock(want({ id: idOf(talk), parent: ID, type: talk.flavor })));
    const more = server.openFrom(session, { by: null, beside: null });
    await until(() => next.events.some((e) => e.t === 'opened' && e.id === idOf(more)));
    await next.b.endBlock({ id: idOf(more), parent: ID });
    assert.deepEqual(only().blocks, [talk]);
    await next.b.endBlocks();
    assert.equal(server.sessions.size, 0);
  });

  it('makes a tab of a block that opened while no board was there', async () => {
    const first = connect({ panes: [ID] });
    await first.b.openBlock(want());
    first.b.close();
    await until(() => !server.controls.size);
    only().blocks[0].owner = undefined;
    const late = server.openFrom(only(), { by: null, beside: null });
    const theirs = server.openFrom(only(), { by: 'client:someone', beside: null });
    const next = connect({ panes: [ID] });
    await next.b.openBlock(want());
    await until(() => next.events.length);
    await wait(50);
    assert.deepEqual(next.events.map((e) => e.id), [idOf(late)]);
    assert.equal(theirs.owner, 'client:someone');
  });

  it('leaves a block that another client takes first', async () => {
    const { b, events } = connect({ panes: [ID] });
    await b.openBlock(want());
    const block = server.openFrom(only(), { by: null, beside: null });
    block.owner = 'client:someone';
    await wait(80);
    assert.deepEqual(events, []);
    await b.endBlock({ id: ID });
    assert.deepEqual(only().blocks, [block]);
  });

  it('passes on a copy, a notification and the progress of our blocks only', async () => {
    const { b, events } = connect({ panes: [ID] });
    await b.openBlock(want());
    const session = only();
    const [main] = session.blocks;
    const theirs = server.openFrom(session, { by: 'client:someone' });
    server.event(session, theirs, 'clipboard_written', { text: 'no', id: 1, bytes: 2 });
    server.event(session, main, 'clipboard_written', { text: 'a.txt', id: 1, bytes: 5 });
    server.event(session, main, 'desktop_notification', { title: 'T', body: 'B' });
    server.event(session, main, 'progress_report', { state: 'set', progress: 40 });
    server.event(session, main, 'bell', {});
    await until(() => events.length === 3);
    assert.deepEqual(events, [{ t: 'copy', id: ID, text: 'a.txt' }, { t: 'notify', id: ID, title: 'T', body: 'B' }, { t: 'progress', id: ID, state: 'set', progress: 40 }]);
    main.copied = 'é'.repeat(1200);
    server.event(session, main, 'clipboard_written', { id: 2, bytes: 2400 });
    await until(() => events.length === 4);
    assert.deepEqual(events[3], { t: 'copy', id: ID, text: main.copied });
    server.event(session, main, 'clipboard_written', { id: 3, bytes: 2 ** 30 });
    await until(() => events.length === 5);
    assert.deepEqual(events[4], { t: 'copy', id: ID });
    server.event(session, main, 'clipboard_written', { id: 4, bytes: 2400 });
    server.event(session, main, 'clipboard_written', { id: 5, text: 'newest', bytes: 6 });
    await wait(80);
    assert.deepEqual(events.slice(5), [{ t: 'copy', id: ID, text: 'newest' }]);
  });

  it('names the computer of a block that runs on another one', async () => {
    const { b } = connect({ panes: [ID] });
    assert.equal((await b.openBlock(want())).otherHost, undefined);
    const viewer = server.openFrom(only());
    viewer.host = 'build-box';
    assert.equal((await b.openBlock(want({ id: idOf(viewer), parent: ID, type: viewer.flavor }))).otherHost, 'build-box');
  });

  it('leaves the blocks that the user added, and their session', async () => {
    const { b, events } = connect({ panes: [ID] });
    await b.openBlock(want());
    const session = only();
    const own = server.openFrom(session, { by: 'client:someone' });
    await wait(50);
    assert.deepEqual(events, []);
    await b.endBlock({ id: ID });
    assert.deepEqual(only().blocks, [own]);
  });

  it('closes a block whose pane is gone, and nothing when the panes are not known or belong to another board', async () => {
    const first = connect({ panes: [ID] });
    await first.b.openBlock(want());
    first.b.close();
    const unsure = connect({ panes: null });
    await unsure.b.prepare();
    await unsure.b.blockTypes();
    const other = connect({ key: 'k2' });
    await other.b.prepare();
    await other.b.blockTypes();
    await wait(80);
    assert.equal(server.sessions.size, 1);
    const next = connect();
    await next.b.prepare();
    await next.b.blockTypes();
    await until(() => !server.sessions.size);
  });

  it('closes the block later when its tab was closed while the server was away', async () => {
    const board = connect({ panes: [ID] });
    await board.b.openBlock(want());
    server.faults.connect = 'hang';
    server.dropControl();
    await until(() => !board.b.blocks.ctl.open);
    board.panes.length = 0;
    const ended = board.b.endBlock({ id: ID });
    assert.equal(server.sessions.size, 1);
    await ended;
    delete server.faults.connect;
    await until(() => !server.sessions.size, 8000);
  });

  it('closes the viewers too when the tab was closed while the server was away', async () => {
    const board = connect({ panes: [ID] });
    await board.b.openBlock(want());
    const viewer = server.openFrom(only());
    await until(() => viewer.label);
    server.faults['session.list'] = 'internal';
    board.panes.length = 0;
    await board.b.endBlock({ id: ID });
    assert.equal(server.blocks().length, 2);
    delete server.faults['session.list'];
    await until(() => !server.sessions.size && board.events.at(-1)?.t === 'empty');
  });

  it('closes a viewer from its own terminal, as the list of terminals does', async () => {
    const { b, panes } = connect({ panes: [ID] });
    await b.openBlock(want());
    const session = only();
    const viewer = server.openFrom(session);
    await until(() => viewer.label);
    panes.push(idOf(viewer));
    await (await b.openBlock(want({ id: idOf(viewer), parent: ID, type: viewer.flavor }))).end();
    assert.equal(session.blocks.length, 1);
  });

  it('keeps a window when the block that opened it ended while no board was there', async () => {
    const first = connect({ panes: [ID] });
    await first.b.openBlock(want());
    const session = only();
    const talk = server.openFrom(session, { by: null, beside: null });
    await until(() => talk.label.endsWith(':window'));
    first.b.close();
    await until(() => !server.controls.size);
    server.closeBlock(session, session.blocks[0]);
    const next = connect({ panes: [ID, idOf(talk)] });
    await next.b.openBlock(want());
    assert.ok(session.blocks.includes(talk));
    assert.deepEqual(next.events, []);
  });

  it('shows a block that opened while the connection was lost, and one whose first try failed', async () => {
    const { b, events } = connect({ panes: [ID] });
    await b.openBlock(want());
    const session = only();
    const { ctl } = b.blocks;
    server.dropControl();
    const late = server.openFrom(session, { by: null, beside: null });
    await until(() => b.blocks.ctl !== ctl && events.length, 4000);
    assert.deepEqual(events.map((e) => [e.t, e.id]), [['opened', idOf(late)]]);
    server.faults['session.own_block'] = 'internal';
    const second = server.openFrom(session, { by: null, beside: null });
    await wait(50);
    assert.equal(events.length, 1);
    delete server.faults['session.own_block'];
    const third = server.openFrom(session, { by: null, beside: null });
    await until(() => events.length === 3);
    assert.deepEqual(events.slice(1).map((e) => e.id).sort(), [idOf(second), idOf(third)].sort());
    server.faults['session.view'] = 'internal';
    const fourth = server.openFrom(session);
    await until(() => events.length === 4);
    assert.equal(events[3].id, idOf(fourth));
  });

  it('does not say that no block is left while a new one opens', async () => {
    const { b, events } = connect({ panes: [ID, ID2] });
    await b.openBlock(want());
    const { blocks } = b;
    const list = blocks.sessions.bind(blocks);
    await b.endBlock({ id: ID });
    events.length = 0;
    blocks.sessions = async () => {
      const found = await list();
      blocks.fresh.add(ID2);
      return found;
    };
    await blocks.tellEmpty();
    assert.deepEqual(events, []);
  });

  it('ends all blocks in a stop, and opens a new one for the pane after it', async () => {
    const { b } = connect({ panes: [ID] });
    await b.openBlock(want());
    await b.endBlocks();
    assert.equal(server.sessions.size, 0);
    await b.openBlock(want());
    assert.equal(server.sessions.size, 1);
  });

  it('keeps the connection of the agents when a block fails or does not answer', async () => {
    const { b } = connect({ panes: [ID] });
    await b.prepare();
    const agent = await b.create({ terminalId: 't1', file: 'bash.exe', args: [], cwd: os.tmpdir(), env: {}, cols: 80, rows: 24 });
    const seen = read(agent);
    const ctl = b.ctl;
    const p = await b.openBlock(want());
    const block = server.blocks().find((x) => x.flavor === FILES);
    server.faults['com.example.files.write'] = 'internal';
    p.write('x');
    server.faults['com.example.files.resize'] = 'internal';
    p.resize(10, 10);
    server.faults['com.example.files.format'] = 'internal';
    const lost = read(p);
    for (const s of block.streams) s.ws.close(4000);
    await until(() => lost.exit, 4000);
    assert.ok(lost.exit.lost);
    assert.equal(b.ctl, ctl);
    assert.ok(ctl.open);
    assert.equal(seen.exit, null);
    server.print(server.blocks()[0], 'still here');
    await until(() => seen.text.endsWith('still here'));
  });

  it('opens the block again after the server came back, and gives up when it stays away', async () => {
    const { b } = connect({ panes: [ID] });
    const p = await b.openBlock(want());
    const seen = read(p);
    const [block] = only().blocks;
    server.dropControl();
    await wait(700);
    await until(() => block.streams.size === 1);
    server.print(block, 'back');
    await until(() => seen.text.endsWith('back'));
    await server.stop();
    await until(() => seen.exit, 8000);
    assert.ok(seen.exit.gone);
  });
});
