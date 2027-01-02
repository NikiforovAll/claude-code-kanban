'use strict';

// The terminal's own process, forked by lib/terminal-client.js. It runs the terminal
// service unchanged; cck reaches it only over the IPC channel and ends it by closing that.

const { createTerminalService } = require('./terminal');
const { readLiveSessions, isSessionLive } = require('./live-sessions');
const { whichSync } = require('./open-editor');

let service = null;
let serverUrl = null;
let config = null;
let lastState = null;
let nextAsk = 0;
const asks = new Map();

function send(msg) {
  if (process.connected) process.send(msg);
}

function ask(op, arg) {
  return new Promise((resolve) => {
    const id = ++nextAsk;
    asks.set(id, resolve);
    send({ t: 'ask', id, op, arg });
  });
}

// The service reports every attach and detach too; cck needs only a change of ids or reason.
function pushState() {
  const live = service.list();
  const state = {
    t: 'state',
    reason: service.unavailableReason(),
    ids: live.map((s) => s.id),
    terminalIds: live.map((s) => s.terminalId),
    folders: live.map((s) => s.cwd),
    awaitingTrust: live.filter((s) => s.awaitingTrust).map((s) => s.id),
    claudeExited: live.filter((s) => s.claudeExited).map((s) => s.id),
    programStatus: Object.fromEntries(live.filter((s) => s.programStatus).map((s) => [s.id, s.programStatus])),
    statusSilent: live.filter((s) => s.statusSilent).map((s) => s.id),
    backendNotice: service.backendNotice(),
  };
  const key = JSON.stringify(state);
  if (key === lastState) return;
  lastState = key;
  send(state);
}

function init(msg) {
  serverUrl = msg.serverUrl;
  config = msg.config;
  // Ctrl+C in the hub's terminal reaches this process too, but cck first has to end the kept terminals here.
  if (config.keptFile) for (const sig of ['SIGINT', 'SIGHUP']) process.on(sig, () => {});
  const liveSessions = () => readLiveSessions(msg.sessionsDir);
  service = createTerminalService({
    config,
    // cck checked Host, Origin and exposure before it handed the socket over.
    net: { EXPOSED: false, upgradeVerdict: () => null },
    claudeDir: msg.claudeDir,
    isDefaultDir: msg.isDefaultDir,
    token: msg.token,
    serverUrl: () => serverUrl,
    which: whichSync,
    liveSessions,
    isLiveElsewhere: (id, exceptPid) => isSessionLive(liveSessions(), id, exceptPid),
    resolveCwd: (id) => ask('resolveCwd', id),
    shellRun: (id) => ask('shellRun', id),
    shellBlock: (id) => ask('shellBlock', id),
    knownBlocks: () => ask('knownBlocks'),
    isAllowedFolder: (dir) => ask('isAllowedFolder', dir),
    load: () => msg.saved,
    save: (data) => send({ t: 'save', data }),
    onChange: pushState,
    onExit: (id) => send({ t: 'exit', id }),
    onRekey: (from, to) => send({ t: 'rekey', from, to }),
    onFork: (id, parent) => send({ t: 'fork', id, parent }),
    onBlock: (event) => send({ t: 'block', event }),
  });
  pushState();
}

const CALLS = {
  startNew: (msg, extraEnv) => service.startNew(msg, extraEnv),
  startResume: (id, msg) => service.startResume(id, msg),
  end: (id, token) => service.end(id, token),
  paste: (id, text, submit) => service.paste(id, text, submit),
  submitReply: (id, text) => service.submitReply(id, text),
  type: (id, from, text, submit) => service.type(id, from, text, submit),
  markStatusSeen: (id) => service.markStatusSeen(id),
  restore: () => service.restore(),
  sessions: () => service.list(),
  claudePids: () => service.claudePids(),
  setShell: (value) => service.setShell(value),
  setBackend: (value) => service.setBackend(value),
  endKept: () => service.endKept(),
  blockTypes: () => service.blockTypes(),
  endBlock: (ref) => service.endBlock(ref),
};

async function call(msg) {
  try {
    send({ t: 'reply', id: msg.id, value: await CALLS[msg.op](...msg.args) });
  } catch (e) {
    send({ t: 'reply', id: msg.id, error: e.message });
  }
}

process.on('message', (msg, socket) => {
  if (msg.t === 'init') init(msg);
  else if (msg.t === 'port') serverUrl = msg.url;
  else if (msg.t === 'conptyDll' && config) config.conptyDll = msg.on;
  else if (msg.t === 'upgrade') {
    if (!socket) return;
    service.handleUpgrade({ method: msg.method, url: msg.url, headers: msg.headers }, socket, Buffer.from(msg.head, 'base64'));
  } else if (msg.t === 'call') call(msg);
  else if (msg.t === 'answer') {
    asks.get(msg.id)?.(msg.value);
    asks.delete(msg.id);
  }
});

// cck is gone, so no claude may outlive the board that started it.
process.on('disconnect', () => {
  service?.shutdown();
  process.exit(0);
});
