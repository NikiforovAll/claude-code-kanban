#!/usr/bin/env node

if (process.argv.includes("--install") || process.argv.includes("--uninstall")) {
  const { runInstall, runUninstall } = require("./install");
  const yes = process.argv.includes("--yes");
  (process.argv.includes("--install") ? runInstall({ yes }) : runUninstall())
    .then(() => process.exit(0))
    .catch(e => { console.error(e.message); process.exit(1); });
} else if (!require("./cli").runCli(process.argv)) {
  startServer();
}

// Not indented: the formatter is off for this file, and a reindent would rewrite every line.
// The requires sit inside, so a CLI call does not load the server's modules.
function startServer() {

// #region SETUP
const express = require('express');
const path = require('node:path');
const fs = require('node:fs').promises;
const { existsSync, readdirSync, readFileSync, writeFileSync, statSync, unlinkSync, mkdirSync, openSync, readSync, closeSync, realpathSync } = require('node:fs');
const _readline = require('node:readline');
const chokidar = require('chokidar');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { assertOpenTarget, openInEditor, whichSync, exeBehindShim } = require('./lib/open-editor');
const { revealInFileManager } = require('./lib/reveal');
const { createNetGuard } = require('./lib/net-guard');
const { isContained, realpathDeepest } = require('./lib/contain');
const { resolveScratchSubdir, listScratchDir } = require('./lib/scratch-files');
const { fileUrlToPath } = require('./lib/file-url');
const { existingPaths } = require('./lib/existing-paths');
const { httpError: previewError } = require('./lib/http-error');
const { pluginStatus } = require('./lib/plugin-status');
const { buildWorkflowIndex, parseWorkflowMeta, parseWorkflowRecord } = require('./lib/workflow-index');
const { getAutoCompact } = require('./lib/auto-compact');

const {
  readRecentMessages: _readRecentMessagesUncached,
  readMessagesPage: _readMessagesPageUncached,
  readSessionInfoFromJsonl,
  transcriptActivityMs,
  modelDisplayName,
  buildSessionDigest,
  readCompactSummaries,
  fillCompactSummaries,
  readArtifactLinks,
  extractPromptFromTranscript,
  extractModelFromTranscript,
  readSubagentMeta,
  extractAgentResultFromTranscript,
  extractTranscriptStats,
  readFullToolResult,
  readUserImage,
  readToolResultImage,
  readCachedImage,
  updateLoopInfo,
  buildLoopInfoFromState,
  filterActiveLoopInfo,
  readLines
} = require('./lib/parsers');
const { inlineHtmlAssets, MIME_BY_EXT } = require('./lib/inline-assets');
const previewAssets = require('./lib/preview-assets').createPreviewAssets();
const { buildDecision, decisionFileName, isDecisionFile, approvalsFrom, boardRefusal } = require('./lib/approvals');
const { getClaudeDir, getArgValue, storageNamespace, isDefaultClaudeDir } = require('./lib/claude-dir');
const { readTerminalConfig, boardEnv, expandFolder, expandTilde } = require('./lib/terminal');
const { createTerminalClient } = require('./lib/terminal-client');
const { createBlockPanes } = require('./lib/block-panes');
const { hasWorkToEnd } = require('./lib/terminal-backends');
const { kanbotOn, kanbotModel, createKanbot, findKanbotApps, readCostServer } = require('./lib/kanbot');
const { AGENT_ID_RE } = require('./cli');
const { createShowStore, mountShowRoutes, showBodyParser, SHOW_PATH } = require('./lib/show');
const { createAskStore, mountAskRoutes, askBodyParser, ASK_PATH } = require('./lib/ask');
const { readRegistry, interactiveOnly, registryStates, isPidAlive, noteReplacedSessions } = require('./lib/live-sessions');
const { createProcStats } = require('./lib/proc-stats');
const { createUserGroupStore } = require('./lib/user-groups');
const { createSessionPinStore } = require('./lib/session-pins');
const { stampedJsonFile } = require('./lib/stamped-json-file');
const { topBarHidden, saveTopBar } = require('./lib/top-bar');
const { createPageZoomStore } = require('./lib/page-zoom');
const { terminalTabEnabled, saveTerminalTab } = require('./lib/terminal-tab');
const { firstTabOf, saveFirstTab } = require('./lib/first-tab');
const { ownerLinks, moveRecipients } = require('./lib/owner-routing');
const { parseReviewSource, parseActionBody, formatActionMarkdown } = require('./lib/preview-action');
const { createDispatchedStore, scanTranscripts, pruneSessionDirs, pruneContextStatus, pruneTaskMaps, retentionMs } = require('./lib/retention');
const { freshRateLimits } = require('./lib/rate-limits');
const { createWorktreeStore } = require('./lib/worktrees');
const { createScratchpadDirResolver, scratchpadRoot } = require('./lib/scratchpad-dir');
const { readSettings } = require('./lib/claude-settings');
const { readGitBranch, sessionGitBranch } = require('./lib/git-branch');
const { createLinkedDocStore, linkUrl } = require('./lib/linked-docs');
const { oneLine } = require('./lib/one-line');
const { createPaneStore, isOwnOrigin } = require('./lib/panes');
const { createPageQuery, pickScreen, pickClosed, pickDockView } = require('./lib/screen');
const { setTask } = require('./lib/md-tasks');
const { pickerRows } = require('./lib/addon-catalog');
const { addonTagline } = require('./lib/addon-manifest');
const { targetOf, addressOf, sampleUrl } = require('./lib/addon-address');
const { createAddonPorts, addWithPort } = require('./lib/addon-ports');
const { createAddonStore, refreshNotes, addAndRefresh } = require('./lib/addons');
const { writeJsonAtomic } = require('./lib/write-json-atomic');
const { createAddonRelay, formatPushMarkdown, openRequests } = require('./lib/addon-relay');
const { createAddonUnsettled } = require('./lib/addon-unsettled');
const { createAddonRunner } = require('./lib/addon-runner');
const { probeFraming, parseOrigin } = require('./lib/frame-policy');
const { pickFolder } = require('./lib/folder-dialog');
const { loadSessionCache, saveSessionCache } = require('./lib/session-cache');
const { countTaskDir } = require('./lib/task-counts');
const { readTaskDir } = require('./lib/task-dir');
const { foldAgentLines } = require('./lib/agent-log');
const { readLastExchange } = require('./lib/inbox');
const { projectMatcher, normalizeProjectPath, sessionProjectKey } = require('./public/project-match');
const { PANE_GROUP_NAME_MAX, isFixedTab } = require('./public/tab-order');
const { getParentVerdict, setParentVerdict, peekParentVerdict } = require('./lib/parent-cache');

const app = express();
const PORT = parseInt(getArgValue('port') || process.env.PORT || '3541', 10);

// Mounted before express.json() so a rejected request never buffers a body, and
// before the /api catch-all so no route escapes the check.
// The board frames the terminal from its other loopback name, so Chrome runs it in its own process.
const net = createNetGuard({ appName: 'Claude Task Kanban', selfFramedPaths: ['/terminal.html'] });
app.use(net.hostGuard);
app.use(net.frameGuard);
app.use(net.originGuard);

function getArgUrl(argName, envName) {
  return getArgValue(argName) || process.env[envName] || null;
}

const MARKETPLACE_URL = getArgUrl('marketplace-url', 'MARKETPLACE_URL');
const COST_URL = getArgUrl('cost-url', 'COST_URL');
const MEMORY_URL = getArgUrl('memory-url', 'MEMORY_URL');
const CLAUDE_DIR = getClaudeDir();
const TASKS_DIR = path.join(CLAUDE_DIR, 'tasks');
const PROJECTS_DIR = path.join(CLAUDE_DIR, 'projects');
const TEAMS_DIR = path.join(CLAUDE_DIR, 'teams');
const PLANS_DIR = path.join(CLAUDE_DIR, 'plans');
const SESSIONS_DIR = path.join(CLAUDE_DIR, 'sessions');
const CCK_DIR = path.join(CLAUDE_DIR, '.cck');
const AGENT_ACTIVITY_DIR = path.join(CCK_DIR, 'agent-activity');
const CONTEXT_STATUS_DIR = path.join(CCK_DIR, 'context-status');
const ATTACHMENTS_DIR = path.join(CCK_DIR, 'attachments');
const SHOW_DIR = path.join(CCK_DIR, 'show');
const PINS_FILE = path.join(CCK_DIR, 'pins.json');
const USER_GROUPS_FILE = path.join(CCK_DIR, 'groups.json');
const DISPATCHED_FILE = path.join(CCK_DIR, 'dispatched.json');
const FORKS_FILE = path.join(CCK_DIR, 'forks.json');
const WORKTREES_FILE = path.join(CCK_DIR, 'worktrees.json');
const LINKED_DOCS_FILE = path.join(CCK_DIR, 'linked-docs.json');
const PANES_FILE = path.join(CCK_DIR, 'panes.json');
const ADDONS_FILE = path.join(CCK_DIR, 'addons.json');
const ADDON_PROJECTS_FILE = path.join(CCK_DIR, 'addon-projects.json');
const ADDON_SETTINGS_FILE = path.join(CCK_DIR, 'addon-settings.json');
const ADDON_RELAY_DIR = path.join(CCK_DIR, 'addon-relay');
const SERVER_INFO_FILE = path.join(CCK_DIR, 'server.json');
const TERMINAL_TOKENS_DIR = path.join(CCK_DIR, 'terminal-tokens');
const SESSION_CACHE_FILE = path.join(CCK_DIR, 'session-cache.json');
// Every board on a config dir rewrites the whole file, so a test board points this elsewhere.
const TERMINALS_FILE = process.env.CCK_TERMINALS_FILE ? path.resolve(process.env.CCK_TERMINALS_FILE) : path.join(CCK_DIR, 'terminals.json');
// os.tmpdir() can be an 8.3 short path on Windows, and transcripts record either form.
const TEMP_ROOTS = (() => {
  try { return [...new Set([realpathSync.native(os.tmpdir()), os.tmpdir()])]; } catch { return [os.tmpdir()]; }
})();
// Harness-owned scratchpad root; the per-session dir under it is created lazily.
// Used only for a transcript that does not record its scratchpad dir. Settings come first:
// cck often runs under the hub or a tray, not in the shell where `claude` ran.
const SCRATCHPAD_ROOT = (() => {
  const root = scratchpadRoot({
    platform: process.platform,
    overrides: [readSettings(path.join(CLAUDE_DIR, 'settings.json'))?.env?.CLAUDE_CODE_TMPDIR, process.env.CLAUDE_CODE_TMPDIR],
    tmpdir: os.tmpdir(),
    uid: process.getuid?.(),
  });
  // Claude Code resolves the root with realpath too: /private/tmp/claude-<uid> on macOS.
  return realpathDeepest(root);
})();

// #endregion

// #region SERVER_STATE
// Claude Code reads task files while the board writes them, so it must never see half a file.
// On Windows a rename over a file another handle has open fails with EPERM or EBUSY until it closes.
let taskWriteSeq = 0;
async function writeTaskFile(file, task) {
  const tmp = `${file}.${process.pid}.${++taskWriteSeq}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(task, null, 2));
    for (let attempt = 1; ; attempt++) {
      try {
        await fs.rename(tmp, file);
        break;
      } catch (e) {
        if (attempt >= 10 || (e.code !== 'EPERM' && e.code !== 'EBUSY')) throw e;
        await new Promise((r) => setTimeout(r, attempt * 10));
      }
    }
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}

// For state that is also held in memory: a failed save is logged and the server goes on.
function writeJsonAtomicOrLog(file, obj, mode) {
  try {
    writeJsonAtomic(file, obj, mode);
  } catch (e) {
    console.error(`Failed to write ${path.basename(file)}:`, e.message);
  }
}

function readJsonOrNull(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

const jsonFile = (file) => ({
  load: () => readJsonOrNull(file),
  save: (data) => writeJsonAtomicOrLog(file, data),
});

const sessionPins = createSessionPinStore(stampedJsonFile(PINS_FILE, writeJsonAtomic));

// Port discovery for out-of-process helpers (the plugin's doorbell mod, the CLI).
// The pid rides along so a reader can tell a live server from a file left behind by
// a crashed one.
function writeServerInfo(port) {
  writeJsonAtomicOrLog(SERVER_INFO_FILE, { port, pid: process.pid });
}

// For `dispatch start`: a local process as the same user can already run claude itself,
// so handing it the token adds little. A browser still cannot read the file.
// One file per port: two boards on one config dir each keep a token, so the CLI can
// reach the board CCK_URL names even when the other one owns server.json.
// The sweep also drops terminal-token.json, the single file that older versions wrote.
const terminalTokenFiles = new Set();
function writeTerminalToken(port) {
  if (terminal.unavailableReason()) return;
  let stale = [path.join(CCK_DIR, 'terminal-token.json')];
  try { stale = stale.concat(readdirSync(TERMINAL_TOKENS_DIR).map(name => path.join(TERMINAL_TOKENS_DIR, name))); } catch (_) { /* no dir yet */ }
  for (const file of stale) {
    const pid = ownerPid(file);
    if (pid !== null && !isPidAlive(pid)) try { unlinkSync(file); } catch (_) { /* already gone */ }
  }
  const file = path.join(TERMINAL_TOKENS_DIR, `${port}.json`);
  terminalTokenFiles.add(file);
  writeJsonAtomicOrLog(file, { pid: process.pid, token: terminal.token }, 0o600);
}

function ownerPid(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')).pid ?? null; } catch (_) { return null; }
}

// A beacon that outlives its server sends the doorbell mod and the CLI to a closed
// port. The hub spawns every sub-app on
// an ephemeral port, so a stale beacon never comes back on its own — drop ours on
// the way out. Only when the file is still ours: a newer server on the same config
// dir has already claimed it. The terminal token file goes the same way.
function removeServerInfo() {
  for (const file of [SERVER_INFO_FILE, ...terminalTokenFiles]) {
    if (ownerPid(file) === process.pid) try { unlinkSync(file); } catch (_) { /* already gone */ }
  }
}

// A second server on the same config dir (a test hub, say) takes the beacon and removes it on
// exit, which leaves this live server undiscoverable. A newer live owner keeps it.
function reclaimServerInfo(port) {
  const pid = ownerPid(SERVER_INFO_FILE);
  if (pid !== null && isPidAlive(pid)) return;
  writeServerInfo(port);
}

process.on('exit', removeServerInfo);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    // Ctrl+C in the hub's terminal reaches this process too. The hub first asks it to end the kept terminals,
    // then stops it with SIGTERM.
    if (sig !== 'SIGTERM' && terminalConfig.keptFile && hasWorkToEnd(terminalConfig.keptFile)) return;
    removeServerInfo();
    process.exit(0);
  });
}

// #endregion

// #region TIMINGS
const PERMISSION_TTL_MS = 30 * 60 * 1000;
const AGENT_TTL_MS = 60 * 60 * 1000;
const AGENT_STALE_MS = 30 * 60 * 1000; // safety net for crashed sessions
const SESSION_STALE_MS = 5 * 60 * 1000;
// Keep an idle session in the active list this long after its last log write, so it
// doesn't vanish the instant a turn ends. Ungated by registry-idle — visibility only,
// never the "active" status (which stays accurate via hasRecentLog).
const SESSION_GRACE_MS = 2 * 60 * 1000;
const WAITING_RESOLVE_GRACE_MS = 15 * 1000;
// A finished background task stays in the agents answer this long; the client uses the same window.
const BACKGROUND_KEEP_MS = 5 * 60 * 1000;
const CLEANUP_MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const RETENTION_FIRST_RUN_MS = 5 * 60 * 1000;
// #endregion

// #region AGENT_ACTIVITY

function readAgentJsonl(filePath) {
  return foldAgentLines(readFileSync(filePath, 'utf8'));
}

// Agent-activity record files in a session dir, excluding the `_`-prefixed sidecars
// (_waiting.json, _stop.json, _name-*). Returns [] if the dir is missing/unreadable.
function listAgentFiles(agentDir) {
  try {
    return readdirSync(agentDir).filter((f) => f.endsWith('.jsonl') && !f.startsWith('_'));
  } catch (_) {
    return [];
  }
}

function persistAgent(dir, agent) {
  const file = path.join(dir, `${agent.agentId}.jsonl`);
  fs.appendFile(file, `${JSON.stringify({ ...agent, event: 'server-update' })}\n`, 'utf8').catch(() => {});
}

// <CCK_DIR>/config.json — cck's own settings, per Claude config dir.
// Normalization lives in lib/approvals (kept in sync with the gate's own parse).
const CCK_CONFIG_FILE = path.join(CCK_DIR, 'config.json');
const LEGACY_APPROVALS_FILE = path.join(CCK_DIR, 'approvals.json');
const cckConfigCache = new Map();
const readCckConfig = () => JSON.parse(readFileSync(CCK_CONFIG_FILE, 'utf8'));
function approvalsConfig() {
  return cachedByMtime(cckConfigCache, 'approvals', CCK_CONFIG_FILE,
    () => approvalsFrom(readCckConfig()), approvalsFrom(null));
}
function boardEventsEnabled() {
  return cachedByMtime(cckConfigCache, 'boardEvents', CCK_CONFIG_FILE,
    () => boardEventsOn(readCckConfig()), boardEventsOn(null));
}
function kanbotEnabled() {
  return cachedByMtime(cckConfigCache, 'kanbot', CCK_CONFIG_FILE,
    () => kanbotOn(readCckConfig()), kanbotOn(null));
}
function kanbotModelSetting() {
  return cachedByMtime(cckConfigCache, 'kanbotModel', CCK_CONFIG_FILE,
    () => kanbotModel(readCckConfig()), kanbotModel(null));
}
// Not cachedByMtime: its TTL would show the old state on a reload right after an edit.
const openCckConfig = () => stampedJsonFile(CCK_CONFIG_FILE, writeJsonAtomic);
const pageZoom = createPageZoomStore(stampedJsonFile(path.join(CCK_DIR, 'page-zoom.json'), writeJsonAtomic));
// Kanbot's transcripts all land in one project folder, which the board never lists (docs/kanbot.md).
const kanbot = createKanbot({ cckDir: CCK_DIR, projectsDir: PROJECTS_DIR });

// approvals.json predates config.json (and was opt-in). Fold it into
// config.json once so an existing opt-in keeps its tuning, then drop it.
function migrateLegacyApprovalsConfig() {
  if (!existsSync(LEGACY_APPROVALS_FILE)) return;
  try {
    const legacy = JSON.parse(readFileSync(LEGACY_APPROVALS_FILE, 'utf8'));
    let cfg = {};
    try { cfg = JSON.parse(readFileSync(CCK_CONFIG_FILE, 'utf8')) || {}; } catch { /* absent */ }
    if (!cfg.approvals) writeJsonAtomicOrLog(CCK_CONFIG_FILE, { ...cfg, approvals: legacy });
    unlinkSync(LEGACY_APPROVALS_FILE);
    cckConfigCache.clear();
  } catch (e) {
    console.error(`[cck] could not migrate ${LEGACY_APPROVALS_FILE}: ${e.message}`);
  }
}

function checkWaitingForUser(agentDir, logMtime) {
  try {
    const data = JSON.parse(readFileSync(path.join(agentDir, '_waiting.json'), 'utf8'));
    if (data.status === 'waiting' && data.timestamp) {
      const waitTime = new Date(data.timestamp).getTime();
      const age = Date.now() - waitTime;
      if (age >= PERMISSION_TTL_MS) return null;
      // After grace period, check if session resumed activity (user already responded)
      if (movedOnSince(waitTime, logMtime)) return null;
      // The mod sees the ask before auto mode's classifier decides it, and no dialog may follow.
      // An ask from a settings rule always opens the dialog.
      if (data.kind === 'permission' && !data.rule && loadSessionMetadata()[path.basename(agentDir)]?.permissionMode === 'auto') return null;
      // Opted out reads the same as lapsed to the board: the ask is only
      // answerable in the terminal, so no buttons.
      if (boardRefusal(data, approvalsConfig())) return { ...data, lapsed: true };
      return data;
    }
  } catch { /* skip — missing or invalid */ }
  return null;
}

function agentDisplayName(agent) {
  return agent.type || agent.name;
}

function isGhostAgent(agent) {
  if (agent.startedAt !== agent.updatedAt || agent.lastMessage) return false;
  return (Date.now() - new Date(agent.startedAt).getTime()) >= AGENT_STALE_MS;
}

function getContextStatus(sessionId, meta) {
  return contextStatusCache.get(sessionId) || (meta?.teamLeaderId ? contextStatusCache.get(meta.teamLeaderId) : null) || null;
}

function getContextFields(sessionId, meta) {
  // A team dir has no transcript of its own; its lead's transcript has the requests.
  const m = meta?.teamLeaderId ? sessionMetadataCache[meta.teamLeaderId] : meta;
  const reply = m?.lastReply;
  return {
    contextStatus: getContextStatus(sessionId, meta),
    cache: reply ? { ttl: m.cacheTtl || null, ...reply, modelName: modelDisplayName(reply.model) } : null,
  };
}

function isAgentFresh(agent) {
  if (isGhostAgent(agent)) return false;
  const ts = agent.updatedAt || agent.startedAt;
  if (!ts) return true;
  return (Date.now() - new Date(ts).getTime()) < AGENT_TTL_MS;
}

function isAgentLive(agent) {
  return agent.status === 'active' || agent.status === 'idle';
}

// Claude Code records gitBranch from the launch-time repo and never updates it
// when cwd shifts (Bash `cd`, submodule, sibling repo). Resolve on-demand from
// the live cwd instead. Cached per-cwd with a short TTL so a list refresh
// across N sessions sharing one cwd reads HEAD at most once per TTL window.
const gitBranchCache = new Map();
const GIT_BRANCH_TTL_MS = 30000;
const GIT_BRANCH_CACHE_MAX = 500;
function getGitBranch(cwd) {
  if (!cwd) return null;
  const now = Date.now();
  const cached = gitBranchCache.get(cwd);
  if (cached && now - cached.ts < GIT_BRANCH_TTL_MS) return cached.branch;
  const branch = readGitBranch(cwd);
  gitBranchCache.set(cwd, { branch, ts: now });
  if (gitBranchCache.size > GIT_BRANCH_CACHE_MAX) {
    const firstKey = gitBranchCache.keys().next().value;
    gitBranchCache.delete(firstKey);
  }
  return branch;
}

const worktrees = createWorktreeStore(jsonFile(WORKTREES_FILE));
const projectOfFolder = (dir) => worktrees.resolve(dir)?.repo || dir;

function getSessionLogStat(meta) {
  if (!meta.jsonlPath) return { mtime: null, hasMessages: false };
  try {
    const st = statSync(meta.jsonlPath);
    return { mtime: transcriptActivityMs(meta.jsonlPath, st), hasMessages: st.size > 1000 };
  } catch { return { mtime: null, hasMessages: false }; }
}

// A transcript write past the grace window after a marker means the session went on.
function movedOnSince(markerMs, logMtime) {
  return !!logMtime && logMtime > markerMs + WAITING_RESOLVE_GRACE_MS;
}

// The mod cannot delete _stop.json when the session works again.
function resumedSince(markerPath, logMtime) {
  if (!logMtime) return false;
  try { return movedOnSince(statSync(markerPath).mtimeMs, logMtime); }
  catch { return true; }
}

function checkAgentStatus(agentDir, stale, logMtime, isTeam) {
  const result = { hasActive: false, hasRunning: false, waitingForUser: null, unread: false };
  let names;
  try { names = readdirSync(agentDir); } catch { return result; }
  if (names.includes('_waiting.json')) result.waitingForUser = checkWaitingForUser(agentDir, logMtime);
  if (result.waitingForUser) result.hasActive = true;
  const stopped = names.includes('_stop.json') && !resumedSince(path.join(agentDir, '_stop.json'), logMtime);
  if (stale && !isTeam) {
    result.unread = stopped;
    return result;
  }
  try {
    for (const file of names.filter(f => f.endsWith('.jsonl') && !f.startsWith('_'))) {
      try {
        const agent = readAgentJsonl(path.join(agentDir, file));
        // Idle agents never mark a session active (an idle teammate lingers and
        // would pin the filter). Teams skip freshness so long-running teammates stay visible.
        if (agent.status === 'active' && (isTeam || isAgentFresh(agent))) {
          result.hasActive = true;
          result.hasRunning = true;
        }
        if (result.hasRunning) break;
      } catch { /* skip invalid */ }
    }
  } catch { /* ignore */ }
  result.unread = stopped && !result.hasRunning;
  return result;
}

// #endregion

// #region TEAMS
// isContained canonicalises both sides with realpath, which costs ~100x a plain
// path.join. This is called once per session on the /api/sessions hot path, and
// the verdict for a given name cannot change while TEAMS_DIR is fixed — so the
// resolved path (or the null rejection) is memoized.
const teamPathCache = new Map();
const TEAM_PATH_CACHE_MAX = 1000;

function teamConfigPath(teamName) {
  if (typeof teamName !== 'string' || !teamName) return null;
  if (teamPathCache.has(teamName)) return teamPathCache.get(teamName);
  const candidate = path.join(TEAMS_DIR, teamName, 'config.json');
  // TEAMS_DIR follows --dir / CLAUDE_CONFIG_DIR, so containment is checked against
  // the module-level constant rather than a hardcoded ~/.claude/teams.
  const configPath = isContained(candidate, TEAMS_DIR) ? candidate : null;
  if (teamPathCache.size >= TEAM_PATH_CACHE_MAX) teamPathCache.clear();
  teamPathCache.set(teamName, configPath);
  return configPath;
}

function isTeamSession(sessionId) {
  const configPath = teamConfigPath(sessionId);
  return !!configPath && existsSync(configPath);
}

const teamConfigCache = new Map();
// Every session gets a self-team and the session list loads them all, so a cap below the number of
// teams would read every config again on each request.
const TEAM_CACHE_MAX = 10000;

function loadTeamConfig(teamName) {
  const file = teamConfigPath(teamName);
  if (!file) return null;
  return cachedByMtime(teamConfigCache, teamName, file, () => JSON.parse(readFileSync(file, 'utf8')), null, TEAM_CACHE_MAX);
}

function resolveSessionId(sessionId) {
  const teamConfig = loadTeamConfig(sessionId);
  return (teamConfig?.leadSessionId) ? teamConfig.leadSessionId : sessionId;
}

function sessionMetaFor(sessionId) {
  const metadata = loadSessionMetadata();
  return metadata[sessionId] || metadata[resolveSessionId(sessionId)];
}

// Recent Claude Code releases auto-create a single-member "self-team" for every
// session: a teams/session-<id>/config.json whose only member is the "team-lead"
// (the session itself). These are not real multi-agent teams — surfacing them
// makes every solo session render a team badge, member panel, and (via the empty
// team-named task dir) a shared-task-list link. Treat them as plain sessions.
// As soon as a real teammate joins (members.length > 1) it becomes a true team again.
function isAutoSelfTeam(cfg) {
  if (!cfg || !Array.isArray(cfg.members)) return false;
  const namedSession = typeof cfg.name === 'string' && cfg.name.startsWith('session-');
  const soleLead = cfg.members.length === 0
    || (cfg.members.length === 1 && cfg.members[0]?.agentType === 'team-lead');
  return namedSession && soleLead;
}

// Claude Code 2.1.x stores a session's tasks in its self-team list (tasks/session-<id>/).
// Usually `cfg.leadSessionId` is that session and already has a card. But a resumed /
// continued session keeps writing to the original team's list while running under a new
// session id, so `leadSessionId` points at the original (often a ghost with no card) and
// the tasks can't be matched to the live session by id. The on-disk bridge is the
// live-session registry (~/.claude/sessions/<pid>.json): the team's `createdAt` ≈ the
// owning session's `startedAt` (both written at boot) and they share a cwd. Match on that.
const SELF_TEAM_BOOT_WINDOW_MS = 60 * 1000;
let liveSessionsCache = null;
let registryStateById = new Map();
let lastLiveSessionsScan = 0;
const LIVE_SESSIONS_TTL = 5000;
const replacedSessions = new Map();

function loadLiveSessions() {
  const now = Date.now();
  if (liveSessionsCache && now - lastLiveSessionsScan < LIVE_SESSIONS_TTL) return liveSessionsCache;
  const prev = liveSessionsCache;
  const entries = readRegistry(SESSIONS_DIR);
  liveSessionsCache = interactiveOnly(entries);
  registryStateById = registryStates(entries, now);
  lastLiveSessionsScan = now;
  noteReplacedSessions(prev, liveSessionsCache, replacedSessions, now, SESSION_STALE_MS);
  return liveSessionsCache;
}

// An open-but-idle interactive session keeps touching its JSONL (metadata-line
// rewrites), so mtime alone reads as activity for as long as the terminal stays
// open. A long command does the opposite: it works for minutes with no write.
// Claude Code's live-session registry knows the real state — trust its 'idle'
// and 'busy' over the mtime. No registry entry (or any other status) falls back
// to the mtime rule.
function registryState(sessionId) {
  loadLiveSessions();
  return registryStateById.get(sessionId);
}

// The registry entry of a session whose claude process is alive. Its name is the address
// SendMessage and ListAgents use.
const liveEntry = (sessionId) => loadLiveSessions().find((s) => s.sessionId === sessionId && s.pid && isPidAlive(s.pid));

function hasRecentLogActivity(sessionId, logAge) {
  const state = registryState(sessionId);
  if (replacedSessions.has(sessionId)) return false;
  return state === 'busy' || (logAge <= SESSION_STALE_MS && state !== 'idle');
}

// Visibility-only recency: hasRecentLogActivity widened by the post-turn grace
// window (ungated by registry-idle). Drives whether a session appears in the
// active list — never the "active" status badges, which stay on hasRecentLog.
function hasVisibleLogActivity(sessionId, logAge) {
  if (replacedSessions.has(sessionId)) return false;
  return logAge <= SESSION_GRACE_MS || hasRecentLogActivity(sessionId, logAge);
}

// Given a self-team config, return the live interactive session id that owns it
// (same cwd, startedAt within the boot window of the team's createdAt), or null.
function resolveSelfTeamOwner(cfg) {
  if (!cfg?.createdAt) return null;
  const teamCwd = cfg.members?.[0]?.cwd;
  if (!teamCwd) return null;
  let best = null, bestDelta = Infinity;
  for (const s of loadLiveSessions()) {
    if (s.cwd !== teamCwd) continue;
    const delta = Math.abs(s.startedAt - cfg.createdAt);
    if (delta <= SELF_TEAM_BOOT_WINDOW_MS && delta < bestDelta) {
      best = s.sessionId;
      bestDelta = delta;
    }
  }
  return best;
}

// Attach a team-named task dir's counts to a session card, preferring the most recently written
// dir (see taskDirBeats — "latest wins"). A resumed session owns several team dirs: a stale
// prior-boot dir plus the current run's dir; the older "most tasks wins" rule attached the stale
// dir when it had more tasks than the live one. The incumbent's mtime comes from the path-cached
// counts (every card.tasksDir was already passed through getTaskCounts by the caller, so this is a
// cache hit, not disk I/O). Caller passes the already-computed candidate counts.
function attachTeamTasks(card, teamTaskDir, teamName, counts) {
  let curMtime = -1, curCount = -1;
  if (card.tasksDir) {
    const cur = getTaskCounts(card.tasksDir);
    curMtime = taskDirMtime(cur);
    curCount = cur.taskCount;
  }
  if (taskDirBeats(taskDirMtime(counts), counts.taskCount, curMtime, curCount)) {
    Object.assign(card, {
      taskCount: counts.taskCount,
      completed: counts.completed,
      inProgress: counts.inProgress,
      pending: counts.pending,
      tasksDir: teamTaskDir,
      sharedTaskList: teamName,
    });
  }
}

// #endregion

// #region SHARED_STATE
// SSE clients for live updates
const clients = new Set();

// Cache for session metadata (refreshed periodically)
let sessionMetadataCache = {};
let lastMetadataRefresh = 0;
const METADATA_CACHE_TTL = 10000; // 10 seconds
// Watcher-driven invalidation. `change` events (append to existing jsonl) only
// dirty the one path so we can do a targeted refresh; `add` / `unlink` events
// are structural and force a full rescan.
const dirtyMetadataPaths = new Set();
let metadataNeedsFullScan = true;

// #endregion

// #region REQUEST_GUARDS
const SAFE_ID_RE = /^[a-zA-Z0-9_-]+$/;
function isSafeId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 128 && SAFE_ID_RE.test(id);
}

app.param('sessionId', (_req, res, next, val) => {
  if (!isSafeId(val)) return res.status(400).json({ error: 'Invalid session ID' });
  next();
});
app.param('taskId', (_req, res, next, val) => {
  if (!isSafeId(val)) return res.status(400).json({ error: 'Invalid task ID' });
  next();
});
// Team names are directory names under TEAMS_DIR, so /api/teams/:name was a
// straight traversal before this.
app.param('name', (_req, res, next, val) => {
  if (!isSafeId(val)) return res.status(400).json({ error: 'Invalid team name' });
  next();
});

app.use(SHOW_PATH, showBodyParser());
app.use(ASK_PATH, askBodyParser());
// Parse JSON bodies. A review of 50 comments at the field caps is about 450 kB.
app.use(express.json({ limit: '1mb' }));
// #endregion

// #region STATIC

// Under a hub, the hub hands over its SDK. Alone, public/vendor/claude-hub-sdk.js is a stub.
if (process.env.HUB_SDK_SERVER) require(process.env.HUB_SDK_SERVER).mount(app);

// app.js reads localStorage synchronously at startup, before any fetch could deliver the
// namespace, so it is injected into the page instead of served from /hub-config.
const STORAGE_NS = storageNamespace(CLAUDE_DIR);
const NS_DECL = 'window.__STORAGE_NS__ = null;';
const RAW_INDEX = readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
if (!RAW_INDEX.includes(NS_DECL)) throw new Error(`public/index.html is missing "${NS_DECL}"`);
const INDEX_HTML = RAW_INDEX.replace(NS_DECL, `window.__STORAGE_NS__ = ${JSON.stringify(STORAGE_NS)};`);
app.get(['/', '/index.html'], (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.type('html').send(INDEX_HTML);
});

// A session link opened outside the board, such as in a browser.
app.get('/s/:id', (req, res) => {
  if (!isUUID(req.params.id)) return res.status(404).send('Not a session link');
  res.redirect(`/?session=${req.params.id}`);
});

// Serve static files
app.get('/sw.js', (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'sw.js'));
});
app.use(express.static(path.join(__dirname, 'public')));
// #endregion

// #region SESSION_LIST

const messageCache = new Map();
const MESSAGE_CACHE_TTL = 5000;
const MAX_CACHE_ENTRIES = 200;
const compactSummaryCache = new Map();
const taskCountsCache = new Map();
const contextStatusCache = new Map();
const TASK_MAPS_DIR = path.join(AGENT_ACTIVITY_DIR, '_task-maps');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUUID(s) { return UUID_RE.test(s); }

function evictStaleCache(cache, max = MAX_CACHE_ENTRIES) {
  if (cache.size <= max) return;
  const oldest = cache.keys().next().value;
  if (oldest !== undefined) cache.delete(oldest);
}

let sessionToTaskListCache = null;
let lastTaskMapScan = 0;
const TASK_MAP_SCAN_TTL = 5000;

function loadAllTaskMaps() {
  const now = Date.now();
  if (sessionToTaskListCache && now - lastTaskMapScan < TASK_MAP_SCAN_TTL) return sessionToTaskListCache;

  const sessionToList = {};
  const listToSessions = {};
  if (!existsSync(TASK_MAPS_DIR)) {
    sessionToTaskListCache = { sessionToList, listToSessions };
    lastTaskMapScan = now;
    return sessionToTaskListCache;
  }
  try {
    for (const file of readdirSync(TASK_MAPS_DIR).filter(f => f.endsWith('.json'))) {
      const taskListName = file.replace(/\.json$/, '');
      const mapPath = path.join(TASK_MAPS_DIR, file);
      try {
        const map = JSON.parse(readFileSync(mapPath, 'utf8'));
        listToSessions[taskListName] = map;
        for (const sessionId of Object.keys(map)) {
          sessionToList[sessionId] = taskListName;
        }
      } catch { /* skip invalid */ }
    }
  } catch { /* ignore */ }
  sessionToTaskListCache = { sessionToList, listToSessions };
  lastTaskMapScan = now;
  return sessionToTaskListCache;
}

function getCustomTaskDir(sessionId) {
  const { sessionToList } = loadAllTaskMaps();
  const taskListName = sessionToList[sessionId];
  if (taskListName) {
    const dir = path.join(TASKS_DIR, taskListName);
    if (existsSync(dir)) return dir;
  }
  // Check team-named task directory (teams store tasks under ~/.claude/tasks/<teamName>/).
  // Match either the recorded leadSessionId, or — for 2.1.x self-teams whose lead is a
  // team-lead agent id — the live interactive session that owns the team (see resolveSelfTeamOwner).
  // A live session can own several team dirs at once: a stale dir from a prior boot of the same
  // session id, plus the current run's dir (a resume creates a fresh self-team). Pick the most
  // recently written dir ("latest wins") — the old "most tasks wins" rule picked the stale dir
  // whenever a completed prior run had accumulated more tasks than the live one. taskCount breaks
  // ties; empty dirs (no task mtime) lose, so a real dir still beats an empty self-team.
  if (existsSync(TEAMS_DIR)) {
    try {
      let bestDir = null, bestMtime = -1, bestCount = -1;
      for (const dir of readdirSync(TEAMS_DIR, { withFileTypes: true })) {
        if (!dir.isDirectory()) continue;
        const cfg = loadTeamConfig(dir.name);
        if (!cfg) continue;
        const owns = cfg.leadSessionId === sessionId
          || (isAutoSelfTeam(cfg) && resolveSelfTeamOwner(cfg) === sessionId);
        if (!owns) continue;
        const teamTaskDir = path.join(TASKS_DIR, dir.name);
        if (!existsSync(teamTaskDir)) continue;
        const counts = getTaskCounts(teamTaskDir);
        const mtime = taskDirMtime(counts);
        if (taskDirBeats(mtime, counts.taskCount, bestMtime, bestCount)) {
          bestMtime = mtime;
          bestCount = counts.taskCount;
          bestDir = teamTaskDir;
        }
      }
      if (bestDir) return bestDir;
    } catch (_) {}
  }
  return null;
}

// Where a session's task files live. The custom-list and team lookups can both miss, and
// the fallback is the plain per-session dir -- every route that touches a task file needs
// that same resolution, so it lives in one place.
function taskDirFor(sessionId) {
  return getCustomTaskDir(sessionId) || path.join(TASKS_DIR, sessionId);
}

function getTaskCounts(sessionPath) {
  const cached = taskCountsCache.get(sessionPath);
  if (cached) return cached;

  const { completed, inProgress, pending, newestTaskMtime } = countTaskDir(sessionPath);
  // Directory mtime bumps when task files are added/removed, so it stays fresh even for an
  // emptied dir (task list closed) that has no files left to date. Task-file mtime alone would
  // report 0 for such a dir and lose "latest wins" to a stale prior-boot dir.
  let dirMtime = 0;
  try { dirMtime = statSync(sessionPath).mtimeMs; } catch (_) {}

  const taskCount = completed + inProgress + pending;
  const result = { taskCount, completed, inProgress, pending, newestTaskMtime, dirMtime };
  taskCountsCache.set(sessionPath, result);
  return result;
}

// Last-write recency of a getTaskCounts() result, in ms: the newer of the directory mtime (bumps
// on add/remove, so it survives an emptied dir) and the newest task-file mtime (bumps on in-place
// status edits, which don't touch the dir). An emptied current dir thus still ranks by when it was
// cleared, letting it win "latest wins" over a stale prior-boot dir instead of reporting 0.
function taskDirMtime(counts) {
  const fileMtime = counts.newestTaskMtime ? counts.newestTaskMtime.getTime() : 0;
  return Math.max(counts.dirMtime || 0, fileMtime);
}

// "Latest wins" ranking for two owned task dirs of the same session: more recently written wins,
// taskCount breaks ties. Callers seed the incumbent with mtime/count -1 so the first candidate
// always wins.
function taskDirBeats(candMtime, candCount, curMtime, curCount) {
  return candMtime > curMtime || (candMtime === curMtime && candCount > curCount);
}

// A promise from loadFn is cached as is, so concurrent callers share one read, and a newer
// mtime starts no second read while it is pending: full-transcript scans stream for seconds.
function cachedByMtime(cache, cacheKey, filePath, loadFn, fallback, maxEntries, ttl = MESSAGE_CACHE_TTL) {
  try {
    const cached = cache.get(cacheKey);
    if (cached && (cached.pending || Date.now() - cached.ts < ttl)) return cached.data;
    const st = statSync(filePath);
    if (cached && cached.mtime === st.mtimeMs) {
      cached.ts = Date.now();
      return cached.data;
    }
    const entry = { data: loadFn(), mtime: st.mtimeMs, ts: Date.now() };
    if (typeof entry.data?.then === 'function') {
      entry.pending = true;
      entry.data = entry.data.catch(() => {
        if (cache.get(cacheKey) === entry) cache.delete(cacheKey);
        return fallback;
      }).finally(() => {
        entry.pending = false;
        entry.ts = Date.now();
      });
    }
    cache.set(cacheKey, entry);
    evictStaleCache(cache, maxEntries);
    return entry.data;
  } catch (_) { return fallback; }
}

// Express 4 does not pass a rejected handler promise to next(), and Node 24 exits on it.
function asyncRoute(fn) {
  return (req, res, next) => fn(req, res, next).catch(next);
}

const sessionDigestCache = new Map();
function getSessionDigest(jsonlPath) {
  return cachedByMtime(sessionDigestCache, jsonlPath, jsonlPath, () => buildSessionDigest(jsonlPath), { progressMap: {}, terminated: new Map() });
}

async function getProgressMap(jsonlPath) {
  return (await getSessionDigest(jsonlPath)).progressMap;
}

function readRecentMessages(jsonlPath, limit = 10) {
  return cachedByMtime(messageCache, `${jsonlPath}:${limit}`, jsonlPath, () => _readRecentMessagesUncached(jsonlPath, limit), []);
}

/**
 * Scan all project directories to find session JSONL files and extract slugs
 */
// Returns false when sessionId is unknown — caller must promote to full scan.
function refreshSessionMetadataPath(jsonlPath) {
  const sessionId = path.basename(jsonlPath, '.jsonl');
  if (!isSafeId(sessionId)) return false;
  const existing = sessionMetadataCache[sessionId];
  if (!existing) return false;
  let info;
  try {
    info = readSessionInfoFromJsonl(jsonlPath);
  } catch (_) {
    return false;
  }
  // Shadow JSONLs (continued from a worktree) hold only custom-title / agent-
  // name records — no projectPath. Don't let a shadow clobber the real entry.
  const shadow = existing.project && !info.projectPath;
  if (shadow) {
    if (!existing.slug && info.slug) existing.slug = info.slug;
    if (!existing.customTitle && info.customTitle) existing.customTitle = info.customTitle;
    if (!existing.agentName && info.agentName) existing.agentName = info.agentName;
    return true;
  }
  if (info.slug) existing.slug = info.slug;
  if (info.cwd) existing.cwd = info.cwd;
  if (info.gitBranch) existing.gitBranch = info.gitBranch;
  if (info.customTitle) existing.customTitle = info.customTitle;
  if (info.agentName) existing.agentName = info.agentName;
  if (info.logicalParentUuid) existing.logicalParentUuid = info.logicalParentUuid;
  if (info.compactBoundaryUuid) existing.compactBoundaryUuid = info.compactBoundaryUuid;
  existing.permissionMode = info.permissionMode;
  existing.cacheTtl = info.cacheTtl;
  if (info.scratchpadDir) existing.scratchpadDir = info.scratchpadDir;
  existing.lastReply = info.lastReply;
  return true;
}

function loadSessionMetadata() {
  const now = Date.now();

  if (!metadataNeedsFullScan && now - lastMetadataRefresh < METADATA_CACHE_TTL) {
    if (dirtyMetadataPaths.size > 0) {
      for (const p of dirtyMetadataPaths) {
        if (!refreshSessionMetadataPath(p)) {
          // Unknown sessionId — structural change snuck in. Promote to full.
          metadataNeedsFullScan = true;
          break;
        }
      }
      dirtyMetadataPaths.clear();
      if (!metadataNeedsFullScan) return sessionMetadataCache;
    } else {
      return sessionMetadataCache;
    }
  }

  const metadata = {};

  try {
    if (!existsSync(PROJECTS_DIR)) {
      return metadata;
    }

    const projectDirs = readdirSync(PROJECTS_DIR, { withFileTypes: true })
      .filter(d => d.isDirectory() && !kanbot.isOwnProjectDirName(d.name));

    for (const projectDir of projectDirs) {
      const projectPath = path.join(PROJECTS_DIR, projectDir.name);

      // Find all .jsonl files (session logs)
      const files = readdirSync(projectPath).filter(f => f.endsWith('.jsonl'));
      const sessionIds = [];

      // Read sessions-index.json first for canonical projectPath
      let indexProjectPath = null;
      const indexPath = path.join(projectPath, 'sessions-index.json');
      let indexEntries = [];
      if (existsSync(indexPath)) {
        try {
          const indexData = JSON.parse(readFileSync(indexPath, 'utf8'));
          indexEntries = indexData.entries || [];
          for (const entry of indexEntries) {
            if (entry.projectPath) { indexProjectPath = entry.projectPath; break; }
          }
        } catch {}
      }

      // First pass: read all JSONL files
      let resolvedProjectPath = null;
      for (const file of files) {
        const sessionId = file.replace('.jsonl', '');
        const jsonlPath = path.join(projectPath, file);
        const sessionInfo = readSessionInfoFromJsonl(jsonlPath);

        if (sessionInfo.projectPath && !resolvedProjectPath) {
          resolvedProjectPath = sessionInfo.projectPath;
        }

        const candidateProject = indexProjectPath || sessionInfo.projectPath || null;
        const existing = metadata[sessionId];
        // Same sessionId can appear in multiple project dirs (e.g. "shadow"
        // JSONLs that only hold custom-title/agent-name records when a session
        // is continued from a worktree). Don't let a weaker entry (no cwd, no
        // project) overwrite a previously resolved one — just merge scalars.
        if (existing?.project && !candidateProject) {
          if (!existing.slug && sessionInfo.slug) existing.slug = sessionInfo.slug;
          if (!existing.customTitle && sessionInfo.customTitle) existing.customTitle = sessionInfo.customTitle;
          if (!existing.agentName && sessionInfo.agentName) existing.agentName = sessionInfo.agentName;
          if (!existing.gitBranch && sessionInfo.gitBranch) existing.gitBranch = sessionInfo.gitBranch;
          sessionIds.push(sessionId);
          continue;
        }

        metadata[sessionId] = {
          slug: sessionInfo.slug,
          project: candidateProject,
          cwd: sessionInfo.cwd || null,
          gitBranch: sessionInfo.gitBranch || null,
          customTitle: sessionInfo.customTitle || null,
          agentName: sessionInfo.agentName || null,
          jsonlPath: jsonlPath,
          logicalParentUuid: sessionInfo.logicalParentUuid || null,
          compactBoundaryUuid: sessionInfo.compactBoundaryUuid || null,
          permissionMode: sessionInfo.permissionMode,
          cacheTtl: sessionInfo.cacheTtl || null,
          lastReply: sessionInfo.lastReply || null,
          scratchpadDir: sessionInfo.scratchpadDir || null
        };
        sessionIds.push(sessionId);
      }

      // Second pass: fill in missing project paths from siblings
      const canonicalProject = indexProjectPath || resolvedProjectPath;
      if (canonicalProject) {
        for (const sid of sessionIds) {
          if (!metadata[sid].project) {
            metadata[sid].project = canonicalProject;
          }
        }
      }

      // Apply index metadata (descriptions, custom titles, etc.)
      for (const entry of indexEntries) {
        if (entry.sessionId) {
          if (!metadata[entry.sessionId]) {
            metadata[entry.sessionId] = {
              slug: null,
              project: indexProjectPath || entry.projectPath || null,
              cwd: null,
              jsonlPath: null
            };
          }
          metadata[entry.sessionId].description = entry.description || null;
          if (entry.gitBranch) metadata[entry.sessionId].gitBranch = entry.gitBranch;
          if (entry.customTitle) metadata[entry.sessionId].customTitle = entry.customTitle;
          metadata[entry.sessionId].created = entry.created || null;
        }
      }
    }
  } catch (e) {
    console.error('Error loading session metadata:', e);
  }

  // For team sessions with no JSONL match, resolve from team config + parent session
  if (existsSync(TASKS_DIR)) {
    const taskDirs = readdirSync(TASKS_DIR, { withFileTypes: true })
      .filter(d => d.isDirectory());
    for (const dir of taskDirs) {
      if (!metadata[dir.name]) {
        const teamConfig = loadTeamConfig(dir.name);
        if (teamConfig) {
          const parentMeta = teamConfig.leadSessionId ? metadata[teamConfig.leadSessionId] : null;
          const leadMember = teamConfig.members?.find(m => m.agentId === teamConfig.leadAgentId) || teamConfig.members?.[0];
          const project = parentMeta?.project || leadMember?.cwd || teamConfig.working_dir || null;

          metadata[dir.name] = {
            slug: teamConfig.description || dir.name,
            project,
            jsonlPath: parentMeta?.jsonlPath || null,
            description: teamConfig.description || parentMeta?.description || null,
            gitBranch: parentMeta?.gitBranch || null,
            created: parentMeta?.created || null,
            isTeamLeader: false,
            teamLeaderId: teamConfig.leadSessionId || null
          };
        }
      }
    }
  }

  sessionMetadataCache = metadata;
  lastMetadataRefresh = now;
  metadataNeedsFullScan = false;
  dirtyMetadataPaths.clear();
  return metadata;
}

// Workflow (Workflow tool) runs are found by lib/workflow-index.js under
//   projects/<projEnc>/<sessionId>/workflows/ and .../subagents/workflows/
// A run's projEnc can differ from the session's own JSONL dir (the workflow
// may run from a different cwd), so we scan every project dir into a TTL-cached
// index rather than deriving the path from meta.jsonlPath. Isolated from the
// session-scan hot path: a single Map lookup per buildSessionObject call.
const WORKFLOW_INDEX_TTL_MS = 5000;
let workflowIndexCache = null; // Map<sessionId, runs[]>, see lib/workflow-index.js
let workflowIndexBuiltAt = 0;

function getWorkflowIndex() {
  const now = Date.now();
  if (workflowIndexCache && now - workflowIndexBuiltAt < WORKFLOW_INDEX_TTL_MS) return workflowIndexCache;
  workflowIndexCache = buildWorkflowIndex(PROJECTS_DIR);
  workflowIndexBuiltAt = now;
  return workflowIndexCache;
}

// Resolve a session's workflow runs, newest first. Tries the raw id then the
// team-lead resolution (a team session's runs live under the lead's dir).
function getWorkflowRuns(sessionId) {
  const idx = getWorkflowIndex();
  let list = idx.get(sessionId);
  if (!list?.length) {
    const alt = resolveSessionId(sessionId);
    if (alt && alt !== sessionId) list = idx.get(alt);
  }
  return list ? [...list].sort((a, b) => b.mtimeMs - a.mtimeMs) : [];
}

function getWorkflowInfoSummary(sessionId) {
  const list = getWorkflowIndex().get(sessionId);
  return { hasWorkflow: !!(list?.length), workflowCount: list ? list.length : 0 };
}

function getPlanInfo(slug) {
  if (!slug) return { hasPlan: false, planTitle: null, planPath: null };
  const planPath = path.join(PLANS_DIR, `${slug}.md`);
  if (!existsSync(planPath)) return { hasPlan: false, planTitle: null, planPath: null };
  try {
    const head = readFileSync(planPath, 'utf8').slice(0, 512);
    const match = head.match(/^#\s+(.+)$/m);
    return { hasPlan: true, planTitle: match ? match[1].trim() : null, planPath };
  } catch {
    return { hasPlan: true, planTitle: null, planPath };
  }
}

// Per-path incremental scan state. Populated lazily on first access and
// updated in place; the projectsWatcher event handler keeps entries warm so
// the request path does O(1) work in steady state.
const loopInfoStateByPath = new Map();

function refreshLoopInfoState(jsonlPath) {
  if (!jsonlPath) return null;
  const prev = loopInfoStateByPath.get(jsonlPath);
  const next = updateLoopInfo(jsonlPath, prev);
  if (next) loopInfoStateByPath.set(jsonlPath, next);
  return next;
}

function getLoopInfoSummary(meta) {
  const empty = { wakeupCount: 0, cronCount: 0, latest: null };
  // Schedules run only inside the claude process, so a stopped session has none.
  if (!meta?.jsonlPath || !meta.running) return empty;
  try {
    const state = refreshLoopInfoState(meta.jsonlPath);
    const filtered = filterActiveLoopInfo(buildLoopInfoFromState(state));
    return {
      wakeupCount: filtered.wakeups.length,
      cronCount: filtered.crons.length,
      latest: filtered.wakeups[filtered.wakeups.length - 1] || filtered.crons[filtered.crons.length - 1] || null
    };
  } catch (_) { return empty; }
}

function getSessionDisplayName(_sessionId, meta) {
  if (meta?.customTitle) return meta.customTitle;
  if (meta?.slug) return meta.slug;
  return null;
}

const getScratchpadDir = createScratchpadDirResolver({
  root: SCRATCHPAD_ROOT,
  resolveWorktree: worktrees.resolve,
  // Transcripts record the 8.3 short form on Windows; path checks and the watcher need the long one.
  toLong: realpathDeepest,
});

function buildSessionObject(id, meta, overrides = {}) {
  const logStat = overrides._logStat || getSessionLogStat(meta);
  const logMtime = logStat.mtime;
  const logAge = logMtime ? Date.now() - logMtime : Infinity;
  const worktree = worktrees.resolve(meta.project);
  const live = liveEntry(id);
  return {
    id,
    name: getSessionDisplayName(id, meta),
    peerName: live?.name || null,
    running: !!live,
    slug: meta.slug || null,
    project: meta.project || null,
    cwd: meta.cwd || null,
    description: meta.description || null,
    gitBranch: sessionGitBranch(meta, !!worktree, getGitBranch),
    worktree,
    customTitle: meta.customTitle || null,
    taskCount: 0,
    completed: 0,
    inProgress: 0,
    pending: 0,
    createdAt: meta.created || null,
    modifiedAt: overrides.modifiedAt || new Date(0).toISOString(),
    isTeam: false,
    memberCount: 0,
    hasMessages: logStat.hasMessages,
    hasActiveAgents: false,
    hasRunningAgents: false,
    hasWaitingForUser: false,
    unread: false,
    hasRecentLog: hasRecentLogActivity(id, logAge),
    hasRecentActivity: hasVisibleLogActivity(id, logAge),
    jsonlPath: meta.jsonlPath || null,
    tasksDir: null,
    projectDir: meta.jsonlPath ? path.dirname(meta.jsonlPath) : null,
    scratchpadDir: getScratchpadDir(id, meta),
    ...getContextFields(id, meta),
    ...getPlanInfo(meta.slug),
    ...getWorkflowInfoSummary(id),
    ...overrides,
    // Remove internal-only field
    _logStat: undefined,
  };
}

// #endregion

// #region SESSION_ROUTES
// What `inboxState` in public/app.js reads, plus the time that tells the page to ask for the reply again.
function inboxCountRow(s) {
  const { id, active, modifiedAt, running, unread, hasWaitingForUser, hasRecentLog, hasRunningAgents } = s;
  return { id, active, modifiedAt, running, unread, hasWaitingForUser, hasRecentLog, hasRunningAgents };
}

// API: List all sessions
app.get('/api/sessions', async (req, res) => {
  // Prevent browser caching
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  try {
    // Parse limit parameter (default: 20, "all" for unlimited)
    const limitParam = req.query.limit || '20';
    const limit = limitParam === 'all' ? null : parseInt(limitParam, 10);

    // `pinned=` from a board page loaded before the server kept pins is ignored.
    const includeIds = req.query.include ? new Set(req.query.include.split(',').filter(Boolean)) : new Set();
    const pins = req.query.pins === 'off' ? {} : sessionPins.state().pins;
    const pinnedIds = new Set(Object.keys(pins));
    for (const id of includeIds) pinnedIds.add(id);
    const activeFilter = req.query.filter === 'active';
    const terminalIds = new Set(terminal.ids());

    const metadata = loadSessionMetadata();
    const sessionsMap = new Map();

    // First, add sessions that have tasks directories
    const taskDirNames = new Set();
    if (existsSync(TASKS_DIR)) {
      const entries = readdirSync(TASKS_DIR, { withFileTypes: true });

      for (const entry of entries) {
        taskDirNames.add(entry.name);
        if (entry.isDirectory() && isUUID(entry.name)) {
          const sessionPath = path.join(TASKS_DIR, entry.name);
          // Get metadata for this session
          const meta = metadata[entry.name] || {};

          const logStat = getSessionLogStat(meta);
          const logMtime = logStat.mtime;
          const logAge = logMtime ? Date.now() - logMtime : Infinity;
          const stale = logAge > AGENT_STALE_MS;

          const isTeam = isTeamSession(entry.name);
          const teamConfig = isTeam ? loadTeamConfig(entry.name) : null;
          const resolvedAgentDir = path.join(AGENT_ACTIVITY_DIR, teamConfig?.leadSessionId || entry.name);
          const agentStatus = checkAgentStatus(resolvedAgentDir, stale, logMtime, isTeam);

          // Cheap-probe: when filter=active, skip expensive enrichment for inactive non-pinned sessions.
          // Mirrors the post-filter predicate using only signals already computed above.
          if (activeFilter && !pinnedIds.has(entry.name) && !terminalIds.has(entry.name)) {
            const cheaplyActive = logStat.hasMessages && (
              hasVisibleLogActivity(entry.name, logAge)
              || agentStatus.hasActive
              || !!agentStatus.waitingForUser
            );
            if (!cheaplyActive) continue;
          }

          const stat = statSync(sessionPath);
          const { taskCount, completed, inProgress, pending, newestTaskMtime } = getTaskCounts(sessionPath);

          // Use newest of: task file mtime, JSONL mtime, directory mtime
          let modifiedAt = newestTaskMtime ? newestTaskMtime.toISOString() : stat.mtime.toISOString();
          if (logMtime) {
            const jsonlMtime = new Date(logMtime).toISOString();
            if (jsonlMtime > modifiedAt) modifiedAt = jsonlMtime;
          }

          const memberCount = teamConfig?.members?.length || 0;
          const planInfo = getPlanInfo(meta.slug);

          sessionsMap.set(entry.name, buildSessionObject(entry.name, meta, {
            _logStat: logStat,
            taskCount,
            completed,
            inProgress,
            pending,
            modifiedAt,
            isTeam,
            memberCount,
            hasActiveAgents: agentStatus.hasActive,
            hasRunningAgents: agentStatus.hasRunning,
            hasWaitingForUser: !!agentStatus.waitingForUser,
            unread: agentStatus.unread,
            tasksDir: sessionPath,
            ...planInfo
          }));
        }
      }

      // Process custom task lists (non-UUID directories mapped via _task-maps)
      const { listToSessions } = loadAllTaskMaps();
      for (const [taskListName, map] of Object.entries(listToSessions)) {
        const customTaskDir = path.join(TASKS_DIR, taskListName);
        if (!existsSync(customTaskDir)) continue;
        const counts = getTaskCounts(customTaskDir);

        for (const [sessionId, info] of Object.entries(map)) {
          const existing = sessionsMap.get(sessionId);
          if (existing) {
            Object.assign(existing, {
              taskCount: counts.taskCount,
              completed: counts.completed,
              inProgress: counts.inProgress,
              pending: counts.pending,
              tasksDir: customTaskDir,
              sharedTaskList: taskListName,
            });
          } else {
            const meta = { ...(metadata[sessionId] || {}) };
            if (!meta.project && info.project) meta.project = info.project;
            const logStat = getSessionLogStat(meta);
            const logMtime = logStat.mtime;
            const logAge = logMtime ? Date.now() - logMtime : Infinity;
            const stale = logAge > AGENT_STALE_MS;
            const agentDir = path.join(AGENT_ACTIVITY_DIR, sessionId);
            const agentStatus = checkAgentStatus(agentDir, stale, logMtime, false);
            let modifiedAt = info.updatedAt || new Date(0).toISOString();
            if (logMtime) {
              const jsonlMtime = new Date(logMtime).toISOString();
              if (jsonlMtime > modifiedAt) modifiedAt = jsonlMtime;
            }
            sessionsMap.set(sessionId, buildSessionObject(sessionId, meta, {
              _logStat: logStat,
              taskCount: counts.taskCount,
              completed: counts.completed,
              inProgress: counts.inProgress,
              pending: counts.pending,
              modifiedAt,
              hasActiveAgents: agentStatus.hasActive,
              hasRunningAgents: agentStatus.hasRunning,
              hasWaitingForUser: !!agentStatus.waitingForUser,
              unread: agentStatus.unread,
              tasksDir: customTaskDir,
              sharedTaskList: taskListName,
            }));
          }
        }
      }
    }

    // Add sessions from metadata that don't have task directories
    for (const [sessionId, meta] of Object.entries(metadata)) {
      if (!sessionsMap.has(sessionId)) {
        const logStat = getSessionLogStat(meta);
        const logMtime = logStat.mtime;
        const logAge = logMtime ? Date.now() - logMtime : Infinity;
        const stale = logAge > AGENT_STALE_MS;
        const metaIsTeam = isTeamSession(sessionId);
        const metaAgentDir = path.join(AGENT_ACTIVITY_DIR, sessionId);
        const metaAgentStatus = checkAgentStatus(metaAgentDir, stale, logMtime, metaIsTeam);

        // Cheap-probe: no tasks here (metadata-only), so active = recent log OR live agent.
        if (activeFilter && !pinnedIds.has(sessionId) && !terminalIds.has(sessionId)) {
          const cheaplyActive = logStat.hasMessages && (
            hasVisibleLogActivity(sessionId, logAge) || metaAgentStatus.hasActive || !!metaAgentStatus.waitingForUser
          );
          if (!cheaplyActive) continue;
        }

        let modifiedAt = meta.created || null;
        if (logMtime) {
          const jsonlMtime = new Date(logMtime).toISOString();
          if (!modifiedAt || jsonlMtime > modifiedAt) modifiedAt = jsonlMtime;
        }
        sessionsMap.set(sessionId, buildSessionObject(sessionId, meta, {
          _logStat: logStat,
          modifiedAt: modifiedAt || new Date(0).toISOString(),
          hasActiveAgents: metaAgentStatus.hasActive,
          hasRunningAgents: metaAgentStatus.hasRunning,
          hasWaitingForUser: !!metaAgentStatus.waitingForUser,
          unread: metaAgentStatus.unread,
        }));
      }
    }

    // Add sessions from agent-activity that have _waiting.json but no tasks/metadata
    if (existsSync(AGENT_ACTIVITY_DIR)) {
      try {
        for (const dir of readdirSync(AGENT_ACTIVITY_DIR, { withFileTypes: true })) {
          if (!dir.isDirectory() || sessionsMap.has(dir.name)) continue;
          const agentDir = path.join(AGENT_ACTIVITY_DIR, dir.name);
          const meta = metadata[dir.name] || {};
          const logStat = getSessionLogStat(meta);
          const waiting = checkWaitingForUser(agentDir, logStat.mtime);
          if (!waiting) continue;
          sessionsMap.set(dir.name, buildSessionObject(dir.name, meta, {
            _logStat: logStat,
            modifiedAt: waiting.timestamp || new Date().toISOString(),
            hasActiveAgents: true,
            hasWaitingForUser: true,
          }));
        }
      } catch { /* ignore */ }
    }

    // Enrich leader sessions with team info and remove team-named duplicates
    const teamLeaderIds = new Set();
    if (existsSync(TEAMS_DIR)) {
      try {
        for (const dir of readdirSync(TEAMS_DIR, { withFileTypes: true })) {
          if (!dir.isDirectory()) continue;
          const cfg = loadTeamConfig(dir.name);
          if (!cfg?.leadSessionId) continue;
          const leaderId = cfg.leadSessionId;
          // Remove the team-named duplicate before bailing on self-teams. Otherwise an
          // auto-created session-<uuid> self-team dir leaves a duplicate session card whose
          // id (session-<uuid>) resolves no messages, so switching to it shows a stale log.
          if (sessionsMap.has(dir.name) && dir.name !== leaderId) sessionsMap.delete(dir.name);
          if (isAutoSelfTeam(cfg)) {
            // Self-teams are normally noise with an empty team-named task dir. But 2.1.x stores a
            // session's tasks in the self-team list (tasks/session-<id>/), so when it's non-empty
            // the tasks would be silently orphaned. Recover them: attach to the owning card — the
            // recorded leadSessionId when it has one, else the live session continuing it (resolved
            // from the session registry), else a freshly-built fallback lead card.
            if (!taskDirNames.has(dir.name)) continue;
            const teamTaskDir = path.join(TASKS_DIR, dir.name);
            const counts = getTaskCounts(teamTaskDir);

            const ownerCard = sessionsMap.get(leaderId) || sessionsMap.get(resolveSelfTeamOwner(cfg));
            if (ownerCard) {
              // Attach even when empty: a resumed session's freshly-emptied current dir (task list
              // closed) must be allowed to win "latest wins" and suppress its stale prior-boot dir,
              // otherwise the card resurfaces the previous tasks. attachTeamTasks ranks by recency.
              attachTeamTasks(ownerCard, teamTaskDir, dir.name, counts);
            } else {
              // No owner card to attach to — don't fabricate one for an empty stale self-team
              // (that is the original noise case the skip suppressed).
              if (counts.taskCount === 0) continue;
              const meta = metadata[leaderId] || {};
              const logStat = getSessionLogStat(meta);
              const logMtime = logStat.mtime;
              const logAge = logMtime ? Date.now() - logMtime : Infinity;
              const agentDir = path.join(AGENT_ACTIVITY_DIR, leaderId);
              const agentStatus = checkAgentStatus(agentDir, logAge > AGENT_STALE_MS, logMtime, false);
              const taskMtime = taskDirMtime(counts);
              const card = buildSessionObject(leaderId, meta, {
                _logStat: logStat,
                name: getSessionDisplayName(leaderId, meta) || cfg.name || dir.name,
                modifiedAt: new Date(Math.max(taskMtime, logMtime || 0)).toISOString(),
                hasActiveAgents: agentStatus.hasActive,
                hasRunningAgents: agentStatus.hasRunning,
                hasWaitingForUser: !!agentStatus.waitingForUser,
                unread: agentStatus.unread,
              });
              attachTeamTasks(card, teamTaskDir, dir.name, counts);
              sessionsMap.set(leaderId, card);
            }
            continue;
          }
          const existing = sessionsMap.get(leaderId);
          if (existing) {
            existing.isTeam = true;
            existing.teamName = dir.name;
            existing.memberCount = cfg.members?.length || 0;
            existing.name = existing.name || cfg.name || dir.name;
            teamLeaderIds.add(leaderId);
            // Attach team-named task directory if present.
            // Prefer team task dir over an empty session-UUID task dir — when a team session has
            // both a UUID-named dir (often empty: just .lock/.highwatermark) and a team-named dir
            // holding the real tasks, the leader card otherwise shows 0/0.
            if (taskDirNames.has(dir.name)) {
              const teamTaskDir = path.join(TASKS_DIR, dir.name);
              attachTeamTasks(existing, teamTaskDir, dir.name, getTaskCounts(teamTaskDir));
            }
            // Re-check agent status with isTeam=true
            const agentDir = path.join(AGENT_ACTIVITY_DIR, leaderId);
            const logStat = getSessionLogStat(metadata[leaderId] || {});
            const logAge = logStat.mtime ? Date.now() - logStat.mtime : Infinity;
            const agentStatus = checkAgentStatus(agentDir, logAge > AGENT_STALE_MS, logStat.mtime, true);
            existing.hasActiveAgents = agentStatus.hasActive;
            existing.hasRunningAgents = agentStatus.hasRunning;
          }
        }
      } catch (_) {}
    }

    // Task dirs and agent-activity name Kanbot's sessions too.
    for (const sid of sessionsMap.keys()) if (kanbot.isOwnSession(sid)) sessionsMap.delete(sid);

    // Correlate plan sessions with their implementation sessions (same slug)
    const slugGroups = new Map();
    for (const [_sid, session] of sessionsMap) {
      if (session.slug) {
        if (!slugGroups.has(session.slug)) slugGroups.set(session.slug, []);
        slugGroups.get(session.slug).push(session);
      }
    }
    for (const [_slug, group] of slugGroups) {
      if (group.length < 2) continue;
      group.sort((a, b) => new Date(a.modifiedAt) - new Date(b.modifiedAt));
      const planSession = group.find(s => s.hasPlan);
      const linkedSession = group.find(s => s !== planSession && !s.hasPlan && new Date(s.modifiedAt) >= new Date(planSession?.modifiedAt || 0));
      if (planSession && linkedSession) {
        planSession.hasWaitingForUser = false;
        planSession.planImplementationSessionId = linkedSession.id;
        linkedSession.planSourceSessionId = planSession.id;
      }
    }

    // Suppress parent sessions that have a compact continuation — compaction is involuntary
    // (context limit hit), not an intentional fork. Only the continuation is shown.
    // A fork off an already-compacted transcript looks identical from the metadata alone
    // (its copied compact_boundary gives the child a logicalParentUuid), so the verdict
    // comes from lookupParentSession, not from the anchor's presence.
    const compactSuppressed = new Set();
    for (const [sid] of sessionsMap) {
      const fork = forks.get(sid);
      if (fork) {
        sessionsMap.get(sid).forkedFromSessionId = fork.parent;
        continue;
      }
      // Cheap pre-gate: only a session with a boundary anchor can be a continuation,
      // and lookupParentSession reads JSONLs on a cold cache. A fork with no boundary
      // gets its badge only once a verdict exists (the info modal computes one).
      const parent = metadata[sid]?.logicalParentUuid ? lookupParentSession(sid) : peekParentVerdict(sid);
      if (parent?.relation === 'fork') sessionsMap.get(sid).forkedFromSessionId = parent.parentSessionId;
      if (parent?.relation !== 'compact' || !sessionsMap.has(parent.parentSessionId)) continue;
      compactSuppressed.add(parent.parentSessionId);
      sessionsMap.get(sid).continuedFromSessionId = parent.parentSessionId;
    }
    // Invariant: a running process is never a superseded lineage, whatever the heuristics say.
    if (compactSuppressed.size) {
      for (const s of loadLiveSessions()) compactSuppressed.delete(s.sessionId);
    }
    for (const sid of compactSuppressed) sessionsMap.delete(sid);

    // Backfill contextStatus for already-built sessions that are pinned
    for (const pid of pinnedIds) {
      const s = sessionsMap.get(pid);
      if (s && !s.contextStatus) Object.assign(s, getContextFields(pid, metadata[pid]));
    }

    // Ensure pinned sessions are in the map even if they weren't discovered
    for (const pid of pinnedIds) {
      if (sessionsMap.has(pid)) continue;
      const meta = metadata[pid];
      if (!meta) continue;
      const pinnedLogStat = getSessionLogStat(meta);
      const pinnedLogMtime = pinnedLogStat.mtime;
      let modifiedAt = meta.created || null;
      if (pinnedLogMtime) {
        const jsonlMtime = new Date(pinnedLogMtime).toISOString();
        if (!modifiedAt || jsonlMtime > modifiedAt) modifiedAt = jsonlMtime;
      }
      sessionsMap.set(pid, buildSessionObject(pid, meta, {
        _logStat: pinnedLogStat,
        modifiedAt: modifiedAt || new Date(0).toISOString(),
      }));
    }

    // The sidebar's Active rule (getFilteredSessions in public/app.js); the CLI reads `active`
    // instead of keeping its own copy. Pinned IDs bypass the filter.
    for (const [id, s] of sessionsMap) {
      s.active = terminalIds.has(id) || !!(s.hasMessages && (
        s.hasActiveAgents
        || s.hasWaitingForUser
        || s.hasRecentActivity
      ));
      if (activeFilter && !s.active && !pinnedIds.has(id)) sessionsMap.delete(id);
    }

    // Convert map to array and sort by most recently modified
    let sessions = Array.from(sessionsMap.values());
    sessions.sort((a, b) => new Date(b.modifiedAt) - new Date(a.modifiedAt));

    // Apply project filter before limit so the limit is per-project
    const projectFilter = req.query.project;
    // `include` is narrower than a pin: pinned rows survive the limit but still obey
    // the project filter, because pinning is a preference and the filter is an intent.
    // The client sends the session it currently has open, which it cannot render at all
    // if the row is missing — that one is not a preference.
    const unfiltered = sessions;
    if (projectFilter) {
      const matches = projectMatcher(String(projectFilter));
      sessions = sessions.filter(s => matches(s.project, s.worktree?.repo) || includeIds.has(s.id));
    }
    // The sidebar's 24h filter: projects with any transcript written in the window, so an older
    // session of such a project stays in.
    const recentHours = Number(req.query.recentHours);
    if (recentHours > 0) {
      const cutoff = Date.now() - recentHours * 3600 * 1000;
      const activity = projectActivity();
      sessions = sessions.filter(s => (activity.get(s.project) || 0) > cutoff || pinnedIds.has(s.id));
    }

    const paged = limit !== null && limit > 0;
    // The sidebar loads the next page on scroll while this is true. A header, so the body stays a plain array.
    res.setHeader('X-Has-More', String(paged && sessions.length > limit));
    res.setHeader('X-Total-Count', String(sessions.length));
    // Apply limit if specified, but always include pinned sessions
    if (paged) {
      const top = sessions.slice(0, limit);
      const topIds = new Set(top.map(s => s.id));
      const missingPinned = sessions.filter(s => pinnedIds.has(s.id) && !topIds.has(s.id));
      sessions = [...top, ...missingPinned];
    }
    // `nest=1` (zen on a project): the sidebar draws a nested child in its parent's place, so the
    // client needs both ends of each nest link of the page to place a session as the full list does.
    // Added after the limit, like pins, so they take no page slots.
    if (projectFilter && req.query.nest === '1') sessions = withNestRelatives(sessions, unfiltered);

    // Loop info can mean a full read of the transcript, so only the rows sent pay for it, and
    // `lite=1` (the CLI's group list and session map, which only count and name sessions) skips it.
    // Same for autoCompact: up to 3 settings stats per call.
    const lite = req.query.lite === '1';
    const autoCompactByProject = new Map();
    for (const s of sessions) {
      s.pin = pins[s.id] || null;
      if (lite) continue;
      s.loopInfo = getLoopInfoSummary(s);
      if (!s.contextStatus) continue;
      if (!autoCompactByProject.has(s.project)) autoCompactByProject.set(s.project, getAutoCompact(CLAUDE_DIR, s.project));
      s.autoCompact = autoCompactByProject.get(s.project);
    }

    const list = withDispatchMarker(sessions);
    // `inbox=1` adds the rows the Inbox lists, before the project, recent and page limits, so the
    // sidebar's request also feeds the count on the Inbox button. `include` rows are not Inbox rows.
    res.json(req.query.inbox === '1'
      ? { sessions: list, inbox: unfiltered.filter(s => s.active || pins[s.id]).map(inboxCountRow) }
      : list);
    startPrewarm();
  } catch (error) {
    console.error('Error listing sessions:', error);
    res.status(500).json({ error: 'Failed to list sessions' });
  }
});

// Ids of sessions whose id or name contains q, from any transcript, newest first. The client
// gets the rows through `/api/sessions?include=`. A linear scan is enough: ~4 ms for 10k ids,
// plus one stat per hit for the sort.
const SESSION_SEARCH_MIN = 3;
const SESSION_SEARCH_MAX = 20;
app.get('/api/sessions/search', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const text = String(req.query.q || '').trim().toLowerCase();
  if (text.length < SESSION_SEARCH_MIN) return res.json([]);
  const idQ = text.replace(/-/g, '');
  const searchIds = idQ.length >= SESSION_SEARCH_MIN && /^[0-9a-f]+$/.test(idQ);
  const hits = [];
  for (const [id, meta] of Object.entries(loadSessionMetadata())) {
    const name = getSessionDisplayName(id, meta);
    if ((searchIds && id.replace(/-/g, '').includes(idQ)) || name?.toLowerCase().includes(text)) {
      hits.push({ id, mtime: getSessionLogStat(meta).mtime || 0 });
    }
  }
  hits.sort((a, b) => b.mtime - a.mtime);
  res.json(hits.slice(0, SESSION_SEARCH_MAX).map((h) => h.id));
});

// The Inbox dialog's last reply and prompt per session. The page asks in batches of INBOX_BATCH.
// `lite=1` (the count on the Inbox button) gets only what the waiting rule reads. The page asks for
// a session once per change, so a cached answer is checked against the file each time (ttl 0).
const INBOX_BATCH = 50;
// An Inbox with more rows than the cache holds would read every transcript again on each open.
// A session can have two entries: the full one and the lite one.
const INBOX_CACHE_MAX = 4000;
const inboxCache = new Map();
app.get('/api/inbox', asyncRoute(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const ids = String(req.query.ids || '').split(',').filter(Boolean);
  if (ids.length > INBOX_BATCH) return res.status(400).json({ error: `At most ${INBOX_BATCH} ids` });
  const metadata = loadSessionMetadata();
  const none = { reply: null, prompt: null };
  const lite = req.query.lite === '1';
  const found = await Promise.all(ids.map(async (id) => {
    const file = Object.hasOwn(metadata, id) ? metadata[id].jsonlPath : null;
    const key = lite ? `${file}:lite` : file;
    const last = file
      ? await cachedByMtime(inboxCache, key, file, () => readLastExchange(file, { replyOnly: lite }), none, INBOX_CACHE_MAX, 0)
      : none;
    const { reply } = last;
    return [id, lite ? { reply: reply && { id: reply.id, kind: reply.kind, answered: reply.answered } } : last];
  }));
  res.json(Object.fromEntries(found));
}));

app.get('/api/sessions/known', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const known = new Map();
    for (const [id, meta] of Object.entries(loadSessionMetadata())) {
      known.set(id, { id, project: meta.project || null, name: getSessionDisplayName(id, meta) });
    }
    const add = (id, project = null) => {
      if (!known.has(id) && !kanbot.isOwnSession(id)) known.set(id, { id, project, name: null });
    };
    for (const dir of [TASKS_DIR, AGENT_ACTIVITY_DIR]) {
      if (!existsSync(dir)) continue;
      for (const d of readdirSync(dir, { withFileTypes: true })) if (d.isDirectory()) add(d.name);
    }
    for (const map of Object.values(loadAllTaskMaps().listToSessions)) {
      for (const [id, info] of Object.entries(map)) add(id, info.project || null);
    }
    res.json([...known.values()]);
  } catch (error) {
    console.error('Error listing known sessions:', error);
    res.status(500).json({ error: 'Failed to list known sessions' });
  }
});

function isTempPath(p) {
  return TEMP_ROOTS.some((root) => {
    const rel = path.relative(root, p);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  });
}

// Project path → newest transcript mtime among its sessions (undefined when none has one).
function projectActivity() {
  const activity = new Map();
  for (const meta of Object.values(loadSessionMetadata())) {
    if (!meta.project) continue;
    const mtime = getSessionLogStat(meta).mtime;
    const prev = activity.get(meta.project);
    if (!prev || (mtime && mtime > prev)) activity.set(meta.project, mtime);
  }
  return activity;
}

// API: Get distinct project paths with last-modified timestamps. A linked worktree is folded
// into its repo, which lists it under `worktrees`; the repo row exists even when only its
// worktrees have transcripts.
app.get('/api/projects', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const byRepo = new Map();
  for (const [project, mtime] of projectActivity()) {
    const repo = projectOfFolder(project);
    const key = normalizeProjectPath(repo);
    let row = byRepo.get(key);
    if (!row) {
      row = { path: repo, mtime: 0, worktrees: [] };
      byRepo.set(key, row);
    }
    if (repo === project) row.path = project;
    else row.worktrees.push(project);
    row.mtime = Math.max(row.mtime, mtime || 0);
  }
  const projects = [...byRepo.values()]
    .map((r) => ({
      path: r.path,
      modifiedAt: r.mtime ? new Date(r.mtime).toISOString() : null,
      ...(isTempPath(r.path) && { temp: true }),
      ...(r.worktrees.length && { worktrees: r.worktrees.sort() }),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
  res.json(projects);
});

const ownerRoutingInputs = () => ({
  dispatched,
  listToSessions: loadAllTaskMaps().listToSessions,
  metadata: loadSessionMetadata,
});

// API: Get tasks for a session
function addOwnerSessions(tasks, listIdOf) {
  const lists = new Set(tasks.filter((t) => t.owner).map(listIdOf));
  if (!lists.size) return;
  const linkOf = ownerLinks(lists, ownerRoutingInputs());
  for (const t of tasks) {
    const id = t.owner && linkOf(listIdOf(t), t.owner);
    if (id) t.ownerSessionId = id;
  }
}

app.get('/api/sessions/:sessionId', async (req, res) => {
  try {
    // A session that never used the board has no task dir. That is the common case and
    // an answer, not a failure; a 404 only reached the browser console.
    const tasks = (await readTaskDir(taskDirFor(req.params.sessionId))).map(({ task }) => task);

    // Sort by ID (numeric)
    tasks.sort((a, b) => parseInt(a.id, 10) - parseInt(b.id, 10));
    addOwnerSessions(tasks, () => req.params.sessionId);

    res.json(tasks);
  } catch (error) {
    console.error('Error getting session:', error);
    res.status(500).json({ error: 'Failed to get session' });
  }
});

// API: Get combined tasks for a project (all sessions + shared task lists)
app.get('/api/projects/:encodedPath/tasks', async (req, res) => {
  try {
    const projectPath = Buffer.from(req.params.encodedPath, 'base64').toString('utf8');
    const metadata = loadSessionMetadata();
    const taskDirs = new Set(
      Object.entries(metadata)
        .filter(([, m]) => m.project === projectPath)
        .map(([id]) => taskDirFor(id)),
    );

    const tasks = [];
    for (const dir of taskDirs) {
      const seenIds = new Set();
      for (const { task } of await readTaskDir(dir)) {
        if (seenIds.has(task.id)) continue;
        seenIds.add(task.id);
        task._taskDir = path.basename(dir);
        tasks.push(task);
      }
    }
    tasks.sort((a, b) => parseInt(a.id, 10) - parseInt(b.id, 10));
    addOwnerSessions(tasks, (t) => t._taskDir);
    res.json(tasks);
  } catch (error) {
    console.error('Error getting project tasks:', error);
    res.status(500).json({ error: 'Failed to get project tasks' });
  }
});

// API: Get session plan
app.get('/api/sessions/:sessionId/plan', async (req, res) => {
  try {
    const meta = sessionMetaFor(req.params.sessionId);
    // Most sessions have no saved plan, and the info modal asks for one every time it
    // opens, so "no plan" is a normal answer rather than a 404 in the console.
    const slug = meta?.slug;
    if (!slug) return res.json({ content: null });

    const planPath = path.join(PLANS_DIR, `${slug}.md`);
    if (!existsSync(planPath)) return res.json({ content: null });

    const content = await fs.readFile(planPath, 'utf8');
    res.json({ content, slug, path: planPath });
  } catch (error) {
    console.error('Error reading plan:', error);
    res.status(500).json({ error: 'Failed to read plan' });
  }
});

app.get('/api/sessions/:sessionId/loop', (req, res) => {
  try {
    const meta = sessionMetaFor(req.params.sessionId);
    if (!meta?.jsonlPath || !liveEntry(req.params.sessionId)) return res.json({ wakeups: [], crons: [] });
    const state = refreshLoopInfoState(meta.jsonlPath);
    const filtered = filterActiveLoopInfo(buildLoopInfoFromState(state));
    res.json({
      wakeups: [...filtered.wakeups].reverse(),
      crons: [...filtered.crons].reverse()
    });
  } catch (error) {
    console.error('Error reading loop info:', error);
    res.status(500).json({ error: 'Failed to read loop info' });
  }
});

// Memo for a cold read keyed on the file's identity, so a repeat ask costs the one stat
// it already pays to notice the file grew. `load` may return a promise: the promise is
// what gets cached, so concurrent callers share a single read, and a file that grows while
// it is pending starts no second one. Null when the file is gone.
function cachedByFileStat(cache, filePath, load) {
  let stat;
  try { stat = statSync(filePath); } catch (_) { return null; }
  const hit = cache.get(filePath);
  if (hit && (hit.pending || (hit.mtimeMs === stat.mtimeMs && hit.size === stat.size))) return hit.value;
  const entry = { mtimeMs: stat.mtimeMs, size: stat.size, value: load() };
  if (typeof entry.value?.then === 'function') {
    entry.pending = true;
    entry.value.finally(() => { entry.pending = false; }).catch(() => {});
  }
  cache.set(filePath, entry);
  return entry.value;
}

// Cold path — a full transcript scan, so the result is held until the file grows.
// The zen panel asks again on every re-render, which then costs one stat.
const artifactsByPath = new Map();

function getArtifactLinks(jsonlPath) {
  return cachedByFileStat(artifactsByPath, jsonlPath, () => readArtifactLinks(jsonlPath)) || [];
}

app.get('/api/sessions/:sessionId/artifacts', async (req, res) => {
  try {
    const meta = sessionMetaFor(req.params.sessionId);
    if (!meta?.jsonlPath) return res.json({ artifacts: [] });
    res.json({ artifacts: await getArtifactLinks(meta.jsonlPath) });
  } catch (error) {
    console.error('Error reading artifacts:', error);
    res.status(500).json({ error: 'Failed to read artifacts' });
  }
});

// A scratchpad is a folder plus a `scratchpad.json` manifest, rendered by the
// external `scratch` CLI. cck only recognizes the shape and launches the viewer —
// it reads nothing from the manifest, so the two stay independently versioned.
const SCRATCHPAD_MANIFEST = 'scratchpad.json';

// API: List one level of a session's scratchpad dir — the root, or the folder named by
// `?path=`, which is the absolute path a previous listing handed out and must still sit
// under the root. One readdir per request, never a walk: sessions drop clones and
// build output in there, and an unpruned walk costs three orders of magnitude more than
// the readdir. The client asks for a folder only when the user opens it. Measurements
// in docs/session-scanning.md.
app.get('/api/sessions/:sessionId/scratchpad-files', async (req, res) => {
  try {
    const metadata = loadSessionMetadata();
    const id = metadata[req.params.sessionId] ? req.params.sessionId : resolveSessionId(req.params.sessionId);
    const meta = metadata[id];
    const root = meta ? getScratchpadDir(id, meta) : null;
    if (!root) return res.json({ files: [] });

    const dir = resolveScratchSubdir(root, req.query.path);
    if (!dir) return res.status(400).json({ error: 'Path is outside the scratchpad dir' });

    // The harness creates the dir lazily, so "missing" is the common case and lists as empty.
    res.json({ files: await listScratchDir(dir) });
  } catch (error) {
    console.error('Error listing scratchpad files:', error);
    res.status(500).json({ error: 'Failed to list scratchpad files' });
  }
});

// API: List workflow scripts for a session. Parses each script's meta for the
// canonical name + description (cold path — only when the workflow modal opens).
app.get('/api/sessions/:sessionId/workflows', (req, res) => {
  try {
    const workflows = getWorkflowRuns(req.params.sessionId).map((w) => {
      const meta = getWorkflowMeta(w);
      return {
        id: w.id,
        name: meta.name || w.name,
        description: meta.description || null,
        modifiedAt: w.mtimeMs ? new Date(w.mtimeMs).toISOString() : null,
        hasSource: !!(w.path || w.recordPath),
      };
    });
    res.json({ workflows });
  } catch (error) {
    console.error('Error listing workflows:', error);
    res.status(500).json({ error: 'Failed to list workflows' });
  }
});

// API: Get a single workflow script's source. Looked up by id from the session's
// own script list (never built from the param), so the id can't traverse paths.
app.get('/api/sessions/:sessionId/workflows/:wfId', async (req, res) => {
  try {
    const wf = getWorkflowRuns(req.params.sessionId).find((w) => w.id === req.params.wfId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found' });
    const content = wf.path ? await fs.readFile(wf.path, 'utf8') : readWorkflowRecord(wf)?.script || null;
    res.json({ id: wf.id, name: wf.name, content });
  } catch (error) {
    console.error('Error reading workflow script:', error);
    res.status(500).json({ error: 'Failed to read workflow script' });
  }
});

// #endregion

// #region WORKFLOWS
const workflowMetaCache = new Map();
const workflowRecordCache = new Map();
const EMPTY_WORKFLOW_META = { name: null, description: null, phases: [] };
// A script never changes mid-run, and three endpoints parse the same file — one of them
// on a poll — so key the parse by the script's mtime.
function getWorkflowMeta(wf) {
  if (!wf.path) return readWorkflowRecord(wf)?.meta || EMPTY_WORKFLOW_META;
  return cachedByMtime(
    workflowMetaCache,
    wf.path,
    wf.path,
    () => parseWorkflowMeta(readFileSync(wf.path, 'utf8')),
    EMPTY_WORKFLOW_META,
  );
}

function readWorkflowRecord(wf) {
  if (!wf.recordPath) return null;
  return cachedByMtime(
    workflowRecordCache,
    wf.recordPath,
    wf.recordPath,
    () => parseWorkflowRecord(readFileSync(wf.recordPath, 'utf8')),
    null,
  );
}

// journal.jsonl records {type:'started',agentId,phase,label} then
// {type:'result',agentId,...} per workflow agent. Map agentId →
// {started, done, phase, label}; done count matches the "N/M agents" ratio the
// /workflows viewer shows.
const workflowJournalCache = new Map();
function workflowJournalPath(runDir) {
  return path.join(runDir, 'journal.jsonl');
}

function readWorkflowJournal(runDir) {
  const journalPath = workflowJournalPath(runDir);
  return cachedByMtime(workflowJournalCache, journalPath, journalPath, () => parseWorkflowJournal(journalPath), new Map());
}

function parseWorkflowJournal(journalPath) {
  const status = new Map();
  let content;
  try { content = readFileSync(journalPath, 'utf8'); } catch { return status; }
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (!o.agentId) continue;
    const e = status.get(o.agentId) || { started: false, done: false, phase: null, label: null };
    if (o.type === 'started') e.started = true;
    else if (o.type === 'result') e.done = true;
    if (o.phase) e.phase = o.phase;
    if (o.label) e.label = o.label;
    status.set(o.agentId, e);
  }
  return status;
}

// One definition of "how far along is this run", shared by the modal's /run view and
// the sidebar widget, so the two can never disagree about what counts as done.
function summarizeWorkflowJournal(journal) {
  const byPhase = new Map();
  const running = [];
  let startedCount = 0;
  let doneCount = 0;
  for (const e of journal.values()) {
    if (!e.started) continue;
    const phase = e.phase || '';
    const c = byPhase.get(phase) || { started: 0, done: 0 };
    startedCount++;
    c.started++;
    if (e.done) {
      doneCount++;
      c.done++;
    } else running.push(e.label || phase || 'agent');
    byPhase.set(phase, c);
  }
  return { startedCount, doneCount, byPhase, running };
}

// A workflow's run artifacts (journal + agent transcripts) live at
// <sessionDir>/subagents/workflows/<wfId>/, and the index finds it under any
// projEnc. The two probes cover a run dir made after the index was built (it is
// up to 5 s old): next to the script, then under the session dir from metadata.
// wfId comes from the trusted index (validated filename), so it can't traverse.
function resolveWorkflowRunDir(meta, wf) {
  if (wf.runDir) return wf.runDir;
  const rel = path.join('subagents', 'workflows', wf.id);
  if (wf.path) {
    const sessionDir = path.dirname(path.dirname(path.dirname(wf.path)));
    const fromScript = path.join(sessionDir, rel);
    if (existsSync(fromScript)) return fromScript;
  }
  if (meta.jsonlPath) {
    const local = path.join(sessionDirFromMeta(meta), rel);
    if (existsSync(local)) return local;
  }
  return null;
}

// API: Workflow run state — declared phases (from the script) plus the agent
// roster (type/model/output-tokens/duration/status) reconstructed from the run
// dir's journal + transcripts. The roster is flat: the journal carries each
// agent's phase and label, but the modal lists agents in start order.
app.get('/api/sessions/:sessionId/workflows/:wfId/run', async (req, res) => {
  try {
    const wf = getWorkflowRuns(req.params.sessionId).find((w) => w.id === req.params.wfId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found' });
    const parsed = getWorkflowMeta(wf);

    const sessionId = resolveSessionId(req.params.sessionId);
    const meta = loadSessionMetadata()[sessionId] || {};
    const runDir = resolveWorkflowRunDir(meta, wf);
    const journal = runDir ? readWorkflowJournal(runDir) : new Map();

    const agents = [];
    let stoppedAt = null;
    if (runDir) {
      let files = [];
      try { files = readdirSync(runDir).filter((f) => /^agent-.+\.jsonl$/.test(f)); } catch (_) {}
      for (const f of files) {
        const agentId = f.slice('agent-'.length, -'.jsonl'.length);
        const stats = (await extractTranscriptStats(path.join(runDir, f))) || {};
        const type = readSubagentMeta(path.join(runDir, f))?.agentType || null;
        const entry = journal.get(agentId);
        const durationMs = stats.firstTs && stats.lastTs ? new Date(stats.lastTs) - new Date(stats.firstTs) : null;
        if (stats.lastTs && (!stoppedAt || stats.lastTs > stoppedAt)) stoppedAt = stats.lastTs;
        agents.push({
          agentId,
          type,
          phase: entry?.phase || null,
          label: entry?.label || null,
          model: stats.model || null,
          outputTokens: stats.outputTokens || 0,
          durationMs,
          startedAt: stats.firstTs || null,
          status: entry?.done ? 'done' : 'running',
        });
      }
      agents.sort((a, b) => (a.startedAt || '').localeCompare(b.startedAt || ''));
    }
    // Roster is start-ordered, so the earliest start is simply the first agent.
    const startedAt = agents[0]?.startedAt || null;

    let { startedCount, doneCount } = summarizeWorkflowJournal(journal);
    if (!startedCount) {
      startedCount = agents.length;
      doneCount = agents.filter((a) => a.status === 'done').length;
    }

    res.json({
      id: wf.id,
      name: parsed.name || wf.name,
      description: parsed.description,
      phases: parsed.phases,
      agents,
      startedCount,
      doneCount,
      startedAt,
      stoppedAt,
    });
  } catch (error) {
    console.error('Error building workflow run view:', error);
    res.status(500).json({ error: 'Failed to build workflow run view' });
  }
});

// A workflow has no terminal journal entry, so "still running" is every started
// agent without a result plus a journal that moved recently — a run killed
// mid-flight would otherwise stay live forever.
const WORKFLOW_LIVE_MAX_IDLE_MS = 10 * 60 * 1000;
// Only the newest few scripts can hold the live run, and each miss costs two
// existsSync probes — a session that has accumulated scripts must not turn the
// poll into a scan of all of them.
const WORKFLOW_LIVE_MAX_RUNS = 3;

// API: The session's running workflow, or null. The zen panel polls this, so it
// reads the journal only — never the agent transcripts the /run view parses.
app.get('/api/sessions/:sessionId/workflow-live', (req, res) => {
  try {
    const sessionId = resolveSessionId(req.params.sessionId);
    const meta = loadSessionMetadata()[sessionId] || {};
    for (const wf of getWorkflowRuns(req.params.sessionId).slice(0, WORKFLOW_LIVE_MAX_RUNS)) {
      const runDir = resolveWorkflowRunDir(meta, wf);
      if (!runDir) continue;
      let mtimeMs = 0;
      try { mtimeMs = statSync(path.join(runDir, 'journal.jsonl')).mtimeMs; } catch { continue; }
      if (Date.now() - mtimeMs > WORKFLOW_LIVE_MAX_IDLE_MS) continue;

      const { startedCount, doneCount, byPhase, running } = summarizeWorkflowJournal(readWorkflowJournal(runDir));
      if (!startedCount || doneCount >= startedCount) continue;

      const parsed = getWorkflowMeta(wf);
      const declared = parsed.phases.map((p) => p.title);
      const extra = [...byPhase.keys()].filter((t) => t && !declared.includes(t));
      const phases = [...declared, ...extra].map((title) => ({
        title,
        started: byPhase.get(title)?.started || 0,
        done: byPhase.get(title)?.done || 0,
      }));

      return res.json({
        workflow: {
          id: wf.id,
          name: parsed.name || wf.name,
          startedCount,
          doneCount,
          phases,
          running: running.slice(0, 4),
        },
      });
    }
    res.json({ workflow: null });
  } catch (error) {
    console.error('Error building live workflow view:', error);
    res.status(500).json({ error: 'Failed to build live workflow view' });
  }
});

// API: Open a workflow script in VS Code
app.post('/api/sessions/:sessionId/workflows/:wfId/open', (req, res) => {
  try {
    const wf = getWorkflowRuns(req.params.sessionId).find((w) => w.id === req.params.wfId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found' });
    let target = wf.path;
    if (!target) {
      // The record's scriptPath can be gone or changed since the run, so open the source the run kept.
      const script = readWorkflowRecord(wf)?.script;
      if (!script) return res.status(404).json({ error: 'Workflow script not found' });
      target = path.join(os.tmpdir(), `claude-kanban-${wf.id}.js`);
      writeFileSync(target, script, 'utf8');
    }
    openInEditor([target]);
    res.json({ success: true });
  } catch (error) {
    console.error('Error opening workflow script in editor:', error);
    res.status(500).json({ error: 'Failed to open workflow script' });
  }
});

// API: Open session plan in VS Code
app.post('/api/sessions/:sessionId/plan/open', (req, res) => {
  try {
    const meta = sessionMetaFor(req.params.sessionId);
    const slug = meta?.slug;
    if (!slug) return res.status(404).json({ error: 'No plan found' });

    const planPath = path.join(PLANS_DIR, `${slug}.md`);
    if (!existsSync(planPath)) return res.status(404).json({ error: 'No plan found' });

    openInEditor([planPath]);
    res.json({ success: true });
  } catch (error) {
    console.error('Error opening plan in editor:', error);
    res.status(500).json({ error: 'Failed to open plan' });
  }
});

// #endregion

// #region OPEN_TARGETS
// API: Open folder (and optionally a file within it) in editor
app.post('/api/open-folder', (req, res) => {
  try {
    const { folder, file } = req.body;
    const targets = [folder ? assertOpenTarget(folder, 'folder') : CLAUDE_DIR];
    if (file) targets.push(assertOpenTarget(file, 'file'));
    openInEditor(targets);
    res.json({ success: true });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Error opening folder:', error);
    res.status(500).json({ error: 'Failed to open folder' });
  }
});

// API: Show a folder, or a file selected in its folder, in the OS file manager.
app.post('/api/reveal', (req, res) => {
  try {
    const target = assertOpenTarget(resolvePreviewPath(req.body?.path) || '', 'path');
    revealInFileManager(target);
    res.json({ success: true, path: target });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Error revealing path:', error);
    res.status(500).json({ error: 'Failed to open the file manager' });
  }
});

// API: Open file in editor — either an existing path ({ file }) or content as a temp file ({ content, title })
app.post('/api/open-in-editor', (req, res) => {
  try {
    const { content, title, file } = req.body;
    if (file) {
      const resolved = assertOpenTarget(file, 'file');
      openInEditor([resolved]);
      return res.json({ success: true, path: resolved });
    }
    if (!content) return res.status(400).json({ error: 'No content provided' });

    const safeName = (title || 'message').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 50);
    const hash = crypto.createHash('md5').update(content).digest('hex').slice(0, 8);
    const tmpFile = path.join(os.tmpdir(), `claude-kanban-${safeName}-${hash}.md`);
    require('node:fs').writeFileSync(tmpFile, content, 'utf8');

    openInEditor([tmpFile]);
    res.json({ success: true, path: tmpFile });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Error opening in editor:', error);
    res.status(500).json({ error: 'Failed to open in editor' });
  }
});

// Resolve a linked path to the pad the viewer wants: `<parent>/<name>` where
// `<name>/scratchpad.json` exists. Accepts either the manifest or its directory.
function resolveScratchpad(value) {
  const target = assertOpenTarget(value, 'path');
  const dir = path.basename(target).toLowerCase() === SCRATCHPAD_MANIFEST ? path.dirname(target) : target;
  if (!existsSync(path.join(dir, SCRATCHPAD_MANIFEST))) throw previewError(400, 'Not a scratchpad');
  return { dir, name: path.basename(dir), parent: path.dirname(dir) };
}

// .cmd/.bat cannot be spawned without a shell since the CVE-2024-27980 fix;
// scratch ships a real .exe, so resolve it rather than reintroducing one.
function scratchExecutable() {
  const bin = whichSync('scratch');
  if (!bin) return { error: 'scratch CLI not found on PATH' };
  const ext = path.extname(bin).toLowerCase();
  const file = ext === '.cmd' || ext === '.bat' ? exeBehindShim(bin) : bin;
  return file ? { file } : { error: 'scratch CLI cannot be launched without a shell' };
}

// API: Open a scratchpad in the external `scratch` viewer — the window outlives
// this request and cck never waits on it.
app.post('/api/scratchpad/open', (req, res) => {
  try {
    const { file, error } = scratchExecutable();
    if (!file) return res.status(501).json({ error });
    const { name, parent } = resolveScratchpad(req.body?.path);
    // `scratch ui` is a foreground supervisor: it reloads the window on edits and
    // quits on stdin EOF. So stdin must be an open pipe we never write to —
    // 'ignore' is /dev/null, which reads as EOF and closes the viewer at once.
    //
    // And no `detached`: on Windows that means DETACHED_PROCESS, which overrides
    // the CREATE_NO_WINDOW `windowsHide` asks for, so the bun shim allocates its
    // own console and a blank terminal window pops up next to the viewer.
    const child = spawn(file, ['ui', name, '--dir', parent], {
      stdio: ['pipe', 'ignore', 'ignore'],
      windowsHide: true,
    });
    child.on('error', (e) => console.error('scratch ui failed to start:', e.message));
    // Nothing is ever written to it, but an unhandled EPIPE when the user closes
    // the viewer would take the server down with it.
    child.stdin.on('error', () => {});
    child.stdin.unref();
    child.unref();
    res.json({ success: true, pad: name });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Error opening scratchpad:', error);
    res.status(500).json({ error: 'Failed to open scratchpad' });
  }
});

// #endregion

// #region AGENT_ROUTES
// API: Get team config
app.get('/api/teams/:name', (req, res) => {
  const config = loadTeamConfig(req.params.name);
  if (!config) return res.status(404).json({ error: 'Team not found' });
  config.configPath = path.join(TEAMS_DIR, req.params.name, 'config.json');
  res.json(config);
});

// API: Get agents for a session
// The resultUnavailable latch is persisted on the agent record. Bump this when
// extractAgentResultFromTranscript finds more, so agents latched earlier rescan once.
const RESULT_SCAN = 3;
// Same for the modelUnavailable latch and extractModelFromTranscript.
const MODEL_SCAN = 2;

// A background task dies with its claude process and leaves no notification, so one with no
// end counts as running only while the process that started it is alive.
async function sessionBackgroundTasks(sessionId, digest) {
  try {
    const live = liveEntry(sessionId);
    const now = Date.now();
    if (!digest) {
      const meta = loadSessionMetadata()[sessionId];
      if (!meta?.jsonlPath) return [];
      // No process and no recent write: nothing can run and every end is past the window.
      if (!live && now - (getSessionLogStat(meta).mtime || 0) > BACKGROUND_KEEP_MS) return [];
      digest = await getSessionDigest(meta.jsonlPath);
    }
    const tasks = digest?.backgroundTasks;
    if (!tasks?.length) return [];
    return tasks.filter((t) => {
      if (t.endedAt) return now - Date.parse(t.endedAt) < BACKGROUND_KEEP_MS;
      return !!live && Date.parse(t.startedAt) >= live.startedAt;
    });
  } catch (_) {
    return [];
  }
}

app.get('/api/sessions/:sessionId/agents', async (req, res) => {
  const sessionId = resolveSessionId(req.params.sessionId);
  const agentDir = path.join(AGENT_ACTIVITY_DIR, sessionId);
  if (!existsSync(agentDir)) {
    return res.json({ agents: [], waitingForUser: null, background: await sessionBackgroundTasks(sessionId) });
  }
  try {
    const metadata = loadSessionMetadata();
    const meta = metadata[sessionId] || {};
    const logMtime = getSessionLogStat(meta).mtime;
    const sessionStale = logMtime ? (Date.now() - logMtime) > AGENT_STALE_MS : true;

    let teamConfig = loadTeamConfig(req.params.sessionId);
    if (!teamConfig && existsSync(TEAMS_DIR)) {
      try {
        for (const td of readdirSync(TEAMS_DIR, { withFileTypes: true })) {
          if (!td.isDirectory()) continue;
          const cfg = loadTeamConfig(td.name);
          if (cfg && cfg.leadSessionId === sessionId) { teamConfig = cfg; break; }
        }
      } catch (_) {}
    }
    const isTeam = !!teamConfig;
    const teamMemberNames = isTeam ? new Set(teamConfig.members.map(m => m.name)) : null;

    const files = listAgentFiles(agentDir);
    const agents = [];
    for (const file of files) {
      try {
        const agent = readAgentJsonl(path.join(agentDir, file));
        if (isGhostAgent(agent)) continue;
        const agentTs = agent.updatedAt || agent.startedAt;
        const agentStale = !sessionStale && agentTs && (Date.now() - new Date(agentTs).getTime()) > AGENT_STALE_MS;
        if (!isAgentFresh(agent) || sessionStale || agentStale) {
          if (isAgentLive(agent)) {
            const agentName = agentDisplayName(agent);
            const isTeamMember = isTeam && agentName && teamMemberNames.has(agentName);
            if (!isTeamMember) {
              agent.status = 'stopped';
              if (!agent.stoppedAt) agent.stoppedAt = agent.updatedAt || agent.startedAt;
            }
          }
        }
        agents.push(agent);
      } catch { /* skip invalid */ }
    }
    const digest = meta.jsonlPath ? await getSessionDigest(meta.jsonlPath) : null;
    const liveAgents = agents.filter(isAgentLive);
    if (liveAgents.length && meta.jsonlPath) {
      try {
        const { terminated } = digest;
        if (terminated.size) {
          for (const agent of liveAgents) {
            const agentName = agentDisplayName(agent);
            if (agentName && terminated.has(agentName)) {
              const terminatedAt = terminated.get(agentName);
              if (terminatedAt && agent.startedAt && terminatedAt < agent.startedAt) continue;
              agent.status = 'stopped';
              agent.stoppedAt = agent.stoppedAt || new Date().toISOString();
              persistAgent(agentDir, agent);
            }
          }
        }
      } catch (_) {}
      // Mark agents whose spawning Agent tool_use was rejected by the user as stopped:
      // the parent will never read their output, so they're orphans. Match by agentId
      // when the digest already correlated tool_use→agent, else fall back to prompt text
      // (the plugin's mod doesn't record the spawning tool_use_id).
      try {
        const { rejectedAgentIds = new Set(), rejectedPrompts = new Set(), killedAgentIds = new Set() } = digest;
        if (rejectedAgentIds.size || rejectedPrompts.size || killedAgentIds.size) {
          for (const agent of liveAgents) {
            if (!isAgentLive(agent)) continue;
            let reason = null;
            if (killedAgentIds.has(agent.agentId)) reason = 'killed-by-harness';
            else if (rejectedAgentIds.has(agent.agentId) || (agent.prompt && rejectedPrompts.has(agent.prompt))) {
              reason = 'orphaned-by-rejection';
            }
            if (!reason) continue;
            agent.status = 'stopped';
            agent.stoppedAt = agent.stoppedAt || new Date().toISOString();
            agent.stopReason = agent.stopReason || reason;
            persistAgent(agentDir, agent);
          }
        }
      } catch (_) {}
    }

    const dirty = new Set();

    // Agents may be missing prompt/name/description because the parent's agent_progress
    // event or the subagent's own transcript hadn't been written yet at last poll. While
    // the agent is still active, keep retrying instead of latching *Unavailable permanently
    // (same pattern as agentsNeedingModel below). Each field shares the same resolve flow:
    // look up in progressMap by agentId, fall back to per-field extractor, persist only
    // on actual change.
    // progressMap is keyed by tool_use_id; re-key by agentId, first value per field wins.
    const byAgentId = {};
    if (meta.jsonlPath) {
      try {
        for (const entry of Object.values(digest.progressMap)) {
          byAgentId[entry.agentId] ||= {};
          const e = byAgentId[entry.agentId];
          for (const f of ['prompt', 'name', 'description', 'usage']) {
            if (entry[f] && !e[f]) e[f] = entry[f];
          }
        }
      } catch (_) {}
    }
    const reconcileFields = [
      {
        field: 'prompt',
        flag: 'promptUnavailable',
        lookup: (a) => {
          if (byAgentId[a.agentId]?.prompt) return byAgentId[a.agentId].prompt;
          try { return extractPromptFromTranscript(subagentJsonlForExtraction(meta, a.agentId)); } catch (_) { return null; }
        },
      },
      { field: 'agentName',   flag: 'agentNameUnavailable',   lookup: (a) => byAgentId[a.agentId]?.name || null },
      { field: 'description', flag: 'descriptionUnavailable', lookup: (a) => byAgentId[a.agentId]?.description || null },
    ];
    if (meta.jsonlPath) {
      for (const { field, flag, lookup } of reconcileFields) {
        for (const agent of agents) {
          if (agent[field]) continue;
          // Workflow subagents nest their transcript under subagents/workflows/;
          // pre-fix builds latched *Unavailable using the flat path, so always
          // re-attempt for them (the extractor resolves the nested path now).
          if (agent[flag] && !isAgentLive(agent) && agent.type !== 'workflow-subagent') continue;
          const value = lookup(agent);
          if (value) {
            agent[field] = value;
            delete agent[flag];
            dirty.add(agent);
          } else if (!isAgentLive(agent) && !agent[flag]) {
            agent[flag] = true;
            dirty.add(agent);
          }
        }
      }
    }

    const subMetas = new Map();
    const subMeta = (jsonl) => {
      if (!subMetas.has(jsonl)) subMetas.set(jsonl, readSubagentMeta(jsonl));
      return subMetas.get(jsonl);
    };

    // The plugin's start record carries the model; this covers sessions without it.
    const agentsNeedingModel = agents.filter(a => !a.model && a.modelUnavailable !== MODEL_SCAN);
    if (agentsNeedingModel.length && meta.jsonlPath) {
      for (const agent of agentsNeedingModel) {
        const jsonl = subagentJsonlForExtraction(meta, agent.agentId);
        let model = null;
        try { model = extractModelFromTranscript(jsonl); } catch (_) {}
        if (model) {
          agent.model = model;
          delete agent.modelUnavailable;
          delete agent.modelAlias;
          dirty.add(agent);
          continue;
        }
        // Until the transcript has an assistant line, show the requested alias.
        // agent.model stays empty so the exact id is still looked up.
        if (!agent.modelAlias) {
          let alias = subMeta(jsonl)?.model || null;
          if (alias === 'inherit') {
            try { alias = extractModelFromTranscript(meta.jsonlPath); } catch (_) { alias = null; }
          }
          if (alias) {
            agent.modelAlias = alias;
            dirty.add(agent);
          }
        }
        if (agent.status === 'stopped') {
          agent.modelUnavailable = MODEL_SCAN;
          dirty.add(agent);
        }
      }
    }

    if (meta.jsonlPath) {
      for (const agent of agents) {
        if (agent.parent !== undefined) continue;
        const sub = subMeta(subagentJsonlForExtraction(meta, agent.agentId));
        if (!sub && isAgentLive(agent)) continue;
        agent.parent = sub?.parentAgentId || null;
        dirty.add(agent);
      }
    }

    // Workflow-spawned subagents given a schema end on a forced StructuredOutput
    // tool call (background subagents on SubagentHandback) and never emit a text
    // lastMessage — surface that result as the agent's response.
    // Only stopped agents (complete transcript); latch
    // resultUnavailable so we tail-read at most once per agent. Workflow subagents
    // are exempt from the latch: the poll that flips them to "stopped" can beat the
    // transcript's final StructuredOutput line to disk, latching resultUnavailable
    // against an incomplete transcript — so always re-attempt for them, mirroring
    // the prompt/name/description reconcile above.
    const agentsNeedingResult = agents.filter(
      (a) => !a.lastMessage && !isAgentLive(a) && (a.resultUnavailable !== RESULT_SCAN || a.type === 'workflow-subagent'),
    );
    if (agentsNeedingResult.length && meta.jsonlPath) {
      for (const agent of agentsNeedingResult) {
        let result = null;
        try { result = extractAgentResultFromTranscript(subagentJsonlForExtraction(meta, agent.agentId)); } catch (_) {}
        if (result) agent.lastMessage = result;
        else agent.resultUnavailable = RESULT_SCAN;
        dirty.add(agent);
      }
    }

    for (const agent of dirty) persistAgent(agentDir, agent);
    const teamColors = {};
    if (teamConfig?.members) {
      for (const m of teamConfig.members) {
        if (m.name && m.color) teamColors[m.name] = m.color;
      }
      if (Object.keys(teamColors).length) {
        for (const agent of agents) {
          const name = agentDisplayName(agent);
          if (name && teamColors[name]) agent.color = teamColors[name];
        }
      }
    }

    // Collapse teammate re-spawns: when a teammate goes idle and is later re-engaged,
    // a fresh agentId is spawned. Hide older idle/stopped entries when a newer same-name
    // teammate exists; never hide an `active` agent (parallel teammate work would vanish).
    // Subagents (Explore, general-purpose, etc.) are not in teamMemberNames and bypass
    // dedup entirely, so parallel siblings of the same subagent type remain visible.
    let visibleAgents = agents;
    if (teamMemberNames?.size) {
      const groups = new Map();
      for (const a of agents) {
        const t = agentDisplayName(a);
        if (!t || !teamMemberNames.has(t)) continue;
        const list = groups.get(t) || [];
        list.push(a);
        groups.set(t, list);
      }
      const hidden = new Set();
      for (const list of groups.values()) {
        if (list.length < 2) continue;
        list.sort((a, b) => new Date(b.startedAt || 0) - new Date(a.startedAt || 0));
        for (const older of list.slice(1)) {
          if (older.status === 'idle' || older.status === 'stopped') hidden.add(older.agentId);
        }
      }
      if (hidden.size) visibleAgents = agents.filter(a => !hidden.has(a.agentId));
    }

    const waitingForUser = checkWaitingForUser(agentDir, logMtime);
    // Attached after persistAgent so it stays response-only.
    for (const agent of visibleAgents) {
      const usage = byAgentId[agent.agentId]?.usage;
      if (usage) agent.usage = usage;
    }
    res.json({ agents: visibleAgents, waitingForUser, teamColors, background: await sessionBackgroundTasks(sessionId, digest) });
  } catch {
    res.json({ agents: [], waitingForUser: null, background: [] });
  }
});

function clearActivityMarker(sessionId, file) {
  try { unlinkSync(path.join(AGENT_ACTIVITY_DIR, sessionId, file)); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
}

app.post('/api/sessions/:sessionId/waiting/discard', (req, res) => {
  try {
    clearActivityMarker(resolveSessionId(req.params.sessionId), '_waiting.json');
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Failed to discard waiting' });
  }
});

app.post('/api/sessions/:sessionId/read', (req, res) => {
  try {
    const sessionId = resolveSessionId(req.params.sessionId);
    terminal.markStatusSeen(sessionId);
    clearActivityMarker(sessionId, '_stop.json');
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Failed to mark session read' });
  }
});

// UI-driven approvals: answers the ask the plugin's mod is polling for by writing
// _decision-<id>.json next to the marker. The mod cannot delete files, so it clears
// the marker and leaves the decision, and a write for an ask that is already over
// is accepted anyway (D13); cleanupAgentActivity's sweep removes both kinds.
app.post('/api/sessions/:sessionId/waiting/respond', (req, res) => {
  const sessionId = resolveSessionId(req.params.sessionId);
  const dir = path.join(AGENT_ACTIVITY_DIR, sessionId);
  let marker = null;
  try { marker = JSON.parse(readFileSync(path.join(dir, '_waiting.json'), 'utf8')); }
  catch { /* missing or invalid → buildDecision reports 410 */ }
  // The gate stopped polling after waitSeconds — an orphaned decision file would
  // sit unconsumed while the card pretends the click worked.
  const refusal = marker && boardRefusal(marker, approvalsConfig());
  if (refusal) return res.status(refusal.status).json({ error: refusal.error });
  const result = buildDecision(marker, req.body || {});
  if (result.error) return res.status(result.status).json({ error: result.error });
  try {
    writeJsonAtomic(path.join(dir, decisionFileName(marker.id)), result.decision);
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Failed to write decision' });
  }
});

app.post('/api/sessions/:sessionId/agents/:agentId/stop', (req, res) => {
  const sessionId = resolveSessionId(req.params.sessionId);
  const agentId = sanitizeAgentId(req.params.agentId);
  const agentFile = path.join(AGENT_ACTIVITY_DIR, sessionId, `${agentId}.jsonl`);
  if (!existsSync(agentFile)) return res.status(404).json({ error: 'Agent not found' });
  try {
    const agent = readAgentJsonl(agentFile);
    agent.status = 'stopped';
    agent.stoppedAt = new Date().toISOString();
    const stopEvt = { agentId, type: agent.type, event: 'user-stop', status: 'stopped', stoppedAt: agent.stoppedAt, updatedAt: agent.stoppedAt };
    writeFileSync(agentFile, `${readFileSync(agentFile, 'utf8') + JSON.stringify(stopEvt)}\n`, 'utf8'); // sync — response depends on write
    clearActivityMarker(sessionId, '_waiting.json');
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Failed to stop agent' });
  }
});

// #endregion

// #region SUBAGENT_RESOLUTION
function sanitizeAgentId(raw) {
  return path.basename(raw).replace(/[^a-zA-Z0-9_-]/g, '');
}

function sessionDirFromMeta(meta) {
  return path.join(path.dirname(meta.jsonlPath), path.basename(meta.jsonlPath, '.jsonl'));
}

function subagentJsonlPath(meta, agentId) {
  return path.join(sessionDirFromMeta(meta), 'subagents', `agent-${agentId}.jsonl`);
}

// A subagent transcript is normally at <sessionDir>/subagents/agent-<id>.jsonl.
// Workflow-tool subagents nest one level deeper, under
// <sessionDir>/subagents/workflows/<wf_id>/agent-<id>.jsonl. Return whichever
// exists (flat first), else null.
function subagentJsonlInDir(sessionDir, agentId) {
  const flat = path.join(sessionDir, 'subagents', `agent-${agentId}.jsonl`);
  if (existsSync(flat)) return flat;
  const wfRoot = path.join(sessionDir, 'subagents', 'workflows');
  let wfDirs;
  try { wfDirs = readdirSync(wfRoot, { withFileTypes: true }); } catch { return null; }
  for (const wf of wfDirs) {
    if (!wf.isDirectory()) continue;
    const nested = path.join(wfRoot, wf.name, `agent-${agentId}.jsonl`);
    if (existsSync(nested)) return nested;
  }
  return null;
}

// Path for prompt/model extraction in agent enrichment: prefer the nested
// workflow-subagent transcript when the flat path is absent. Falls back to the
// flat path (which extract* handle gracefully when missing).
function subagentJsonlForExtraction(meta, agentId) {
  const resolved = meta.jsonlPath ? subagentJsonlInDir(sessionDirFromMeta(meta), agentId) : null;
  return resolved || subagentJsonlPath(meta, agentId);
}

// Claude Code can scatter a session's records across multiple project dirs
// (e.g. main repo + worktree) and across sibling sessionId dirs when a
// session is forked/resumed — the subagent JSONL stays under the original
// parent sessionId. Fall back to scanning when the derived path is missing.
const subagentPathCache = new Map();
function findSubagentJsonlInProject(projPath, sessionId, agentId) {
  const sameSid = subagentJsonlInDir(path.join(projPath, sessionId), agentId);
  if (sameSid) return sameSid;
  let sessions;
  try { sessions = readdirSync(projPath, { withFileTypes: true }); } catch { return null; }
  for (const sess of sessions) {
    if (!sess.isDirectory() || sess.name === sessionId) continue;
    const candidate = subagentJsonlInDir(path.join(projPath, sess.name), agentId);
    if (candidate) return candidate;
  }
  return null;
}
function resolveSubagentJsonl(meta, sessionId, agentId) {
  // Same session dir: flat path or nested under subagents/workflows/ (both checked here).
  const local = meta.jsonlPath ? subagentJsonlInDir(sessionDirFromMeta(meta), agentId) : null;
  if (local) return local;
  const key = `${sessionId}/${agentId}`;
  const cached = subagentPathCache.get(key);
  if (cached) return cached;
  let found = null;
  const parent = lookupParentSession(sessionId);
  if (parent.parentSessionId && parent.parentJsonlPath) {
    const projDir = path.dirname(parent.parentJsonlPath);
    const candidate = subagentJsonlInDir(path.join(projDir, parent.parentSessionId), agentId);
    if (candidate) found = candidate;
  }
  if (!found) {
    try {
      for (const proj of readdirSync(PROJECTS_DIR, { withFileTypes: true })) {
        if (!proj.isDirectory()) continue;
        found = findSubagentJsonlInProject(path.join(PROJECTS_DIR, proj.name), sessionId, agentId);
        if (found) break;
      }
    } catch (_) { /* projects dir missing */ }
  }
  if (found) subagentPathCache.set(key, found);
  return found || subagentJsonlPath(meta, agentId);
}

// Claude Code creates child sessions in two ways:
//   Fork: copies the parent's early messages verbatim (same UUIDs). Anchor = first UUID.
//   Compact: writes a compact_boundary record with logicalParentUuid in the preamble.
// Birthtime (not mtime) identifies the parent — mtime changes on resume, birthtime is immutable.
const FORK_ANCHOR_SCAN_LINES = 10;
function findForkAnchorUuid(jsonlPath) {
  let text;
  try { text = readFileSync(jsonlPath, 'utf8'); } catch { return null; }
  let firstUuid = null, scanned = 0;
  for (const l of text.split('\n')) {
    if (!l) continue;
    if (scanned++ >= FORK_ANCHOR_SCAN_LINES) break;
    try { const d = JSON.parse(l); if (!firstUuid && d.uuid) firstUuid = d.uuid; } catch { /* skip malformed */ }
  }
  return firstUuid;
}
// Fallback when the metadata cache lacks the boundary pair (older entries, cold cache).
// Reached only from lookupParentSession, whose result is cached (lib/parent-cache.js) —
// one read per session until its verdict goes stale, never per request.
// Bounded read (~1 MB) mirrors readSessionInfoFromJsonl's HEAD_MAX — compact_boundary
// always sits in the preamble before the first user/assistant record.
const COMPACT_ANCHOR_READ_MAX = 1048576;
// Returns { anchor, boundaryUuid } for the preamble compact_boundary, or null.
function findCompactBoundary(jsonlPath) {
  let fd;
  try {
    fd = openSync(jsonlPath, 'r');
    const buf = Buffer.alloc(COMPACT_ANCHOR_READ_MAX);
    const n = readSync(fd, buf, 0, COMPACT_ANCHOR_READ_MAX, 0);
    const text = buf.toString('utf8', 0, n);
    const lastNl = text.lastIndexOf('\n');
    const complete = lastNl >= 0 ? text.slice(0, lastNl) : text;
    for (const l of complete.split('\n')) {
      if (!l) continue;
      try {
        const d = JSON.parse(l);
        if (d.type === 'user' || d.type === 'assistant') return null;
        if (d.subtype === 'compact_boundary' && d.logicalParentUuid) {
          return { anchor: d.logicalParentUuid, boundaryUuid: d.uuid || null };
        }
      } catch { /* skip malformed */ }
    }
    return null;
  } catch { return null; }
  finally { if (fd !== undefined) { try { closeSync(fd); } catch {} } }
}
// forkProbeUuid (optional): the child's own compact_boundary uuid. It only shows up
// in the parent when the child copied the record — i.e. a fork off an already-compacted
// transcript, not a compact continuation. Probed once, on the winner's text, which the
// scan already read.
function findSessionContainingUuid(projectDir, targetUuid, excludeJsonlPath, maxBirthtimeMs, forkProbeUuid) {
  let files;
  try { files = readdirSync(projectDir); } catch { return null; }
  let best = null, bestBirthtime = Infinity, bestText = null;
  for (const f of files) {
    if (!f.endsWith('.jsonl')) continue;
    const fp = path.join(projectDir, f);
    if (fp === excludeJsonlPath) continue;
    let st;
    try { st = statSync(fp); } catch { continue; }
    const birthtime = st.birthtimeMs;
    if (maxBirthtimeMs != null && birthtime >= maxBirthtimeMs) continue;
    if (birthtime >= bestBirthtime) continue;
    let text;
    try { text = readFileSync(fp, 'utf8'); } catch { continue; }
    if (!text.includes(targetUuid)) continue;
    for (const l of text.split('\n')) {
      if (!l?.includes(targetUuid)) continue;
      try {
        const d = JSON.parse(l);
        if (d.uuid === targetUuid && d.sessionId) {
          best = { parentSessionId: d.sessionId, parentJsonlPath: fp, parentIno: st.ino, isFork: false };
          bestBirthtime = birthtime;
          bestText = text;
          break;
        }
      } catch { /* skip */ }
    }
  }
  if (!best) return null;
  if (forkProbeUuid) best.isFork = bestText.includes(forkProbeUuid);
  return best;
}
function lookupParentSession(sessionId) {
  const meta = loadSessionMetadata()[sessionId];
  const known = getParentVerdict(sessionId, meta);
  if (known) return known;
  let self = null, parentIno = null;
  // relation is the single verdict: 'none' (no parent found), 'compact' (this session
  // continues a lineage the parent could not hold) or 'fork' (an intentional branch off
  // a parent that keeps its own life). isCompact/isFork are derived views of it.
  const result = { parentSessionId: null, parentJsonlPath: null, relation: 'none', isCompact: false, isFork: false };
  if (meta?.jsonlPath) {
    // Metadata entries cached before compactBoundaryUuid existed carry the anchor
    // without the boundary uuid — re-read rather than lose fork detection.
    const boundary = (meta.logicalParentUuid && meta.compactBoundaryUuid)
      ? { anchor: meta.logicalParentUuid, boundaryUuid: meta.compactBoundaryUuid }
      : findCompactBoundary(meta.jsonlPath);
    const compactAnchor = boundary?.anchor ?? meta.logicalParentUuid ?? null;
    // A fork copies the parent's early records verbatim, so its first uuid is the anchor.
    const anchorUuid = compactAnchor ?? findForkAnchorUuid(meta.jsonlPath);
    if (anchorUuid) {
      try { self = statSync(meta.jsonlPath); } catch { /* ignore */ }
      if (self) {
        const hit = findSessionContainingUuid(path.dirname(meta.jsonlPath), anchorUuid, meta.jsonlPath, self.birthtimeMs, boundary?.boundaryUuid);
        if (hit) {
          // No compact boundary at all → fork by construction; with one, the copied
          // boundary uuid (hit.isFork) is what separates a fork from a continuation.
          result.parentSessionId = hit.parentSessionId;
          result.parentJsonlPath = hit.parentJsonlPath;
          result.relation = (!compactAnchor || hit.isFork) ? 'fork' : 'compact';
          parentIno = hit.parentIno;
        }
      }
    }
  }
  result.isCompact = result.relation === 'compact';
  result.isFork = result.relation === 'fork';
  // No anchor yet means the head is not written; that "no parent" is not a verdict.
  if (self) setParentVerdict(sessionId, meta, self, parentIno, result);
  return result;
}
// #endregion

// #region MESSAGE_ROUTES
app.get('/api/sessions/:sessionId/parent', (req, res) => {
  res.json(lookupParentSession(resolveSessionId(req.params.sessionId)));
});

app.get('/api/sessions/:sessionId/agents/:agentId/messages', (req, res) => {
  const sessionId = resolveSessionId(req.params.sessionId);
  const agentId = sanitizeAgentId(req.params.agentId);
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 100);
  const metadata = loadSessionMetadata();
  const meta = metadata[sessionId];
  if (!meta?.jsonlPath) return res.json({ messages: [], agentId });
  const subagentJsonl = resolveSubagentJsonl(meta, sessionId, agentId);
  if (!existsSync(subagentJsonl)) return res.json({ messages: [], agentId });
  const messages = readRecentMessages(subagentJsonl, limit);
  res.json({ messages, agentId });
});

app.get('/api/sessions/:sessionId/agents/:agentId/messages/stream', (req, res) => {
  const sessionId = resolveSessionId(req.params.sessionId);
  const agentId = sanitizeAgentId(req.params.agentId);
  const metadata = loadSessionMetadata();
  const meta = metadata[sessionId];
  if (!meta?.jsonlPath) {
    res.status(404).json({ error: 'Session not found' });
    return;
  }
  const subagentJsonl = resolveSubagentJsonl(meta, sessionId, agentId);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive'
  });
  res.write('\n');

  let lastSize = existsSync(subagentJsonl) ? statSync(subagentJsonl).size : 0;

  const watcher = chokidar.watch(subagentJsonl, {
    persistent: true,
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 }
  });

  let closed = false;
  const cleanup = () => { if (!closed) { closed = true; watcher.close(); } };

  function emitMessages() {
    const messages = readRecentMessages(subagentJsonl, 50);
    lastSize = statSync(subagentJsonl).size;
    res.write(`event: agent-log-update\ndata: ${JSON.stringify({ messages, agentId })}\n\n`);
  }

  watcher.on('change', () => {
    try {
      if (statSync(subagentJsonl).size <= lastSize) return;
      emitMessages();
    } catch (_) {}
  });

  watcher.on('add', () => {
    try { emitMessages(); } catch (_) {}
  });

  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
});

async function sendSessionMessages(req, res) {
  const limit = Math.min(parseInt(req.query.limit, 10) || 10, 50);
  const before = req.query.before || null;
  const meta = sessionMetaFor(req.params.sessionId);
  const jsonlPath = meta?.jsonlPath;
  if (!jsonlPath) return res.json({ messages: [], hasMore: false, sessionId: req.params.sessionId });
  let messages, hasMore;
  if (before) {
    const page = _readMessagesPageUncached(jsonlPath, limit, before);
    messages = page.messages;
    hasMore = page.hasMore;
  } else {
    messages = readRecentMessages(jsonlPath, limit + 1);
    hasMore = messages.length > limit;
    if (hasMore) messages = messages.slice(-limit);
  }
  const compactedMsgs = messages.filter(m => m.systemLabel === 'Compacted');
  const compactPromise = compactedMsgs.some(m => !m.compactSummary)
    ? cachedByMtime(compactSummaryCache, jsonlPath, jsonlPath, () => readCompactSummaries(jsonlPath), [])
    : null;
  const agentMessages = messages.filter(m => m.tool === 'Agent' && m.toolUseId);
  if (agentMessages.length) {
    const progressMap = await getProgressMap(jsonlPath);
    const resolvedSid = resolveSessionId(req.params.sessionId);
    const agentDir = path.join(AGENT_ACTIVITY_DIR, resolvedSid);
    for (const msg of agentMessages) {
      const entry = progressMap[msg.toolUseId];
      if (entry) {
        msg.agentId = entry.agentId;
        if (entry.description) msg.agentDescription = entry.description;
        if (entry.usageText) msg.agentUsage = entry.usageText;
        if (entry.prompt && !msg.agentPrompt) msg.agentPrompt = entry.prompt;
        try {
          const agentFile = path.join(agentDir, `${entry.agentId}.jsonl`);
          const agent = readAgentJsonl(agentFile);
          if (agent.lastMessage) msg.agentLastMessage = agent.lastMessage;
          if (agent.prompt && !msg.agentPrompt) msg.agentPrompt = agent.prompt;
          const prompt = msg.agentPrompt || entry.prompt;
          if (prompt && !agent.prompt) {
            agent.prompt = prompt;
            persistAgent(agentDir, agent);
          }
        } catch (_) {}
      }
    }
    // Mid-run fallback: the progressMap only carries agentId once the agent completes
    // (this build writes no agent_progress lines), so a still-running subagent's launch
    // row has no agentId yet — leaving its ⇗ link / agent modal inert until completion.
    // Correlate by PROMPT against the live agent-activity files (which know the agentId
    // from launch): the activity prompt is the launch prompt plus appended harness
    // boilerplate, so the tool_use prompt is a prefix. Resolving agentId here makes the
    // row behave identically while running as it does after it finishes.
    const unresolved = agentMessages.filter(m => !m.agentId && m.agentPrompt);
    if (unresolved.length && existsSync(agentDir)) {
      const activity = listAgentFiles(agentDir)
        .map((f) => { try { return readAgentJsonl(path.join(agentDir, f)); } catch (_) { return null; } })
        .filter((a) => a?.agentId && a.prompt);
      const usedIds = new Set(agentMessages.map(m => m.agentId).filter(Boolean));
      for (const msg of unresolved) {
        const key = msg.agentPrompt.slice(0, 200);
        const match = activity.find(a =>
          !usedIds.has(a.agentId) &&
          (!msg.agentType || a.type === msg.agentType) &&
          a.prompt.startsWith(key)
        );
        if (match) {
          msg.agentId = match.agentId;
          usedIds.add(match.agentId);
          if (match.lastMessage) msg.agentLastMessage = match.lastMessage;
        }
      }
    }
  }
  if (compactPromise) fillCompactSummaries(compactedMsgs, await compactPromise);
  // The client keeps needing toolUseId when it builds a follow-up URL from it:
  // lazy-fetching a truncated tool result, or fetching each tool-result image.
  const clientNeedsToolUseId = (msg) => msg.toolResultTruncated || msg.toolResultImageCount;
  for (const msg of messages) {
    if (msg.toolUseId && !clientNeedsToolUseId(msg)) delete msg.toolUseId;
    delete msg.promptId;
  }
  res.json({ messages, hasMore, sessionId: req.params.sessionId });
}

app.get('/api/sessions/:sessionId/messages', asyncRoute(sendSessionMessages));

async function sendFullToolResult(req, res, jsonlPath) {
  if (!jsonlPath) return res.status(404).json({ error: 'session not found' });
  const content = await readFullToolResult(jsonlPath, req.params.toolUseId);
  if (content == null) return res.status(404).json({ error: 'tool result not found' });
  res.json({ toolUseId: req.params.toolUseId, content });
}

app.get('/api/sessions/:sessionId/tool-result/:toolUseId', asyncRoute(async (req, res) => {
  const meta = sessionMetaFor(req.params.sessionId);
  await sendFullToolResult(req, res, meta?.jsonlPath);
}));

app.get('/api/sessions/:sessionId/agents/:agentId/tool-result/:toolUseId', asyncRoute(async (req, res) => {
  const sessionId = resolveSessionId(req.params.sessionId);
  const meta = loadSessionMetadata()[sessionId];
  await sendFullToolResult(req, res, meta?.jsonlPath && resolveSubagentJsonl(meta, sessionId, sanitizeAgentId(req.params.agentId)));
}));

const toolStatsCache = new Map();

async function buildToolStats(jsonlPath) {
  const toolUseById = {};     // tool_use_id -> { displayName, isSkill }
  const seenResults = new Set();
  const toolMap = {};         // displayName -> { count, success, failed, outputBytes }
  const skillPromptIds = {};  // promptId -> [skillDisplayName, ...]
  const promptOutputBytes = {}; // promptId -> total outputBytes in that turn

  for await (const line of readLines(jsonlPath)) {
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch (_) { continue; }

    if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
      for (const block of obj.message.content) {
        if (block.type === 'tool_use' && block.name && block.id) {
          const isSkill = block.name === 'Skill';
          const displayName = isSkill && block.input?.skill
            ? `Skill(${block.input.skill})`
            : block.name === 'Agent' && block.input?.subagent_type
            ? `Agent(${block.input.subagent_type})`
            : block.name;
          toolUseById[block.id] = { displayName, isSkill };
        }
      }
    } else if (obj.type === 'user' && Array.isArray(obj.message?.content)) {
      const promptId = obj.promptId;
      for (const block of obj.message.content) {
        if (block.type !== 'tool_result' || !block.tool_use_id) continue;
        const entry = toolUseById[block.tool_use_id];
        if (!entry) continue;
        const { displayName, isSkill } = entry;
        seenResults.add(block.tool_use_id);
        if (!toolMap[displayName]) toolMap[displayName] = { count: 0, success: 0, failed: 0, rejected: 0, outputBytes: 0 };
        toolMap[displayName].count++;
        const raw = typeof block.content === 'string' ? block.content
          : Array.isArray(block.content) ? block.content.map(b => b.text || '').join('\n') : '';
        const bytes = raw.length;
        toolMap[displayName].outputBytes += bytes;
        if (promptId) {
          promptOutputBytes[promptId] = (promptOutputBytes[promptId] || 0) + bytes;
          if (isSkill) {
            if (!skillPromptIds[promptId]) skillPromptIds[promptId] = [];
            skillPromptIds[promptId].push(displayName);
          }
        }
        const isRejected = typeof obj.toolUseResult === 'string' && /rejected/i.test(obj.toolUseResult);
        if (isRejected) toolMap[displayName].rejected++;
        else {
          const lower = raw.toLowerCase();
          const failed = /^error/i.test(raw.trimStart())
            || /exit code [1-9]/.test(lower)
            || lower.includes('command failed')
            || (lower.includes('failed') && lower.includes('error'));
          if (failed) toolMap[displayName].failed++;
          else toolMap[displayName].success++;
        }
      }
    }
  }

  // Count tool_use blocks that never got a tool_result
  for (const [id, { displayName }] of Object.entries(toolUseById)) {
    if (seenResults.has(id)) continue;
    if (!toolMap[displayName]) toolMap[displayName] = { count: 0, success: 0, failed: 0, rejected: 0, outputBytes: 0 };
    toolMap[displayName].count++;
  }

  // Approximate Skill impact: replace tiny dispatch bytes with the full turn's output
  for (const [promptId, skillNames] of Object.entries(skillPromptIds)) {
    const turnBytes = promptOutputBytes[promptId] || 0;
    for (const name of skillNames) {
      if (toolMap[name]) toolMap[name].outputBytes = turnBytes;
    }
  }

  let totalCalls = 0, totalFailed = 0, totalRejected = 0, totalOutputBytes = 0;
  for (const s of Object.values(toolMap)) {
    totalCalls += s.count;
    totalFailed += s.failed;
    totalRejected += s.rejected;
    totalOutputBytes += s.outputBytes || 0;
  }
  const uniqueTools = Object.keys(toolMap).length;

  const tools = [];
  for (const [name, stats] of Object.entries(toolMap)) {
    const impact = totalOutputBytes > 0 ? Math.round((stats.outputBytes || 0) / totalOutputBytes * 100) : 0;
    const displayName = name.startsWith('mcp__') ? name.split('__').slice(2).join('__') || name : name;
    tools.push({ name: displayName, count: stats.count, success: stats.success, failed: stats.failed, rejected: stats.rejected, impact });
  }

  return { totalCalls, uniqueTools, totalFailed, totalRejected, tools };
}

app.get('/api/sessions/:sessionId/tool-stats', async (req, res) => {
  const meta = sessionMetaFor(req.params.sessionId);
  const jsonlPath = meta?.jsonlPath;
  if (!jsonlPath) return res.status(404).json({ error: 'session not found' });
  try {
    const data = await cachedByMtime(toolStatsCache, jsonlPath, jsonlPath, () => buildToolStats(jsonlPath), null);
    if (!data) return res.status(404).json({ error: 'could not parse session' });
    res.json({ sessionId: req.params.sessionId, ...data });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

async function sendTranscriptImage(req, res, read) {
  const meta = sessionMetaFor(req.params.sessionId);
  const jsonlPath = meta?.jsonlPath;
  if (!jsonlPath) return res.status(404).end();
  const img = await read(jsonlPath);
  if (!img) return res.status(404).end();
  const buf = Buffer.from(img.data, 'base64');
  res.setHeader('Content-Type', img.mediaType);
  res.setHeader('Cache-Control', 'no-store');
  res.end(buf);
}

app.get('/api/sessions/:sessionId/user-image/:msgUuid/:blockIndex', asyncRoute((req, res) =>
  sendTranscriptImage(req, res, (p) => readUserImage(p, req.params.msgUuid, req.params.blockIndex))));

app.get('/api/sessions/:sessionId/tool-result-image/:toolUseId/:n', asyncRoute((req, res) =>
  sendTranscriptImage(req, res, (p) => readToolResultImage(p, req.params.toolUseId, req.params.n))));

app.get('/api/sessions/:sessionId/cached-image/:n', (req, res) => {
  const img = readCachedImage(req.params.sessionId, req.params.n, CLAUDE_DIR);
  if (!img) return res.status(404).end();
  res.setHeader('Content-Type', img.mediaType);
  res.setHeader('Cache-Control', 'no-store');
  res.end(img.buffer);
});

// #endregion

// #region META_ROUTES
app.get('/api/version', (_req, res) => {
  const pkg = require('./package.json');
  res.json({ version: pkg.version, plugin: pluginStatus(CLAUDE_DIR) });
});

app.get('/api/config', (_req, res) => {
  const cfg = openCckConfig().load();
  res.json({
    marketplaceUrl: MARKETPLACE_URL,
    costUrl: COST_URL,
    memoryUrl: MEMORY_URL,
    scratchAvailable: !!whichSync('scratch'),
    terminal: terminal.clientConfig(),
    kanbot: kanbotEnabled(),
    topBar: { hidden: topBarHidden(cfg) },
    terminalTab: { enabled: terminalTabEnabled(cfg) },
    firstTab: firstTabOf(cfg),
    pageZoom: pageZoom.all(),
  });
});

app.post('/api/config/page-zoom', (req, res) => {
  const { origin, zoom } = req.body ?? {};
  res.json(pageZoom.set(origin, zoom));
});

// The hub's settings dialog reads and sends `value` (dirSettings in hub-app.json), true for a shown
// bar; the page's command sends `hidden`.
app.get('/api/config/top-bar', (_req, res) => {
  res.json({ value: !topBarHidden(openCckConfig().load()) });
});

app.post('/api/config/top-bar', (req, res) => {
  const { hidden, value } = req.body ?? {};
  const saved = saveTopBar(openCckConfig(), typeof value === 'boolean' ? !value : hidden);
  broadcast({ type: 'top-bar:changed', ...saved });
  res.json(saved);
});

app.get('/api/config/terminal-tab', (_req, res) => {
  res.json({ value: terminalTabEnabled(openCckConfig().load()) ? 'tab' : 'quake' });
});

app.post('/api/config/terminal-tab', (req, res) => {
  const value = req.body?.value;
  if (value !== 'tab' && value !== 'quake') return res.status(400).json({ error: 'value must be tab or quake' });
  const saved = saveTerminalTab(openCckConfig(), value === 'tab');
  broadcast({ type: 'terminal-tab:changed', ...saved });
  res.json(saved);
});

app.get('/api/config/first-tab', (_req, res) => {
  res.json({ value: firstTabOf(openCckConfig().load()) });
});

app.post('/api/config/first-tab', (req, res) => {
  const value = req.body?.value;
  if (value !== 'terminal' && value !== 'board') return res.status(400).json({ error: 'value must be terminal or board' });
  saveFirstTab(openCckConfig(), value);
  broadcast({ type: 'first-tab:changed', firstTab: value });
  res.json({ value });
});

// #endregion

// #region TERMINAL
// Any existing folder is allowed: the terminal token already opens a shell PTY, so a folder
// list would block valid use without protecting anything.
function isAllowedFolder(dir) {
  try { return statSync(dir).isDirectory(); } catch { return false; }
}

// Restore runs before the first full metadata scan, so until that scan has run a session's
// folder is read from its own JSONL, by the same rules the scan uses.
function resolveSessionFolder(id) {
  const shell = panes.shellPane(id);
  if (shell) return shell.cwd || null;
  // The board's shell drawer names a session's shell with the session id at UUID version 8.
  if (typeof id === 'string' && id[14] === '8') id = `${id.slice(0, 14)}4${id.slice(15)}`;
  if (lastMetadataRefresh || !isSafeId(id)) {
    const meta = loadSessionMetadata()[id];
    return meta ? meta.project || meta.cwd || null : null;
  }
  try {
    for (const dir of readdirSync(PROJECTS_DIR, { withFileTypes: true })) {
      if (!dir.isDirectory() || kanbot.isOwnProjectDirName(dir.name)) continue;
      const jsonlPath = path.join(PROJECTS_DIR, dir.name, `${id}.jsonl`);
      if (!existsSync(jsonlPath)) continue;
      let indexProject = null;
      try {
        const index = JSON.parse(readFileSync(path.join(PROJECTS_DIR, dir.name, 'sessions-index.json'), 'utf8'));
        indexProject = (index.entries || []).find((e) => e.projectPath)?.projectPath || null;
      } catch {}
      const info = readSessionInfoFromJsonl(jsonlPath);
      const folder = indexProject || info.projectPath || info.cwd;
      if (folder) return folder;
    }
  } catch {}
  const meta = loadSessionMetadata()[id];
  return meta ? meta.project || meta.cwd || null : null;
}

// The host saves its terminals; cck adds the show map (terminal id → session id) beside them.
const terminalsFile = jsonFile(TERMINALS_FILE);
let savedTerminals = terminalsFile.load() || {};

function saveTerminals() {
  const kept = new Set(Object.values(savedTerminals.terminalIds || {}));
  const showSessions = show.prune((id) => kept.has(id) || terminal.hasTerminal(id));
  ask.prune((id) => terminal.hasTerminal(id));
  terminalsFile.save({ ...savedTerminals, showSessions });
}

const terminalConfig = readTerminalConfig({ getArgValue });
const terminal = createTerminalClient({
  config: terminalConfig,
  net,
  claudeDir: CLAUDE_DIR,
  isDefaultDir: isDefaultClaudeDir(CLAUDE_DIR),
  sessionsDir: SESSIONS_DIR,
  token: process.env.CCK_TERMINAL_TOKEN,
  load: terminalsFile.load,
  save: (data) => {
    savedTerminals = data;
    saveTerminals();
  },
  // The project, not the last cwd: `claude --resume` finds a session under the
  // project dir it started in, and cwd drifts into subdirectories.
  resolveCwd: resolveSessionFolder,
  shellRun: (id) => panes.shellPane(id)?.run || null,
  shellBlock: (id) => blockPanes.blockOf(id),
  knownBlocks: () => panes.blockTargets(),
  onBlock: (event) => blockPanes.onEvent(event),
  isAllowedFolder,
  onChange: () => broadcast({ type: 'terminals-update', ids: terminal.ids(), terminalIds: terminal.terminalIds(), awaitingTrust: terminal.awaitingTrust(), programStatus: terminal.programStatus(), statusSilent: terminal.statusSilent(), backendNotice: terminal.backendNotice() }),
  onExit: (id) => {
    if (dispatched.get(id)) broadcast({ type: 'dispatch-update' });
  },
  onRekey: (from, to) => {
    if (from === kanbot.ptyId) {
      kanbot.ptyId = to;
      kanbot.own(to);
    }
    const moved = dispatched.move(from, to);
    if (forks.move(from, to) || moved) broadcast({ type: 'dispatch-update' });
  },
  onFork: (id, parent) => {
    if (!isUUID(id) || !isUUID(parent) || forks.get(id)) return;
    forks.record(id, { parent, child: true });
    broadcast({ type: 'dispatch-update' });
  },
});

// A call to the terminal host fails with 503 while the host restarts.
function terminalRoute(fn) {
  return (req, res) => fn(req, res).catch((e) => {
    if (!res.headersSent) res.status(e.status || 500).json({ error: e.message });
  });
}

let folderDialogOpen = false;
app.post('/api/terminal/pick-folder', async (req, res) => {
  const reason = terminal.unavailableReason();
  if (reason) return res.status(403).json({ error: reason });
  if (!terminal.authorized(req.get('x-terminal-token'))) return res.status(401).json({ error: 'invalid terminal token' });
  if (folderDialogOpen) return res.status(409).json({ error: 'a folder dialog is already open' });
  folderDialogOpen = true;
  try {
    const dir = await pickFolder(whichSync, { start: req.body?.start });
    res.json({ path: dir });
  } catch (e) {
    res.status(501).json({ error: e.message });
  } finally {
    folderDialogOpen = false;
  }
});

// A folder typed in the new-session dialog, as the session will run in it: ~ expanded and normalized.
app.post('/api/terminal/folder', (req, res) => {
  if (!terminal.authorized(req.get('x-terminal-token'))) return res.status(401).json({ error: 'invalid terminal token' });
  const dir = expandFolder(req.body?.path);
  if (!dir) return res.status(400).json({ error: 'Folder: type a full path, such as C:\\work\\app or ~/app.' });
  if (!isAllowedFolder(dir)) return res.status(404).json({ error: `Folder ${dir} does not exist.` });
  res.json({ path: dir });
});

// A change to the hub's terminalHost, terminalShell or terminalBackend setting reaches only the board page, which relays it here.
app.post('/api/terminal/options', async (req, res) => {
  if (!terminal.authorized(req.get('x-terminal-token'))) return res.status(401).json({ error: 'invalid terminal token' });
  const { conptyDll, shell, backend } = req.body || {};
  if (backend != null && typeof backend !== 'string') return res.status(400).json({ error: 'backend must be a string or null' });
  if (conptyDll !== undefined && typeof conptyDll !== 'boolean') return res.status(400).json({ error: 'conptyDll must be a boolean' });
  if (shell !== undefined) {
    const refused = await terminal.setShell(shell).catch((e) => ({ status: 503, error: e.message }));
    if (refused) return res.status(refused.status).json({ error: refused.error });
  }
  if (backend !== undefined) {
    const refused = await terminal.setBackend(backend).catch((e) => ({ status: 503, error: e.message }));
    if (refused) return res.status(refused.status).json({ error: refused.error });
  }
  if (conptyDll !== undefined) terminal.setConptyDll(conptyDll);
  res.status(204).end();
});

// A tab whose terminal is off, or whose token died with an earlier server, ignores
// `session:launched`, so only a tab that claims the session counts as showing it.
const LAUNCH_CLAIM_MS = 3000;
const launchClaims = new Map();
function awaitLaunchClaim(id) {
  const claimed = new Promise((resolve) => {
    launchClaims.set(id, resolve);
    setTimeout(resolve, LAUNCH_CLAIM_MS, false);
  });
  return claimed.finally(() => launchClaims.delete(id));
}

app.post('/api/terminal/launched/:id', (req, res) => {
  if (!terminal.authorized(req.get('x-terminal-token'))) return res.status(401).json({ error: 'invalid terminal token' });
  launchClaims.get(req.params.id)?.(true);
  res.status(204).end();
});

const REPLY_REFUSED = {
  dialog: 'The session shows a dialog or a menu',
  draft: 'This session has unsent text',
  ended: 'Claude no longer runs in this terminal',
};

// The hub's session.paste action: text into a session's input box, with Enter when `submit`.
// claude queues a prompt sent while it works. Refused (409) only on a dialog, where the keys would answer it:
// the screen check misses a permission prompt with no "Enter to confirm", so the waiting marker is checked too.
// The Inbox sends `onlyIfEmpty`: its reply is a prompt of its own, so text left in the box refuses it too.
app.post('/api/terminal/paste/:id', terminalRoute(async (req, res) => {
  if (!terminal.authorized(req.get('x-terminal-token'))) return res.status(401).json({ error: 'invalid terminal token' });
  const { text, submit, onlyIfEmpty } = req.body || {};
  if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: 'text is required' });
  const id = req.params.id;
  if (!terminal.isRunning(id)) return res.status(404).json({ error: 'no running terminal for this session' });
  if (onlyIfEmpty) {
    const result = isWaitingOnUser(id) ? 'dialog' : await terminal.submitReply(id, text);
    if (result !== 'sent') return res.status(409).json({ error: REPLY_REFUSED[result], reason: result });
    return res.status(204).end();
  }
  if (isWaitingOnUser(id) || !(await terminal.paste(id, text, submit === true))) {
    return res.status(409).json({ error: 'the session shows a dialog' });
  }
  res.status(204).end();
}));

// The hub's session.live action: dictated words typed into the input box as they come.
// `from` is what the last call typed; the box loses what differs and gets the rest.
app.post('/api/terminal/type/:id', terminalRoute(async (req, res) => {
  if (!terminal.authorized(req.get('x-terminal-token'))) return res.status(401).json({ error: 'invalid terminal token' });
  const { from = '', text, submit } = req.body || {};
  if (typeof text !== 'string' || typeof from !== 'string') return res.status(400).json({ error: 'text is required' });
  const id = req.params.id;
  if (!terminal.isRunning(id)) return res.status(404).json({ error: 'no running terminal for this session' });
  if (isWaitingOnUser(id) || !(await terminal.type(id, from, text, submit === true))) {
    return res.status(409).json({ error: 'the session shows a dialog' });
  }
  res.status(204).end();
}));

// The New session dialog's "Stay here": the PTY starts headless and the board keeps its view.
// `show` is `claude-code-kanban new` from a shell outside the board: a board tab adds its card
// and attaches, and with no tab to claim it the PTY is ended, because no one would see it.
app.post('/api/terminal/start', terminalRoute(async (req, res) => {
  if (!terminal.authorized(req.get('x-terminal-token'))) return res.status(401).json({ error: 'invalid terminal token' });
  const { id, cwd, name, model, effort, worktree, prompt, claudeArgs, show } = req.body || {};
  if (show && !clients.size) return res.status(409).json({ error: 'no board tab is open' });
  const started = await terminal.startNew({ id, cwd, name, model, effort, worktree, prompt, extraArgs: claudeArgs });
  if (started.error) return res.status(started.status).json({ error: started.error });
  if (show) {
    const claimed = awaitLaunchClaim(started.id);
    broadcast({ type: 'session:launched', ...started });
    if (!(await claimed)) {
      await terminal.end(started.id, terminal.token);
      return res.status(409).json({ error: 'no open board tab can show the terminal' });
    }
  }
  res.status(201).json({ session: started.id, cwd: started.cwd });
}));

// The New session dialog's images. The prompt names the saved path, and claude reads the file.
// The token check runs before the body parser, so a rejected upload is never buffered.
const ATTACHMENT_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
app.post('/api/terminal/attachments/:session', (req, res, next) => {
  const reason = terminal.unavailableReason();
  if (reason) return res.status(403).json({ error: reason });
  if (!terminal.authorized(req.get('x-terminal-token'))) return res.status(401).json({ error: 'invalid terminal token' });
  if (!isUUID(req.params.session)) return res.status(400).json({ error: 'invalid session id' });
  res.locals.ext = ATTACHMENT_TYPES[req.get('content-type')];
  if (!res.locals.ext) return res.status(415).json({ error: 'use a PNG, JPEG, GIF or WebP image' });
  next();
}, express.raw({ type: () => true, limit: '10mb' }), async (req, res) => {
  if (!req.body?.length) return res.status(400).json({ error: 'empty image' });
  const dir = path.join(ATTACHMENTS_DIR, req.params.session);
  const file = path.join(dir, `${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${res.locals.ext}`);
  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(file, req.body);
    res.status(201).json({ path: file });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// The hub's eviction check reads this to keep a pool with live PTYs alive.
app.get('/api/terminals', terminalRoute(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  let sessions = await terminal.sessions();
  // The session whose cards a terminal shows; asked for, because it can read the disk.
  if (req.query.show) sessions = sessions.map((t) => ({ ...t, showSession: show.sessionOf(t.terminalId) }));
  res.json({
    backendNotice: terminal.backendNotice(),
    sessions: sessions.map((t) => {
      if (t.id === kanbot.ptyId) return { ...t, kanbot: true };
      if (t.mode === 'shell' && panes.shellPane(t.id)) return { ...t, pane: true };
      const marker = dispatched.get(t.id);
      return marker ? { ...t, dispatched: { parent: marker.parent || null } } : t;
    }),
  });
}));

// The blocks that the terminal backend can show in a pane. A backend that is off or does not answer has none.
app.get('/api/terminal/blocks', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const list = terminal.unavailableReason() ? null : await terminal.blockTypes().catch(() => null);
  res.json(list ?? { types: [] });
});

// The hub calls it before it stops this board: a kill does not reach a terminal kept outside of it.
app.post('/api/terminals/end-all', terminalRoute(async (req, res) => {
  if (!terminal.authorized(req.get('x-terminal-token'))) return res.status(401).json({ error: 'invalid terminal token' });
  await terminal.endKept();
  res.status(204).end();
}));

const terminalProcStats = createProcStats();
app.get('/api/terminals/stats', terminalRoute(async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { hostPid, claudePids } = await terminal.stats();
  const byPid = await terminalProcStats([process.pid, hostPid, ...Object.values(claudePids)].filter(Boolean));
  const terminals = {};
  for (const [id, pid] of Object.entries(claudePids)) if (byPid[pid]) terminals[id] = byPid[pid];
  res.json({ cck: byPid[process.pid] || null, host: byPid[hostPid] || null, terminals });
}));

app.delete('/api/terminals/:id', terminalRoute(async (req, res) => {
  const pane = terminal.authorized(req.get('x-terminal-token')) && panes.shellPane(req.params.id);
  if (pane?.block) {
    panes.remove(pane.sessionId, pane.id);
    await blockPanes.end(pane);
    return res.status(204).end();
  }
  const err = await terminal.end(req.params.id, req.get('x-terminal-token'));
  if (err === 'auth') return res.status(401).json({ error: 'invalid terminal token' });
  if (err === 'not-found') return res.status(404).json({ error: 'no such terminal' });
  res.status(204).end();
  broadcast({ type: 'terminal:ended', id: req.params.id });
}));

const show = createShowStore({
  load: () => savedTerminals.showSessions,
  onChange: saveTerminals,
  onPosted: (e) => broadcast({ type: 'show:posted', ...e }),
  startedSession: terminal.sessionOfTerminal,
  resolveDir: (id) => (sessionMetaFor(id) ? path.join(SHOW_DIR, id) : null),
  // Claims go where the session can write without a prompt: its scratchpad as of its last process start.
  // The convention dir follows it, for claims made before Claude Code 2.1.317 moved the root.
  scratchpadDirs: (id) => {
    const meta = sessionMetaFor(id);
    if (!meta?.jsonlPath) return [];
    const recorded = getScratchpadDir(id, meta);
    const convention = getScratchpadDir(id, { ...meta, scratchpadDir: null });
    const dirs = [recorded, convention].filter(Boolean).map((dir) => path.join(dir, '.cck', 'show'));
    return [...new Set(dirs)];
  },
});
mountShowRoutes(app, {
  store: show,
  authorized: (token) => terminal.authorized(token),
  hasTerminal: (id) => terminal.hasTerminal(id),
  readPreviewFile,
  broadcast,
  onRemoved: (sessionId, paths) => panes.removeShow(sessionId, paths),
  hasDockItem: ({ terminalId, sessionId: sid }, id) => {
    const sessionId = sid || show.sessionOf(terminalId) || terminal.sessionOfTerminal(terminalId);
    const rail = sessionAddons(sessionId).filter((a) => a.place !== 'pane');
    return [...rail, ...panes.get(sessionId).panes.filter((p) => p.dock)].some((x) => x.id === id);
  },
  askPages: (event) => pageQuery.query(event, pickDockView),
});
const ask = createAskStore();
mountAskRoutes(app, {
  store: ask,
  authorized: (token) => terminal.authorized(token),
  hasTerminal: (id) => terminal.hasTerminal(id),
  readPreviewFile,
  broadcast,
});

// Served from node_modules, never a CDN: any script on this page can use the token.
const XTERM_FILES = {
  'xterm.js': '@xterm/xterm/lib/xterm.js',
  'xterm.css': '@xterm/xterm/css/xterm.css',
  'addon-fit.js': '@xterm/addon-fit/lib/addon-fit.js',
  'addon-webgl.js': '@xterm/addon-webgl/lib/addon-webgl.js',
  'addon-unicode11.js': '@xterm/addon-unicode11/lib/addon-unicode11.js',
  'addon-web-links.js': '@xterm/addon-web-links/lib/addon-web-links.js',
};
app.get('/vendor/xterm/:file', (req, res) => {
  const rel = Object.hasOwn(XTERM_FILES, req.params.file) ? XTERM_FILES[req.params.file] : null;
  if (!rel) return res.status(404).end();
  let file;
  try { file = require.resolve(rel); } catch { return res.status(404).end(); }
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(file);
});
// #endregion

// #region DISPATCH
const dispatched = createDispatchedStore(jsonFile(DISPATCHED_FILE));
// Forks started on the board or with `dispatch resume --fork`: same shape, no dispatch semantics.
const forks = createDispatchedStore(jsonFile(FORKS_FILE));

const linkedDocs = createLinkedDocStore(jsonFile(LINKED_DOCS_FILE));

// A dispatched fork is in both stores: its fork entry holds the place, its dispatch entry the starter.
const nestStoreOf = (id) => (forks.get(id) ? forks : dispatched.get(id) ? dispatched : null);
const nestOf = (id) => {
  const entry = nestStoreOf(id)?.get(id);
  return entry && { parent: entry.parent, child: entry.child };
};

// The ancestors and descendants of the page's sessions along nest links, not their siblings.
function withNestRelatives(page, all) {
  const byId = new Map(all.map((s) => [s.id, s]));
  const parentOf = new Map();
  const childrenOf = new Map();
  for (const s of all) {
    const nest = nestOf(s.id);
    if (!nest?.child || !byId.has(nest.parent)) continue;
    parentOf.set(s.id, nest.parent);
    if (!childrenOf.has(nest.parent)) childrenOf.set(nest.parent, []);
    childrenOf.get(nest.parent).push(s.id);
  }
  const keep = new Set(page.map((s) => s.id));
  const added = [];
  const add = (id) => {
    if (keep.has(id)) return false;
    keep.add(id);
    added.push(byId.get(id));
    return true;
  };
  for (const s of page) {
    for (let id = parentOf.get(s.id); id && add(id); id = parentOf.get(id));
    const down = [...(childrenOf.get(s.id) || [])];
    while (down.length) {
      const id = down.pop();
      if (add(id)) down.push(...(childrenOf.get(id) || []));
    }
  }
  return added.length ? [...page, ...added] : page;
}

function withDispatchMarker(sessions) {
  return sessions.map((s) => {
    const marker = dispatched.get(s.id);
    const nest = nestOf(s.id);
    if (!nest) return s;
    return {
      ...s,
      ...(marker ? { dispatched: { parent: marker.parent, child: marker.child } } : {}),
      nest,
    };
  });
}

// Starting a session needs the terminal token, as the browser does; the CLI reads it from
// TERMINAL_TOKEN_FILE. The started session never holds it.
app.post('/api/dispatch', terminalRoute(async (req, res) => {
  if (!terminal.authorized(req.get('x-terminal-token'))) return res.status(401).json({ error: 'invalid terminal token' });
  const { cwd, spec, name, model, worktree, taskList, parent, child, group, claudeArgs } = req.body || {};
  if (typeof spec !== 'string' || !spec.trim()) return res.status(400).json({ error: 'spec is required' });
  if (parent != null && !(typeof parent === 'string' && isUUID(parent))) return res.status(400).json({ error: 'invalid parent' });
  if (group != null && !(typeof group === 'string' && group.trim())) return res.status(400).json({ error: 'group must be a group name, path or id' });
  if (child && !parent) return res.status(400).json({ error: 'child needs a parent session' });
  if (child && group) return res.status(400).json({ error: 'pass child or group, not both' });
  const started = await terminal.startNew({ cwd, name, model, worktree, taskList, prompt: spec.trim(), extraArgs: claudeArgs });
  if (started.error) return res.status(started.status).json({ error: started.error });
  dispatched.record(started.id, { parent, child: child === true, cwd: started.cwd, name, group, worktree, taskList });
  // Joined before dispatch-update, so the board places the session from its first frame. The
  // starter stays where it is: moving it would jump it under the user.
  let joined = null;
  let groupError;
  if (group) {
    try {
      userGroups.reload();
      joined = userGroups.joinDispatch(group, started.id);
      broadcast({ type: 'group:changed', rev: joined.rev });
    } catch (e) {
      groupError = e.message;
    }
  }
  broadcast({ type: 'dispatch-update' });
  res.status(201).json({
    session: started.id,
    cwd: started.cwd,
    group: joined?.path ?? null,
    ...(joined ? { groupId: joined.group, transient: joined.transient } : {}),
    ...(groupError ? { groupError } : {}),
  });
}));

app.post('/api/dispatch/:id/child', (req, res) => {
  const { child } = req.body || {};
  if (typeof child !== 'boolean') return res.status(400).json({ error: 'child must be true or false' });
  const store = nestStoreOf(req.params.id);
  if (!store) return res.status(404).json({ error: 'not a dispatched session or a fork started from the board' });
  if (child && !store.get(req.params.id).parent) return res.status(400).json({ error: 'child needs a parent session' });
  if (store.setChild(req.params.id, child)) broadcast({ type: 'dispatch-update' });
  res.json({ session: req.params.id, child });
});

const FORK_SUFFIX = '-fork';

// A session title can hold characters that a session name cannot.
function forkName(title) {
  const base = (title || '').replace(/[^A-Za-z0-9 ._-]+/g, ' ').replace(/^[^A-Za-z0-9]+/, '').slice(0, 80 - FORK_SUFFIX.length).trim();
  return base ? base + FORK_SUFFIX : null;
}

const sessionName = (id) => dispatched.get(id)?.name || loadSessionMetadata()[id]?.customTitle || null;
const canResume = (id) => id !== kanbot.ptyId && !kanbot.isOwnSession(id) && !panes.shellPane(id);

// Claude tells a copy made during a tool call that the call was interrupted and its outcome is
// unknown. For a session that copies itself that call is the fork, and the copy would fork again.
const forkPrompt = (id, peerName, spec) => `You are a copy of session ${id}${peerName ? `, whose SendMessage name is "${peerName}"` : ''}, started with \`dispatch resume --fork\` for the one task below. The original goes on with everything else. If the last command in this conversation shows as interrupted, the original still runs it: do not run it again.\n\n${spec}`;

// A copy of a session, running or not, with the spec as its next message. The terminal records
// the fork (onFork), which nests it under its origin.
app.post('/api/dispatch/:id/fork', terminalRoute(async (req, res) => {
  if (!terminal.authorized(req.get('x-terminal-token'))) return res.status(401).json({ error: 'invalid terminal token' });
  const id = req.params.id;
  if (!isUUID(id)) return res.status(400).json({ error: 'invalid session id' });
  const { spec, name, taskList, parent, claudeArgs } = req.body || {};
  if (typeof spec !== 'string' || !spec.trim()) return res.status(400).json({ error: 'spec is required' });
  if (parent != null && !(typeof parent === 'string' && isUUID(parent))) return res.status(400).json({ error: 'invalid parent' });
  if (!canResume(id)) return res.status(400).json({ error: 'not a session that can fork' });
  const started = await terminal.startNew({
    forkOf: id, name: name || forkName(sessionName(id)), taskList, prompt: forkPrompt(id, liveEntry(id)?.name, spec.trim()), extraArgs: claudeArgs,
  });
  if (started.error) return res.status(started.status).json({ error: started.error });
  dispatched.record(started.id, { parent, cwd: started.cwd, name: started.name, taskList });
  broadcast({ type: 'dispatch-update' });
  res.status(201).json({ session: started.id, forkOf: id, name: started.name, cwd: started.cwd });
}));

// `claude --resume <id>` in the terminal for a session that is not running, with the spec, when
// there is one, as its next prompt. The caller becomes the session's starter.
app.post('/api/dispatch/:id/resume', terminalRoute(async (req, res) => {
  if (!terminal.authorized(req.get('x-terminal-token'))) return res.status(401).json({ error: 'invalid terminal token' });
  const id = req.params.id;
  if (!isUUID(id)) return res.status(400).json({ error: 'invalid session id' });
  const { spec, parent, claudeArgs } = req.body || {};
  if (spec != null && typeof spec !== 'string') return res.status(400).json({ error: 'spec must be text' });
  if (parent != null && !(typeof parent === 'string' && isUUID(parent))) return res.status(400).json({ error: 'invalid parent' });
  if (!canResume(id)) return res.status(400).json({ error: 'not a session that can resume' });
  const marker = dispatched.get(id);
  const name = sessionName(id);
  const started = await terminal.startResume(id, { prompt: spec, taskList: marker?.taskList, extraArgs: claudeArgs });
  if (started.error) return res.status(started.status).json({ error: started.error });
  // A board fork keeps its place under its origin, which only the forks store holds.
  if (dispatched.get(id) || !forks.get(id)) dispatched.adopt(id, { parent, cwd: started.cwd, name });
  broadcast({ type: 'dispatch-update' });
  res.status(201).json({ session: id, name, cwd: started.cwd, resumed: true, prompted: started.prompted });
}));

const STOPPED_LIMIT = 10;
const STOPPED_LIMIT_MAX = 500;

app.get('/api/dispatch', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const parent = typeof req.query.parent === 'string' && req.query.parent ? req.query.parent : null;
  if (req.query.stopped == null) {
    const running = dispatched.running(terminal.isRunning, { parent });
    return res.json({ running: running.map((r) => ({ ...r, nest: nestOf(r.session) })) });
  }
  const since = Number(req.query.since);
  const limit = Number(req.query.limit);
  res.json(dispatched.stopped(terminal.runsClaude, {
    parent,
    cwd: req.query.cwd,
    group: req.query.group,
    name: req.query.name,
    since: Number.isFinite(since) && since > 0 ? since : null,
    limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, STOPPED_LIMIT_MAX) : STOPPED_LIMIT,
  }));
});
// #endregion

// #region KANBOT
function kanbotRoute(fn) {
  return terminalRoute(async (req, res) => {
    if (!kanbotEnabled()) return res.status(404).json({ error: 'kanbot is turned off in .cck/config.json' });
    return fn(req, res);
  });
}

const kanbotState = () => ({ ptyId: kanbot.ptyId, sessionId: kanbot.sessionId });

// After /exit the PTY lives on as a plain shell, so it is ended and the chat resumed in a new one.
async function ensureKanbot() {
  if (kanbot.ptyId && terminal.isRunning(kanbot.ptyId)) {
    const row = (await terminal.sessions()).find((t) => t.id === kanbot.ptyId);
    if (row && !row.claudeExited) return null;
    if (row) await terminal.end(kanbot.ptyId, terminal.token);
  }
  const started = await terminal.startNew(kanbot.startSpec({
    model: kanbotModelSetting(),
    boardUrl: `http://127.0.0.1:${boardPort}`,
    apps: findKanbotApps({ claudeDir: CLAUDE_DIR, which: whichSync }),
  }));
  if (started.error) return started;
  kanbot.ptyId = started.id;
  kanbot.own(started.id);
  return null;
}

// Two opens at once would start two claude processes on the same transcript.
let kanbotStarting = null;

app.post('/api/kanbot/start', kanbotRoute(async (req, res) => {
  if (!terminal.authorized(req.get('x-terminal-token'))) return res.status(401).json({ error: 'invalid terminal token' });
  kanbotStarting ||= ensureKanbot().finally(() => { kanbotStarting = null; });
  const failed = await kanbotStarting;
  if (failed) return res.status(failed.status).json({ error: failed.error });
  res.json(kanbotState());
}));
// #endregion

// #region TASK_ROUTES
// API: Get all tasks across all sessions
app.get('/api/tasks/all', async (_req, res) => {
  try {
    if (!existsSync(TASKS_DIR)) {
      return res.json([]);
    }

    const metadata = loadSessionMetadata();
    const { listToSessions } = loadAllTaskMaps();
    const sessionDirs = (await fs.readdir(TASKS_DIR, { withFileTypes: true }))
      .filter(d => d.isDirectory());
    const dirTasks = await Promise.all(sessionDirs.map((d) => readTaskDir(path.join(TASKS_DIR, d.name))));

    const allTasks = [];

    sessionDirs.forEach((sessionDir, i) => {
      const meta = metadata[sessionDir.name] || {};

      // For custom task list directories (non-UUID dirs), resolve project from the
      // mapped sessions since those dirs don't have their own metadata entry.
      let project = meta.project || null;
      if (!project) {
        const mappedSessions = listToSessions[sessionDir.name];
        if (mappedSessions) {
          for (const [sid, info] of Object.entries(mappedSessions)) {
            project = metadata[sid]?.project || info.project || null;
            if (project) break;
          }
        }
      }

      for (const { task } of dirTasks[i]) {
        allTasks.push({
          ...task,
          sessionId: sessionDir.name,
          sessionName: getSessionDisplayName(sessionDir.name, meta),
          project
        });
      }
    });

    res.json(allTasks);
  } catch (error) {
    console.error('Error getting all tasks:', error);
    res.status(500).json({ error: 'Failed to get all tasks' });
  }
});

const {
  boardEventsOn,
  enqueueSessionEvent,
  formatReviewSubmitted,
  formatActionSubmitted,
  formatAddonPush,
  formatTaskMoved,
  handleSessionEvents,
  hasDoorbell,
  configureSessionEvents,
} = require('./lib/session-events');
app.get('/api/sessions/:sessionId/events', handleSessionEvents);

// API: Create a task
app.post('/api/tasks/:sessionId', async (req, res) => {
  try {
    const { sessionId } = req.params;
    const subject = (req.body.subject || '').trim();
    if (!subject) return res.status(400).json({ error: 'Subject is required' });

    const sessionDir = taskDirFor(sessionId);
    if (!existsSync(sessionDir)) mkdirSync(sessionDir, { recursive: true });

    // Ids are the agent's own numbering scheme, so a hand-made task has to keep counting
    // from the highest one on disk -- reusing a number would overwrite that task's file.
    const ids = readdirSync(sessionDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => parseInt(path.basename(f, '.json'), 10))
      .filter((n) => Number.isInteger(n));
    const id = String(Math.max(0, ...ids) + 1);

    const task = {
      id,
      subject,
      description: (req.body.description || '').trim(),
      status: 'pending',
      blocks: [],
      blockedBy: [],
    };

    // No doorbell here, unlike a move: the user typed this task, so telling their session
    // about it would only repeat what they just said. Dragging it to In Progress rings.
    await writeTaskFile(path.join(sessionDir, `${id}.json`), task);
    res.json({ success: true, task });
  } catch (error) {
    console.error('Error creating task:', error);
    res.status(500).json({ error: 'Failed to create task' });
  }
});

// API: Update task fields (subject, description)
app.put('/api/tasks/:sessionId/:taskId', async (req, res) => {
  try {
    const { sessionId, taskId } = req.params;
    const { subject, description } = req.body;

    const sessionDir = taskDirFor(sessionId);
    const taskPath = path.join(sessionDir, `${taskId}.json`);

    if (!existsSync(taskPath)) {
      return res.status(404).json({ error: 'Task not found' });
    }

    const task = JSON.parse(await fs.readFile(taskPath, 'utf8'));
    const prevStatus = task.status;

    if (subject !== undefined) task.subject = subject;
    if (description !== undefined) task.description = description;
    if (req.body.status !== undefined) task.status = req.body.status;

    await writeTaskFile(taskPath, task);

    // Ring the session only for a move. The direction has to ride in the line because
    // the write above destroyed the old status -- nothing downstream can recover it, and
    // which way a task moved is what decides whether to start work or stop it.
    if (task.status !== prevStatus && boardEventsEnabled()) {
      // The route param is a task *directory*, which for a shared list or team board is
      // not a session id -- and the doorbell polls with its own session id, so an unresolved
      // name would queue the line where nobody drains it.
      const line = formatTaskMoved(taskId, prevStatus, task);
      const recipients =
        moveRecipients(sessionId, task.owner, ownerRoutingInputs()) ?? resolveSessionsForTaskDir(sessionId);
      for (const sid of recipients) enqueueSessionEvent(sid, line);
    }

    res.json({ success: true, task });
  } catch (error) {
    console.error('Error updating task:', error);
    res.status(500).json({ error: 'Failed to update task' });
  }
});

// A deleted task can't block anything, so drop the dangling reference instead of
// refusing the delete -- a stale blockedBy id would pin the other task as BLOCKED forever.
async function deleteTasks(dir, shouldDelete) {
  const tasks = await readTaskDir(dir);
  const doomed = tasks.filter((t) => shouldDelete(t));
  const doomedIds = new Set(doomed.map(({ task }) => task.id));
  const strip = (ids) => ids?.filter((id) => !doomedIds.has(id));

  await Promise.all(
    tasks
      .filter(({ task }) => !doomedIds.has(task.id))
      .map(({ file, task }) => {
        const before = JSON.stringify(task);
        task.blockedBy = strip(task.blockedBy);
        task.blocks = strip(task.blocks);
        if (JSON.stringify(task) === before) return null;
        return writeTaskFile(path.join(dir, file), task);
      }),
  );
  // Delete the task file
  await Promise.all(doomed.map(({ file }) => fs.unlink(path.join(dir, file))));
  return [...doomedIds];
}

// API: Delete a task
app.delete('/api/tasks/:sessionId/:taskId', async (req, res) => {
  try {
    const { sessionId, taskId } = req.params;
    const deleted = await deleteTasks(taskDirFor(sessionId), ({ file }) => file === `${taskId}.json`);
    if (!deleted.length) return res.status(404).json({ error: 'Task not found' });
    res.json({ success: true, taskId });
  } catch (error) {
    console.error('Error deleting task:', error);
    res.status(500).json({ error: 'Failed to delete task' });
  }
});

// API: Delete every task in a list, or with ?status=completed only the completed ones
app.delete('/api/tasks/:sessionId', async (req, res) => {
  try {
    const { status } = req.query;
    if (status !== undefined && status !== 'completed') return res.status(400).json({ error: 'Invalid status' });
    const deleted = await deleteTasks(taskDirFor(req.params.sessionId), ({ task }) => !status || task.status === status);
    res.json({ success: true, deleted });
  } catch (error) {
    console.error('Error deleting tasks:', error);
    res.status(500).json({ error: 'Failed to delete tasks' });
  }
});

// #endregion

// #region PREVIEW
// API: File preview — read file and broadcast to clients
// `text` files are shown as source, highlighted by extension, so the value doubles as
// the hljs language name where the two differ. An allowlist rather than byte sniffing:
// the client puts the whole response in the DOM, and a mislabelled binary would land
// there as megabytes of mojibake.
const PREVIEW_TEXT_EXTS =
  'txt log csv tsv json jsonl ndjson yml yaml toml ini cfg conf env js mjs cjs ts tsx jsx py rb go rs java kt cs c h cpp hpp php pl lua sh bash zsh ps1 psm1 bat cmd sql graphql css scss less xml svg patch diff';
// Served as bytes by GET /api/preview/image, so the NUL sniff below does not apply.
const PREVIEW_IMAGE_EXTS = 'png jpg jpeg gif webp avif bmp';
const PREVIEW_KINDS = {
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.html': 'html',
  '.htm': 'html',
  ...Object.fromEntries(PREVIEW_TEXT_EXTS.split(' ').map((ext) => [`.${ext}`, 'text'])),
  ...Object.fromEntries(PREVIEW_IMAGE_EXTS.split(' ').map((ext) => [`.${ext}`, 'image'])),
};
// A scratchpad collects files whose real extension is buried under a trailing one —
// report.html.before, app.js.map, config.env.local, page.html~. One hop past an
// extension the allowlist does not know asks the question that actually decides the
// kind, "is the extension under it previewable", instead of enumerating the suffix
// conventions a session might invent. Compressed suffixes stop the hop: the bytes
// beneath them are binary, which is what the allowlist exists to keep out of the DOM.
const PREVIEW_OPAQUE_EXTS = new Set(['.gz', '.br', '.zst', '.xz', '.bz2', '.zip', '.7z']);

function previewExtFor(absPath) {
  const trimmed = absPath.replace(/~+$/, '');
  const ext = path.extname(trimmed).toLowerCase();
  if (PREVIEW_KINDS[ext] || !ext || PREVIEW_OPAQUE_EXTS.has(ext)) return ext;
  return path.extname(trimmed.slice(0, -ext.length)).toLowerCase();
}

function previewKindFor(absPath) {
  return PREVIEW_KINDS[previewExtFor(absPath)] || null;
}

// The hop makes a claim about bytes from a name, and PREVIEW_OPAQUE_EXTS can only stop
// it for suffixes it already knows: report.json.gpg, notes.md.enc and secrets.yml.age
// all hop to the extension underneath and would render their ciphertext. Enumerating
// the encryption conventions fails open the same way, so the claim is confirmed against
// the bytes instead — a NUL in the head is git's test for "not text", and encrypted or
// compressed output trips it immediately.
const TEXT_SNIFF_BYTES = 8192;

async function readHead(absPath) {
  const fh = await fs.open(absPath, 'r');
  try {
    const buf = Buffer.alloc(TEXT_SNIFF_BYTES);
    const { bytesRead } = await fh.read(buf, 0, TEXT_SNIFF_BYTES, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

// A name the allowlist does not know (.gitignore, Dockerfile, LICENSE) is text when its head
// is also valid UTF-8: a stricter test than a listed extension gets, because here the name
// claims nothing.
async function confirmKind(absPath, kind) {
  if (!kind && PREVIEW_OPAQUE_EXTS.has(previewExtFor(absPath))) return null;
  const head = await readHead(absPath);
  if (head.includes(0)) return null;
  if (kind) return kind;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true });
    return 'text';
  } catch {
    return null;
  }
}

// Whole files are pushed into a modal, so anything huge freezes the tab regardless of kind.
const PREVIEW_MAX_BYTES = 16 * 1024 * 1024;
// Source in a modal is for reading, not for scrolling a generated bundle.
const PREVIEW_TEXT_MAX_BYTES = 2 * 1024 * 1024;

// Existence + kind of a file target, with the HTTP status codes both the preview and
// the link-a-file endpoints report. `kind` is null for anything the previewer can't
// render — the caller decides whether that disqualifies the path.
async function statFileTarget(absPath) {
  try {
    const stats = await fs.stat(absPath);
    if (stats.isDirectory()) throw previewError(400, 'Not a file', 'is_dir');
    if (!stats.isFile()) throw previewError(400, 'Not a file', 'not_a_file');
    const kind = previewKindFor(absPath);
    return { size: stats.size, kind: kind === 'image' ? kind : await confirmKind(absPath, kind) };
  } catch (e) {
    if (e.status) throw e;
    if (e.code === 'ENOENT') throw previewError(404, 'File not found', 'file_not_found');
    if (e.code === 'EISDIR') throw previewError(400, 'Not a file', 'is_dir');
    throw e;
  }
}

function enforcePreviewSize(kind, size) {
  const max = kind === 'text' ? PREVIEW_TEXT_MAX_BYTES : PREVIEW_MAX_BYTES;
  if (size > max) {
    throw previewError(400, `Preview too large (${Math.round(size / 1048576)}MB, max ${max / 1048576}MB)`, 'too_large');
  }
}

// Checks the file is previewable without reading it whole — the broadcast path needs the
// validation (and its status codes) but never the content.
async function validatePreviewFile(absPath) {
  const { kind, size } = await statFileTarget(absPath);
  if (!kind) throw previewError(400, 'Not a previewable text, markdown, HTML or image file', 'not_previewable');
  enforcePreviewSize(kind, size);
  return { kind, size };
}

async function readPreviewFile(absPath) {
  const { kind, size } = await statFileTarget(absPath);
  // A kind the previewer can't render is an answer, not a failure, reported the way
  // /api/file/resolve reports it: the caller opens the file in the editor instead. A 400
  // would only reach the browser console. A size refusal stays a 400 — that one is real.
  if (!kind) return { content: null, kind: null };
  enforcePreviewSize(kind, size);
  // Images travel as bytes through GET /api/preview/image; the client builds the URL from `path`.
  if (kind === 'image') return { content: null, kind };
  const raw = await fs.readFile(absPath, 'utf8');
  if (kind !== 'html') return { content: raw, kind };
  // The client renders HTML into a `srcdoc` iframe, which has no base URL — sibling
  // assets have to travel inside the document or they never load.
  try {
    const { html, skipped } = await inlineHtmlAssets(raw, absPath);
    for (const s of skipped) {
      console.warn(`Preview: skipped inlining ${s.path} (${s.reason}, ${s.size} bytes)`);
    }
    return { content: html, kind };
  } catch (e) {
    // Inlining is an enhancement: a failure here must not cost the user the preview.
    console.error('Preview: asset inlining failed, serving as authored:', e.message);
    return { content: raw, kind };
  }
}

// Paths copied out of a browser or a slide deck carry a URL fragment
// ("deck.html#10"). Dropped only when the literal path is missing and the trimmed one
// exists, so a filename that genuinely contains '#' still resolves to itself.
function dropUrlFragment(abs) {
  const i = abs.lastIndexOf('#');
  if (i <= 0 || existsSync(abs)) return abs;
  const trimmed = abs.slice(0, i);
  return existsSync(trimmed) ? trimmed : abs;
}

const typedPath = (raw) => expandTilde(fileUrlToPath(raw));

function resolvePreviewPath(rawPath, base) {
  if (!rawPath || typeof rawPath !== 'string') return null;
  // Every path entering the preview/link surface passes through here, so accepting
  // `file://` once covers /api/preview, /api/document/link and /api/file/resolve.
  const filePath = typedPath(rawPath);
  // Normalized, not passed through: a linked document is identified by its path string,
  // and `C:/a/b` typed into the link editor has to reach the same string as the `C:\a\b`
  // a server-side `path.join` produces, or the same file is linked twice.
  if (path.isAbsolute(filePath)) {
    const abs = dropUrlFragment(path.normalize(filePath));
    // Claude Code names its task output files under the 8.3 short temp dir (NIKIFO~1).
    return /~\d/.test(abs) ? realpathDeepest(abs) : abs;
  }
  if (base && typeof base === 'string' && path.isAbsolute(base)) {
    let baseDir = base;
    try {
      if (statSync(base).isFile()) baseDir = path.dirname(base);
    } catch {
      // base doesn't exist — fall back to dirname if it looks like a file
      if (path.extname(base)) baseDir = path.dirname(base);
    }
    return dropUrlFragment(path.resolve(baseDir, filePath));
  }
  return dropUrlFragment(path.resolve(filePath));
}

app.post('/api/preview', async (req, res) => {
  try {
    const { path: filePath, sessionId, base } = req.body || {};
    if (sessionId && !isSafeId(sessionId)) return res.status(400).json({ error: 'Invalid session ID' });
    const abs = resolvePreviewPath(filePath, base);
    if (!abs) return res.status(400).json({ error: 'path is required' });
    // Validate here so the CLI still gets 400/404, but broadcast the path only —
    // each tab fetches the document itself instead of it being fanned out over SSE.
    await validatePreviewFile(abs);
    broadcast({ type: 'preview:open', path: abs, sessionId: sessionId || null });
    res.json({ success: true });
  } catch (error) {
    console.error('Error in /api/preview:', error);
    res.status(error.status || 500).json({ error: error.message || 'Preview failed' });
  }
});

// API: Link a file to a session's sidebar docs without opening the preview modal.
// Not extension-restricted, matching /api/file/resolve — an unpreviewable link just
// opens in the editor. Unlinking skips the stat so a deleted file can still be removed.
// An http(s) URL is linked as it is. `open` comes from `doc preview <url>`: a tab cannot
// open a URL without a click, so the tab on screen offers an Open button.
app.post('/api/document/link', async (req, res) => {
  try {
    const { path: filePath, sessionId, unlink, open } = req.body || {};
    if (!sessionId) return res.status(400).json({ error: 'sessionId is required' });
    if (!isSafeId(sessionId)) return res.status(400).json({ error: 'Invalid session ID' });
    const url = linkUrl(filePath);
    const abs = url || resolvePreviewPath(filePath);
    if (!abs) return res.status(400).json({ error: 'path is required' });
    if (!unlink && !url) await statFileTarget(abs);
    if (unlink) linkedDocs.unlink(sessionId, abs);
    else linkedDocs.link(sessionId, abs);
    broadcast({ type: 'document:link', path: abs, sessionId, unlink: !!unlink, open: !!(url && open && !unlink) });
    res.json({ success: true, path: abs, tabs: clients.size });
  } catch (error) {
    console.error('Error in /api/document/link:', error);
    res.status(error.status || 500).json({ error: error.message || 'Link failed' });
  }
});

app.get('/api/document/links', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const sessionId = req.query.session ? String(req.query.session) : null;
  res.json(sessionId ? { [sessionId]: linkedDocs.get(sessionId) } : linkedDocs.all());
});

// The browser's own links, newest first. No broadcast: the page has them already.
app.post('/api/document/links/:sessionId', (req, res) => {
  const { sessionId } = req.params;
  if (!isSafeId(sessionId)) return res.status(400).json({ error: 'Invalid session ID' });
  if (!Array.isArray(req.body?.paths)) return res.status(400).json({ error: 'paths is required' });
  const paths = req.body.paths.map((p) => linkUrl(p) || resolvePreviewPath(p)).filter(Boolean);
  linkedDocs.linkAll(sessionId, paths);
  res.json({ linked: paths.length });
});

// The browser's own unlink: it already updated its list, so this only drops the server
// copy that would bring the doc back on the next merge. No path clears the session.
app.delete('/api/document/links/:sessionId', (req, res) => {
  const raw = String(req.query.path || '');
  const filePath = linkUrl(raw) || resolvePreviewPath(raw);
  res.json({ removed: linkedDocs.unlink(req.params.sessionId, filePath) });
});

app.get('/api/session/resolve', (req, res) => {
  try {
    const idArg = (req.query.id || '').toString();
    if (!idArg) return res.status(400).json({ error: 'id is required' });
    const metadata = loadSessionMetadata();
    const ids = Object.keys(metadata);
    if (Object.hasOwn(metadata, idArg)) {
      const m = metadata[idArg];
      return res.json({ id: idArg, customTitle: m?.customTitle || null });
    }
    // A session cck just dispatched has no transcript yet, and its starter groups it at once.
    const started = dispatched.get(idArg);
    if (started) return res.json({ id: idArg, customTitle: started.name || null });
    const matches = ids.filter(id => id.startsWith(idArg));
    if (matches.length === 0) return res.status(404).json({ matches: [] });
    if (matches.length > 1) {
      return res.status(409).json({
        matches: matches.slice(0, 50).map(id => ({ id, customTitle: metadata[id]?.customTitle || null }))
      });
    }
    const id = matches[0];
    res.json({ id, customTitle: metadata[id]?.customTitle || null });
  } catch (error) {
    console.error('Error in /api/session/resolve:', error);
    res.status(500).json({ error: error.message || 'Failed' });
  }
});

app.post('/api/session/open', async (req, res) => {
  try {
    const { id } = req.body || {};
    if (!id || typeof id !== 'string') return res.status(400).json({ error: 'id is required' });
    broadcast({ type: 'session:open', id });
    res.json({ success: true, id });
  } catch (error) {
    console.error('Error in /api/session/open:', error);
    res.status(500).json({ error: error.message || 'Failed' });
  }
});

app.post('/api/session/cost', (req, res) => {
  const { id, agent } = req.body || {};
  if (!id || typeof id !== 'string') return res.status(400).json({ error: 'id is required' });
  if (agent !== undefined && (typeof agent !== 'string' || !AGENT_ID_RE.test(agent))) {
    return res.status(400).json({ error: 'agent must be an agent-… id' });
  }
  broadcast({ type: 'session:cost', id, ...(agent && { agent }) });
  const query = new URLSearchParams({ view: 'detail', session: id, ...(agent && { agent }) });
  const costUrl = COST_URL || readCostServer(CLAUDE_DIR)?.url;
  // A page opens the Cost tab only under the hub.
  res.json({ delivered: process.env.CLAUDE_HUB ? clients.size : 0, url: costUrl ? `${new URL(`?${query}`, costUrl)}` : null });
});

// #region SESSION_PINS
function broadcastPins(changed) {
  for (const { id, state } of changed) broadcast({ type: 'session:pin', id, state });
}

// Another board on this config dir wrote the file. The reload in each route covers a write that
// lands before the watcher fires.
chokidar.watch(PINS_FILE, { ignoreInitial: true }).on('all', (event) => {
  if (event === 'add' || event === 'change') broadcastPins(sessionPins.reload());
});

function pinsReply() {
  const { pins } = sessionPins.state();
  return { pins, items:Object.entries(pins).map(([id, state]) => ({ id, state })) };
}

function pinRoute(fn) {
  return (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    broadcastPins(sessionPins.reload());
    res.json(fn(req.body || {}));
  };
}

app.post('/api/session/pin', pinRoute(({ ids, state }) => {
  broadcastPins(sessionPins.set(ids, state));
  return { success: true, ids, state };
}));

app.post('/api/session/pins/import', pinRoute((b) => {
  broadcastPins(sessionPins.importLocal(b));
  return pinsReply();
}));

app.get('/api/session/pins', pinRoute(() => pinsReply()));
// #endregion

// #region USER_GROUPS
const userGroups = createUserGroupStore(stampedJsonFile(USER_GROUPS_FILE, writeJsonAtomic));
// The watcher tells this board's pages about another board's write; the reload in each route
// covers a write that lands before the watcher fires.
chokidar.watch(USER_GROUPS_FILE, { ignoreInitial: true }).on('all', (event) => {
  if ((event === 'add' || event === 'change') && userGroups.reload()) {
    broadcast({ type: 'group:changed', rev: userGroups.state().rev });
  }
});

// A 409 is a stale rev and carries the current state, so the board needs no second read.
function groupRoute(fn) {
  return (req, res, next) => {
    userGroups.reload();
    const before = userGroups.state().rev;
    let out;
    try {
      out = fn(req.body || {}, req.params);
    } catch (e) {
      if (e.status === 409) return res.status(409).json({ error: e.message, ...userGroups.state() });
      return next(e);
    }
    res.json(out);
    if (out.rev !== before) broadcast({ type: 'group:changed', rev: out.rev });
  };
}

app.get('/api/groups', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  userGroups.reload();
  res.json(userGroups.state());
});
app.post('/api/groups', groupRoute((b) => userGroups.create(b)));
app.put('/api/groups', groupRoute((b) => userGroups.replace(b)));
app.post('/api/groups/import', groupRoute((b) => userGroups.importLocal(b)));
app.post('/api/groups/ungroup', groupRoute((b) => userGroups.ungroup(b)));
app.patch('/api/groups/:id', groupRoute((b, p) => userGroups.update(p.id, b)));
app.delete('/api/groups/:id', groupRoute((_b, p) => userGroups.remove(p.id)));
app.put('/api/groups/:id/members', groupRoute((b, p) => userGroups.place(p.id, b)));
app.post('/api/groups/path', groupRoute((b) => userGroups.createPath(b.path, b.transient === true)));
app.post('/api/groups/rename', groupRoute((b) => userGroups.rename(b.group, b.name)));
app.post('/api/groups/remove', groupRoute((b) => userGroups.removeByKey(b.group)));
app.post('/api/groups/prune', groupRoute((b) => {
  const known = loadSessionMetadata();
  return userGroups.prune({ dryRun: b.dryRun === true, isLive: liveGroupMember((id) => !!known[id]) });
}));
// `keep` is the ids of `/api/sessions?filter=active&limit=all`: the Active rule lives in that route.
// `hide` is the ids dismissed on the board: hidden there even while their terminal runs, unless pinned.
app.post('/api/groups/clean', groupRoute((b) => {
  if (!Array.isArray(b.keep)) throw previewError(400, 'keep must be an array of session ids');
  const keep = new Set(b.keep);
  const hide = new Set(Array.isArray(b.hide) ? b.hide : []);
  const pins = sessionPins.state().pins;
  const live = liveGroupMember((id) => keep.has(id));
  const isVisible = (m) => (Object.hasOwn(pins, m.ref) || !hide.has(m.ref)) && live(m);
  return userGroups.clean({ group: b.group ?? null, dryRun: b.dryRun === true, isVisible });
}));

// A session that runs in the terminal or is still starting has no transcript yet.
function liveGroupMember(isKnown) {
  const live = new Set([...terminal.ids(), ...Object.keys(sessionPins.state().pins)]);
  return (m) => m.type !== 'session' || isKnown(m.ref) || live.has(m.ref);
}

// Members dead in the previous sweep too, which is the grace period: a member has no timestamp.
let groupMembersDead = new Set();
function expireGroupMembers(known) {
  if (!known) return { members: 0, groups: 0 };
  const isLive = liveGroupMember((id) => known.has(id));
  const dead = new Set();
  userGroups.reload();
  const out = userGroups.expire((m) => {
    if (isLive(m)) return false;
    dead.add(m.ref);
    return groupMembersDead.has(m.ref);
  });
  groupMembersDead = dead;
  if (out.members) broadcast({ type: 'group:changed', rev: out.rev });
  return out;
}
// `with` names another session; its project is keyed as the board keys it, by the worktree's repo.
function groupPeer(id) {
  const meta = loadSessionMetadata()[id];
  if (!meta) throw previewError(404, `no session ${id}`);
  return {
    ref: id,
    project: sessionProjectKey({ project: meta.project, worktree: worktrees.resolve(meta.project) }),
    name: getSessionDisplayName(id, meta) || `Session ${id.slice(0, 8)}`,
  };
}
app.post('/api/sessions/:id/group', groupRoute((b, p) =>
  userGroups.groupSession(p.id, { ...b, peer: typeof b.with === 'string' ? groupPeer(b.with) : undefined })));
// #endregion

app.get('/api/preview', async (req, res) => {
  const abs = resolvePreviewPath(req.query.path, req.query.base);
  if (!abs) return res.status(400).json({ error: 'path is required' });
  try {
    const { content, kind } = await readPreviewFile(abs);
    res.json({ path: abs, exists: true, content, kind, assetBase: kind === 'html' ? previewAssets.baseFor(abs) : undefined });
  } catch (error) {
    // Reported the way /api/file/resolve reports it: a relative link inside a rendered
    // document is followed without knowing the target is there, so a link to a deleted
    // file would put a 404 in the browser console. The caller toasts it from `exists`.
    if (error.status === 404) return res.json({ path: abs, exists: false, content: null, kind: null });
    // A folder is an answer too: the caller offers the file manager instead of a preview.
    if (error.code === 'is_dir') return res.json({ path: abs, exists: true, content: null, kind: null, dir: true });
    // A previewError carries the status it wants reported and is an answer, not a
    // failure — a missing file or one too large to render is the user's doing.
    if (!error.status) console.error('Error in GET /api/preview:', error);
    res.status(error.status || 500).json({ error: error.message || 'Preview failed' });
  }
});

previewAssets.mount(app);

app.get('/api/preview/image', async (req, res) => {
  const abs = resolvePreviewPath(req.query.path, req.query.base);
  if (!abs) return res.status(400).json({ error: 'path is required' });
  try {
    const { kind } = await statFileTarget(abs);
    if (kind !== 'image') throw previewError(400, 'Not an image');
    res.type(MIME_BY_EXT[previewExtFor(abs)]);
    res.sendFile(abs);
  } catch (error) {
    if (!error.status) console.error('Error in GET /api/preview/image:', error);
    res.status(error.status || 500).json({ error: error.message || 'Preview failed' });
  }
});

// API: Which relative paths a terminal row shows are real files, asked when the pointer rests on it.
app.post('/api/file/existing', async (req, res) => {
  res.json(await existingPaths(req.body?.paths, req.body?.bases));
});

// API: Resolve a hand-typed path to an absolute one, reporting whether it exists and
// what it is. Deliberately not extension-restricted — a linked file the previewer can't
// render (kind: null) is still linkable, the client just opens it in the editor instead.
app.get('/api/file/resolve', async (req, res) => {
  const abs = resolvePreviewPath(req.query.path, req.query.base);
  if (!abs) return res.status(400).json({ error: 'path is required' });
  try {
    // No size cap here — an unpreviewable file of any size is still linkable.
    res.json({ path: abs, exists: true, ...(await statFileTarget(abs)) });
  } catch (error) {
    // A path that is not there is an answer, not a transport failure: a linked-doc row
    // classifies its file through this endpoint, so a file since deleted would put a 404
    // in the browser console on every render. The link editor reports it from `exists`.
    if (error.status === 404) return res.json({ path: abs, exists: false, kind: null });
    console.error('Error in GET /api/file/resolve:', error);
    res.status(error.status || 500).json({ error: error.message || 'Failed to resolve file' });
  }
});

// #endregion

// #region PANES
// Tabs next to Board in a session view. Each change broadcasts the whole layout with its rev,
// so a tab replaces its copy when the rev is newer instead of applying a diff. Another board
// on the same config dir writes the same file; the watcher broadcasts its changes here.
const panesFileStamp = () => {
  try {
    const s = statSync(PANES_FILE);
    return `${s.mtimeMs}:${s.size}`;
  } catch {
    return null;
  }
};
let panesStamp;
// File panes render the file once; this watch tells the boards when one changes. An editor
// or an agent often saves several times in a row, so each path waits for a quiet 200 ms.
const paneFileWatcher = chokidar.watch([], { ignoreInitial: true });
const paneFileTimers = new Map();
let paneFilesWatched = new Set();
let paneFileWatchQueued = false;
const panes = createPaneStore({
  load: () => {
    const stamp = panesFileStamp();
    if (stamp === panesStamp) return undefined;
    panesStamp = stamp;
    return readJsonOrNull(PANES_FILE);
  },
  save: (data) => {
    writeJsonAtomicOrLog(PANES_FILE, data);
    panesStamp = panesFileStamp();
  },
  onChange: (sessionId, layout) => {
    broadcast({ type: 'pane:changed', sessionId, layout });
    queuePaneFileWatch();
  },
});

// Deferred: the store's first load reports changes before `panes` is assigned, and a reload
// reports each changed session, which one sync covers.
function queuePaneFileWatch() {
  if (paneFileWatchQueued) return;
  paneFileWatchQueued = true;
  setImmediate(() => {
    paneFileWatchQueued = false;
    const next = panes.fileTargets();
    const added = [...next].filter((p) => !paneFilesWatched.has(p));
    const gone = [...paneFilesWatched].filter((p) => !next.has(p));
    if (added.length) paneFileWatcher.add(added);
    if (gone.length) paneFileWatcher.unwatch(gone);
    paneFilesWatched = next;
  });
}
paneFileWatcher.on('all', (event, filePath) => {
  if (event !== 'add' && event !== 'change' && event !== 'unlink') return;
  clearTimeout(paneFileTimers.get(filePath));
  paneFileTimers.set(
    filePath,
    setTimeout(() => {
      paneFileTimers.delete(filePath);
      broadcast({ type: 'pane:file-changed', path: filePath });
    }, 200),
  );
});
chokidar.watch(PANES_FILE, { ignoreInitial: true }).on('all', (event) => {
  if (event === 'add' || event === 'change') panes.reload();
});

let boardPort = null;
const boardHosts = [...net.ALLOWED_HOSTS.split(','), net.EXPOSED ? net.BIND_HOST : '']
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);

function paneRouteError(res, error, what) {
  if (!error.status) console.error(`Error in ${what}:`, error);
  const code = error.status ? error.code : 'internal';
  res.status(error.status || 500).json({ error: error.message || `${what} failed`, code, ...(error.errors && { errors: error.errors }) });
}

async function resolvePaneTarget(target, base) {
  const url = linkUrl(target);
  if (url) {
    if (isOwnOrigin(url, { boardPort, boardHosts, hubUrl: process.env.HUB_URL })) {
      throw previewError(400, 'A pane cannot show the board or the hub itself', 'own_origin');
    }
    return { kind: 'url', target: url };
  }
  const hasBase = typeof base === 'string' && path.isAbsolute(base);
  if (!hasBase && !path.isAbsolute(typedPath(target))) {
    throw previewError(400, 'target must be an http(s) URL, an absolute file path, or a relative path with an absolute base', 'bad_target');
  }
  const abs = resolvePreviewPath(target, base);
  const { kind } = await validatePreviewFile(abs);
  return { kind, target: await fs.realpath(abs) };
}

// The pad's manifest, so the pane's Open and Copy act on the same path as its linked-doc row.
async function resolveScratchpadPane(target) {
  return { kind: 'scratchpad', target: await fs.realpath(path.join(resolveScratchpad(target).dir, SCRATCHPAD_MANIFEST)) };
}

const MAX_SHELL_RUN = 1000;

// The target names the folder; the pane's target becomes a fresh PTY id, which the board's frame
// starts in shell mode on first attach. `resolveSessionFolder` gives that id the folder, and
// `shellRun` the command each start of the shell types and runs.
async function resolveShellPane(target, _base, body) {
  const { run, block } = body;
  const reason = terminal.unavailableReason();
  if (reason) throw previewError(409, `The terminal is off: ${reason}`, 'terminal_off');
  if (!path.isAbsolute(target) || !isAllowedFolder(target)) {
    throw previewError(400, 'A shell pane needs an absolute path to an existing folder', 'bad_target');
  }
  if (run !== undefined && (typeof run !== 'string' || /[\r\n]/.test(run) || run.length > MAX_SHELL_RUN)) {
    throw previewError(400, `run must be one line of at most ${MAX_SHELL_RUN} characters`, 'bad_run');
  }
  const pane = { kind: 'shell', target: crypto.randomUUID(), cwd: await fs.realpath(target) };
  if (block === undefined) return { ...pane, run: run?.trim() || undefined };
  return { ...pane, ...(await blockPanes.resolve(body)) };
}

// A message target is a session log message id, which the board resolves when it shows the pane.
const PANE_RESOLVERS = new Map([
  ['message', async (target) => ({ kind: 'message', target })],
  ['scratchpad', resolveScratchpadPane],
  ['shell', resolveShellPane],
]);

const sessionAddons = (sessionId) => {
  const { global, project, session } = addons.list(sessionId);
  return [...global, ...project, ...session];
};

const addonTabs = (sessionId) => sessionAddons(sessionId).filter((a) => a.place === 'pane');
const sessionTabs = (sessionId) => [...panes.get(sessionId).panes, ...addonTabs(sessionId)];

const hasTerminalTab = (cfg = openCckConfig().load()) => !terminal.unavailableReason() && terminalTabEnabled(cfg);
// An add-on on the rail is hidden too, so it keeps its place in the row for when it is a tab again.
function otherTabs(sessionId) {
  const cfg = openCckConfig().load();
  const all = sessionAddons(sessionId);
  const onRail = all.filter((a) => a.place !== 'pane').map((a) => a.id);
  return {
    addonIds: all.map((a) => a.id),
    firstTab: firstTabOf(cfg),
    hidden: hasTerminalTab(cfg) ? onRail : ['terminal', ...onRail],
    idle: !terminal.isRunning(sessionId),
  };
}
const changeTabRow = (sessionId, change, others = otherTabs(sessionId)) => panes.changeRow(sessionId, others, change);
const blockPanes = createBlockPanes({
  panes,
  terminal,
  placeBeside: (sessionId, id, beside) => changeTabRow(sessionId, { kind: 'beside', id, beside }),
  broadcast,
});
const isClosedTab = (sessionId, id) => panes.get(sessionId).row.closed.includes(id);
function openTab(sessionId, id) {
  if (isClosedTab(sessionId, id)) changeTabRow(sessionId, { kind: 'open', id });
}
const newGroupId = () => `g${crypto.randomUUID().slice(0, 8)}`;

function noTabError(sessionId, id) {
  const addon = sessionAddons(sessionId).find((a) => a.id === id);
  if (isClosedTab(sessionId, id) && addon?.place !== 'rail') {
    return { error: `The tab ${id} is closed. Bring it back with: claude-code-kanban pane show ${id}`, code: 'closed_tab' };
  }
  const error = addon
    ? `${id} is an add-on on the rail. Open it with: claude-code-kanban addon show ${id}, or make it a tab with: claude-code-kanban addon move ${id} --place pane`
    : `No pane ${id} in session ${sessionId}`;
  return { error, code: 'no_pane' };
}

function noPaneError(sessionId, paneId, addonHint = `Remove it with: claude-code-kanban addon rm ${paneId}`) {
  const addon = sessionAddons(sessionId).some((a) => a.id === paneId);
  return previewError(
    404,
    addon ? `${paneId} is an add-on. ${addonHint}` : `No pane ${paneId} in session ${sessionId}`,
    'no_pane',
  );
}

app.get('/api/panes/:sessionId', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(panes.get(req.params.sessionId));
});

app.post('/api/panes/:sessionId', async (req, res) => {
  try {
    const { target, base, title, kind, show } = req.body || {};
    if (typeof target !== 'string' || !target) throw previewError(400, 'target is required', 'bad_target');
    const resolved = await (PANE_RESOLVERS.get(kind) ?? resolvePaneTarget)(target, base, req.body);
    res.json(panes.add(req.params.sessionId, { ...resolved, title: title || resolved.title, show: show === true }));
  } catch (error) {
    paneRouteError(res, error, 'POST /api/panes');
  }
});

app.get('/api/panes/:sessionId/row', (req, res) => {
  const { sessionId } = req.params;
  res.setHeader('Cache-Control', 'no-store');
  res.json(panes.row(sessionId, otherTabs(sessionId)));
});

// One change of the tab row, by its kind in public/tab-order.js. A page sends the change and not its whole row,
// so two windows that save at the same time keep both changes.
app.post('/api/panes/:sessionId/row', (req, res) => {
  const { name, ...change } = req.body || {};
  if (name !== undefined) change.name = oneLine(name, PANE_GROUP_NAME_MAX);
  const layout = changeTabRow(req.params.sessionId, change);
  if (!layout) return res.status(409).json({ error: 'The tab row does not allow this change: a tab or a group is gone', code: 'bad_change' });
  res.json({ layout });
});

// Probes only a pane's own target, so the route cannot fetch an arbitrary URL. `ancestors` is
// the comma-separated origins above the frame: the board's page origin, then the hub's. The CLI
// has no page, so without it the board's own origin and HUB_URL stand in; under the hub the page
// is on the proxy port, which agrees for 'self', 'none' and policies that name neither.
app.get('/api/panes/:sessionId/:paneId/framing', async (req, res) => {
  try {
    const { sessionId, paneId } = req.params;
    const pane = panes.get(sessionId).panes.find((p) => p.id === paneId && p.kind === 'url');
    if (!pane) throw previewError(404, `No URL pane ${paneId} in session ${sessionId}`, 'no_pane');
    const fallback = [`http://localhost:${boardPort}`, process.env.HUB_URL].filter(Boolean).join(',');
    const ancestors = String(req.query.ancestors || fallback)
      .split(',')
      .slice(0, 5)
      .filter((o) => parseOrigin(o));
    if (!ancestors.length) throw previewError(400, 'ancestors must name at least one http(s) origin', 'bad_ancestors');
    res.json({ frameable: await probeFraming(pane.target, ancestors) });
  } catch (error) {
    paneRouteError(res, error, 'GET /api/panes/framing');
  }
});

app.post('/api/panes/:sessionId/:paneId/task', async (req, res) => {
  try {
    const { sessionId, paneId } = req.params;
    const { index, count, checked } = req.body || {};
    const pane = panes.get(sessionId).panes.find((p) => p.id === paneId && p.kind === 'markdown');
    if (!pane) throw previewError(404, `No markdown pane ${paneId} in session ${sessionId}`, 'no_pane');
    if (typeof checked !== 'boolean') throw previewError(400, 'checked is required', 'bad_checked');
    await validatePreviewFile(pane.target);
    const text = await fs.readFile(pane.target, 'utf8');
    const next = setTask(text, index, count, checked);
    if (next === null) throw previewError(409, 'The file changed; the pane reloads', 'stale');
    if (next !== text) await fs.writeFile(pane.target, next);
    res.json({ success: true });
  } catch (error) {
    paneRouteError(res, error, 'POST /api/panes/task');
  }
});

app.post('/api/panes/:sessionId/group', (req, res) => {
  const { sessionId } = req.params;
  const name = oneLine(req.body?.name, PANE_GROUP_NAME_MAX);
  const ids = req.body?.ids;
  if (!name) return res.status(400).json({ error: 'name is required', code: 'bad_name' });
  const known = new Set(panes.get(sessionId).panes.map((p) => p.id));
  if (!Array.isArray(ids) || !ids.length || !ids.every((id) => known.has(id))) {
    return res.status(400).json({ error: 'ids must list panes of the session', code: 'bad_ids' });
  }
  if (!changeTabRow(sessionId, { kind: 'group', ids, to: newGroupId(), name, create: true })) {
    return res.status(409).json({ error: 'The pane is split with a tab that joins no group', code: 'no_group' });
  }
  res.json({ success: true });
});

app.post('/api/panes/:sessionId/:paneId/move', (req, res) => {
  const { sessionId, paneId } = req.params;
  const { near, after } = req.body || {};
  const others = otherTabs(sessionId);
  const { order } = panes.row(sessionId, others);
  if ([paneId, near].includes('terminal') && !order.includes('terminal')) {
    return res.status(409).json({ error: 'The board shows no Terminal tab now: the terminal is off or in Quake style', code: 'no_terminal_tab' });
  }
  const missing = [paneId, near].find((id) => typeof id === 'string' && !order.includes(id));
  if (missing) return res.status(404).json(noTabError(sessionId, missing));
  if (!changeTabRow(sessionId, { kind: 'move', id: paneId, near, after }, others)) {
    return res.status(400).json({ error: 'near must be another tab of the session, and after a boolean', code: 'bad_move' });
  }
  res.json({ success: true });
});

app.post('/api/panes/:sessionId/:paneId/show', (req, res) => {
  const { sessionId, paneId } = req.params;
  const tabs = sessionTabs(sessionId);
  const isTab = (id) => isFixedTab(id) || tabs.some((t) => t.id === id);
  if (!isTab(paneId)) return res.status(404).json(noTabError(sessionId, paneId));
  if (paneId === 'terminal' && !terminal.isRunning(sessionId)) {
    return res.status(404).json({ error: `Session ${sessionId} has no running terminal on this board`, code: 'no_terminal' });
  }
  const { beside, alone } = req.body || {};
  if (beside !== undefined && (!isTab(beside) || beside === paneId)) {
    return res.status(400).json({ error: 'beside must be another pane of the session, board or terminal', code: 'bad_beside' });
  }
  const noSplit = !!beside && [beside, paneId].includes('terminal') && !hasTerminalTab();
  // The terminal keeps its side, and the other tab comes to it.
  const split = paneId === 'terminal' ? { id: beside, beside: 'terminal' } : { id: paneId, beside };
  if (beside && !noSplit) changeTabRow(sessionId, { kind: 'beside', ...split });
  else {
    openTab(sessionId, paneId);
    if (beside || alone === true) changeTabRow(sessionId, { kind: 'unsplit', id: paneId });
  }
  broadcast({ type: 'pane:show', sessionId, paneId, title: tabs.find((t) => t.id === paneId)?.title, beside, alone: alone === true });
  res.json({ success: true, tabs: clients.size, noSplit });
});

app.patch('/api/panes/:sessionId/:paneId', (req, res) => {
  try {
    const { sessionId, paneId } = req.params;
    const { title, dock } = req.body || {};
    if (typeof dock !== 'boolean' && typeof title !== 'string') {
      throw previewError(400, 'title must be a string, or dock a boolean', 'bad_title');
    }
    const layout = typeof dock === 'boolean' ? panes.setDock(sessionId, paneId, dock) : panes.rename(sessionId, paneId, title);
    if (!layout) throw noPaneError(sessionId, paneId, typeof dock === 'boolean' ? undefined : 'Its tab keeps the add-on\'s title.');
    res.json({ layout });
  } catch (error) {
    paneRouteError(res, error, 'PATCH /api/panes/:paneId');
  }
});

app.delete('/api/panes/:sessionId/:paneId', (req, res) => {
  const { sessionId, paneId } = req.params;
  const pane = panes.get(sessionId).panes.find((p) => p.id === paneId);
  const layout = panes.remove(sessionId, paneId);
  if (!layout) return paneRouteError(res, noPaneError(sessionId, paneId), 'DELETE /api/panes/:paneId');
  if (pane?.block) blockPanes.end(pane);
  else if (pane?.kind === 'shell') terminal.end(pane.target, terminal.token).catch(() => {});
  res.json({ layout });
});
// #endregion

// #region ADDONS
// Web pages on the dock rail or in the session's tab row (lib/addons.js). The board fills each URL for its terminal's
// session, so the routes carry the templates; every change sends one `addon:changed` and the
// boards refetch.

// The project the sidebar shows the session in. A session with no transcript yet is known by its terminal.
// The metadata is read at any age, because a session keeps its project and a refresh scans every transcript.
function sessionProject(id) {
  const folder = sessionMetadataCache[id]?.project || terminal.folderOf(id) || resolveSessionFolder(id);
  return folder && projectOfFolder(folder);
}

const realPathOf = (dir) => {
  try { return realpathSync.native(dir); } catch { return dir; }
};

// The project of a folder that a user or the CLI names, as the sessions and the stored entries spell it. The same folder can
// have two paths: a junction, a symlink, a mapped drive. With no known project it is the path as the OS writes it.
function projectOfPath(dir) {
  const asked = projectOfFolder(path.resolve(dir));
  const ofSessions = Object.values(sessionMetadataCache).flatMap((m) => (m.project ? [projectOfFolder(m.project)] : []));
  const known = [...new Set([...ofSessions, ...addons.projects()])];
  const find = (folder, spelled) => known.find((p) => normalizeProjectPath(spelled(p)) === normalizeProjectPath(folder));
  return find(asked, (p) => p) ?? find(realPathOf(asked), realPathOf) ?? projectOfFolder(realPathOf(asked));
}

// A request names a project as `{project: <folder>}` or `{projectOf: <session id>}`. An object, so that a board from
// before this scope refuses it and does not take it for a session id.
function addonScope(scope) {
  if (typeof scope === 'string' && scope) return scope;
  if (typeof scope?.projectOf === 'string') {
    const project = sessionProject(scope.projectOf);
    if (!project) throw previewError(409, `The project of session ${scope.projectOf.slice(0, 8)} is not known`, 'no_project');
    return { project };
  }
  if (typeof scope?.project === 'string') {
    if (!path.isAbsolute(scope.project) || !isAllowedFolder(scope.project)) throw previewError(400, `${scope.project} is not a folder`, 'bad_project');
    return { project: projectOfPath(scope.project) };
  }
  throw previewError(400, "scope must be 'global', a session id, {project} or {projectOf}", 'bad_scope');
}

// Stripped as for terminals: the board's env holds the terminal token and the hub's own vars.
// CCK_ADDON_ID is the entry that started it; entries that start it the same way share it.
const addonPorts = createAddonPorts({ configDir: CLAUDE_DIR });
const addonRunner = createAddonRunner({
  records: addonPorts,
  logDir: path.join(CCK_DIR, 'addons'),
  env: (entry) => ({ ...boardEnv(boardPort && `http://127.0.0.1:${boardPort}`), CCK_ADDON_ID: entry.id }),
});
process.on('exit', addonRunner.shutdown);
const addonUnsettled = createAddonUnsettled({
  dir: ADDON_RELAY_DIR,
  sourceOf: (sessionId, id) => {
    const route = addons.relayEntry(id, sessionId)?.contract?.unsettled;
    const entry = route && addons.find(id)?.addon;
    return entry?.run ? { entry, path: route } : null;
  },
  ensure: addonRunner.ensure,
  onChange: (change) => broadcast({ type: 'addon:unsettled', ...change }),
});
const addonRelay = createAddonRelay({
  dir: ADDON_RELAY_DIR,
  onChange: (change, { record, reset }) => {
    broadcast({ type: 'addon:relay', ...change });
    addonUnsettled.update(change.sessionId, change.addonId, record, { reset });
  },
});
const addons = createAddonStore({
  ...stampedJsonFile(ADDONS_FILE, writeJsonAtomic),
  projectFile: stampedJsonFile(ADDON_PROJECTS_FILE, writeJsonAtomic),
  settingsFile: stampedJsonFile(ADDON_SETTINGS_FILE, writeJsonAtomic),
  projectOf: sessionProject,
  onMove: addonRelay.move,
  onChange: (all) => {
    addonRunner.retain(all);
    addonPorts.sync(all);
    broadcast({ type: 'addon:changed' });
  },
  onValues: () => broadcast({ type: 'addon:changed', onlyValues: true }),
  isOwnOrigin: (url) => isOwnOrigin(url, { boardPort, boardHosts, hubUrl: process.env.HUB_URL }),
});
function refreshAddons(options) {
  try {
    for (const line of refreshNotes(addons.refresh(options))) console.warn(`[addons] ${line}`);
  } catch (e) {
    console.warn(`[addons] Not updated from addon.json: ${e.message}`);
  }
}
chokidar.watch([ADDONS_FILE, ADDON_PROJECTS_FILE, ADDON_SETTINGS_FILE], { ignoreInitial: true }).on('all', (event) => {
  if (event === 'add' || event === 'change') addons.reload();
});

// The folder can be gone, so its entries can still be listed and removed.
const projectQuery = ({ query: { project } }) => (typeof project === 'string' && project ? projectOfPath(project) : undefined);

const withUnsettled = (sessionId, list) => ({
  ...list,
  unsettled: isUUID(sessionId) ? addonUnsettled.counts(sessionId, [...list.global, ...list.project, ...list.session]) : {},
});

app.get('/api/addons', (req, res) => {
  const sessionId = typeof req.query.session === 'string' ? req.query.session : null;
  res.json(withUnsettled(sessionId, addons.list(sessionId, projectQuery(req))));
});

// Who a value is from. The CLI says 'agent' when a Claude Code session runs it.
const settingOwner = ({ by, force }) => ({ by: by === 'agent' ? 'agent' : 'user', force: force === true });

app.post('/api/addons', async (req, res) => {
  try {
    const { scope: asked, url, title, icon, iconSvg, iconFile, settings, set, by, force, run, cwd, key, place, defaultPlace, agent, contract, own, keepIcon, fromSessions, refresh } = req.body || {};
    const scope = addonScope(asked);
    // A run command is a command line the board will start, so it needs what dispatch needs.
    const mayRun = terminal.authorized(req.get('x-terminal-token'));
    if (run && !mayRun) return res.status(401).json({ error: 'invalid terminal token' });
    const fields = { url, title, icon, iconSvg, iconFile, settings, set, ...settingOwner({ by, force }), run, cwd, key, place, defaultPlace, agent, contract, own, keepIcon, fromSessions };
    const add = refresh === true ? (f) => addAndRefresh(addons, scope, f, mayRun ? 'all' : 'safe') : undefined;
    const result = await addWithPort(addons, addonPorts, scope, fields, add);
    res.status(result.added ? 201 : 200).json({ ...result, ...(scope.project && { project: scope.project }) });
  } catch (error) {
    paneRouteError(res, error, 'POST /api/addons');
  }
});

app.put('/api/addons/order', (req, res) => {
  try {
    const { session, order } = req.body || {};
    if (typeof session !== 'string' || !session) throw previewError(400, 'session is required', 'bad_scope');
    res.json(addons.setOrder(session, order));
  } catch (error) {
    paneRouteError(res, error, 'PUT /api/addons/order');
  }
});

// It changes no command, so it needs no terminal token.
app.put('/api/addons/:id/place', (req, res) => {
  try {
    const { session, place } = req.body || {};
    const moved = addons.move(typeof session === 'string' ? session : null, req.params.id, place);
    if (!moved) throw previewError(404, `No add-on ${req.params.id} here`, 'no_addon');
    if (place === 'pane' && typeof session === 'string') openTab(session, req.params.id);
    res.json(moved);
  } catch (error) {
    paneRouteError(res, error, 'PUT /api/addons/:id/place');
  }
});

app.put('/api/addons/:id/settings', (req, res) => {
  try {
    const { session, scope, values, by, force } = req.body || {};
    const sid = typeof session === 'string' && session ? session : null;
    const list = addons.setValues(sid, req.params.id, { scope, values, ...settingOwner({ by, force }) });
    if (!list) throw previewError(404, `No add-on ${req.params.id} here`, 'no_addon');
    res.json(withUnsettled(sid, list));
  } catch (error) {
    paneRouteError(res, error, 'PUT /api/addons/:id/settings');
  }
});

app.delete('/api/addons/:id', (req, res) => {
  const session = typeof req.query.session === 'string' ? req.query.session : null;
  const removed = addons.remove(session, req.params.id, projectQuery(req));
  if (!removed) return res.status(404).json({ error: `No add-on ${req.params.id} here`, code: 'no_addon' });
  res.json(removed);
});

app.post('/api/addons/:id/start', async (req, res) => {
  const entry = addons.find(req.params.id)?.addon;
  if (!entry) return res.status(404).json({ error: `No add-on ${req.params.id}`, code: 'no_addon' });
  try {
    const result = await addonRunner.ensure(entry, { anyway: req.body?.anyway === true });
    res.json({ ...result, startedAt: addonRunner.startedAt(entry) });
  } catch (error) {
    res.status(500).json({ state: 'failed', error: error.message });
  }
});

// Another port for an add-on whose port another program has. It changes no command, so it needs no terminal token.
app.post('/api/addons/:id/port', async (req, res) => {
  try {
    const entry = addons.find(req.params.id)?.addon;
    if (!entry?.run) throw previewError(404, `No add-on ${req.params.id} with a run command`, 'no_addon');
    const { port } = await addonPorts.claim(entry, { usedBy: (p) => addons.portUser(p, entry), avoid: targetOf(entry)?.port });
    const addon = addons.setPort(entry.id, port);
    if (!addon) throw previewError(404, `No add-on ${req.params.id}`, 'no_addon');
    res.json({ addon });
  } catch (error) {
    paneRouteError(res, error, 'POST /api/addons/:id/port');
  }
});

// Only for `addon list`: it looks at the processes of the computer, so nothing polls it.
app.get('/api/addons/conflicts', async (req, res) => {
  const ids = String(req.query.ids ?? '').split(',');
  const conflicts = {};
  await Promise.all(
    addons.entries().map((e) => e.addon).filter((a) => a.run && ids.includes(a.id)).map(async (a) => {
      const port = targetOf(a)?.port;
      const other = addons.portUser(port, a);
      const error = (await addonRunner.conflictOf(a))?.error ?? (other && `${other} has port ${port} too`);
      if (error) conflicts[a.id] = error;
    }),
  );
  res.json(conflicts);
});

// The relay between a session and an add-on with a contract (lib/addon-relay.js).
function relayRoute(what, handle) {
  return async (req, res) => {
    try {
      const { id, sessionId } = req.params;
      if (!isUUID(sessionId)) throw previewError(400, 'invalid session id', 'bad_session');
      const addon = addons.relayEntry(id, sessionId);
      if (!addon) throw previewError(404, `No add-on ${id} in session ${sessionId}`, 'no_addon');
      if (!addon.contract) throw previewError(404, `The add-on ${id} has no contract`, 'no_contract');
      res.json(await handle(req, sessionId, addon));
    } catch (error) {
      paneRouteError(res, error, what);
    }
  };
}

app.get('/api/addons/:id/relay/:sessionId', relayRoute('GET /api/addons/:id/relay', (_req, sessionId, addon) => (
  { record: addonRelay.read(sessionId, addon) }
)));

app.get('/api/addons/:id/relay/:sessionId/contract', relayRoute('GET /api/addons/:id/relay/contract', (_req, _sessionId, addon) => (
  { contract: addon.contract.raw }
)));

app.post('/api/addons/:id/relay/:sessionId', relayRoute('POST /api/addons/:id/relay', (req, sessionId, addon) => {
  const record = addonRelay.update(sessionId, addon, req.body);
  return { rev: record.rev, open: openRequests(record).length };
}));

async function deliverPush(req, sessionId, addon, pushId) {
  let markdown;
  const delivered = await addonRelay.deliver(sessionId, addon, pushId, async (record, push) => {
    markdown = formatPushMarkdown({ title: addon.title, contract: addon.contract, record, push });
    try {
      const file = await writeReviewFile(sessionId, markdown);
      return await deliverReviewFile(req, sessionId, file, {
        line: formatAddonPush(push, addon.title, file),
        paste: `Act on what I sent from the add-on "${addon.title}" (push ${pushId}): ${file}`,
      });
    } catch (error) {
      // The push is saved, so the page hears that it waits, not that it failed.
      console.error(`Error in the delivery of add-on push ${sessionId}/${addon.id}/${pushId}:`, error);
      return null;
    }
  });
  return { push: pushId, delivered, markdown };
}

app.post('/api/addons/:id/relay/:sessionId/push', relayRoute('POST /api/addons/:id/relay/push', (req, sessionId, addon) =>
  deliverPush(req, sessionId, addon, addonRelay.push(sessionId, addon, req.body?.items).push.id)));

app.post('/api/addons/:id/relay/:sessionId/push/:push/deliver', relayRoute('POST /api/addons/:id/relay/push/deliver', (req, sessionId, addon) =>
  deliverPush(req, sessionId, addon, req.params.push)));

// The hub's add-on picker (lib/addon-catalog.js). The hub installs from its registry with the CLI; a copy
// starts from an entry of this board, so no request brings a command line and it needs no terminal token.
const ADDON_PICKER = '/api/hub/addons';

app.get(ADDON_PICKER, (req, res) => {
  addons.reload();
  const session = typeof req.query.session === 'string' ? req.query.session : null;
  const project = (session && sessionProject(session)) || null;
  res.json({ addons: pickerRows(addons.entries(), { sessionId: session, project, projectOf: sessionProject, taglineOf: addonTagline }, addons.missingAt), project });
});

app.post(`${ADDON_PICKER}/:id/copy`, (req, res) => {
  try {
    const { scope, set, fromSessions } = req.body || {};
    if (typeof scope === 'string' && scope !== 'global' && !isUUID(scope)) throw previewError(400, "scope must be 'global', a session id, {project} or {projectOf}", 'bad_scope');
    const result = addons.copyTo(addonScope(scope), req.params.id, { set, fromSessions: fromSessions === true });
    if (!result) throw previewError(404, `No add-on ${req.params.id}`, 'no_addon');
    res.json(result);
  } catch (error) {
    paneRouteError(res, error, 'POST /api/hub/addons/:id/copy');
  }
});

// The hub's app launcher rows (`launcher.items` in hub-app.json): the global add-ons, then the project and
// session add-ons whose server this board runs, with Restart for the ones with a run command.
const LAUNCHER_ITEMS = '/api/hub/launcher-items';
app.get(LAUNCHER_ITEMS, async (_req, res) => {
  const shown = addons.entries().filter(({ addon, scope }) => scope === 'global' || addonRunner.owns(addon));
  const items = await Promise.all(
    shown.map(async ({ addon: a, scope, project }) => {
      const session = scope === 'global' || project ? null : scope;
      let detail = a.url;
      try {
        detail = new URL(sampleUrl(addressOf(a))).host;
      } catch {}
      if (project) detail += ` · project ${path.basename(project)}`;
      if (session) detail += ` · session ${session.slice(0, 8)}`;
      return {
        id: a.id,
        name: a.title,
        kind: 'add-on',
        detail,
        state: a.run ? await addonRunner.status(a) : '',
        path: project ? ADDON_PROJECTS_FILE : ADDONS_FILE,
        ops: a.run ? ['restart', 'remove'] : ['remove'],
        ...(session && { open: { action: 'session.open', params: { session, addon: a.id } } }),
      };
    }),
  );
  res.json({ items });
});

app.post(`${LAUNCHER_ITEMS}/:id/restart`, async (req, res) => {
  const entry = addons.find(req.params.id)?.addon;
  if (!entry?.run) return res.status(404).json({ error: `No add-on ${req.params.id} with a run command`, code: 'no_addon' });
  try {
    // Stopped before the refresh: run, folder and port are how the runner finds a server, and the refresh can change them.
    const refused = await addonRunner.stop(entry);
    if (refused) return res.status(409).json(refused);
    if (entry.key) refreshAddons({ key: entry.key });
    const now = addons.find(entry.id)?.addon ?? entry;
    const result = await addonRunner.ensure(now);
    if (result.state === 'failed' || result.state === 'conflict') return res.status(409).json(result);
    const ids = addons.entries().map((x) => x.addon).filter((a) => addonRunner.sameServer(entry, a) || addonRunner.sameServer(now, a)).map((a) => a.id);
    broadcast({ type: 'addon:restarted', id: entry.id, ids });
    if (result.state === 'none') return res.json({ state: 'stopped', message: `Stopped ${now.title}: its addon.json has no start command now` });
    res.json({ state: 'running', message: `Restarted ${now.title}` });
  } catch (error) {
    res.status(500).json({ state: 'failed', error: error.message });
  }
});

app.post(`${LAUNCHER_ITEMS}/:id/remove`, (req, res) => {
  const removed = addons.drop(req.params.id);
  if (!removed) return res.status(404).json({ error: `No add-on ${req.params.id}`, code: 'no_addon' });
  res.json({ message: `Removed ${removed.addon.title}` });
});
// #endregion

// #region REVIEW
// API: Send review comments on something the board shows (a file preview today) to a
// session. The source is described, not interpreted, so a new kind of preview needs a
// client change only. The batch is always written to a file: the doorbell is lossy and
// carries one line, and the file is what each route points at.
const REVIEW_DIR = path.join(CCK_DIR, 'reviews');

// `<ts>.pending` holds the doorbell line of a review the mod has not acked yet.
configureSessionEvents({
  onDelivered: (entry) => fs.unlink(entry.marker).catch(() => {}),
  restore: async (sessionId) => {
    if (!isUUID(sessionId)) return [];
    const dir = path.join(REVIEW_DIR, sessionId);
    const names = (await fs.readdir(dir).catch(() => [])).filter((n) => n.endsWith('.pending')).sort();
    const lines = [];
    for (const name of names) {
      const marker = path.join(dir, name);
      const text = await fs.readFile(marker, 'utf8').catch(() => '');
      if (text) lines.push({ text, marker });
    }
    return lines;
  },
});
const REVIEW_MAX_COMMENTS = 50;
const REVIEW_MAX_CHARS = 4000;

function parseReviewBody(body) {
  const { source, comments } = body || {};
  const src = parseReviewSource(source);
  if (!Array.isArray(comments) || !comments.length || comments.length > REVIEW_MAX_COMMENTS) {
    throw previewError(400, `comments must hold 1 to ${REVIEW_MAX_COMMENTS} items`);
  }
  const field = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, max) : null);
  // Element and selector are printed inside a markdown code span.
  const code = (v, max) => field(v, max)?.replace(/`/g, "'") || null;
  const items = comments.map((c) => ({
    quote: String(c?.quote || '').trim().slice(0, REVIEW_MAX_CHARS),
    comment: String(c?.comment || '').trim().slice(0, REVIEW_MAX_CHARS),
    heading: field(c?.heading, 200),
    line: Number.isInteger(c?.line) && c.line > 0 ? c.line : null,
    element: code(c?.element, 300),
    selector: code(c?.selector, 500),
  }));
  if (items.some((c) => !c.comment)) throw previewError(400, 'every comment needs text');
  return { ...src, items };
}

async function resolveReviewSource(src) {
  if (src.kind !== 'file') return;
  src.path = resolvePreviewPath(src.path);
  if (!src.path) throw previewError(400, 'source.path is required for a file');
  await statFileTarget(src.path);
}

function formatReviewMarkdown(src, items) {
  const parts = [
    `# Review of ${src.path || src.label}`,
    '',
    `Each comment is the user's instruction about the quoted text.${src.path ? ' A quote missing from the source means the source changed after the review: say so.' : ''}`,
  ];
  if (src.locate) parts.push('', src.locate);
  items.forEach((c, i) => {
    const where = [c.line && `line ${c.line}`, c.heading && `under "${c.heading}"`].filter(Boolean).join(', ');
    parts.push('', `## ${i + 1}${where ? ` (${where})` : ''}`, '');
    if (c.element) parts.push(`Element: \`${c.element}\`${c.selector ? ` at \`${c.selector}\`` : ''}`, '');
    if (c.quote) parts.push(...c.quote.split(/\r?\n/).map((l) => `> ${l}`), '');
    parts.push(c.comment);
  });
  return `${parts.join('\n')}\n`;
}

function isWaitingOnUser(sessionId) {
  const meta = loadSessionMetadata()[sessionId] || {};
  return !!checkWaitingForUser(path.join(AGENT_ACTIVITY_DIR, sessionId), getSessionLogStat(meta).mtime);
}

app.post('/api/sessions/:sessionId/review', async (req, res) => {
  try {
    const sessionId = req.params.sessionId;
    if (!isUUID(sessionId)) return res.status(400).json({ error: 'invalid session id' });
    const src = parseReviewBody(req.body);
    await resolveReviewSource(src);
    const markdown = formatReviewMarkdown(src, src.items);
    const file = await writeReviewFile(sessionId, markdown);
    const delivered = await deliverReviewFile(req, sessionId, file, {
      line: formatReviewSubmitted(src.items.length, src.label, file),
      paste: `Address my review comments on ${src.label}: ${file}`,
    });
    res.json({ delivered, file, markdown });
  } catch (error) {
    if (!error.status) console.error('Error in POST /api/sessions/:id/review:', error);
    res.status(error.status || 500).json({ error: error.message || 'Review failed' });
  }
});

// A button or form in an HTML preview, sent by the board after the user's click. The file goes in
// REVIEW_DIR, so a review's restore and retention cover it.
app.post('/api/sessions/:sessionId/action', async (req, res) => {
  try {
    const sessionId = req.params.sessionId;
    if (!isUUID(sessionId)) return res.status(400).json({ error: 'invalid session id' });
    const act = parseActionBody(req.body);
    await resolveReviewSource(act.src);
    const markdown = formatActionMarkdown(act);
    const file = await writeReviewFile(sessionId, markdown);
    const delivered = await deliverReviewFile(req, sessionId, file, {
      line: formatActionSubmitted(act.action, act.src.label, file),
      paste: `Act on my answer "${act.action}" on ${act.src.label}: ${file}`,
    });
    res.json({ delivered, file, markdown });
  } catch (error) {
    if (!error.status) console.error('Error in POST /api/sessions/:id/action:', error);
    res.status(error.status || 500).json({ error: error.message || 'Action failed' });
  }
});

async function writeReviewFile(sessionId, markdown) {
  const dir = path.join(REVIEW_DIR, sessionId);
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${Date.now()}.md`);
  await fs.writeFile(file, markdown);
  return file;
}

async function deliverReviewFile(req, sessionId, file, { line, paste }) {
  if (boardEventsEnabled() && hasDoorbell(sessionId)) {
    const marker = file.replace(/\.md$/, '.pending');
    await fs.writeFile(marker, line);
    enqueueSessionEvent(sessionId, line, { marker });
    return 'doorbell';
  }
  if (
    terminal.authorized(req.get('x-terminal-token')) &&
    terminal.isRunning(sessionId) &&
    !isWaitingOnUser(sessionId) &&
    (await terminal.paste(sessionId, paste))
  ) {
    return 'terminal';
  }
  return null;
}

// #endregion

// #region SSE
// SSE endpoint for live updates
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  clients.add(res);
  console.log(`[SSE] Client connected (total: ${clients.size})`);

  const heartbeat = setInterval(() => res.write(':heartbeat\n\n'), 30000);

  req.on('close', () => {
    clearInterval(heartbeat);
    clients.delete(res);
    console.log(`[SSE] Client disconnected (total: ${clients.size})`);
  });

  // Send initial ping
  res.write(`data: ${JSON.stringify({ type: 'connected', firstTab: firstTabOf(openCckConfig().load()) })}\n\n`);
});

// Broadcast update to all SSE clients
function broadcast(data) {
  const message = `data: ${JSON.stringify(data)}\n\n`;
  for (const client of clients) {
    client.write(message);
  }
}

const pageQuery = createPageQuery({
  ask: broadcast,
  pageCount: () => clients.size,
});

app.get('/api/screen', async (_req, res) => {
  res.json(await pageQuery.query({ type: 'screen:query' }, pickScreen));
});

// The page's answer to any page query, by its id.
app.post('/api/screen/:id', (req, res) => {
  res.status(pageQuery.answer(req.params.id, req.body) ? 204 : 404).end();
});

app.post('/api/preview/close', async (req, res) => {
  const event = { type: 'preview:close', force: req.body?.force === true };
  res.json(await pageQuery.query(event, pickClosed, { all: true }));
});

app.get('/api/context-status', (_req, res) => {
  res.json(Object.fromEntries(contextStatusCache));
});

app.get('/api/rate-limits', (_req, res) => {
  res.json(freshRateLimits(contextStatusCache.values(), Date.now() / 1000));
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((err, req, res, next) => {
  if (res.headersSent || !req.path.startsWith('/api/')) return next(err);
  const status = err.status || 500;
  if (status >= 500) console.error(`Error in ${req.method} ${req.path}:`, err);
  res.status(status).json({ error: status >= 500 && !err.expose ? 'Internal error' : err.message });
});

// Watch for file changes (chokidar handles non-existent paths)
const watcher = chokidar.watch(TASKS_DIR, {
  persistent: true,
  ignoreInitial: true,
  depth: 2
});

watcher.on('all', (event, filePath) => {
  if ((event === 'add' || event === 'change' || event === 'unlink') && filePath.endsWith('.json')) {
    const relativePath = path.relative(TASKS_DIR, filePath);
    const dirName = relativePath.split(path.sep)[0];

    taskCountsCache.delete(path.join(TASKS_DIR, dirName));

    broadcastToMappedSessions(dirName, event, filePath);
  }
});

// Which sessions own a task directory. Usually the dir name IS the session id, but a
// shared list or a team dir is one directory several sessions map onto -- so anything
// addressing a session from a task path has to fan out the same way. One resolver for
// both readers of that mapping: the SSE broadcast and the doorbell.
// #endregion

// #region DOORBELL
function resolveSessionsForTaskDir(name) {
  if (isUUID(name)) return [name];
  const { listToSessions } = loadAllTaskMaps();
  const map = listToSessions[name];
  if (map) return Object.keys(map);
  // Fallback: check if name is a team name
  const cfg = loadTeamConfig(name);
  return cfg?.leadSessionId ? [cfg.leadSessionId] : [];
}

function broadcastToMappedSessions(taskListName, event, filePath) {
  for (const sid of resolveSessionsForTaskDir(taskListName)) {
    broadcast({ type: 'update', event, sessionId: sid, file: path.basename(filePath) });
  }
}

console.log(`Watching for changes in: ${TASKS_DIR}`);

// Watch task maps directory for session→task-list mapping changes
const taskMapsWatcher = chokidar.watch(TASK_MAPS_DIR, {
  persistent: true,
  ignoreInitial: true,
  depth: 1
});
taskMapsWatcher.on('all', (event, filePath) => {
  if ((event === 'add' || event === 'change' || event === 'unlink') && filePath.endsWith('.json')) {
    lastTaskMapScan = 0;
    const taskListName = path.basename(filePath, '.json');
    taskCountsCache.delete(path.join(TASKS_DIR, taskListName));
    broadcastToMappedSessions(taskListName, event, filePath);
  }
});

// Watch teams directory for config changes
const teamsWatcher = chokidar.watch(TEAMS_DIR, {
  persistent: true,
  ignoreInitial: true,
  depth: 3
});

teamsWatcher.on('all', (event, filePath) => {
  if ((event === 'add' || event === 'change' || event === 'unlink') && filePath.endsWith('.json')) {
    const relativePath = path.relative(TEAMS_DIR, filePath);
    const teamName = relativePath.split(path.sep)[0];
    teamConfigCache.delete(teamName);
    broadcast({ type: 'team-update', teamName });
  }
});

console.log(`Watching for team changes in: ${TEAMS_DIR}`);

// Also watch projects dir for metadata changes
const projectsWatcher = chokidar.watch(PROJECTS_DIR, {
  persistent: true,
  ignoreInitial: true,
  depth: 2,
  awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 }
});

projectsWatcher.on('all', (event, filePath) => {
  if (event !== 'add' && event !== 'change' && event !== 'unlink') return;
  if (kanbot.isOwnPath(filePath)) return kanbot.onTranscript(filePath, event);
  if (filePath.endsWith('.jsonl')) {
    if (event === 'unlink') {
      loopInfoStateByPath.delete(filePath);
    } else {
      // Warm the incremental scan state so the next request does no IO.
      try { refreshLoopInfoState(filePath); } catch (_) {}
    }
    // add/unlink reshape the session set — promote to full rescan.
    if (event === 'change') dirtyMetadataPaths.add(filePath);
    else metadataNeedsFullScan = true;
    broadcast({ type: 'metadata-update' });
  } else if (path.basename(filePath) === 'sessions-index.json') {
    // Index holds description / created / customTitle that the targeted
    // refresh doesn't touch — promote to full rescan.
    metadataNeedsFullScan = true;
    broadcast({ type: 'metadata-update' });
  }
});

const plansWatcher = chokidar.watch(PLANS_DIR, {
  persistent: true,
  ignoreInitial: true,
  depth: 0
});

plansWatcher.on('all', (event, filePath) => {
  if ((event === 'add' || event === 'change' || event === 'unlink') && filePath.endsWith('.md')) {
    // Plan files don't affect cached session metadata — getPlanInfo is called
    // fresh from buildSessionObject on every list build. The broadcast alone
    // is enough to trigger a client refetch.
    broadcast({ type: 'metadata-update' });
    if (event === 'change') {
      const slug = path.basename(filePath, '.md');
      broadcast({ type: 'plan-update', slug });
    }
  }
});

// Watch agent-activity directory for subagent lifecycle events
const agentActivityWatcher = chokidar.watch(AGENT_ACTIVITY_DIR, {
  persistent: true,
  ignoreInitial: true,
  depth: 2,
  awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 }
});

const AGENT_FILE_CAP = 20;

agentActivityWatcher.on('all', (event, filePath) => {
  const base = path.basename(filePath);
  const isAgentEvent = filePath.endsWith('.jsonl') || base === '_waiting.json' || base === '_stop.json';
  if ((event === 'add' || event === 'change' || event === 'unlink') && isAgentEvent) {
    const relativePath = path.relative(AGENT_ACTIVITY_DIR, filePath);
    const sessionId = relativePath.split(path.sep)[0];
    // Cleanup: if session dir exceeds cap, delete oldest files by mtime
    if (event === 'add' && filePath.endsWith('.jsonl')) {
      try {
        const sessionDir = path.join(AGENT_ACTIVITY_DIR, sessionId);
        const files = readdirSync(sessionDir).filter(f => f.endsWith('.jsonl') && !f.startsWith('_'));
        if (files.length > AGENT_FILE_CAP) {
          const withStats = files.map(f => {
            const fp = path.join(sessionDir, f);
            return { file: fp, mtime: statSync(fp).mtimeMs };
          }).sort((a, b) => a.mtime - b.mtime);
          const toDelete = withStats.slice(0, files.length - AGENT_FILE_CAP);
          for (const { file } of toDelete) {
            fs.unlink(file).catch(() => {});
          }
        }
      } catch { /* ignore */ }
    }
    const unreadOnly = base === '_stop.json';
    broadcast({ type: 'agent-update', sessionId, unreadOnly });
    // For team sessions, also broadcast with team name so frontend picks it up
    if (existsSync(TEAMS_DIR)) {
      try {
        const teamDirs = readdirSync(TEAMS_DIR, { withFileTypes: true }).filter(d => d.isDirectory());
        for (const td of teamDirs) {
          const cfg = loadTeamConfig(td.name);
          if (cfg && cfg.leadSessionId === sessionId) {
            broadcast({ type: 'agent-update', sessionId: td.name, unreadOnly });
            break;
          }
        }
      } catch { /* ignore */ }
    }
  }
});

// Watch context-status directory for the plugin's context and cost updates
const contextStatusWatcher = chokidar.watch(CONTEXT_STATUS_DIR, {
  persistent: true,
  ignoreInitial: false,
  alwaysStat: true,
  depth: 0
});

// The initial scan adds one event per kept file (up to MAX_CONTEXT_STATUS), so it broadcasts once at the end.
let contextStatusReady = false;
contextStatusWatcher.on('ready', () => {
  contextStatusReady = true;
  broadcast({ type: 'context-update', sessionId: null });
});

contextStatusWatcher.on('all', (event, filePath, stats) => {
  if (!filePath.endsWith('.json')) return;
  const sessionId = path.basename(filePath, '.json');
  if (event === 'add' || event === 'change') {
    try {
      const data = JSON.parse(readFileSync(filePath, 'utf8'));
      data._updatedAt = stats?.mtimeMs ?? Date.now();
      contextStatusCache.set(sessionId, data);
    } catch { /* ignore malformed */ }
  } else if (event === 'unlink') {
    contextStatusCache.delete(sessionId);
  } else return;
  if (contextStatusReady) broadcast({ type: 'context-update', sessionId });
});

// #endregion

// #region CLEANUP
async function cleanupAgentActivity() {
  try {
    const entries = await fs.readdir(AGENT_ACTIVITY_DIR, { withFileTypes: true });
    const now = Date.now();
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dirPath = path.join(AGENT_ACTIVITY_DIR, entry.name);
      // Map files are rewritten in place, so the dir mtime does not track their use.
      if (dirPath === TASK_MAPS_DIR) continue;
      try {
        const contents = await fs.readdir(dirPath);
        const stat = await fs.stat(dirPath);
        const age = now - stat.mtimeMs;
        if ((contents.length === 0 && age > AGENT_STALE_MS) || age > CLEANUP_MAX_AGE_MS) {
          await fs.rm(dirPath, { recursive: true, force: true });
          continue;
        }
        // Mods cannot delete files, so every decision file is swept here. The mod
        // waits at most PERMISSION_TTL_MS, so anything older is unclaimable.
        for (const f of contents) {
          if (!isDecisionFile(f)) continue;
          const fp = path.join(dirPath, f);
          try {
            const fst = await fs.stat(fp);
            if (now - fst.mtimeMs > PERMISSION_TTL_MS) await fs.rm(fp, { force: true });
          } catch { /* ignore per-file errors */ }
        }
      } catch { /* ignore per-folder errors */ }
    }
  } catch { /* agent-activity dir may not exist */ }
}

// Dispatch markers, pane layouts, add-on sessions, reviews, attachments, show indexes, context status and worktrees: see docs/retention.md.
async function runRetention() {
  try {
    const scan = await scanTranscripts(PROJECTS_DIR);
    const opts = { known: scan?.ids, maxAgeMs: retentionMs(CLAUDE_DIR) };
    const markers = dispatched.prune(opts);
    const forkMarkers = forks.prune(opts);
    const layouts = panes.prune(opts);
    if (layouts) queuePaneFileWatch();
    const addonSessions = addons.prune(opts);
    const reviews = await pruneSessionDirs(REVIEW_DIR, opts);
    const relays = await pruneSessionDirs(ADDON_RELAY_DIR, opts);
    const attachments = await pruneSessionDirs(ATTACHMENTS_DIR, opts);
    const shows = await pruneSessionDirs(SHOW_DIR, opts);
    const contexts = await pruneContextStatus(CONTEXT_STATUS_DIR, opts);
    const wts = worktrees.prune(scan?.dirs);
    const taskMaps = await pruneTaskMaps(TASK_MAPS_DIR, opts);
    const grouped = expireGroupMembers(scan?.ids);
    if (markers || forkMarkers || layouts || addonSessions || reviews || relays || attachments || shows || contexts || wts || taskMaps || grouped.members) {
      console.log(`[retention] removed ${markers} dispatch markers, ${forkMarkers} fork markers, ${layouts} pane layouts, ${addonSessions} add-on sessions, ${reviews} reviews, ${relays} add-on records, ${attachments} attachments, ${shows} show files, ${contexts} context status files, ${wts} worktrees, ${taskMaps} task-list mappings, ${grouped.members} group members, ${grouped.groups} groups`);
    }
  } catch (e) {
    console.warn('[retention] failed:', e.message);
  }
}

cleanupAgentActivity();
setInterval(cleanupAgentActivity, CLEANUP_INTERVAL_MS);
// Later than the startup scan and prewarm, so the first sweep never competes with them.
setTimeout(() => {
  runRetention();
  setInterval(runRetention, CLEANUP_INTERVAL_MS);
}, RETENTION_FIRST_RUN_MS);

// Warm the metadata + loop-info caches in the background so the first user
// request lands warm. The cheap-probe in /api/sessions skips per-session
// enrichment for inactive sessions, so we no longer drive a full self-request
// here — that was 690× wasted work for an active-filter first hit.
// Yields to the event loop periodically so any inbound request isn't starved.
// A yield every N sessions does not bound the wait: one large transcript is a long sync read.
const PREWARM_SLICE_MS = 10;
// Started on the ready line, the full read of every transcript competes for disk and CPU with
// the hub's other apps while they render, and slows their first render. It starts after the
// first list is sent, or after the fallback when no client asks.
const PREWARM_FALLBACK_MS = 5000;
const SESSION_CACHE_SAVE_MS = 30000;
const persistSessionCache = () => saveSessionCache((data) => writeJsonAtomicOrLog(SESSION_CACHE_FILE, data));
let prewarmStarted = false;
function startPrewarm() {
  if (prewarmStarted) return;
  prewarmStarted = true;
  setImmediate(prewarmCaches);
}

async function prewarmCaches() {
  const t0 = Date.now();
  try {
    const metadata = loadSessionMetadata();

    let sliceStart = Date.now();
    for (const [id, meta] of Object.entries(metadata)) {
      if (meta?.jsonlPath && liveEntry(id)) {
        try { refreshLoopInfoState(meta.jsonlPath); } catch {}
      }
      if (Date.now() - sliceStart >= PREWARM_SLICE_MS) {
        await new Promise(r => setImmediate(r));
        sliceStart = Date.now();
      }
    }

    console.log(`[prewarm] done in ${Date.now() - t0}ms (${Object.keys(metadata).length} sessions)`);
    persistSessionCache();
  } catch (e) {
    console.warn('[prewarm] failed:', e.message);
  }
}

  const onReady = (actualPort) => {
    boardPort = Number(actualPort);
    refreshAddons();
    addonRunner.sweep(addons.entries().map((e) => e.addon)).catch((e) => console.warn(`[addons] ${e.message}`));
    terminal.setServerUrl(`http://127.0.0.1:${actualPort}`);
    // The port is configurable and falls back to a random one when taken, so the doorbell
    // mod cannot assume it -- publish the live one where it can read it.
    writeServerInfo(actualPort);
    writeTerminalToken(actualPort);
    // A kept terminal's CCK_URL is the board's address at the hub, which the next board has too.
    if (terminalConfig.publicUrl) writeTerminalToken(new URL(terminalConfig.publicUrl).port);
    console.log(`Claude Task Kanban running at http://localhost:${actualPort}`);
    setInterval(() => reclaimServerInfo(actualPort), 30000).unref();
    migrateLegacyApprovalsConfig();
    const warning = net.exposureWarning();
    if (warning) console.log(warning);
    terminal.started.then((terminalReason) => {
      if (terminalReason && terminalReason !== 'disabled') console.log(`Terminal unavailable: ${terminalReason}`);
      // Under the hub the hub owns the token and hands it to the iframe itself.
      if (!terminalReason && !process.env.CLAUDE_HUB) {
        console.log(`Terminal enabled - open http://localhost:${actualPort}/#t=${terminal.token}`);
      }
    });

    if (process.argv.includes('--open')) {
      import('open').then(open => open.default(`http://localhost:${actualPort}`));
    }
    terminal.restore();
    setTimeout(startPrewarm, PREWARM_FALLBACK_MS).unref();
  };

  loadSessionCache(SESSION_CACHE_FILE);
  // Under the hub a child can end by TerminateProcess on Windows, where no exit handler runs,
  // so the cache is also saved on a timer.
  setInterval(persistSessionCache, SESSION_CACHE_SAVE_MS).unref();
  process.on('exit', persistSessionCache);

  const listenOpts = { onUpgrade: terminal.handleUpgrade };
  const server = net.listenLoopback(app, PORT, onReady, listenOpts);
  process.on('exit', terminal.shutdown);

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.log(`Port ${PORT} in use, trying random port...`);
      net.listenLoopback(app, 0, onReady, listenOpts);
    } else {
      throw err;
    }
  });
}
// #endregion
