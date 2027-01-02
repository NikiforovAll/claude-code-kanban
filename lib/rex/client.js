'use strict';

// One control connection to a Rex server, and a data connection for each terminal.

const { EventEmitter } = require('node:events');
const WebSocket = require('ws');

const API_REVISION = 31;
const CONTROL = 'rex.control.v1';
const DATA = 'rex.data.terminal.v1';
const CALL_MS = 3000;
const DATA_ACCEPTED = 0x81;
const NONCE_AT = 24;

const newer = 'this Rex server speaks another version of the protocol: update Kanban or Rex';

function openSocket(socket, route, protocol) {
  return new WebSocket(`ws://localhost${route}`, protocol, { perMessageDeflate: false, createConnection: () => socket });
}

// Emits 'close' once, when a connection that connect() resolved is lost, and 'event' with what Rex reports.
class RexControl extends EventEmitter {
  constructor(connectSocket, version, revision = API_REVISION) {
    super();
    this.connectSocket = connectSocket;
    this.version = version;
    this.revision = revision;
    this.nextId = 0;
    this.waiting = new Map();
  }

  async connect() {
    const ws = openSocket(await this.connectSocket(), '/api/control', CONTROL);
    this.ws = ws;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error('Rex did not answer')); ws.terminate(); }, CALL_MS);
      ws.on('open', () => ws.send(JSON.stringify({
        type: 'hello', api_revision: this.revision, client: { kind: 'other', name: 'claude-code-kanban', version: this.version, platform: 'web' },
      })));
      ws.on('message', (raw) => {
        if (this.onMessage(raw) === 'welcome') {
          clearTimeout(timer);
          this.open = true;
          resolve();
        }
      });
      ws.on('error', reject);
      ws.on('close', (_code, reason) => {
        clearTimeout(timer);
        reject(new Error(/API revision/.test(reason) ? newer : `Rex closed the connection${reason.length ? `: ${reason}` : ''}`));
        for (const w of this.waiting.values()) w.reject(new Error('the connection to Rex closed'));
        this.waiting.clear();
        if (this.open) this.emit('close');
        this.open = false;
      });
    });
    return this;
  }

  onMessage(raw) {
    let m;
    try {
      m = JSON.parse(raw.toString());
    } catch {
      return this.ws.terminate();
    }
    if (m?.type === 'event' && m.payload) this.emit('event', m.payload);
    if (m?.type !== 'response') return m?.type;
    const w = this.waiting.get(m.id);
    if (!w) return null;
    this.waiting.delete(m.id);
    if (m.error) w.reject(Object.assign(new Error(`${w.method}: ${m.error.message}`), { code: m.error.code }));
    else w.resolve(m.payload ?? {});
    return null;
  }

  // keepOpen: for a call that one block answers, so its silence says nothing about the server.
  call(method, payload = {}, { keepOpen = false } = {}) {
    return new Promise((resolve, reject) => {
      if (!this.open) return reject(new Error('no connection to Rex'));
      const id = String(++this.nextId);
      // A server that leaves a call unanswered hangs, so its connection is given up.
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`Rex did not answer ${method}`));
        if (!keepOpen) this.ws.terminate();
      }, CALL_MS);
      const done = (fn) => (value) => { clearTimeout(timer); fn(value); };
      this.waiting.set(id, { method, resolve: done(resolve), reject: done(reject) });
      this.ws.send(JSON.stringify({ type: 'request', id, method, payload }));
    });
  }

  term(target, method, args = {}) {
    return this.call(`com.superlogical.terminal.${method}`, { ...target, args });
  }

  close() {
    this.open = false;
    this.ws?.close(1000);
  }
}

// Splits the stream into program bytes and Rex's own APC messages. The bytes before the first `resize`
// message are a snapshot in Ghostty's format, which xterm cannot read, so they are dropped.
class StreamSplitter {
  constructor(nonce, on) {
    this.prefix = Buffer.from(`\x1b_rex1;${nonce};`);
    this.on = on;
    this.rest = Buffer.alloc(0);
    this.inSnapshot = true;
  }

  push(chunk) {
    let buf = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk;
    for (;;) {
      const at = buf.indexOf(this.prefix);
      if (at < 0) break;
      this.output(buf.subarray(0, at));
      const end = buf.indexOf('\x1b\\', at + this.prefix.length, 'latin1');
      if (end < 0) {
        this.rest = Buffer.from(buf.subarray(at));
        return;
      }
      const msg = JSON.parse(buf.subarray(at + this.prefix.length, end).toString());
      if (msg.type === 'resize') this.inSnapshot = false;
      this.on.message(msg);
      buf = buf.subarray(end + 2);
    }
    const held = this.partialPrefix(buf);
    this.output(buf.subarray(0, buf.length - held));
    this.rest = Buffer.from(buf.subarray(buf.length - held));
  }

  partialPrefix(buf) {
    const at = buf.lastIndexOf(0x1b);
    const n = buf.length - at;
    return at >= 0 && n < this.prefix.length && buf.subarray(at).equals(this.prefix.subarray(0, n)) ? n : 0;
  }

  output(bytes) {
    if (bytes.length && !this.inSnapshot) this.on.output(bytes);
  }
}

// on: {output(bytes), message(msg), close()}
async function openStream(ctl, target, on) {
  const { ticket } = await ctl.call('data.connect', { ...target, data_ref_id: 'terminal', subprotocol: DATA });
  const ws = openSocket(await ctl.connectSocket(), '/api/data', DATA);
  let splitter = null;
  ws.on('open', () => ws.send(Buffer.concat([Buffer.from([1]), Buffer.from(ticket, 'base64url')])));
  ws.on('message', (data) => {
    try {
      if (splitter) return splitter.push(data);
      if (data[0] !== DATA_ACCEPTED) return ws.terminate();
      splitter = new StreamSplitter(data.readBigUInt64LE(NONCE_AT), on);
    } catch {
      ws.terminate();
    }
  });
  ws.on('error', () => {});
  ws.on('close', () => on.close());
  return ws;
}

module.exports = { RexControl, StreamSplitter, openStream };
