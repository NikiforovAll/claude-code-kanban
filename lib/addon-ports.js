// The ports of the add-ons of this user, in one file for all config dirs, because their boards share the ports of the computer.
// `ports` has the port of each add-on with a `run`, for each config dir. One that the user removed stays as `gone`: it blocks no
// other add-on, and the add-on gets it back when it is added again, so its page finds its browser storage.
// `servers` has each server that a board started (lib/addon-runner.js).

const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { sameStart, isPort, targetOf } = require('./addon-address');
const { httpError } = require('./http-error');
const { isPidAlive } = require('./live-sessions');
const { writeJsonAtomic } = require('./write-json-atomic');
const { normalizeProjectPath: normalizePath } = require('../public/project-match');

const MAX_GONE = 200;
const MAX_TRIES = 500;
// A claim is in the file before its entry is in addons.json. Until then another board's sync must not take it for a removed one.
const CLAIM_MS = 60_000;
const LOCK_STALE_MS = 5000;
const LOCK_WAIT_MS = 6000;
// Ports above 1023 that browsers refuse to open.
const UNSAFE_PORTS = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

// A test board already sets CCK_TERMINALS_FILE to a scratch path, so its ports go beside that and not in the user's file.
function portsFile(env = process.env) {
  if (env.CCK_ADDON_PORTS_FILE) return path.resolve(env.CCK_ADDON_PORTS_FILE);
  if (env.CCK_TERMINALS_FILE) return path.join(path.dirname(path.resolve(env.CCK_TERMINALS_FILE)), 'addon-ports.json');
  return path.join(os.homedir(), '.claude-code-kanban', 'addon-ports.json');
}

const sameDir = (a, b) => normalizePath(a) === normalizePath(b);
// An update can change `run`, so an add-on with an id is known by its id and folder.
const nameOf = ({ key, run, cwd = '' }) => JSON.stringify(key ? ['key', key, normalizePath(cwd)] : ['run', run, normalizePath(cwd)]);

function canListen(host, port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (e) => resolve(e.code === 'EADDRNOTAVAIL' || e.code === 'EAFNOSUPPORT'));
    server.listen({ host, port, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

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

// Both tests: on Windows a listen on 127.0.0.1 works while another program has 0.0.0.0, and only a listen finds a reserved port.
const isPortFree = async (port) =>
  !(await portAnswers({ host: 'localhost', port })) && (await canListen('127.0.0.1', port)) && (await canListen('::1', port));

const isRecord = (r) => r && typeof r === 'object' && isPort(r.port) && typeof r.configDir === 'string';

function cleanData(raw) {
  const list = (x) => (Array.isArray(x) ? x.filter(isRecord) : []);
  return { version: 1, ports: list(raw?.ports), servers: list(raw?.servers) };
}

/**
 * @param {object} o
 * @param {string} o.configDir the config dir whose add-ons this is for
 * @param {string} [o.file]
 * @param {(port: number) => Promise<boolean>} [o.isFree]
 */
function createAddonPorts({ configDir, file = portsFile(), isFree = isPortFree, now = Date.now, log = console.warn }) {
  const lock = `${file}.lock`;

  function read() {
    try {
      return cleanData(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (e) {
      if (e.code === 'ENOENT') return cleanData(null);
      throw httpError(503, `${file} cannot be read (${e.code || e.message}); fix or delete it`);
    }
  }

  // Sync, because the command line, the exit of a board and the store's own write use it. The work under the lock is one read and one write.
  function withLock(work) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const until = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
        break;
      } catch (e) {
        // Windows answers EPERM for a file that another process is deleting.
        if ((e.code !== 'EEXIST' && e.code !== 'EPERM') || Date.now() > until) throw httpError(503, `${lock} not taken (${e.code})`);
        try {
          const holder = Number(fs.readFileSync(lock, 'utf8'));
          if ((holder && !isPidAlive(holder)) || Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.rmSync(lock, { force: true });
        } catch {}
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
      }
    }
    try {
      return work();
    } finally {
      fs.rmSync(lock, { force: true });
    }
  }

  function update(change) {
    return withLock(() => {
      const data = read();
      const before = JSON.stringify(data);
      const result = change(data);
      if (JSON.stringify(data) !== before) writeJsonAtomic(file, data);
      return result;
    });
  }

  // For the writes that the user's action does not depend on.
  function tryUpdate(change) {
    try {
      update(change);
    } catch (e) {
      log(`[addons] ${e.message}`);
    }
  }

  const isMine = (r) => sameDir(r.configDir, configDir);
  // The dir of another board can be deleted, and then no sync takes its ports back.
  const isLive = (r) => !r.gone && (isMine(r) || fs.existsSync(r.configDir));

  // Brings the ports of this config dir in line with its entries.
  function sync(entries) {
    const next = new Map();
    for (const entry of entries) {
      const port = entry.run && targetOf(entry)?.port;
      if (port) next.set(`${port} ${nameOf(entry)}`, { configDir, name: nameOf(entry), port, title: entry.title });
    }
    const keyOf = (r) => `${r.port} ${r.name}`;
    const merge = (data) => {
      const at = now();
      const mine = data.ports.filter(isMine).flatMap((r) => {
        const entry = next.get(keyOf(r));
        if (entry) return [];
        if (r.gone || at - (r.claimedAt ?? 0) < CLAIM_MS) return [r];
        const { claimedAt: _claimedAt, ...rest } = r;
        return [{ ...rest, gone: at }];
      });
      const others = data.ports.filter((r) => !isMine(r)).map((r) => (r.gone || isLive(r) ? r : { ...r, gone: at }));
      const all = [...others, ...next.values(), ...mine];
      const gone = all.filter((r) => r.gone).sort((a, b) => b.gone - a.gone).slice(MAX_GONE);
      data.ports = all.filter((r) => !gone.includes(r));
    };
    // Most changes of addons.json change no port, so the lock is for the ones that do.
    try {
      const data = read();
      const before = JSON.stringify(data.ports);
      merge(data);
      if (JSON.stringify(data.ports) === before) return;
    } catch {}
    tryUpdate(merge);
  }

  /**
   * Takes a port for a new add-on of this config dir and saves it, so no other add of any board or command gets it.
   * @param {{key?: string, run: string, cwd?: string, title: string, url: string}} addon
   * @param {object} [o]
   * @param {(port: number) => string|null} [o.usedBy] the title of an add-on of this config dir with that port
   * @param {number} [o.avoid] a port that it must not get
   * @returns {Promise<{port: number, note?: string}>} `note` says why it is not the port of `url`
   */
  async function claim(addon, { usedBy = () => null, avoid } = {}) {
    const name = nameOf(addon);
    const wanted = targetOf({ url: addon.url }).port;
    const holderOf = (data, port) => {
      const r = data.ports.find((x) => x.port === port && isLive(x) && !(isMine(x) && x.name === name));
      if (!r) return usedBy(port);
      return isMine(r) ? r.title : `${r.title} in ${r.configDir}`;
    };
    const saved = read();
    const own = saved.ports.filter((r) => isMine(r) && r.name === name);
    const before = (own.find((r) => !r.gone) ?? own.sort((a, b) => b.gone - a.gone)[0])?.port;
    const isOwnServer = (port) => saved.servers.some((r) => r.port === port && isMine(r) && sameStart(r, addon));
    let wantedBy = null;
    const tried = new Set([avoid]);

    async function take(port) {
      if (tried.has(port)) return false;
      tried.add(port);
      if (port !== wanted && UNSAFE_PORTS.has(port)) return false;
      const holder = holderOf(read(), port) ?? ((await isFree(port)) || isOwnServer(port) ? null : 'another program');
      const late = holder ?? update((data) => {
        const other = holderOf(data, port);
        if (other) return other;
        data.ports = data.ports.filter((r) => !(isMine(r) && r.name === name && (r.gone || r.claimedAt)));
        data.ports.push({ configDir, name, port, title: addon.title, claimedAt: now() });
        return null;
      });
      if (late && port === wanted) wantedBy = late;
      return !late;
    }

    if (before && (await take(before))) {
      return { port: before, ...(before !== wanted && { note: `Port ${before} is the one that this add-on had before, so its saved data stays.` }) };
    }
    for (let port = wanted, tries = 0; tries < MAX_TRIES; tries++, port = port >= 65535 ? 1024 : port + 1) {
      if (!(await take(port))) continue;
      return { port, ...(port !== wanted && { note: `${wantedBy ? `Port ${wanted} is used by ${wantedBy}` : `Port ${wanted} was not free`}. This add-on got ${port}.` }) };
    }
    throw httpError(503, `No free port from ${wanted}`);
  }

  return {
    sync,
    claim,
    isMine,
    servers: () => read().servers,
    // One server for each port and board: a new start replaces the record of the last one.
    putServer: (record) =>
      tryUpdate((data) => {
        data.servers = [...data.servers.filter((r) => !(r.port === record.port && (isMine(r) || r.boardPid === record.boardPid))), { configDir, ...record }];
      }),
    dropServers: (test) =>
      tryUpdate((data) => {
        data.servers = data.servers.filter((r) => !test(r));
      }),
  };
}

/**
 * `add` with a port for an add-on that is new in this config dir. The port test is async and the store is not, so the port is claimed first.
 * @param {(fields: object) => object|null} add adds the fields to the store
 */
async function addWithPort(addons, ports, scope, fields, add = (f) => addons.add(scope, f)) {
  const wants = addons.needsPort(scope, fields);
  if (!wants) return add(fields);
  const { port, note } = await ports.claim(wants, { usedBy: addons.portUser });
  const result = add({ ...fields, port });
  return note && result?.addon.port === port ? { ...result, notes: [note, ...(result.notes ?? [])] } : result;
}

module.exports = { createAddonPorts, addWithPort, portAnswers, portsFile };
