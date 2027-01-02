'use strict';

// cck's side of the terminal host (lib/terminal-host.js). cck keeps the gates it can check
// alone (enabled, exposure, Host and Origin, the token) and the ids the host last reported,
// so the board's sync callers stay sync; everything else is a call over IPC.

const crypto = require('node:crypto');
const { fork } = require('node:child_process');
const path = require('node:path');
const { tokenMatches, localUnavailableReason, refuseUpgrade, clientConfigFor, RESUME_WAIT_MS } = require('./terminal');

const HOST = path.join(__dirname, 'terminal-host.js');
const CALL_TIMEOUT_MS = 15000;
// Longer than the limits of terminal-backends.js for one terminal whose server has to start.
const START_TIMEOUT_MS = 25000;
const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 60000;
const RESTART_DELAY_MS = 1000;
const END_KEPT_MS = 2500;
const BLOCK_TYPES_MS = 2000;

function hostError(message) {
  return Object.assign(new Error(message), { status: 503 });
}

/**
 * @param {object} o
 * @param {ReturnType<typeof import('./terminal').readTerminalConfig>} o.config
 * @param {{EXPOSED: boolean, upgradeVerdict: (req: any) => string|null}} o.net
 * @param {string} o.claudeDir
 * @param {boolean} o.isDefaultDir
 * @param {string} o.sessionsDir  claude's live-session registry
 * @param {(id: string) => string|null|Promise<string|null>} o.resolveCwd
 * @param {(id: string) => string|null} [o.shellRun]
 * @param {(id: string) => {type: string, parent?: string}|null} [o.shellBlock]  the block that the shell pane runs
 * @param {() => string[]} [o.knownBlocks]  the targets of all panes with a block
 * @param {(dir: string) => boolean|Promise<boolean>} o.isAllowedFolder
 * @param {string} [o.token]
 * @param {() => {sessions?: string[]}|null} [o.load]
 * @param {(data: {sessions: string[]}) => void} [o.save]
 * @param {() => void} [o.onChange]
 * @param {(id: string) => void} [o.onExit]
 * @param {(from: string, to: string) => void} [o.onRekey]
 * @param {(id: string, parent: string) => void} [o.onFork]
 * @param {(event: object) => void} [o.onBlock]  an event of lib/terminal-backends.js
 */
function createTerminalClient(o) {
  const { config, net } = o;
  const token = o.token || crypto.randomBytes(32).toString('hex');
  const localReason = localUnavailableReason(config, net);
  let child = null;
  let hostReason = null;
  let ids = [];
  let claudeExited = [];
  let terminalIds = [];
  let folders = [];
  let awaitingTrust = [];
  let programStatus = {};
  let statusSilent = [];
  let backendNotice = null;
  let serverUrl = null;
  let restoreAsked = false;
  let stopped = false;
  let shuttingDown = false;
  const restarts = [];
  let nextCall = 0;
  const calls = new Map();
  let settle;
  const started = new Promise((resolve) => { settle = resolve; });

  function unavailableReason() {
    if (localReason) return localReason;
    if (stopped) return 'the terminal host stopped';
    if (!child) return 'the terminal host is restarting';
    return hostReason;
  }

  function spawn() {
    hostReason = null;
    const c = fork(HOST, [], { execArgv: [], windowsHide: true });
    child = c;
    c.on('message', (msg) => { if (c === child) onMessage(c, msg); });
    c.on('exit', (code, signal) => { if (c === child) onHostExit(code, signal); });
    c.on('error', () => {});
    c.send({
      t: 'init', config, claudeDir: o.claudeDir, isDefaultDir: o.isDefaultDir, sessionsDir: o.sessionsDir, token, serverUrl,
      saved: config.restore ? o.load?.() ?? null : null,
    });
    if (restoreAsked) call('restore').catch(() => {});
  }

  function onMessage(c, msg) {
    if (msg.t === 'state') {
      hostReason = msg.reason;
      ids = msg.ids;
      terminalIds = msg.terminalIds || [];
      folders = msg.folders || [];
      awaitingTrust = msg.awaitingTrust || [];
      claudeExited = msg.claudeExited || [];
      programStatus = msg.programStatus || {};
      statusSilent = msg.statusSilent || [];
      backendNotice = msg.backendNotice || null;
      settle(hostReason);
      o.onChange?.();
    } else if (msg.t === 'exit') o.onExit?.(msg.id);
    else if (msg.t === 'rekey') o.onRekey?.(msg.from, msg.to);
    else if (msg.t === 'fork') o.onFork?.(msg.id, msg.parent);
    else if (msg.t === 'block') o.onBlock?.(msg.event);
    else if (msg.t === 'save') o.save?.(msg.data);
    else if (msg.t === 'reply') {
      const pending = calls.get(msg.id);
      if (!pending) return;
      calls.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) pending.reject(new Error(msg.error));
      else pending.resolve(msg.value);
    } else if (msg.t === 'ask') answer(c, msg);
  }

  const ASKS = {
    resolveCwd: [o.resolveCwd, null],
    shellRun: [o.shellRun ?? (() => null), null],
    shellBlock: [o.shellBlock ?? (() => null), null],
    knownBlocks: [o.knownBlocks ?? (() => null), null],
    isAllowedFolder: [o.isAllowedFolder, false],
  };

  async function answer(c, msg) {
    const [fn, fallback] = ASKS[msg.op];
    let value;
    try {
      value = await fn(msg.arg);
    } catch {
      value = fallback;
    }
    if (c.connected) c.send({ t: 'answer', id: msg.id, value });
  }

  // The PTYs die with the host, as they do with cck, but not the ones in a terminal backend; a new host resumes terminals.json.
  function onHostExit(code, signal) {
    child = null;
    for (const pending of calls.values()) {
      clearTimeout(pending.timer);
      pending.reject(hostError('the terminal host stopped'));
    }
    calls.clear();
    if (shuttingDown) return;
    console.log(`Terminal host exited (${signal || code})`);
    const lost = ids;
    ids = [];
    terminalIds = [];
    folders = [];
    awaitingTrust = [];
    claudeExited = [];
    programStatus = {};
    statusSilent = [];
    backendNotice = null;
    for (const id of lost) o.onExit?.(id);
    o.onChange?.();
    const now = Date.now();
    while (restarts.length && now - restarts[0] > RESTART_WINDOW_MS) restarts.shift();
    if (restarts.length >= MAX_RESTARTS) {
      stopped = true;
      console.log(`Terminal unavailable: the host stopped ${MAX_RESTARTS} times in ${RESTART_WINDOW_MS / 1000} s`);
      settle(unavailableReason());
      return;
    }
    restarts.push(now);
    setTimeout(() => { if (!shuttingDown) spawn(); }, RESTART_DELAY_MS * restarts.length).unref();
  }

  const call = (op, ...args) => callWithin(CALL_TIMEOUT_MS, op, ...args);

  function callWithin(timeoutMs, op, ...args) {
    const c = child;
    if (!c?.connected) return Promise.reject(hostError(unavailableReason() || 'the terminal host is not running'));
    return new Promise((resolve, reject) => {
      const id = ++nextCall;
      const timer = setTimeout(() => {
        calls.delete(id);
        reject(hostError('the terminal host did not answer'));
      }, timeoutMs);
      calls.set(id, { resolve, reject, timer });
      c.send({ t: 'call', id, op, args });
    });
  }

  function handleUpgrade(req, socket, head) {
    if (refuseUpgrade(req, socket, () => unavailableReason() || net.upgradeVerdict(req))) return;
    // The client sends nothing before the 101, so no byte is lost between the two processes.
    child.send({ t: 'upgrade', method: req.method, url: req.url, headers: req.headers, head: head.toString('base64') }, socket, (err) => {
      if (err) socket.destroy();
    });
  }

  function authorized(providedToken) {
    return tokenMatches(token, providedToken);
  }

  function isRunning(id) {
    return ids.includes(id);
  }

  // False for a terminal left as a plain shell after claude exited, which `dispatch resume` can continue.
  function runsClaude(id) {
    return ids.includes(id) && !claudeExited.includes(id);
  }

  function hasTerminal(terminalId) {
    return terminalIds.includes(terminalId);
  }

  // The host sends these lists from one array of terminals.
  function sessionOfTerminal(terminalId) {
    const at = terminalIds.indexOf(terminalId);
    return at < 0 ? null : ids[at];
  }

  // The folder the session's terminal started in, null with no terminal.
  const folderOf = (id) => folders[ids.indexOf(id)] ?? null;

  async function startNew(msg, extraEnv) {
    if (localReason) return { status: 403, error: localReason };
    return callWithin(START_TIMEOUT_MS, 'startNew', msg, extraEnv);
  }

  async function startResume(id, msg) {
    if (localReason) return { status: 403, error: localReason };
    return callWithin(RESUME_WAIT_MS + START_TIMEOUT_MS, 'startResume', id, msg);
  }

  async function end(id, providedToken) {
    if (!authorized(providedToken)) return 'auth';
    if (localReason) return 'not-found';
    return call('end', id, providedToken);
  }

  async function paste(id, text, submit = false) {
    if (!isRunning(id)) return false;
    return call('paste', id, text, submit).catch(() => false);
  }

  async function submitReply(id, text) {
    if (!isRunning(id)) return 'ended';
    return call('submitReply', id, text);
  }

  async function type(id, from, text, submit = false) {
    if (!isRunning(id)) return false;
    return call('type', id, from, text, submit).catch(() => false);
  }

  function markStatusSeen(id) {
    if (isRunning(id)) call('markStatusSeen', id).catch(() => {});
  }

  function restore() {
    restoreAsked = true;
    if (child) call('restore').catch(() => {});
  }

  function setServerUrl(url) {
    serverUrl = url;
    if (child?.connected) child.send({ t: 'port', url });
  }

  // Terminals started after the change use it; a restarted host gets it with its config.
  function setConptyDll(on) {
    config.conptyDll = !!on;
    if (child?.connected) child.send({ t: 'conptyDll', on: config.conptyDll });
  }

  // The host keeps the shell it resolved; a restarted host resolves it again from config.
  async function setShell(value) {
    if (localReason) return { status: 403, error: localReason };
    const refused = await call('setShell', value);
    if (!refused) config.shellSetting = value;
    return refused;
  }

  // The host's keeper checks the name; a restarted host gets it with its config.
  async function setBackend(value) {
    if (localReason) return { status: 403, error: localReason };
    const refused = await call('setBackend', value);
    if (!refused) config.backend = value;
    return refused;
  }

  // Ends the terminals that a kill of this process leaves running. The ones that may still run stay in the keeper's file.
  const endKept = () => callWithin(END_KEPT_MS, 'endKept');

  // {label, types} of the blocks that the terminal backend can run, null when it is off.
  const blockTypes = () => callWithin(BLOCK_TYPES_MS, 'blockTypes');

  const endBlock = (ref) => call('endBlock', ref);

  // With no host there are no terminals, which the hub's eviction check must still read.
  async function sessions() {
    return child?.connected ? call('sessions') : [];
  }

  async function stats() {
    const c = child;
    return { hostPid: c?.pid ?? null, claudePids: c?.connected ? await call('claudePids') : {} };
  }

  function clientConfig() {
    return clientConfigFor(config, !unavailableReason());
  }

  // Closing the channel is what ends the host, so it ends its PTYs itself.
  function shutdown() {
    shuttingDown = true;
    try { child?.disconnect(); } catch { /* already closed */ }
  }

  if (localReason) settle(localReason);
  else spawn();

  return {
    token, handleUpgrade, clientConfig, unavailableReason, authorized, isRunning, runsClaude, hasTerminal, sessionOfTerminal, folderOf, startNew, startResume, end, paste, submitReply, type, markStatusSeen, restore,
    setServerUrl, setConptyDll, setShell, setBackend, endKept, blockTypes, endBlock, sessions, stats, shutdown, started,
    ids: () => [...ids],
    terminalIds: () => [...terminalIds],
    awaitingTrust: () => [...awaitingTrust],
    programStatus: () => ({ ...programStatus }),
    statusSilent: () => [...statusSilent],
    backendNotice: () => backendNotice,
  };
}

module.exports = { createTerminalClient };
