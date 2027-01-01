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

  const addBlock = (session, { label = 'shell', options = {}, flavor = 'com.superlogical.terminal.shell' } = {}) => {
    const block = { block_id: `block:${++nextId}`, label, flavor, options, pid: nextPid++, written: [], screen: '', size: { cols: options.size?.columns ?? 80, rows: options.size?.rows ?? 24 }, streams: new Set() };
    session.blocks.push(block);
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
    'session.attach': ({ session_id }) => {
      if (!sessions.has(session_id)) throw Object.assign(new Error('no such session'), { code: 'session_not_found' });
      return {};
    },
    'session.list_blocks': ({ session_id }) => ({ blocks: sessions.get(session_id).blocks.map(({ block_id, label, flavor }) => ({ block_id, label, flavor, placement: 'placed' })) }),
    'session.own_block': () => ({ blocks: [] }),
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
    'com.superlogical.terminal.write': (p) => { find(p).block.written.push(p.args.data); return {}; },
    'com.superlogical.terminal.set_theme': (p) => { find(p).block.theme = p.args; return {}; },
    'com.superlogical.terminal.resize': (p) => {
      const { block } = find(p);
      block.size = { cols: p.args.columns, rows: p.args.rows };
      for (const s of block.streams) apc(s, { type: 'resize', ...block.size });
      return {};
    },
  };

  function onControl(ws) {
    controls.add(ws);
    ws.on('close', () => controls.delete(ws));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      const fault = faults[m.type === 'hello' ? 'hello' : m.method];
      if (fault === 'hang') return;
      if (fault === 'garbage') return ws.send('{"type": oops');
      if (fault === 'refuse') return ws.close(1008, 'no common API revision: the server speaks 99');
      if (m.type === 'hello') return ws.send(JSON.stringify({ type: 'welcome', api_revision: 31, limits: {} }));
      calls.push({ method: m.method, payload: m.payload });
      const reply = { type: 'response', id: m.id };
      try {
        if (fault) throw Object.assign(new Error('asked to fail'), { code: fault });
        if (!METHODS[m.method]) throw Object.assign(new Error(m.method), { code: 'unknown_method' });
        reply.payload = METHODS[m.method](m.payload);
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
    name, sessions, faults, calls, controls, addBlock,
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
