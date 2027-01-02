'use strict';

// A terminal backend runs the terminal's program in a server of its own, so the program goes on
// when the board, the hub or the terminal host stops. Backends are experiments: terminal.js knows
// only the keeper below, and a backend that fails, hangs or is deleted leaves node-pty.
//
// key tells the terminals of this board from those of other boards on the same server. isKnown(terminalId)
// is false for a terminal that no board will ask for again: the backend closes it.
// server is the address the user gave for another server than the normal one, or null.
// A backend calls onStarting() when no server runs and it starts one, which gets more time than an answer.
// A module in BACKENDS exports label, its name for the user, and create({key, strip, which, log, isKnown, server, onStarting}), which returns:
//   prepare()                 a promise: ready for create(), or an Error whose message tells the user what to do
//   create(launch)            a promise of a proc; launch: {terminalId, file, args, cwd, env, cols, rows}
//   attach(wanted)            a promise of a Map terminalId -> proc, or an Error to try that one again later.
//                             wanted: a Map terminalId -> {ref, pid, ending}. Leaves out a terminal whose program
//                             is gone or that is ending, and closes what is left of it. Never starts the server.
//   close()
// A backend can also run blocks: programs of its server that draw in a terminal and need no command. The caller's
// pane owns a block, and the backend finds it again by the pane's target, so there is no record of it. Then
// create() also gets knownBlocks(), a promise of the targets of all panes with a block (null: nobody can tell), and
// onBlock(event), and the backend also returns:
//   blockTypes()              a promise of [{type, title}]: the blocks that a user can open
//   openBlock({id, type, parent, cwd, cols, rows})  a promise of a proc, of the running block or of a new one. Null
//                             when the block `id` was opened by the one of `parent`, and is gone
//   endBlock({id, parent})    a promise. An end that fails is tried again until the server answers
//   endBlocks()               a promise: all blocks of this board end, as in a stop
// An event is {t: 'opened', id, parent, type, title, beside, focus}: a block opened another one, in the pane beside the
// block `beside`, or in a tab of its own, which stays when `parent` closes; {t: 'closed', id}: it ended and its pane
// goes; {t: 'title', id, title}; or {t: 'empty'}: none is left. What the program in a block asks for goes only to those
// who see its terminal: {t: 'copy', id, text} (no text: it could not be read), {t: 'notify', id, title, body} and
// {t: 'progress', id, state, progress}: 'set' with a percentage, 'indeterminate', 'pause', 'error' or 'remove'.
// A proc has node-pty's write, resize, pause, resume, kill, pid, onData and onExit, and also:
//   cols, rows, ref           ref is JSON that helps attach() find the terminal again
//   otherHost                 the name of the computer that the program runs on, when it is not this one
//   answersQueries            the backend answers the program's terminal queries, so no viewer may
//   setTheme(theme)           the colors for those answers: {foreground, background, cursor, scheme}
//   detach()                  lets go and leaves the program running
//   end()                     a promise: the program is told to end, or an Error
//   onExit({exitCode, gone, lost})  gone: the server stopped and took the program with it;
//                             lost: the server does not answer and the program may still run
const BACKENDS = {
  rex: () => require('./rex'),
};

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeJsonAtomic } = require('./write-json-atomic');

// The hub reads both files too, in its lib/kept-terminals.js.
const blocksFileOf = (file) => `${file}.blocks`;
const hasWorkToEnd = (file) => fs.existsSync(file) || fs.existsSync(blocksFileOf(file));

const LIMITS = { attach: 3000, prepare: 3000, start: 15000, create: 3000, end: 2000, retry: 15000, slow: 500, coolDown: 60000, blocks: 1500 };

function within(ms, promise, what, late = `${what} did not answer in ${ms / 1000} s`) {
  let timer;
  const timeUp = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(late)), ms);
  });
  return Promise.race([promise, timeUp]).finally(() => clearTimeout(timer));
}

function readRecords(file) {
  try {
    const { terminals } = JSON.parse(fs.readFileSync(file, 'utf8'));
    return new Map(Object.entries(terminals).filter(([, r]) => r && typeof r === 'object' && typeof r.id === 'string'));
  } catch {
    return new Map();
  }
}

/**
 * Keeps the records of the terminals that run in a backend, and holds every backend call to a time limit.
 * @param {object} o
 * @param {string} o.file  the records; absent while no terminal is kept, which the hub reads as "nothing to end"
 * @param {string|null} o.name  the backend for new terminals, null for node-pty
 * @param {boolean} o.stableUrl  the board's address stays the same after a restart
 * @param {string[]} o.strip  env variables of the board that no backend server may inherit
 * @param {string|null} o.server  the server that the user gave, null for the backend's normal one
 * @param {(cmd: string) => string|null} o.which
 * @param {(msg: string) => void} o.log
 * @param {() => void} o.onNotice
 * @param {(terminalId: string, record: object, proc: object) => boolean} o.adopt  takes back a kept terminal; false closes it
 * @param {(terminalId: string, record: object) => void} o.onGone  a kept terminal's program ended while no one looked
 * @param {() => Promise<string[]|null>} [o.knownBlocks]  the targets of the panes that have a block
 * @param {(event: object) => void} [o.onBlock]
 * @param {Object<string, () => object>} [o.backends]
 * @param {Partial<typeof LIMITS>} [o.limits]
 */
function createKeeper(o) {
  const backends = o.backends || BACKENDS;
  const limits = { ...LIMITS, ...o.limits };
  const records = readRecords(o.file);
  const procs = new Map();
  const blockProcs = new Set();
  const blocksFile = blocksFileOf(o.file);
  const opening = new Map();
  const busy = new Set();
  const instances = new Map();
  const startUntil = new Map();
  const logged = new Set();
  let name = null;
  let notice = null;
  let attaching = null;
  let retryTimer = null;
  let failedAt = -Infinity;
  let closing = false;
  let ending = false;
  const snapshot = () => (records.size ? JSON.stringify(Object.fromEntries(records)) : '');
  let written = snapshot();

  function backend(n) {
    if (!instances.has(n)) {
      const key = crypto.createHash('sha256').update(o.file).digest('hex').slice(0, 12);
      let made = null;
      try {
        made = backends[n]?.().create({ key, strip: o.strip, which: o.which, log: o.log, isKnown: (id) => records.has(id), server: o.server ?? null, knownBlocks: o.knownBlocks, onBlock, onStarting: () => startUntil.set(n, Date.now() + limits.start) }) ?? null;
      } catch (e) {
        o.log(`Terminal backend ${n} failed to load: ${e.message}`);
      }
      instances.set(n, made);
    }
    return instances.get(n);
  }

  // Waits `ms`, and longer while the server starts. `after` is the part of `ms` that comes after the start.
  async function withinStart(n, ms, promise, what, after = 0) {
    try {
      return await within(ms, promise, what);
    } catch (e) {
      const left = (startUntil.get(n) ?? 0) + after - Date.now();
      if (left <= 0) throw e;
      return within(left, promise, what, `${what} did not start in ${limits.start / 1000} s`);
    }
  }

  function onBlock(event) {
    if (event.t === 'empty') markBlocks(null);
    else o.onBlock(event);
  }

  // Names the backend that has blocks, for a stop of the hub and for a start with another setting.
  function markBlocks(n) {
    try {
      if (!n) fs.rmSync(blocksFile, { force: true });
      else if (readMark() !== n) {
        fs.mkdirSync(path.dirname(blocksFile), { recursive: true });
        fs.writeFileSync(blocksFile, n);
      }
    } catch (e) {
      o.log(`Blocks not noted: ${e.message}`);
    }
  }

  function readMark() {
    try {
      return fs.readFileSync(blocksFile, 'utf8');
    } catch {
      return null;
    }
  }

  function blockBackend() {
    const b = name && !closing ? backend(name) : null;
    return b?.openBlock ? b : null;
  }

  async function blockTypes() {
    const b = blockBackend();
    if (!b) return null;
    return { label: `${labelOf(name)} blocks`, badge: labelOf(name), types: await within(limits.blocks, b.blockTypes(), labelOf(name)) };
  }

  // A block that answers too late stays for the next try, because its pane finds it.
  async function openBlock(want) {
    const b = blockBackend();
    if (!b) throw new Error('blocks need the terminal backend that runs them: turn it on in the settings');
    markBlocks(name);
    const making = b.openBlock(want);
    let proc;
    try {
      proc = await withinStart(name, limits.prepare + limits.create, making, labelOf(name), limits.create);
    } catch (e) {
      making.then((late) => late?.detach(), () => {});
      throw e;
    }
    if (!proc) return null;
    blockProcs.add(proc);
    proc.onExit(() => blockProcs.delete(proc));
    return proc;
  }

  async function endBlock(ref) {
    const n = readMark();
    if (n) await backend(n)?.endBlock?.(ref);
  }

  async function endBlocks() {
    const n = readMark();
    await (n && backend(n)?.endBlocks?.());
  }

  function save() {
    const json = snapshot();
    if (json === written) return;
    try {
      if (json) writeJsonAtomic(o.file, { terminals: Object.fromEntries(records) });
      else fs.rmSync(o.file, { force: true });
      written = json;
    } catch (e) {
      o.log(`Kept terminals not saved: ${e.message}`);
    }
  }

  function setNotice(text) {
    if (text === notice) return;
    notice = text;
    if (text) o.log(text);
    o.onNotice();
  }

  function update(terminalId, fields) {
    updateAll([[terminalId, fields]]);
  }

  function updateAll(entries) {
    for (const [terminalId, fields] of entries) if (records.has(terminalId)) Object.assign(records.get(terminalId), fields);
    save();
  }

  // A terminal that ends late must not take the record of the next one with its id.
  function forget(terminalId, record) {
    if (records.get(terminalId) !== record) return;
    records.delete(terminalId);
    save();
  }

  // The mark makes a kill that fails, or that a stop interrupts, go on at the next attach().
  function hold(terminalId, proc) {
    procs.set(terminalId, proc);
    const record = records.get(terminalId);
    const kill = proc.kill.bind(proc);
    proc.kill = () => {
      update(terminalId, { ending: true });
      kill();
    };
    update(terminalId, { ref: proc.ref, pid: proc.pid });
    proc.onExit(({ lost }) => {
      if (procs.get(terminalId) === proc) procs.delete(terminalId);
      if (lost) retryLater();
      else forget(terminalId, record);
    });
  }

  function adoptAll(wanted, found) {
    for (const [terminalId, record] of wanted) {
      const proc = found.get(terminalId);
      if (!proc) {
        if (records.get(terminalId) !== record) continue;
        forget(terminalId, record);
        if (!record.ending && !closing) o.onGone(terminalId, record);
        continue;
      }
      if (proc instanceof Error) {
        logOnce(`Terminal ${record.id} not found again yet: ${proc.message}`);
        retryLater();
        continue;
      }
      // A slow answer can come after the one of a later try.
      if (procs.has(terminalId)) {
        proc.detach();
        continue;
      }
      hold(terminalId, proc);
      if (!record.ending && !closing && o.adopt(terminalId, record, proc)) continue;
      proc.kill();
    }
  }

  function logOnce(line) {
    if (logged.has(line)) return;
    logged.add(line);
    o.log(line);
  }

  function retryLater() {
    if (retryTimer || closing) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      attach();
    }, limits.retry);
    retryTimer.unref();
  }

  // Waits for a slow backend only so long. An answer that comes later still brings the terminals back.
  async function attachOne(n, wanted) {
    const b = backend(n);
    if (!b) return o.log(`${wanted.size} terminal(s) may still run in the terminal backend "${n}", which this board does not have`);
    busy.add(n);
    const done = Promise.resolve()
      .then(() => b.attach(wanted))
      .then((found) => adoptAll(wanted, found));
    done.catch((e) => {
      logOnce(`Terminals in ${n} not found again yet: ${e.message}`);
      retryLater();
    });
    await within(limits.attach, done, n).catch(() => {});
    busy.delete(n);
  }

  function attach() {
    const byBackend = new Map();
    for (const [terminalId, record] of records) {
      if (procs.has(terminalId) || opening.has(terminalId)) continue;
      if (busy.has(record.backend)) {
        retryLater();
        continue;
      }
      if (!byBackend.has(record.backend)) byBackend.set(record.backend, new Map());
      byBackend.get(record.backend).set(terminalId, record);
    }
    const all = Promise.all([attaching, ...[...byBackend].map(([n, wanted]) => attachOne(n, wanted))]);
    attaching = all;
    return all.finally(() => { if (attaching === all) attaching = null; });
  }

  const labelOf = (n) => {
    try {
      return backends[n]().label ?? n;
    } catch {
      return n;
    }
  };

  const fallback = (reason) => {
    setNotice(`${labelOf(name)} is not used for new terminals: ${reason}`);
    return null;
  };

  async function prepared(n, b) {
    try {
      await withinStart(n, limits.prepare, Promise.resolve().then(() => b.prepare()), labelOf(n));
      return null;
    } catch (e) {
      return e.message;
    }
  }

  // A terminal whose end still runs, when its session starts again under the same id.
  async function lastOneGone(terminalId) {
    const proc = procs.get(terminalId);
    if (proc) await within(limits.end, new Promise((resolve) => proc.onExit(resolve)), 'end').catch(() => {});
    if (!records.has(terminalId)) return true;
    update(terminalId, { ending: true });
    retryLater();
    return false;
  }

  function open(launch, record) {
    const opened = openNow(launch, record).finally(() => opening.delete(launch.terminalId));
    opening.set(launch.terminalId, opened);
    return opened;
  }

  // The proc of a new terminal, or null when node-pty has to run it.
  // A slow failure keeps the next terminals from waiting too; a fast one, such as a missing program, is tried again.
  async function openNow(launch, record) {
    const n = name;
    const startedAt = Date.now();
    const failed = (reason) => {
      if (Date.now() - startedAt > limits.slow) failedAt = Date.now();
      return fallback(reason);
    };
    if (!n || closing) return null;
    if (Date.now() - failedAt < limits.coolDown) return null;
    if (!o.stableUrl) return fallback('the public port of the board is taken, so its address changes at a restart');
    const b = backend(n);
    if (!b) return fallback(`the terminal backend "${n}" did not load`);
    const reason = await prepared(n, b);
    if (reason) return failed(reason);
    if (closing) return null;
    const { terminalId } = launch;
    if (!(await lastOneGone(terminalId))) return fallback('the last terminal of this session has not ended yet');
    if (closing) return null;
    const kept = { ...record, backend: n };
    records.set(terminalId, kept);
    save();
    const making = Promise.resolve().then(() => b.create(launch));
    try {
      const proc = await within(limits.create, making, n);
      hold(terminalId, proc);
      if (ending) proc.kill();
      setNotice(null);
      return proc;
    } catch (e) {
      update(terminalId, { ending: true });
      making.then((proc) => { hold(terminalId, proc); proc.kill(); }, () => forget(terminalId, kept));
      return failed(e.message);
    }
  }

  // Ends every kept terminal. The records that stay are of those that may still run.
  async function endAll() {
    closing = true;
    ending = true;
    clearTimeout(retryTimer);
    for (const r of records.values()) r.ending = true;
    save();
    const until = Date.now() + limits.end;
    const left = () => Math.max(1, until - Date.now());
    const blocksEnded = within(left(), endBlocks(), 'end').catch(() => {});
    await within(left(), Promise.allSettled([attach(), ...opening.values()]), 'attach').catch(() => {});
    await Promise.all([...procs].map(([terminalId, proc]) =>
      within(left(), proc.end(), 'end').then(() => forget(terminalId, records.get(terminalId)), () => {})));
    await blocksEnded;
  }

  // Each page load of the board sends the setting again.
  function setBackend(value) {
    const next = Object.hasOwn(backends, value ?? '') ? value : null;
    const mark = readMark();
    if (mark && mark !== next) endBlocks().catch((e) => o.log(`Blocks may still run: ${e.message}`));
    if (next === name) return;
    name = next;
    failedAt = -Infinity;
    if (!name) return setNotice(null);
    // Warm, so the first terminal does not wait for the server to start.
    const b = backend(name);
    if (b && o.stableUrl) prepared(name, b).then((reason) => { if (reason && name === value) fallback(reason); });
  }

  return {
    attach, open, updateAll, endAll, setBackend, blockTypes, openBlock, endBlock,
    // Resolves when a kept terminal of this session id is back, or cannot come back soon.
    settled: async (id) => {
      if ([...records].some(([terminalId, r]) => r.id === id && !procs.has(terminalId))) await attaching;
    },
    // By its proc too: a PTY can run under the id of a kept terminal that is still ending.
    isKept: (terminalId, proc) => !!proc && procs.get(terminalId) === proc,
    // Runs on without this process.
    outlives: (terminalId, proc) => blockProcs.has(proc) || (!!proc && procs.get(terminalId) === proc),
    active: () => !!name,
    notice: () => notice,
    // Lets go of the programs; they run on.
    close: () => {
      closing = true;
      clearTimeout(retryTimer);
      for (const proc of procs.values()) proc.detach();
      procs.clear();
      for (const proc of [...blockProcs]) proc.detach();
      for (const b of instances.values()) b?.close();
    },
  };
}

module.exports = { hasWorkToEnd, createKeeper };
