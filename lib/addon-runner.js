// Starts an add-on's own server (`run` in its entry, global or a session's) the first time the
// board opens it and the URL's port does not answer. A server is keyed by how it starts (run, cwd,
// host and port), not by entry, so entries that start it the same way, such as one add-on in two
// sessions, share it, and it stops when no entry starts it that way. The process is cck's child, so
// it ends with the board; under the hub, `taskkill /f /t` on cck takes it too.
//
// A page is an origin that the board trusts, so a port that answers is not enough: ensure() checks that the process on it is
// one that a board started for this add-on, by the user's server records (lib/addon-ports.js).

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { targetOf, sameStart } = require('./addon-address');
const { portAnswers } = require('./addon-ports');
const { isPidAlive } = require('./live-sessions');
const portOwner = require('./port-owner');

const MAX_STARTS = 3;
const STARTS_WINDOW_MS = 60_000;
const READY_MS = 20_000;
const POLL_MS = 300;
const EXIT_MS = 5000;
const EXIT_POLL_MS = 50;
// `ps` gives a start time in whole seconds.
const SAME_START_MS = 2000;

const startKey = (entry, t) => JSON.stringify([entry.run, entry.cwd || '', t.host, t.port]);
const keyOf = (entry) => {
  const t = targetOf(entry);
  return t && startKey(entry, t);
};

const exited = (child) => child.exitCode !== null || child.signalCode !== null;

const taskkill = (pid, start = spawn) => start('taskkill', ['/f', '/t', '/pid', String(pid)], { windowsHide: true, stdio: 'ignore' });

// The shell's own group: a signal to the shell alone leaves the server it started running.
function killGroup(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

// Sync only on exit, where nothing async runs; else taskkill would hold the event loop for its run.
function killTree(child, sync = false) {
  if (exited(child)) return;
  if (process.platform !== 'win32') {
    killGroup(child, 'SIGTERM');
    return;
  }
  if (sync) taskkill(child.pid, spawnSync);
  else taskkill(child.pid).once('error', () => {});
}

const isTreeAlive = (child) => !exited(child) || (process.platform !== 'win32' && isPidAlive(-child.pid));

function killPid(pid, signal) {
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      taskkill(pid).once('error', resolve).once('exit', resolve);
    });
  }
  try {
    process.kill(pid, signal);
  } catch {}
}

const NO_RECORDS = { servers: () => [], putServer: () => {}, dropServers: () => {}, isMine: () => true };

/**
 * @param {object} o
 * @param {string} o.logDir one `<id>.log` per server, named by the entry that first started it,
 *   rewritten on each start
 * @param {(target: {host: string, port: number}) => Promise<boolean>} [o.probe]
 * @param {(entry: object) => object} [o.env] the server's env, before PORT
 * @param {object} [o.records] the server records of the user (lib/addon-ports.js)
 * @param {{listeners: Function, startTime: Function}} [o.owner] lib/port-owner.js
 * @param {number} [o.exitMs] how long a server has to exit after SIGTERM before it gets SIGKILL
 */
function createAddonRunner({ logDir, probe = portAnswers, now = Date.now, env = () => ({ ...process.env }), records = NO_RECORDS, owner = portOwner, boardPid = process.pid, exitMs = EXIT_MS }) {
  const byKey = new Map();
  // The servers that the user chose to show although this board does not know them, until this board stops.
  const allowed = new Set();
  // `port pid` of each record whose process this board has checked.
  const checked = new Set();
  const logPath = (id) => path.join(logDir, `${id}.log`);

  async function waitReady(target, child) {
    const until = now() + READY_MS;
    while (now() < until) {
      if (exited(child)) return false;
      if (await probe(target)) return true;
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    return false;
  }

  async function start(entry, target, state) {
    const log = logPath(state.logId);
    const t = now();
    state.starts = state.starts.filter((s) => t - s < STARTS_WINDOW_MS);
    if (state.starts.length >= MAX_STARTS) {
      return { state: 'failed', error: `Started ${MAX_STARTS} times in a minute; see the log`, log };
    }
    state.starts.push(t);
    fs.mkdirSync(logDir, { recursive: true });
    const fd = fs.openSync(log, 'w');
    let child;
    try {
      child = spawn(entry.run, {
        shell: true,
        detached: process.platform !== 'win32',
        cwd: entry.cwd || undefined,
        env: { ...env(entry), PORT: String(target.port) },
        stdio: ['ignore', fd, fd],
        windowsHide: true,
      });
    } catch (e) {
      return { state: 'failed', error: e.message, log };
    } finally {
      fs.closeSync(fd);
    }
    child.once('error', () => {});
    state.child = child;
    state.server = null;
    if (await waitReady(target, child)) {
      record(entry, target, state, child).catch(() => {});
      return { state: 'up' };
    }
    const gone = exited(child);
    killTree(child);
    return {
      state: 'failed',
      error: gone ? `Exited with code ${child.exitCode}` : `No answer on port ${target.port} in ${READY_MS / 1000} s. The server must listen on the port in the PORT variable`,
      log,
    };
  }

  // The child is a shell, which can end before the server it started, so the record has the process that listens. Finding it
  // takes up to a second, so the page does not wait for it, and until then the record has no `pid`.
  async function record(entry, { port }, state, child) {
    const server = { port, pid: null, startedAt: null, run: entry.run, cwd: entry.cwd || '', title: entry.title, boardPid };
    state.server = server;
    records.putServer(server);
    const [pid] = (await owner.listeners(port)) ?? [];
    const startedAt = pid ? await owner.startTime(pid) : null;
    if (!startedAt || state.child !== child || state.server !== server) return;
    state.server = { ...server, pid, startedAt };
    checked.add(`${port} ${pid}`);
    records.putServer(state.server);
  }

  const isRunning = async ({ pid, startedAt }) => {
    const at = await owner.startTime(pid);
    return at !== null && Math.abs(at - startedAt) <= SAME_START_MS;
  };

  // The record of the server that answers on the port, or null for a program that no board started. The start time is asked once
  // for each process, because on Windows that starts PowerShell and this runs on each open of another board's server.
  async function serverOn(port) {
    const known = records.servers().filter((r) => r.port === port);
    if (!known.length) return null;
    const pids = await owner.listeners(port);
    for (const r of known) {
      if (!r.pid || !pids) {
        if (isPidAlive(r.pid ?? r.boardPid)) return r;
        continue;
      }
      if (!pids.length || pids.some((pid) => pid !== r.pid)) continue;
      const id = `${port} ${r.pid}`;
      if (checked.has(id) || (await isRunning(r))) {
        checked.add(id);
        return r;
      }
    }
    return null;
  }

  // An entry with no `port` is from before each config dir had its own server, and shares the one of another config dir.
  const isServerOf = (r, entry) => sameStart(entry, r) && (!entry.port || records.isMine(r));
  // Null pid: not known to be the process on the port, so it is never stopped.
  const isLeftover = (r) => !!r.pid && r.boardPid !== boardPid && records.isMine(r) && !isPidAlive(r.boardPid);

  // What answers on the entry's port: its `server` by the records, or the `conflict` that keeps the page from showing it.
  async function inspect(entry, target) {
    if (ownChild(entry)) return {};
    const server = await serverOn(target.port);
    if (server ? isServerOf(server, entry) : allowed.has(startKey(entry, target))) return { server };
    const by = server && `${server.title || 'Another add-on'}${records.isMine(server) ? '' : ` in ${server.configDir}`}`;
    return { conflict: { state: 'conflict', port: target.port, ...(by && { by }), error: `${by || 'Another program'} uses port ${target.port}` } };
  }

  // The conflict that `ensure` would find, without starting or stopping anything.
  async function conflictOf(entry) {
    const target = entry.run && targetOf(entry);
    return (target && (await probe(target)) && (await inspect(entry, target)).conflict) || null;
  }

  async function waitGone(isAlive) {
    const until = now() + exitMs;
    while (isAlive()) {
      if (now() >= until) return false;
      await new Promise((r) => setTimeout(r, EXIT_POLL_MS));
    }
    return true;
  }

  // Resolves when the process has exited, because a server can close its port some time before that.
  // Asks again just before each kill, because the system can give a pid to another process.
  async function stopServer(r) {
    const pids = await owner.listeners(r.port);
    if (!pids?.includes(r.pid) || !(await isRunning(r))) return;
    const isAlive = () => isPidAlive(r.pid);
    await killPid(r.pid, 'SIGTERM');
    if (!(await waitGone(isAlive)) && (await isRunning(r))) {
      await killPid(r.pid, 'SIGKILL');
      await waitGone(isAlive);
    }
    records.dropServers((x) => x.port === r.port && x.pid === r.pid);
  }

  async function waitFree(target) {
    const until = now() + READY_MS;
    while (now() < until && (await probe(target))) await new Promise((r) => setTimeout(r, POLL_MS));
  }

  // The server of a board that is gone has that board's address in CCK_URL, so it is replaced, not used again.
  async function open(entry, target, state) {
    if (!(await probe(target))) return start(entry, target, state);
    const { conflict, server } = await inspect(entry, target);
    if (conflict) return conflict;
    if (!server || !isLeftover(server)) return { state: 'up' };
    await stopServer(server);
    await waitFree(target);
    return start(entry, target, state);
  }

  // Stops the servers that a board of this config dir left when it was killed and that no entry starts any more, and drops the
  // records of servers that are gone.
  async function sweep(entries) {
    const needed = (r) => entries.some((e) => sameStart(e, r) && targetOf(e)?.port === r.port);
    const isDead = (r) => !isPidAlive(r.pid ?? r.boardPid);
    await Promise.all(records.servers().filter((r) => isLeftover(r) && !isDead(r) && !needed(r)).map(stopServer));
    if (records.servers().some(isDead)) records.dropServers(isDead);
  }

  // One start at a time per server: a second open while it starts waits for the same answer.
  // `anyway` shows a program that no board started, and never another add-on.
  async function ensure(entry, { anyway = false } = {}) {
    if (!entry.run) return { state: 'none' };
    const target = targetOf(entry);
    if (!target) return { state: 'failed', error: `Not a URL: ${entry.url}` };
    const key = startKey(entry, target);
    if (!byKey.has(key)) byKey.set(key, { starts: [], child: null, pending: null, logId: entry.id });
    const state = byKey.get(key);
    state.pending ??= open(entry, target, state).finally(() => {
      state.pending = null;
    });
    const result = await state.pending;
    if (!anyway || result.state !== 'conflict' || result.by) return result;
    allowed.add(key);
    return { state: 'up' };
  }

  const stateOf = (entry) => (entry.run ? byKey.get(keyOf(entry)) : undefined);

  function ownChild(entry) {
    const child = stateOf(entry)?.child;
    return child && !exited(child) ? child : null;
  }

  // The server that this board started and whose shell has ended.
  function orphan(entry) {
    const server = stateOf(entry)?.server;
    return server?.pid && !ownChild(entry) && isPidAlive(server.pid) ? server : null;
  }

  // When this board last started the entry's server, or null. It tells one run of the server from the
  // next, also across board processes.
  const startedAt = (entry) => byKey.get(keyOf(entry))?.starts.at(-1) ?? null;

  // True when this board runs the entry's server.
  const owns = (entry) => !!(ownChild(entry) || orphan(entry));

  const sameServer = (a, b) => {
    const key = a.run && keyOf(a);
    return !!key && key === keyOf(b);
  };

  // 'running' (this board's child, or `external`: another process answers the port) or 'stopped'.
  async function status(entry) {
    if (owns(entry)) return 'running';
    const target = targetOf(entry);
    return target && (await probe(target)) ? 'external' : 'stopped';
  }

  // Kills this board's child and waits until it has exited and its port is free. A server this board did not start is left alone, and the
  // result says so; else null.
  async function stop(entry) {
    const child = ownChild(entry);
    const left = orphan(entry);
    if (left) await stopServer(left);
    else if (child) {
      forget(stateOf(entry));
      const isAlive = () => isTreeAlive(child);
      killTree(child);
      if (!(await waitGone(isAlive))) {
        if (process.platform === 'win32') killTree(child);
        else killGroup(child, 'SIGKILL');
        await waitGone(isAlive);
      }
    } else if ((await status(entry)) === 'external') {
      return { state: 'external', error: 'Its server was not started by this board, so the board cannot restart it' };
    }
    const target = targetOf(entry);
    if (target) await waitFree(target);
    return null;
  }

  // Before a kill of the child: the record goes with the server.
  function forget(state) {
    const { server, child } = state;
    if (!server || exited(child)) return;
    state.server = null;
    records.dropServers((r) => r.port === server.port && r.boardPid === boardPid);
  }

  const restart = async (entry) => (await stop(entry)) ?? ensure(entry);

  // After addons.json changed: stops each server that no entry starts any more, so a removed or
  // expired add-on lets go of its folder and a changed run, cwd or port starts anew on the next open,
  // and deletes the logs that no entry and no running server names.
  function retain(entries) {
    const keep = new Set(entries.filter((e) => e.run).map(keyOf));
    for (const [key, state] of byKey) {
      if (keep.has(key)) continue;
      if (state.server?.pid && exited(state.child)) stopServer(state.server).catch(() => {});
      forget(state);
      if (state.child) killTree(state.child);
      byKey.delete(key);
    }
    // By file name, not byKey: a log outlives the board run that started its server.
    const logIds = new Set([...entries.map((e) => e.id), ...[...byKey.values()].map((state) => state.logId)]);
    let files;
    try {
      files = fs.readdirSync(logDir);
    } catch {
      return;
    }
    for (const f of files) {
      if (f.endsWith('.log') && !logIds.has(f.slice(0, -4))) fs.rmSync(path.join(logDir, f), { force: true });
    }
  }

  function shutdown() {
    const live = [...byKey.values()].filter((state) => state.child && !exited(state.child));
    const ports = new Set(live.map((state) => state.server?.port));
    if (live.length) records.dropServers((r) => r.boardPid === boardPid && ports.has(r.port));
    for (const state of live) {
      state.server = null;
      killTree(state.child, true);
    }
  }

  return { ensure, conflictOf, sweep, startedAt, owns, sameServer, status, stop, restart, retain, shutdown };
}

module.exports = { createAddonRunner };
