'use strict';

// Blocks of Rex that draw in a terminal, such as its file browser, each in a session of its own. A block that one
// of them opens lands in the same session. They have their own connection, so nothing that goes wrong here reaches
// the terminals of the agents.

const { RexProc, delay, RECONNECT_GAP_MS } = require('./proc');

// From this revision on, Rex says which blocks draw in a terminal.
const API_REVISION = 77;
const RECONNECT_MS = 4000;
const SWEEP_MS = 15000;
const BLOCK_ID = 'block:';
const OPENED = ':opened';
const WINDOW = ':window';
const TERMINAL = 'terminal';
// A command, or an open port: not for a request that needs no token.
const REFUSED = new Set(['com.superlogical.terminal', 'com.superlogical.tunnel']);
// Rex sends a longer copy without its text.
const MAX_COPY = 4 * 1024 * 1024;
const FOLDER_OPTIONS = ['working_dir', 'cwd'];
const GONE_CODES = new Set(['session_not_found', 'not_found', 'block_not_found']);

const creatorOf = (flavor) => flavor.slice(0, flavor.lastIndexOf('.'));
const drawsInTerminal = (b) => Array.isArray(b?.ui) && b.ui.includes(TERMINAL);
const uuidOf = (blockId) => blockId.slice(BLOCK_ID.length);
const labelledIn = (blocks, label) => blocks.filter((b) => b.label === label).map((b) => b.block_id);
// Rex names a block after its flavor when the one that opened it gave it no name.
const nameOf = ({ label, flavor }) => (label && label !== flavor.slice(flavor.lastIndexOf('.') + 1) ? label : null);
const clientIdOf = (name) => name.replace(/^client:/, '');
const ignoreGone = (e) => {
  if (!GONE_CODES.has(e.code)) throw e;
};

// Shows only what it is given to open, and there is no form to name that.
const needsInput = ({ open, options_schema: schema }) => !!schema?.required?.length || (!!open && !!schema?.properties?.path);
const canOpen = (f) => !REFUSED.has(creatorOf(f.flavor)) && !needsInput(f);

class BlockProc extends RexProc {
  constructor(server, target, { flavor, host }, { id, parent }) {
    super(server, target, undefined);
    this.otherHost = host;
    this.id = id;
    this.parent = parent;
    this.creator = creatorOf(flavor);
  }

  call(method, args = {}) {
    return this.server.ctl.call(`${this.creator}.${method}`, { ...this.target, args }, { keepOpen: true });
  }

  reopenLost() {
    return this.server.reopen(this);
  }

  async reopen() {
    const blocks = await this.server.blocksOf(this.target.session_id);
    if (this.exited) return;
    if (!blocks.some((b) => b.block_id === this.target.block_id)) return this.exit({ gone: true });
    await this.open();
  }

  async end() {
    await this.server.end({ id: this.id, parent: this.parent });
  }
}

class RexBlocks {
  /**
   * @param {object} rex  the server of the agents' terminals, which finds and starts Rex
   * @param {() => Promise<string[]|null>} known  the ids that a pane has, null when nobody can tell
   * @param {(event: object) => void} emit
   */
  constructor(rex, known, emit) {
    Object.assign(this, { rex, known, emit });
    this.label = `${rex.label}block:`;
    this.procs = new Set();
    this.tracks = new Map();
    this.lastCopy = new Map();
    // Rex names an owner after its connection, and a block keeps the name of one that is gone.
    this.clientIds = new Set();
    // Opened in this run: their panes can be newer than the answer of known().
    this.fresh = new Set();
    this.wanted = true;
    this.sweepMs = SWEEP_MS;
    this.ctl = null;
    this.logged = new Set();
  }

  log(line) {
    if (this.logged.has(line)) return;
    this.logged.add(line);
    this.rex.log(line);
  }

  connect(start) {
    if (this.ctl?.open) return Promise.resolve(true);
    this.connecting ||= this.openControl(start).finally(() => { this.connecting = null; });
    return this.connecting;
  }

  async openControl(start) {
    if (start) await this.rex.prepare();
    else if (!(await this.rex.connect(false))) return false;
    const ctl = await this.rex.openAt(this.rex.address, API_REVISION);
    if (!ctl) return false;
    if (this.closed) {
      ctl.close();
      return false;
    }
    this.ctl = ctl;
    ctl.on('event', (e) => this.onEvent(e));
    ctl.on('close', () => this.recover());
    await Promise.all([...this.tracks.values()].map((track) => this.trackAgain(track)));
    this.sweep();
    return true;
  }

  async sessions() {
    return (await this.ctl.call('session.list')).sessions?.filter((s) => s.label?.startsWith(this.label)) ?? [];
  }

  // Only an attached connection may ask for the blocks, and it gets the session's events from then on.
  async blocksOf(session_id) {
    const { client_id } = await this.ctl.call('session.attach', { session_id });
    if (client_id) this.clientIds.add(clientIdOf(client_id));
    return (await this.ctl.call('session.list_blocks', { session_id })).blocks ?? [];
  }

  async allTypes() {
    const { creators } = await this.ctl.call('block_creator.list');
    const types = (creators ?? []).flatMap((c) => c.flavors ?? []).filter((f) => typeof f.flavor === 'string' && drawsInTerminal(f));
    this.titles = new Map(types.map((f) => [f.flavor, f.title || f.name || f.flavor]));
    return types;
  }

  async types() {
    if (!(await this.connect(false))) throw new Error('Rex does not run');
    return (await this.allTypes())
      .filter(canOpen)
      .map((f) => ({ type: f.flavor, title: this.titles.get(f.flavor) }));
  }

  // Null for a block that another one opened and that is gone. Any other block starts when there is none.
  async open({ id, type, parent, cwd, cols, rows }) {
    this.wanted = true;
    this.fresh.add(id);
    if (!(await this.connect(true)) && !(await this.connect(true))) throw new Error('no Rex server runs');
    if (!this.titles) await this.allTypes();
    const found = await this.find(parent ?? id, parent ? id : null);
    if (!found && parent) {
      this.fresh.delete(id);
      return null;
    }
    const { target, block } = found ?? (await this.create(id, type, cwd));
    const proc = new BlockProc(this, target, block, { id, parent });
    this.procs.add(proc);
    try {
      await this.own(target);
      await proc.call('resize', { columns: cols, rows });
      await proc.open();
    } catch (e) {
      this.procs.delete(proc);
      proc.stream?.terminate();
      throw e;
    }
    // Its tab closed meanwhile, before there was a block to end.
    if (!this.fresh.has(id)) {
      await this.end({ id, parent });
      return null;
    }
    return proc;
  }

  async find(mainId, openedId) {
    const label = this.label + mainId;
    for (const s of (await this.sessions()).filter((x) => x.label === label)) {
      const blocks = await this.blocksOf(s.session_id);
      const main = blocks.find((b) => b.label === label);
      if (main || openedId) this.track(s.session_id, mainId, main?.block_id, blocks);
      const block = openedId ? blocks.find((b) => b.block_id === BLOCK_ID + openedId) : main;
      if (block) return { target: { session_id: s.session_id, block_id: block.block_id }, block };
      if (!main) await this.endMain(s);
    }
    return null;
  }

  async create(id, type, cwd) {
    const known = (await this.allTypes()).find((f) => f.flavor === type && canOpen(f));
    if (!known) throw new Error(`Rex has no block "${type}"`);
    const folder = cwd && FOLDER_OPTIONS.find((name) => known.options_schema?.properties?.[name]);
    const label = this.label + id;
    const options = folder ? { [folder]: cwd } : {};
    const made = await this.ctl.call('session.create', { label, initial_windows: [{ layout: { block: { flavor: type, label, options } } }] });
    const target = { session_id: made.session_id, block_id: made.initial_windows[0].block_ids[0] };
    const blocks = await this.blocksOf(target.session_id);
    this.track(target.session_id, id, target.block_id, blocks);
    return { target, block: blocks.find((b) => b.block_id === target.block_id) ?? { flavor: type } };
  }

  track(session_id, id, main, blocks) {
    if (this.tracks.has(session_id)) return;
    const label = this.label + id;
    const windows = new Set(labelledIn(blocks, label + WINDOW));
    const opened = new Set([...labelledIn(blocks, label + OPENED), ...windows]);
    const track = { session_id, id, main, opened, windows, created: new Map() };
    this.tracks.set(session_id, track);
    // Opened while no board was there.
    for (const b of blocks) {
      if (b.block_id !== main && this.canTake(b) && !opened.has(b.block_id) && this.titles?.has(b.flavor)) track.created.set(b.block_id, b);
    }
    this.settle(track);
  }

  // No event came while there was no connection.
  async trackAgain({ session_id, id }) {
    try {
      const blocks = await this.blocksOf(session_id);
      this.tracks.delete(session_id);
      this.track(session_id, id, labelledIn(blocks, this.label + id)[0], blocks);
    } catch (e) {
      if (GONE_CODES.has(e.code)) this.tracks.delete(session_id);
      else this.log(`Rex: blocks not checked after a lost connection: ${e.message}`);
    }
  }

  own({ session_id, block_id }) {
    return this.ctl.call('session.own_block', { session_id, block_ids: [block_id], mode: 'take' });
  }

  onEvent({ type, payload }) {
    const track = type === 'session_event' && this.tracks.get(payload?.session_id);
    if (!track) return;
    const e = payload.event?.payload;
    const change = {
      block_created: () => { if (drawsInTerminal(e)) track.created.set(e.block_id, e); },
      block_owner_changed: () => {
        const made = track.created.get(e.block_id);
        if (made) made.owner = e.owner;
      },
      // The last event of each change, so a new block that has an owner has it by now.
      session_view_changed: () => this.settle(track),
      block_closed: () => this.blockClosed(track, e.block_id),
      block_event: () => this.blockEvent(track, e),
    }[payload.event?.type];
    change?.();
  }

  blockEvent(track, { block_id, creator_name, name, payload }) {
    const opened = track.opened.has(block_id);
    if (!payload || (!opened && block_id !== track.main)) return;
    const id = opened ? uuidOf(block_id) : track.id;
    const relay = {
      // The programs in a shell change its title all the time.
      title_changed: () => opened && !REFUSED.has(creator_name) && this.emit({ t: 'title', id, title: payload.title }),
      clipboard_written: () => this.copied(track, block_id, id, creator_name, payload),
      desktop_notification: () => this.emit({ t: 'notify', id, title: payload.title, body: payload.body }),
      progress_report: () => this.emit({ t: 'progress', id, state: payload.state, progress: payload.progress }),
    }[name];
    relay?.();
  }

  async copied({ session_id }, block_id, id, creator, { text, id: copy, bytes }) {
    const turn = (this.lastCopy.get(block_id) ?? 0) + 1;
    this.lastCopy.set(block_id, turn);
    const isLast = () => this.lastCopy.get(block_id) === turn;
    let all = text ?? '';
    try {
      if (!all && bytes > MAX_COPY) throw new Error(`a copy of ${bytes} bytes is too long`);
      for (let offset = 0; !text && offset < bytes; offset = Buffer.byteLength(all)) {
        const { data } = await this.ctl.call(`${creator}.clipboard_read`, { session_id, block_id, args: { id: copy, offset, max_bytes: MAX_COPY } });
        if (!data) throw new Error('a copy has no text');
        all += data;
      }
    } catch (e) {
      this.log(`Rex: text not copied: ${e.message}`);
      if (isLast()) this.emit({ t: 'copy', id });
      return;
    }
    if (all && isLast()) this.emit({ t: 'copy', id, text: all });
  }

  isMine(owner) {
    return !!owner && this.clientIds.has(clientIdOf(owner));
  }

  canTake({ owner }) {
    return !owner || this.isMine(owner);
  }

  // Rex gives a new block to the client whose key or click opened it, and one that a program opened to nobody. One
  // that the user adds in a Rex app has another owner.
  settle(track) {
    const made = [...track.created.values()].filter((b) => this.canTake(b));
    track.created.clear();
    for (const b of made) track.opened.add(b.block_id);
    for (const b of made) {
      this.show(track, b).catch((e) => {
        this.log(`Rex: no tab for a new block yet: ${e.message}`);
        this.fresh.delete(uuidOf(b.block_id));
        // The next change in the session tries again.
        if (track.opened.delete(b.block_id)) track.created.set(b.block_id, b);
      });
    }
  }

  async show(track, block) {
    const { session_id } = track;
    const { block_id, flavor, owner } = block;
    const id = uuidOf(block_id);
    this.fresh.add(id);
    if (!owner) {
      const { blocks } = await this.ctl.call('session.own_block', { session_id, block_ids: [block_id], mode: 'request' });
      if (!this.isMine(blocks?.find((b) => b.block_id === block_id)?.owner)) {
        track.opened.delete(block_id);
        this.fresh.delete(id);
        return;
      }
    }
    const { windows, active_window_id } = await this.ctl.call('session.view', { session_id }).catch((e) => {
      if (!this.ctl.open) throw e;
      return {};
    });
    const window = windows?.find((w) => w.layers?.some((l) => l.blocks?.some((b) => b.block_id === block_id)));
    const near = window?.layers.flatMap((l) => l.blocks ?? []).map((b) => b.block_id)
      .filter((other) => other !== block_id && (other === track.main || track.opened.has(other)));
    const beside = near?.includes(window.focused_block_id) ? window.focused_block_id : near?.at(-1);
    if (!track.opened.has(block_id)) return;
    if (!beside) track.windows.add(block_id);
    const label = this.label + track.id + (beside ? OPENED : WINDOW);
    this.ctl.call('session.set_block_label', { session_id, block_id, label }).catch((e) => this.log(`Rex: block not labelled: ${e.message}`));
    this.emit({
      t: 'opened', id, parent: track.id, type: flavor, title: nameOf(block) ?? this.titles?.get(flavor),
      ...(beside && { beside: beside === track.main ? track.id : uuidOf(beside) }),
      focus: !!owner || (window?.focused_block_id === block_id && active_window_id === window.window_id),
    });
  }

  blockClosed(track, block_id) {
    track.created.delete(block_id);
    track.windows.delete(block_id);
    if (block_id === track.main) {
      this.dropBeside(track);
      track.main = undefined;
      this.emit({ t: 'closed', id: track.id });
      this.endMain({ session_id: track.session_id, label: this.label + track.id })
        .then(() => this.tellEmpty())
        .catch(() => this.sweepLater());
    } else if (track.opened.delete(block_id)) {
      this.forget(uuidOf(block_id));
      this.emit({ t: 'closed', id: uuidOf(block_id) });
    }
  }

  // Their panes go with the one of the main block, so a sweep closes what a failed call leaves.
  dropBeside({ opened, windows }) {
    for (const block_id of opened) if (!windows.has(block_id)) this.fresh.delete(uuidOf(block_id));
  }

  forget(id) {
    this.fresh.delete(id);
    for (const proc of [...this.procs]) if (proc.id === id) proc.exit({});
  }

  // Closes our blocks that `keep` does not want. The user can add blocks of their own to the session in a Rex app:
  // then it stays, without ours.
  async endUnless({ session_id, label }, keep = () => false) {
    const main = label.slice(this.label.length);
    const track = this.tracks.get(session_id);
    try {
      const blocks = await this.blocksOf(session_id);
      const opened = new Set([...(track?.opened ?? []), ...labelledIn(blocks, label + OPENED), ...labelledIn(blocks, label + WINDOW)]);
      const goes = (b) => (b.label === label ? !keep(main) : opened.has(b.block_id) && !keep(uuidOf(b.block_id)));
      const ours = blocks.filter(goes);
      const gone = [...opened].filter((block_id) => !keep(uuidOf(block_id)));
      // Before the calls, so the events of these ends are not taken for blocks that ended by themselves.
      for (const block_id of gone) {
        track?.opened.delete(block_id);
        track?.windows.delete(block_id);
      }
      if (track && !keep(main)) track.main = undefined;
      if (!track?.main && !track?.opened.size) this.tracks.delete(session_id);
      if (ours.length === blocks.length) await this.ctl.call('session.destroy', { session_id });
      else await Promise.all(ours.map((b) => this.closeBlock({ session_id, block_id: b.block_id })));
      for (const id of gone.map(uuidOf)) {
        this.forget(id);
        this.emit({ t: 'closed', id });
      }
    } catch (e) {
      ignoreGone(e);
      this.tracks.delete(session_id);
    }
    if (!keep(main)) this.forget(main);
  }

  // A block in a window of its own, such as a conversation, goes on without the one that opened it.
  async endMain(s) {
    const label = s.label + WINDOW;
    const windows = labelledIn(await this.blocksOf(s.session_id).catch((e) => ignoreGone(e) ?? []), label);
    const stay = new Set([...windows, ...(this.tracks.get(s.session_id)?.windows ?? [])].map(uuidOf));
    await this.endUnless(s, (id) => stay.has(id));
  }

  closeBlock({ session_id, block_id }) {
    return this.ctl.call('block.close', { session_id, block_id }).catch(ignoreGone);
  }

  // Its pane is gone.
  async end({ id, parent }) {
    this.fresh.delete(id);
    if (!parent) for (const track of this.tracks.values()) if (track.id === id) this.dropBeside(track);
    try {
      if (!(await this.connect(false))) throw new Error('Rex does not run');
      const label = this.label + (parent ?? id);
      const block_id = BLOCK_ID + id;
      for (const s of (await this.sessions()).filter((x) => x.label === label)) {
        if (!parent) await this.endMain(s);
        else if ((await this.blocksOf(s.session_id)).some((b) => b.block_id === block_id)) {
          this.tracks.get(s.session_id)?.opened.delete(block_id);
          await this.closeBlock({ session_id: s.session_id, block_id });
        }
      }
      await this.tellEmpty();
    } catch (e) {
      this.log(`Rex: a block is not closed yet: ${e.message}`);
      this.sweepLater();
    }
    this.forget(id);
  }

  // The panes stay, and open their blocks again when they can.
  async endAll() {
    this.wanted = false;
    this.fresh.clear();
    if (!(await this.connect(false))) {
      this.sweepLater();
      return;
    }
    await Promise.all((await this.sessions()).map((s) => this.endUnless(s)));
    await this.tellEmpty();
  }

  async tellEmpty() {
    // A block can open while the answer is on its way.
    if (!this.fresh.size && !(await this.sessions()).length && !this.fresh.size) this.emit({ t: 'empty' });
  }

  // Rex brings its blocks back after a restart of its own, also those of a tab that was closed meanwhile.
  sweep() {
    this.sweeping ||= this.sweepNow()
      .catch((e) => {
        this.log(`Rex: blocks not checked yet: ${e.message}`);
        this.sweepLater();
      })
      .finally(() => { this.sweeping = null; });
    return this.sweeping;
  }

  async sweepNow() {
    const panes = this.wanted ? await this.known() : [];
    if (!panes) return;
    const isKnown = (id) => panes.includes(id) || this.fresh.has(id);
    await Promise.all((await this.sessions()).map((s) => this.endUnless(s, isKnown)));
    await this.tellEmpty();
  }

  sweepLater() {
    // Without an address, the next connection of the agents' terminals sweeps.
    if (this.sweepTimer || this.closed || !this.rex.address) return;
    this.sweepTimer = setTimeout(async () => {
      this.sweepTimer = null;
      if (await this.reach()) this.sweep();
      else this.sweepLater();
    }, this.sweepMs);
    this.sweepTimer.unref();
  }

  sweepSoon() {
    this.connect(false).then((up) => up && this.sweep()).catch(() => {});
  }

  // Tries the address alone: asking for the server's state starts a program.
  async reach() {
    if (this.ctl?.open) return true;
    try {
      const probe = this.rex.address && (await this.rex.openAt(this.rex.address));
      probe?.close();
      return !!probe && (await this.connect(false));
    } catch {
      return false;
    }
  }

  async recover() {
    if (this.closed || this.recovering || !this.procs.size) return;
    this.recovering = true;
    const until = Date.now() + RECONNECT_MS;
    let up = false;
    while (!up && !this.closed && Date.now() < until) {
      await delay(RECONNECT_GAP_MS);
      up = await this.connect(false).catch(() => false);
    }
    await Promise.all([...this.procs].map((proc) => (up ? this.reopen(proc) : proc.exit({ gone: true }))));
    this.recovering = false;
    if (!this.ctl?.open) this.recover();
  }

  async reopen(proc) {
    try {
      await proc.reopen();
    } catch (e) {
      if (!this.ctl?.open) return;
      this.log(`Rex: a block is lost: ${e.message}`);
      proc.exit({ lost: true });
    }
  }

  close() {
    this.closed = true;
    clearTimeout(this.sweepTimer);
    this.ctl?.close();
  }
}

module.exports = { RexBlocks };
