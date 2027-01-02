const crypto = require('node:crypto');
const http = require('node:http');
const os = require('node:os');
const { WebSocketServer } = require('ws');
const rexTransport = require('../../lib/rex/transport');

// The part of the Rex server that lib/rex uses, on a named pipe or a Unix socket. `faults` maps a method, 'hello' or 'connect' to
// 'hang', 'garbage', 'refuse', or an error code to answer with.
const newName = () => (process.platform === 'win32' ? '\\\\.\\pipe\\' : `${os.tmpdir()}/`) + `fake-rex-${crypto.randomUUID()}.sock`;

function startFakeRex(name = newName()) {
  const sessions = new Map();
  const tickets = new Map();
  const faults = {};
  const calls = [];
  const controls = new Set();
  const streams = new Set();
  let nextPid = 900000000;
  let nextId = 0;

  const TERMINAL = ['terminal'];
  const FILES = { name: 'Files', flavor: 'com.example.files.browser', title: 'Files', ui: TERMINAL, options_schema: { type: 'object', properties: { working_dir: { type: 'string' } } } };
  const flavors = [
    { name: 'shell', flavor: 'com.superlogical.terminal.shell', title: 'Terminal', ui: TERMINAL, options_schema: { properties: { command: {} } } },
    { name: 'dial', flavor: 'com.superlogical.tunnel.dial', title: 'Dial', ui: TERMINAL },
    { name: 'viewer', flavor: 'com.example.view.file', title: 'Viewer', ui: TERMINAL, open: {}, options_schema: { properties: { path: { type: 'string' } } } },
    { name: 'ask', flavor: 'com.example.ask.box', title: 'Ask', ui: TERMINAL, options_schema: { required: ['q'], properties: { q: {} } } },
    { name: 'web', flavor: 'com.example.web.page', title: 'Web', ui: ['web'] },
    { name: 'hello', flavor: 'local.mine.hello', title: 'Hello', ui: TERMINAL },
    FILES,
  ];
  const report = (session, type, payload) => {
    const e = { type: 'event', payload: { type: 'session_event', payload: { session_id: session.session_id, event: { type, payload } } } };
    for (const ws of session.attached ?? []) ws.send(JSON.stringify(e));
  };

  const addBlock = (session, { label = 'shell', options = {}, flavor = 'com.superlogical.terminal.shell', owner } = {}) => {
    const block = { owner, block_id: `block:${crypto.randomUUID()}`, label, flavor, options, pid: nextPid++, written: [], screen: '', size: { cols: options.size?.columns ?? 80, rows: options.size?.rows ?? 24 }, streams: new Set() };
    session.blocks.push(block);
    (session.windows ||= []).push({ window_id: `window:${++nextId}`, ids: [block.block_id], focus: block.block_id });
    return block;
  };
  const find = ({ session_id, block_id }) => {
    const session = sessions.get(session_id);
    if (!session) throw Object.assign(new Error('no such session'), { code: 'session_not_found' });
    const block = session.blocks.find((b) => b.block_id === block_id);
    if (!block) throw Object.assign(new Error('no such block'), { code: 'not_found' });
    return { session, block };
  };
  const apc = (stream, msg) => stream.ws.send(Buffer.from(`\x1b_rex1;${stream.nonce};${JSON.stringify(msg)}\x1b\\`));
  const closeBlock = (session, block) => {
    session.blocks.splice(session.blocks.indexOf(block), 1);
    report(session, 'block_closed', { block_id: block.block_id, reason: 'exit' });
    for (const s of block.streams) s.ws.close(4000);
    if (!session.blocks.length) sessions.delete(session.session_id);
  };

  const METHODS = {
    'session.list': () => ({ sessions: [...sessions.values()].map(({ session_id, label }) => ({ session_id, label })) }),
    'session.create': ({ label, initial_windows: [w] }) => {
      const session = { session_id: `session:${++nextId}`, label, blocks: [] };
      sessions.set(session.session_id, session);
      const block = addBlock(session, w.layout.block);
      return { session_id: session.session_id, initial_windows: [{ block_ids: [block.block_id] }] };
    },
    'block_creator.list': (_p, ws) => ({ creators: [{ name: 'all', flavors: ws.revision >= 77 ? flavors : flavors.map(({ ui, ...f }) => f) }] }),
    'session.set_block_label': (p) => { find(p).block.label = p.label; return {}; },
    'session.attach': ({ session_id }, ws) => {
      if (!sessions.has(session_id)) throw Object.assign(new Error('no such session'), { code: 'session_not_found' });
      (sessions.get(session_id).attached ||= new Set()).add(ws);
      return { client_id: `client:${ws.clientId}` };
    },
    'session.list_blocks': ({ session_id }) => ({ blocks: sessions.get(session_id).blocks.map(({ block_id, label, flavor, owner, host }) => ({ block_id, label, flavor, owner, host, placement: 'placed' })) }),
    'session.own_block': ({ session_id, block_ids: [block_id], mode }, ws) => {
      const { session, block } = find({ session_id, block_id });
      if (mode === 'take' || !block.owner) {
        block.owner = `client:${ws.clientId}`;
        report(session, 'block_owner_changed', { block_id, owner: block.owner, reason: mode });
      }
      return { blocks: [{ block_id, owner: block.owner }] };
    },
    'session.view': ({ session_id }) => {
      const { blocks, windows, active } = sessions.get(session_id);
      return {
        active_window_id: active ?? windows[0].window_id,
        windows: windows.map((w) => ({ window_id: w.window_id, focused_block_id: w.focus, layers: [{ blocks: blocks.filter((b) => w.ids.includes(b.block_id)).map(({ block_id }) => ({ block_id })) }] })),
      };
    },
    'session.destroy': ({ session_id }) => {
      const session = sessions.get(session_id);
      for (const b of [...session.blocks]) closeBlock(session, b);
      return {};
    },
    'block.close': (p) => { const { session, block } = find(p); closeBlock(session, block); return {}; },
    'data.connect': (p) => {
      const ticket = crypto.randomBytes(16).toString('base64url');
      tickets.set(ticket, find(p).block);
      return { ticket };
    },
    'com.superlogical.terminal.process': (p) => { const { block } = find(p); return { child: { pid: block.pid, name: 'sh' }, last_exit: block.lastExit ?? null }; },
    'com.superlogical.terminal.format': (p) => ({ content: find(p).block.screen }),
    'com.superlogical.terminal.clipboard_read': (p) => ({ id: p.args.id, data: Buffer.from(find(p).block.copied).subarray(p.args.offset, p.args.offset + 1000).toString() }),
    'com.superlogical.terminal.write': (p) => { find(p).block.written.push(p.args.data); return {}; },
    'com.superlogical.terminal.set_theme': (p) => { find(p).block.theme = p.args; return {}; },
    'com.superlogical.terminal.resize': (p) => {
      const { block } = find(p);
      block.size = { cols: p.args.columns, rows: p.args.rows };
      for (const s of block.streams) apc(s, { type: 'resize', ...block.size });
      return {};
    },
  };

  // Each block answers to the prefix of its own creator.
  function blockMethod({ method, payload }) {
    const dot = method.lastIndexOf('.');
    const block = payload?.block_id && find(payload).block;
    return block?.flavor.startsWith(`${method.slice(0, dot)}.`) && METHODS[`com.superlogical.terminal${method.slice(dot)}`];
  }

  function onControl(ws) {
    controls.add(ws);
    ws.clientId = `c${++nextId}`;
    ws.on('close', () => { controls.delete(ws); for (const s of sessions.values()) s.attached?.delete(ws); });
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      const fault = faults[m.type === 'hello' ? 'hello' : m.method];
      if (fault === 'hang') return;
      if (fault === 'garbage') return ws.send('{"type": oops');
      if (fault === 'refuse') return ws.close(1008, 'no common API revision: the server speaks 99');
      if (m.type === 'hello') ws.revision = m.api_revision;
      if (m.type === 'hello') return ws.send(JSON.stringify({ type: 'welcome', api_revision: 31, limits: {} }));
      calls.push({ method: m.method, payload: m.payload });
      const reply = { type: 'response', id: m.id };
      try {
        if (fault) throw Object.assign(new Error('asked to fail'), { code: fault });
        const method = METHODS[m.method] ?? blockMethod(m);
        if (!method) throw Object.assign(new Error(m.method), { code: 'unknown_method' });
        reply.payload = method(m.payload, ws);
      } catch (e) {
        reply.error = { code: e.code, message: e.message };
      }
      ws.send(JSON.stringify({ type: 'event', name: 'something_new', payload: {} }));
      ws.send(JSON.stringify(reply));
    });
  }

  function onData(ws) {
    ws.once('message', (ticket) => {
      const block = tickets.get(ticket.subarray(1).toString('base64url'));
      const header = Buffer.alloc(32);
      if (!block) return ws.send(Buffer.from([0x02, 1]));
      header[0] = 0x81;
      const nonce = BigInt(1000 + ++nextId);
      header.writeBigUInt64LE(nonce, 24);
      ws.send(header);
      const stream = { ws, nonce };
      ws.send(Buffer.from('ghostty snapshot'));
      apc(stream, { type: 'resize', ...block.size });
      block.streams.add(stream);
      ws.on('close', () => block.streams.delete(stream));
    });
  }

  const wss = new WebSocketServer({ noServer: true, handleProtocols: (set) => [...set][0] });
  const sockets = new Set();
  const server = http.createServer();
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); s.on('error', () => {}); });
  server.on('upgrade', (req, socket, head) => {
    if (faults.connect === 'hang') return;
    wss.handleUpgrade(req, socket, head, req.url === '/api/control' ? onControl : (ws) => { streams.add(ws); onData(ws); });
  });

  return {
    name, sessions, faults, calls, controls, addBlock, closeBlock,
    // What a key or a click in a block does: its client owns the new block. `by` is the owner when it is another
    // client, and null for a block that a program opens: nobody owns it. It lands beside `beside`, else in a new window.
    openFrom(session, { flavor = 'com.example.view.file', by, label = '', beside = session.blocks[0], focus = by !== null } = {}) {
      const block = addBlock(session, { flavor, label });
      const window = session.windows.pop();
      const near = beside && session.windows.find((w) => w.ids.includes(beside.block_id));
      if (near) {
        near.ids.push(block.block_id);
        if (focus) near.focus = block.block_id;
      } else {
        session.windows.push(window);
        if (focus) session.active = window.window_id;
      }
      report(session, 'block_created', { block_id: block.block_id, flavor, label, ui: TERMINAL });
      const mine = [...session.attached ?? []].find((ws) => ws.revision >= 77);
      if (by !== null) {
        block.owner = by ?? `client:${mine?.clientId}`;
        report(session, 'block_owner_changed', { block_id: block.block_id, owner: block.owner, reason: 'create' });
      }
      report(session, 'session_view_changed', { revision: ++nextId });
      return block;
    },
    event: (session, block, name, payload) => report(session, 'block_event', { block_id: block.block_id, creator_name: block.flavor.slice(0, block.flavor.lastIndexOf('.')), name, payload }),
    title(session, block, title) { this.event(session, block, 'title_changed', { title }); },
    io: { ...rexTransport.transport(), load() {}, connect: rexTransport.sockets().connect },
    listen: () => new Promise((resolve) => server.listen(name, resolve)),
    blocks: () => [...sessions.values()].flatMap((s) => s.blocks),
    print(block, text) {
      block.screen += text;
      for (const s of block.streams) s.ws.send(Buffer.from(text));
    },
    exitProgram(block, exit_code) {
      block.lastExit = { exit_code };
      for (const s of block.streams) apc(s, { type: 'child_exited', exit_code });
    },
    // A Rex server that comes back restores each session with a new, empty shell.
    restartPrograms() {
      for (const b of this.blocks()) Object.assign(b, { pid: nextPid++, screen: '' });
      for (const ws of controls) ws.terminate();
    },
    dropControl() { for (const ws of controls) ws.terminate(); },
    stop() {
      for (const s of sockets) s.destroy();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

module.exports = { startFakeRex };
