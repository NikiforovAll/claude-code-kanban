'use strict';

// Runs terminals in a Rex server (superlogical.com), which goes on when the hub stops.
// lib/terminal-backends.js describes the interface. Another server than the user's normal one is
// given as a pipe or socket address, or a folder for a server of its own, which is started there when needed.

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { RexControl, openStream } = require('./client');
const { transport } = require('./transport');
const { isPidAlive } = require('../live-sessions');
const { version } = require('../../package.json');

const FLAVOR = 'com.superlogical.terminal.shell';
const EXE_MS = 2500;
const SNAPSHOT_MS = 2000;
const RECONNECT_MS = 4000;
const RECONNECT_GAP_MS = 400;
const GONE_MS = 2000;
const WRITE_CHARS = 60000;
const FORMAT_BYTES = 983040;
const FORMAT_TRIES = 15;
const FORMAT = {
  format: 'vt', max_bytes: FORMAT_BYTES, extra_cursor: true, extra_modes: true, extra_style: true, extra_charsets: true,
  extra_hyperlink: true, extra_keyboard: true, extra_scrolling_region: true, extra_tabstops: true,
};
const LEAVE_SCREEN_AND_RESET = '\x1b[?1049l\x1bc';
const GONE_CODES = new Set(['session_not_found', 'not_found']);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hex = (color) => (/^#[0-9a-f]{6}$/i.test(color || '') ? color : undefined);

class RexProc {
  constructor(server, ref, pid) {
    Object.assign(this, { server, ref, pid, cols: 80, rows: 24, answersQueries: true });
    this.target = { session_id: ref.session_id, block_id: ref.block_id };
    this.dataListeners = [];
    this.exitListeners = [];
    this.early = [];
    this.typed = '';
    this.paused = false;
    this.exited = null;
  }

  onData(fn) {
    this.dataListeners.push(fn);
    for (const text of this.early.splice(0)) fn(text);
  }

  onExit(fn) {
    this.exitListeners.push(fn);
    if (this.exited) setImmediate(fn, this.exited);
  }

  emitText(text) {
    if (!text || this.exited) return;
    if (!this.dataListeners.length) this.early.push(text);
    for (const fn of this.dataListeners) fn(text);
  }

  exit(event) {
    if (this.exited) return;
    this.exited = { exitCode: 0, ...event };
    this.server.procs.delete(this);
    this.stream?.terminate();
    for (const fn of this.exitListeners) fn(this.exited);
  }

  // The stream starts with the output from now on, so the screen before it comes from `format`. Output during
  // the format call may or may not be in its result: it is asked again until none came.
  async open() {
    let held = [];
    let live = false;
    let ready;
    const first = new Promise((resolve, reject) => {
      ready = resolve;
      setTimeout(() => reject(new Error('Rex sent no screen')), SNAPSHOT_MS).unref();
    });
    // It can fail before the await below, and an unhandled rejection ends the terminal host.
    first.catch(() => {});
    this.decoder = new StringDecoder('utf8');
    const stream = await openStream(this.server.ctl, this.target, {
      message: (m) => {
        if (m.type === 'resize') {
          this.cols = m.cols;
          this.rows = m.rows;
          ready();
        } else if (m.type === 'child_exited') this.programExited(m.exit_code);
      },
      output: (bytes) => {
        if (live) this.emitText(this.decoder.write(bytes));
        else held.push(bytes);
      },
      close: () => { if (this.stream === stream) this.streamLost(stream); },
    });
    this.stream?.terminate();
    this.stream = stream;
    await first;
    let text = '';
    for (let i = 0; i < FORMAT_TRIES; i++) {
      held = [];
      text = await this.format();
      await delay(5);
      if (!held.length) break;
    }
    this.emitText(LEAVE_SCREEN_AND_RESET + text);
    this.emitText(this.decoder.write(Buffer.concat(held)));
    live = true;
    if (this.paused) stream.pause();
  }

  async format() {
    const r = await this.call('format', FORMAT);
    let text = r.content || '';
    while (r.id && Buffer.byteLength(text) < r.total) {
      const part = await this.call('blob_read', { id: r.id, offset: Buffer.byteLength(text), max_bytes: FORMAT_BYTES });
      if (!part.data) break;
      text += part.data;
    }
    return text;
  }

  call(method, args) {
    return this.server.ctl.term(this.target, method, args);
  }

  // A lost control connection takes the streams with it, and its own close handler opens them again.
  async streamLost(lost) {
    do await delay(RECONNECT_GAP_MS); while (this.server.recovering);
    if (this.exited || this.stream !== lost || !this.server.ctl?.open) return;
    await this.reopen().catch(() => this.server.ctl?.ws.terminate());
  }

  async reopen() {
    const pid = await this.server.pidOf(this.target);
    if (this.exited) return;
    if (pid !== this.pid) {
      await this.server.closeOther(this.target).catch(() => {});
      return this.exit({ gone: true });
    }
    await this.open();
  }

  programExited(exitCode) {
    this.server.closeBlock(this.target).catch(() => {});
    this.exit({ exitCode });
  }

  // Calls for one block may run in parallel on the server, so a write waits for the one before it.
  async write(text) {
    this.typed += text;
    if (this.writing) return;
    this.writing = true;
    while (this.typed && !this.exited) {
      let n = Math.min(WRITE_CHARS, this.typed.length);
      if (n < this.typed.length && /[\uD800-\uDBFF]/.test(this.typed[n - 1])) n--;
      const data = this.typed.slice(0, n);
      this.typed = this.typed.slice(n);
      await this.call('write', { data }).catch((e) => this.server.log(`Rex: input lost: ${e.message}`));
    }
    this.writing = false;
  }

  // Takes the size over from a Rex app that shows the same terminal, as the last window used.
  async resize(columns, rows) {
    this.size = { columns, rows };
    if (this.resizing) return;
    this.resizing = true;
    while (this.size && !this.exited) {
      const size = this.size;
      this.size = null;
      await this.server.own(this.target).then(() => this.call('resize', size)).catch(() => {});
    }
    this.resizing = false;
  }

  setTheme({ foreground, background, cursor } = {}) {
    this.call('set_theme', { foreground: hex(foreground), background: hex(background), cursor: hex(cursor) }).catch(() => {});
  }

  pause() {
    this.paused = true;
    this.stream?.pause();
  }

  resume() {
    this.paused = false;
    this.stream?.resume();
  }

  detach() {
    this.exitListeners = [];
    this.exit({});
  }

  async end() {
    await this.server.closeBlock(this.target);
    this.exit({});
  }

  kill() {
    this.end().catch(() => this.exit({ lost: true }));
  }
}

class RexServer {
  constructor({ key, strip, which, log, isKnown, server }, env = process.env, io = transport()) {
    Object.assign(this, { strip, which, log, isKnown, env, io });
    this.label = `cck:${key}:`;
    this.fixed = io.isAddress(server || '');
    this.folder = server && !this.fixed ? server : null;
    this.address = this.fixed ? io.toAddress(server) : null;
    this.procs = new Set();
    this.ctl = null;
    this.connecting = null;
  }

  // The first call can join an attempt that may not start a server.
  async prepare() {
    if (!(await this.connect(true)) && !(await this.connect(true))) throw new Error('no Rex server runs');
  }

  connect(start) {
    if (this.ctl?.open) return Promise.resolve(true);
    this.connecting ||= this.openControl(start).finally(() => { this.connecting = null; });
    return this.connecting;
  }

  // False when no server runs and none may be started.
  async openControl(start) {
    if (this.folder && !path.isAbsolute(this.folder)) throw new Error(`"${this.folder}" is neither a server address nor a full folder path`);
    this.io.load(this.env);
    let ctl = this.address && (await this.openAt(this.address));
    if (!ctl && !this.fixed) {
      this.address = await this.findServer(start);
      ctl = this.address && (await this.openAt(this.address));
    }
    if (!ctl) {
      if (!start) return false;
      throw new Error(`no Rex server runs at ${this.address}: start it first`);
    }
    if (this.closed) return ctl.close();
    this.ctl = ctl;
    ctl.on('close', () => this.recover());
    await this.closeStrays();
    return true;
  }

  // Null when no server listens there.
  async openAt(address) {
    const ctl = new RexControl(() => this.io.connect(address), version);
    try {
      await ctl.connect();
      return ctl;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      return null;
    }
  }

  findExe() {
    const exe = this.which('rex');
    if (!exe) throw new Error('rex is not on PATH. If you installed Rex after the hub started, start the hub again from a new terminal');
    return exe;
  }

  serverEnv() {
    const env = {};
    for (const [name, value] of Object.entries(this.env)) {
      if (!this.strip.includes(name) && !/^(CLAUDE_HUB|CCK_|HUB_|REX_(?!(CONFIG|STATE_DIR|RUNTIME_DIR)$))/.test(name)) env[name] = value;
    }
    return { ...env, ...(this.folder && { REX_RUNTIME_DIR: this.folder }), REX_AUTOSTART: '0' };
  }

  // The address of the running server, or of one started now. Null when none runs and start is off.
  findServer(start) {
    const exe = this.findExe();
    if (this.folder) fs.mkdirSync(this.folder, { recursive: true });
    const args = start ? ['server', 'start', '--json', ...(this.folder ? ['--state-dir', path.join(this.folder, 'state')] : [])] : ['server', 'status', '--json'];
    return new Promise((resolve, reject) => {
      execFile(exe, args, { env: this.serverEnv(), timeout: EXE_MS, windowsHide: true }, (err, stdout, stderr) => {
        if (err && !start && /not running/.test(stderr)) return resolve(null);
        try {
          resolve(this.io.toAddress(JSON.parse(stdout).endpoint));
        } catch {
          reject(new Error(`rex server ${args[1]} failed${err?.killed ? ': no answer' : `: ${stderr.trim().split('\n')[0] || 'bad answer'}`}`));
        }
      });
    });
  }

  async sessions() {
    const { sessions } = await this.ctl.call('session.list');
    return (sessions || []).filter((s) => typeof s?.session_id === 'string');
  }

  async blocks(session_id) {
    await this.ctl.call('session.attach', { session_id });
    const { blocks } = await this.ctl.call('session.list_blocks', { session_id });
    return blocks || [];
  }

  // A Rex that restarted brings back our sessions as empty shells, and a create that answered too late
  // leaves one: nothing else would close them.
  async closeStrays() {
    const strays = (await this.sessions()).filter((s) => s.label?.startsWith(this.label) && !this.isKnown(s.label.slice(this.label.length)));
    await Promise.all(strays.map(async (s) => {
      const block = (await this.blocks(s.session_id)).find((b) => b.label === s.label);
      if (block) await this.closeOther({ session_id: s.session_id, block_id: block.block_id });
    }));
  }

  // Closes a block that runs something else than what we started in it. Rex's Program Resume starts claude there
  // again after a Rex restart, and our own resume of that session must not run beside it.
  async closeOther(target) {
    const { child, foreground, ancestors } = await this.ctl.term(target, 'process').catch(() => ({}));
    await this.closeBlock(target);
    const pids = [child, foreground, ...(ancestors || [])].map((p) => p?.pid).filter(Boolean);
    const until = Date.now() + GONE_MS;
    while (pids.some(isPidAlive) && Date.now() < until) await delay(50);
  }

  // The user can add blocks of their own to the session in a Rex app; they stay.
  async closeBlock({ session_id, block_id }) {
    try {
      const blocks = await this.blocks(session_id);
      if (!blocks.some((b) => b.block_id === block_id)) return;
      if (blocks.length === 1) await this.ctl.call('session.destroy', { session_id });
      else await this.ctl.call('block.close', { session_id, block_id });
    } catch (e) {
      if (!GONE_CODES.has(e.code)) throw e;
    }
  }

  own({ session_id, block_id }, mode = 'take') {
    return this.ctl.call('session.own_block', { session_id, block_ids: [block_id], mode });
  }

  async pidOf(target) {
    try {
      await this.ctl.call('session.attach', { session_id: target.session_id });
      const { child, last_exit } = await this.ctl.term(target, 'process');
      return last_exit ? null : child?.pid ?? null;
    } catch (e) {
      if (GONE_CODES.has(e.code)) return null;
      throw e;
    }
  }

  async create({ terminalId, file, args, cwd, env, cols, rows }) {
    const label = this.label + terminalId;
    const removed = Object.fromEntries(this.strip.filter((name) => !(name in env)).map((name) => [name, null]));
    const options = { shell: 'none', command: [file, ...args], cwd, env: { ...removed, ...env }, size: { columns: cols, rows } };
    const made = await this.ctl.call('session.create', { label, initial_windows: [{ layout: { block: { flavor: FLAVOR, label, options } } }] });
    const target = { session_id: made.session_id, block_id: made.initial_windows[0].block_ids[0] };
    try {
      const pid = await this.pidOf(target);
      if (!pid) throw new Error(`${path.basename(file)} did not start in Rex`);
      return await this.take({ ...target, address: this.address }, pid);
    } catch (e) {
      await this.closeBlock(target).catch(() => {});
      throw e;
    }
  }

  async take(ref, pid) {
    const proc = new RexProc(this, ref, pid);
    await this.own(proc.target, 'request');
    this.procs.add(proc);
    try {
      await proc.open();
    } catch (e) {
      this.procs.delete(proc);
      proc.stream?.terminate();
      throw e;
    }
    return proc;
  }

  async attach(wanted) {
    const found = new Map();
    if (!(await this.connect(false))) return found;
    const listed = await this.sessions();
    await Promise.all([...wanted].map(async ([terminalId, want]) => {
      try {
        const proc = await this.find(terminalId, want, listed);
        if (proc) found.set(terminalId, proc);
      } catch (e) {
        found.set(terminalId, e);
      }
    }));
    return found;
  }

  async find(terminalId, { ref, pid, ending }, listed) {
    if (ref && ref.address !== this.address) throw new Error(`it runs in another Rex server, ${ref.address}`);
    const label = this.label + terminalId;
    const session = listed.find((s) => (ref ? s.session_id === ref.session_id : s.label === label));
    if (!session) return null;
    const block = (await this.blocks(session.session_id)).find((b) => (ref ? b.block_id === ref.block_id : b.label === label));
    if (!block || (session.label !== label && block.label !== label)) return null;
    const target = { session_id: session.session_id, block_id: block.block_id };
    const running = await this.pidOf(target);
    // Another pid is the shell that Rex starts in place of a program that a restart ended.
    if (ending || !ref || !running || running !== pid) {
      await this.closeOther(target);
      return null;
    }
    return this.take(ref, pid);
  }

  // The connection also ends after a sleep of the PC, with the programs still there.
  async recover() {
    if (this.closed || this.recovering || !this.procs.size) return;
    this.recovering = true;
    const until = Date.now() + RECONNECT_MS;
    let up = false;
    let hung = false;
    while (!up && !this.closed && Date.now() < until) {
      await delay(RECONNECT_GAP_MS);
      try {
        up = await this.connect(false);
        hung = false;
        if (up) await Promise.all([...this.procs].map((proc) => this.reopenOnce(proc)));
      } catch {
        up = false;
        hung = true;
      }
    }
    if (!up && !this.closed) for (const proc of [...this.procs]) proc.exit(hung ? { lost: true } : { gone: true });
    this.recovering = false;
    if (!this.ctl?.open) this.recover();
  }

  // A connection that dropped again says nothing about the program, so the caller tries once more.
  async reopenOnce(proc) {
    try {
      await proc.reopen();
    } catch (e) {
      if (!this.ctl?.open) throw e;
      proc.exit({ lost: true });
    }
  }

  close() {
    this.closed = true;
    this.ctl?.close();
  }
}

module.exports = { label: 'Rex', create: (o, env, io) => new RexServer(o, env, io) };
