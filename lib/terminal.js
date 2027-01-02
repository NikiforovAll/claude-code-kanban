'use strict';

// Embedded terminal: one PTY per session id, reached over a WebSocket.
//
// A PTY endpoint turns any gap in the network boundary into code execution as the
// user, so the upgrade passes three independent gates: Host + strict Origin
// (net-guard upgradeVerdict), refusal when the server is exposed, and a per-launch
// token sent in the first message. The token is the only one that stops a
// non-browser local process.
//
// The service runs in its own process (lib/terminal-host.js): cck checks the first two
// gates and hands the upgraded socket over, so no keystroke or output byte waits on
// cck's main thread.

const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isContained } = require('./contain');
const { isPidAlive } = require('./live-sessions');
const priority = require('./priority');
const programStatus = require('./program-status');
const { promptBoxState } = require('./prompt-box');
const { safePty } = require('./safe-pty');
const { withLinks } = require('./terminal-links');
const { mouseEncoding } = require('./terminal-mouse');

const WS_PATH = '/api/terminal/ws';
const LAUNCHER_DIR = path.join(__dirname, '..', 'bin');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODES = new Set(['auto', 'resume', 'shell', 'new', 'pick']);
// Block events of lib/terminal-backends.js. Their text comes from a program, so it goes only over the sockets that have the token.
const FOR_VIEWERS = new Set(['copy', 'notify', 'progress']);
const PICK_POLL_MS = 1000;
const SILENT_PROBE_MS = 3000;
// How long before the PTY a registry entry may claim to have started (clock skew between the two).
const PICK_START_SLACK_MS = 2000;
// A new session's name and worktree reach a shell command line, so they are held to a
// charset that needs no escaping beyond plain quotes. The first character is never '-'.
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/;
const WORKTREE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// Claude Code keeps a list in tasks/<id>/, so the id must stay one path segment.
const TASK_LIST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MODELS = new Set(['fable', 'opus', 'sonnet', 'haiku']);
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
// Extra claude args reach the command line inside plain quotes (quoteArg), so a character
// that ends or expands those quotes in any of the shells is refused.
// biome-ignore lint/suspicious/noControlCharactersInRegex: refuses control characters on purpose
const EXTRA_ARG_RE = /^[^\x00-\x1f\x7f"%]*$/;
const MAX_EXTRA_ARGS = 64;
const MAX_EXTRA_ARG = 4096;
// cck sets these itself, or they would start something other than a new session.
const OWNED_FLAGS = new Set([
  '--session-id', '-n', '--name', '--model', '-w', '--worktree',
  '-r', '--resume', '-c', '--continue', '--fork-session', '-p', '--print',
]);
const MAX_PROMPT = 32 * 1024;
const PROMPT_QUIET_MS = 400;
const SUBMIT_POLL_MS = 1000;
const SUBMIT_AFTER_PASTE_MS = 200;
const SCREEN_SETTLE_MS = 1000;
const SUBMIT_CHECKS = 5;
const SUBMIT_RETRIES = 2;
// The answer lines of Claude Code's folder-trust dialog, current and earlier wording. They tell the
// board the dialog is up; the looser onDialogScreen only holds the prompt back, where a miss is worse.
const TRUST_DIALOG = /Yes, I trust this folder|Do you trust the files in this folder\?/;
// The footer of Claude Code's choice dialogs: folder trust, a new .mcp.json server and the rest.
const DIALOG_SCREEN = /Enter to confirm/;
// Watermarks from https://xtermjs.org/docs/guides/flowcontrol/ — pause the PTY while a
// client lags, so a runaway process cannot grow the socket buffer without bound.
const HIGH_WATER = 128 * 1024;
const LOW_WATER = 16 * 1024;
const HELLO_TIMEOUT_MS = 5000;
const BOOST_TRIES = 30;
const MAX_PAYLOAD = 1024 * 1024;
// Each restored terminal is a full claude process, so they start one at a time.
const RESTORE_GAP_MS = 2000;
// The hub stops cck with `taskkill /f /t`, which can deliver the PTY exits to cck a moment
// before cck itself dies. The delay keeps that teardown out of the saved list.
const SAVE_DELAY_MS = 1000;
const RESTORABLE_MODES = new Set(['resume', 'new']);
// How long startResume waits for claude to show in its registry under the resumed id.
const RESUME_WAIT_MS = 15000;
const RESUME_POLL_MS = 500;
// Quitting claude drops the PTY to its shell, so the PTY's exit cannot tell cck that claude is gone.
const CLAUDE_EXIT_POLL_MS = 5000;
// The size of a PTY no browser has attached to yet; the first attach resizes it.
const HEADLESS_COLS = 120;
const HEADLESS_ROWS = 32;
// The hub hands its children PORT=0 and friends; a dev server started in the terminal
// would otherwise bind a random port, and a nested `claude` would think it runs inside one.
const STRIP_ENV = [
  'PORT', 'HOST', 'ALLOWED_HOSTS', 'CLAUDE_HUB', 'HUB_URL', 'HUB_APP_SETTINGS', 'HUB_MODS', 'HUB_SDK_SERVER', 'HUB_APP_URL', 'HUB_KEPT_TERMINALS', 'CCK_TERMINAL_BACKEND', 'CCK_TERMINAL_SERVER',
  'CCK_TERMINAL', 'CCK_TERMINAL_TOKEN', 'CCK_TERMINAL_SHELL', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT',
  // A cck started from inside Claude Code carries these; a claude that inherits them runs as that
  // session's child and writes no live-session registry entry, which the resume picker relies on.
  'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_PID', 'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_EXECPATH',
  // The parent session's effort level; a terminal session takes its own from settings or --effort.
  'CLAUDE_EFFORT',
  // A shared task list is opt-in per dispatch (taskList), never inherited from cck's own env.
  'CLAUDE_CODE_TASK_LIST_ID',
  // A cck started inside tmux passes these on, and claude then lists its session under a tmux pane it is not in.
  'TMUX', 'TMUX_PANE',
  // Git Bash's login profile rebuilds PATH from this one, which drops what boardEnv puts first.
  'ORIGINAL_PATH',
];

function posInt(v, fallback) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

// CCK_TERMINAL is the hub's `terminal` config block as JSON; flags win over it. HUB_APP_SETTINGS
// carries the board's hub settings at spawn, so restored terminals start on the chosen host.
function readTerminalConfig({ argv = process.argv, env = process.env, getArgValue } = {}) {
  const parseJson = (v) => { try { return JSON.parse(v || '{}') || {}; } catch { return {}; } };
  const cfg = parseJson(env.CCK_TERMINAL);
  const settings = parseJson(env.HUB_APP_SETTINGS);
  return {
    enabled: argv.includes('--enable-terminal') || cfg.enabled === true,
    pinnedShell: getArgValue?.('terminal-shell') || env.CCK_TERMINAL_SHELL || null,
    shellSetting: settings.terminalShell || null,
    shell: (typeof cfg.shell === 'string' && cfg.shell) || null,
    maxSessions: posInt(cfg.maxSessions, 30),
    fontFamily: typeof cfg.fontFamily === 'string' && cfg.fontFamily ? cfg.fontFamily : null,
    fontSize: posInt(cfg.fontSize, 13),
    scrollback: posInt(cfg.scrollback, 5000),
    noFlicker: cfg.noFlicker !== false,
    restore: cfg.restore !== false,
    conptyDll: cfg.conptyDll === true || settings.terminalHost === 'bundled',
    backend: settings.terminalBackend === 'builtin' ? null : settings.terminalBackend || null,
    // CCK_TERMINAL_BACKEND=off leaves terminal backends out of a board that they keep from starting.
    keptFile: env.CCK_TERMINAL_BACKEND === 'off' ? null : env.HUB_KEPT_TERMINALS || null,
    publicUrl: env.HUB_APP_URL || null,
    backendServer: (typeof cfg.server === 'string' && cfg.server) || env.CCK_TERMINAL_SERVER || null,
  };
}

// The hub's Terminal shell setting. `default` defers to terminal.shell.
const SETTING_SHELLS = new Set(
  require('../hub-app.json').settings.find((s) => s.key === 'terminalShell').options.map((o) => o.value).filter((v) => v !== 'default'),
);

function settingShell(value) {
  return SETTING_SHELLS.has(value) ? value : null;
}

// --terminal-shell and CCK_TERMINAL_SHELL, then the hub setting, then terminal.shell; null is the platform default.
function effectiveShell(config) {
  return config.pinnedShell || settingShell(config.shellSetting) || config.shell || null;
}

// Git for Windows ships two bash.exe files; bin\ is the launcher that sets up the MSYS environment.
const GIT_BASH_RE = /[\\/]Git[\\/](usr[\\/])?bin[\\/]bash\.exe$/i;

function shellFamily(shell) {
  if (GIT_BASH_RE.test(shell)) return 'gitbash';
  const base = path.basename(shell).toLowerCase().replace(/\.exe$/, '');
  if (base === 'pwsh' || base === 'powershell') return 'pwsh';
  if (base === 'cmd') return 'cmd';
  return 'posix';
}

function findGitBash(which, env) {
  const git = which('git');
  const candidates = [
    git && path.join(path.dirname(path.dirname(git)), 'bin', 'bash.exe'),
    env.ProgramFiles && path.join(env.ProgramFiles, 'Git', 'bin', 'bash.exe'),
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

// `value` is `gitbash`, a program name looked up on PATH (pwsh, cmd, zsh), or a path.
// Unset means the platform default. Throws when the named shell cannot be found.
function resolveShell(value, which, platform = process.platform, env = process.env) {
  if (!value) {
    if (platform === 'win32') return which('pwsh') || which('powershell') || 'powershell.exe';
    return env.SHELL || '/bin/sh';
  }
  // which() appends PATHEXT itself, so a bare `cmd.exe` would never match.
  const name = /[\\/]/.test(value) ? value : value.replace(/\.exe$/i, '');
  const found = name.toLowerCase() === 'gitbash' ? findGitBash(which, env) : which(name);
  if (!found) throw new Error(`terminal shell "${value}" not found`);
  return found;
}

// claudeArgs is null for a plain shell. Its items are fixed flags, a validated UUID, or
// values that passed NAME_RE / WORKTREE_RE / EXTRA_ARG_RE. Those hold no " or %, so cmd's
// double quotes hold them, and quotePrompt escapes the ' a path such as O'Brien can carry.
function quoteArg(arg, family) {
  if (/^[A-Za-z0-9._-]+$/.test(arg)) return arg;
  return family === 'cmd' ? `"${arg}"` : quotePrompt(arg, family);
}

// Free text, unlike quoteArg's input. Inside single quotes pwsh only reads a quote mark (it
// counts the typographic ones too) and POSIX shells read nothing, so doubling or closing
// around the quote is enough. cmd has no quoting that holds % and ", so start() refuses it.
function quotePrompt(text, family) {
  if (family === 'pwsh') return `'${text.replace(/['‘’‚‛]/g, '$&$&')}'`;
  return `'${text.replace(/'/g, "'\\''")}'`;
}

// The prompt goes first: -w takes an optional value, so a prompt after it would become the worktree name.
function claudeCommand(shell, claudeArgs, prompt) {
  const family = shellFamily(shell);
  const args = claudeArgs.map((a) => quoteArg(a, family));
  return ['claude', ...(prompt ? [quotePrompt(prompt, family)] : []), ...args].join(' ');
}

function shellArgs(shell, claudeArgs) {
  const family = shellFamily(shell);
  if (!claudeArgs) return family === 'pwsh' ? ['-NoLogo'] : family === 'gitbash' ? ['--login', '-i'] : [];
  const cmd = claudeCommand(shell, claudeArgs);
  if (family === 'pwsh') return ['-NoLogo', '-NoExit', '-Command', cmd];
  if (family === 'cmd') return ['/k', cmd];
  if (family === 'gitbash') return ['--login', '-i', '-c', `${cmd}; exec bash --login -i`];
  // $0 is the shell itself (the argument after the script), so exiting claude
  // lands in an interactive shell of the same kind.
  return ['-c', `${cmd}; exec "$0"`, shell];
}

function claudeArgsFor(mode, id, spec) {
  if (mode === 'shell') return null;
  if (mode === 'pick') return ['--resume'];
  if (mode === 'new') {
    // claude takes --session-id with --resume only together with --fork-session.
    const fork = spec.forkOf ? ['--resume', spec.forkOf, '--fork-session'] : [];
    // A plain resume keeps the transcript's id, so the PTY's own id is not passed on.
    const own = spec.resume ? ['--resume', spec.resume] : ['--session-id', id];
    const args = [...fork, ...own, ...(spec.extraArgs || [])];
    if (spec.name) args.push('--name', spec.name);
    if (spec.model) args.push('--model', spec.model);
    if (spec.effort) args.push('--effort', spec.effort);
    // Last, because its value is optional and a following flag must not be taken for it.
    if (spec.worktree === true) args.push('-w');
    else if (spec.worktree) args.push('-w', spec.worktree);
    return args;
  }
  return ['--resume', id, ...(spec?.extraArgs || [])];
}

function extraArgsError(args) {
  if (!Array.isArray(args) || args.length > MAX_EXTRA_ARGS) return `claude args (at most ${MAX_EXTRA_ARGS})`;
  for (const a of args) {
    if (typeof a !== 'string' || a.length > MAX_EXTRA_ARG || !EXTRA_ARG_RE.test(a)) return 'claude arg: no double quotes, % or control characters';
    const flag = a.split('=')[0];
    if (OWNED_FLAGS.has(flag)) return `claude arg: cck sets ${flag}`;
  }
  return null;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips ESC on purpose
const ESC_RE = /\x1b/g;
function expandTilde(p, home = os.homedir()) {
  return (path.sep === '\\' ? /^~(?=$|[\\/])/ : /^~(?=$|\/)/).test(p) ? path.join(home, p.slice(1)) : p;
}

// A folder typed in the new-session dialog may start with ~; a relative one would resolve
// against the board's own cwd, so it is refused.
function expandFolder(dir, home = os.homedir()) {
  if (typeof dir !== 'string' || !dir.trim()) return null;
  const full = expandTilde(dir.trim(), home);
  return path.isAbsolute(full) ? path.resolve(full) : null;
}

const promptOf = (msg, strip) => (typeof msg.prompt === 'string' ? msg.prompt.replace(strip, '').trim() : '');
const validTaskList = (v) => !v || (typeof v === 'string' && TASK_LIST_RE.test(v));

// Returns the new-session options from a hello, or a string naming the bad field.
function parseNewSpec(msg) {
  const forkOf = msg.forkOf ?? null;
  if (forkOf !== null && (typeof forkOf !== 'string' || !UUID_RE.test(forkOf))) return 'session to fork';
  const resume = msg.resume ?? null;
  if (resume !== null && (typeof resume !== 'string' || !UUID_RE.test(resume) || forkOf)) return 'session to resume';
  if (!forkOf && (typeof msg.cwd !== 'string' || !msg.cwd)) return 'folder';
  const name = typeof msg.name === 'string' ? msg.name.trim() : '';
  if (name && !NAME_RE.test(name)) return 'name';
  const worktree = msg.worktree ?? false;
  if (typeof worktree !== 'boolean' && !(typeof worktree === 'string' && WORKTREE_RE.test(worktree))) return 'worktree name';
  const model = msg.model || null;
  if (model && !MODELS.has(model)) return 'model';
  const effort = msg.effort || null;
  if (effort && !EFFORTS.has(effort)) return 'effort';
  const taskList = msg.taskList || null;
  if (!validTaskList(taskList)) return 'task list id';
  const edit = msg.edit === true;
  // ESC so a prompt cannot carry terminal sequences; on a shell line (edit) every control
  // character but tab and line breaks, since it could act as a key (Ctrl+C, Ctrl+U) instead of text.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strips control characters on purpose
  const strip = edit ? /[\x00-\x08\x0b-\x1f\x7f]/g : ESC_RE;
  const prompt = promptOf(msg, strip);
  if (prompt.length > MAX_PROMPT) return 'prompt';
  const extraArgs = msg.extraArgs ?? [];
  const bad = extraArgsError(extraArgs);
  if (bad) return bad;
  if (forkOf && worktree) return 'worktree: a fork runs in its parent session folder';
  const restore = msg.restore !== false;
  return { cwd: forkOf ? null : msg.cwd, forkOf, resume, name: name || null, worktree, model, effort, taskList, prompt: prompt || null, extraArgs, edit, restore };
}

// The options of a resume that a caller with no socket starts, or a string naming the bad field.
function parseResumeSpec(msg) {
  const prompt = promptOf(msg, ESC_RE);
  if (prompt.length > MAX_PROMPT) return 'prompt';
  const taskList = msg.taskList || null;
  if (!validTaskList(taskList)) return 'task list id';
  const extraArgs = msg.extraArgs ?? [];
  const bad = extraArgsError(extraArgs);
  if (bad) return bad;
  return { prompt: prompt || null, taskList, extraArgs };
}

function samePath(a, b) {
  return isContained(a, b) && isContained(b, a);
}

// The registry entry of the claude a pick PTY started: same folder, started no earlier than the PTY.
function findPickProcess(live, pty, claimed) {
  return live.find(
    (l) => l.pid && !claimed.has(l.pid) && l.startedAt >= pty.startedAt - PICK_START_SLACK_MS && samePath(l.cwd, pty.cwd),
  )?.pid;
}

function screenText(term) {
  const buf = term.buffer.active;
  const lines = [];
  for (let i = 0; i < term.rows; i++) {
    const line = buf.getLine(buf.viewportY + i);
    if (line) lines.push(line.translateToString(true));
  }
  return lines.join('\n');
}

// The env of a process the board starts for the user: a terminal, an add-on's server.
// CCK_URL pins the CLI and the doorbell mod to this board: two boards on one config dir share
// one server.json, and the last one started owns it. LAUNCHER_DIR leads PATH so the CLI is this
// board's, not an older global install, and skips npm's slower shim.
function boardEnv(cckUrl) {
  const env = { ...process.env };
  for (const k of STRIP_ENV) delete env[k];
  if (cckUrl) env.CCK_URL = cckUrl;
  else delete env.CCK_URL;
  // Windows spells it Path, and this copy of process.env is case-sensitive.
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[pathKey] = [LAUNCHER_DIR, env[pathKey]].filter(Boolean).join(path.delimiter);
  return env;
}

// Claude Code keeps .claude.json beside ~/.claude when CLAUDE_CONFIG_DIR is unset but
// inside the dir when set, so the default dir must stay unset, not be spelled out.
// CCK_TERMINAL_ID names the terminal the show tool posts to.
function ptyEnv({ claudeDir, isDefaultDir, noFlicker, cckUrl, terminalId }) {
  const env = boardEnv(cckUrl);
  // Claude Code reports TERM_PROGRAM as the metrics attribute terminal_type.
  env.TERM_PROGRAM = process.env.CLAUDE_HUB ? 'claude-code-hub' : 'claude-code-kanban';
  delete env.TERM_PROGRAM_VERSION;
  if (isDefaultDir) delete env.CLAUDE_CONFIG_DIR;
  else env.CLAUDE_CONFIG_DIR = claudeDir;
  if (terminalId) env.CCK_TERMINAL_ID = terminalId;
  else delete env.CCK_TERMINAL_ID;
  // xterm.js #5801: a clear inside a synchronized-output block jumps the viewport.
  if (noFlicker) env.CLAUDE_CODE_NO_FLICKER = '1';
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  // Claude Code draws OSC 8 links only for terminals it knows; the frame's xterm.js opens them.
  env.FORCE_HYPERLINK = '1';
  return env;
}

function tokenMatches(expected, given) {
  if (typeof given !== 'string') return false;
  const a = crypto.createHash('sha256').update(expected).digest();
  const b = crypto.createHash('sha256').update(given).digest();
  return crypto.timingSafeEqual(a, b);
}

function clampDim(v, fallback) {
  const n = Number(v);
  return Number.isInteger(n) ? Math.min(500, Math.max(2, n)) : fallback;
}

// Destroying right after write can reset the connection before the response is sent (seen on Windows).
function refuse(socket, status, reason) {
  socket.once('finish', () => socket.destroy());
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${reason}\n`);
}

function localUnavailableReason(config, net) {
  if (!config.enabled) return 'disabled';
  if (net.EXPOSED) return 'refused while listening on a non-loopback address';
  return null;
}

function refuseUpgrade(req, socket, reasonFor) {
  let pathname;
  try { pathname = new URL(req.url, 'http://x').pathname; } catch { pathname = ''; }
  if (pathname !== WS_PATH) {
    refuse(socket, '404 Not Found', 'no such endpoint');
    return true;
  }
  const reason = reasonFor();
  if (reason) refuse(socket, '403 Forbidden', reason);
  return !!reason;
}

function clientConfigFor(config, available) {
  return {
    available,
    fontFamily: config.fontFamily,
    fontSize: config.fontSize,
    scrollback: config.scrollback,
    maxSessions: config.maxSessions,
  };
}

function killTrees(pids) {
  if (process.platform !== 'win32') return;
  spawnSync('taskkill', ['/f', '/t', ...pids.flatMap((pid) => ['/pid', String(pid)])], { windowsHide: true, stdio: 'ignore' });
}

/**
 * @param {object} o
 * @param {ReturnType<typeof readTerminalConfig>} o.config
 * @param {{EXPOSED: boolean, upgradeVerdict: (req: any) => string|null}} o.net
 * @param {string} o.claudeDir
 * @param {boolean} o.isDefaultDir
 * @param {(id: string) => string|null|Promise<string|null>} o.resolveCwd  null = unknown session
 * @param {(id: string, exceptPid?: number) => boolean} o.isLiveElsewhere
 * @param {(dir: string) => boolean|Promise<boolean>} o.isAllowedFolder  where a new session may start
 * @param {(id: string) => string|null|Promise<string|null>} [o.shellRun]  a command a new shell-mode PTY types and runs
 * @param {() => {pid: number|null, sessionId: string, cwd: string|null, startedAt: number}[]} o.liveSessions
 *   claude's live-session registry, read fresh
 * @param {(cmd: string) => string|null} o.which
 * @param {string} [o.token]
 * @param {() => void} [o.onChange]  a terminal started, ended or moved to another session id
 * @param {(from: string, to: string) => void} [o.onRekey]  a terminal moved to another session id
 * @param {(id: string, parent: string) => void} [o.onFork]  a terminal started a fork of the parent session
 * @param {() => {sessions?: string[], taskLists?: Object<string, string>}|null} [o.load]  the saved list, read when config.restore is on
 * @param {(data: {sessions: string[], taskLists?: Object<string, string>}) => void} [o.save]  the session ids to resume on the next start, and the shared task list of each that has one
 * @param {typeof import('./terminal-backends').createKeeper} [o.createKeeper]  stands in for the real one in tests
 * @param {object} [o.pty]  stands in for @lydell/node-pty in tests; its killTrees(pids) and priority {raise, restore}, if any, replace the real ones
 */
function createTerminalService(o) {
  const { config, net } = o;
  if (config.enabled) priority.raise();
  const token = o.token || crypto.randomBytes(32).toString('hex');
  const sessions = new Map();
  const opening = new Map();
  let pty = null;
  let loadError = null;
  let wss = null;
  let Headless = null;
  let Serialize = null;
  let shell = null;
  let shuttingDown = false;
  let resuming = false;
  let saveTimer = null;
  let lastSaved = null;
  const saveDelayMs = o.saveDelayMs ?? SAVE_DELAY_MS;
  const restoreGapMs = o.restoreGapMs ?? RESTORE_GAP_MS;
  const exitPollMs = o.exitPollMs ?? CLAUDE_EXIT_POLL_MS;
  const submitPollMs = o.submitPollMs ?? SUBMIT_POLL_MS;
  const promptQuietMs = o.promptQuietMs ?? PROMPT_QUIET_MS;
  const resumeWaitMs = o.resumeWaitMs ?? RESUME_WAIT_MS;
  const resumePollMs = o.resumePollMs ?? RESUME_POLL_MS;
  const pidAlive = o.isPidAlive || isPidAlive;
  const killPidTrees = o.pty?.killTrees || killTrees;
  const ptyPriority = o.pty?.priority || priority;
  const exitTimer = setInterval(checkExits, exitPollMs);
  exitTimer.unref();
  // Read before any terminal starts, so the first save keeps the ids still waiting to restore.
  const savedState = config.restore ? o.load?.() : null;
  const saved = savedState?.sessions;
  const restoreQueue = Array.isArray(saved) ? saved.filter((id) => typeof id === 'string' && UUID_RE.test(id)) : [];
  // The hub's log has no timestamps, and a terminal that leaves the saved list is not restored
  // on the next start, so each one is logged with the time and the reason.
  let savedIds = new Set(restoreQueue);
  const dropReasons = new Map();
  const writeLog = o.log || console.log;
  const log = (msg) => writeLog(`${new Date().toISOString()} ${msg}`);
  // A resumed claude gets back the shared task list it was started with.
  const savedTaskLists = {};
  for (const [id, list] of Object.entries(savedState?.taskLists || {})) {
    if (restoreQueue.includes(id) && typeof list === 'string' && TASK_LIST_RE.test(list)) savedTaskLists[id] = list;
  }
  // A resumed terminal keeps its id, so its show card keeps its posts.
  const savedTerminalIds = {};
  for (const [id, terminalId] of Object.entries(savedState?.terminalIds || {})) {
    if (restoreQueue.includes(id) && typeof terminalId === 'string' && UUID_RE.test(terminalId)) savedTerminalIds[id] = terminalId;
  }

  // Terminals whose program runs outside this process. Null under no hub: nothing then says where the records go.
  const keeper = config.enabled && config.keptFile
    ? (o.createKeeper || require('./terminal-backends').createKeeper)({
      file: config.keptFile, stableUrl: !!config.publicUrl, server: config.backendServer, strip: [...STRIP_ENV, 'CLAUDE_CONFIG_DIR'], which: o.which, log, onNotice: () => o.onChange?.(), adopt,
      onGone: (terminalId, record) => resumeLater({ ...record, terminalId }),
      knownBlocks: async () => (await o.knownBlocks?.()) ?? null, onBlock,
    })
    : null;
  keeper?.setBackend(config.backend);

  // Lazy and optional: a missing prebuilt or shell must hide the feature, not crash cck.
  function load() {
    if (pty || loadError) return !!pty;
    try {
      shell = resolveShell(effectiveShell(config), o.which);
    } catch (e) {
      loadError = e.message;
      return false;
    }
    try {
      pty = o.pty || require('@lydell/node-pty');
      ({ Terminal: Headless } = require('@xterm/headless'));
      ({ SerializeAddon: Serialize } = require('@xterm/addon-serialize'));
      const { WebSocketServer } = require('ws');
      wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });
    } catch (e) {
      pty = null;
      loadError = `terminal backend failed to load: ${e.message}`;
    }
    return !!pty;
  }

  function unavailableReason() {
    return localUnavailableReason(config, net) || (load() ? null : loadError);
  }

  // The hub's Terminal shell setting: terminals started after the change use it. A shell that is
  // not found is refused and the current one kept; a load that failed on the shell alone retries.
  function setShell(value) {
    if (value !== 'default' && !settingShell(value)) return { status: 400, error: `unknown terminal shell "${value}"` };
    if (config.pinnedShell) return value === 'default' ? null : { status: 409, error: 'the shell is set by --terminal-shell or CCK_TERMINAL_SHELL' };
    let resolved;
    try {
      resolved = resolveShell(effectiveShell({ ...config, shellSetting: value }), o.which);
    } catch (e) {
      return { status: 400, error: e.message };
    }
    config.shellSetting = value;
    if (pty) shell = resolved;
    else if (loadError) {
      loadError = null;
      changed();
    }
    return null;
  }

  function changed() {
    syncKept();
    scheduleSave();
    o.onChange?.();
  }

  function scheduleSave() {
    if (!o.save || shuttingDown || saveTimer) return;
    saveTimer = setTimeout(saveState, saveDelayMs);
    saveTimer.unref();
  }

  function saveState() {
    saveTimer = null;
    const ids = new Set(restoreQueue);
    const taskLists = {};
    const terminalIds = {};
    for (const id of restoreQueue) {
      if (savedTaskLists[id]) taskLists[id] = savedTaskLists[id];
      if (savedTerminalIds[id]) terminalIds[id] = savedTerminalIds[id];
    }
    for (const s of sessions.values()) {
      if (s.ended || s.claudeExitedAt || !RESTORABLE_MODES.has(s.mode) || !s.restore) continue;
      ids.add(s.id);
      if (s.taskList) taskLists[s.id] = s.taskList;
      terminalIds[s.id] = s.terminalId;
    }
    for (const id of savedIds) {
      if (!ids.has(id)) log(`Terminal ${id} left the restore list: ${dropReasons.get(id) || 'reason not recorded'}`);
    }
    savedIds = ids;
    dropReasons.clear();
    const data = {
      sessions: [...ids],
      ...(Object.keys(taskLists).length && { taskLists }),
      ...(Object.keys(terminalIds).length && { terminalIds }),
    };
    const json = JSON.stringify(data);
    if (json === lastSaved) return;
    lastSaved = json;
    o.save(data);
  }

  // Starts `claude --resume` for each terminal open when cck last stopped, headless like
  // startNew. A session that runs elsewhere or lost its transcript is dropped.
  // Kept terminals come back first, and their sessions leave the list.
  async function restore() {
    if ((!keeper && !restoreQueue.length) || unavailableReason()) return;
    if (keeper) await keeper.attach();
    resumeQueued();
  }

  function resumeQueued() {
    if (!restoreQueue.length || resuming) return;
    resuming = true;
    log(`Restoring ${restoreQueue.length} terminal(s): ${restoreQueue.join(', ')}`);
    const next = async () => {
      while (restoreQueue.length && !shuttingDown) {
        const id = restoreQueue.shift();
        if (sessions.has(id)) continue;
        if (o.isLiveElsewhere(id)) {
          dropReasons.set(id, 'not restored, claude runs it outside this board');
          continue;
        }
        const r = await start(id, 'resume', {}, HEADLESS_COLS, HEADLESS_ROWS);
        if (!r.error) break;
        dropReasons.set(id, `not restored, ${r.error}`);
        log(`Could not restore terminal ${id}: ${r.error}`);
      }
      scheduleSave();
      if (restoreQueue.length && !shuttingDown) setTimeout(next, restoreGapMs).unref();
      else resuming = false;
    };
    next();
  }

  function send(ws, msg) {
    if (ws.readyState === 1) ws.send(JSON.stringify(msg));
  }

  function sendOutput(ws, buf) {
    ws.unacked += buf.length;
    ws.send(buf);
  }

  function updateFlow(s) {
    let lagging = false;
    let drained = true;
    for (const ws of s.sockets) {
      if (ws.unacked > HIGH_WATER) lagging = true;
      if (ws.unacked > LOW_WATER) drained = false;
    }
    if (lagging && !s.paused) { s.paused = true; s.pty.pause(); }
    else if (drained && s.paused) { s.paused = false; s.pty.resume(); }
  }

  // Waits for claude to turn on bracketed paste (its input box is live), then for the
  // screen to settle. A folder-trust question also takes input, and Enter there would
  // answer it, so the prompt waits for as long as that question is on screen. Once it is
  // answered, claude turns paste off and redraws for seconds; text sent then is lost.
  function bracketed(text) {
    return `\x1b[200~${text.replace(/\r?\n/g, '\r')}\x1b[201~`;
  }

  // The folder and session names show on claude's main screen, so a "trust" in them is not the dialog.
  function onDialogScreen(s, text = screenText(s.term)) {
    if (DIALOG_SCREEN.test(text)) return true;
    for (const own of [path.basename(s.cwd), s.name]) if (own) text = text.split(own).join('');
    return /\btrust\b/i.test(text);
  }

  // Checked only while the session's first prompt waits, so it ends for good once the prompt is sent.
  function setAwaitingTrust(s, on) {
    if (s.awaitingTrust === on) return;
    s.awaitingTrust = on;
    changed();
  }

  // `submit` is claude's prompt: wait for its input box, then press Enter. Without it the text
  // is the claude command typed at the shell prompt once the shell's startup output settles,
  // and Enter is left to the user; bracketed paste keeps a prompt's line breaks from running
  // the command early (checked in Git Bash and pwsh).
  // `run` is a one-line command for the shell itself, typed plain and run with Enter, since cmd
  // knows no bracketed paste.
  // `ready` holds the text back while it answers false.
  function queueText(s, raw, submit, run = false, ready = null) {
    let armed = !submit;
    let timer = null;
    const text = run ? `${raw}\r` : bracketed(raw);
    const fire = () => {
      if (s.exited || s.ended) return;
      if (ready && !ready()) {
        if (s.claudeExitedAt) s.onOutput = null;
        else timer = setTimeout(fire, promptQuietMs);
        return;
      }
      const shown = submit && screenText(s.term);
      // A resumed or forked session shows its old conversation, where the loose "trust" test would hold the prompt for good.
      const dialog = submit && (ready ? DIALOG_SCREEN.test(shown) || TRUST_DIALOG.test(shown) : onDialogScreen(s, shown));
      if (dialog) return setAwaitingTrust(s, TRUST_DIALOG.test(shown));
      setAwaitingTrust(s, false);
      s.onOutput = null;
      s.pty.write(text);
      if (submit) setTimeout(() => submitPrompt(s), 100);
    };
    s.onOutput = (data) => {
      if (submit) {
        const on = data.lastIndexOf('\x1b[?2004h');
        const off = data.lastIndexOf('\x1b[?2004l');
        if (on !== off) armed = on > off;
      }
      clearTimeout(timer);
      if (!armed) return;
      timer = setTimeout(fire, promptQuietMs);
    };
  }

  // claude sometimes drops the Enter after the paste and leaves the prompt typed but not sent.
  // It bumps statusUpdatedAt in its registry entry when a turn starts, so while the entry stays
  // idle and older than the Enter, Enter is pressed again. Only an idle entry gets it: a turn
  // that started can show a permission dialog, and Enter there would pick its default.
  function submitPrompt(s) {
    if (s.exited) return;
    let at = Date.now();
    let checks = 0;
    let retries = 0;
    s.pty.write('\r');
    s.submitTimer = setInterval(() => {
      const entry = ownEntry(o.liveSessions(), s, s.startedAt);
      const unsent = !s.exited && entry?.status === 'idle' && typeof entry.statusUpdatedAt === 'number' && entry.statusUpdatedAt < at;
      if (!unsent || (++checks === SUBMIT_CHECKS && retries === SUBMIT_RETRIES)) return clearInterval(s.submitTimer);
      if (checks < SUBMIT_CHECKS) return;
      checks = 0;
      retries++;
      at = Date.now();
      s.pty.write('\r');
    }, submitPollMs);
    s.submitTimer.unref();
  }

  // The process a viewer types into: claude, found through its registry entry, or the shell.
  function inputPid(s, registry) {
    if (s.mode === 'shell') return s.pty.pid;
    if (s.claudeExitedAt) return null;
    if (s.claudePid || s.mode === 'pick') return s.claudePid;
    const live = registry || o.liveSessions();
    s.claudePid = ownEntry(live, s, s.startedAt)?.pid;
    return s.claudePid;
  }

  // Claude deletes its registry entry on exit, and a crash leaves one with a dead pid. A terminal
  // with no pid yet is still starting. Matching by pid keeps a /clear or /resume, which rewrite
  // the entry's sessionId, from reading as an exit.
  function checkExits() {
    const watched = [...sessions.values()].filter((s) => !s.exited && !s.ended && s.mode !== 'shell');
    if (!watched.length) return;
    const live = o.liveSessions();
    let moved = false;
    for (const s of watched) {
      if (s.claudeExitedAt) {
        const back = ownEntry(live, s, s.claudeExitedAt);
        if (!back || !pidAlive(back.pid)) continue;
        s.claudeExitedAt = null;
        s.claudePid = back.pid;
        moved = true;
        continue;
      }
      const had = s.claudePid;
      const pid = inputPid(s, live);
      // An edit terminal starts claude whenever the user presses Enter, after syncBoost stopped looking.
      if (pid && pid !== had) syncBoost(s);
      if (!pid) continue;
      const entry = live.find((l) => l.pid === pid);
      if (entry && pidAlive(pid)) {
        if (entry.sessionId !== s.id && s.mode !== 'pick' && !s.resumeOf) followSession(s, entry.sessionId);
        continue;
      }
      s.claudeExitedAt = Date.now();
      s.claudePid = null;
      dropReasons.set(s.id, `claude exited (pid ${pid}), its shell still runs`);
      s.status.dropTransient();
      moved = true;
    }
    if (moved) changed();
    else syncKept();
  }

  // A resumed transcript keeps its own id, which is not the PTY's.
  function ownEntry(live, s, since) {
    const sid = s.resumeOf || s.id;
    return live.find((l) => l.pid && l.sessionId === sid && l.startedAt >= since - PICK_START_SLACK_MS);
  }

  // claude writes its registry entry a moment after it starts, so the pid is polled for.
  function syncBoost(s) {
    const want = s.sockets.size > 0 && !s.exited;
    if (want && !s.boost) {
      if (s.boostTimer) return;
      let tries = 0;
      const tryBoost = () => {
        const pid = inputPid(s);
        if (!pid && ++tries < BOOST_TRIES) return;
        clearInterval(s.boostTimer);
        s.boostTimer = null;
        if (!pid) return;
        const before = ptyPriority.raise(pid);
        s.boost = { pid, before };
      };
      s.boostTimer = setInterval(tryBoost, PICK_POLL_MS);
      tryBoost();
    } else if (!want) {
      clearInterval(s.boostTimer);
      s.boostTimer = null;
      if (s.boost && s.boost.before !== null && !s.exited) ptyPriority.restore(s.boost.pid, s.boost.before);
      s.boost = null;
    }
  }

  // Windows' own ConPTY swallows OSC 10/11 color queries and drops OSC replies on input, so apps such as
  // hunk cannot read the theme. The ConPTY that node-pty ships passes both; a spawn it fails falls back.
  function spawnPty(args, opts) {
    const opened = openPty(args, opts);
    safePty(opened.proc);
    return opened;
  }

  function openPty(args, opts) {
    if (process.platform !== 'win32') return { proc: pty.spawn(shell, args, opts), systemConpty: false };
    if (config.conptyDll) {
      try {
        return { proc: pty.spawn(shell, args, { ...opts, useConptyDll: true }), systemConpty: false };
      } catch (e) {
        console.log(`Bundled ConPTY failed, using the system one: ${e.message}`);
      }
    }
    return { proc: pty.spawn(shell, args, opts), systemConpty: true };
  }

  function launchOf({ id, mode, cwd: cwdCandidate, cols, rows, spec, extraEnv }, cckUrl) {
    const cwd = cwdCandidate && fs.existsSync(cwdCandidate) ? cwdCandidate : os.homedir();
    const terminalId = savedTerminalIds[id] || crypto.randomUUID();
    const env = { ...ptyEnv({ claudeDir: o.claudeDir, isDefaultDir: o.isDefaultDir, noFlicker: config.noFlicker, cckUrl, terminalId }), ...extraEnv };
    const taskList = spec?.taskList || savedTaskLists[id] || null;
    if (taskList) env.CLAUDE_CODE_TASK_LIST_ID = taskList;
    // Git Bash's login profile cds to $HOME unless this is set.
    if (shellFamily(shell) === 'gitbash') env.CHERE_INVOKING = '1';
    const claudeArgs = claudeArgsFor(mode, id, spec);
    const session = {
      id, terminalId, mode, cwd, name: spec?.name || null, worktree: spec?.worktree || false, taskList, edit: !!spec?.edit,
      forkOf: spec?.forkOf || null, resumeOf: spec?.resume || null, restore: spec?.restore !== false, prompted: !!spec?.prompt, startedAt: Date.now(),
    };
    return { terminalId, file: shell, args: shellArgs(shell, spec?.edit ? null : claudeArgs), claudeArgs, cwd, env, cols, rows, session };
  }

  function spawnSession(request) {
    const launch = launchOf(request, o.serverUrl?.());
    const { args, cwd, env, cols, rows } = launch;
    return startSession(request.spec, launch, spawnPty(args, { name: 'xterm-256color', cols, rows, cwd, env }));
  }

  // Null when no backend takes the terminal. One that is not restored is not kept either.
  async function openKept(request) {
    if (!keeper?.active() || request.spec?.restore === false) return null;
    const launch = launchOf(request, config.publicUrl);
    const proc = await keeper.open(launch, recordOf(launch.session));
    return proc && { proc, launch };
  }

  // What brings a kept terminal back as it was.
  const RECORD_FIELDS = ['id', 'mode', 'cwd', 'name', 'worktree', 'taskList', 'edit', 'forkOf', 'resumeOf', 'restore', 'prompted', 'startedAt', 'claudePid', 'claudeExitedAt'];
  const recordOf = (s) => Object.fromEntries(RECORD_FIELDS.map((k) => [k, s[k] ?? null]));

  function syncKept() {
    if (!keeper || shuttingDown) return;
    keeper.updateAll([...sessions.values()].filter((s) => !s.ended && !s.exited && keeper.isKept(s.terminalId, s.pty)).map((s) => [s.terminalId, recordOf(s)]));
  }

  // The keeper gives back its terminals in one go, so they share one read of the live sessions.
  let adoptLive = null;

  // False closes the terminal: its session runs in a newer one, or claude is gone from it and restore() resumes it.
  function adopt(terminalId, record, proc) {
    if (shuttingDown || sessions.has(record.id) || !load()) return false;
    if (!adoptLive) queueMicrotask(() => { adoptLive = null; });
    adoptLive ??= o.liveSessions();
    const running = !record.claudePid || adoptLive.some((l) => l.pid === record.claudePid && pidAlive(l.pid));
    const queued = restoreQueue.indexOf(record.id);
    if (!running && !record.claudeExitedAt && queued >= 0) return false;
    if (queued >= 0) restoreQueue.splice(queued, 1);
    addSession({ ...record, terminalId }, { proc, systemConpty: false }, proc.cols, proc.rows);
    return true;
  }

  function startSession(spec, launch, opened) {
    const s = addSession(launch.session, opened, launch.cols, launch.rows);
    if (s.forkOf) o.onFork?.(s.id, s.forkOf);
    if (s.edit) queueText(s, claudeCommand(shell, launch.claudeArgs, spec.prompt), false);
    else if (spec?.prompt) queueText(s, spec.prompt, true, false, s.mode === 'resume' || s.forkOf ? () => !!inputPid(s) && pidAlive(s.claudePid) : null);
    else if (spec?.run) queueText(s, spec.run, false, true);
    return s;
  }

  function addSession(fields, { proc, systemConpty }, cols, rows) {
    const term = new Headless({ cols, rows, scrollback: config.scrollback, allowProposedApi: true });
    const serializer = new Serialize();
    serializer.activate(withLinks(term));
    const s = {
      ...fields, pty: proc, term, serializer, unparsed: [], sockets: new Set(), exited: false, ended: false, paused: false, onOutput: null, awaitingTrust: false,
      status: programStatus.createProgramStatus(), systemConpty, scanQuery: programStatus.createQueryScanner(), repliedAhead: 0, inputAt: 0,
    };
    watchProgramStatus(s);
    if (s.mode === 'pick') watchPick(s);

    proc.onData((data) => {
      answerQueries(s, data);
      s.unparsed.push(data);
      term.write(data, () => s.unparsed.shift());
      if (s.onOutput) s.onOutput(data);
      if (!s.sockets.size) return;
      const buf = Buffer.from(data, 'utf8');
      for (const ws of s.sockets) if (ws.readyState === 1) sendOutput(ws, buf);
      updateFlow(s);
    });
    proc.onExit(({ exitCode, gone }) => {
      s.exited = true;
      // The backend's server stopped under a running claude, which a PTY of this process never outlives.
      if (gone && !s.ended) resumeLater(s);
      if (!s.ended) dropReasons.set(s.id, `terminal process exited (code ${exitCode})`);
      clearInterval(s.pickTimer);
      clearInterval(s.boostTimer);
      clearInterval(s.submitTimer);
      clearTimeout(s.silentTimer);
      if (sessions.get(s.id) === s) sessions.delete(s.id);
      o.onExit?.(s.id);
      if (!s.ended) changed();
      for (const ws of s.sockets) {
        send(ws, { t: 'exit', code: exitCode, ended: s.ended });
        ws.close(1000);
      }
      term.dispose();
    });
    sessions.set(s.id, s);
    priority.raiseConsoleHosts();
    changed();
    return s;
  }

  function resumeLater(s) {
    if (shuttingDown || !config.restore || s.claudeExitedAt || !s.restore || !RESTORABLE_MODES.has(s.mode) || restoreQueue.includes(s.id)) return;
    savedTerminalIds[s.id] = s.terminalId;
    if (s.taskList) savedTaskLists[s.id] = s.taskList;
    restoreQueue.push(s.id);
    setTimeout(resumeQueued, restoreGapMs).unref();
  }

  // The headless terminal sees every byte, viewer or not, so it answers the query and keeps the
  // records. The board's xterm ignores the sequence. Only a change of the summary reaches cck.
  function watchProgramStatus(s) {
    const { parser } = s.term;
    const changedIf = (moved) => {
      if (moved === true) o.onChange?.();
    };
    parser.registerOscHandler(programStatus.OSC_CODE, (data) => {
      const r = s.status.handle(data);
      if (r === 'query') {
        if (s.repliedAhead) s.repliedAhead--;
        else if (!s.exited && !s.pty.answersQueries) s.pty.write(programStatus.QUERY_REPLY);
        watchSilentProbe(s);
      } else {
        if (r) {
          s.statusHeard = true;
          s.statusSilent = false;
        }
        changedIf(r);
      }
      return true;
    });
    parser.registerOscHandler(133, (data) => {
      if (data[0] === 'A') changedIf(s.status.dropTransient());
      return false;
    });
    parser.registerEscHandler({ final: 'c' }, () => {
      changedIf(s.status.reset());
      return false;
    });
  }

  // The program takes the query as unanswered once the DA1 reply comes back. The headless
  // terminal parses on a later tick, while the board's xterm gets the bytes now and answers DA1,
  // so the reply goes out here, before the bytes reach a viewer.
  function answerQueries(s, data) {
    const asked = s.scanQuery(data);
    if (!asked || s.exited || s.pty.answersQueries) return;
    for (let i = 0; i < asked; i++) s.pty.write(programStatus.QUERY_REPLY);
    s.repliedAhead += asked;
  }

  // Windows' own ConPTY answers DA1 itself and drops the reply, so the program asks and never
  // reports. One check per terminal tells the board, which suggests the bundled ConPTY.
  function watchSilentProbe(s) {
    if (!s.systemConpty || s.statusHeard || s.silentTimer) return;
    s.silentTimer = setTimeout(() => {
      if (s.statusHeard || s.exited) return;
      s.statusSilent = true;
      o.onChange?.();
    }, SILENT_PROBE_MS);
  }

  // `claude --resume` opens its own picker, so the session is unknown until the user picks.
  // Claude's registry entry keeps its pid and swaps its sessionId to the picked one; the entry
  // is found by folder and start time, and the pick shows as an id with a transcript behind it.
  function watchPick(s) {
    s.pickTimer = setInterval(async () => {
      if (s.resolving) return;
      const live = o.liveSessions();
      const entry = s.claudePid && live.find((l) => l.pid === s.claudePid);
      if (!entry) {
        // Claude left the picker without a pick and the PTY fell back to its shell.
        if (s.claudePid) return clearInterval(s.pickTimer);
        const claimed = new Set([...sessions.values()].map((x) => x.claudePid).filter(Boolean));
        s.claudePid = findPickProcess(live, s, claimed);
        return;
      }
      const picked = entry.sessionId;
      if (picked === s.id) return;
      if (!(await hasTranscript(s, picked)) || s.mode !== 'pick') return;
      clearInterval(s.pickTimer);
      // Two claude processes on one session write the same transcript. When cck already runs it,
      // the pick is ended and its viewers move to that terminal; the sockets leave first so no
      // exit reaches them.
      if (sessions.has(picked)) {
        const sockets = [...s.sockets];
        s.sockets.clear();
        kill(s);
        for (const ws of sockets) send(ws, { t: 'rekey', id: picked, terminalId: sessions.get(picked).terminalId, duplicate: true });
        return;
      }
      rekey(s, picked);
    }, PICK_POLL_MS);
  }

  // /clear and /resume swap the session id under the same claude process. The terminal follows
  // once the new id has a transcript, so the new session's card holds it and the old one can end.
  async function followSession(s, id) {
    if (s.resolving || sessions.has(id)) return;
    if (!(await hasTranscript(s, id)) || s.ended || sessions.has(id)) return;
    rekey(s, id);
  }

  async function hasTranscript(s, id) {
    s.resolving = true;
    const known = await o.resolveCwd(id);
    s.resolving = false;
    return known !== null && !s.exited;
  }

  function rekey(s, id) {
    const elsewhere = o.isLiveElsewhere(id, s.claudePid);
    const from = s.id;
    sessions.delete(from);
    s.id = id;
    s.mode = 'resume';
    sessions.set(id, s);
    o.onRekey?.(from, id);
    changed();
    for (const ws of s.sockets) send(ws, { t: 'rekey', id, terminalId: s.terminalId, elsewhere });
  }

  function attach(ws, s, attached) {
    ws.unacked = 0;
    s.sockets.add(ws);
    syncBoost(s);
    // ConPTY drops DEC 2026, and a clear inside a 2026 block hits xterm #5801 unless noFlicker is on.
    send(ws, { t: 'ready', attached, holdRedraw: process.platform === 'win32' && config.noFlicker, ...(s.pty.answersQueries && { answersQueries: true }), ...(s.pty.otherHost && { otherHost: s.pty.otherHost }), ...(s.progress && { progress: s.progress }) });
    // xterm parses on a later tick, so the newest output is not in its screen yet.
    const snapshot = s.serializer.serialize() + mouseEncoding(s.term) + s.unparsed.join('');
    if (snapshot) sendOutput(ws, Buffer.from(snapshot, 'utf8'));

    ws.on('message', (raw, isBinary) => {
      if (isBinary) return;
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (s.exited) return;
      if (msg.t === 'in' && typeof msg.d === 'string') s.pty.write(msg.d);
      else if (msg.t === 'resize') {
        const cols = clampDim(msg.cols, s.term.cols);
        const rows = clampDim(msg.rows, s.term.rows);
        s.pty.resize(cols, rows);
        s.term.resize(cols, rows);
      } else if (msg.t === 'ack' && Number.isFinite(msg.n)) {
        ws.unacked = Math.max(0, ws.unacked - msg.n);
        updateFlow(s);
      } else if (msg.t === 'theme') s.pty.setTheme?.(msg.theme);
      else if (msg.t === 'kill') kill(s);
    });
    ws.on('close', () => {
      s.sockets.delete(ws);
      syncBoost(s);
      if (!s.exited) updateFlow(s);
    });
  }

  async function onHello(ws, msg) {
    if (!msg || msg.t !== 'hello' || !tokenMatches(token, msg.token)) {
      send(ws, { t: 'error', msg: 'The terminal token is out of date. Reload the hub window.' });
      return ws.close(4001);
    }
    const id = msg.id;
    const mode = MODES.has(msg.mode) ? msg.mode : null;
    if (typeof id !== 'string' || !UUID_RE.test(id) || !mode) {
      send(ws, { t: 'error', msg: 'invalid session id or mode' });
      return ws.close(4002);
    }
    const cols = clampDim(msg.cols, 80);
    const rows = clampDim(msg.rows, 24);

    // An ended PTY stays in the map until its process exits; a hello for its id starts a new one.
    await keeper?.settled(id);
    if (ws.readyState !== 1) return;
    const existing = sessions.get(id);
    if (existing && !existing.ended) return attach(ws, existing, true);

    if (mode === 'auto' && o.isLiveElsewhere(id)) {
      send(ws, { t: 'live' });
      return ws.close(1000);
    }
    const r = await start(id, mode, msg, cols, rows);
    if (r.running) return attach(ws, r.running, true);
    if (r.error) {
      send(ws, { t: 'error', msg: r.error });
      return ws.close(r.code);
    }
    // The viewer left while the PTY started; it runs headless until the next attach.
    if (ws.readyState !== 1) return;
    attach(ws, r.session, false);
  }

  // The admission rules shared by the socket hello and startNew. A refusal carries both a
  // WebSocket close code and an HTTP status, so each caller maps it its own way.
  // resolveCwd and isAllowedFolder may answer later, so the limits are checked again after them.
  async function start(id, mode, msg, cols, rows, extraEnv, resumeSpec = null) {
    const full = { code: 4003, status: 429, error: `${config.maxSessions} terminals are open; end one first` };
    if (sessions.size >= config.maxSessions) return full;
    let spec = resumeSpec;
    if (mode === 'new') {
      spec = parseNewSpec(msg);
      if (typeof spec === 'string') return { code: 4002, status: 400, error: `invalid ${spec}` };
      if (spec.resume && o.isLiveElsewhere(spec.resume)) {
        return { code: 4006, status: 409, error: 'the session to resume is running in another terminal' };
      }
      if (spec.edit && spec.prompt && shellFamily(shell) === 'cmd') {
        return { code: 4002, status: 400, error: 'cmd cannot take a typed prompt; clear the prompt or set the terminal shell to pwsh or gitbash' };
      }
    }
    // `claude --resume` finds a fork's parent only from the parent's own project folder.
    const [known, forkCwd] = await Promise.all([o.resolveCwd(id), spec?.forkOf ? o.resolveCwd(spec.forkOf) : null]);
    let cwd = known;
    if (mode === 'new' || mode === 'pick') {
      if (known !== null) return { code: 4006, status: 409, error: 'session id already in use' };
      if (spec?.forkOf) {
        cwd = forkCwd;
        if (cwd === null) return { code: 4004, status: 404, error: 'unknown session to fork' };
        if (!fs.existsSync(cwd)) return { code: 4004, status: 409, error: `folder ${cwd} is gone` };
      } else {
        cwd = expandFolder(msg.cwd);
        if (cwd === null || !(await o.isAllowedFolder(cwd))) return { code: 4004, status: 404, error: 'folder does not exist' };
      }
    } else if (mode !== 'shell' && known === null) {
      return { code: 4004, status: 404, error: 'unknown session' };
    } else if (mode === 'shell' && !spec) {
      const [run, block] = await Promise.all([o.shellRun?.(id), o.shellBlock?.(id)]);
      if (block) return startBlock({ id, cwd, cols, rows }, block);
      if (run) spec = { run };
    }
    if (shuttingDown) return { code: 1001, status: 503, error: 'the terminal is shutting down' };
    if (inUse(id)) return inUse(id);
    const isFull = () => sessions.size + opening.size >= config.maxSessions;
    if (isFull()) return full;
    const request = { id, mode: mode === 'auto' ? 'resume' : mode, cwd, cols, rows, spec, extraEnv };
    if (keeper) {
      const kept = await startKept(request);
      if (kept) return kept;
      if (isFull()) return full;
    }
    try {
      return { session: spawnSession(request) };
    } catch (e) {
      return { code: 4005, status: 500, error: `failed to start the shell: ${e.message}` };
    }
  }

  function inUse(id) {
    const running = sessions.get(id);
    return running && !running.ended ? { running, code: 4006, status: 409, error: 'session id already in use' } : null;
  }

  // A block never falls back to a shell: the pane says why it does not run.
  async function startBlock(request, { type, parent }) {
    const { id, cwd, cols, rows } = request;
    while (opening.has(id)) await opening.get(id);
    if (inUse(id)) return inUse(id);
    if (!keeper) return { code: 4007, status: 409, error: 'blocks run only under the hub' };
    if (sessions.size + opening.size >= config.maxSessions) return { code: 4003, status: 429, error: `${config.maxSessions} terminals are open; end one first` };
    const opened = keeper.openBlock({ id, type, parent, cwd, cols, rows });
    opening.set(id, opened.catch(() => {}));
    try {
      const proc = await opened;
      if (!proc) {
        onBlock({ t: 'closed', id });
        return { code: 4008, status: 410, error: 'the block is closed' };
      }
      if (shuttingDown) {
        proc.detach();
        return { code: 1001, status: 503, error: 'the terminal is shutting down' };
      }
      const fields = { id, terminalId: id, mode: 'shell', cwd, block: true, restore: false, startedAt: Date.now() };
      return { session: addSession(fields, { proc, systemConpty: false }, cols, rows) };
    } catch (e) {
      return { code: 4007, status: 503, error: e.message };
    } finally {
      opening.delete(id);
    }
  }

  // The pane of a closed block goes, so its viewers hear of an end, not of a stop.
  function onBlock(event) {
    const s = sessions.get(event.id);
    if (FOR_VIEWERS.has(event.t)) {
      if (s && event.t === 'progress') s.progress = { state: event.state, progress: event.progress };
      for (const ws of s?.sockets ?? []) send(ws, event);
      return;
    }
    if (s && event.t === 'closed') {
      s.ended = true;
      changed();
    }
    o.onBlock?.(event);
  }

  async function endBlock(ref) {
    await keeper?.endBlock(ref);
  }

  // Opening one takes a moment, so a second hello for the same id waits for the first instead of starting another.
  async function startKept(request) {
    const { id } = request;
    while (opening.has(id)) await opening.get(id);
    if (inUse(id)) return inUse(id);
    const opened = openKept(request);
    opening.set(id, opened.catch(() => {}));
    try {
      const kept = await opened;
      if (shuttingDown) return { code: 1001, status: 503, error: 'the terminal is shutting down' };
      if (inUse(id)) {
        kept?.proc.kill();
        return inUse(id);
      }
      return kept && { session: startSession(request.spec, kept.launch, { proc: kept.proc, systemConpty: false }) };
    } catch (e) {
      log(`Terminal backend failed: ${e.message}`);
      return null;
    } finally {
      opening.delete(id);
    }
  }

  function handleUpgrade(req, socket, head) {
    if (refuseUpgrade(req, socket, () => unavailableReason() || net.upgradeVerdict(req))) return;
    wss.handleUpgrade(req, socket, head, (ws) => {
      const timer = setTimeout(() => ws.close(4001), HELLO_TIMEOUT_MS);
      ws.once('message', (raw, isBinary) => {
        clearTimeout(timer);
        let msg = null;
        if (!isBinary) { try { msg = JSON.parse(raw.toString()); } catch { /* treated as bad hello */ } }
        onHello(ws, msg).catch((e) => {
          send(ws, { t: 'error', msg: `failed to start the terminal: ${e.message}` });
          ws.close(1011);
        });
      });
      ws.on('error', () => {});
    });
  }

  function clientConfig() {
    return clientConfigFor(config, !unavailableReason());
  }

  // kill() returns before the process is gone, so an ended session leaves list() at once.
  function kill(s) {
    s.ended = true;
    dropReasons.set(s.id, 'ended from the board');
    s.pty.kill();
    changed();
  }

  function list() {
    return [...sessions.values()].filter((s) => !s.ended).map((s) => ({
      id: s.id, terminalId: s.terminalId, mode: s.mode, cwd: s.cwd, pid: s.pty.pid, clients: s.sockets.size, startedAt: s.startedAt,
      name: s.name, worktree: s.worktree, edit: s.edit, forkOf: s.forkOf, prompted: s.prompted, claudeExited: !!s.claudeExitedAt, awaitingTrust: s.awaitingTrust,
      programStatus: s.status.summary(),
      statusSilent: !!s.statusSilent,
      // A first prompt that still waits for claude's input box is held here, so a restart would lose it.
      survivesRestart: !!keeper?.outlives(s.terminalId, s.pty) && !s.onOutput,
      ...(s.block && { block: true }),
    }));
  }

  function claudePids() {
    const out = {};
    const live = sessions.size ? o.liveSessions() : [];
    for (const s of sessions.values()) {
      if (s.ended || s.exited || s.mode === 'shell') continue;
      const pid = inputPid(s, live);
      if (pid) out[s.id] = pid;
    }
    return out;
  }

  function isRunning(id) {
    const s = sessions.get(id);
    return !!s && !s.ended;
  }

  function authorized(providedToken) {
    return tokenMatches(token, providedToken);
  }

  // Same token as the WebSocket hello: ending a terminal kills a running claude process.
  function end(id, providedToken) {
    if (!authorized(providedToken)) return 'auth';
    const s = sessions.get(id);
    if (!s) return 'not-found';
    kill(s);
    return null;
  }

  // A 'new' session for a caller with no socket. The PTY runs headless until a browser
  // attaches, and a later attach resizes it.
  async function startNew(msg, extraEnv) {
    const reason = unavailableReason();
    if (reason) return { status: 403, error: reason };
    if (msg.id != null && !(typeof msg.id === 'string' && UUID_RE.test(msg.id))) return { status: 400, error: 'invalid session id' };
    const r = await start(msg.id || crypto.randomUUID(), 'new', msg, HEADLESS_COLS, HEADLESS_ROWS, extraEnv);
    return r.error ? r : { id: r.session.id, cwd: r.session.cwd, name: r.session.name, prompted: r.session.prompted };
  }

  function lastScreenLine(s) {
    const lines = screenText(s.term).split('\n').map((l) => l.trim()).filter(Boolean);
    return (lines.pop() || '').slice(0, 200);
  }

  function waitForClaude(s) {
    const until = Date.now() + resumeWaitMs;
    return new Promise((resolve) => {
      const check = () => {
        if (s.exited || s.ended) return resolve(false);
        if (inputPid(s)) return resolve(true);
        if (Date.now() >= until) return resolve(false);
        setTimeout(check, resumePollMs);
      };
      check();
    });
  }

  // `claude --resume <id>` under the session's own id, as restore() starts it, for a caller with
  // no socket. Unlike restore it can carry a first prompt, so it answers only once claude runs
  // the session: a resume that failed leaves a shell, which also turns on bracketed paste, and
  // the prompt must not be typed there. waitForClaude finds the pid that the prompt waits for.
  async function startResume(id, msg = {}) {
    const reason = unavailableReason();
    if (reason) return { status: 403, error: reason };
    if (typeof id !== 'string' || !UUID_RE.test(id)) return { status: 400, error: 'invalid session id' };
    const spec = parseResumeSpec(msg);
    if (typeof spec === 'string') return { status: 400, error: `invalid ${spec}` };
    const refusal = () => {
      const open = sessions.get(id);
      if (!open || open.ended) return null;
      if (open.mode === 'shell') return { status: 400, error: 'not a session that can resume' };
      if (!open.claudeExitedAt) return { status: 409, error: 'the session is running in cck: send to it with SendMessage' };
      return null;
    };
    const refused = refusal();
    if (refused) return refused;
    if (o.isLiveElsewhere(id)) {
      return { status: 409, error: 'the session runs outside cck: use SendMessage if ListAgents lists it, else ask the user' };
    }
    const cwd = await o.resolveCwd(id);
    if (cwd === null) return { status: 404, error: 'no such session on this board' };
    if (!fs.existsSync(cwd)) {
      return { status: 409, error: `folder ${cwd} is gone: start a new dispatch and give it the transcript path` };
    }
    if (shuttingDown) return { status: 503, error: 'the terminal is shutting down' };
    if (sessions.size >= config.maxSessions) return { status: 429, error: `${config.maxSessions} terminals are open; end one first` };
    // Only now, with every refusal behind: the old terminal is the user's, and a refused resume must leave it.
    // Checked again, because a terminal for the session can start during the await above.
    const late = refusal();
    if (late) return late;
    const old = sessions.get(id);
    if (old && !old.ended) kill(old);
    const r = await start(id, 'resume', {}, HEADLESS_COLS, HEADLESS_ROWS, undefined, spec);
    if (r.error) return r;
    const s = r.session;
    if (!(await waitForClaude(s))) {
      const last = lastScreenLine(s);
      if (!s.exited) kill(s);
      return { status: 502, error: `claude did not resume the session${last ? `: ${last}` : ''}` };
    }
    return { id: s.id, cwd: s.cwd, prompted: s.prompted };
  }

  // Pastes into claude's input box and stops there unless the caller asks for submit: Enter
  // also submits whatever the user had half-typed. A dialog screen refuses the paste, so the
  // Enter cannot answer one. A pending queued prompt owns the input box until it is sent.
  function inputBox(id) {
    const s = sessions.get(id);
    if (!s || s.ended || s.exited || s.claudeExitedAt || s.onOutput || s.mode === 'shell') return null;
    // Not onDialogScreen: its loose "trust" test is for the first screen, and a conversation says trust.
    const shown = screenText(s.term);
    if (DIALOG_SCREEN.test(shown) || TRUST_DIALOG.test(shown)) return null;
    // Until the user runs the typed command, the input box is the shell's command line.
    if (s.edit && !s.claudePid) return null;
    return s;
  }

  function markStatusSeen(id) {
    const s = sessions.get(id);
    if (s && !s.ended && s.status.markSeen()) o.onChange?.();
  }

  function paste(id, text, submit = false) {
    const s = inputBox(id);
    if (!s) return false;
    s.pty.write(bracketed(text));
    s.inputAt = Date.now();
    // claude takes a paste and an Enter in the same read as a line break in the input box.
    if (submit) setTimeout(() => !s.exited && s.pty.write('\r'), SUBMIT_AFTER_PASTE_MS);
    return true;
  }

  // A whole prompt from outside the terminal. Unlike paste, it never joins text the user left in the box.
  async function submitReply(id, text) {
    const s = sessions.get(id);
    if (!s) return 'ended';
    // Until the screen shows the last text sent to the box, this one would join it.
    do {
      await new Promise((resolve) => setTimeout(resolve, s.inputAt + SCREEN_SETTLE_MS - Date.now()));
      await new Promise((resolve) => s.term.write('', resolve));
    } while (Date.now() < s.inputAt + SCREEN_SETTLE_MS);
    if (s.ended || s.exited || s.claudeExitedAt) return 'ended';
    const box = inputBox(id) && promptBoxState(s.term);
    if (!box) return 'dialog';
    if (box === 'text') return 'draft';
    // An escape sequence in the text could end the bracketed paste early and act as keys.
    paste(id, text.replace(/[^\P{Cc}\t\r\n]/gu, ''), true);
    return 'sent';
  }

  // Live dictation: the caller typed `from` before and now wants `text`. Backspaces remove what
  // differs and keys type the rest, so the input box follows the words as they come.
  // Typed keys, not a paste: claude shows a long paste as one "[Pasted text]" chip that a backspace removes whole.
  function type(id, from, text, submit = false) {
    const s = inputBox(id);
    if (!s) return false;
    // A line break would be Enter.
    const keysOf = (t) => Array.from(t.replace(/\s*[\r\n]+\s*/g, ' '));
    const was = keysOf(from);
    const now = keysOf(text);
    let same = 0;
    while (same < was.length && same < now.length && was[same] === now[same]) same++;
    const keys = '\x7f'.repeat(was.length - same) + now.slice(same).join('');
    if (keys) s.pty.write(keys);
    s.inputAt = Date.now();
    if (submit) setTimeout(() => !s.exited && s.pty.write('\r'), keys ? SUBMIT_AFTER_PASTE_MS : 0);
    return true;
  }

  function shutdown() {
    shuttingDown = true;
    clearTimeout(saveTimer);
    clearInterval(exitTimer);
    // On Windows pty.kill() returns before the tree is gone, and the host exits right after
    // shutdown, so claude outlived it. One synchronous tree kill ends every session first.
    const own = [...sessions.values()].filter((s) => !keeper?.outlives(s.terminalId, s.pty));
    const pids = own.map((s) => s.pty.pid).filter(Boolean);
    if (pids.length) killPidTrees(pids);
    for (const s of own) {
      try { s.pty.kill(); } catch { /* already gone */ }
    }
    keeper?.close();
    sessions.clear();
  }

  // Before a stop of the hub or the board: a kill of this process does not reach these programs. The saved list
  // stays as it is, so the next start resumes the sessions like the ones in a PTY.
  async function endKept() {
    if (!keeper) return;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveState();
    }
    shuttingDown = true;
    await keeper.endAll();
  }

  function setBackend(value) {
    if (!keeper) return value ? { status: 409, error: 'this hub does not say where kept terminals go' } : null;
    keeper.setBackend(value);
    return null;
  }

  return { token, handleUpgrade, clientConfig, list, claudePids, isRunning, end, authorized, startNew, startResume, paste, submitReply, type, markStatusSeen, restore, shutdown, unavailableReason, setShell, endKept, setBackend, blockTypes: async () => (await keeper?.blockTypes()) ?? null, endBlock, backendNotice: () => keeper?.notice() ?? null };
}

module.exports = { MODELS, UUID_RE, RESUME_WAIT_MS, boardEnv, createTerminalService, DIALOG_SCREEN, screenText, readTerminalConfig, localUnavailableReason, refuseUpgrade, clientConfigFor, ptyEnv, shellArgs, claudeCommand, resolveShell, effectiveShell, claudeArgsFor, expandFolder, expandTilde, parseNewSpec, findPickProcess, tokenMatches };
