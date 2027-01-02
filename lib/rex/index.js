'use strict';

// Runs terminals in a Rex server (superlogical.com), which goes on when the hub stops.
// lib/terminal-backends.js describes the interface. Another server than the user's normal one is
// given as a pipe or socket address, or a folder for a server of its own, which is started there when needed.

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { RexControl } = require('./client');
const { RexBlocks } = require('./blocks');
const { RexProc, delay, RECONNECT_GAP_MS } = require('./proc');
const { transport } = require('./transport');
const { isPidAlive } = require('../live-sessions');
const { version } = require('../../package.json');

const FLAVOR = 'com.superlogical.terminal.shell';
const EXE_MS = 2500;
// The first start after a logon is slow.
const START_MS = 13000;
const RECONNECT_MS = 4000;
const GONE_MS = 2000;
const GONE_CODES = new Set(['session_not_found', 'not_found']);

class RexServer {
  constructor({ key, strip, which, log, isKnown, server, knownBlocks, onBlock, onStarting }, env = process.env, io = transport()) {
    Object.assign(this, { strip, which, log, isKnown, onStarting, env, io });
    this.label = `cck:${key}:`;
    this.fixed = io.isAddress(server || '');
    this.folder = server && !this.fixed ? server : null;
    this.address = this.fixed ? io.toAddress(server) : null;
    this.procs = new Set();
    this.ctl = null;
    this.connecting = null;
    this.blocks = new RexBlocks(this, knownBlocks, onBlock);
  }

  blockTypes() {
    return this.blocks.types();
  }

  openBlock(want) {
    return this.blocks.open(want);
  }

  endBlock(ref) {
    return this.blocks.end(ref);
  }

  endBlocks() {
    return this.blocks.endAll();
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
  async openAt(address, revision) {
    const ctl = new RexControl(() => this.io.connect(address), version, revision);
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
  async findServer(start) {
    const address = await this.askServer('status', EXE_MS);
    if (address || !start) return address;
    this.onStarting?.();
    return this.askServer('start', START_MS);
  }

  askServer(verb, timeout) {
    const exe = this.findExe();
    if (this.folder) fs.mkdirSync(this.folder, { recursive: true });
    const args = ['server', verb, '--json', '--timeout', `${timeout}ms`, ...(verb === 'start' && this.folder ? ['--state-dir', path.join(this.folder, 'state')] : [])];
    return new Promise((resolve, reject) => {
      execFile(exe, args, { env: this.serverEnv(), timeout, windowsHide: true }, (err, stdout, stderr) => {
        if (err && verb === 'status' && /not running/.test(stderr)) return resolve(null);
        try {
          resolve(this.io.toAddress(JSON.parse(stdout).endpoint));
        } catch {
          reject(new Error(`rex server ${verb} failed${err?.killed ? ': no answer' : `: ${stderr.trim().split('\n')[0] || 'bad answer'}`}`));
        }
      });
    });
  }

  async sessions() {
    const { sessions } = await this.ctl.call('session.list');
    return (sessions || []).filter((s) => typeof s?.session_id === 'string');
  }

  async blocksOf(session_id) {
    await this.ctl.call('session.attach', { session_id });
    const { blocks } = await this.ctl.call('session.list_blocks', { session_id });
    return blocks || [];
  }

  // A Rex that restarted brings back our sessions as empty shells, and a create that answered too late
  // leaves one: nothing else would close them.
  async closeStrays() {
    const ours = (await this.sessions()).filter((s) => s.label?.startsWith(this.label));
    if (ours.some((s) => s.label.startsWith(this.blocks.label))) this.blocks.sweepSoon();
    const strays = ours.filter((s) => !s.label.startsWith(this.blocks.label) && !this.isKnown(s.label.slice(this.label.length)));
    await Promise.all(strays.map(async (s) => {
      const block = (await this.blocksOf(s.session_id)).find((b) => b.label === s.label);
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
      const blocks = await this.blocksOf(session_id);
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
    const block = (await this.blocksOf(session.session_id)).find((b) => (ref ? b.block_id === ref.block_id : b.label === label));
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
    this.blocks.close();
    this.ctl?.close();
  }
}

module.exports = { label: 'Rex', create: (o, env, io) => new RexServer(o, env, io) };
