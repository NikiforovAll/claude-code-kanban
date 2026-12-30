// Starts an add-on's own server (`run` in its entry, global or a session's) the first time the
// board opens it and the URL's port does not answer. A server is keyed by how it starts (run, cwd,
// host and port), not by entry, so entries that start it the same way, such as one add-on in two
// sessions, share it, and it stops when no entry starts it that way. The process is cck's child, so
// it ends with the board; under the hub, `taskkill /f /t` on cck takes it too. A second board on the
// config dir finds the port answering and starts nothing.

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { sampleUrl } = require('./addons');
const { portOf } = require('./panes');

const MAX_STARTS = 3;
const STARTS_WINDOW_MS = 60_000;
const READY_MS = 20_000;
const POLL_MS = 300;

function urlPort(url) {
  const u = new URL(url);
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port: portOf(u) };
}

const targetOf = (entry) => urlPort(sampleUrl(entry.url));
// Null for a URL that does not parse: cleanData takes any string, so a hand edit can put one there.
function targetOrNull(entry) {
  try {
    return targetOf(entry);
  } catch {
    return null;
  }
}
const startKey = (entry, t) => JSON.stringify([entry.run, entry.cwd || '', t.host, t.port]);
const keyOf = (entry) => {
  const t = targetOrNull(entry);
  return t && startKey(entry, t);
};

const exited = (child) => child.exitCode !== null || child.signalCode !== null;

function portAnswers({ host, port }, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

// Sync only on exit, where nothing async runs; else taskkill would hold the event loop for its run.
function killTree(child, sync = false) {
  if (exited(child)) return;
  if (process.platform !== 'win32') {
    // The shell's own group: SIGTERM to the shell alone leaves the server it started running.
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
    return;
  }
  const args = ['/f', '/t', '/pid', String(child.pid)];
  const opts = { windowsHide: true, stdio: 'ignore' };
  if (sync) spawnSync('taskkill', args, opts);
  else spawn('taskkill', args, opts).once('error', () => {});
}

/**
 * @param {object} o
 * @param {string} o.logDir one `<id>.log` per server, named by the entry that first started it,
 *   rewritten on each start
 * @param {(target: {host: string, port: number}) => Promise<boolean>} [o.probe]
 * @param {(entry: object) => object} [o.env] the server's env, before PORT
 */
function createAddonRunner({ logDir, probe = portAnswers, now = Date.now, env = () => ({ ...process.env }) }) {
  const byKey = new Map();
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
    if (await waitReady(target, child)) return { state: 'up' };
    const gone = exited(child);
    killTree(child);
    return { state: 'failed', error: gone ? `Exited with code ${child.exitCode}` : `No answer on port ${target.port} in ${READY_MS / 1000} s`, log };
  }

  // One start at a time per server: a second open while it starts waits for the same answer.
  async function ensure(entry) {
    if (!entry.run) return { state: 'none' };
    const target = targetOrNull(entry);
    if (!target) return { state: 'failed', error: `Not a URL: ${entry.url}` };
    const key = startKey(entry, target);
    if (!byKey.has(key)) byKey.set(key, { starts: [], child: null, pending: null, logId: entry.id });
    const state = byKey.get(key);
    if (state.pending) return state.pending;
    state.pending = probe(target)
      .then((up) => (up ? { state: 'up' } : start(entry, target, state)))
      .finally(() => {
        state.pending = null;
      });
    return state.pending;
  }

  function ownChild(entry) {
    const child = entry.run && byKey.get(keyOf(entry))?.child;
    return child && !exited(child) ? child : null;
  }

  // When this board last started the entry's server, or null. It tells one run of the server from the
  // next, also across board processes.
  const startedAt = (entry) => byKey.get(keyOf(entry))?.starts.at(-1) ?? null;

  // True when this board's child runs the entry's server.
  const owns = (entry) => !!ownChild(entry);

  const sameServer = (a, b) => {
    const key = a.run && keyOf(a);
    return !!key && key === keyOf(b);
  };

  // 'running' (this board's child, or `external`: another process answers the port) or 'stopped'.
  async function status(entry) {
    if (ownChild(entry)) return 'running';
    const target = targetOrNull(entry);
    return target && (await probe(target)) ? 'external' : 'stopped';
  }

  // Kills this board's child and waits until its port is free. A server this board did not start is left alone, and the
  // result says so; else null.
  async function stop(entry) {
    const child = ownChild(entry);
    if (child) {
      await new Promise((resolve) => {
        child.once('exit', resolve);
        killTree(child);
      });
    } else if ((await status(entry)) === 'external') {
      return { state: 'external', error: 'Its server was not started by this board, so the board cannot restart it' };
    }
    const target = targetOrNull(entry);
    const until = now() + READY_MS;
    while (target && now() < until && (await probe(target))) await new Promise((r) => setTimeout(r, POLL_MS));
    return null;
  }

  const restart = async (entry) => (await stop(entry)) ?? ensure(entry);

  // After addons.json changed: stops each server that no entry starts any more, so a removed or
  // expired add-on lets go of its folder and a changed run, cwd or port starts anew on the next open,
  // and deletes the logs that no entry and no running server names.
  function retain(entries) {
    const keep = new Set(entries.filter((e) => e.run).map(keyOf));
    for (const [key, state] of byKey) {
      if (keep.has(key)) continue;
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
    for (const state of byKey.values()) if (state.child) killTree(state.child, true);
  }

  return { ensure, startedAt, owns, sameServer, status, stop, restart, retain, shutdown };
}

module.exports = { createAddonRunner, urlPort };
