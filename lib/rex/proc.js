'use strict';

const { StringDecoder } = require('node:string_decoder');
const { openStream } = require('./client');

const SNAPSHOT_MS = 2000;
const RECONNECT_GAP_MS = 400;
const WRITE_CHARS = 60000;
const FORMAT_BYTES = 983040;
const FORMAT_TRIES = 15;
const FORMAT = {
  format: 'vt', max_bytes: FORMAT_BYTES, extra_cursor: true, extra_modes: true, extra_style: true, extra_charsets: true,
  extra_hyperlink: true, extra_keyboard: true, extra_scrolling_region: true, extra_tabstops: true,
};
const LEAVE_SCREEN_AND_RESET = '\x1b[?1049l\x1bc';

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
    await this.reopenLost();
  }

  async reopenLost() {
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

module.exports = { RexProc, delay, RECONNECT_GAP_MS };
