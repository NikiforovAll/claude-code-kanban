//#region STATE
// Set by the server in index.html: null for the default Claude dir, a per-dir prefix otherwise.
const STORAGE_NS = window.__STORAGE_NS__ ? `${window.__STORAGE_NS__}:` : '';
// Theme is hub-wide (echoed to every app via hub:theme), so it stays shared across config dirs.
const THEME_KEY = 'theme';
const COLOR_THEME_KEY = 'color-theme';
// Shared too, so after a config-dir switch the cursor goes where it was on the board just left.
const FOCUS_ZONE_KEY = 'focus-zone';
const SILENT_STATUS_HINT_KEY = 'silent-status-hint';
const GLOBAL_KEYS = new Set([THEME_KEY, COLOR_THEME_KEY, FOCUS_ZONE_KEY]);
// localStorage names are kept as they are: renaming one drops what users saved under it.
const MESSAGE_PANEL_OPEN_KEY = 'message-panel-open';
const MESSAGE_PANEL_FULL_KEY = 'message-panel-full';
const ACTIVITY_FILTER_KEY = 'activityFilter';
const COLLAPSED_GROUPS_KEY = 'collapsedGroups';
const PINNED_SESSIONS_KEY = 'pinned-sessions';
const STICKY_SESSIONS_KEY = 'sticky-sessions';
const GROUP_PINNED_KEY = 'groupPinnedSessions';
const SIDEBAR_COLLAPSED_KEY = 'sidebar-collapsed';
const SIDEBAR_WIDTH_KEY = 'sidebar-width';
const PINNED_MESSAGES_PREFIX = 'pinned-messages-';
const pinsKey = (sessionId) => PINNED_MESSAGES_PREFIX + sessionId;
const modalFullscreenKey = (modalId) => `modal-fullscreen-${modalId}`;
const sectionCollapsedKey = (containerId) => `${containerId}Collapsed`;
const panelWidthKey = (panelId) => `${panelId}-width`;
const nsKey = (k) => (GLOBAL_KEYS.has(k) ? k : STORAGE_NS + k);
const { normalizeProjectPath, isExactProjectPath, isExactProjectFilter, projectMatcher, sessionProjectKey } =
  projectMatch;
// Storage throws when the browser blocks site data or the quota is full. Saved UI state is
// optional, so a failed read gives null and a failed write returns false.
function namespacedStorage(area) {
  const attempt = (fn, fallback) => {
    try {
      return fn(window[area]);
    } catch {
      return fallback;
    }
  };
  return {
    keys: () =>
      attempt((s) => {
        const out = [];
        for (let i = 0; i < s.length; i++) {
          const k = s.key(i);
          if (k.startsWith(STORAGE_NS)) out.push(k.slice(STORAGE_NS.length));
        }
        return out;
      }, []),
    getItem: (k) => attempt((s) => s.getItem(nsKey(k)), null),
    setItem: (k, v) =>
      attempt((s) => {
        s.setItem(nsKey(k), v);
        return true;
      }, false),
    removeItem: (k) => attempt((s) => s.removeItem(nsKey(k))),
    readJson(k, fallback = null) {
      try {
        return JSON.parse(this.getItem(k)) ?? fallback;
      } catch {
        return fallback;
      }
    },
    writeJson(k, v) {
      return this.setItem(k, JSON.stringify(v));
    },
  };
}
const store = namespacedStorage('localStorage');
const STORAGE_FAILED = 'browser storage is full or blocked. Storage → Clean Orphaned frees space.';
// Every config dir's board is served on the hub's one kanban origin, so sessionStorage is shared.
const tabStore = namespacedStorage('sessionStorage');

// The baseline "nothing is filtered" state: what resetState() returns to, what updateUrl() omits
// from the query string, and what decides whether a control tints ember in the header summary.
const FILTER_DEFAULTS = { project: '__recent__', session: 'active' };
const RECENT_PROJECT_HOURS = 24;

let sessions = [];
let currentSessionId = null;
// Kept in the store because a config-dir switch in the hub reloads this page.
const SWAP_KEY = 'swap-sessions';
const SWAP_HISTORY_MAX = 20;
let swapHistory = readStoredList(SWAP_KEY).filter(Boolean);
let currentTasks = [];
let viewMode = 'session';
let sessionFilter = FILTER_DEFAULTS.session;
// Only meaningful while sessionFilter === 'active' (filterBySessions clears it otherwise)
const activityFilter = new Set(); // kinds: 'waiting' | 'active'
// The sidebar asks for one page and grows by a page when it is scrolled to the end. A live
// refresh asks for the same count, so the loaded rows stay loaded.
const SESSION_PAGE = 20;
let sessionLimit = SESSION_PAGE;
let sessionsHasMore = false;
// Narrows the sidebar to the open session only. Kept out of FILTER_DEFAULTS/updateUrl because it
// is not a filter — it has no select, no summary token, and never reaches the session picker.
// Persisted in localStorage rather than the URL: the hub recreates each iframe at the app's base
// URL, so a query string would not survive a hub reload.
const ZEN_KEY = 'zenMode';
let zenMode = store.getItem(ZEN_KEY) === 'true';
// Group and project zen: the sidebar shows one group's subtree or one project.
const ZEN_SCOPE_KEY = 'zenScope';
const savedZenScope = store.readJson(ZEN_SCOPE_KEY);
let zenGroup = typeof savedZenScope?.group === 'string' ? savedZenScope.group : null;
let zenProject = typeof savedZenScope?.project === 'string' ? savedZenScope.project : null;
let filterProject = FILTER_DEFAULTS.project; // null = all, '__recent__' = last 24h, or project path
let recentProjects = new Set();
let projectsCacheDirty = true;
const collapsedProjectGroups = new Set();
const SECTION_GROUPS = '__section_groups__';
const SECTION_PROJECTS = '__section_projects__';
const SECTION_SESSIONS = '__section_sessions__';
const SECTION_OUTSIDE = '__section_outside__';
// Project paths and session ids in Active-view sidebar order, kept across reloads so live
// activity does not reshuffle the list. Each holds only what the loaded list still has.
const PROJECT_ORDER_KEY = 'project-order';
const SESSION_ORDER_KEY = 'session-order';
let stableGroupOrder = readStoredList(PROJECT_ORDER_KEY);
let sessionOrder = readStoredList(SESSION_ORDER_KEY);
let sessionGroups = []; // user-named groups: [{id, name, color, members:[{type,ref}]}]; `bare`: a placed project, drawn with no group header
let sgDrag = null; // in-flight sidebar drag: {kind:'session'|'project'|'group', ref}
let searchQuery = ''; // Search query for fuzzy search
let allTasksCache = []; // Cache all tasks for search
let ownerFilter = '';
let currentAgents = [];
let currentBackground = [];
let currentWaiting = null;
let lastWaitingHash = '';
let lastAgentsHash = '';
let messagePanelOpen = false;
let lastMessagesHash = '';
let currentMessages = [];
let agentDurationInterval = null;
let agentPollInterval = null;
// Inside the hub an inactive app is a display:none iframe whose document.hidden stays false,
// so the hub tells us via hub:active. Standalone, or if that message is lost, cck stays active.
let hubActive = true;
// setupEventSource runs before HUB_INTEGRATION connects, so it hands its handler over here.
let onHubActive = () => {};
let missedWhileHidden = false;
const isOnScreen = () => hubActive && !document.hidden;
// Picks between two board windows on screen. A click into a frame blurs the window, so a blur counts too.
let lastFocusAt = document.hasFocus() ? Date.now() : 0;
for (const type of ['focus', 'blur']) window.addEventListener(type, () => (lastFocusAt = Date.now()));
function skipOffScreen() {
  if (isOnScreen()) return false;
  missedWhileHidden = true;
  return true;
}
const METADATA_MAX_WAIT_MS = 5000;
let selectedTaskId = null;
let selectedSessionId = null;
// Task stays selected (keyboard nav) but its white highlight is dimmed once the detail panel closes.
let taskHighlightDimmed = false;
let focusZone = 'board'; // 'board' | 'sidebar'
let appConfig = { marketplaceUrl: null, costUrl: null, memoryUrl: null, scratchAvailable: false };
let runningTerminals = new Set();
// Embedded sessions stuck on Claude Code's folder-trust dialog. No hook runs before it, so the server reads it off the screen.
let trustWaiting = new Set();
// What a program in an embedded terminal says it is doing (OSC 7501), by session id. It wins over the hook and transcript signals.
let reportedStatus = new Map();
let reportsLoaded = false;
let cardStatus = true;
let contextCompact = false;
let selectedSessionIdx = -1;
let selectedSessionKbId = null;
let sessionJustSelected = false;
let agentLogMode = null;
let agentLogSSE = null;
let msgHasMore = false;
let msgLoadingMore = false;
let msgUserScrolledUp = false;
const MSG_MAX_LOADED = 200;
// Session id -> dismissed-at. Kept for a day: past that the session has usually gone stale,
// and a reload (the hub reloads this page on a config-dir switch) must not bring it back.
const DISMISSED_KEY = 'dismissed-sessions';
const DISMISS_TTL_MS = 24 * 60 * 60 * 1000;
const isDismissFresh = (at) => typeof at === 'number' && at > Date.now() - DISMISS_TTL_MS;
const dismissedSessionIds = loadDismissedSessions();
let dismissSaveWarned = false;

function loadDismissedSessions() {
  const saved = store.readJson(DISMISSED_KEY, {});
  return new Map(Object.entries(saved).filter(([, at]) => isDismissFresh(at)));
}

function persistDismissedSessions() {
  for (const [id, at] of dismissedSessionIds) if (!isDismissFresh(at)) dismissedSessionIds.delete(id);
  // The map still works in memory, so only the next reload is affected. Say so once.
  if (!store.writeJson(DISMISSED_KEY, Object.fromEntries(dismissedSessionIds)) && !dismissSaveWarned) {
    dismissSaveWarned = true;
    showToast(
      'Could not save to browser storage: dismissed sessions come back on reload. If storage is full, Storage → Clean Orphaned frees space.',
      'error',
    );
  }
}

function setSessionDismissed(id, dismissed) {
  if (dismissed === dismissedSessionIds.has(id)) return false;
  if (dismissed) dismissedSessionIds.set(id, Date.now());
  else dismissedSessionIds.delete(id);
  persistDismissedSessions();
  updateDismissBtnState();
  if (dismissed) sgSweepTransient();
  renderSessions();
  renderActivityChip();
  refreshInboxCount();
  return true;
}

function resetMessageScrollState() {
  msgUserScrolledUp = false;
  msgHasMore = false;
  msgLoadingMore = false;
  setCurrentMessages([]);
  lastMessagesHash = '';
  const btn = document.getElementById('msg-jump-latest');
  if (btn) btn.style.display = 'none';
}

function getUrlState() {
  const params = new URLSearchParams(window.location.search);
  return {
    session: params.get('session'),
    filter: params.get('filter'),
    project: params.get('project'),
    owner: params.get('owner'),
    search: params.get('search'),
    messages: params.has('messages')
      ? params.get('messages') === '1'
      : store.getItem(MESSAGE_PANEL_OPEN_KEY) === 'true',
  };
}

function updateUrl() {
  const params = new URLSearchParams();
  if (currentSessionId) params.set('session', currentSessionId);
  if (sessionFilter !== FILTER_DEFAULTS.session) params.set('filter', sessionFilter);
  if (filterProject && filterProject !== FILTER_DEFAULTS.project) params.set('project', filterProject);
  if (ownerFilter) params.set('owner', ownerFilter);
  if (searchQuery) params.set('search', searchQuery);
  if (messagePanelOpen) params.set('messages', '1');
  const qs = params.toString();
  const url = qs ? `?${qs}` : window.location.pathname;
  history.replaceState(null, '', url);
  persistLastView();
  syncTerminal();
  schedulePublish();
}

const LAST_VIEW_KEY = 'lastView';
function persistLastView() {
  store.writeJson(LAST_VIEW_KEY, {
    view: viewMode,
    session: currentSessionId,
    // The project filter also lives in the URL, but the hub recreates each iframe at the app's
    // base URL on reload, so the query string alone doesn't survive a hub refresh.
    project: filterProject,
  });
}
function loadLastView() {
  return store.readJson(LAST_VIEW_KEY);
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function resetState() {
  history.replaceState(null, '', window.location.pathname);
  store.removeItem(LAST_VIEW_KEY);
  sessionFilter = FILTER_DEFAULTS.session;
  sessionLimit = SESSION_PAGE;
  filterProject = FILTER_DEFAULTS.project;
  zenMode = false;
  setZenScope(null, null);
  store.removeItem(ZEN_KEY);
  renderZenState();
  searchQuery = '';
  resetMessageScrollState();
  const searchInput = document.getElementById('search-input');
  if (searchInput) searchInput.value = '';
  document.getElementById('search-clear-btn')?.classList.remove('visible');
  renderFilterState();
  showNoSession();
  fetchSessions();
}

//#endregion

//#region DOM
const sessionsList = document.getElementById('sessions-list');
const noSession = document.getElementById('no-session');
const sessionView = document.getElementById('session-view');
const sessionTitle = document.getElementById('session-title');
const sessionMeta = document.getElementById('session-meta');
const progressPercent = document.getElementById('progress-percent');
const progressBar = document.getElementById('progress-bar');
const pendingTasks = document.getElementById('pending-tasks');
const inProgressTasks = document.getElementById('in-progress-tasks');
const completedTasks = document.getElementById('completed-tasks');
const pendingCount = document.getElementById('pending-count');
const inProgressCount = document.getElementById('in-progress-count');
const completedCount = document.getElementById('completed-count');
const detailPanel = document.getElementById('detail-panel');
const detailContent = document.getElementById('detail-content');
const CONTENT_TRUNCATE_MAX = 1500;
const COLUMNS = [{ el: pendingTasks }, { el: inProgressTasks }, { el: completedTasks }];

let lastSessionsHash = '';
let lastTasksHash = '';

//#endregion

//#region DATA_FETCHING
function apiPath(strings, ...values) {
  return strings.reduce((out, s, i) => out + encodeURIComponent(values[i - 1]) + s);
}

function api(path, { method, body, query, headers, cache } = {}) {
  const qs = query ? new URLSearchParams(Object.entries(query).filter(([, v]) => v != null)).toString() : '';
  // A Blob goes as-is, and fetch takes its Content-Type from the Blob's type.
  const json = body != null && !(body instanceof Blob);
  return fetch(qs ? `${path}?${qs}` : path, {
    method,
    cache,
    headers: json ? { 'Content-Type': 'application/json', ...headers } : headers,
    body: json ? JSON.stringify(body) : (body ?? undefined),
  });
}

async function getJson(path, fallback = null, opts) {
  try {
    const res = await api(path, opts);
    return res.ok ? await res.json() : fallback;
  } catch {
    return fallback;
  }
}

async function fetchSessions(includeTasks = true, focusId = currentSessionId) {
  try {
    // The focused session must come back whatever the filters say: renderSession and the
    // info modal both look it up in `sessions` and bail when it is absent, so a session
    // opened from outside the current filter would leave the view on the previous one.
    // The server adds the pinned sessions itself.
    // Group and project zen keep the Active/All filter and drop the others. Under All, a group's
    // session members come back through `include`, as they may be past the page limit.
    const zenScope = !!(zenGroup || zenProject);
    const zenIds = zenGroup && sessionFilter !== 'active' ? sgSubtreeIds(zenGroup) : new Set();
    // A project's zen also holds the sessions of other projects placed `under` it in its group,
    // which its project filter would drop. The client's Active rule still applies to them.
    const inZen = (g, m) =>
      zenIds.has(g.id) || (zenProject && (m.under === zenProject || groupTree.bareProject(g) === zenProject));
    const zenMembers = sessionGroups.flatMap((g) =>
      g.members.filter((m) => m.type === 'session' && inZen(g, m)).map((m) => m.ref),
    );
    const include = [focusId, revealedPlanSessionId, revealedStorageSessionId, ...zenMembers].filter(Boolean);
    const recent = !zenScope && filterProject === '__recent__';
    const project = zenProject || (!zenScope && !recent && filterProject) || null;
    const listScope = `${project}|${recent}|${sessionFilter}|${sessionLimit}`;
    const res = await api('/api/sessions', {
      query: {
        limit: sessionLimit,
        include: include.length ? include.join(',') : null,
        recentHours: recent ? RECENT_PROJECT_HOURS : null,
        project,
        nest: zenProject ? 1 : null,
        filter: sessionFilter === 'active' ? 'active' : null,
        inbox: 1,
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    sessionsHasMore = res.headers.get('X-Has-More') === 'true';
    const body = await res.json();
    // A server started before an update knows no `inbox` and answers with the plain list.
    const [newSessions, inboxList] = Array.isArray(body) ? [body, []] : [body.sessions, body.inbox];
    setInboxCountList(inboxList);
    // A list from another server scope would make every session it adds look newly active.
    if (listScope !== lastListScope) prevActiveSessionIds = null;
    lastListScope = listScope;
    const sessionsHash = JSON.stringify(newSessions);
    if (sessionsHash !== lastSessionsHash) {
      lastSessionsHash = sessionsHash;
      sessions = mergePlaceholders(newSessions);
      markOpenSessionRead();
      sgSweepTransient();
      renderSessions();
      renderActivityChip();
      schedulePublish();
    }
    // A list too short to scroll gives no scroll event, so fill it until it can scroll.
    if (sessionsHasMore) setTimeout(() => sessionsList.scrollTop === 0 && loadMoreIfNearEnd());

    if (includeTasks && searchQuery) await loadSearchTasks();
  } catch (error) {
    console.error('Failed to fetch sessions:', error);
  }
}

// The Stop hook leaves _stop.json when a session ends its turn; the read route deletes it and
// marks the terminal's reported done or error seen.
function markSessionRead(sessionId) {
  const session = sessions.find((s) => s.id === sessionId);
  const unread = session?.unread;
  const report = reportedFinish(sessionId) && reportedStatus.get(sessionId);
  if (!unread && !report) return;
  // An open session counts as read on any of its tabs, so the Terminal tab keeps the finish until it is shown.
  if (sessionId !== currentSessionId || !wantsTerminal()) terminalFinish.set(sessionId, report?.state || 'done');
  if (unread) {
    session.unread = false;
    document.querySelector(`.session-item[data-session-id="${CSS.escape(sessionId)}"]`)?.classList.remove('unread');
  }
  if (report) {
    report.seen = true;
    renderSessionViews();
  }
  syncTerminalTab();
  renderActivityChip();
  api(apiPath`/api/sessions/${sessionId}/read`, { method: 'POST' }).catch((e) => console.error('[markSessionRead]', e));
}

function markOpenSessionRead() {
  if (!currentSessionId || viewMode !== 'session' || !isOnScreen()) return;
  markSessionRead(currentSessionId);
}

async function loadSearchTasks() {
  const newTasks = await getJson('/api/tasks/all');
  if (!newTasks) return;
  const tasksHash = JSON.stringify(newTasks);
  if (tasksHash === lastTasksHash) return;
  lastTasksHash = tasksHash;
  allTasksCache = newTasks;
  if (searchQuery) renderSessions();
}

let sessionsLoadingMore = false;
async function loadMoreSessions() {
  if (!sessionsHasMore || sessionsLoadingMore) return;
  sessionsLoadingMore = true;
  sessionLimit += SESSION_PAGE;
  try {
    await fetchSessions(false);
  } finally {
    sessionsLoadingMore = false;
  }
}

function resetSessionPage() {
  sessionLimit = SESSION_PAGE;
  sessionsList.scrollTop = 0;
}

const LOAD_MORE_MARGIN_PX = 240;
function loadMoreIfNearEnd(el = sessionsList, load = loadMoreSessions) {
  const { scrollTop, clientHeight, scrollHeight } = el;
  if (clientHeight > 0 && scrollTop + clientHeight >= scrollHeight - LOAD_MORE_MARGIN_PX) load();
}
// A session from outside the loaded page is the last row. More rows go in above it and would push it
// out of view, so the scroll that reveals it loads none.
let revealScrolled = false;
sessionsList.addEventListener(
  'scroll',
  () => {
    if (!revealScrolled) loadMoreIfNearEnd();
    revealScrolled = false;
  },
  { passive: true },
);
// At the very end, a wheel turn gives no scroll event.
sessionsList.addEventListener('wheel', (e) => e.deltaY > 0 && loadMoreIfNearEnd(), { passive: true });

// Sessions by id, in the order given, ignoring every sidebar filter — that is what `include` means.
async function fetchSessionsByIds(ids) {
  const rows = await getJson('/api/sessions', [], { query: { limit: 1, include: ids.join(',') } });
  const byId = new Map(rows.map((s) => [s.id, s]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

async function fetchSessionById(id) {
  return (await fetchSessionsByIds([id]))[0] || null;
}

// The id may be outside the list the filters asked for. renderSession bails on a session
// missing from `sessions`, so pull that one row in before opening it; later polls
// keep it, because fetchSessions pins currentSessionId.
async function ensureSessionLoaded(id) {
  const loaded = sessions.find((s) => s.id === id);
  if (loaded) return loaded;
  const session = await fetchSessionById(id);
  if (!session) return null;
  const raced = sessions.find((s) => s.id === id);
  if (raced) return raced;
  sessions.push(session);
  return session;
}

// Matches SESSION_SEARCH_MIN in server.js, which answers [] below it.
const SESSION_SEARCH_MIN = 3;
const SESSION_SEARCH_DEBOUNCE_MS = 100;

// Searches session ids and names in every transcript on the server, so a session outside the
// sidebar filter is found too. `rows` answers the server rows not in `localRows`, and whether
// the search for that query is still out; `onFound()` runs when the current query's rows arrive.
// Only the current query is kept, and a short query drops it, so a later identical query fetches again.
function sessionSearch(onFound) {
  let current = null;
  let found = null;
  let timer = null;
  const run = async (key) => {
    const ids = await getJson('/api/sessions/search', [], { query: { q: key } });
    if (key !== current) return;
    const rows = ids.length ? await fetchSessionsByIds(ids) : [];
    if (key !== current) return;
    found = rows;
    onFound();
  };
  return {
    rows(query, localRows) {
      const key = query.length < SESSION_SEARCH_MIN ? null : query.toLowerCase();
      // Set once per query: the sidebar re-renders on every live update, and resetting the
      // timer each time would starve the search.
      if (key !== current) {
        clearTimeout(timer);
        current = key;
        found = null;
        if (key) timer = setTimeout(() => run(key), SESSION_SEARCH_DEBOUNCE_MS);
      }
      if (!key) return { rows: [], pending: false };
      if (!found) return { rows: [], pending: true };
      const seen = new Set(localRows.map((s) => s.id));
      return { rows: found.filter((s) => !seen.has(s.id)), pending: false };
    },
  };
}

// A lambda, not the function: a hub mod replaces window.renderSessions after this line runs.
const sidebarSearch = sessionSearch(() => renderSessions());

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function handleSearch(query) {
  const wasSearching = !!searchQuery;
  searchQuery = query.toLowerCase().trim();
  if (searchQuery && !wasSearching) loadSearchTasks().catch(() => {});

  // Show/hide clear button
  const clearBtn = document.getElementById('search-clear-btn');
  if (searchQuery) {
    clearBtn.classList.add('visible');
  } else {
    clearBtn.classList.remove('visible');
  }

  updateUrl();
  renderSessions();
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function clearSearch() {
  const searchInput = document.getElementById('search-input');
  searchInput.value = '';
  searchQuery = '';
  document.getElementById('search-clear-btn').classList.remove('visible');
  updateUrl();
  renderSessions();
}

//#endregion

//#region SEARCH
function fuzzyMatch(text, query) {
  if (!query) return true;
  if (!text) return false;

  text = text.toLowerCase();
  query = query.toLowerCase();

  // Prioritize exact substring match
  if (text.includes(query)) return true;

  // Split by common delimiters to search in individual words
  const words = text.split(/[\s\-_/.\\]+/);

  // Check if query matches start of any word
  for (const word of words) {
    if (word.startsWith(query)) return true;
  }

  // Check if any word contains the query
  for (const word of words) {
    if (word.includes(query)) return true;
  }

  return false;
}

function highlightHits(text, hits = []) {
  let html = '';
  let from = 0;
  for (let n = 0; n < hits.length; ) {
    const a = hits[n];
    let b = a + 1;
    while (hits[++n] === b) b++;
    html += `${escapeHtml(text.slice(from, a))}<mark>${escapeHtml(text.slice(a, b))}</mark>`;
    from = b;
  }
  return html + escapeHtml(text.slice(from));
}

//#endregion

//#region SESSION_ACTIVITY
// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function toggleSection(containerId, chevronId) {
  const container = document.getElementById(containerId);
  const chevron = document.getElementById(chevronId);
  const collapsed = container.classList.toggle('collapsed');
  chevron.classList.toggle('rotated', collapsed);
  store.setItem(sectionCollapsedKey(containerId), collapsed);
}

function isWaitingSession(s) {
  if (trustWaiting.has(s.id)) return true;
  const reported = reportedStatus.get(s.id);
  return reported ? reported.state === 'blocked' : !!s.hasWaitingForUser;
}
const REPORT_KIND_LABELS = { permission: 'Permission', question: 'Question', auth: 'Sign-in' };
const reportKindLabel = (r) => REPORT_KIND_LABELS[r.kind] || 'Needs you';
const isFinishState = (state) => state === 'done' || state === 'error';

function reportedBlocked(id) {
  return reportedStatus.get(id)?.state === 'blocked' && !trustWaiting.has(id);
}
// A reported done or error stays on the card until the user opens the session (done until seen).
function reportedFinish(id) {
  const r = reportedStatus.get(id);
  return isFinishState(r?.state) && !r.seen ? r.state : null;
}
function sessionBarClass(s) {
  if (isWaitingSession(s)) return 'permission-pending';
  const finish = reportedFinish(s.id);
  if (finish === 'error') return 'reported-error';
  return s.unread || finish === 'done' ? 'unread' : '';
}
function reportedStatusHtml(s, timeText) {
  const r = reportedStatus.get(s.id);
  if (!r || !cardStatus || trustWaiting.has(s.id)) return '';
  const finish = reportedFinish(s.id);
  const chip = r.state === 'blocked' ? reportKindLabel(r) : finish === 'error' ? 'Error' : null;
  const showMsg = r.msg && (r.state === 'blocked' || r.state === 'working' || finish);
  if (!chip && !showMsg) return '';
  const app = r.app && r.app !== 'claude-code' ? `<span class="report-app">${escapeHtml(r.app)}</span>` : '';
  const msg = showMsg
    ? `<span class="report-msg" title="${escapeHtml(r.msg)}">${escapeHtml(r.msg)}</span>`
    : `<span class="report-msg">${timeText}</span>`;
  return `<span class="session-report report-${escapeHtml(r.state)}">${chip ? `<span class="report-chip">${chip}</span>` : ''}${app}${msg}</span>`;
}
function isActiveSession(s) {
  if (isWaitingSession(s)) return false;
  const reported = reportedStatus.get(s.id);
  if (reported) return reported.state === 'working';
  return s.hasRecentLog || s.hasRunningAgents;
}
function sessionState(s) {
  return isWaitingSession(s) ? 'waiting' : isActiveSession(s) ? 'working' : 'idle';
}
// hasRecentLog carries the server's registry-idle correction: an open-but-idle
// terminal keeps touching its JSONL, so mtime alone is not proof of activity.
function isSessionLive(s) {
  const reported = reportedStatus.get(s.id);
  if (reported && reported.state !== 'working') return false;
  return !!s.hasRecentLog && Date.now() - Date.parse(s.modifiedAt) <= LIVE_INDICATOR_MS;
}
function isJustFinished(s) {
  return (
    !isWaitingSession(s) &&
    !isActiveSession(s) &&
    !!s.hasRecentActivity &&
    Date.now() - Date.parse(s.modifiedAt) < JUST_NOW_MS
  );
}

// The JUST_NOW_MS mark is a client-side boundary; no server update arrives when a session crosses it.
let justFinishedTimer = null;
function scheduleJustFinishedExpiry() {
  clearTimeout(justFinishedTimer);
  let next = Infinity;
  for (const s of sessions) {
    if (isJustFinished(s)) next = Math.min(next, Date.parse(s.modifiedAt) + JUST_NOW_MS - Date.now());
  }
  if (next === Infinity) return;
  justFinishedTimer = setTimeout(() => {
    if (!skipOffScreen()) renderSessionViews();
  }, next + 50);
}

function renderSessionViews() {
  renderSessions();
  if (isSessionPickerOpen()) renderSessionPicker();
}

// The Active list's rule; the server's `active` field has the same one.
const inActiveList = (s) =>
  runningTerminals.has(s.id) || !!(s.hasMessages && (s.hasActiveAgents || s.hasWaitingForUser || s.hasRecentActivity));

// The unread or error line on the card, in the Inbox's scope: an old session that was never opened does not count.
const isUnreadSession = (s) => !isWaitingSession(s) && !!sessionBarClass(s) && (inActiveList(s) || isAnyPinned(s.id));

const ACTIVITY_PREDICATES = {
  waiting: isWaitingSession,
  unread: isUnreadSession,
  active: isActiveSession,
  terminal: (s) => runningTerminals.has(s.id),
};

let lastChipHtml = '';

function renderActivityChip() {
  const container = document.getElementById('activity-chips');
  if (!container) return;

  const counts = { waiting: 0, unread: 0, active: 0, terminal: 0 };
  for (const s of sessions) {
    if (dismissedSessionIds.has(s.id)) continue;
    for (const kind in counts) if (ACTIVITY_PREDICATES[kind](s)) counts[kind]++;
  }
  const { waiting, unread, active, terminal: terminals } = counts;
  const showTerminals = terminalAvailable();
  const maxTerminals = appConfig.terminal?.maxSessions;
  const nearCap = showTerminals && runningTerminals.size >= maxTerminals * 0.8;

  const chips = [
    {
      kind: 'waiting',
      count: waiting,
      label: `${waiting}`,
      word: ' waiting',
      title: `${waiting} session${waiting === 1 ? '' : 's'} waiting for input`,
    },
    {
      kind: 'active',
      count: active,
      label: `${active}`,
      word: ' active',
      title: `${active} session${active === 1 ? '' : 's'} with running work or recent activity`,
    },
  ];
  if (unread || activityFilter.has('unread')) {
    chips.splice(1, 0, {
      kind: 'unread',
      count: unread,
      label: `${unread}`,
      word: ' unread',
      title: `${unread} session${unread === 1 ? '' : 's'} finished, not read yet`,
      icon: ICON_CHECKMARK,
    });
  }
  if (showTerminals) {
    chips.push({
      kind: 'terminal',
      count: terminals,
      label: nearCap ? `${runningTerminals.size}/${maxTerminals}` : `${terminals}`,
      title: nearCap
        ? `${runningTerminals.size} of ${maxTerminals} terminals open; end some to start more`
        : `${terminals} session${terminals === 1 ? '' : 's'} running in a terminal here`,
      icon: ICON_TERMINAL,
      warn: nearCap,
    });
  }

  const html = chips
    .map((c) => {
      const isOn = activityFilter.has(c.kind);
      const classes = [
        'activity-chip',
        `activity-${c.kind}`,
        c.count === 0 && !c.warn ? 'activity-zero' : '',
        c.warn ? 'activity-warn' : '',
        isOn ? 'activity-filter-on' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const hint = isOn ? ' — click to clear filter' : ` — click to filter to ${c.kind}`;
      return `
        <button type="button"
          class="${classes}"
          onclick="setActivityFilter('${escAttrJs(c.kind)}')"
          aria-pressed="${isOn ? 'true' : 'false'}"
          title="${escapeHtml(c.title + hint)}">
          ${c.icon ? `<span class="activity-icon">${c.icon}</span>` : '<span class="activity-dot"></span>'}
          <span class="activity-label">${escapeHtml(c.label)}<span class="activity-word">${escapeHtml(c.word ?? '')}</span></span>
        </button>
      `;
    })
    .join('');
  if (html !== lastChipHtml) {
    lastChipHtml = html;
    container.innerHTML = html;
  }
  return counts;
}

function toggleActivityKind(kind) {
  if (activityFilter.has(kind)) activityFilter.delete(kind);
  else activityFilter.add(kind);
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function setActivityFilter(kind) {
  openSidebarPeek();
  if (kind === 'active') {
    // waiting is a sub-state of active — couple them so one click covers all running sessions
    toggleActivityKind('active');
    toggleActivityKind('waiting');
    // Expand sections that have active sessions so they're visible on click
    if (activityFilter.has('active')) expandActiveGroups();
  } else {
    toggleActivityKind(kind);
    if (kind === 'unread' && activityFilter.has(kind)) {
      for (const s of sessions) if (isUnreadSession(s)) uncollapseFor(s);
      persistCollapsedGroups();
    }
  }
  store.writeJson(ACTIVITY_FILTER_KEY, [...activityFilter]);
  // active/waiting only make sense with the active session filter on
  const targetFilter = activityFilter.size > 0 ? 'active' : sessionFilter;
  if (targetFilter !== sessionFilter) {
    sessionFilter = targetFilter;
    const dropdown = document.getElementById('session-filter');
    if (dropdown) dropdown.value = targetFilter;
    updateUrl();
  }
  renderSessions();
  renderActivityChip();
}

let lastCurrentTasksHash = '';
let taskFetchSeq = 0;
let switchSeq = 0;
const taskRetry = { timer: null, delay: 0 };

// The board refetches only on an SSE update that names the open session, so a failed refresh
// must retry by itself: when the session's tasks stop changing, no later event repairs it.
function retryTaskFetch(sessionId) {
  clearTimeout(taskRetry.timer);
  taskRetry.delay = Math.min((taskRetry.delay || 1000) * 2, 30000);
  taskRetry.timer = setTimeout(() => {
    if (sessionId === currentSessionId && viewMode === 'session') return fetchTasks(sessionId);
  }, taskRetry.delay);
}

async function fetchTasks(sessionId) {
  const refresh = viewMode === 'session' && sessionId === currentSessionId;
  const seq = ++taskFetchSeq;
  const logSeq = refresh ? switchSeq : ++switchSeq;
  let msgPage = null;
  if (!refresh) {
    if (!agentLogMode) msgPage = fetchSessionMessagesPage(sessionId).catch(() => null);
    if (messagePanelOpen) scheduleLogLoading(logSeq);
  } else if (logLoading) {
    endLogLoading();
    if (messagePanelOpen && !agentLogMode) renderMessages(currentMessages);
  }
  // The PTY already runs, so the attach need not wait for the session fetch and the render after it.
  if (!refresh && termState.sessionId !== sessionId && runningTerminals.has(sessionId) && wantsTerminalFor(sessionId))
    openTerminal(sessionId, terminalOpenMode(sessionId));
  viewMode = 'session';
  let newTasks;
  try {
    const res = await api(apiPath`/api/sessions/${sessionId}`);
    if (!res.ok) throw new Error(`Failed to fetch tasks: ${res.status}`);
    newTasks = await res.json();
  } catch (error) {
    console.error('Failed to fetch tasks:', error);
    if (seq !== taskFetchSeq) return;
    if (sessionId === currentSessionId) return retryTaskFetch(sessionId);
    currentTasks = [];
    currentSessionId = sessionId;
    lastCurrentTasksHash = '';
    updateUrl();
    renderSession();
    if (!agentLogMode) {
      resetMessageScrollState();
      fetchMessages(sessionId, msgPage);
    }
    return;
  }
  if (seq !== taskFetchSeq) return;
  clearTimeout(taskRetry.timer);
  taskRetry.delay = 0;

  const hash = JSON.stringify(newTasks);
  if (sessionId === currentSessionId && hash === lastCurrentTasksHash) return;
  lastCurrentTasksHash = hash;

  currentTasks = newTasks;
  if (agentLogMode && sessionId !== currentSessionId) exitAgentLogMode();
  if (sessionId !== currentSessionId && document.getElementById('scratchpad-modal').classList.contains('visible'))
    closeScratchpad();
  if (sessionId !== currentSessionId && detailPanel.classList.contains('visible')) closeDetailPanel();
  if (revealedPlanSessionId && sessionId !== revealedPlanSessionId) {
    revealedPlanSessionId = null;
  }
  if (revealedStorageSessionId && sessionId !== revealedStorageSessionId) {
    revealedStorageSessionId = null;
  }
  if (currentSessionId && currentSessionId !== sessionId) deferredPinPlacement.delete(currentSessionId);
  pushSwapHistory(sessionId);
  const switched = sessionId !== currentSessionId;
  if (switched) leaveZenScopeFor(sessionId);
  currentSessionId = sessionId;
  markOpenSessionRead();
  // A task change in the open session must not reset the messages, the agents or the owner
  // filter: that reset rebuilds the panels and reads as a reload after each card move.
  if (!refresh) {
    currentPins = loadPins(sessionId);
    ownerFilter = '';
    resetMessageScrollState();
    for (const k of Object.keys(ownerColorCache)) delete ownerColorCache[k];
    for (const k of Object.keys(teamColorMap)) delete teamColorMap[k];
    sessionJustSelected = true;
    resetAgentState();
    if (messagePanelOpen && !agentLogMode) {
      if (logLoading?.seq !== logSeq) scheduleLogLoading(logSeq);
      showLogLoading(logSeq);
    }
  }
  updateUrl();
  renderSession();
  renderSessions();
  fetchAgents(sessionId);
  if (!agentLogMode) fetchMessages(sessionId, msgPage);
}
//#endregion

//#region TIMINGS
const WAITING_TTL_MS = 30 * 60 * 1000;
const AGENT_LOG_MAX = 8;
const AGENT_LOG_PAGE = 24;
let agentLogLimit = AGENT_LOG_PAGE;
const ZEN_AGENTS_MAX = 5;
const LIVE_INDICATOR_MS = 10 * 1000;
const JUST_NOW_MS = 60 * 1000;
const BACKGROUND_KEEP_MS = 5 * 60 * 1000;
//#endregion

//#region AGENT_FETCHING
function resetAgentState() {
  currentAgents = [];
  currentBackground = [];
  currentWaiting = null;
  lastAgentsHash = '';
  lastWaitingHash = '';
  renderAgentFooter();
}

async function fetchAgents(sessionId) {
  try {
    const res = await api(apiPath`/api/sessions/${sessionId}/agents`);
    if (!res.ok) {
      resetAgentState();
      return;
    }
    const data = await res.json();
    const agents = Array.isArray(data) ? data : data.agents || [];
    currentWaiting = data.waitingForUser || null;
    const hash = JSON.stringify(data);
    if (hash === lastAgentsHash) return;
    lastAgentsHash = hash;
    currentAgents = agents;
    currentBackground = data.background || [];
    updateTeamColors(agents, data.teamColors);
    for (const k of Object.keys(ownerColorCache)) delete ownerColorCache[k];
    renderAgentFooter();
    if (currentSessionId === sessionId) renderKanban();
    const waitHash = JSON.stringify(currentWaiting);
    if (waitHash !== lastWaitingHash) {
      lastWaitingHash = waitHash;
      if (messagePanelOpen && currentMessages.length) renderMessages(currentMessages);
      maybeFollowLatest();
      maybeAutoOpenWaiting();
    }
  } catch (e) {
    console.error('[fetchAgents]', e);
  }
}

//#endregion

//#region MESSAGE_PANEL
function toggleMessagePanel() {
  const panel = document.getElementById('message-panel');
  messagePanelOpen = !messagePanelOpen;
  termState.panelHidden = false;
  store.setItem(MESSAGE_PANEL_OPEN_KEY, messagePanelOpen);
  panel.classList.toggle('visible', messagePanelOpen);
  document.getElementById('message-toggle')?.classList.toggle('active', messagePanelOpen);
  if (messagePanelOpen) yieldRailPanel();
  if (messagePanelOpen && currentSessionId) {
    if (currentMessages.length || lastMessagesHash) renderMessages(currentMessages);
    fetchMessages(currentSessionId);
  }
  updateUrl();
}

function applyMessagePanelFull(on) {
  document.getElementById('message-panel').classList.toggle('full-width', on);
  const btn = document.getElementById('message-panel-full-btn');
  btn.classList.toggle('active', on);
  btn.setAttribute('aria-pressed', String(on));
  const label = on ? 'Restore width' : 'Expand to full width';
  btn.title = label;
  btn.setAttribute('aria-label', label);
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML onclick
function toggleMessagePanelFull() {
  const on = !document.getElementById('message-panel').classList.contains('full-width');
  store.setItem(MESSAGE_PANEL_FULL_KEY, on);
  applyMessagePanelFull(on);
}

function initMessagePanelFull() {
  const panel = document.getElementById('message-panel');
  const sidebar = document.querySelector('.sidebar');
  if (sidebar) {
    const sync = ([e]) => {
      if (!sidebar.classList.contains('peek'))
        panel.style.setProperty('--sidebar-w', `${e.borderBoxSize[0].inlineSize}px`);
    };
    new ResizeObserver(sync).observe(sidebar);
  }
  applyMessagePanelFull(store.getItem(MESSAGE_PANEL_FULL_KEY) === 'true');
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML onclick
async function openSessionWithBookmarks(sessionId) {
  if (!messagePanelOpen) {
    const panel = document.getElementById('message-panel');
    messagePanelOpen = true;
    store.setItem(MESSAGE_PANEL_OPEN_KEY, 'true');
    panel.classList.add('visible');
    document.getElementById('message-toggle')?.classList.add('active');
    yieldRailPanel();
  }
  await fetchTasks(sessionId);
  if (currentMessages.length) renderMessages(currentMessages);
  fetchMessages(sessionId);
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
async function viewAgentLog(agentId) {
  if (!currentSessionId) return;
  let agent = findAgentById(agentId);
  if (!agent) {
    await fetchAgents(currentSessionId);
    agent = findAgentById(agentId) || { agentId, type: 'Agent' };
  }
  const resolvedId = agent.agentId;
  const shortId = resolvedId.length > 8 ? resolvedId.slice(0, 8) : resolvedId;
  agentLogMode = { agentId: resolvedId, sessionId: currentSessionId, agentType: agent.type || 'unknown' };
  resetMessageScrollState();
  closeAgentModal();
  if (!messagePanelOpen) toggleMessagePanel();
  const header = document.querySelector('.message-panel-header h3');
  if (header) {
    const fullModel = agentModel(agent);
    const model = shortModelName(fullModel);
    const modelHtml = model
      ? `<span class="agent-log-model" title="${escapeHtml(fullModel)}">${escapeHtml(model)}</span> <span class="agent-ident-sep">·</span> `
      : '';
    header.innerHTML = `<span class="agent-log-title"><button class="agent-log-back" onclick="exitAgentLogMode()" title="Back to session log">&larr;</button> ${modelHtml}${escapeHtml(agent.type || 'unknown')} <code class="agent-log-id">(${escapeHtml(shortId)})</code></span>`;
  }
  fetchAgentMessages();
  if (agentLogSSE) {
    agentLogSSE.close();
    agentLogSSE = null;
  }
  agentLogSSE = new EventSource(apiPath`/api/sessions/${agentLogMode.sessionId}/agents/${resolvedId}/messages/stream`);
  agentLogSSE.addEventListener('agent-log-update', (e) => {
    if (!agentLogMode || agentLogMode.agentId !== resolvedId) return;
    try {
      const data = JSON.parse(e.data);
      showAgentMessages(data.messages);
    } catch (_) {}
  });
  agentLogSSE.onerror = () => {};
}

function exitAgentLogMode() {
  agentLogMode = null;
  if (agentLogSSE) {
    agentLogSSE.close();
    agentLogSSE = null;
  }
  const header = document.querySelector('.message-panel-header h3');
  if (header) header.textContent = 'Session Log';
  resetMessageScrollState();
  if (currentSessionId) fetchMessages(currentSessionId);
}

function showAgentMessages(messages) {
  setToolResultSource(messages, agentLogMode);
  setCurrentMessages(messages);
  if (messagePanelOpen) renderMessages(messages);
  maybeFollowLatest();
}

async function fetchAgentMessages() {
  if (!agentLogMode) return;
  const { sessionId, agentId } = agentLogMode;
  try {
    const data = await getJson(apiPath`/api/sessions/${sessionId}/agents/${agentId}/messages`, null, {
      query: { limit: 100 },
    });
    if (!data || !agentLogMode || agentLogMode.agentId !== agentId) return;
    showAgentMessages(data.messages);
  } catch (e) {
    console.error('[fetchAgentMessages]', e);
  }
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function openLiveLatestMessage() {
  if (currentMessages.length) {
    msgDetailFollowLatest = true;
    showMsgDetail(currentMessages.length - 1);
  }
}

const MSG_PAGE_LIMIT = 15;

async function fetchSessionMessagesPage(sessionId, { before, limit = MSG_PAGE_LIMIT } = {}) {
  const res = await api(apiPath`/api/sessions/${sessionId}/messages`, { query: { limit, before: before || null } });
  if (!res.ok) return null;
  const page = await res.json();
  setToolResultSource(page.messages, { sessionId });
  return page;
}

// The full text of a cut result is in the transcript the message came from, which can be a subagent's.
function setToolResultSource(messages, { sessionId, agentId }) {
  for (const m of messages) if (m.toolResultTruncated) m.toolResultSource = { sessionId, agentId };
}

const LOG_LOADING_DELAY_MS = 150;
let logLoading = null;

function scheduleLogLoading(seq) {
  clearTimeout(logLoading?.timer);
  logLoading = { seq, startedAt: performance.now(), shown: false };
  logLoading.timer = setTimeout(() => showLogLoading(seq), LOG_LOADING_DELAY_MS);
}

// Called again when the new session's header lands, so the old log never sits under it;
// the delay keeps a fast switch from flashing the skeleton.
function showLogLoading(seq) {
  if (!logLoading || logLoading.seq !== seq || logLoading.shown) return;
  logLoading.shown = true;
  const delay = Math.max(0, Math.round(LOG_LOADING_DELAY_MS - (performance.now() - logLoading.startedAt)));
  const rows = '<div class="msg-log-loading-row"><span></span><span></span></div>'.repeat(4);
  document.getElementById('message-panel-pinned').innerHTML = '';
  document.getElementById('message-panel-content').innerHTML =
    `<div class="msg-log-loading" style="--log-loading-delay:${delay}ms" role="status" aria-live="polite">${rows}<div class="msg-log-loading-label">Loading session log…</div></div>`;
}

function endLogLoading() {
  if (!logLoading) return;
  clearTimeout(logLoading.timer);
  logLoading = null;
}

async function fetchMessages(sessionId, page) {
  const seq = switchSeq;
  try {
    const data = await (page || fetchSessionMessagesPage(sessionId));
    if (seq !== switchSeq || sessionId !== currentSessionId) return;
    if (!data) {
      if (logLoading?.seq === seq && messagePanelOpen && !agentLogMode) {
        endLogLoading();
        document.getElementById('message-panel-content').innerHTML =
          '<div class="msg-empty">Could not load the session log</div>';
      }
      return;
    }
    let agentEnriched = false;
    for (const m of data.messages) {
      if (m.agentId && m.agentPrompt) {
        const agent = currentAgents.find((a) => a.agentId === m.agentId);
        if (agent && !agent.prompt) {
          agent.prompt = m.agentPrompt;
          agentEnriched = true;
        }
      }
    }
    if (agentEnriched) renderAgentFooter();
    if (agentLogMode) return;

    if (!msgUserScrolledUp) {
      const hash = JSON.stringify(data.messages);
      if (hash === lastMessagesHash) return;
      lastMessagesHash = hash;
      msgHasMore = data.hasMore !== false;
      setCurrentMessages(data.messages);
      if (messagePanelOpen) renderMessages(data.messages);
    } else {
      if (data.messages.length && currentMessages.length) {
        const lastKnown = currentMessages[currentMessages.length - 1].timestamp;
        const newMsgs = data.messages.filter((m) => m.timestamp > lastKnown);
        if (newMsgs.length) {
          const merged = [...currentMessages, ...newMsgs];
          if (merged.length > MSG_MAX_LOADED) msgHasMore = true;
          setCurrentMessages(merged.slice(-MSG_MAX_LOADED));
          if (messagePanelOpen) renderMessages(currentMessages);
        }
      }
    }

    maybeFollowLatest();
  } catch (e) {
    console.error('[fetchMessages]', e);
  }
}

async function loadOlderMessages() {
  if (agentLogMode || msgLoadingMore || !msgHasMore || !currentMessages.length) return;
  msgLoadingMore = true;
  const container = document.getElementById('message-panel-content');
  const loader = document.createElement('div');
  loader.className = 'msg-loading-more';
  loader.textContent = 'Loading...';
  container.prepend(loader);
  try {
    const data = await fetchSessionMessagesPage(currentSessionId, { before: currentMessages[0].timestamp });
    if (!data) return;
    msgHasMore = data.hasMore && data.messages.length > 0;
    if (data.messages.length) {
      loader.remove();
      const prevHeight = container.scrollHeight;
      setCurrentMessages([...data.messages, ...currentMessages].slice(0, MSG_MAX_LOADED));
      renderMessages(currentMessages);
      container.scrollTop = container.scrollHeight - prevHeight;
    }
  } catch (e) {
    console.error('[loadOlderMessages]', e);
  } finally {
    if (loader.parentNode) loader.remove();
    requestAnimationFrame(() => {
      msgLoadingMore = false;
      // Chain auto-load if content still doesn't overflow
      if (msgHasMore && currentMessages.length < MSG_MAX_LOADED && container.scrollHeight <= container.clientHeight) {
        loadOlderMessages();
      }
    });
  }
}

function parseCommandMessage(text) {
  const nameMatch = text.match(/<command-name>([^<]+)<\/command-name>/);
  if (nameMatch) return nameMatch[1].trim();
  const msgMatch = text.match(/<command-message>([^<]+)<\/command-message>/);
  if (msgMatch) return `/${msgMatch[1].trim()}`;
  return null;
}

function parseCommandArgs(text) {
  const m = (text || '').match(/<command-args>([^<]*)<\/command-args>/);
  return m?.[1].trim() || '';
}

function cleanMessageText(text) {
  const cmd = parseCommandMessage(text);
  if (cmd) return cmd;
  return stripAnsi(text)
    .replace(/<[^>]+>/g, '')
    .replace(/\*\*/g, '')
    .replace(/^#+\s*/gm, '')
    .replace(/\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// A GFM table delimiter row (|---|:--:|): only pipes/dashes/colons/spaces, with
// at least one dash. Pairs with a preceding line that has cells to mark a table.
function isTableDelimiter(line) {
  const l = (line || '').trim();
  return l.includes('-') && /^\|?[ :|-]+\|?$/.test(l);
}

// Cut a string to at most `max` chars at a word boundary (no mid-word chops).
function truncateAtWord(s, max) {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd();
}

// Build a markdown preview for an assistant message: render real markdown but
// truncate on clean structural boundaries so the feed stays compact and the
// output is always valid markdown (never cut mid code-fence or mid table-row).
// Prose is bounded by a line count AND a char budget (long single paragraphs are
// cut at a word boundary). Returns { md, remainder } where remainder is a short
// label describing what was cut (e.g. "+12 lines"), or '' when nothing was cut.
function buildAssistantPreview(text) {
  const lines = stripAnsi(text || '')
    .replace(/\r/g, '')
    .split('\n');
  const MAX_LINES = 5; // non-blank content lines kept before truncating
  const MAX_CHARS = 280; // total prose/code/table chars kept
  const MAX_ROWS = 3; // table body rows
  const MAX_CODE_LINES = 8; // lines kept inside a fenced code block
  const countRest = (idx) => {
    let c = 0;
    for (let j = idx; j < lines.length; j++) if (lines[j].trim()) c++;
    return c;
  };
  const pluralize = (n, word) => `+${n} ${word}${n > 1 ? 's' : ''}`;
  const out = [];
  let remainder = '';
  let content = 0;
  let chars = 0;
  let i = 0;

  for (; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (content >= MAX_LINES || chars >= MAX_CHARS) {
      const rest = countRest(i);
      if (rest) remainder = pluralize(rest, 'line');
      break;
    }

    // Fenced code block — copy verbatim (capped), never break the fence open.
    const fence = trimmed.match(/^(```|~~~)/);
    if (fence) {
      const marker = fence[1];
      out.push(line);
      let codeLines = 0;
      let dropped = 0;
      // Advance to the real closing fence, keeping at most MAX_CODE_LINES lines,
      // so leftover code isn't re-parsed as top-level markdown after the cap.
      for (i++; i < lines.length && !lines[i].trim().startsWith(marker); i++) {
        if (codeLines < MAX_CODE_LINES) {
          out.push(lines[i]);
          codeLines++;
          chars += lines[i].length;
        } else {
          dropped++;
        }
      }
      out.push(marker); // close the fence (covers capped / unterminated blocks)
      content++;
      if (dropped) {
        // Stop at the truncated code block rather than resuming after the gap.
        remainder = pluralize(dropped, 'code line');
        break;
      }
      continue;
    }

    // Table — keep header + separator + up to MAX_ROWS body rows.
    if (line.includes('|') && isTableDelimiter(lines[i + 1])) {
      out.push(line, lines[i + 1]);
      content++;
      chars += line.length;
      i++;
      let rows = 0;
      let droppedRows = 0;
      while (lines[i + 1]?.includes('|')) {
        if (rows >= MAX_ROWS) {
          // Skip remaining rows so they aren't re-rendered as prose lines.
          droppedRows++;
          i++;
          continue;
        }
        out.push(lines[++i]);
        rows++;
      }
      if (droppedRows) {
        // Stop at the truncated table — don't resume with later content across
        // the gap; the "+N rows" chip signals the table continues.
        remainder = pluralize(droppedRows, 'row');
        break;
      }
      continue;
    }

    // Prose / list / heading — bound by the remaining char budget, cutting a
    // long line at a word boundary rather than rendering a giant paragraph.
    const remaining = MAX_CHARS - chars;
    if (trimmed && line.length > remaining) {
      out.push(truncateAtWord(line, remaining));
      // Mid-line word cut — line counts would be misleading; count only the
      // additional full lines that follow, else just signal "more".
      const rest = countRest(i + 1);
      remainder = rest ? pluralize(rest, 'line') : 'more';
      break;
    }
    out.push(line);
    chars += line.length;
    if (trimmed) content++;
  }

  return { md: out.join('\n').trim(), remainder };
}

// Set for the duration of a read-only renderMessageList call: the pin, agent-link and
// agent-log controls act on the live panel's state, so a display-only list omits them.
let msgRenderReadOnly = false;

function renderMsgPinBtn(m, i) {
  if (msgRenderReadOnly) return '';
  const pinned = isPinned(m);
  return `<button class="msg-pin-btn${pinned ? ' pinned' : ''}" onclick="event.stopPropagation();togglePin(${i})" title="${pinned ? 'Unpin' : 'Pin'} message">${PIN_SVG}</button>`;
}

function renderPinnedSection() {
  if (!currentPins.length) return '';
  const chevron =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="12" height="12"><path d="M6 9l6 6 6-6"/></svg>';
  const items = currentPins
    .map((p, pi) => {
      const click = `onclick="showPinnedMsgDetail(${pi})" style="cursor:pointer"`;
      const unpin = `<button class="pinned-item-unpin" onclick="event.stopPropagation();unpinById(${pi})" title="Unpin">${PIN_SVG}</button>`;
      if (p.type === 'user') {
        const text = escapeHtml(cleanMessageText(p.text || ''));
        return `<div class="msg-item msg-user" ${click}>
            ${MSG_ICON_USER}
            <div class="msg-body"><div class="msg-text">${text}</div><div class="msg-time">${formatDate(p.timestamp)}</div></div>${unpin}
          </div>`;
      } else if (p.type === 'assistant') {
        return `<div class="msg-item msg-assistant" ${click}>
            ${MSG_ICON_ASSISTANT}
            <div class="msg-body"><div class="msg-text">${escapeHtml(cleanMessageText(p.text || ''))}</div><div class="msg-time">${formatDate(p.timestamp)}</div></div>${unpin}
          </div>`;
      } else if (p.type === 'tool_use') {
        const toolDetail = getToolDetail(p.tool, p.params, p.detail);
        const pinnedAgentLogBtn = resolveAgentLogBtn(p);
        return `<div class="msg-item msg-tool" ${click}>
            ${getToolIcon(p.tool)}
            <div class="msg-body"><div class="msg-text">${escapeHtml(p.tool || '')}${toolDetail}</div><div class="msg-time">${formatDate(p.timestamp)}</div></div>${pinnedAgentLogBtn}${unpin}
          </div>`;
      } else if (p.type === 'agent') {
        const agentLogBtn = agentLogButton(p.agentId);
        const msgTrunc = p.lastMessage
          ? escapeHtml(
              stripAnsi(stripTeammateWrapper(p.lastMessage.trim()))
                .replace(/[\r\n]+/g, ' ')
                .slice(0, 60),
            )
          : '';
        const agentDetail = msgTrunc ? ` <span style="color:var(--text-muted)">${msgTrunc}</span>` : '';
        return `<div class="msg-item msg-tool" ${click}>
            ${MSG_ICON_TOOL}
            <div class="msg-body"><div class="msg-text">${escapeHtml(p.agentType || 'Agent')}${agentDetail}</div><div class="msg-time">${formatDate(p.timestamp)}</div></div>${agentLogBtn}${unpin}
          </div>`;
      }
      return '';
    })
    .join('');
  const label = `Pinned (${currentPins.length})`;
  const hasItems = currentPins.length > 0;
  return `<div class="pinned-section">
        <div class="pinned-header${pinnedCollapsed ? ' collapsed' : ''}${hasItems ? '' : ' empty'}" ${hasItems ? 'onclick="togglePinnedCollapse()"' : ''}>
          <span>${label}</span>${hasItems ? chevron : ''}
        </div>
        ${hasItems ? `<div class="pinned-items${pinnedCollapsed ? ' collapsed' : ''}">${items}</div>` : ''}
      </div>`;
}

function resolveAgentLogBtn(m) {
  if (msgRenderReadOnly) return '';
  if (m.tool === 'Agent' && m.agentId) return agentLogButton(m.agentId);
  if (m.tool === 'SendMessage' && m.params?.to) {
    const recipient = currentAgents.find((a) => (a.type || a.name) === m.params.to);
    if (recipient) return agentLogButton(recipient.agentId);
  }
  return '';
}

function toolGroupKey(m) {
  return m.type === 'tool_use' ? `${m.tool}\0${m.detail || ''}` : null;
}

function renderToolItem(m, i, compact) {
  const toolDetail = getToolDetail(m.tool, m.params, m.detail);
  // m.agentId is resolved server-side even while the agent is still running (correlated
  // from the live agent-activity files), so the ⇗ link, agent-log button, and modal
  // click all light up DURING the run, identical to post-completion.
  const agentLink =
    m.tool === 'Agent' && m.agentId && !msgRenderReadOnly
      ? ` <span class="msg-agent-link" title="View agent" onclick="event.stopPropagation();showAgentModal('${escAttrJs(m.agentId)}')">⇗</span>`
      : '';
  // Usage chip (tokens · tools · duration) on completed Agent rows — same stats a
  // background agent shows, sourced here from the foreground toolUseResult.
  const agentUsage =
    m.tool === 'Agent' && m.agentUsage ? `<span class="msg-agent-usage">${escapeHtml(m.agentUsage)}</span>` : '';
  const agentLogBtn = resolveAgentLogBtn(m);
  const recipientColor = m.tool === 'SendMessage' && m.params?.to ? resolveNamedColor(teamColorMap[m.params.to]) : null;
  const borderStyle = recipientColor ? `border-left:3px solid ${recipientColor.color};` : '';
  const compactClass = compact ? ' msg-tool-grouped' : '';
  const combinedStyle = `style="${borderStyle}cursor:pointer"`;
  const itemClickAttr =
    m.tool === 'Agent' && m.agentId
      ? `onclick="showAgentModal('${escapeHtml(m.agentId)}')" ${combinedStyle}`
      : `onclick="msgDetailFollowLatest=false;showMsgDetail(${i})" ${combinedStyle}`;
  const pinBtn = renderMsgPinBtn(m, i);
  return `<div class="msg-item msg-tool${compactClass}" data-msg-idx="${i}" ${itemClickAttr}>
      ${getToolIcon(m.tool)}
      <div class="msg-body"><div class="msg-text">${escapeHtml(m.tool)}${toolDetail}${agentLink}${agentUsage}</div><div class="msg-time">${formatDate(m.timestamp)}</div></div>${agentLogBtn}${pinBtn}
    </div>`;
}

function renderMessageList(messages, { readOnly = false } = {}) {
  msgRenderReadOnly = readOnly;
  try {
    return renderMessageListBody(messages);
  } finally {
    msgRenderReadOnly = false;
  }
}

function renderMessageListBody(messages) {
  const parts = [];
  let i = 0;
  while (i < messages.length) {
    const m = messages[i];

    if (m.type === 'tool_use') {
      const key = toolGroupKey(m);
      let runEnd = i + 1;
      while (runEnd < messages.length && toolGroupKey(messages[runEnd]) === key) runEnd++;
      const count = runEnd - i;

      if (count >= 2) {
        const first = messages[i];
        const last = messages[runEnd - 1];
        const toolDetail = getToolDetail(first.tool, first.params, first.detail);
        const gid = `tool-group-${i}`;
        const timeRange = `${formatDate(first.timestamp)} – ${formatDate(last.timestamp)}`;
        const grpAgentLogBtn = resolveAgentLogBtn(first);
        const grpPinBtn = renderMsgPinBtn(first, i);
        parts.push(`<div class="msg-tool-group">
            <div class="msg-item msg-tool msg-tool-group-header" onclick="toggleToolGroup('${gid}')" style="cursor:pointer">
              ${getToolIcon(first.tool)}
              <div class="msg-body"><div class="msg-text">${escapeHtml(first.tool)}${toolDetail}<span class="tool-count-badge">×${count}</span></div><div class="msg-time">${timeRange}</div></div>${grpAgentLogBtn}${grpPinBtn}
            </div>
            <div class="msg-tool-group-items" id="${gid}">${Array.from({ length: count }, (_, j) => renderToolItem(messages[i + j], i + j, true)).join('')}</div>
          </div>`);
        i = runEnd;
        continue;
      }

      parts.push(renderToolItem(m, i, false));
      i++;
      continue;
    }

    // Background task-notifications: the harness writes each one twice (an enqueue
    // record + the delivered type:'user' record, same taskId). Collapse a run of
    // same-taskId notifications into one ×N group (like tool groups), prefixed with
    // the agent type joined from the loaded agents list.
    if (m.taskNotification) {
      let runEnd = i + 1;
      while (runEnd < messages.length && messages[runEnd].taskNotification && messages[runEnd].taskId === m.taskId)
        runEnd++;
      const count = runEnd - i;
      const agentType = m.taskId ? currentAgents.find((a) => a.agentId === m.taskId)?.type : null;
      const typePrefix = agentType ? `${escapeHtml(agentType)} · ` : '';
      const labelHtml = `${typePrefix}<code>${escapeHtml(m.systemLabel || 'Background task')}</code>`;
      // Shared header row for both the single notification and the ×N group header.
      const headerRow = (extraClass, onclick, badge, queuedTag) =>
        `<div class="msg-item msg-system${extraClass}" ${onclick} style="cursor:pointer">
            ${ICON_AGENT}
            <div class="msg-body"><div class="msg-text">${labelHtml}${badge}</div><div class="msg-time">${formatDate(m.timestamp)}${queuedTag}</div></div>${renderMsgPinBtn(m, i)}
          </div>`;

      if (count >= 2) {
        const gid = `task-group-${i}`;
        const items = Array.from({ length: count }, (_, j) => {
          const r = messages[i + j];
          const idx = i + j;
          return `<div class="msg-item msg-system msg-tool-grouped" data-msg-idx="${idx}" onclick="msgDetailFollowLatest=false;showMsgDetail(${idx})" style="cursor:pointer">
              ${ICON_AGENT}
              <div class="msg-body"><div class="msg-text">${r.queued ? 'queued' : 'delivered'}</div><div class="msg-time">${formatDate(r.timestamp)}</div></div>
            </div>`;
        }).join('');
        parts.push(`<div class="msg-tool-group">
            ${headerRow(' msg-tool-group-header', `onclick="toggleToolGroup('${gid}')"`, `<span class="tool-count-badge">×${count}</span>`, '')}
            <div class="msg-tool-group-items" id="${gid}">${items}</div>
          </div>`);
        i = runEnd;
        continue;
      }

      // Not collapsed (the enqueue/delivered pair wasn't consecutive): tag the queued
      // record with the same golden marker used for other queued messages.
      const queuedTag = m.queued ? '<span class="msg-queued-tag">queued</span>' : '';
      parts.push(
        headerRow('', `data-msg-idx="${i}" onclick="msgDetailFollowLatest=false;showMsgDetail(${i})"`, '', queuedTag),
      );
      i++;
      continue;
    }

    const clickable = `data-msg-idx="${i}" onclick="msgDetailFollowLatest=false;showMsgDetail(${i})" style="cursor:pointer"`;
    const pinBtn = renderMsgPinBtn(m, i);

    if (m.type === 'user') {
      if (m.systemLabel) {
        // A message another agent sent into this session (subagent hand-back, peer
        // session) is agent output: the agent icon, a sender label, and a markdown
        // preview of the report — never the person icon.
        const preview = m.agentMessage ? buildAssistantPreview(m.fullText || m.text) : null;
        const bodyHtml = preview?.md
          ? `<div class="msg-text msg-text-md">
              <div class="msg-md-content rendered-md${preview.remainder ? ' is-truncated' : ''}">${renderMarkdown(preview.md)}</div>${preview.remainder ? `<div class="msg-md-more">${escapeHtml(preview.remainder)}</div>` : ''}
            </div>`
          : '';
        const queuedTag = m.queued ? '<span class="msg-queued-tag">queued</span>' : '';
        parts.push(`<div class="msg-item msg-system" ${clickable}>
            ${m.agentMessage ? ICON_AGENT : MSG_ICON_SYSTEM}
            <div class="msg-body"><div class="msg-text"><code>${escapeHtml(m.systemLabel)}</code></div>${bodyHtml}<div class="msg-time">${formatDate(m.timestamp)}${queuedTag}</div></div>${pinBtn}
          </div>`);
      } else {
        const cmd = parseCommandMessage(m.text);
        const cmdArgs = cmd ? parseCommandArgs(m.fullText || m.text) : '';
        const displayText = cmd ? cmd : escapeHtml(cleanMessageText(m.text));
        const isCmd = !!cmd;
        const cmdArgsHtml =
          cmd && cmdArgs ? ` <span style="color:var(--text-secondary)">${escapeHtml(cmdArgs)}</span>` : '';
        const chips = [];
        const imgCount = m.images?.length || 0;
        const trCount = m.toolResultRefs?.length || 0;
        if (imgCount) chips.push(`<span class="user-attach-chip">${imgCount} image${imgCount > 1 ? 's' : ''}</span>`);
        if (trCount)
          chips.push(`<span class="user-attach-chip">${trCount} tool result${trCount > 1 ? 's' : ''}</span>`);
        const chipsHtml = chips.length ? `<div class="user-attach-chips">${chips.join('')}</div>` : '';
        let textHtml;
        if (displayText) textHtml = isCmd ? `<code>${escapeHtml(displayText)}</code>` : displayText;
        else if (chips.length) textHtml = '<em class="msg-text-muted">(attachment)</em>';
        else textHtml = '';
        const queuedTag = m.queued ? '<span class="msg-queued-tag">queued</span>' : '';
        parts.push(`<div class="msg-item msg-user${isCmd ? ' msg-cmd' : ''}${m.queued ? ' msg-queued' : ''}" ${clickable}>
            ${MSG_ICON_USER}
            <div class="msg-body"><div class="msg-text">${textHtml}${cmdArgsHtml}</div>${chipsHtml}<div class="msg-time">${formatDate(m.timestamp)}${queuedTag}</div></div>${pinBtn}
          </div>`);
      }
    } else if (m.type === 'assistant') {
      const preview = buildAssistantPreview(m.fullText || m.text);
      const moreChip = preview.remainder ? `<div class="msg-md-more">${escapeHtml(preview.remainder)}</div>` : '';
      const bodyHtml = preview.md
        ? `<div class="msg-text msg-text-md">
            <div class="msg-md-content rendered-md${preview.remainder ? ' is-truncated' : ''}">${renderMarkdown(preview.md)}</div>${moreChip}
          </div>`
        : `<div class="msg-text">${escapeHtml(cleanMessageText(m.text))}</div>`;
      parts.push(`<div class="msg-item msg-assistant" ${clickable}>
          ${MSG_ICON_ASSISTANT}
          <div class="msg-body">${bodyHtml}<div class="msg-time">${m.model ? `${escapeHtml(m.model)} · ` : ''}${formatDate(m.timestamp)}</div></div>${pinBtn}
        </div>`);
    } else if (m.type === 'teammate') {
      if (m.teammateId && m.color && !teamColorMap[m.teammateId]) teamColorMap[m.teammateId] = m.color;
      const tmColor = m.color ? resolveNamedColor(m.color)?.color || m.color : '';
      const nameSpan = `<span class="teammate-name" style="${tmColor ? `color:${escapeHtml(tmColor)}` : ''}">${escapeHtml(m.teammateId || 'teammate')}</span>`;
      let tmLookupName = m.teammateId;
      if (m.teammateId === 'system' && m.protocolType === 'teammate_terminated' && m.protocolData?.message) {
        const shutMatch = m.protocolData.message.match(/^(.+?) has shut down/);
        if (shutMatch) tmLookupName = shutMatch[1];
      }
      const tmAgent = tmLookupName ? currentAgents.find((a) => (a.type || a.name) === tmLookupName) : null;
      const tmLogBtn = tmAgent ? agentLogButton(tmAgent.agentId) : '';
      if (m.isIdle) {
        parts.push(`<div class="msg-item msg-teammate msg-idle" ${clickable}>
            ${MSG_ICON_IDLE}
            <div class="msg-body"><div class="msg-text">${nameSpan} <span class="idle-label">${escapeHtml(m.protocolLabel || 'idle')}</span></div><div class="msg-time">${formatDate(m.timestamp)}</div></div>${tmLogBtn}
          </div>`);
      } else if (m.isProtocol) {
        parts.push(`<div class="msg-item msg-teammate msg-protocol" ${clickable}>
            ${MSG_ICON_TEAMMATE}
            <div class="msg-body"><div class="msg-text">${nameSpan} <span class="protocol-label">${escapeHtml(m.protocolLabel || m.protocolType)}</span></div><div class="msg-time">${formatDate(m.timestamp)}</div></div>${tmLogBtn}
          </div>`);
      } else {
        const summaryText = m.summary ? escapeHtml(m.summary) : escapeHtml((m.text || '').slice(0, 80));
        parts.push(`<div class="msg-item msg-teammate" ${clickable}>
            ${MSG_ICON_TEAMMATE}
            <div class="msg-body"><div class="msg-text">${nameSpan} ${summaryText}</div><div class="msg-time">${formatDate(m.timestamp)}</div></div>${tmLogBtn}${pinBtn}
          </div>`);
      }
    }
    i++;
  }
  return parts.join('');
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML onclick
function toggleToolGroup(id) {
  const el = document.getElementById(id);
  if (el) el.classList.toggle('show');
}

// Legacy markers (written before the gate minted kind:"plan") carry no kind
// for plans — the tool name is the durable signal there.
function isPlanAsk(kind, tool) {
  return kind === 'plan' || tool === 'ExitPlanMode';
}

function getWaitingPill(kind, tool) {
  if (isPlanAsk(kind, tool)) return 'Plan awaiting approval';
  if (kind === 'question') return 'Question pending';
  return 'Awaiting permission';
}

function getWaitingLabel(kind, tool) {
  const pill = getWaitingPill(kind, tool);
  return pill === 'Awaiting permission' ? `${pill}: ${tool}` : pill;
}

function deriveWaitingDetail(tool, params) {
  if (!params) return '';
  const trunc = (s) => (s.length > 80 ? `${s.slice(0, 80)}...` : s);
  if (params.file_path) return params.file_path.replace(/^.*[/\\]/, '');
  if (params.command) return trunc(params.command);
  if (params.pattern) return trunc(params.pattern);
  if (params.query) return trunc(params.query);
  if (params.url) return trunc(params.url);
  if (params.skill) {
    const s = params.skill + (typeof params.args === 'string' ? ` ${params.args}` : '');
    return trunc(s);
  }
  if (tool === 'AskUserQuestion' && params.questions?.[0]?.question) return trunc(params.questions[0].question);
  if (tool === 'ExitPlanMode' && typeof params.plan === 'string') {
    const t = params.plan.match(/^#\s+(.+)/m);
    return trunc(t ? t[1] : params.plan);
  }
  if (params.description) return trunc(String(params.description));
  return '';
}

function renderWaitingBody(tool, params) {
  if (!params) return '';
  if (tool === 'AskUserQuestion' && Array.isArray(params.questions)) {
    const items = params.questions
      .map((q) => {
        const head = `<div style="font-weight:600">${escapeHtml(q.question || '')}</div>`;
        const opts = Array.isArray(q.options)
          ? `<ul style="margin:2px 0 0 16px;padding:0">${q.options
              .map(
                (o) =>
                  `<li><span style="font-weight:600">${escapeHtml(o.label || '')}</span>${o.description ? ` — <span style="color:var(--text-muted)">${escapeHtml(o.description)}</span>` : ''}</li>`,
              )
              .join('')}</ul>`
          : '';
        return `<div style="margin-top:6px">${head}${opts}</div>`;
      })
      .join('');
    return items;
  }
  return renderToolParamsHtml(params);
}

const PLAN_REJECT_MSG = 'Plan rejected from the kanban board.';

// Answerable only when the marker carries a request id (written by
// the plugin's mod, which is polling for a decision) and the gate hasn't
// lapsed past its wait window — older or lapsed markers are only answerable
// in the terminal.
function isWaitingAnswerable() {
  return !!(currentWaiting?.id && !currentWaiting.lapsed);
}

function parseWaitingInput() {
  try {
    return JSON.parse(currentWaiting?.toolInput || '');
  } catch (_) {
    return null; /* toolInput may be truncated/non-JSON */
  }
}

// One source for the decision-button pair on every surface — Approve/Reject
// for plans, Allow/Deny for permissions; only the css class prefix differs.
// Questions return '' (answered via the form in the detail modal).
function waitingDecisionButtons(cls) {
  if (!isWaitingAnswerable() || currentWaiting.kind === 'question') return '';
  const plan = currentWaiting.kind === 'plan';
  // Code-authored call argument, not data — hence the constant-style name the
  // escaping check reads as safe.
  const DENY_ARG = plan ? "rejectWaitingPlan('inline-plan-feedback')" : "respondWaiting({behavior:'deny'})";
  const feedback = plan
    ? `<input id="inline-plan-feedback" class="msg-waiting-feedback" type="text" placeholder="feedback for reject (optional)…" value="${escapeHtml(inlinePlanFeedback)}" oninput="inlinePlanFeedback=this.value" onclick="event.stopPropagation()" onkeydown="event.stopPropagation()">`
    : '';
  return `${feedback}<button class="${escapeHtml(cls)}-allow" onclick="event.stopPropagation();respondWaiting({behavior:'allow'})">${plan ? 'Approve' : 'Allow'}</button><button class="${escapeHtml(cls)}-deny" onclick="event.stopPropagation();${DENY_ARG}">${plan ? 'Reject' : 'Deny'}</button>`;
}

let inlinePlanFeedback = '';

function renderWaitingEntry() {
  if (!isWaitingFresh()) return '';
  const tool = currentWaiting.toolName || 'unknown';
  const params = parseWaitingInput();
  const plan = isPlanAsk(currentWaiting.kind, tool);
  const detail = deriveWaitingDetail(tool, params);
  const detailHtml = detail ? ` <span style="color:var(--text-secondary)">${escapeHtml(detail)}</span>` : '';
  const bodyHtml = renderWaitingBody(tool, params);
  const bodyWrap = bodyHtml ? `<div class="msg-waiting-body">${bodyHtml}</div>` : '';
  const discardBtn = `<button class="msg-waiting-discard" title="Discard permission prompt" onclick="event.stopPropagation();discardWaiting()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>`;
  // Questions are answered in the detail modal; plans render there too.
  const buttons = waitingDecisionButtons('msg-waiting');
  const actions = buttons ? `<span class="msg-waiting-actions">${buttons}</span>` : '';
  // Lapsed = gate stopped polling — the ask is only answerable in the terminal
  const lapsed = !!currentWaiting.lapsed;
  const keyHint = lapsed ? 'answer in the terminal' : buttons ? `${sendKbd()} ${plan ? 'approve' : 'allow'}` : '';
  const hintHtml = keyHint ? `<div class="msg-time waiting-key-hint-line">${keyHint}</div>` : '';
  const footer = hintHtml || actions ? `<div class="msg-waiting-footer">${hintHtml}${actions}</div>` : '';
  return `<div class="msg-item msg-waiting${plan ? ' msg-waiting-plan' : ''}" onclick="msgDetailFollowLatest=false;showWaitingDetail()">${getToolIcon(tool)}<div class="msg-body"><div class="msg-text"><span style="font-weight:600">${escapeHtml(tool)}</span>${detailHtml}</div>${bodyWrap}${footer}</div>${discardBtn}</div>`;
}

// Shared approval controls for a fresh plan ask — the waiting-detail footer and
// the saved-plan modal offer the same decision, so they render the same row.
// Distinct input ids keep the two surfaces from shadowing each other's feedback.
function planApprovalControlsHtml(inputId) {
  return `<input id="${escapeHtml(inputId)}" class="waiting-option-input" type="text" placeholder="feedback for reject (optional)…"><button class="waiting-btn-allow" onclick="respondWaiting({behavior:'allow'})">Approve</button><button class="waiting-btn-deny" onclick="rejectWaitingPlan('${escAttrJs(inputId)}')">Reject</button>`;
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML onclick
function rejectWaitingPlan(inputId) {
  denyWaiting(document.getElementById(inputId)?.value);
}

function denyWaiting(feedback) {
  const message = feedback?.trim() || (currentWaiting?.kind === 'plan' ? PLAN_REJECT_MSG : '');
  respondWaiting({ behavior: 'deny', ...(message && { message }) });
}

// UI-driven approvals: POST the decision the plugin's mod is polling for.
// First writer wins (D5) — a 409/410 means the ask was answered in the
// terminal or superseded, so just drop the card.
async function respondWaiting(payload) {
  if (!currentSessionId || !currentWaiting?.id) return;
  try {
    const res = await api(apiPath`/api/sessions/${currentSessionId}/waiting/respond`, {
      method: 'POST',
      body: { id: currentWaiting.id, ...payload },
    });
    if (res.ok || res.status === 409 || res.status === 410) {
      clearWaitingUi();
    } else {
      // Surface a respond failure — a silent console error reads as a dead button
      const text = await res.text();
      console.error('[respondWaiting]', res.status, text);
      let msg = text;
      try {
        msg = JSON.parse(text).error || text;
      } catch (_) {
        /* plain text */
      }
      showToast(msg, 'error');
    }
  } catch (e) {
    console.error('[respondWaiting]', e);
    showToast(String(e), 'error');
  }
}

// Drop the answered/discarded ask from every surface it renders on
function clearWaitingUi() {
  currentWaiting = null;
  inlinePlanFeedback = '';
  waitingAnswerDraft = {};
  waitingCustomDraft = {};
  if (currentMsgDetailIdx === MSG_DETAIL_WAITING_IDX) {
    // In follow mode stay in the modal and swap to the latest message —
    // closing it would silently drop the user out of following. An ask that
    // opened its own window is the exception: there was no following to drop.
    if (msgDetailFollowLatest && !waitingDetailAutoOpened && currentMessages.length) {
      showMsgDetail(currentMessages.length - 1);
    } else {
      closeMsgDetailModal();
    }
  }
  // The saved-plan modal stays open after a decision — only its approval row goes
  document.getElementById('plan-approval-footer')?.remove();
  renderMessages(currentMessages);
  renderAgentFooter();
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML onclick
async function discardWaiting() {
  if (!currentSessionId) return;
  try {
    const res = await api(apiPath`/api/sessions/${currentSessionId}/waiting/discard`, { method: 'POST' });
    if (res.ok) clearWaitingUi();
  } catch (e) {
    console.error('[discardWaiting]', e);
  }
}

function renderMessages(messages) {
  endLogLoading();
  const container = document.getElementById('message-panel-content');
  const pinnedContainer = document.getElementById('message-panel-pinned');
  pinnedContainer.innerHTML = agentLogMode ? '' : renderPinnedSection();
  if (!messages.length) {
    container.innerHTML = '<div class="msg-empty">No messages found for this session</div>';
    return;
  }
  const msgsHtml = renderMessageList(messages);
  const limitBanner =
    currentMessages.length >= MSG_MAX_LOADED
      ? `<div class="msg-limit-banner">Showing last ${MSG_MAX_LOADED} messages</div>`
      : '';
  container.innerHTML = limitBanner + msgsHtml + renderWaitingEntry();
  highlightSelectedMsg();
  if (!msgUserScrolledUp) container.scrollTop = container.scrollHeight;
  // Auto-load more if content doesn't overflow yet
  if (
    msgHasMore &&
    !msgLoadingMore &&
    currentMessages.length < MSG_MAX_LOADED &&
    container.scrollHeight <= container.clientHeight
  ) {
    loadOlderMessages();
  }
}

let currentMsgDetailIdx = null;
let msgDetailFollowLatest = false;
// Message stays tracked but its highlight is dimmed once the detail modal closes.
let msgHighlightDimmed = false;
const MSG_DETAIL_WAITING_IDX = -2;
let currentPins = [];
let pinnedCollapsed = false;

const PIN_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>';
const DETAIL_EDIT_SVG =
  '<svg class="detail-edit-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>';
const MSG_ICON_USER =
  '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';
const MSG_ICON_ASSISTANT =
  '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="10" rx="2"/><circle cx="9" cy="16" r="1.5"/><circle cx="15" cy="16" r="1.5"/><path d="M12 2v4M8 7h8"/></svg>';
const MSG_ICON_TOOL =
  '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>';
const MSG_ICON_SYSTEM =
  '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>';
const MSG_ICON_TEAMMATE =
  '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>';
const MSG_ICON_IDLE =
  '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6"/></svg>';
const ICON_AGENT =
  '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 2v2M15 2v2M9 20v2M15 20v2M20 9h2M20 14h2M2 9h2M2 14h2"/></svg>';
const ICON_TASK =
  '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>';
const ICON_WEB =
  '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>';
const ICON_OPEN_EXTERNAL =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3h7v7"/><path d="M10 14L21 3"/><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"/></svg>';
const ICON_COPY =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const ICON_CHECKMARK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M20 6L9 17l-5-5"/></svg>';
const ICON_PLAN =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>';
const ICON_AGENT_WAITING =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
const ICON_AGENT_ACTIVE =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="10" rx="2"/><circle cx="12" cy="5" r="2"/><path d="M12 7v4"/><line x1="8" y1="16" x2="8" y2="16"/><line x1="16" y1="16" x2="16" y2="16"/></svg>';
const ICON_TERMINAL =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>';
const TERMINAL_TITLE = 'Running in a terminal here';
const ICON_FORK =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9"/><path d="M12 12v3"/></svg>';
const ICON_DISPATCHED =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/></svg>';
const ICON_CHAT =
  '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
const TOOL_ICONS = {
  Bash: '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="18" rx="2"/><polyline points="7 10 10 13 7 16"/><line x1="13" y1="16" x2="17" y2="16"/></svg>',
  Read: '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
  Write:
    '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/></svg>',
  Edit: '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
  Glob: '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><circle cx="14" cy="14" r="3"/><line x1="16.5" y1="16.5" x2="19" y2="19"/></svg>',
  Grep: '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
  Agent: ICON_AGENT,
  SendMessage:
    '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>',
  TaskCreate: ICON_TASK,
  TaskUpdate: ICON_TASK,
  TaskGet: ICON_TASK,
  TaskList: ICON_TASK,
  ToolSearch:
    '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="8" y1="11" x2="14" y2="11"/></svg>',
  AskUserQuestion: ICON_CHAT,
  ExitPlanMode: ICON_CHAT,
  Skill:
    '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
  WebFetch: ICON_WEB,
  WebSearch: ICON_WEB,
  NotebookEdit:
    '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>',
  LSP: '<svg class="msg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>',
};
function getToolIcon(toolName) {
  return TOOL_ICONS[toolName] || MSG_ICON_TOOL;
}
const AGENT_LOG_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
function agentLogButton(agentId, cls = 'msg-agent-log-btn') {
  return `<button class="${escapeHtml(cls)}" onclick="event.stopPropagation();viewAgentLog('${escAttrJs(agentId)}')" title="View agent log">${AGENT_LOG_ICON}</button>`;
}

function getPinId(m) {
  const content = m.type === 'tool_use' ? `${m.tool}:${(m.detail || '').slice(0, 100)}` : (m.text || '').slice(0, 100);
  return `${m.type}|${m.timestamp}|${content}`;
}

function loadPins(sessionId) {
  return readStoredList(pinsKey(sessionId));
}

function savePins(sessionId, pins) {
  if (!pins.length) store.removeItem(pinsKey(sessionId));
  else if (!store.writeJson(pinsKey(sessionId), pins)) {
    showToast(`Pin not saved: ${STORAGE_FAILED}`, 'error');
    if (sessionId === currentSessionId) currentPins = loadPins(sessionId);
  }
}

function isPinned(m) {
  return currentPins.some((p) => p.id === getPinId(m));
}

function isAgentPinned(agentId) {
  return currentPins.some((p) => p.id === `agent|${agentId}`);
}

function toggleAgentPin(agentId) {
  const agent = currentAgents.find((a) => a.agentId === agentId);
  if (!agent || !currentSessionId) return;
  const id = `agent|${agentId}`;
  const idx = currentPins.findIndex((p) => p.id === id);
  if (idx >= 0) {
    currentPins.splice(idx, 1);
  } else {
    pinnedCollapsed = false;
    currentPins.push({
      id,
      type: 'agent',
      agentId: agent.agentId,
      agentType: agent.type || 'unknown',
      lastMessage: agent.lastMessage || null,
      timestamp: agent.startedAt || agent.updatedAt,
      pinnedAt: new Date().toISOString(),
    });
  }
  savePins(currentSessionId, currentPins);
  renderMessages(currentMessages);
  renderSessions();
  renderAgentFooter();
}

function togglePin(msgIndex) {
  const m = currentMessages[msgIndex];
  if (!m || !currentSessionId) return;
  const id = getPinId(m);
  const idx = currentPins.findIndex((p) => p.id === id);
  if (idx >= 0) {
    currentPins.splice(idx, 1);
  } else {
    pinnedCollapsed = false;
    // Strip large server-truncated `*Full` payloads (Write contentFull,
    // MCP passthrough <k>Full) before stashing in localStorage — a few
    // pinned big writes can blow past the per-origin quota. On pin
    // expand, the modal falls back to the truncated string + the lazy
    // /api/sessions/:id/tool-result/:toolUseId endpoint.
    let paramsForPin = null;
    if (m.params) {
      paramsForPin = {};
      for (const [k, v] of Object.entries(m.params)) {
        if (k === 'contentFull') continue;
        if (k.endsWith('Full') && typeof v === 'string' && typeof m.params[k.slice(0, -4)] === 'string') continue;
        paramsForPin[k] = v;
      }
    }
    currentPins.push({
      id,
      type: m.type,
      text: m.text || null,
      fullText: m.fullText || null,
      tool: m.tool || null,
      toolUseId: m.toolUseId || null,
      toolResult: m.toolResult || null,
      toolResultTruncated: m.toolResultTruncated || false,
      toolResultSource: m.toolResultSource || null,
      answerPayload: m.answerPayload || null,
      params: paramsForPin,
      detail: m.detail || null,
      fullDetail: m.fullDetail || null,
      description: m.description || null,
      timestamp: m.timestamp,
      model: m.model || null,
      agentId: m.agentId || null,
      agentPrompt: m.agentPrompt || null,
      agentLastMessage: m.agentLastMessage || null,
      pinnedAt: new Date().toISOString(),
    });
  }
  savePins(currentSessionId, currentPins);
  renderMessages(currentMessages);
  renderSessions();
  updateMsgDetailPinState();
}

function unpinById(pinIdx) {
  if (!currentSessionId || pinIdx < 0 || pinIdx >= currentPins.length) return;
  const wasAgent = currentPins[pinIdx].type === 'agent';
  currentPins.splice(pinIdx, 1);
  savePins(currentSessionId, currentPins);
  renderMessages(currentMessages);
  renderSessions();
  if (wasAgent) renderAgentFooter();
  updateMsgDetailPinState();
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function togglePinFromModal() {
  if (currentMsgDetailIdx != null && currentMessages[currentMsgDetailIdx]) {
    togglePin(currentMsgDetailIdx);
  } else if (currentPinDetailId != null) {
    const pinIdx = currentPins.findIndex((p) => p.id === currentPinDetailId);
    if (pinIdx >= 0) unpinById(pinIdx);
    currentPinDetailId = null;
    closeMsgDetailModal();
  }
}

let currentPinDetailId = null;

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function showPinnedMsgDetail(pinIdx) {
  const pin = currentPins[pinIdx];
  if (!pin) return;
  const idx = currentMessages.findIndex((m) => getPinId(m) === pin.id);
  if (idx >= 0) {
    currentPinDetailId = null;
    showMsgDetail(idx);
    return;
  }
  currentMsgDetailIdx = null;
  currentPinDetailId = pin.id;
  _renderPinToDetail(pin);
  const body = document.getElementById('msg-detail-body');
  const pinModal = document.getElementById('msg-detail-modal').querySelector('.modal');
  autoSizeModal(pinModal, body);
  const pinBtn = document.getElementById('msg-detail-pin-btn');
  if (pinBtn) pinBtn.classList.add('active');
  syncMsgDetailPaneBtn();
  document.getElementById('msg-detail-modal').classList.add('visible');
  mountReplyReview(pin, body, pinModal);
}

function updateMsgDetailPinState() {
  const pinBtn = document.getElementById('msg-detail-pin-btn');
  if (!pinBtn) return;
  if (currentMsgDetailIdx != null && currentMessages[currentMsgDetailIdx]) {
    pinBtn.classList.toggle('active', isPinned(currentMessages[currentMsgDetailIdx]));
  } else if (currentPinDetailId) {
    pinBtn.classList.toggle(
      'active',
      currentPins.some((p) => p.id === currentPinDetailId),
    );
  }
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function togglePinnedCollapse() {
  pinnedCollapsed = !pinnedCollapsed;
  const header = document.querySelector('.pinned-header');
  const items = document.querySelector('.pinned-items');
  if (header) header.classList.toggle('collapsed', pinnedCollapsed);
  if (items) items.classList.toggle('collapsed', pinnedCollapsed);
}

//#endregion

//#region PINNING
let pinnedSessionIds = new Set();
let stickySessionIds = new Set();
// Pinning the currently-selected session keeps it in place until deselected (less UI movement).
const deferredPinPlacement = new Set();

// The server keeps the pins (`/api/session/pins`, lib/session-pins.js); the two sets are only the
// page's copy. The localStorage lists are from before that. Each origin has its own (the hub's
// proxied port, the standalone board), so each one merges its lists into the server's once, then
// deletes them.
async function syncSessionPins() {
  try {
    const body = { pinned: readStoredList(PINNED_SESSIONS_KEY), sticky: readStoredList(STICKY_SESSIONS_KEY) };
    const local = body.pinned.length || body.sticky.length;
    const res = await (local ? api('/api/session/pins/import', { method: 'POST', body }) : api('/api/session/pins'));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    store.removeItem(PINNED_SESSIONS_KEY);
    store.removeItem(STICKY_SESSIONS_KEY);
    applyServerPins(data.pins);
  } catch (e) {
    console.warn('[pins] server sync failed:', e.message);
  }
}

// The first apply needs no fetch: `/api/sessions` adds the pinned sessions itself.
let pinsApplied = false;

function applyServerPins(pins) {
  const before = new Map([...pinnedSessionIds].map((id) => [id, getSessionPinState(id)]));
  pinnedSessionIds = new Set();
  stickySessionIds = new Set();
  for (const [id, state] of Object.entries(pins || {})) {
    pinnedSessionIds.add(id);
    if (state === 'sticky') stickySessionIds.add(id);
  }
  for (const id of deferredPinPlacement) if (!isAnyPinned(id)) deferredPinPlacement.delete(id);
  const first = !pinsApplied;
  pinsApplied = true;
  const unchanged =
    before.size === pinnedSessionIds.size && [...before].every(([id, s]) => getSessionPinState(id) === s);
  if (unchanged && !first) return;
  const added = first ? [] : [...pinnedSessionIds].filter((id) => !before.has(id));
  showPinnedSessions(added);
}

// A pinned session outside the current filter is only in the list once it is fetched with the pins.
function showPinnedSessions(added) {
  const known = new Set(sessions.map((s) => s.id));
  if (added.some((id) => !known.has(id))) fetchSessions(false);
  else renderSessions();
  refreshInboxCount();
  updatePinBtnsState();
}

function sendPinChange(sessionId) {
  return postPins({ ids: [sessionId], state: getSessionPinState(sessionId) });
}

// A write names only its sessions, so the last write for a session wins. A failed save re-reads the
// server so the page shows what is saved.
async function postPins(body) {
  let error;
  try {
    const res = await api('/api/session/pin', { method: 'POST', body });
    if (res.ok) return;
    error = (await res.json().catch(() => null))?.error || `HTTP ${res.status}`;
  } catch (e) {
    error = e.message;
  }
  showToast(`Pin not saved (${error}); showing the saved pins`, 'error');
  await syncSessionPins();
}

function clearSessionPin(sessionId) {
  pinnedSessionIds.delete(sessionId);
  stickySessionIds.delete(sessionId);
  deferredPinPlacement.delete(sessionId);
}

function putSessionPin(sessionId, state) {
  clearSessionPin(sessionId);
  if (state === 'none') return;
  pinnedSessionIds.add(sessionId);
  if (state === 'sticky') stickySessionIds.add(sessionId);
}

function setSessionPinState(sessionId, state) {
  putSessionPin(sessionId, state);
  if (state === 'sticky' && sessionId === currentSessionId) deferredPinPlacement.add(sessionId);
  sendPinChange(sessionId);
  renderSessions();
  refreshInboxCount();
  updatePinBtnsState();
}

function unpinSession(sessionId) {
  setSessionPinState(sessionId, 'none');
}

function toggleSessionPin(sessionId) {
  setSessionPinState(sessionId, pinnedSessionIds.has(sessionId) ? 'none' : 'pinned');
}

function toggleSessionSticky(sessionId) {
  setSessionPinState(sessionId, stickySessionIds.has(sessionId) ? 'none' : 'sticky');
}

// The echo of this page's own change is a no-op, so the selected session keeps its deferred place.
function handleSessionPinEvent({ id, state }) {
  if (!id || getSessionPinState(id) === state) return;
  putSessionPin(id, state);
  showPinnedSessions(isAnyPinned(id) ? [id] : []);
}

function isPlacedPinned(id) {
  return pinnedSessionIds.has(id) && !deferredPinPlacement.has(id);
}
function isPlacedSticky(id) {
  return stickySessionIds.has(id) && !deferredPinPlacement.has(id);
}

function getSessionPinState(sessionId) {
  if (stickySessionIds.has(sessionId)) return 'sticky';
  if (pinnedSessionIds.has(sessionId)) return 'pinned';
  return 'none';
}

function isAnyPinned(sessionId) {
  return pinnedSessionIds.has(sessionId) || stickySessionIds.has(sessionId);
}

function _renderPinToDetail(pin) {
  unmountMsgReview();
  const body = document.getElementById('msg-detail-body');
  const agentBtn = document.getElementById('msg-detail-agent-btn');
  agentBtn.style.display = 'none';
  if (pin.type === 'tool_use') {
    document.getElementById('msg-detail-title').textContent = pin.tool || 'Tool';
    const fullText = pin.fullDetail || pin.detail || '';
    const pinFindings = pin.tool === 'ReportFindings';
    const pinParamsHtml = pinFindings
      ? renderFindingsReport(pin.params, pin.toolResult)
      : renderToolParamsHtml(pin.params);
    const pinResultHtml = pinFindings ? '' : renderToolResultHtml(pin);
    const pinDetailEscaped = escapeHtml(stripAnsi(fullText));
    const pinDetailRendered = pin.tool === 'Bash' ? highlightBash(pinDetailEscaped) : pinDetailEscaped;
    // Tool-result images are intentionally omitted here: their URL is built from
    // the global currentSessionId, but a pin can belong to a different session,
    // so rendering them would point at the wrong session's image.
    body.innerHTML =
      (fullText
        ? `<pre class="${TINTED_PRE_CLASS}">${pinDetailRendered}</pre>`
        : pinFindings
          ? ''
          : '<em>No details</em>') +
      pinParamsHtml +
      pinResultHtml;
  } else if (pin.type === 'agent') {
    document.getElementById('msg-detail-title').textContent = pin.agentType || 'Agent';
    const lastMsg = stripAnsi(pin.lastMessage || '');
    body.innerHTML = lastMsg ? renderMarkdown(lastMsg) : '<em>No agent message</em>';
  } else {
    const text = stripAnsi(pin.fullText || pin.text || '');
    document.getElementById('msg-detail-title').textContent = pin.type === 'assistant' ? 'Claude' : 'User';
    body.innerHTML = renderMarkdown(text);
  }
  document.getElementById('msg-detail-meta').textContent = formatDate(pin.timestamp);
}

const SESSION_PIN_SVG = PIN_SVG.replace('width="14" height="14"', 'width="12" height="12"');
const BOOKMARK_SVG = PIN_SVG.replace('width="14" height="14"', 'width="10" height="10"');
const SESSION_STAR_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="12" height="12"><path d="M12 2 L15 9 L22 9 L17 14 L19 22 L12 18 L5 22 L7 14 L2 9 L9 9 Z"/></svg>';
const LINK_SVG_PATHS =
  '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>';
const linkSvg = (size) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${LINK_SVG_PATHS}</svg>`;

//#endregion

//#region MODALS
// Shared markup for an attachment image and the labeled section that holds a grid
// of them — used by both user-pasted images and agent tool-result images.
function attachImageTag(url, alt) {
  return `<img src="${escapeHtml(url)}" loading="lazy" alt="${escapeHtml(alt)}" class="user-attach-image" />`;
}
function attachImageSection(label, imgsHtml) {
  return imgsHtml
    ? `<div class="user-attach-section"><div class="user-attach-label">${label}</div><div class="user-attach-images">${imgsHtml}</div></div>`
    : '';
}

function renderUserAttachments(m) {
  const parts = [];
  if (m.images?.length && currentSessionId) {
    const sid = encodeURIComponent(currentSessionId);
    const imgs = m.images
      .map((img) => {
        // Cache-kind images live on disk (image-cache/<sessionId>/<n>.png); base64
        // images are read from the JSONL block and need the message uuid.
        if (img.kind === 'cache') return attachImageTag(`/api/sessions/${sid}/cached-image/${img.n}`, 'user image');
        if (m.uuid)
          return attachImageTag(
            `/api/sessions/${sid}/user-image/${encodeURIComponent(m.uuid)}/${img.blockIndex}`,
            'user image',
          );
        return '';
      })
      .join('');
    const section = attachImageSection('Attached images', imgs);
    if (section) parts.push(section);
  }
  if (m.toolResultRefs?.length) {
    const refs = m.toolResultRefs
      .map((ref) => {
        const safeId = escapeHtml(ref.toolUseId);
        const shortId = ref.toolUseId.length > 14 ? `${ref.toolUseId.slice(0, 14)}…` : ref.toolUseId;
        const preview = ref.preview ? sanitizeOutputHtml(ref.preview) : '<em>(no text)</em>';
        const expandId = `user-tr-${ref.toolUseId}`;
        return `<details class="user-attach-toolresult">
          <summary>Tool result <code>${escapeHtml(shortId)}</code></summary>
          <pre class="${TINTED_PRE_CLASS}" id="${expandId}">${preview}</pre>
          <button type="button" class="tool-result-expand-btn" data-expand-id="${expandId}" data-tool-use-id="${escapeHtml(safeId)}" onclick="_toggleToolResultExpand(this)">Show full</button>
        </details>`;
      })
      .join('');
    parts.push(
      `<div class="user-attach-section"><div class="user-attach-label">Tool results in this message</div>${refs}</div>`,
    );
  }
  return parts.join('');
}

// Highlight the message whose detail is open, mirroring task-card selection.
function highlightSelectedMsg() {
  const container = document.getElementById('message-panel-content');
  if (!container) return;
  for (const el of container.querySelectorAll('.msg-item.selected')) el.classList.remove('selected');
  if (msgHighlightDimmed || currentMsgDetailIdx == null || currentMsgDetailIdx < 0) return;
  const el = container.querySelector(`.msg-item[data-msg-idx="${currentMsgDetailIdx}"]`);
  if (el) el.classList.add('selected');
}

function msgDetailTitle(m) {
  if (m.type === 'tool_use') return m.tool;
  if (m.type === 'teammate') return m.teammateId || 'Teammate';
  return m.type === 'assistant' ? 'Claude' : m.agentMessage ? m.systemLabel : m.systemLabel ? 'System' : 'User';
}

// The message dialog and a message pane render a message the same way.
function msgDetailContent(m) {
  if (m.type === 'tool_use') {
    const fullText = m.fullDetail || m.detail || '';
    const descHtml =
      m.description && m.description !== fullText
        ? `<div style="margin-bottom:8px;color:var(--text-secondary);font-size:0.85rem">${escapeHtml(m.description)}</div>`
        : '';
    let agentExtraHtml = '';
    if (m.tool === 'Agent' && m.agentId) {
      const agentRespText = m.agentLastMessage ? stripAnsi(m.agentLastMessage.trim()) : null;
      const agentPromptText = m.agentPrompt || null;
      const respHtml = agentRespText ? renderMarkdown(agentRespText) : null;
      const promptHtml = agentPromptText ? renderMarkdown(agentPromptText) : null;
      agentExtraHtml += renderAgentTabs(promptHtml, respHtml, agentPromptText, agentRespText);
    }
    const sendProto = m.tool === 'SendMessage' && m.params?.protocol;
    const isFindings = m.tool === 'ReportFindings';
    const toolParamsHtml = isFindings
      ? ''
      : renderToolParamsHtml(
          sendProto ? Object.fromEntries(Object.entries(m.params).filter(([k]) => k !== 'protocol')) : m.params,
        );
    const hideResult = m.tool === 'SendMessage' || TASK_TOOLS.has(m.tool) || isFindings;
    const taskResultHtml = TASK_TOOLS.has(m.tool) ? renderTaskResult(m.toolResult) : '';
    const findingsHtml = isFindings ? renderFindingsReport(m.params, m.toolResult) : '';
    const toolResultHtml = hideResult ? '' : renderToolResultHtml(m);
    const hasAgentTabs = m.tool === 'Agent' && m.agentId && (m.agentLastMessage || m.agentPrompt);
    let mainHtml;
    if (sendProto) {
      mainHtml = descHtml + renderProtocolDetail(m.params.protocol);
    } else if (m.tool === 'SendMessage' && fullText) {
      mainHtml = `${descHtml}<div class="markdown-body">${renderMarkdown(fullText)}</div>`;
    } else if (hasAgentTabs) {
      mainHtml = descHtml || '';
    } else if (taskResultHtml || findingsHtml) {
      mainHtml = descHtml || '';
    } else if (fullText) {
      const detailEscaped = escapeHtml(stripAnsi(fullText));
      const detailRendered = m.tool === 'Bash' ? highlightBash(detailEscaped) : detailEscaped;
      mainHtml = `${descHtml}<pre class="${TINTED_PRE_CLASS}">${detailRendered}</pre>`;
    } else {
      mainHtml = TASK_TOOLS.has(m.tool) ? '' : '<em>No details</em>';
    }
    const answersHtml = m.answerPayload ? renderAnswerPayloadHtml(m.answerPayload) : '';
    const toolResultImagesHtml = renderToolResultImagesHtml(m.toolResultImageCount, m.toolUseId);
    return (
      mainHtml +
      toolParamsHtml +
      answersHtml +
      taskResultHtml +
      findingsHtml +
      (hasAgentTabs ? '' : toolResultHtml) +
      toolResultImagesHtml +
      agentExtraHtml
    );
  }
  if (m.type === 'teammate') {
    if (m.isProtocol) {
      return m.protocolData
        ? renderProtocolDetail(m.protocolData)
        : `<div class="teammate-idle-detail"><span class="protocol-label">${escapeHtml(m.protocolLabel || m.protocolType)}</span></div>`;
    }
    return renderMarkdown(stripAnsi(m.fullText || m.text || ''));
  }
  const rawText = stripAnsi(m.fullText || m.text || '');
  const cmd = m.type === 'user' ? parseCommandMessage(rawText) : null;
  const userExtras = m.type === 'user' ? renderUserAttachments(m) : '';
  if (m.compactSummary) return renderMarkdown(m.compactSummary) + userExtras;
  if (cmd) {
    const args = parseCommandArgs(rawText) || null;
    const cleanBody = rawText
      .replace(/<command-[^>]+>[\s\S]*?<\/command-[^>]+>/g, '')
      .replace(/<local-command-[^>]+>[\s\S]*?<\/local-command-[^>]+>/g, '')
      .trim();
    let cmdHtml = `<code>${escapeHtml(cmd)}${args ? ` ${escapeHtml(args)}` : ''}</code>`;
    if (cleanBody) cmdHtml += `<div style="margin-top:10px">${renderMarkdown(cleanBody)}</div>`;
    return cmdHtml + userExtras;
  }
  if (rawText) return renderMarkdown(rawText) + userExtras;
  return userExtras || '<em>No content</em>';
}

// The detail modal holds an index, so a list that shifts under it must move the index too.
function setCurrentMessages(msgs) {
  const shown = currentMessages[currentMsgDetailIdx];
  currentMessages = msgs;
  if (!shown) return;
  const id = getPinId(shown);
  const same = msgs[currentMsgDetailIdx];
  const idx = same && getPinId(same) === id ? currentMsgDetailIdx : msgs.findIndex((m) => getPinId(m) === id);
  currentMsgDetailIdx = idx >= 0 ? idx : null;
  setMsgDetailMeta(shown, idx >= 0 && msgPosition(idx));
  syncMsgDetailPaneBtn();
}

const msgPosition = (idx) => `${idx + 1} of ${currentMessages.length}`;

function showMsgDetail(idx) {
  currentMsgDetailIdx = idx;
  document.getElementById('msg-detail-waiting-footer').innerHTML = '';
  msgHighlightDimmed = false;
  const m = currentMessages[idx];
  if (!m) return;
  highlightSelectedMsg();
  renderMsgDetail(m, msgPosition(idx));
}

// A message outside the loaded log has no index, so it shows like a pinned message, with follow off.
function showUnloadedMsgDetail(m) {
  currentMsgDetailIdx = null;
  document.getElementById('msg-detail-waiting-footer').innerHTML = '';
  highlightSelectedMsg();
  msgDetailFollowLatest = false;
  renderMsgDetail(m);
}

const msgDetailMeta = (m) => [m.model, formatDate(m.timestamp)].filter(Boolean);

function setMsgDetailMeta(m, position) {
  const meta = msgDetailMeta(m);
  if (position) meta.push(position);
  document.getElementById('msg-detail-meta').textContent = meta.join(' · ');
}

function renderMsgDetail(m, position) {
  const body = document.getElementById('msg-detail-body');
  document.getElementById('msg-detail-title').textContent = msgDetailTitle(m);
  body.innerHTML = msgDetailContent(m);
  const agentBtn = document.getElementById('msg-detail-agent-btn');
  const agentId = m.type === 'tool_use' && m.tool === 'Agent' ? m.agentId : null;
  agentBtn.style.display = agentId ? '' : 'none';
  if (agentId) agentBtn.dataset.agentId = agentId;
  const overlay = document.getElementById('msg-detail-modal');
  const modal = overlay.querySelector('.modal');
  autoSizeModal(modal, body);
  setMsgDetailFollow(msgDetailFollowLatest);

  setMsgDetailMeta(m, position);
  currentPinDetailId = null;
  updateMsgDetailPinState();
  syncMsgDetailPaneBtn();
  overlay.classList.add('visible');
  mountReplyReview(m, body, modal);
}

function setMsgDetailFollow(on) {
  msgDetailFollowLatest = on;
  const overlay = document.getElementById('msg-detail-modal');
  overlay.classList.toggle('live-overlay', on);
  overlay.querySelector('.modal').classList.toggle('live', on);
}

function unmountMsgReview() {
  unmountReview(document.getElementById('msg-review-panel'));
}

// Only the main session's replies: the agent has them in context, so a quote is enough.
function mountReplyReview(m, body, modal) {
  const opts = !agentLogMode && replyReviewOpts(m, body, currentSessionId);
  if (!opts) return unmountMsgReview();
  mountReview({
    ...opts,
    panelEl: document.getElementById('msg-review-panel'),
    hostEl: modal,
    onComment: () => setMsgDetailFollow(false),
    onSent: closeMsgDetailModal,
  });
}

function replyReviewOpts(m, contentEl, sid) {
  if (m.type !== 'assistant' || !m.timestamp) return null;
  return {
    contentEl,
    source: {
      kind: 'reply',
      id: m.timestamp,
      label: replyReviewLabel(m.timestamp),
      locate: replyLocateHint(m.timestamp, sid),
    },
  };
}

function replyReviewLabel(timestamp) {
  const d = new Date(timestamp);
  const day =
    d.toDateString() === new Date().toDateString()
      ? ''
      : ` on ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`;
  return `your reply${day} at ${d.toLocaleTimeString()}`;
}

function replyLocateHint(timestamp, sid) {
  const transcript = sessions.find((s) => s.id === sid)?.jsonlPath;
  if (!transcript) return undefined;
  return `If that reply is not in your context, it is in ${transcript}, the assistant entry with timestamp ${timestamp}.`;
}

let msgDetailFromTerminal = false;

function closeMsgDetailModal() {
  unmountMsgReview();
  hideModalOverlay('msg-detail-modal');
  // A task later, so a modal opened right after this one (View Agent) keeps the focus.
  if (msgDetailFromTerminal) {
    setTimeout(() => {
      if (!isAnyModalOpen() && wantsTerminal()) focusTerminalPane();
    });
  }
  msgDetailFromTerminal = false;
  msgDetailFollowLatest = false;
  waitingDetailAutoOpened = false;
  // Drop the message highlight on close, mirroring task-card behavior.
  msgHighlightDimmed = true;
  const container = document.getElementById('message-panel-content');
  if (container) {
    for (const el of container.querySelectorAll('.msg-item.selected')) el.classList.remove('selected');
  }
}

function _setModalWidth(modal, slot, on, maxWidth, width) {
  const mwKey = `prev${slot}MaxWidth`;
  const wKey = `prev${slot}Width`;
  if (on) {
    modal.dataset[mwKey] = modal.style.maxWidth || '';
    modal.dataset[wKey] = modal.style.width || '';
    modal.style.maxWidth = maxWidth;
    modal.style.width = width;
  } else {
    modal.style.maxWidth = modal.dataset[mwKey] || '';
    modal.style.width = modal.dataset[wKey] || '';
  }
}

function _modalEl(modalId) {
  return document.querySelector(`#${modalId} .modal`);
}

// The opt-in marker for fullscreen and drag-resize alike: the presence of a
// `<modalId>-fullscreen-btn` button in the markup. A dialog without the button
// can call makeModalResizable itself.
function _forEachFullscreenModal(cb) {
  for (const btn of document.querySelectorAll('[id$="-fullscreen-btn"]')) {
    const modalId = btn.id.replace(/-fullscreen-btn$/, '');
    const modal = _modalEl(modalId);
    if (modal) cb(modalId, modal);
  }
}

function _applyModalFullscreen(modalId, on) {
  const modal = _modalEl(modalId);
  modal.classList.toggle('fullscreen', on);
  _setModalWidth(modal, 'Fs', on, '', '');
  updateFullscreenBtnIcon(`${modalId}-fullscreen-btn`, on);
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function toggleModalFullscreen(modalId) {
  const on = !_modalEl(modalId).classList.contains('fullscreen');
  _applyModalFullscreen(modalId, on);
  store.setItem(modalFullscreenKey(modalId), String(on));
}

function loadModalFullscreen() {
  _forEachFullscreenModal((modalId) => {
    if (store.getItem(modalFullscreenKey(modalId)) === 'true') _applyModalFullscreen(modalId, true);
  });
}

// Hides the overlay only — the fullscreen state stays on the dialog, it is a
// remembered preference so the next open comes back the way it was left.
function hideModalOverlay(modalId) {
  const modal = document.getElementById(modalId);
  modal.classList.remove('visible');
  return modal;
}

function updateFullscreenBtnIcon(btnId, isFullscreen) {
  const btn = document.getElementById(btnId);
  if (!btn) return;
  btn.innerHTML = isFullscreen
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
}

// Free-form modal resize: drag the bottom-right grip, double-click it to reset.
// The size lives in CSS custom properties + `.user-sized` (see style.css) rather
// than inline width/height, so it never collides with the inline-style stash
// that fullscreen and "Show more" do via _setModalWidth. The viewport cap lives
// only in the CSS min(); JS clamps just the minimums.
const MODAL_MIN_W = 360;
const MODAL_MIN_H = 240;

function _setModalUserSize(modal, w, h) {
  modal.style.setProperty('--user-modal-w', w);
  modal.style.setProperty('--user-modal-h', h);
}

function initModalResize() {
  _forEachFullscreenModal(makeModalResizable);
}

function makeModalResizable(modalId, modal, onResize) {
  const wKey = `modal-width-${modalId}`;
  const hKey = `modal-height-${modalId}`;
  const savedW = store.getItem(wKey);
  const savedH = store.getItem(hKey);
  if (savedW && savedH) {
    _setModalUserSize(modal, savedW, savedH);
    modal.classList.add('user-sized');
  }

  let startW, startH, w, h;
  const handle = createResizeGrip({
    onStart() {
      startW = modal.offsetWidth;
      startH = modal.offsetHeight;
      // autoSizeModal / "Show more" may have widened the dialog inline
      // before the first drag; inline width beats the .user-sized CSS.
      modal.style.width = '';
      modal.style.maxWidth = '';
      // Vars and class land together, so `.user-sized` never reads an
      // undefined var.
      _setModalUserSize(modal, `${startW}px`, `${startH}px`);
      modal.classList.add('user-sized');
    },
    // The overlay centers the modal, so both edges move — double the delta
    // to keep the grip under the cursor.
    onMove(dx, dy) {
      w = Math.max(MODAL_MIN_W, startW + dx * 2);
      h = Math.max(MODAL_MIN_H, startH + dy * 2);
      _setModalUserSize(modal, `${w}px`, `${h}px`);
      onResize?.();
    },
    onEnd() {
      if (w && h) {
        store.setItem(wKey, `${w}px`);
        store.setItem(hKey, `${h}px`);
      }
    },
    onReset() {
      modal.classList.remove('user-sized');
      store.removeItem(wKey);
      store.removeItem(hKey);
      onResize?.();
    },
  });
  modal.appendChild(handle);
}

function createResizeGrip({ onReset, ...drag }) {
  const handle = document.createElement('div');
  handle.className = 'modal-resize-handle';
  handle.title = 'Drag to resize · double-click to reset';
  _initDragResize(handle, drag);
  handle.addEventListener('dblclick', onReset);
  return handle;
}

const MODAL_ZOOM_KEY = 'modal-zoom';
const SHOW_ZOOM_KEY = 'show-zoom';
const ZOOM_MIN = 0.7;
const ZOOM_MAX = 2.0;
let modalZoom = readZoom(MODAL_ZOOM_KEY);
let showZoom = readZoom(SHOW_ZOOM_KEY);
// By origin; a site that is not in it is at 100%. The server keeps it (lib/page-zoom.js).
let pageZooms = new Map();
const pageZoomTimers = new Map();
const PAGE_ZOOM_SAVE_MS = 300;

function clampZoom(v, min = ZOOM_MIN, max = ZOOM_MAX) {
  return Math.min(max, Math.max(min, v));
}

function readZoom(key, min, max) {
  return clampZoom(Number.parseFloat(store.getItem(key)) || 1, min, max);
}

function zoomLabel(z) {
  return `${Math.round(z * 100)}%`;
}

function nextZoom(z, delta, min, max) {
  return delta === 0 ? 1 : clampZoom(Math.round((z + delta) * 10) / 10, min, max);
}

// delta 0 resets to 100%. At a limit it returns z as is; else it saves and toasts the new zoom.
function stepZoom(z, delta, key, label, min, max) {
  const next = nextZoom(z, delta, min, max);
  if (next === z && delta !== 0) return z;
  store.setItem(key, String(next));
  showToast(`${label} ${zoomLabel(next)}`);
  return next;
}

function applyModalZoom() {
  document.documentElement.style.setProperty('--modal-zoom', String(modalZoom));
  postToShowFrames(() => ({ type: `${SHOW_MSG}zoom`, z: modalZoom }), document.querySelectorAll(TEXT_ZOOM_FRAMES));
}

function adjustModalZoom(delta) {
  modalZoom = stepZoom(modalZoom, delta, MODAL_ZOOM_KEY, 'Text');
  applyModalZoom();
}

// URL and app panes keep a zoom for each site: a web page wants another scale than the board's text.
const siteOfFrame = (frame) => URL.parse(frame.src)?.origin;

function applyPageZoom(frame) {
  const zoom = pageZooms.get(siteOfFrame(frame)) ?? 1;
  frame.style.setProperty('--url-zoom', String(zoom));
  frame.parentElement.querySelector('.pane-zoom-val').textContent = zoomLabel(zoom);
}

function adjustPageZoom(view, delta) {
  const site = siteOfFrame(view.querySelector('.pane-url-frame'));
  const zoom = pageZooms.get(site) ?? 1;
  const next = nextZoom(zoom, delta);
  if (next === zoom && delta !== 0) return;
  pageZooms.set(site, next);
  showToast(`Page ${zoomLabel(next)}`);
  clearTimeout(pageZoomTimers.get(site));
  pageZoomTimers.set(
    site,
    setTimeout(() => savePageZoom(site), PAGE_ZOOM_SAVE_MS),
  );
  for (const frame of urlPaneFrames()) if (siteOfFrame(frame) === site) applyPageZoom(frame);
}

async function savePageZoom(origin) {
  pageZoomTimers.delete(origin);
  let error;
  try {
    const res = await api('/api/config/page-zoom', { method: 'POST', body: { origin, zoom: pageZooms.get(origin) } });
    // A server from before this route: the zoom holds until a reload.
    if (res.ok || res.status === 404) return;
    error = (await res.json().catch(() => null))?.error || `HTTP ${res.status}`;
  } catch (e) {
    error = e.message;
  }
  showToast(`Page zoom not saved (${error})`, 'error');
}

// The show card above the terminal keeps its own text zoom: it sits beside a pane, so one
// shared scale would resize both.
function applyShowZoom() {
  document.documentElement.style.setProperty('--show-zoom', String(showZoom));
  postToShowFrames(() => ({ type: `${SHOW_MSG}zoom`, z: showZoom }), [showState.frame]);
}

function adjustShowZoom(delta) {
  showZoom = stepZoom(showZoom, delta, SHOW_ZOOM_KEY, 'Card text');
  applyShowZoom();
}

// The markup decides what scales: `.modal-zoomable` marks a modal's reading
// surface, and style.css hangs the zoom on that same class. Confirm dialogs
// carry no such body — nothing there is worth enlarging. Page Up and Page Down
// scroll from that class too (pageTopModal).
function isZoomableModalOpen() {
  return document.querySelector('.modal-overlay.visible .modal-zoomable') !== null;
}

// Tab moves between the controls of these, where elsewhere it switches the focus zone.
const TAB_SURFACES =
  '#detail-panel, #filter-menu, .kanbot-popover, #ask-modal, #show-card, #dock-addon, #dock-rail, #terminal-prompt, #message-panel, #toast, .review-panel';

// Only the two ends wrap. The browser does the steps between, because a script cannot move focus
// to the first or last field inside a sandboxed frame.
function loopTab(e, root) {
  if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey) return;
  const stops = [...root.querySelectorAll('textarea, input, button')].filter((el) => el.checkVisibility());
  const first = stops[0];
  const last = stops.at(-1);
  const [from, to] = e.shiftKey ? [first, last] : [last, first];
  if (e.target !== from) return;
  e.preventDefault();
  to.focus();
}

function isAnyModalOpen() {
  return document.querySelector('.modal-overlay.visible') !== null;
}

// The zoom the keys change, or null. An open modal owns the keys even when it has nothing to scale.
function zoomTarget() {
  if (isAnyModalOpen()) {
    if (topModalId() === 'agent-views-modal') return adjustAgentZoom;
    return isZoomableModalOpen() ? adjustModalZoom : null;
  }
  if (isAskOnScreen()) return adjustModalZoom;
  if (isShowCardFocused()) return adjustShowZoom;
  const view = activePaneView();
  if (view?.querySelector('.pane-url-frame')) return (delta) => adjustPageZoom(view, delta);
  return view?.querySelector('.modal-zoomable') ? adjustModalZoom : null;
}

const ZOOM_KEYS = { '+': 0.1, '=': 0.1, NumpadAdd: 0.1, '-': -0.1, _: -0.1, NumpadSubtract: -0.1, 0: 0, Numpad0: 0 };

function zoomDelta(e) {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return undefined;
  return ZOOM_KEYS[e.key] ?? ZOOM_KEYS[e.code];
}

let _toastTimer = null;
//#endregion

//#region TOAST
// `action` ({label, onClick}) adds a button and keeps the toast up long enough to reach it.
function showToast(msg, type, action, hint) {
  const el = document.getElementById('toast');
  clearTimeout(_toastTimer);
  el.style.transition = 'none';
  el.classList.remove('visible', 'toast-success', 'toast-error', 'toast-info', 'has-action');
  void el.offsetHeight;
  el.style.transition = '';
  if (hint) {
    const text = document.createElement('div');
    const hintEl = document.createElement('div');
    hintEl.className = 'toast-hint';
    hintEl.textContent = hint;
    text.append(msg, hintEl);
    el.replaceChildren(text);
  } else el.textContent = msg;
  const hide = () => el.classList.remove('visible', 'has-action');
  for (const a of action ? [].concat(action) : []) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = a.label;
    btn.addEventListener('click', () => {
      hide();
      a.onClick();
    });
    el.append(btn);
    el.classList.add('has-action');
  }
  if (type) el.classList.add(`toast-${type}`);
  el.classList.add('visible');
  _toastTimer = setTimeout(hide, action ? 8000 : 2000);
}

function sendMessageAddress(peerName) {
  return `SendMessage(${peerName})`;
}

async function copyText(text, what, okMsg = `Copied ${what}`) {
  const ok = await navigator.clipboard.writeText(text).then(
    () => true,
    () => false,
  );
  if (!ok) showToast(`Failed to copy ${what}`, 'error');
  else if (okMsg) showToast(okMsg, 'success');
  return ok;
}

async function copyWithFeedback(text, btn) {
  if (btn.dataset.copying) return;
  try {
    await navigator.clipboard.writeText(text);
    btn.dataset.copying = '1';
    const svg = btn.innerHTML;
    btn.innerHTML = ICON_CHECKMARK;
    setTimeout(() => {
      btn.innerHTML = svg;
      delete btn.dataset.copying;
    }, 1500);
  } catch (e) {
    console.error('Failed to copy:', e);
    showToast('Failed to copy', 'error');
  }
}

//#endregion

//#region TOOL_RENDERING
const PROTOCOL_SKIP_KEYS = new Set(['type', 'from', 'timestamp', 'paneId', 'backendType']);
function renderProtocolDetail(data) {
  if (!data || typeof data !== 'object') return '';
  const typeBadge = data.type
    ? `<span class="protocol-type-badge">${escapeHtml(data.type.replace(/_/g, ' '))}</span>`
    : '';
  const fields = Object.entries(data)
    .filter(([k]) => !PROTOCOL_SKIP_KEYS.has(k))
    .map(([k, v]) => {
      const label = escapeHtml(
        k
          .replace(/([A-Z])/g, ' $1')
          .replace(/_/g, ' ')
          .trim()
          .toLowerCase(),
      );
      let val;
      if (typeof v === 'boolean') {
        val = `<span class="protocol-bool protocol-bool-${v}">${v ? 'yes' : 'no'}</span>`;
      } else if (v == null) {
        val = `<span style="color:var(--text-muted)">null</span>`;
      } else {
        val = escapeHtml(String(v));
      }
      return `<div class="protocol-field"><span class="protocol-field-key">${label}</span>${val}</div>`;
    });
  return `<div class="protocol-detail">${typeBadge}${fields.length ? `<div class="protocol-fields">${fields.join('')}</div>` : ''}</div>`;
}

const TASK_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TaskGet', 'TaskList']);
const TASK_STATUS_COLORS = {
  pending: 'var(--text-muted)',
  in_progress: 'var(--info)',
  completed: 'var(--success)',
  deleted: 'var(--danger)',
};
function formatTaskStatusBadge(status) {
  const color = TASK_STATUS_COLORS[status] || 'var(--text-muted)';
  return `<span style="color:${color};font-weight:600;text-transform:uppercase;font-size:0.85em">${escapeHtml(status)}</span>`;
}
function formatTaskToolDetail(params) {
  if (!params) return '';
  const parts = [];
  if (params.taskId) {
    const id = String(params.taskId).replace(/^#/, '');
    parts.push(`<span style="color:var(--text-muted)">#${escapeHtml(id)}</span>`);
  }
  if (params.status) parts.push(formatTaskStatusBadge(params.status));
  if (params.subject) parts.push(`<span style="color:var(--text-secondary)">${escapeHtml(params.subject)}</span>`);
  return parts.length ? ` ${parts.join(' ')}` : '';
}
function getToolDetail(tool, params, detail) {
  if (TASK_TOOLS.has(tool)) return formatTaskToolDetail(params);
  if (tool === 'ReportFindings') return formatFindingsToolDetail(params);
  if (!detail) return '';
  let extra = '';
  if (tool === 'Read' && params) {
    const parts = [];
    if (params.offset) parts.push(`L${params.offset}`);
    if (params.limit) parts.push(`+${params.limit}`);
    if (parts.length) extra = ` <span style="color:var(--text-muted)">${parts.join(' ')}</span>`;
  }
  return ` <span style="color:var(--text-secondary)">${escapeHtml(detail)}</span>${extra}`;
}
function renderTaskResult(toolResult) {
  if (!toolResult) return '';
  const lines = sanitizeOutput(toolResult).trim().split('\n');
  const fields = [];
  for (const line of lines) {
    const m = line.match(/^([A-Za-z #]+):\s*(.+)$/);
    if (m) fields.push([m[1].trim(), m[2].trim()]);
  }
  if (!fields.length) return '';
  const title = fields.find(([k]) => /^Task/.test(k));
  const status = fields.find(([k]) => k === 'Status');
  const rest = fields.filter(([k]) => !/^Task/.test(k) && k !== 'Status');
  let html = '<div class="protocol-detail">';
  if (title) html += `<span class="protocol-type-badge">${escapeHtml(title[1])}</span>`;
  if (status) html += `<span style="display:inline-block;margin-bottom:6px">${formatTaskStatusBadge(status[1])}</span>`;
  if (rest.length) {
    html += '<div class="protocol-fields">';
    for (const [k, v] of rest) {
      html += `<div class="protocol-field"><span class="protocol-field-key">${escapeHtml(k.toLowerCase())}</span>${escapeHtml(v)}</div>`;
    }
    html += '</div>';
  }
  return `${html}</div>`;
}

function renderAnswerPayloadHtml(answerPayload) {
  if (!answerPayload?.answers || typeof answerPayload.answers !== 'object') return '';
  const qs = Array.isArray(answerPayload.questions) ? answerPayload.questions : [];
  const findOptionDesc = (qText, label) => {
    const q = qs.find((x) => x && x.question === qText);
    if (!q || !Array.isArray(q.options)) return null;
    const opt = q.options.find((o) => o && o.label === label);
    return opt?.description ? opt.description : null;
  };
  const rows = Object.entries(answerPayload.answers)
    .map(([q, a]) => {
      const ansList = Array.isArray(a) ? a : [a];
      const items = ansList
        .map((label) => {
          const desc = findOptionDesc(q, label);
          const descHtml = desc ? ` <span style="color:var(--text-muted)">— ${escapeHtml(desc)}</span>` : '';
          return `<li><span style="font-weight:600">${escapeHtml(String(label))}</span>${descHtml}</li>`;
        })
        .join('');
      return `<div style="margin-top:6px">
      <div class="tool-detail-label">${escapeHtml(q)}</div>
      <ul style="margin:2px 0 0 16px;padding:0">${items}</ul>
    </div>`;
    })
    .join('');
  return `<div class="tool-detail-section-wide">
    <div class="tool-detail-heading">Answers</div>
    ${rows}
  </div>`;
}

//#region FINDINGS
const FINDING_VERDICT_COLORS = {
  CONFIRMED: 'var(--danger)',
  PLAUSIBLE: 'var(--warning)',
};
const FINDING_OUTCOME_COLORS = {
  fixed: 'var(--success)',
  no_change_needed: 'var(--info)',
  skipped: 'var(--text-muted)',
};
function findingBadge(label, color) {
  return `<span class="finding-badge" style="color:${color}">${escapeHtml(label)}</span>`;
}
function formatFindingsToolDetail(params) {
  const findings = Array.isArray(params?.findings) ? params.findings : [];
  const parts = [
    `<span style="color:var(--text-secondary)">${findings.length} finding${findings.length === 1 ? '' : 's'}</span>`,
  ];
  const confirmed = findings.filter((f) => f && f.verdict === 'CONFIRMED').length;
  const plausible = findings.filter((f) => f && f.verdict === 'PLAUSIBLE').length;
  if (confirmed) parts.push(`<span style="color:${FINDING_VERDICT_COLORS.CONFIRMED}">${confirmed} confirmed</span>`);
  if (plausible) parts.push(`<span style="color:${FINDING_VERDICT_COLORS.PLAUSIBLE}">${plausible} plausible</span>`);
  if (params?.level) parts.push(findingBadge(params.level, 'var(--text-muted)'));
  return ` ${parts.join(' <span style="color:var(--text-muted)">·</span> ')}`;
}
function renderFindingsReport(params, toolResult) {
  const findings = Array.isArray(params?.findings) ? params.findings : [];
  let html = '<div class="protocol-detail findings-report">';
  html += `<span class="protocol-type-badge">${findings.length} finding${findings.length === 1 ? '' : 's'}</span>`;
  if (params?.level) html += ` ${findingBadge(`level: ${params.level}`, 'var(--text-muted)')}`;
  if (!findings.length) {
    html += '<div class="finding-scenario">No findings survived verification.</div>';
  } else {
    html += '<div class="findings-list">';
    findings.forEach((f, i) => {
      if (!f || typeof f !== 'object') return;
      const badges = [];
      if (f.verdict && FINDING_VERDICT_COLORS[f.verdict]) {
        badges.push(findingBadge(f.verdict, FINDING_VERDICT_COLORS[f.verdict]));
      }
      if (f.outcome && FINDING_OUTCOME_COLORS[f.outcome]) {
        badges.push(findingBadge(f.outcome.replace(/_/g, ' '), FINDING_OUTCOME_COLORS[f.outcome]));
      }
      const loc = f.file ? `${f.file}${f.line != null ? `:${f.line}` : ''}` : '';
      html += `<div class="finding-card">
          <span class="finding-rank">${i + 1}</span>
          <div class="finding-main">
            ${badges.length || loc ? `<div class="finding-badges">${badges.join('')}${loc ? `<span class="finding-file">${escapeHtml(loc)}</span>` : ''}</div>` : ''}
            ${f.summary ? `<div class="finding-summary">${escapeHtml(f.summary)}</div>` : ''}
            ${f.failure_scenario ? `<div class="finding-scenario">${escapeHtml(f.failure_scenario)}</div>` : ''}
          </div>
        </div>`;
    });
    html += '</div>';
  }
  if (toolResult) html += `<div class="findings-result-note">${sanitizeOutputHtml(toolResult.trim())}</div>`;
  return `${html}</div>`;
}
//#endregion

function renderToolParamsHtml(params) {
  if (!params) return '';
  const BLOCK_KEYS = new Set(['old_string', 'new_string', 'content', 'contentFull', 'plan']);
  const badges = [],
    blocks = [],
    jsonBlocks = [];
  for (const [k, v] of Object.entries(params)) {
    if (BLOCK_KEYS.has(k)) continue;
    // Skip sibling `<k>Full` entries — they're used as expand targets, not
    // rendered as their own field. Only treat it as a sibling when the
    // trimmed key holds a server-truncated string (ends with the truncation
    // marker), otherwise a real param that happens to end in "Full" would
    // disappear.
    if (k.endsWith('Full')) {
      const baseKey = k.slice(0, -4);
      const base = params[baseKey];
      if (typeof base === 'string' && base.endsWith('... (truncated)') && typeof v === 'string') {
        continue;
      }
    }
    if (v !== null && typeof v === 'object') {
      let pretty;
      try {
        pretty = JSON.stringify(v, null, 2);
      } catch (_) {
        pretty = String(v);
      }
      if (pretty.length > CONTENT_TRUNCATE_MAX) {
        pretty = `${pretty.slice(0, CONTENT_TRUNCATE_MAX)}\n... (truncated)`;
      }
      jsonBlocks.push({ k, pretty });
      continue;
    }
    const display = typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v);
    if (display.length > 60) {
      const fullKey = `${k}Full`;
      const full = typeof params[fullKey] === 'string' ? params[fullKey] : null;
      blocks.push({ k, display, full });
    } else {
      badges.push(
        `<span style="display:inline-flex;align-items:center;gap:3px;padding:1px 6px;border-radius:3px;background:var(--bg-hover);font-size:0.75rem"><span style="color:var(--text-muted)">${escapeHtml(k)}:</span> ${escapeHtml(display)}</span>`,
      );
    }
  }
  let html = '';
  if (badges.length) html += `<div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:4px">${badges.join('')}</div>`;
  for (const { k, display, full } of blocks) {
    let suffix = '';
    if (full && full.length > display.length) {
      const toggle = makeExpandToggle(escapeHtml(display), escapeHtml(full), { fontSize: '0.75rem' });
      suffix = ` ${toggle.btn}${toggle.full}`;
    }
    html += `<div style="margin-top:6px;font-size:0.75rem"><span style="color:var(--text-muted)">${escapeHtml(k)}:</span> <span style="word-break:break-all">${escapeHtml(display)}</span>${suffix}</div>`;
  }
  for (const { k, pretty } of jsonBlocks) {
    html += `<div class="tool-detail-section">
          <div class="tool-detail-label">${escapeHtml(k)}</div>
          <pre class="${TINTED_PRE_CLASS} tool-detail-pre-scroll" style="font-size:0.75rem">${escapeHtml(pretty)}</pre>
        </div>`;
  }
  if (params.old_string || params.new_string) {
    html += `<div class="tool-detail-section">`;
    if (params.old_string) {
      html += `<div class="tool-detail-label">old_string</div>
            <pre class="${TINTED_PRE_CLASS} msg-detail-pre-old">${escapeHtml(params.old_string)}</pre>`;
    }
    if (params.new_string) {
      html += `<div class="tool-detail-label" style="margin-top:6px">new_string</div>
            <pre class="${TINTED_PRE_CLASS} msg-detail-pre-new">${escapeHtml(params.new_string)}</pre>`;
    }
    html += `</div>`;
  }
  if (params.content) {
    // params.contentFull is set by the server when the truncated `content`
    // ends with `... (truncated)`. Fall back to params.content otherwise so
    // small writes render as before.
    const fullContent = params.contentFull || params.content;
    const isTruncated = !!params.contentFull || params.content.length > CONTENT_TRUNCATE_MAX;
    const marker = '\n... (truncated)';
    let code = params.content.slice(0, CONTENT_TRUNCATE_MAX);
    if (code.endsWith(marker)) code = code.slice(0, -marker.length);
    const lang = langOfPath(params.file_path);
    const truncHtml = (highlightCode(code, lang) ?? escapeHtml(code)) + (isTruncated ? escapeHtml(marker) : '');
    let writeMoreBtn = '',
      fullBlock = '';
    if (isTruncated) {
      const toggle = makeExpandToggle(truncHtml, escapeHtml(fullContent), {
        fontSize: '0.75rem',
        maxHeight: '500px',
        tinted: true,
        highlightLang: lang,
      });
      writeMoreBtn = ` ${toggle.btn}`;
      fullBlock = toggle.full;
    }
    html += `<div class="tool-detail-section">
          <div class="tool-detail-label">content${writeMoreBtn}</div>
          <pre class="${TINTED_PRE_CLASS} tool-detail-pre-scroll">${truncHtml}</pre>
          ${fullBlock}
        </div>`;
  }
  if (params.plan) {
    html += `<div class="tool-detail-section">
          <div class="tool-detail-label" style="margin-bottom:4px">Plan</div>
          <div class="markdown-body">${renderMarkdown(params.plan)}</div>
        </div>`;
  }
  return html;
}

// Strip cat -n style line number prefix (e.g. "   1→" or "   1\t") from tool output
function stripLineNumbers(text) {
  return text.replace(/^ *\d+[→\t]/gm, '');
}

// The two entry points for raw tool output: plain text (clipboard, field
// parsing) and HTML (any pane that renders it, where ANSI becomes colour).
function sanitizeOutput(text) {
  return typeof text === 'string' ? stripAnsi(stripLineNumbers(text)) : text;
}

function sanitizeOutputHtml(text) {
  return typeof text === 'string' ? ansiToHtml(stripLineNumbers(text)) : '';
}

function toolOutputHtml(text) {
  if (typeof text === 'string' && text.length <= HLJS_MAX_CHARS && /^\s*[[{]/.test(text)) {
    try {
      const pretty = JSON.stringify(JSON.parse(text), null, 2);
      if (typeof hljs === 'undefined' || !hljs.getLanguage('json')) return escapeHtml(pretty);
      return `<code class="hljs language-json">${hljs.highlight(pretty, { language: 'json' }).value}</code>`;
    } catch (_) {}
  }
  return sanitizeOutputHtml(text);
}

// Strings and comments share one pass, so the apostrophe in "# don't" does not open a string.
function highlightBash(escaped) {
  return escaped
    .replace(/(&#39;[\s\S]*?&#39;|&quot;[\s\S]*?&quot;)|^(\s*)(#.*)$/gm, (_, str, indent, comment) =>
      str ? `<span class="hljs-string">${str}</span>` : `${indent}<span class="hljs-comment">${comment}</span>`,
    )
    .replace(
      /\b(if|then|else|elif|fi|for|do|done|while|until|case|esac|function|return|in|select)\b/g,
      '<span class="hljs-keyword">$1</span>',
    )
    .replace(
      /\b(echo|cd|ls|cat|grep|awk|sed|rm|cp|mv|mkdir|chmod|chown|export|source|exit|test|read|printf|set|unset|eval|exec|trap|wait|kill|sudo|apt|npm|npx|git|docker|curl|wget|pip|python|node|make|dotnet)\b/g,
      '<span class="hljs-built_in">$1</span>',
    )
    .replace(/(\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*)/g, '<span class="hljs-variable">$1</span>')
    .replace(/((?:^|\s)(?:&amp;&amp;|\|\||[|;])(?:\s|$))/g, '<span style="font-weight:bold">$1</span>');
}

const TINTED_PRE_CLASS = 'msg-detail-pre msg-detail-pre-tinted';
let _expandIdCounter = 0;
function _applyExpandToggle(btn, fullEl) {
  const truncEl = btn.parentElement.nextElementSibling;
  const expand = fullEl.style.display === 'none';
  // The full text is highlighted on first expand, so opening a message with a large Write stays fast.
  if (expand && fullEl.dataset.hlLang) {
    const html = highlightCode(fullEl.textContent, fullEl.dataset.hlLang);
    if (html) fullEl.innerHTML = html;
    delete fullEl.dataset.hlLang;
  }
  fullEl.style.display = expand ? 'block' : 'none';
  if (truncEl) truncEl.style.display = expand ? 'none' : 'block';
  btn.textContent = expand ? 'Show less' : 'Show more';
  const panel = btn.closest('.message-panel');
  if (panel) panel.classList.toggle('msg-expanded-wide', expand);
  const modal = btn.closest('.modal');
  // A user-dragged size is an explicit choice — don't widen over it.
  if (modal && !modal.classList.contains('user-sized')) _setModalWidth(modal, 'Expand', expand, '60vw', '60vw');
}
function _toggleExpand(btn) {
  const f = document.getElementById(btn.dataset.expandId);
  if (f) _applyExpandToggle(btn, f);
}
function makeExpandToggle(_truncatedHtml, fullHtml, opts = {}) {
  const id = `expand-${++_expandIdCounter}`;
  const fontSize = opts.fontSize || '0.8rem';
  const maxHeight = opts.maxHeight || '';
  const cls = opts.tinted ? TINTED_PRE_CLASS : 'msg-detail-pre';
  const btn = `<button data-expand-id="${id}" onclick="_toggleExpand(this)" class="expand-toggle-btn" style="font-size:${fontSize}">Show more</button>`;
  const mhStyle = maxHeight ? `max-height:${maxHeight};` : '';
  const hl = opts.highlightLang ? ` data-hl-lang="${escapeHtml(opts.highlightLang)}"` : '';
  const full = `<pre id="${id}" class="${cls}"${hl} style="${mhStyle}overflow:auto;display:none">${fullHtml}</pre>`;
  return { btn, full };
}

function autoSizeModal(modal, body) {
  if (modal.classList.contains('fullscreen') || modal.classList.contains('user-sized')) return;
  modal.style.maxWidth = '';
  modal.classList.remove('has-mermaid');
  const hasMermaid = body.querySelector('pre.mermaid') !== null;
  if (hasMermaid) {
    modal.classList.add('has-mermaid');
    return;
  }
  const hasTable = body.querySelector('table') !== null;
  const hasPre = body.querySelector('pre') !== null;
  // hasPre is already computed and short-circuits the textContent walk, which is
  // no longer cheap now that colourised output puts thousands of spans in there.
  const desired = hasTable ? 1100 : hasPre || body.textContent.length > 2000 ? 960 : 860;
  const style = getComputedStyle(modal);
  const current = (parseFloat(style.maxWidth) || 0) - (parseFloat(style.getPropertyValue('--review-extra')) || 0);
  if (desired > current) modal.style.maxWidth = `calc(${desired}px + var(--review-extra, 0px))`;
}

function renderToolResultHtml(m) {
  const { toolResult, toolResultTruncated: isTruncated, toolUseId } = m;
  if (!toolResult) return '';
  const escaped = toolOutputHtml(toolResult);
  let truncLabel = '',
    fullBlock = '';
  if (isTruncated && toolUseId) {
    const id = `expand-${++_expandIdCounter}`;
    const { sessionId = '', agentId = '' } = m.toolResultSource || {};
    truncLabel = `<button data-expand-id="${id}" data-tool-use-id="${escapeHtml(toolUseId)}" data-session-id="${escapeHtml(sessionId)}" data-agent-id="${escapeHtml(agentId)}" onclick="_toggleToolResultExpand(this)" class="expand-toggle-btn" style="font-size:0.8rem">Show more</button>`;
    fullBlock = `<pre id="${id}" class="msg-detail-pre" style="overflow:auto;display:none"></pre>`;
  } else if (isTruncated) {
    truncLabel = '<span style="color:var(--text-muted);font-size:0.8rem;margin-left:6px">(truncated)</span>';
  }
  return `<div class="tool-detail-section-wide">
        <div class="tool-detail-heading">Output${truncLabel}</div>
        <pre class="msg-detail-pre" style="overflow:auto">${escaped}</pre>
        ${fullBlock}
      </div>`;
}

// Render base64 images returned by a tool (e.g. a Read on a .png) so the user
// can see what the agent saw, mirroring how user-attached images are shown.
function renderToolResultImagesHtml(count, toolUseId) {
  if (!count || !currentSessionId || !toolUseId) return '';
  const sid = encodeURIComponent(currentSessionId);
  const tid = encodeURIComponent(toolUseId);
  const imgs = Array.from({ length: count }, (_, i) =>
    attachImageTag(`/api/sessions/${sid}/tool-result-image/${tid}/${i}`, 'tool result image'),
  ).join('');
  return attachImageSection('Image output', imgs);
}

async function fetchFullToolResult(toolUseId, source) {
  const sessionId = source?.sessionId || currentSessionId;
  const r = await api(
    source?.agentId
      ? apiPath`/api/sessions/${sessionId}/agents/${source.agentId}/tool-result/${toolUseId}`
      : apiPath`/api/sessions/${sessionId}/tool-result/${toolUseId}`,
  );
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()).content;
}

async function _toggleToolResultExpand(btn) {
  const f = document.getElementById(btn.dataset.expandId);
  if (!f) return;
  if (!btn.dataset.loaded) {
    if (!btn.dataset.toolUseId) return;
    btn.disabled = true;
    btn.textContent = 'Loading…';
    try {
      f.innerHTML = toolOutputHtml(await fetchFullToolResult(btn.dataset.toolUseId, btn.dataset));
      btn.dataset.loaded = '1';
    } catch (_e) {
      btn.textContent = 'Show more';
      btn.disabled = false;
      showToast('Failed to load full output', 'error');
      return;
    }
    btn.disabled = false;
  }
  _applyExpandToggle(btn, f);
}

const OUTPUT_CUT_TOAST = 'Could not load the full output, so the text is cut off';

// `cut` is true when the full output did not load and `output` is the short one.
async function loadToolOutput(m) {
  if (!m.toolResultTruncated) return { output: m.toolResult, cut: false };
  try {
    return { output: await fetchFullToolResult(m.toolUseId, m.toolResultSource), cut: false };
  } catch {
    return { output: m.toolResult, cut: true };
  }
}

async function getMessageDisplayContent(m) {
  if (m.type !== 'tool_use') return { content: m.compactSummary || stripAnsi(m.fullText || m.text), cut: false };
  const { output, cut } = await loadToolOutput(m);
  const detail = m.fullDetail || m.detail || '';
  return { content: output ? `${detail}\n\n--- Output ---\n\n${sanitizeOutput(output)}` : detail, cut };
}

function getDetailMsg() {
  if (currentMsgDetailIdx != null) return currentMessages[currentMsgDetailIdx];
  if (currentPinDetailId) return currentPins.find((p) => p.id === currentPinDetailId);
  return null;
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
async function copyMsgToClipboard(btn) {
  const m = getDetailMsg();
  if (!m) return;
  const { content, cut } = await getMessageDisplayContent(m);
  if (cut) showToast(OUTPUT_CUT_TOAST, 'error');
  copyWithFeedback(content, btn);
}

async function postAndToast(url, body, label) {
  try {
    const r = await api(url, { method: 'POST', body });
    showToast(`${r.ok ? 'Opened' : 'Failed to open'} ${label}`, r.ok ? 'success' : 'error');
  } catch (_e) {
    showToast(`Failed to open ${label}`, 'error');
  }
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
async function openMsgInEditor() {
  const m = getDetailMsg();
  if (!m) return;
  // Write/Edit tool calls record the source path — open that directly instead
  // of dumping the rendered modal body into a temp buffer.
  const filePath =
    m.type === 'tool_use' && (m.tool === 'Write' || m.tool === 'Edit')
      ? m.params?.file_path || m.fullDetail || null
      : null;
  if (filePath) {
    postAndToast('/api/open-in-editor', { file: filePath }, 'in editor');
    return;
  }
  const title = m.type === 'tool_use' ? m.tool : m.compactSummary ? 'compact-summary' : m.type;
  const { content, cut } = await getMessageDisplayContent(m);
  await postAndToast('/api/open-in-editor', { content, title }, 'in editor');
  if (cut) showToast(OUTPUT_CUT_TOAST, 'error');
}

function formatDuration(ms) {
  if (!ms) return '0s';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

//#endregion

//#region AGENTS
function agentTypeParts(a) {
  const raw = a.type || 'unknown';
  const colonIdx = raw.indexOf(':');
  return colonIdx > 0
    ? { raw, ns: raw.substring(0, colonIdx + 1), name: raw.substring(colonIdx + 1) }
    : { raw, ns: '', name: raw };
}

function agentTaskText(a) {
  if (a.description) return a.description;
  const prompt = stripAnsi(stripTeammateWrapper((a.prompt || '').trim())).replace(/[\r\n]+/g, ' ');
  return prompt || agentTypeParts(a).name;
}

function agentElapsed(a, now) {
  return a.status === 'stopped' && a.stoppedAt
    ? new Date(a.stoppedAt).getTime() - new Date(a.startedAt || a.stoppedAt).getTime()
    : now - agentStart(a);
}

function agentIdentHtml(a) {
  const { raw, ns, name } = agentTypeParts(a);
  const fullModel = agentModel(a);
  const model = shortModelName(fullModel);
  const modelHtml = model
    ? `<span class="agent-card-model" title="${escapeHtml(fullModel)}">${escapeHtml(model)}</span><span class="agent-ident-sep">·</span>`
    : '';
  return `${modelHtml}<span class="agent-type-name" title="${escapeHtml(raw)}">${ns ? `<span class="agent-type-ns">${escapeHtml(ns)}</span>` : ''}${escapeHtml(name)}</span>`;
}

// The count names every running agent; the rows stop at ZEN_AGENTS_MAX, and the Agents Log
// below the board lists the rest.
function zenAgentsHtml(active) {
  if (!active.length) return '';
  const rows = active.slice(0, ZEN_AGENTS_MAX).map((a) => {
    const task = truncateAtWord(agentTaskText(a), 200);
    return `<button type="button" class="zen-agent" title="${escapeHtml(task)}" onclick="showAgentModal('${escAttrJs(a.agentId)}')">
      <span class="agent-dot active"></span>
      <span class="zen-agent-text"><span class="zen-agent-task">${escapeHtml(task)}</span><span class="agent-ident-row">${agentIdentHtml(a)}</span></span>
      <span class="zen-agent-time"></span>
    </button>`;
  });
  return `<div class="panel-section-header"><span>Agents</span><span class="panel-section-count">${active.length}</span></div>${rows.join('')}`;
}

// The 1 s duration tick calls this. Rewriting the rows each time would drop the focus of a row,
// so the rows are rewritten only when they change and the times are set in place.
function renderZenAgents(agents) {
  const el = zenMode && sessionsList.querySelector('.zen-agents');
  if (!el) return;
  const active = agents.filter((a) => a.status === 'active');
  const running = currentBackground.filter((t) => !t.endedAt);
  const html = zenAgentsHtml(active) + zenBackgroundHtml(running);
  if (html !== el.dataset.shape) {
    el.dataset.shape = html;
    el.innerHTML = html;
  }
  const now = Date.now();
  const elapsed = [
    ...active.slice(0, ZEN_AGENTS_MAX).map((a) => agentElapsed(a, now)),
    ...running.slice(0, ZEN_AGENTS_MAX).map((t) => now - Date.parse(t.startedAt)),
  ];
  el.querySelectorAll('.zen-agent-time').forEach((t, i) => {
    t.textContent = formatDuration(elapsed[i]);
  });
}

// Filter shutdown ghosts: for same-type agents, keep if they overlapped (parallel)
// or started >30s after previous stopped (legitimate re-spawn). Filter the rest.
function visibleAgents() {
  const byType = {};
  for (const a of currentAgents) {
    const groupKey = a.agentName || a.type;
    if (!byType[groupKey]) byType[groupKey] = [];
    byType[groupKey].push(a);
  }
  const filtered = [];
  for (const group of Object.values(byType)) {
    group.sort((a, b) => new Date(a.startedAt || 0) - new Date(b.startedAt || 0));
    filtered.push(group[0]);
    let maxStop = group[0].stoppedAt ? new Date(group[0].stoppedAt).getTime() : Infinity;
    for (let i = 1; i < group.length; i++) {
      const cur = group[i];
      const hasContent = cur.prompt || cur.lastMessage;
      const curStart = new Date(cur.startedAt || 0).getTime();
      const overlapped = curStart < maxStop;
      const reSpawn = curStart - maxStop > 30000;
      const isActive = cur.status === 'active' || cur.status === 'idle';
      if (overlapped || reSpawn || isActive || hasContent) filtered.push(cur);
      const curStop = cur.stoppedAt ? new Date(cur.stoppedAt).getTime() : Infinity;
      if (curStop > maxStop) maxStop = curStop;
    }
  }
  // Sort: active/idle first, then by updatedAt desc
  return filtered.sort(
    (a, b) =>
      (AGENT_STATUS_ORDER[a.status] ?? 2) - (AGENT_STATUS_ORDER[b.status] ?? 2) ||
      new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0),
  );
}

const BACKGROUND_KINDS = {
  shell: { name: 'Background shell', icon: ICON_TERMINAL },
  monitor: {
    name: 'Monitor',
    icon: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>',
  },
};

const AGENT_STATUS_ORDER = { active: 0, idle: 1, stopped: 2 };

function visibleBackground(now) {
  return currentBackground.filter((t) => !t.endedAt || now - Date.parse(t.endedAt) < BACKGROUND_KEEP_MS);
}

const backgroundKind = (t) => BACKGROUND_KINDS[t.kind] || BACKGROUND_KINDS.shell;
const backgroundLabel = (t) => t.description || t.command || backgroundKind(t).name;
const backgroundKindHtml = (t) =>
  `<span class="background-kind">${backgroundKind(t).icon}${backgroundKind(t).name}</span>`;
const backgroundClickAttr = (t) => (t.outputFile ? ` onclick="openBackgroundOutput('${escAttrJs(t.taskId)}')"` : '');

function backgroundStatusRowHtml(t, now) {
  const running = !t.endedAt;
  const status = running ? 'running' : t.status === 'completed' ? 'done' : t.status;
  const elapsed = (running ? now : Date.parse(t.endedAt)) - Date.parse(t.startedAt);
  return `<span class="agent-status"><span class="agent-dot ${running ? 'active' : 'stopped'}"></span>${escapeHtml(status)}</span><span class="agent-duration">${formatDuration(elapsed)}</span>`;
}

// The output file holds only what the task printed, so the modal shows the task above it.
// biome-ignore lint/correctness/noUnusedVariables: used in HTML
async function openBackgroundOutput(taskId) {
  const t = currentBackground.find((x) => x.taskId === taskId);
  if (!t?.outputFile || !(await openPreviewByPath(t.outputFile))) return;
  const el = document.getElementById('preview-task');
  el.innerHTML = `<div class="agent-status-row preview-task-meta">${backgroundKindHtml(t)}${backgroundStatusRowHtml(t, Date.now())}</div>
    ${t.description ? `<div class="preview-task-desc">${escapeHtml(t.description)}</div>` : ''}
    ${t.command ? `<div class="preview-task-cmd"><pre class="perm-code">${escapeHtml(t.command)}</pre><button type="button" class="icon-btn" aria-label="Copy command" title="Copy command">${ICON_COPY}</button></div>` : ''}`;
  el.querySelector('.preview-task-cmd button')?.addEventListener('click', (e) =>
    copyWithFeedback(t.command, e.currentTarget),
  );
  el.hidden = false;
}

function zenBackgroundHtml(running) {
  if (!running.length) return '';
  const rows = running.slice(0, ZEN_AGENTS_MAX).map((t) => {
    const label = truncateAtWord(backgroundLabel(t), 200);
    return `<button type="button" class="zen-agent" title="${escapeHtml(t.command || label)}"${backgroundClickAttr(t)}>
      <span class="agent-dot active"></span>
      <span class="zen-agent-text"><span class="zen-agent-task">${escapeHtml(label)}</span><span class="agent-ident-row">${backgroundKindHtml(t)}</span></span>
      <span class="zen-agent-time"></span>
    </button>`;
  });
  return `<div class="panel-section-header"><span>Background</span><span class="panel-section-count">${running.length}</span></div>${rows.join('')}`;
}

function backgroundCardHtml(t, now) {
  const running = !t.endedAt;
  const label = backgroundLabel(t);
  return `<div class="agent-card background-card ${running ? 'active' : 'stopped'}${t.outputFile ? ' has-output' : ''}" title="${escapeHtml(t.command || label)}"${backgroundClickAttr(t)}>
    <div class="agent-task">${escapeHtml(label)}</div>
    <div class="agent-ident-row">${backgroundKindHtml(t)}</div>
    <div class="agent-status-row">${backgroundStatusRowHtml(t, now)}</div>
  </div>`;
}

function agentCardHtml(a, now) {
  const status = agentStatus(a);
  const displayText = agentTaskText(a);
  const nameColor = a.agentName ? resolveNamedColor(a.color) || getOwnerColor(a.agentName) : null;
  const nameBadgeHtml = nameColor
    ? `<span class="task-owner-badge task-owner-badge--compact" style="background:${nameColor.bg};color:${nameColor.color}">${escapeHtml(a.agentName)}</span>`
    : '';
  const selectedClass = a.agentId === currentAgentModalId ? ' selected' : '';
  return `<div class="agent-card ${status}${selectedClass}" data-agent-id="${escapeHtml(a.agentId)}" onclick="showAgentModal('${escAttrJs(a.agentId)}')">
    ${agentLogButton(a.agentId, 'agent-card-log-btn')}
    <div class="agent-task" title="${escapeHtml(displayText)}">${escapeHtml(displayText)}</div>
    <div class="agent-ident-row">${agentIdentHtml(a)}${nameBadgeHtml}</div>
    <div class="agent-status-row"><span class="agent-status"><span class="agent-dot ${status}"></span>${status}</span><span class="agent-duration">${formatDuration(agentElapsed(a, now))}</span></div>
  </div>`;
}

function renderAgentFooter() {
  schedulePublish();
  const footer = document.getElementById('agent-footer');
  const content = document.getElementById('agent-footer-content');
  const label = document.getElementById('agent-footer-label');
  const now = Date.now();
  const agents = visibleAgents();
  const background = visibleBackground(now);
  renderZenAgents(agents);
  renderAgentViews(agents);
  const expanded = footer.classList.contains('expanded');
  const visible = agents.slice(0, expanded ? agentLogLimit : AGENT_LOG_MAX);
  const hidden = agents.length - visible.length;

  const permFresh = isWaitingFresh();
  const backgroundRunning = background.filter((t) => !t.endedAt).length;

  if (visible.length === 0 && !permFresh && !background.length) {
    footer.classList.remove('visible');
    clearInterval(agentDurationInterval);
    agentDurationInterval = null;
    clearInterval(agentPollInterval);
    agentPollInterval = null;
    return;
  }

  footer.classList.add('visible');
  const running = agents.filter((a) => a.status === 'active').length;
  const labelPart = (n, word) => (n ? `<span class="agent-footer-running">· ${n} ${word}</span>` : '');
  label.innerHTML = `Agents log <span class="agent-footer-count">${agents.length}</span>${labelPart(running, 'running')}${labelPart(backgroundRunning, 'in background')}`;

  const permHtml = permFresh
    ? `<button type="button" class="permission-badge" onclick="showWaitingDetail()">${currentWaiting.kind === 'question' ? '❓ Question pending' : currentWaiting.kind === 'plan' ? '📋 Plan pending' : `⏳ Awaiting: ${escapeHtml(currentWaiting.toolName || 'unknown')}`}</button>`
    : '';

  const cards = [
    ...background.map((t) => ({
      rank: t.endedAt ? AGENT_STATUS_ORDER.stopped : AGENT_STATUS_ORDER.active,
      at: Date.parse(t.endedAt || t.startedAt),
      html: backgroundCardHtml(t, now),
    })),
    ...visible.map((a) => ({
      rank: AGENT_STATUS_ORDER[a.status] ?? AGENT_STATUS_ORDER.stopped,
      at: new Date(a.updatedAt || 0).getTime(),
      html: agentCardHtml(a, now),
    })),
  ].sort((a, b) => a.rank - b.rank || b.at - a.at);

  content.innerHTML =
    permHtml +
    cards.map((c) => c.html).join('') +
    (expanded && hidden > 0
      ? `<button type="button" class="agent-footer-more" onclick="showMoreAgents()">Show ${Math.min(hidden, AGENT_LOG_PAGE)} more${hidden > AGENT_LOG_PAGE ? ` <span>of ${hidden}</span>` : ''}</button>`
      : '');
  updateScrollFades(content);

  clearInterval(agentDurationInterval);
  if (backgroundRunning || visible.some((a) => a.status === 'active' || a.status === 'idle')) {
    agentDurationInterval = setInterval(() => isOnScreen() && renderAgentFooter(), 1000);
    if (!agentPollInterval) {
      agentPollInterval = setInterval(() => {
        if (skipOffScreen()) return;
        if (currentSessionId) fetchAgents(currentSessionId);
      }, 3000);
    }
  } else {
    agentDurationInterval = setInterval(() => isOnScreen() && renderAgentFooter(), 10000);
    clearInterval(agentPollInterval);
    agentPollInterval = null;
  }
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function toggleAgentFooter() {
  const footer = document.getElementById('agent-footer');
  store.setItem(agentFooterCollapseKey(), !footer.classList.contains('collapsed'));
  applyAgentFooterCollapsed();
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function toggleAgentFooterExpanded() {
  const footer = document.getElementById('agent-footer');
  const expanded = footer.classList.toggle('expanded');
  agentLogLimit = AGENT_LOG_PAGE;
  if (expanded && footer.classList.contains('collapsed')) {
    store.setItem(agentFooterCollapseKey(), false);
    applyAgentFooterCollapsed();
  }
  document.getElementById('agent-footer-expand').title = expanded ? 'Show fewer agents' : 'Show all agents';
  renderAgentFooter();
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function showMoreAgents() {
  agentLogLimit += AGENT_LOG_PAGE;
  renderAgentFooter();
}

const AGENT_MAP_COL = 260;
const AGENT_MAP_ROW = 44;
const AGENT_MAP_NODE_W = 220;
const AGENT_MAP_NODE_H = 36;
const AGENT_VIEW_KEY = 'agentView';
const AGENT_COLOR_KEY = 'agentColor';
let agentView = 'timeline';
let agentViewsShape = '';
let agentViewsAt = 0;

function agentStatus(a) {
  return a.status === 'stopped' || a.status === 'idle' ? a.status : 'active';
}

// An agent whose parent is not in the list (a ghost, or the main session) hangs off the root.
function agentTree(agents) {
  const byId = new Map(agents.map((a) => [a.agentId, { agent: a, children: [] }]));
  const root = { agent: null, children: [] };
  for (const node of byId.values()) (byId.get(node.agent.parent) || root).children.push(node);
  const byStart = (x, y) => new Date(x.agent.startedAt || 0) - new Date(y.agent.startedAt || 0);
  const sortDeep = (n) => {
    n.children.sort(byStart);
    n.children.forEach(sortDeep);
  };
  sortDeep(root);
  return root;
}

function agentMapHtml(root, now) {
  let row = 0;
  let maxDepth = 0;
  const nodes = [];
  const edges = [];
  agentWaves(root);
  const place = (n, depth, parentWave) => {
    const wave = n.wave || parentWave;
    maxDepth = Math.max(maxDepth, depth);
    let y;
    if (n.children.length) {
      const ys = n.children.map((c) => place(c, depth + 1, wave));
      y = (ys[0] + ys[ys.length - 1]) / 2;
      for (const cy of ys) edges.push([depth, y, cy]);
    } else {
      y = row++ * AGENT_MAP_ROW;
    }
    nodes.push({ n, depth, y, wave });
    return y;
  };
  place(root, 0);
  const width = maxDepth * AGENT_MAP_COL + AGENT_MAP_NODE_W;
  const height = row * AGENT_MAP_ROW;
  const mid = AGENT_MAP_NODE_H / 2;
  const paths = edges.map(([depth, y1, y2]) => {
    const x1 = depth * AGENT_MAP_COL + AGENT_MAP_NODE_W;
    const x2 = (depth + 1) * AGENT_MAP_COL;
    const xm = (x1 + x2) / 2;
    return `<path d="M${x1} ${y1 + mid}C${xm} ${y1 + mid} ${xm} ${y2 + mid} ${x2} ${y2 + mid}"/>`;
  });
  const colors = new Map();
  const html = nodes.map(({ n, depth, y, wave }) => {
    const pos = `left:${depth * AGENT_MAP_COL}px;top:${y}px`;
    if (!n.agent) return `<div class="agent-map-node root" style="${pos}">main</div>`;
    const a = n.agent;
    const status = agentStatus(a);
    const task = agentTaskText(a);
    const kind = agentKind(a);
    const fill = agentColor(a, status, wave, colors);
    return `<button type="button" class="agent-map-node ${escapeHtml(status)}" style="${pos};border-color:${fill}" title="${escapeHtml(`${kind}\n${task}`)}" onclick="showAgentModal('${escAttrJs(a.agentId)}')"><span class="agent-map-text"><span class="agent-map-kind">${escapeHtml(kind)}</span>${escapeHtml(task)}</span><span class="agent-views-time">${formatDuration(agentElapsed(a, now))}</span></button>`;
  });
  return {
    html: `<div class="agent-map" style="width:${width}px;height:${height}px;--node-w:${AGENT_MAP_NODE_W}px;--node-h:${AGENT_MAP_NODE_H}px"><svg class="agent-map-edges" width="${width}" height="${height}">${paths.join('')}</svg>${html.join('')}</div>`,
    legend: agentLegendHtml(colors),
  };
}

// Agents come in bursts with long idle gaps between them. A linear axis would draw each burst as a
// dot, so a gap longer than AGENT_SPINE_GAP_SHARE of the busy time is drawn at that width.
const AGENT_SPINE_GAP_SHARE = 0.05;

function agentTimeScale(spans) {
  const sorted = [...spans].sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const [s, e] of sorted) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  const busy = merged.reduce((sum, [s, e]) => sum + (e - s), 0);
  const maxGap = Math.max(busy * AGENT_SPINE_GAP_SHARE, 1000);
  const offsets = [];
  const cutAt = [];
  let x = 0;
  merged.forEach(([s, e], i) => {
    if (i) {
      const gap = s - merged[i - 1][1];
      if (gap > maxGap) cutAt.push(x + maxGap / 2);
      x += Math.min(gap, maxGap);
    }
    offsets.push(x);
    x += e - s;
  });
  const total = Math.max(x, 1000);
  const pct = (t) => {
    let i = merged.length - 1;
    while (i > 0 && t < merged[i][0]) i--;
    return ((offsets[i] + Math.max(0, t - merged[i][0])) / total) * 100;
  };
  return { pct, cuts: cutAt.map((c) => (c / total) * 100) };
}

// Agents that the main session starts within this window of each other came from one turn.
const AGENT_WAVE_MS = 10000;
const AGENT_SPINE_TOP = 26;
const AGENT_SPINE_ROW = 22;
const AGENT_SPINE_BAR_H = 16;
const AGENT_SPINE_LABEL_MAX = 260;
const AGENT_SPINE_NEST_PX = 14;

const AGENT_COLOR_MODES = ['type', 'model', 'status', 'wave'];
let agentColorBy = 'wave';
const AGENT_STATUS_FILL = { active: 'var(--success)', idle: 'var(--warning)', stopped: 'var(--text-muted)' };
const AGENT_CLOCK = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' });

function agentKind(a) {
  return `${agentTypeParts(a).raw} · ${shortModelName(agentModel(a)) || '?'}`;
}

// Returns the fill for one agent and records it in the legend's colors map.
function agentColor(a, status, wave, colors) {
  let key;
  let fill;
  if (agentColorBy === 'status') [key, fill] = [status, AGENT_STATUS_FILL[status]];
  else if (agentColorBy === 'wave') [key, fill] = [wave.time, ownerColors[wave.index % ownerColors.length].color];
  else {
    key = agentColorBy === 'model' ? shortModelName(agentModel(a)) || '?' : agentTypeParts(a).raw;
    fill = getOwnerColor(key).color;
  }
  colors.set(key, fill);
  return fill;
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function setAgentColor(mode) {
  agentColorBy = mode;
  store.setItem(AGENT_COLOR_KEY, mode);
  renderAgentViews(visibleAgents());
}

function agentStart(a) {
  return new Date(a.startedAt || a.updatedAt).getTime();
}

// A wave is the top-level agents started within AGENT_WAVE_MS of the previous one.
// Each top-level node gets its wave as `wave`.
function agentWaves(root) {
  const top = [...root.children];
  for (const n of top) n.start = agentStart(n.agent);
  top.sort((x, y) => x.start - y.start);
  const waves = [];
  for (const n of top) {
    const w = waves[waves.length - 1];
    if (w && n.start - w.last <= AGENT_WAVE_MS) w.nodes.push(n);
    else waves.push({ t: n.start, nodes: [n], index: waves.length, time: AGENT_CLOCK.format(n.start) });
    n.wave = waves[waves.length - 1];
    n.wave.last = n.start;
  }
  return waves;
}

function agentLegendHtml(colors) {
  const legend = [...colors]
    .map(([key, c]) => `<span><i style="background:${c}"></i>${escapeHtml(key)}</span>`)
    .join('');
  const live = agentColorBy === 'status' ? '' : '<span><i class="agent-views-live"></i>running</span>';
  return legend + live;
}

// The main session is a line along time. Each wave of agents branches off it where it started,
// and a nested agent branches off its parent's bar. A wave takes the first rows free at its start,
// counting the label after each bar, so labels of neighbouring waves never overlap.
function agentSpineHtml(root, now, width) {
  const plot = Math.max(width - AGENT_SPINE_LABEL_MAX, 200);
  const px = (p) => (p / 100) * plot;
  const end = (a) => agentStart(a) + agentElapsed(a, now);
  const waves = agentWaves(root);
  const spans = [];
  const collect = (n) => {
    spans.push([agentStart(n.agent), end(n.agent)]);
    n.children.forEach(collect);
  };
  for (const w of waves) w.nodes.forEach(collect);
  const { pct, cuts } = agentTimeScale(spans);

  const rowEnd = [];
  const bars = [];
  const links = [];
  const dots = [];
  const ticks = [];
  const colors = new Map();
  let lastTick = -Infinity;
  const rowY = (row) => AGENT_SPINE_TOP + row * AGENT_SPINE_ROW;
  for (const w of waves) {
    const list = [];
    const walk = (n, parent) => {
      const item = { n, parent };
      list.push(item);
      for (const c of n.children) walk(c, item);
    };
    for (const n of w.nodes) walk(n, null);
    const x0 = px(pct(w.t));
    let base = 0;
    while (list.some((_, k) => (rowEnd[base + k] ?? -1) > x0)) base++;
    list.forEach((item, k) => {
      const a = item.n.agent;
      const row = base + k;
      const xs = Math.max(px(pct(agentStart(a))), item.parent ? item.parent.x + AGENT_SPINE_NEST_PX : x0 + 6);
      const barW = Math.max(px(pct(end(a))) - xs, 4);
      const task = agentTaskText(a);
      const dur = formatDuration(agentElapsed(a, now));
      const labelW = Math.min(task.length * 6.4 + 48, AGENT_SPINE_LABEL_MAX);
      rowEnd[row] = xs + barW + labelW + 12;
      item.x = xs;
      item.y = rowY(row);
      const mid = item.y + AGENT_SPINE_BAR_H / 2;
      links.push(
        item.parent
          ? `<path d="M${item.parent.x + 4} ${item.parent.y + AGENT_SPINE_BAR_H - 3}V${mid}H${xs}"/>`
          : `<path d="M${x0} 8V${mid}H${xs}"/>`,
      );
      const status = agentStatus(a);
      const fill = agentColor(a, status, w, colors);
      const tip = `${agentKind(a)} · ${dur}\n${task}`;
      bars.push(
        `<button type="button" class="agent-spine-row ${escapeHtml(status)}" style="left:${xs}px;top:${item.y}px" title="${escapeHtml(tip)}" onclick="showAgentModal('${escAttrJs(a.agentId)}')"><span class="agent-spine-bar" style="width:${barW}px;background:${fill}"></span><span class="agent-spine-label">${escapeHtml(task)}</span><span class="agent-views-time">${dur}</span></button>`,
      );
    });
    dots.push(`<span class="agent-spine-dot" style="left:${x0}px"></span>`);
    if (x0 - lastTick >= 70) {
      lastTick = x0;
      ticks.push(`<span style="left:${x0}px">${w.time}</span>`);
    }
  }
  const height = rowY(rowEnd.length);
  const lineEnd = Math.max(plot, ...rowEnd);
  const cutHtml = cuts.map((c) => `<span class="agent-spine-cut" style="left:${px(c)}px">⫽</span>`).join('');
  return {
    html: `<div class="agent-spine" style="height:${height + 18}px;width:${lineEnd}px;--row-h:${AGENT_SPINE_BAR_H}px"><svg class="agent-spine-links" width="${lineEnd}" height="${height}"><path class="agent-spine-main" d="M0 8H${lineEnd}"/>${links.join('')}</svg>${cutHtml}${dots.join('')}${bars.join('')}<div class="agent-spine-axis" style="top:${height}px">${ticks.join('')}</div></div>`,
    legend: agentLegendHtml(colors),
  };
}

// Live agents change durations and bar widths every second. When only time moved, the view is
// rebuilt at most every AGENT_VIEWS_TICK_MS and never under the pointer, so hover and tooltips hold.
const AGENT_VIEWS_TICK_MS = 5000;

function renderAgentViews(agents) {
  const modal = document.getElementById('agent-views-modal');
  if (!modal.classList.contains('visible')) return;
  const body = document.getElementById('agent-views-body');
  const layoutW = agentViewsDefaultWidth() - (_modalEl('agent-views-modal').offsetWidth - body.clientWidth) - 18;
  const shape = `${agentView}|${agentColorBy}|${layoutW}|${agents.map((a) => `${a.agentId}:${a.status}:${a.parent || ''}`).join(',')}`;
  const now = Date.now();
  if (shape === agentViewsShape) {
    const live = agents.some((a) => agentStatus(a) !== 'stopped');
    if (!live || now - agentViewsAt < AGENT_VIEWS_TICK_MS || body.matches(':hover')) return;
  }
  agentViewsShape = shape;
  agentViewsAt = now;
  for (const b of modal.querySelectorAll('.agent-views-tabs [data-view]')) {
    b.setAttribute('aria-selected', String(b.dataset.view === agentView));
  }
  for (const b of modal.querySelectorAll('.agent-views-colors [data-color]')) {
    b.setAttribute('aria-pressed', String(b.dataset.color === agentColorBy));
  }
  const root = agentTree(agents);
  const view = !root.children.length
    ? { html: '<div class="modal-status">No agents in this view.</div>', legend: '' }
    : agentView === 'map'
      ? agentMapHtml(root, now)
      : agentSpineHtml(root, now, layoutW);
  body.innerHTML = view.html;
  document.getElementById('agent-views-legend').innerHTML = view.legend;
}

const AGENT_ZOOM_KEY = 'agent-views-zoom';
const AGENT_ZOOM_MIN = 0.4;
const AGENT_ZOOM_MAX = 2.5;
let agentZoom = readZoom(AGENT_ZOOM_KEY, AGENT_ZOOM_MIN, AGENT_ZOOM_MAX);

// The dialog's width before the user drags its grip; the same rule as .agent-views-modal.
function agentViewsDefaultWidth() {
  return Math.min(window.innerWidth * 0.8, 1100);
}

// The content scales with the dialog, so a drag of the grip zooms instead of showing more space.
// `at` is the client point that stays in place, by default the middle of the view.
function applyAgentZoom(at) {
  const body = document.getElementById('agent-views-body');
  const scale = agentZoom * (_modalEl('agent-views-modal').offsetWidth / agentViewsDefaultWidth());
  const ratio = scale / (Number.parseFloat(body.style.getPropertyValue('--agent-zoom')) || 1);
  const box = body.getBoundingClientRect();
  const x = at ? at.x - box.left : body.clientWidth / 2;
  const y = at ? at.y - box.top : body.clientHeight / 2;
  const left = (body.scrollLeft + x) * ratio - x;
  const top = (body.scrollTop + y) * ratio - y;
  body.style.setProperty('--agent-zoom', String(scale));
  body.scrollTo(left, top);
}

function setAgentZoom(zoom, at) {
  agentZoom = clampZoom(zoom, AGENT_ZOOM_MIN, AGENT_ZOOM_MAX);
  store.setItem(AGENT_ZOOM_KEY, String(agentZoom));
  applyAgentZoom(at);
}

function adjustAgentZoom(delta) {
  agentZoom = stepZoom(agentZoom, delta, AGENT_ZOOM_KEY, 'Agents', AGENT_ZOOM_MIN, AGENT_ZOOM_MAX);
  applyAgentZoom();
}

function initAgentViewsZoom() {
  const body = document.getElementById('agent-views-body');
  makeModalResizable('agent-views-modal', _modalEl('agent-views-modal'), applyAgentZoom);
  body.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setAgentZoom(agentZoom * Math.exp(-e.deltaY * 0.0015), { x: e.clientX, y: e.clientY });
    },
    { passive: false },
  );
  let left, top;
  _initDragResize(body, {
    onStart(e) {
      const onScrollbar = e.target === body && (e.offsetX >= body.clientWidth || e.offsetY >= body.clientHeight);
      if (e.button !== 0 || onScrollbar || e.target.closest('button')) return false;
      left = body.scrollLeft;
      top = body.scrollTop;
    },
    onMove: (dx, dy) => body.scrollTo(left - dx, top - dy),
  });
}

let agentViewsReturnFocus = null;

function showAgentViews({ returnFocus } = {}) {
  agentView = store.getItem(AGENT_VIEW_KEY) === 'map' ? 'map' : 'timeline';
  agentViewsReturnFocus = returnFocus;
  const colorBy = store.getItem(AGENT_COLOR_KEY);
  agentColorBy = AGENT_COLOR_MODES.includes(colorBy) ? colorBy : 'wave';
  agentViewsShape = '';
  document.getElementById('agent-views-modal').classList.add('visible');
  renderAgentViews(visibleAgents());
  applyAgentZoom();
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function setAgentView(view) {
  agentView = view;
  store.setItem(AGENT_VIEW_KEY, view);
  renderAgentViews(visibleAgents());
}

function closeAgentViews() {
  hideModalOverlay('agent-views-modal');
  if (agentViewsReturnFocus) returnFocusTo(agentViewsReturnFocus);
  agentViewsReturnFocus = null;
}

function boardInSplit() {
  const board = document.getElementById('board-side');
  return board.classList.contains('side-l') || board.classList.contains('side-r');
}

// With the board in a split, the agents log keeps its own collapse preference and starts collapsed.
function agentFooterCollapseKey() {
  return boardInSplit() ? 'agentFooterCollapsedSplit' : 'agentFooterCollapsed';
}

function applyAgentFooterCollapsed() {
  const saved = store.getItem(agentFooterCollapseKey());
  const collapsed = saved === null ? boardInSplit() : saved === 'true';
  document.getElementById('agent-footer').classList.toggle('collapsed', collapsed);
}

let _agentModalPromptText = null;
let _agentModalResponseText = null;

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
async function copyAgentModalAll(btn) {
  const parts = [];
  if (_agentModalPromptText) parts.push(`## Prompt\n${_agentModalPromptText}`);
  if (_agentModalResponseText) parts.push(`## Response\n${_agentModalResponseText}`);
  if (!parts.length) return;
  copyWithFeedback(parts.join('\n\n'), btn);
}

let currentAgentModalId = null;

function updateAgentModalPinState() {
  const btn = document.getElementById('agent-modal-pin-btn');
  if (!btn || !currentAgentModalId) return;
  btn.classList.toggle('active', isAgentPinned(currentAgentModalId));
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function togglePinFromAgentModal() {
  if (!currentAgentModalId) return;
  toggleAgentPin(currentAgentModalId);
  updateAgentModalPinState();
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
async function dismissAgent(agentId) {
  if (!currentSessionId || !agentId) return;
  try {
    const res = await api(apiPath`/api/sessions/${currentSessionId}/agents/${agentId}/stop`, { method: 'POST' });
    if (res.ok) {
      currentWaiting = null;
      fetchAgents(currentSessionId);
    }
  } catch (e) {
    console.error('[dismissAgent]', e);
  }
}

function findAgentById(agentId) {
  let agent = currentAgents.find((a) => a.agentId === agentId);
  if (!agent) {
    const atIdx = agentId.indexOf('@');
    const memberName = atIdx > 0 ? agentId.substring(0, atIdx) : null;
    if (memberName) agent = currentAgents.find((a) => a.type === memberName);
  }
  return agent || null;
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function showAgentModal(agentId) {
  const agent = findAgentById(agentId);
  if (!agent) return;
  currentAgentModalId = agentId;
  highlightSelectedAgent();
  const modal = document.getElementById('agent-modal');
  const title = document.getElementById('agent-modal-title');
  const body = document.getElementById('agent-modal-body');
  const now = Date.now();
  const started = agent.startedAt ? new Date(agent.startedAt) : null;
  const stopped = agent.stoppedAt ? new Date(agent.stoppedAt) : null;
  const elapsed = stopped && started ? stopped.getTime() - started.getTime() : started ? now - started.getTime() : 0;

  const statusDot = `<span class="agent-dot ${agent.status}" style="display:inline-block;vertical-align:middle;margin-right:6px;"></span>`;
  const modalNameLabel = agent.agentName ? ` · ${escapeHtml(agent.agentName)}` : '';
  title.innerHTML = `${statusDot} ${escapeHtml(agent.type || 'unknown')}${modalNameLabel}`;

  const shortModel = shortModelName(agentModel(agent));
  const shortId = agent.agentId ? agent.agentId.slice(0, 8) : '';
  const chip = (label, value, opts = {}) => {
    const cls = opts.cls ? ` ${opts.cls}` : '';
    const style = opts.style ? ` style="${opts.style}"` : '';
    const title = opts.title ? ` title="${escapeHtml(opts.title)}"` : '';
    const labelHtml = label ? `<span class="agent-chip-label">${label}</span>` : '';
    return `<span class="agent-chip${cls}"${style}${title}>${labelHtml}<span class="agent-chip-val">${value}</span></span>`;
  };

  const agentMsg = currentMessages.find((m) => m.tool === 'Agent' && m.agentId === agentId);
  const usageStats = agent.usage || null;
  const fmtTok = fmtTokens;

  const chips = [];
  if (agent.agentId) chips.push(chip('id', escapeHtml(shortId), { cls: 'agent-chip-mono', title: agent.agentId }));
  chips.push(chip('', escapeHtml(agent.status), { cls: `agent-chip-status agent-chip-${agent.status}` }));
  chips.push(chip('⏱', formatDuration(elapsed)));
  if (usageStats?.tokens != null) chips.push(chip('tokens', fmtTok(usageStats.tokens), { cls: 'agent-chip-mono' }));
  if (usageStats?.tools != null) chips.push(chip('tools', String(usageStats.tools), { cls: 'agent-chip-mono' }));
  if (shortModel) chips.push(chip('model', escapeHtml(shortModel), { cls: 'agent-chip-mono' }));
  if (agent.agentName) {
    const c = getOwnerColor(agent.agentName);
    chips.push(
      chip('owner', escapeHtml(agent.agentName), {
        style: `background:${c.bg};color:${c.color};border-color:transparent;`,
      }),
    );
  }
  if (started) chips.push(chip('started', started.toLocaleTimeString()));
  if (stopped) chips.push(chip('stopped', stopped.toLocaleTimeString()));

  let html = `<div class="agent-chips">${chips.join('')}</div>`;

  const promptText = stripTeammateWrapper(agentMsg?.agentPrompt || agent.prompt || null);
  const responseText = agent.lastMessage ? stripAnsi(agent.lastMessage.trim()) : null;
  _agentModalPromptText = promptText;
  _agentModalResponseText = responseText;
  const promptHtml = promptText ? renderMarkdown(promptText) : null;
  const responseHtml = responseText ? renderMarkdown(responseText) : null;
  html += renderAgentTabs(promptHtml, responseHtml, promptText, responseText);

  body.innerHTML = html;
  updateAgentModalPinState();
  autoSizeModal(modal.querySelector('.modal'), body);
  const dismissBtn = document.getElementById('agent-modal-dismiss-btn');
  dismissBtn.style.display = agent.status === 'active' || agent.status === 'idle' ? '' : 'none';
  modal.classList.add('visible');
}

function closeAgentModal() {
  hideModalOverlay('agent-modal');
  currentAgentModalId = null;
  highlightSelectedAgent();
}

function highlightSelectedAgent() {
  const content = document.getElementById('agent-footer-content');
  if (!content) return;
  for (const el of content.querySelectorAll('.agent-card.selected')) el.classList.remove('selected');
  if (currentAgentModalId == null) return;
  const el = content.querySelector(`.agent-card[data-agent-id="${escSel(currentAgentModalId)}"]`);
  if (el) el.classList.add('selected');
}

//#endregion

//#region RENDERING
let revealedPlanSessionId = null;
let revealedStorageSessionId = null;

// Opens a session and scrolls the sidebar to it, refetching first when the id
// fell outside the session list the current filters asked for.
async function revealSession(id) {
  // Explicit opens restore a dismissed session; activity and auto-follow do not.
  setSessionDismissed(id, false);
  if (!sessions.some((s) => s.id === id)) {
    lastSessionsHash = '';
    await fetchSessions(true, id);
  }
  await openSession(id);
  showSessionCard(id);
}

let cardToShow = null; // opened while the sidebar was hidden, shown when it opens

// After the open: a nested child draws in its parent's place, known once the list has rendered with it.
function showSessionCard(id) {
  if (currentSessionId !== id) return;
  if (sidebarHidden()) {
    cardToShow = id;
    return;
  }
  cardToShow = null;
  const session = sessions.find((s) => s.id === id);
  if (session && uncollapseFor(session)) {
    persistCollapsedGroups();
    renderSessions();
  }
  const el = document.querySelector(`.session-item[data-session-id="${escSel(id)}"]`);
  if (!el) return;
  const { scrollTop } = sessionsList;
  el.scrollIntoView({ block: 'nearest' });
  revealScrolled = sessionsList.scrollTop !== scrollTop;
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
async function revealPlanSession(planSessionId) {
  if (revealedPlanSessionId === planSessionId) {
    revealedPlanSessionId = null;
    renderSessions();
    return;
  }
  revealedPlanSessionId = planSessionId;
  await revealSession(planSessionId);
}

function showNoSession() {
  viewMode = 'none';
  if (agentLogMode) exitAgentLogMode();
  currentSessionId = null;
  switchSeq++;
  endLogLoading();
  ownerFilter = '';
  resetAgentState();
  currentTasks = [];
  updateUrl();
  sessionView.classList.remove('visible');
  noSession.style.display = '';
  renderHomeKeys();
  renderSessions();
  renderActivityChip();
}

// The home view: no session open. Each row runs its action on a click too.
const HOME_ROWS = [
  {
    keys: ['Ctrl', 'Alt', 'N'],
    combo: true,
    hubMod: true,
    label: 'New session',
    run: openNewSession,
    when: terminalAvailable,
  },
  {
    keys: ['Ctrl', 'Shift', 'K'],
    combo: true,
    label: 'Ask Kanbot',
    run: () => toggleKanbot(true, 'docked'),
    when: kanbotAvailable,
  },
  { keys: ['Ctrl', '`'], combo: true, label: 'Show / hide terminal', run: toggleTerminal, when: terminalAvailable },
  { keys: ['Ctrl', 'Shift', 'P'], combo: true, label: 'Find a session', run: openSessionPicker },
  {
    keys: ['Ctrl', 'Alt', 'Shift', 'S'],
    combo: true,
    hubMod: true,
    label: 'Next session that needs you',
    run: nextNeedsYou,
  },
  {
    keys: ['Ctrl', 'Alt', 'S'],
    combo: true,
    hubMod: true,
    label: 'Back to the last session',
    run: swapToPreviousSession,
  },
  { keys: ['?'], label: 'All shortcuts', run: showHelpModal },
];

const ZEN_EMPTY_ROWS = [
  HOME_ROWS.find((r) => r.run === openSessionPicker),
  { keys: ['Ctrl', 'Shift', 'Z'], combo: true, label: 'Leave zen mode', run: toggleZenMode },
];

function renderHomeKeys() {
  renderKeyRows(document.getElementById('home-keys'), HOME_ROWS);
}

function renderKeyRows(list, allRows) {
  const rows = allRows.filter((r) => (!r.when || r.when()) && helpKeys(r).length);
  list.innerHTML = rows
    .map(
      (row) =>
        `<button type="button" class="home-key"><span>${escapeHtml(row.label)}</span><span class="home-key-kbd">${keyChipsHtml(row)}</span></button>`,
    )
    .join('');
  list.querySelectorAll('.home-key').forEach((btn, i) => {
    btn.addEventListener('click', () => rows[i].run());
  });
}

function goHome() {
  if (viewMode !== 'none') showNoSession();
}

// Filter pipeline: active filter → force-include revealed/current (non-pinned) sessions →
// project filter → search filter → ensure pinned/sticky sessions are always included.
// Pure over module state, so the session picker can ask for the same list without a render.
// Zen on a group or project drops the project filter and the search: its scope replaces both.
function getFilteredSessions({ zen = false } = {}) {
  const project = zen ? null : filterProject;
  const search = zen ? '' : searchQuery;
  let filteredSessions = sessions;
  if (sessionFilter === 'active') {
    const activeSessionIds = new Set();
    filteredSessions = filteredSessions.filter((s) => {
      if (dismissedSessionIds.has(s.id)) return false;
      const isActive = inActiveList(s) || (activityFilter.has('unread') && isUnreadSession(s));
      if (isActive) activeSessionIds.add(s.id);
      return isActive;
    });
    // Force-include revealed/current sessions that didn't pass the active filter.
    // Skip pinned sessions — they are prepended separately below (lines ~2180) to preserve stable position.
    const filteredIds = new Set(filteredSessions.map((s) => s.id));
    for (const id of [revealedPlanSessionId, revealedStorageSessionId, currentSessionId]) {
      if (id && !filteredIds.has(id) && !(isAnyPinned(id) && activityFilter.size === 0)) {
        const session = sessions.find((s) => s.id === id);
        if (session) {
          const insertAt = filteredSessions.findIndex((s) => s.modifiedAt < session.modifiedAt);
          if (insertAt === -1) filteredSessions.push(session);
          else filteredSessions.splice(insertAt, 0, session);
        }
      }
    }
  }
  if (project) {
    // The open session keeps its row even when it belongs to another project, so that
    // revealing one by id has something to scroll to. Same exemption the active branch
    // above already makes, for the same reason. recentProjects lags behind the session list, so a
    // session in a new folder counts as recent on its own.
    const recentCutoff = Date.now() - RECENT_PROJECT_HOURS * 60 * 60 * 1000;
    filteredSessions = filteredSessions.filter(
      (s) =>
        matchesProjectFilter(s.project, s.worktree?.repo) ||
        s.id === currentSessionId ||
        (project === '__recent__' && (isAnyPinned(s.id) || Date.parse(s.modifiedAt) >= recentCutoff)),
    );
  }

  if (activityFilter.size > 0) {
    const preds = [...activityFilter].map((k) => ACTIVITY_PREDICATES[k]).filter(Boolean);
    if (preds.length) {
      filteredSessions = filteredSessions.filter((s) => s.id === currentSessionId || preds.some((p) => p(s)));
    }
  }

  if (search) {
    const taskMatchIds = new Set();
    for (const t of allTasksCache) {
      if (
        (t.subject && fuzzyMatch(t.subject, search)) ||
        (t.description && fuzzyMatch(t.description, search)) ||
        (t.activeForm && fuzzyMatch(t.activeForm, search))
      )
        taskMatchIds.add(t.sessionId);
    }
    const groupMatchIds = sgSearchMatchIds(search);
    const matchesSearch = (s) =>
      (s.name && fuzzyMatch(s.name, search)) ||
      (s.id && fuzzyMatch(s.id, search)) ||
      (s.project && fuzzyMatch(s.project, search)) ||
      (s.description && fuzzyMatch(s.description, search)) ||
      taskMatchIds.has(s.id) ||
      groupMatchIds.has(s.id);

    filteredSessions = filteredSessions.filter(matchesSearch);

    // Re-add pinned/sticky sessions that match the query but were excluded by active filter
    if (
      sessionFilter === 'active' &&
      activityFilter.size === 0 &&
      (pinnedSessionIds.size > 0 || stickySessionIds.size > 0)
    ) {
      const filteredIds = new Set(filteredSessions.map((s) => s.id));
      const missingPinned = sessions.filter((s) => isAnyPinned(s.id) && !filteredIds.has(s.id) && matchesSearch(s));
      if (missingPinned.length) filteredSessions = [...missingPinned, ...filteredSessions];
    }
  }

  // Include pinned/sticky sessions even if they don't match the active filter.
  // Only in the "active" view — the "all" view is a plain list with no pin prioritization.
  if (
    sessionFilter === 'active' &&
    activityFilter.size === 0 &&
    !search &&
    (pinnedSessionIds.size > 0 || stickySessionIds.size > 0)
  ) {
    const filteredIds = new Set(filteredSessions.map((s) => s.id));
    const missingPinned = sessions.filter((s) => isAnyPinned(s.id) && !filteredIds.has(s.id));
    if (missingPinned.length) filteredSessions = [...missingPinned, ...filteredSessions];
  }

  return filteredSessions;
}

function saveOrder(key, prev, next) {
  if (next.length === prev.length && next.every((id, i) => id === prev[i])) return prev;
  store.writeJson(key, next);
  return next;
}

// An entry keeps its slot while `loaded` has it; one not seen before enters at the top.
function mergeOrder(key, prev, loaded, incoming) {
  const kept = prev.filter((id) => loaded.has(id));
  const known = new Set(kept);
  return saveOrder(key, prev, [...incoming.filter((id) => !known.has(id)), ...kept]);
}

// Only the Active view groups into blocks; the other views stay in recency order.
function applyStableSessionOrder(list) {
  if (sessionFilter !== 'active' || sessions.length === 0) return list;
  const loaded = new Set(sessions.map((s) => s.id));
  const ids = list.map((s) => s.id);
  sessionOrder = mergeOrder(SESSION_ORDER_KEY, sessionOrder, loaded, ids);
  const rank = new Map(sessionOrder.map((id, i) => [id, i]));
  return [...list].sort((a, b) => rank.get(a.id) - rank.get(b.id));
}

function insertNear(arr, isRef, item, after) {
  const at = arr.findIndex(isRef);
  if (at < 0) return null;
  const out = [...arr];
  out.splice(at + (after ? 1 : 0), 0, item);
  return out;
}

// A live refresh would replace the zen panel's link-a-file input mid-type, the same way it
// would swallow a half-typed group name. Off zen there is no panel, so skip the DOM probe.
function zenPanelIsEditing() {
  return zenMode && !!sessionsList.querySelector('.linked-doc-input');
}

function renderSessions() {
  syncTerminalTab();
  // Rebuilding the list under the pointer cancels an in-flight drop and would swallow a
  // half-typed group name, and the SSE path can fire at any moment — defer instead.
  schedulePublish();
  if (sgDrag || sgIsEditing() || zenPanelIsEditing()) return;
  scheduleJustFinishedExpiry();
  refreshProjectList();
  syncPinPeek();

  if (zenGroup && sgRev !== null && !sgGroupById(zenGroup)) {
    zenPeekKey = null;
    setZenScope(null, null);
    renderZenState();
  }
  // Zen narrows the rendered list only — the session picker keeps calling getFilteredSessions()
  // and still offers everything, or there would be no way to switch sessions without leaving zen.
  const zenSession = zenMode && currentSessionId ? sessions.find((s) => s.id === currentSessionId) : null;
  const zenScope = !!(zenGroup || zenProject);
  sessionsList.classList.toggle('zen', zenMode || zenScope);
  sessionsList.dataset.zenState = zenSession ? sessionState(zenSession) : '';
  let filteredSessions;
  const scoped = zenScope ? getFilteredSessions({ zen: true }) : null;
  // inZenScope places a nested child with its parent, so the anchors come from the unscoped list.
  if (zenProject) childAnchors = computeChildAnchors(scoped);
  if (zenMode) filteredSessions = zenSession ? [zenSession] : [];
  else if (zenScope) filteredSessions = applyStableSessionOrder(zenProject ? scoped.filter(inZenScope) : scoped);
  else filteredSessions = applyStableSessionOrder(getFilteredSessions());

  const outside = sidebarSearch.rows(zenMode || zenScope ? '' : searchQuery, filteredSessions);

  const childDepth = new Map();
  const parentOf = new Map();
  for (const g of sessionGroups) for (const m of g.members) if (m.parent) parentOf.set(m.ref, m.parent);
  // Project zen keeps the anchors of the unscoped list: leaveZenScopeFor must see that a hidden
  // child sits with a parent outside the scope.
  if (!zenProject) childAnchors = computeChildAnchors(filteredSessions);
  for (const s of filteredSessions) {
    if (childAnchors.has(s.id) && !parentOf.has(s.id)) parentOf.set(s.id, s.nest.parent);
  }
  const nestChildren = (list) => {
    if (parentOf.size === 0) return list;
    const ids = new Set(list.map((s) => s.id));
    const kids = new Map();
    for (const s of list) {
      const p = parentOf.get(s.id);
      if (p && ids.has(p)) {
        if (!kids.has(p)) kids.set(p, []);
        kids.get(p).push(s);
      }
    }
    if (kids.size === 0) return list;
    const out = [];
    const seen = new Set();
    const add = (s, depth) => {
      if (seen.has(s.id)) return;
      seen.add(s.id);
      out.push(s);
      if (depth) childDepth.set(s.id, Math.min(depth, 3));
      for (const k of kids.get(s.id) || []) add(k, depth + 1);
    };
    for (const s of list) if (!ids.has(parentOf.get(s.id))) add(s, 0);
    // Sessions that are each other's parents have no top; show them as they came.
    for (const s of list) add(s, 0);
    return out;
  };

  const renderSessionCard = (session, hostProject = null) => {
    if (session.placeholder) return renderPlaceholderCard(session, childDepth.get(session.id), hostProject);
    const total = session.taskCount;
    const pct = (n) => Math.round((n / total) * 100);
    const isActive = session.id === currentSessionId && viewMode === 'session';
    const isLive = isSessionLive(session);
    const sessionName = sessionDisplayName(session);
    const projectHtml = renderProjectIdentity(session, hostProject);

    const isTeam = session.isTeam;
    const memberCount = session.memberCount || 0;

    const pinState = getSessionPinState(session.id);
    const pinClass = pinState === 'sticky' ? ' sticky' : pinState === 'pinned' ? ' pinned' : '';
    const pinTitle =
      pinState === 'pinned' || pinState === 'sticky' ? 'Unpin session (.)' : 'Pin session (. · > sticky)';
    // Zen renders the full context detail below the card, so the compact bar would just repeat it.
    const showCtx = !!session.contextStatus && !zenMode;
    const linkedDocsCount = getSessionPreviewPaths(session.id).length;
    const bookmarksCount = loadPins(session.id).length;
    const padEmoji = store.getItem(_padEmojiKey(session.id));
    const hasScratchpad = !!padEmoji || _hasScratchpad(_sessionScratchpadKey(session.id));
    const tempClass = session.hasRecentLog || session.hasRecentActivity || isWaitingSession(session) ? 'warm' : 'stale';
    // The grace window keeps an idle session warm, but the green dot is for a session that is working.
    const idleClass =
      tempClass === 'warm' && !isWaitingSession(session) && !session.hasRecentLog && !session.hasRunningAgents
        ? 'idle'
        : '';
    const justFinishedClass = isJustFinished(session) ? 'just-finished' : '';
    const sid = escAttrJs(session.id);
    const progressHtml =
      total > 0
        ? `<div class="session-progress" title="${escapeHtml(`${session.pending} pending, ${session.inProgress} in progress, ${session.completed} completed`)}"><div class="progress-bar"><div class="progress-fill done" style="width: ${pct(session.completed)}%"></div>${session.inProgress > 0 ? `<div class="progress-fill wip" style="width: ${pct(session.inProgress)}%"></div>` : ''}</div><span class="progress-text">${session.completed + session.inProgress}/${total}</span></div>`
        : '';
    const metricsHtml = progressHtml + (showCtx && !contextCompact ? renderContextBar(session) : '');
    const timeText = formatDate(session.modifiedAt);
    const reportHtml = reportedStatusHtml(session, timeText);
    return `
          <button onclick="openSession('${sid}')" draggable="true" data-hub-part="session-card" data-session-id="${escapeHtml(session.id)}" class="session-item ${isActive ? 'active' : ''} ${sessionBarClass(session)} ${tempClass} ${idleClass} ${justFinishedClass}${childDepthClass(childDepth.get(session.id))}">
            <span class="session-pin-btn${pinClass}" onclick="event.stopPropagation();toggleSessionPin('${sid}')" title="${pinTitle} session">${pinState === 'sticky' ? SESSION_STAR_SVG : SESSION_PIN_SVG}</span>
            <div class="session-name">${escapeHtml(sessionName)}</div>
            ${renderSessionIdentity(projectHtml, session.gitBranch)}
            ${metricsHtml ? `<div class="session-metrics">${metricsHtml}</div>` : ''}
            <div class="session-footer">
              <div class="session-time${reportHtml ? ' has-report' : ''}"${reportHtml ? ` title="${escapeHtml(timeText)}"` : ''}>${reportHtml || timeText}</div>
              ${showCtx && contextCompact ? renderContextPercent(session) : ''}
              <span class="session-indicators">
                ${isTeam ? `<span class="team-badge" title="${memberCount} team members"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>${memberCount}</span>` : ''}
                ${isTeam || session.project || showCtx ? `<span class="team-info-btn" onclick="event.stopPropagation(); showSessionInfoModal('${sid}')" title="View session info"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg></span>` : ''}
                ${renderWorkflowBadge(session)}
                ${renderLoopBadge(session)}
                ${hasScratchpad ? `<span class="scratchpad-badge${padEmoji ? ' has-emoji' : ''}" onclick="event.stopPropagation(); openSessionScratchpad('${sid}')" title="Open scratchpad">${padEmoji ? escapeHtml(padEmoji) : `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`}</span>` : ''}
                ${bookmarksCount > 0 ? `<span class="bookmarks-badge" onclick="event.stopPropagation(); openSessionWithBookmarks('${sid}')" title="${bookmarksCount} bookmarked message${bookmarksCount > 1 ? 's' : ''}">${BOOKMARK_SVG}${bookmarksCount}</span>` : ''}
                ${linkedDocsCount > 0 ? `<span class="linked-docs-badge" onclick="event.stopPropagation(); showSessionInfoModal('${sid}')" title="${linkedDocsCount} linked document${linkedDocsCount > 1 ? 's' : ''}">${linkSvg(10)}${linkedDocsCount}</span>` : ''}
                ${session.hasPlan && !session.planSourceSessionId ? `<span class="plan-indicator" onclick="event.stopPropagation(); openPlanForSession('${sid}')" title="View plan">${ICON_PLAN}</span>` : ''}
                ${session.planSourceSessionId ? `<span class="plan-indicator" title="Implements plan — click to reveal plan session" onclick="event.stopPropagation(); revealPlanSession('${escAttrJs(session.planSourceSessionId)}')">${ICON_PLAN}</span>` : ''}
                ${session.sharedTaskList ? `<span class="shared-tasklist-badge" title="Shared task list: ${escapeHtml(session.sharedTaskList)}">${linkSvg(12)}</span>` : ''}
                ${session.dispatched ? `<span class="dispatched-badge"${session.dispatched.parent ? ` onclick="event.stopPropagation(); revealSession('${escAttrJs(session.dispatched.parent)}')"` : ''} title="${escapeHtml(dispatchedTitle(session.dispatched))}">${ICON_DISPATCHED}</span>` : ''}
                ${session.forkedFromSessionId ? `<span class="fork-badge" onclick="event.stopPropagation(); revealSession('${escAttrJs(session.forkedFromSessionId)}')" title="Forked from ${escapeHtml(session.forkedFromSessionId)}, click to reveal">${ICON_FORK}</span>` : ''}
                ${runningTerminals.has(session.id) ? `<span class="terminal-badge" onclick="event.stopPropagation(); showSessionTerminal('${escAttrJs(session.id)}')" title="${TERMINAL_TITLE}">${ICON_TERMINAL}</span>` : ''}
                ${isWaitingSession(session) ? `<span class="agent-badge agent-badge-waiting" title="Waiting for user">${ICON_AGENT_WAITING}</span>` : ''}
                ${session.hasRunningAgents && !isWaitingSession(session) ? `<span class="agent-badge agent-badge-active" title="Agents running">${ICON_AGENT_ACTIVE}</span>` : ''}
                ${isLive || session.hasRunningAgents ? `<span class="pulse" title="${isLive ? 'Live' : 'Active agents'}"></span>` : ''}
              </span>
            </div>
          </button>
        `;
  };

  // `ungroup` marks the label as the drop target for pulling an item out of a named group.
  const sectionHtml = (key, text, ungroup, body, empty = false, extra = '') => {
    const collapsed = collapsedProjectGroups.has(key);
    const escPath = escapeHtml(key);
    const title = ungroup ? 'Click to collapse — drop here to remove from a group' : 'Click to collapse';
    const emptyCls = empty ? ' sg-section-empty' : '';
    return `<div class="sg-section-label sg-section-toggle${ungroup ? ' sg-ungroup-zone' : ''}${collapsed ? ' collapsed' : ''}${emptyCls}" data-group-path="${escPath}" title="${escapeHtml(title)}">${groupChevronSvg(10)}<span>${text}</span>${extra}</div>
      <div class="sg-section-body${collapsed ? ' collapsed' : ''}${emptyCls}" data-group-path="${escPath}">${body}</div>`;
  };

  const countHtml = (arr) => {
    const active = arr.reduce((n, s) => n + (isSessionActive(s) ? 1 : 0), 0);
    return `<span class="group-count" title="${active} active / ${arr.length} total">${active > 0 ? `<span class="group-count-active">${active}</span><span class="group-count-sep">/</span>` : ''}${arr.length}</span>`;
  };

  const outsideHtml = outside.rows.length
    ? sectionHtml(
        SECTION_OUTSIDE,
        `Outside current filters ${countHtml(outside.rows)}`,
        false,
        collapsedProjectGroups.has(SECTION_OUTSIDE) ? '' : outside.rows.map((s) => renderSessionCard(s)).join(''),
      )
    : '';

  // Zen draws one card and its panel, so it returns before the grouping below — leaving it in
  // that chain would build the whole list only to discard it.
  if (zenMode) {
    if (!zenSession) {
      const picks = applyStableSessionOrder(getFilteredSessions()).slice(0, 5);
      sessionsList.innerHTML = `
        <div class="zen-empty">
          <div class="zen-empty-head">
            <p class="zen-empty-title">No session open</p>
            <p class="zen-empty-hint">Zen mode shows one session.${picks.length ? ' Pick one to continue.' : ''}</p>
          </div>
          ${picks.length ? `<div class="zen-empty-list">${picks.map((s) => renderSessionCard(s)).join('')}</div>` : ''}
          <div class="home-keys"></div>
        </div>`;
      renderKeyRows(sessionsList.querySelector('.home-keys'), ZEN_EMPTY_ROWS);
      restoreSessionCursor();
      return;
    }
    sessionsList.innerHTML = `${renderSessionCard(zenSession)}
      <div class="zen-panel">
        ${renderContextDetail(zenSession, { tokens: false }) || '<div class="zen-panel-empty">No context data for this session</div>'}
        ${renderScratchpadRow(zenSession)}
        ${renderLinkedDocsHtml(zenSession.id)}
        ${renderArtifactsHtml(zenSession.id)}
        ${renderZenBookmarksHtml(zenSession.id)}
      </div>
      ${zenSession.hasWorkflow ? renderWorkflowLiveHtml(zenSession.id) : ''}
      <div class="zen-agents"></div>`;
    renderZenAgents(visibleAgents());
    bindLinkedDocsHandlers(sessionsList.querySelector('.linked-docs-section'), zenSession.id);
    artifactsSection.load(zenSession.id);
    loadScratchFiles(zenSession.id);
    if (zenSession.hasWorkflow) pollWorkflowLive(zenSession.id);
    restoreSessionCursor();
    return;
  }

  // Groups the search names stay in the list with no session in them, as do their parents.
  const sgNamed = searchQuery && !zenScope ? sgSearchGroupIds(searchQuery) : null;
  const sgStillListed = sessionGroups.length > 0 && (sgListFiltered() ? sgNamed?.size > 0 : true);
  sgSearchOpen = sgNamed && new Set(sessionGroups.filter((g) => sgNamed.has(g.id) && g.parent).map((g) => g.parent));

  if (filteredSessions.length === 0 && !zenScope && !sgStillListed) {
    let emptyMsg = 'No sessions found';
    let emptyHint = 'Tasks appear when you use Claude Code';

    if (searchQuery) {
      emptyMsg = `No results for "${escapeHtml(searchQuery)}"`;
      emptyHint = outside.rows.length
        ? 'Matches outside the current filters are below'
        : outside.pending
          ? 'Searching all sessions…'
          : 'Try a different search term or clear the search';
    } else if (filterProject && sessionFilter === 'active') {
      emptyMsg = 'No active sessions for this project filter';
      emptyHint = 'Try "All Sessions" or clear the project filter';
    } else if (filterProject) {
      emptyMsg = 'No sessions for this project filter';
      emptyHint = 'Clear the project filter to see all';
    } else if (sessionFilter === 'active') {
      emptyMsg = 'No active sessions';
      emptyHint = 'Select "All Sessions" to see all';
    }
    sessionsList.innerHTML = `
          <div style="padding: 24px 12px; text-align: center; color: var(--text-muted); font-size: 12px;">
            <p>${emptyMsg}</p>
            <p style="margin-top: 8px; font-size: 11px;">${emptyHint}</p>
          </div>
        ${outsideHtml}`;
    return;
  }

  const nestedCards = (list) =>
    nestChildren(list)
      .map((s) => renderSessionCard(s))
      .join('');
  const groupPinned = store.getItem(GROUP_PINNED_KEY) !== 'false';
  const pinWeight = (s) => (isPlacedSticky(s.id) ? 2 : isInPinnedGroup(s) ? 1 : 0);
  const pinSort = (a, b) => pinWeight(b) - pinWeight(a);
  const renderGroupSessions = (list, pinKey, hostProject = null) => {
    const card = (s) => renderSessionCard(s, hostProject);
    if (!groupPinned || pinnedSessionIds.size === 0) return nestChildren(list).map(card).join('');
    const gPinned = nestChildren(list.filter(isInPinnedGroup));
    if (gPinned.length === 0) return nestChildren(list).map(card).join('');
    const gUnpinned = nestChildren(list.filter((s) => !isInPinnedGroup(s)));
    const pinCollapsed = collapsedProjectGroups.has(pinKey);
    return (
      '<div class="pinned-sub-section">' +
      '<div class="pinned-sub-header' +
      (pinCollapsed ? ' collapsed' : '') +
      '" data-group-path="' +
      escapeHtml(pinKey) +
      '">' +
      groupChevronSvg(10) +
      '<span class="pinned-sub-label">Pinned</span>' +
      '<span class="group-count">' +
      gPinned.length +
      '</span>' +
      '<span class="pinned-ungroup-btn" title="Ungroup pinned sessions">&times;</span>' +
      '</div>' +
      '<div class="pinned-sub-items' +
      (pinCollapsed ? ' collapsed' : '') +
      '">' +
      gPinned.map(card).join('') +
      '</div>' +
      '</div>' +
      gUnpinned.map(card).join('')
    );
  };

  const projectBlock = (projectPath, projectSessions) => {
    const folderName = projectPath.split(/[/\\]/).pop();
    const isCollapsed = collapsedProjectGroups.has(projectPath);
    const escapedPath = escapeHtml(projectPath);
    const breadcrumbParts = projectPath
      .replace(/^\/home\/[^/]+/, '~')
      .split(/[/\\]/)
      .filter(Boolean);
    const breadcrumbHtml = breadcrumbParts
      .map((p, i) => (i < breadcrumbParts.length - 1 ? `${escapeHtml(p)}<span class="sep">/</span>` : escapeHtml(p)))
      .join('');

    return `
            <div class="project-group-header${isCollapsed ? ' collapsed' : ''}${projectPath === zenProject ? ' sg-zen' : ''}" draggable="true" data-group-path="${escapedPath}" data-project-path="${escapedPath}">
              ${groupChevronSvg()}
              ${FOLDER_SVG}
              <span class="group-name">${escapeHtml(folderName)}</span>
              ${terminalAvailable() ? `<span class="project-new-btn" data-project-path="${escapedPath}" title="New session in ${escapeHtml(folderName)}">${PLUS_SVG}</span>` : ''}
              ${headerPadBtnHtml(_projectScratchpadKey(projectPath), folderName)}
              ${countHtml(projectSessions)}
            </div>
            <div class="project-group-breadcrumb" data-full-path="${escapedPath}" title="Click to copy path">${breadcrumbHtml}</div>
            <div class="project-group-sessions${isCollapsed ? ' collapsed' : ''}" data-project-path="${escapedPath}">
              ${renderGroupSessions(projectSessions, pinKey(projectPath), projectPath)}
            </div>
          `;
  };

  // Named groups are a pure partition of the already-filtered list: whatever they don't claim
  // falls through to the project blocks below, which look exactly as they did before groups.
  const sgBuckets = new Map();
  const sgRest = [];
  for (const session of filteredSessions) {
    const group = sgGroupForSession(session);
    if (group) {
      if (!sgBuckets.has(group.id)) sgBuckets.set(group.id, []);
      sgBuckets.get(group.id).push(session);
    } else {
      sgRest.push(session);
    }
  }
  // A group emptied by a filter hides its header; a group the user just created (no filters)
  // shows its drop-here state instead of vanishing.
  const sgFiltering = zenGroup ? activityFilter.size > 0 : sgListFiltered();

  // A group whose parent is gone renders at the top.
  const sgIds = new Set(sessionGroups.map((g) => g.id));
  const sgChildren = new Map();
  for (const g of sessionGroups) {
    const p = g.parent && sgIds.has(g.parent) ? g.parent : null;
    if (!sgChildren.has(p)) sgChildren.set(p, []);
    sgChildren.get(p).push(g);
  }
  const sgSubtree = new Map();
  const sgSubtreeOf = (group) => {
    let all = sgSubtree.get(group.id);
    if (!all) {
      all = [...(sgBuckets.get(group.id) || []), ...(sgChildren.get(group.id) || []).flatMap(sgSubtreeOf)];
      sgSubtree.set(group.id, all);
    }
    return all;
  };

  // flat = the "All sessions" view, which has no project sub-blocks.
  const sgSectionHtml = (flat) => {
    let out = '';
    for (const group of sgChildren.get(null) || []) out += sgGroupHtml(group, flat);
    if (out) return sectionHtml(SECTION_GROUPS, 'Groups', false, out, false, SG_ADD_HTML);
    return sgFiltering || sessionGroups.length ? '' : SG_NEW_ROW_HTML;
  };

  const sgGroupHtml = (group, flat) => {
    const bucket = sgBuckets.get(group.id) || [];
    const subtree = sgSubtreeOf(group);
    if (subtree.length === 0 && sgFiltering && !sgNamed?.has(group.id)) return '';
    if (!groupPinned) bucket.sort(pinSort);
    if (group.bare) return projectBlock(groupTree.bareProject(group), bucket);
    const collapsed = sgCollapsed(group.id);
    // Placed sessions follow the order the user dragged them into; a session that is here through
    // its project takes the project's slot.
    const slot = new Map(group.members.map((m, i) => [`${m.type}:${m.ref}`, i]));
    const slotOf = (placed) => {
      const s = placementOf(placed);
      return slot.get(`session:${s.id}`) ?? slot.get(`project:${sessionProjectKey(s)}`) ?? 0;
    };
    const byMemberOrder = (a, b) => (groupPinned ? 0 : pinSort(a, b)) || slotOf(a) - slotOf(b);
    let body = '';
    const children = sgChildren.get(group.id) || [];
    const [leading, rest] = flat ? [[], children] : groupTree.splitChildren(children);
    const childrenHtml = (list) => list.map((c) => sgGroupHtml(c, flat)).join('');
    if (flat) {
      body = nestedCards([...bucket].sort(byMemberOrder));
    } else {
      const loose = [];
      const byProject = new Map();
      for (const s of bucket) {
        const host = sgHostOf(group, s);
        if (host) {
          if (!byProject.has(host)) byProject.set(host, []);
          byProject.get(host).push(s);
        } else {
          loose.push(s);
        }
      }
      // Projects first (in the user's order), up to the first child group, then the individually
      // placed sessions — one Pinned sub-section per group instead of one per interleaved run.
      for (const m of group.members) {
        if (m.type !== 'project') continue;
        const arr = byProject.get(m.ref);
        // A member project with nothing left in it still renders: it shows the membership, and
        // it is the drop target for putting a session back under it.
        if (arr?.length || !sgFiltering) body += projectBlock(m.ref, arr || []);
      }
      body += childrenHtml(leading);
      if (loose.length) {
        loose.sort(byMemberOrder);
        // Label them, else a card sitting under the project blocks reads as stranded.
        if (body) body += '<div class="sg-sub-label">Sessions</div>';
        body += renderGroupSessions(loose, `__pinned_group_${group.id}__`);
      }
    }
    return `${sgHeaderHtml(group, countHtml(subtree))}<div class="session-group-sessions${collapsed ? ' collapsed' : ''}" data-group-id="${escapeHtml(group.id)}">${body}${childrenHtml(rest)}</div>`;
  };

  let html = '';
  if (!groupPinned && pinnedSessionIds.size > 0 && filteredSessions.some((s) => pinnedSessionIds.has(s.id))) {
    html += `<div class="pinned-regroup-banner">
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="17" x2="12" y2="3"/><path d="M5 10l7-7 7 7"/><line x1="4" y1="21" x2="20" y2="21"/></svg>
          Group pinned sessions
        </div>`;
  }

  if (zenGroup) {
    const group = sgGroupById(zenGroup);
    sessionsList.innerHTML =
      sgGroupHtml(group, sessionFilter !== 'active') ||
      `${sgHeaderHtml(group, countHtml([]))}<div class="sg-empty">No sessions match the filters</div>`;
  } else if (zenProject) {
    sessionsList.innerHTML =
      projectBlock(zenProject, filteredSessions) +
      (filteredSessions.length || sessionFilter !== 'active'
        ? ''
        : '<div class="sg-empty">No active sessions. Select "All Sessions" to see all</div>');
  } else if (sessionFilter === 'active') {
    // Group active sessions by project
    // Auto-expand a collapsed section when newly-active work lands in it (live refresh).
    expandActiveGroups({ onlyNew: true });
    html += sgSectionHtml(false);

    const groups = new Map();
    const ungrouped = [];
    for (const session of sgRest) {
      const key = sessionProjectKey(placementOf(session));
      if (key) {
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(session);
      } else {
        ungrouped.push(session);
      }
    }
    if (!groupPinned && (pinnedSessionIds.size > 0 || stickySessionIds.size > 0)) {
      for (const [, arr] of groups) arr.sort(pinSort);
      ungrouped.sort(pinSort);
    }

    // Stable group order: preserve existing order, put new groups first, sorted by recency.
    // Grouped projects stay in the array (they are just not rendered here), so dragging one
    // back out restores its old slot instead of jumping to the top.
    const latestByPath = new Map();
    for (const s of filteredSessions) {
      const key = sessionProjectKey(s);
      if (!key) continue;
      const t = new Date(s.modifiedAt).getTime();
      latestByPath.set(key, Math.max(latestByPath.get(key) ?? -Infinity, t));
    }
    const byRecency = [...latestByPath.keys()].sort((a, b) => latestByPath.get(b) - latestByPath.get(a));
    const loadedPaths = new Set(sessions.map(sessionProjectKey));
    stableGroupOrder = mergeOrder(PROJECT_ORDER_KEY, stableGroupOrder, loadedPaths, byRecency);
    const sortedGroups = stableGroupOrder.filter((p) => groups.has(p)).map((p) => [p, groups.get(p)]);

    // The section header is rendered even when nothing is left under it: it is the drop target
    // for ungrouping. Its body is skipped while collapsed — nothing would be visible, and this is
    // the whole project list, re-parsed on every live refresh.
    const sectioned = sessionGroups.length > 0;
    let projectsHtml = '';
    if (!sectioned || !collapsedProjectGroups.has(SECTION_PROJECTS)) {
      for (const [projectPath, projectSessions] of sortedGroups) {
        projectsHtml += projectBlock(projectPath, projectSessions);
      }

      if (ungrouped.length > 0 && sortedGroups.length > 0) {
        const isCollapsed = collapsedProjectGroups.has('__ungrouped__');
        projectsHtml += `
            <div class="project-group-header${isCollapsed ? ' collapsed' : ''}" data-group-path="__ungrouped__">
              ${groupChevronSvg()}
              <span class="group-name">Ungrouped</span>
              ${countHtml(ungrouped)}
            </div>
            <div class="project-group-sessions${isCollapsed ? ' collapsed' : ''}">
              ${renderGroupSessions(ungrouped, pinKey('__ungrouped__'))}
            </div>
          `;
      } else {
        projectsHtml += nestedCards(ungrouped);
      }
    }

    const noProjects = sortedGroups.length === 0 && ungrouped.length === 0;
    html += sectioned ? sectionHtml(SECTION_PROJECTS, 'Projects', true, projectsHtml, noProjects) : projectsHtml;

    sessionsList.innerHTML = html + outsideHtml;
  } else {
    const sectioned = sessionGroups.length > 0;
    const restHtml = sectioned && collapsedProjectGroups.has(SECTION_SESSIONS) ? '' : nestedCards(sgRest);
    const tail = sectioned ? sectionHtml(SECTION_SESSIONS, 'Sessions', true, restHtml, sgRest.length === 0) : restHtml;
    sessionsList.innerHTML = html + sgSectionHtml(true) + tail + outsideHtml;
  }
  restoreSessionCursor();
}

function restoreSessionCursor() {
  const navItems = getNavigableItems();
  const allSessions = getSessionItems();
  const activeIdx = allSessions.findIndex((el) => el.classList.contains('active'));
  if (activeIdx >= 0 && (selectedSessionIdx < 0 || sessionJustSelected)) {
    const navIdx = navItems.indexOf(allSessions[activeIdx]);
    selectedSessionIdx = navIdx >= 0 ? navIdx : 0;
    selectedSessionKbId = allSessions[activeIdx].dataset.sessionId || null;
    sessionJustSelected = false;
  }

  if (selectedSessionKbId && focusZone === 'sidebar') {
    const restoredIdx = navItems.findIndex((el) => getKbId(el) === selectedSessionKbId);
    if (restoredIdx >= 0) {
      selectedSessionIdx = restoredIdx;
      navItems[restoredIdx].classList.add('kb-selected');
    } else {
      selectedSessionIdx = -1;
      selectedSessionKbId = null;
    }
  } else if (focusZone === 'sidebar' && selectedSessionIdx >= 0) {
    if (navItems.length > 0) {
      const clamped = Math.min(selectedSessionIdx, navItems.length - 1);
      selectedSessionIdx = clamped;
      const el = navItems[clamped];
      selectedSessionKbId = getKbId(el);
      el.classList.add('kb-selected');
    } else {
      selectedSessionIdx = -1;
      selectedSessionKbId = null;
    }
  }
}

function renderSession() {
  noSession.style.display = 'none';
  sessionView.classList.add('visible');

  const session = sessions.find((s) => s.id === currentSessionId);
  if (!session) return;

  const displayName = session.name || session.description || currentSessionId;

  sessionTitle.textContent = displayName;

  // Build meta text with project path and description
  const projectName = session.project ? pathBasename(session.project) : null;
  const metaParts = [`${currentTasks.length} tasks`];
  if (projectName) {
    metaParts.push(projectName);
  }
  if (session.description && session.description !== displayName) {
    metaParts.push(session.description);
  }
  metaParts.push(formatDate(session.modifiedAt));
  sessionMeta.textContent = metaParts.join(' · ');

  const completed = currentTasks.filter((t) => t.status === 'completed').length;
  const percent = currentTasks.length > 0 ? Math.round((completed / currentTasks.length) * 100) : 0;

  progressPercent.textContent = `${percent}% done`;
  progressBar.style.width = `${percent}%`;
  const hasInProgress = currentTasks.some((t) => t.status === 'in_progress');
  progressBar.classList.toggle('shimmer', hasInProgress && percent < 100);

  updateOwnerFilter();
  renderKanban();
  renderSessions();
}

// Claude Code keeps a blocker's id in blockedBy after the blocker completes.
function findTask(id) {
  return currentTasks.find((t) => t.id === id);
}

function openBlockers(task) {
  return (task.blockedBy || []).filter((id) => findTask(id)?.status !== 'completed');
}

function renderOwnerBadge(task) {
  const c = getOwnerColor(task.owner);
  const style = `background:${c.bg};color:${c.color}`;
  const target = task.ownerSessionId;
  if (!target) return `<span class="task-owner-badge" style="${style}">${escapeHtml(task.owner)}</span>`;
  return `<button type="button" class="task-owner-badge task-owner-link" style="${style}" title="Open dispatched session" onclick="event.stopPropagation(); revealSession('${escAttrJs(target)}')">${ICON_DISPATCHED}${escapeHtml(task.owner)}</button>`;
}

// Card chips that a tool writing the task file adds: metadata.chips = [{label, title?, tone?}], tone one of
// muted, warn, accent. The writer is outside cck, so the list is capped and every field is checked.
function taskChips(task) {
  const chips = task.metadata?.chips;
  if (!Array.isArray(chips)) return [];
  return chips
    .filter((c) => typeof c?.label === 'string' && c.label.trim())
    .slice(0, 4)
    .map((c) => ({
      label: c.label.trim().slice(0, 24),
      title: typeof c.title === 'string' ? c.title.slice(0, 200) : '',
      tone: ['muted', 'warn', 'accent'].includes(c.tone) ? c.tone : 'muted',
    }));
}

function renderTaskChips(chips) {
  return chips
    .map(
      (c) =>
        `<span class="task-chip task-chip-${escapeHtml(c.tone)}"${c.title ? ` title="${escapeHtml(c.title)}"` : ''}>${escapeHtml(c.label)}</span>`,
    )
    .join('');
}

function renderTaskCard(task) {
  const blockers = openBlockers(task);
  const isBlocked = blockers.length > 0;
  const statusClass = task.status.replace('_', '-');
  const actualSessionId = currentSessionId || '';
  const isDim = task.metadata?.dim === true;
  const chips = taskChips(task);
  const state = [task.status.replace('_', ' '), ...chips.map((c) => c.label)].join(', ');

  return `
        <div
          role="listitem"
          tabindex="0"
          data-hub-part="task-card"
          data-task-id="${escapeHtml(task.id)}"
          data-session-id="${escapeHtml(actualSessionId)}"
          onclick="showTaskDetail('${escAttrJs(task.id)}', '${escAttrJs(actualSessionId)}')"
          draggable="true"
          ondragstart="onCardDragStart(event)"
          ondragend="onCardDragEnd(event)"
          class="task-card ${statusClass} ${isBlocked ? 'blocked' : ''} ${isDim ? 'dim' : ''}"
          aria-label="${escapeHtml(task.subject)} — ${escapeHtml(state)}">
          <div class="task-id">
            <span data-hub-part="task-number">#${escapeHtml(task.id)}</span>
            ${renderTaskChips(chips)}
            ${isBlocked ? `<span class="task-blocked" title="Blocked">waiting on ${blockers.map((id) => `#${escapeHtml(id)}`).join(' ')}</span>` : ''}
            ${task.owner ? renderOwnerBadge(task) : ''}
          </div>
          <div class="task-title">${escapeHtml(task.subject)}</div>
          ${task.status === 'in_progress' && task.activeForm ? `<div class="task-active">${escapeHtml(task.activeForm)}</div>` : ''}
          ${task.description ? `<div class="task-desc">${escapeHtml(task.description.split('\n')[0])}</div>` : ''}
        </div>
      `;
}

//#endregion

//#region KANBAN
// Rewrite a column only when its markup actually changed: SSE ticks fire on any task-file
// write (updatedAt bumps, agent refreshes), and an unconditional innerHTML rebuild makes
// the whole board blink for updates with nothing visible in them (#41).
function setColumnHtml(el, html) {
  if (el._lastHtml === html) return;
  el._lastHtml = html;
  el.innerHTML = html;
}

function renderKanban() {
  let filtered = currentTasks.filter((t) => !isInternalTask(t));
  if (ownerFilter) {
    filtered = filtered.filter((t) => t.owner === ownerFilter);
  }
  const pending = filtered.filter((t) => t.status === 'pending');
  const inProgress = filtered.filter((t) => t.status === 'in_progress');
  const completed = filtered.filter((t) => t.status === 'completed');

  pendingCount.textContent = pending.length;
  inProgressCount.textContent = inProgress.length;
  completedCount.textContent = completed.length;

  const emptyIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"/></svg>`;
  const plusIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 5v14M5 12h14"/></svg>`;

  // Adding is a live text input inside the column, so a background refresh would blow it
  // away mid-typing -- leave the column alone until the input is gone.
  if (!addingTask) {
    const addTile = canAddTask()
      ? `<button type="button" class="column-add${pending.length ? '' : ' empty'}" onclick="startAddTask(this, event)" title="Ctrl+Click opens the dialog with a description. You can also ask the agent to add tasks with its TaskCreate tool. Make sure CLAUDE_CODE_ENABLE_TASKS is set in its environment.">${plusIcon}<span>Add task</span></button>`
      : '';
    setColumnHtml(
      pendingTasks,
      pending.length > 0
        ? pending.map(renderTaskCard).join('') + addTile
        : addTile || `<div class="column-empty">${emptyIcon}<div>No pending tasks</div></div>`,
    );
  }

  setColumnHtml(
    inProgressTasks,
    inProgress.length > 0
      ? inProgress.map(renderTaskCard).join('')
      : `<div class="column-empty">${emptyIcon}<div>No active tasks</div></div>`,
  );

  setColumnHtml(
    completedTasks,
    completed.length > 0
      ? completed.map(renderTaskCard).join('')
      : `<div class="column-empty">${emptyIcon}<div>No completed tasks</div></div>`,
  );

  if (selectedTaskId) {
    const card =
      document.querySelector(
        `.task-card[data-task-id="${escSel(selectedTaskId)}"][data-session-id="${escSel(selectedSessionId)}"]`,
      ) || document.querySelector(`.task-card[data-task-id="${escSel(selectedTaskId)}"]`);
    if (card) {
      if (focusZone === 'board' && !taskHighlightDimmed) card.classList.add('selected');
    } else {
      selectedTaskId = null;
      selectedSessionId = null;
    }
    if (selectedTaskId && detailPanel.classList.contains('visible')) {
      showTaskDetail(selectedTaskId, selectedSessionId);
    }
  }
}

//#endregion

//#region ADD_TASK
let addingTask = false;

// A task the user types is theirs to place, and the only session it can belong to is the
// one on screen.
function canAddTask() {
  return viewMode === 'session' && !!currentSessionId;
}

async function postTask(subject, description = '', sessionId = currentSessionId) {
  const res = await api(apiPath`/api/tasks/${sessionId}`, { method: 'POST', body: { subject, description } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  // The response carries the finished task, and the watcher will resend it within the
  // SSE debounce anyway -- so show it now rather than paying a session refetch for it.
  const { task } = await res.json();
  if (sessionId === currentSessionId) currentTasks.push(task);
}

// task.add from the hub: the subject goes on the board on screen; with none, the Add task dialog opens.
async function addTaskFromHub({ subject, description }) {
  if (!canAddTask()) return showToast('Open a session to add a task', 'info');
  const text = subject?.trim();
  if (!text) return openTaskDialog(true);
  try {
    await postTask(text, description?.trim());
    if (!addingTask) renderKanban();
  } catch (error) {
    console.error('Failed to create task:', error);
    showToast('Failed to create task', 'error');
  }
}

// The Add task dialog: the hub opens it by voice and fills it as the user speaks. The task goes to
// the session that was on screen when it opened.
let taskDialogSession = null;
const taskDialogOpen = () => document.getElementById('task-modal').classList.contains('visible');

function openTaskDialog(focus = false) {
  if (terminalPaneFocused()) leaveTerminalPane();
  taskDialogSession = currentSessionId;
  const session = sessions.find((s) => s.id === currentSessionId);
  document.getElementById('task-modal-session').textContent = session ? sessionDisplayName(session) : '';
  document.getElementById('task-subject').value = '';
  document.getElementById('task-description').value = '';
  setFormError('task-error', '');
  renderTaskDialog();
  document.getElementById('task-modal').classList.add('visible');
  if (focus) document.getElementById('task-subject').focus();
}

function closeTaskDialog() {
  hideModalOverlay('task-modal');
  taskDialogSession = null;
  taskDialogVoice = false;
  setTaskVoiceState('');
}

function renderTaskDialog() {
  const subject = document.getElementById('task-subject');
  document.getElementById('task-save').disabled = subject.readOnly || !subject.value.trim();
}

function fillTaskDialog(subject, description) {
  fillTaskField('task-subject', subject);
  fillTaskField('task-description', description);
  renderTaskDialog();
}

// Voice fills a field: it flashes, and a long text shows its newest words.
function fillTaskField(id, value) {
  const field = document.getElementById(id);
  if (field.value === value) return;
  field.value = value;
  field.scrollTop = field.scrollHeight;
  if (value) flashTaskField(field, 'task-filled');
}

function flashTaskField(field, cls) {
  field.classList.remove('task-filled', 'task-moved');
  void field.offsetWidth;
  field.classList.add(cls);
}

async function saveTaskDialog() {
  const subject = document.getElementById('task-subject').value.trim();
  if (!subject || !taskDialogSession) return;
  const save = document.getElementById('task-save');
  save.disabled = true;
  try {
    await postTask(subject, document.getElementById('task-description').value.trim(), taskDialogSession);
    closeTaskDialog();
    if (!addingTask) renderKanban();
  } catch (error) {
    console.error('Failed to create task:', error);
    setFormError('task-error', 'Failed to create task');
    renderTaskDialog();
  }
}

// The title can take a model call after the release; a quick answer shows no loading at all.
const TASK_TITLING_DELAY_MS = 300;
let taskTitlingTimer = null;

// A hold fills a dialog: it glows, shows the badge, and its fields are read-only, so typing cannot
// race the voice. A hold whose last call never comes (the hub page reloaded) runs `onStale` after
// VOICE_STALE_MS, longer than a task title's model call.
const VOICE_STALE_MS = 20_000;
const voiceStale = new Map();

function setModalVoice(modal, fields, state, onStale) {
  clearTimeout(voiceStale.get(modal));
  if (state) voiceStale.set(modal, setTimeout(onStale, VOICE_STALE_MS));
  if ((modal.dataset.voice ?? '') === state) return;
  if (state) modal.dataset.voice = state;
  else delete modal.dataset.voice;
  for (const field of fields) field.readOnly = !!state;
  modal.querySelector('.voice-mic').hidden = !state;
}

// 'listening' while the user speaks, 'titling' while the title is on its way, '' when the dialog is
// the user's.
function setTaskVoiceState(state) {
  clearTimeout(taskTitlingTimer);
  if (state === 'titling') {
    taskTitlingTimer = setTimeout(() => applyTaskVoiceState(state), TASK_TITLING_DELAY_MS);
    return;
  }
  applyTaskVoiceState(state);
}

function applyTaskVoiceState(state) {
  const subject = document.getElementById('task-subject');
  const fields = [subject, document.getElementById('task-description')];
  setModalVoice(document.querySelector('.task-modal'), fields, state, () => {
    taskDialogVoice = false;
    setTaskVoiceState('');
  });
  subject.classList.toggle('task-titling', state === 'titling');
  subject.placeholder = state === 'titling' ? 'Writing a title…' : 'What to do';
  document.getElementById('task-modal-mic-label').textContent = state === 'titling' ? 'Writing a title' : 'Listening';
  renderTaskDialog();
}

// Set from a hold's first task.live until its last call or a close, so a final call that lands
// after the user closed the dialog does not open it again.
let taskDialogVoice = false;

// task.live from the hub: while the user speaks, the words so far as the description; `pending` on
// release; then `final` with the title and the description. A short task moves up into the title.
function liveTaskFromHub(p) {
  if (p.cancel === 'true') return taskDialogVoice && closeTaskDialog();
  const last = p.final === 'true';
  if (!taskDialogVoice && !last && p.pending !== 'true' && canAddTask()) {
    if (!taskDialogOpen()) openTaskDialog();
    taskDialogVoice = true;
    setTaskVoiceState('listening');
  }
  if (!taskDialogVoice) return last && !canAddTask() && showToast('Open a session to add a task', 'info');
  if (p.pending === 'true') return setTaskVoiceState('titling');
  if (!last) {
    setTaskVoiceState('listening');
    return fillTaskField('task-description', p.description ?? '');
  }
  const subject = document.getElementById('task-subject');
  taskDialogVoice = false;
  setTaskVoiceState('');
  if (p.subject !== undefined) {
    const moved = !p.description && p.subject === document.getElementById('task-description').value.trim();
    fillTaskDialog(p.subject, p.description ?? '');
    if (moved) flashTaskField(subject, 'task-moved');
  }
  if (p.submit === 'true') return saveTaskDialog();
  const save = document.getElementById('task-save');
  (save.disabled ? subject : save).focus();
}

function initTaskDialog() {
  const subject = document.getElementById('task-subject');
  const description = document.getElementById('task-description');
  subject.addEventListener('input', renderTaskDialog);
  document.querySelector('.task-modal').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      return closeTaskDialog();
    }
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    if (e.target !== subject && e.target !== description) return;
    e.preventDefault();
    e.stopPropagation();
    saveTaskDialog();
  });
}
initTaskDialog();

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function startAddTask(tile, e) {
  if (addingTask) return;
  if (e?.ctrlKey || e?.metaKey) return openTaskDialog(true);
  addingTask = true;

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'form-input column-add-input';
  input.placeholder = 'Task subject, Enter to add';
  // The input mutates the column outside setColumnHtml — drop the cache so the
  // next render rebuilds instead of skipping on a stale match.
  pendingTasks._lastHtml = null;
  tile.replaceWith(input);
  input.focus();

  const reset = () => {
    addingTask = false;
    renderKanban();
  };

  const save = async () => {
    // Enter and blur both submit, and Enter's own save disables the input -- which blurs
    // it. Dropping both handlers first is what keeps that from posting the subject twice.
    input.onkeydown = null;
    input.onblur = null;

    const subject = input.value.trim();
    if (!subject) return reset();
    input.disabled = true;
    try {
      await postTask(subject);
      addingTask = false;
      renderKanban();
    } catch (error) {
      console.error('Failed to create task:', error);
      showToast('Failed to create task', 'error');
      reset();
    }
  };

  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      save();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      input.onblur = null;
      reset();
    }
  };
  input.onblur = () => save();
}
//#endregion

//#region DRAG_DROP
// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function onCardDragStart(e) {
  const card = e.target.closest('.task-card');
  if (!card) return;
  card.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData(
    'text/plain',
    JSON.stringify({
      taskId: card.dataset.taskId,
      sessionId: card.dataset.sessionId,
    }),
  );
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function onCardDragEnd(e) {
  const card = e.target.closest('.task-card');
  if (card) card.classList.remove('dragging');
  // biome-ignore lint/suspicious/useIterableCallbackReturn: forEach side-effect
  document.querySelectorAll('.column-tasks.drag-over').forEach((el) => el.classList.remove('drag-over'));
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function onColumnDragOver(e) {
  // A sidebar session/project drag has nothing to do with task status — don't offer the board
  // as a drop target for it.
  if (sgDrag) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  e.currentTarget.classList.add('drag-over');
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function onColumnDragLeave(e) {
  if (!e.currentTarget.contains(e.relatedTarget)) {
    e.currentTarget.classList.remove('drag-over');
  }
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
async function onColumnDrop(e) {
  if (sgDrag) return;
  e.preventDefault();
  e.currentTarget.classList.remove('drag-over');
  const newStatus = e.currentTarget.dataset.status;
  let data;
  try {
    data = JSON.parse(e.dataTransfer.getData('text/plain'));
  } catch (_) {
    return;
  }
  const { taskId, sessionId } = data;
  const task = sessionId === currentSessionId && findTask(taskId);
  if (!task || task.status === newStatus) return;
  const oldStatus = task.status;
  task.status = newStatus;
  renderKanban();
  try {
    const res = await api(apiPath`/api/tasks/${sessionId}/${taskId}`, { method: 'PUT', body: { status: newStatus } });
    if (res.ok) return;
  } catch (_) {}
  if (task.status === newStatus) {
    task.status = oldStatus;
    renderKanban();
  }
}

//#endregion

//#region SESSION_GROUPS
// User-named groups that hold whole projects and individual sessions, dragged in from the
// sidebar. They render above the project groups. Membership is a workspace preference kept on
// the server; an id missing from `sessions` is NOT proof the session is gone (sessionLimit
// windows the list), so membership is never garbage-collected on load. Transient groups go only
// on a full Active list (sgSweepTransient).
const SESSION_GROUPS_KEY = 'sessionGroups';
const SG_ACTION_SELECTOR =
  '.session-pin-btn, .team-info-btn, .plan-indicator, .scratchpad-badge, .bookmarks-badge, .linked-docs-badge, .project-new-btn, .header-pad-btn, .group-path-toggle, .pinned-ungroup-btn, .sg-action';

// Collapse state shares the existing `collapsedGroups` key; this namespace keeps it from
// colliding with a project path or the __ungrouped__ / __pinned_* sentinels.
function groupChevronSvg(size = 12) {
  return `<svg class="group-chevron" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg>`;
}

function sgKey(id) {
  return `__group_${id}__`;
}

// Collapse key of a project's pinned sub-section. The ungrouped spelling predates this helper
// and is kept so saved collapse state still matches.
function pinKey(projectPath) {
  return projectPath === '__ungrouped__' ? '__pinned___ungrouped__' : `__pinned_${projectPath}__`;
}

// The server keeps the groups (`/api/groups`, lib/user-groups.js). `sessionGroups` in localStorage
// is the copy from before that: the board imports it once and never writes it, so it stays as a
// backup.
const GROUPS_MIGRATED_AT = 'groupsMigratedAt';
let sgRev = null;
let sgSaving = null;
let sgDirty = false;
let sgUnsent = false;
let sgSeenRev = 0;

// Until it succeeds the board shows no groups, and it tries again on the next load or SSE reconnect.
async function syncSessionGroups() {
  const migrated = !!store.getItem(GROUPS_MIGRATED_AT);
  const local = migrated ? null : store.readJson(SESSION_GROUPS_KEY);
  const hasLocal = local?.groups?.length > 0;
  try {
    const res = hasLocal
      ? await api('/api/groups/import', { method: 'POST', body: { groups: local.groups } })
      : await api('/api/groups');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    sgTakeServer(await res.json());
    if (!migrated) store.setItem(GROUPS_MIGRATED_AT, new Date().toISOString());
    if (sgSeenRev > sgRev) sgRefresh(sgSeenRev);
  } catch (e) {
    console.warn('[groups] server sync failed:', e.message);
  }
}

// The SSE event for this board's own write often arrives before the write's response.
async function sgRefresh(rev = Infinity) {
  await sgSaving;
  if (sgRev !== null && sgRev >= rev) return;
  const data = await getJson('/api/groups');
  if (data) sgTakeServer(data);
}

function sgTakeServer(data, force = false) {
  if (!Number.isInteger(data?.rev) || (!force && sgRev !== null && data.rev <= sgRev)) return;
  sgRev = data.rev;
  sgApplyState(data);
  renderSessions();
}

// An event during the first sync is kept, because the sync's read may be older than it.
function onGroupChanged(data) {
  if (!Number.isInteger(data?.rev)) return;
  sgSeenRev = Math.max(sgSeenRev, data.rev);
  if (sgRev !== null && data.rev > sgRev) sgRefresh(data.rev);
}

// Keys in the order the server writes them, because sgTakeCleaned compares the JSON.
function sgApplyState(saved) {
  const list = saved?.groups;
  sessionGroups = (Array.isArray(list) ? list : [])
    .filter((g) => g && typeof g.id === 'string')
    .map((g) => ({
      id: g.id,
      name: typeof g.name === 'string' && g.name.trim() ? g.name : 'Group',
      parent: typeof g.parent === 'string' ? g.parent : null,
      members: (Array.isArray(g.members) ? g.members : [])
        .filter((m) => m && (m.type === 'project' || m.type === 'session') && typeof m.ref === 'string')
        .map((m) => {
          const out = { type: m.type, ref: m.ref };
          if (typeof m.under === 'string' && m.under) out.under = m.under;
          if (m.loose === true) out.loose = true;
          if (typeof m.parent === 'string' && m.parent) out.parent = m.parent;
          return out;
        }),
      ...(g.transient === true ? { transient: true } : {}),
      ...(g.bare === true ? { bare: true } : {}),
    }));
}

function persistSessionGroups() {
  sessionGroups = groupTree.settle(sessionGroups);
  if (sgRev === null) {
    showToast('Groups are not loaded from the server; this change is not saved', 'error');
    return;
  }
  sgDirty = true;
  // In a microtask, so the edits of one action go out in one write.
  sgSaving ??= Promise.resolve()
    .then(sgFlush)
    .finally(() => {
      sgSaving = null;
    });
}

// Writes run one at a time; edits made meanwhile go out in the next write. A 409 means another
// board wrote first: its state wins and this board's unsent edit is dropped. A write that does not
// reach the server is sent again on SSE reconnect.
async function sgFlush() {
  while (sgDirty) {
    sgDirty = false;
    let res;
    try {
      res = await api('/api/groups', {
        method: 'PUT',
        body: { rev: sgRev, groups: sessionGroups },
      });
    } catch (e) {
      console.warn('[groups] save failed:', e.message);
      sgUnsent = true;
      showToast('Groups not saved: the server is unreachable. Retrying when it is back', 'error');
      return;
    }
    sgUnsent = false;
    const data = await res.json().catch(() => null);
    if (res.ok && Number.isInteger(data?.rev)) {
      sgRev = data.rev;
      if (!sgDirty) sgTakeCleaned(data);
      continue;
    }
    showToast(
      res.status === 409
        ? 'Groups changed in another window; showing the latest'
        : `Groups not saved (${data?.error || res.status})`,
      res.status === 409 ? undefined : 'error',
    );
    sgDirty = false;
    const fresh = res.status === 409 ? data : await getJson('/api/groups');
    if (fresh) sgTakeServer(fresh, true);
  }
}

// The server drops what breaks its rules (a member in two groups, a group past the limit) and
// trims long names; the board shows what was saved.
function sgTakeCleaned(data) {
  if (JSON.stringify(data.groups) === JSON.stringify(sessionGroups)) return;
  sgApplyState(data);
  renderSessions();
}

function sgGroupById(id) {
  return sessionGroups.find((g) => g.id === id) || null;
}

// Matches MAX_DEPTH in lib/user-groups.js.
const SG_MAX_DEPTH = 8;

function kbSelectedGroup() {
  if (focusZone !== 'sidebar') return null;
  const header = sessionsList.querySelector('.session-group-header.kb-selected');
  return header ? sgGroupById(header.dataset.groupId) : null;
}

function sgSubtreeIds(rootId) {
  const ids = new Set([rootId]);
  for (const id of ids) for (const g of sessionGroups) if (g.parent === id) ids.add(g.id);
  return ids;
}

// The group, then its parents up to the top.
function sgAncestors(group) {
  const chain = [];
  for (let g = group; g && chain.length < SG_MAX_DEPTH; g = sgGroupById(g.parent)) chain.push(g);
  return chain;
}

function sgPathOf(group) {
  return sgAncestors(group)
    .map((g) => g.name)
    .reverse()
    .join('/');
}

// Groups the sidebar search holds open: each has a group below it that the search names.
let sgSearchOpen = null;

function sgCollapsed(id) {
  return collapsedProjectGroups.has(sgKey(id)) && !sgSearchOpen?.has(id);
}

function sgSearchGroupIds(query) {
  const ids = new Set();
  for (const group of sessionGroups) {
    if (fuzzyMatch(sgPathOf(group), query)) for (const g of sgAncestors(group)) ids.add(g.id);
  }
  return ids;
}

function sgGroupOf(type, ref) {
  return groupTree.memberGroup(sessionGroups, type, ref);
}

const sgMemberOf = (group, type, ref) => group?.members.find((m) => m.type === type && m.ref === ref);

function sgSessionParent(id) {
  return sgMemberOf(sgGroupOf('session', id), 'session', id)?.parent || null;
}

// An individually placed session wins over the placement of its project.
function sgGroupForSession(session) {
  return groupTree.sessionGroup(sessionGroups, placementOf(session));
}

// A `dispatch start --child` session, or a fork from the Fork menu, renders in its parent's place,
// unless the user placed or unnested it or the parent is not in the rendered list. Set by
// renderSessions, so every other placement lookup (drag, pins, search, reveal) agrees with what
// the sidebar shows.
let childAnchors = new Map();
const placementOf = (session) => childAnchors.get(session.id) ?? session;

function computeChildAnchors(list) {
  return groupTree.childAnchors(sessionGroups, list);
}

function setNestChild(id, child) {
  const s = sessions.find((x) => x.id === id);
  if (!s?.nest || !!s.nest.child === child || (child && !s.nest.parent)) return;
  s.nest = { ...s.nest, child };
  if (child && sgGroupOf('session', id)) {
    sgDetach('session', id);
    persistSessionGroups();
  }
  api(`/api/dispatch/${encodeURIComponent(id)}/child`, { method: 'POST', body: { child } })
    .then(async (res) => {
      if (res.ok) return;
      const data = await res.json().catch(() => null);
      showToast(`Not saved (${data?.error || res.status})`, 'error');
      fetchSessions(false).catch(() => {});
    })
    .catch(() => showToast('Not saved: the server is unreachable', 'error'));
}

function sgListFiltered() {
  return !!searchQuery || activityFilter.size > 0 || (!!filterProject && filterProject !== '__recent__');
}

// A transient group (`dispatch start --group` made it) goes once the Active view shows none of its
// sessions: they ended or were dismissed. A session still starting has no card yet, so its
// terminal or placeholder counts. Only the full Active list can tell, so other views keep them.
function sgSweepTransient() {
  if (sgRev === null || !sessionGroups.some((g) => g.transient)) return;
  if (zenGroup || zenProject || zenMode || sessionFilter !== 'active' || sessionsHasMore || sgListFiltered()) return;
  const shown = new Set(getFilteredSessions().map((s) => s.id));
  const starting = (id) => !dismissedSessionIds.has(id) && (runningTerminals.has(id) || dispatchSpecs.has(id));
  const present = (m) => m.type !== 'session' || shown.has(m.ref) || starting(m.ref);
  const gone = groupTree.cascade(sessionGroups, (g) => !!g.transient && !g.members.some(present));
  if (!gone.size) return;
  let collapsed = false;
  for (const g of gone) collapsed = collapsedProjectGroups.delete(sgKey(g.id)) || collapsed;
  if (collapsed) persistCollapsedGroups();
  sessionGroups = sessionGroups.filter((g) => !gone.has(g));
  persistSessionGroups();
}

const childDepthClass = (depth) => (depth ? ` sg-child sg-depth-${depth}` : '');

function dispatchedTitle({ parent }) {
  const starter = parent && sessions.find((s) => s.id === parent);
  const by = starter ? sessionDisplayName(starter) : 'another session';
  return `Started by ${by}${parent ? ' — click to reveal it' : ''}`;
}

// A group the user edits is theirs: Keep, a rename or a placement clears the flag.
function sgKeep(group) {
  delete group.transient;
}

function sgBareOf(projectPath) {
  const group = sgGroupOf('project', projectPath);
  return group?.bare ? group : null;
}

// The session members that render in a project's block of the group.
function sgMembersUnder(group, projectPath) {
  const sessionOf = (id) => sessions.find((s) => s.id === id) ?? { id };
  return group.members.filter((m) => m.type === 'session' && groupTree.hostOf(group, sessionOf(m.ref)) === projectPath);
}

// The project's bare group; made at the end of its level when it has none.
function sgEnsureBare(projectPath) {
  const from = sgGroupOf('project', projectPath);
  if (from?.bare) return from;
  const carried = from ? sgMembersUnder(from, projectPath) : [];
  if (from) from.members = from.members.filter((m) => m.ref !== projectPath && !carried.includes(m));
  const group = {
    id: sgNewId(),
    name: pathBasename(projectPath),
    parent: from?.id ?? null,
    members: [{ type: 'project', ref: projectPath }, ...carried],
    bare: true,
  };
  sessionGroups.push(group);
  return group;
}

// A group's own projects draw before its child groups. To put one between them, they all become
// children, in front of the others, so nothing else moves.
function sgLiftProjects(groupId) {
  const made = sgGroupById(groupId)
    .members.filter((m) => m.type === 'project')
    .map((m) => sgEnsureBare(m.ref));
  const rest = sessionGroups.filter((g) => !made.includes(g));
  const at = rest.findIndex((g) => g.parent === groupId);
  rest.splice(at < 0 ? rest.length : at, 0, ...made);
  sessionGroups = rest;
}

function sgDetach(type, ref) {
  for (const g of sessionGroups) {
    g.members = g.members.filter((m) => !(m.type === type && m.ref === ref));
  }
}

// Where a session renders inside a group: the project block it was moved under, its own
// project's block, or - when the user lifted it out - the group's own loose list.
function sgHostOf(group, placed) {
  if (!group || !placed) return null;
  return groupTree.hostOf(group, placementOf(placed));
}
// `opts.under` places the session under another project block of the group; `opts.loose` lifts it
// out of its project block onto the group's own level. `opts.parent` follows the server's place():
// left out, a move inside the group keeps it; null clears it. `opts.project` is the project of a
// session that is not in `sessions` yet.
function sgAssign(groupId, type, ref, opts = {}) {
  const group = sgGroupById(groupId);
  if (!group) return;
  sgKeep(group);
  const parent = opts.parent !== undefined ? opts.parent : sgMemberOf(group, type, ref)?.parent;
  const bare = type === 'project' ? sgBareOf(ref) : null;
  const carried = bare ? sgMembersUnder(bare, ref) : [];
  sgDetach(type, ref);
  // Pulling a whole project in supersedes the individual placements of its sessions.
  if (type === 'project') {
    for (const s of sessions) if (sessionProjectKey(s) === ref) sgDetach('session', s.id);
  }
  const own = type === 'session' ? (opts.project ?? sessionProjectKey(sessions.find((s) => s.id === ref))) : null;
  // Under its own project block is simply the natural placement - no override needed.
  const under = opts.under && opts.under !== own ? opts.under : null;
  const loose = !under && !!opts.loose;
  const covered =
    type === 'session' && !under && !loose && group.members.some((m) => m.type === 'project' && m.ref === own);
  // The group already holds the session's project — a separate placement would only strand
  // the card at the bottom of the group, away from its project block.
  if (!covered || parent) {
    const member = { type, ref };
    if (under) member.under = under;
    if (loose) member.loose = true;
    if (parent) member.parent = parent;
    group.members.push(member);
  }
  for (const { loose: _loose, ...m } of carried) group.members.push({ ...m, under: ref });
  persistSessionGroups();
}

function sgDefaultFolder(group) {
  let recent = null;
  for (const s of sessions) {
    if (s.placeholder || sgGroupForSession(s) !== group) continue;
    if (!recent || (s.modifiedAt || '') > (recent.modifiedAt || '')) recent = s;
  }
  return sessionProjectKey(recent) || group.members.find((m) => m.type === 'project')?.ref || null;
}

const sgNewId = () => `g_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// `first` puts the group above its siblings, where the user's click was.
function sgCreateGroup(name, parent = null, first = false) {
  const into = parent && sgCanNest(null, parent) ? parent : null;
  const base = (name || '').trim();
  let title = base;
  for (let n = sgSiblings(into).length + 1; !title || sgSiblingNamed(title, into); n++)
    title = `${base || 'Group'} ${n}`;
  const group = {
    id: sgNewId(),
    name: title,
    parent: into,
    members: [],
  };
  if (first) sessionGroups.unshift(group);
  else sessionGroups.push(group);
  sgReveal(group);
  persistSessionGroups();
  return group;
}

// Opens what hides the group; with `self`, the group too, so what landed in it shows.
function sgReveal(group, self = false) {
  let changed = collapsedProjectGroups.delete(SECTION_GROUPS);
  for (const g of sgAncestors(self ? group : sgGroupById(group.parent))) {
    changed = collapsedProjectGroups.delete(sgKey(g.id)) || changed;
  }
  if (changed) persistCollapsedGroups();
}

const sgMovedText = (name, parent) => `Moved “${name}” to ${parent ? sgPathOf(sgGroupById(parent)) : 'the top level'}`;

const sgSnapshot = () => JSON.stringify(sessionGroups);

// A toast button that puts the groups back as `before`, a snapshot, had them.
const sgUndo = (before, flashId) => ({
  label: 'Undo',
  onClick: () => {
    sessionGroups = JSON.parse(before);
    persistSessionGroups();
    renderSessions();
    if (flashId) sgFlashGroup(flashId);
  },
});

function sgAfterMove(groupId, text, before) {
  renderSessions();
  sgFlashGroup(groupId);
  showToast(text, null, sgUndo(before));
}

function sgLevelsBelow(id) {
  let levels = 0;
  for (const g of sessionGroups) if (g.parent === id) levels = Math.max(levels, 1 + sgLevelsBelow(g.id));
  return levels;
}

// Whether group `id` (null: a new group) may sit in `parent`, by the server's rules (wouldCycle in
// lib/user-groups.js): no cycle, and no group more than SG_MAX_DEPTH levels deep.
function sgCanNest(id, parent) {
  if (parent == null) return true;
  if (!sgGroupById(parent) || (id && sgSubtreeIds(id).has(parent))) return false;
  return sgAncestors(sgGroupById(parent)).length + (id ? sgLevelsBelow(id) : 0) < SG_MAX_DEPTH;
}

const sgSameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

function sgSiblings(parent) {
  return sessionGroups.filter((g) => (g.parent ?? null) === (parent ?? null));
}

function sgSiblingNamed(name, parent, except = null) {
  return groupTree.siblingNamed(sessionGroups, name, parent, except);
}

// A named group around the item, for the user to rename; a placed project's bare group becomes it.
function sgGroupAround(type, ref, name) {
  const bare = type === 'project' ? sgBareOf(ref) : null;
  if (bare) {
    groupTree.unwrap(sessionGroups, bare);
    persistSessionGroups();
    return bare;
  }
  const group = sgCreateGroup(name);
  sgAssign(group.id, type, ref);
  return group;
}

// The steps of a typed path such as "Clients / Acme", or why it is not one.
function sgParsePath(text) {
  const steps = text.split('/').map((step) => step.trim());
  if (steps.some((step) => !step)) return { error: 'a path needs a name between each “/”.' };
  if (steps.length > SG_MAX_DEPTH) return { error: `a path has at most ${SG_MAX_DEPTH} steps.` };
  return { steps };
}

// Why group `id` cannot go into `parent`, or '' when it can.
function sgMoveProblem(id, parent) {
  const group = sgGroupById(id);
  if (!group) return 'That group is gone';
  if (!sgCanNest(id, parent)) {
    return parent && sgSubtreeIds(id).has(parent)
      ? 'A group cannot go into itself'
      : `Groups nest at most ${SG_MAX_DEPTH} deep`;
  }
  const where = parent ? `“${sgGroupById(parent).name}”` : 'The top level';
  return !group.bare && sgSiblingNamed(group.name, parent, id)
    ? `${where} already has a group named “${group.name}”`
    : '';
}

function sgFindPath(path) {
  return groupTree.named(sessionGroups).find((g) => sgSameName(sgPathOf(g), path)) || null;
}

// The group a typed path names, as the CLI reads it: each step is a child of the step before.
// Missing steps are made. Null when a step is empty or the path is too deep.
function sgEnsurePath(path) {
  const { steps } = sgParsePath(path);
  if (!steps) return null;
  let parent = null;
  for (const step of steps) {
    const at = parent?.id ?? null;
    parent = sgSiblingNamed(step, at) || sgCreateGroup(step.slice(0, 120), at);
  }
  return parent;
}

// Groups in the order the sidebar draws them, each with its depth. Bare ones hold nothing else, so
// they are not a place to move to.
function sgTreeRows(exclude = new Set()) {
  const ids = new Set(sessionGroups.map((g) => g.id));
  const rows = [];
  const walk = (parent, depth) => {
    for (const g of groupTree.named(sessionGroups)) {
      const p = g.parent && ids.has(g.parent) ? g.parent : null;
      if (p !== parent || exclude.has(g.id) || depth >= SG_MAX_DEPTH) continue;
      rows.push({ group: g, depth });
      walk(g.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

// Puts a group in `parent` (null: the top level), next to the sibling `near` or after its siblings.
// Returns why it did not, or '' when it did.
function sgMoveGroup(id, { parent = null, near = null, after = false } = {}) {
  const problem = sgMoveProblem(id, parent);
  if (problem || near === id) return problem;
  const group = sgGroupById(id);
  sessionGroups = sessionGroups.filter((g) => g !== group);
  group.parent = parent;
  const at = near ? sessionGroups.findIndex((g) => g.id === near) : -1;
  if (at < 0) sessionGroups.push(group);
  else sessionGroups.splice(after ? at + 1 : at, 0, group);
  sgReveal(group);
  persistSessionGroups();
  return '';
}

// A block is a group or a project header, {kind, ref}. Its level is the group it sits in: null is
// the top, undefined a project that is not placed.
function sgLevelOf({ kind, ref }) {
  if (kind === 'group') return sgGroupById(ref)?.parent ?? null;
  const group = sgGroupOf('project', ref);
  return group ? (group.bare ? group.parent : group.id) : undefined;
}

// Puts a block next to the placed block `near`, or last in `parent`. Returns why it did not, or ''.
function sgPlaceBlock({ kind, ref }, { parent = null, near = null, after = false }) {
  const member = near?.kind === 'project' && !sgBareOf(near.ref);
  if (kind === 'project' && member) {
    if (sgGroupOf('project', ref)?.id !== parent) sgAssign(parent, 'project', ref);
    sgReorderProject(parent, ref, near.ref, after);
    return '';
  }
  const problem =
    kind === 'group'
      ? sgMoveProblem(ref, parent)
      : sgCanNest(null, parent)
        ? ''
        : `Groups nest at most ${SG_MAX_DEPTH} deep`;
  if (problem) return problem;
  if (member) sgLiftProjects(parent);
  const id = kind === 'group' ? ref : sgEnsureBare(ref).id;
  const nearId = near?.kind === 'project' ? sgBareOf(near.ref).id : near?.ref;
  return sgMoveGroup(id, { parent, near: nearId, after });
}

// The projects that are not placed keep their order in this browser.
function sgOrderProject(ref, near, after) {
  const order = insertNear(
    stableGroupOrder.filter((p) => p !== ref),
    (p) => p === near,
    ref,
    after,
  );
  if (order) stableGroupOrder = saveOrder(PROJECT_ORDER_KEY, stableGroupOrder, order);
}

const SG_BLOCK_HEADERS = '.session-group-header[data-group-id], .project-group-header[data-project-path]';

function sgBlockHeader({ kind, ref }) {
  return [...sessionsList.querySelectorAll(SG_BLOCK_HEADERS)].find((el) => {
    const block = sgDragPayload(el);
    return block.kind === kind && block.ref === ref;
  });
}

// The block drawn before (-1) or after (1) this one on its level.
function sgNeighbor(block, dir) {
  const header = sgBlockHeader(block);
  if (!header) return null;
  const level = [...header.parentElement.children].filter((el) => el.matches(SG_BLOCK_HEADERS));
  const next = level[level.indexOf(header) + dir];
  return next ? sgDragPayload(next) : null;
}

function sgNudge(block, dir) {
  const near = sgNeighbor(block, dir);
  if (!near) return;
  const parent = sgLevelOf(near);
  if (parent === undefined) sgOrderProject(block.ref, near.ref, dir > 0);
  else sgPlaceBlock(block, { parent, near, after: dir > 0 });
  renderSessions();
  sgFlashBlock(block);
}

// First on the top level, so the user sees it land.
function sgTopSlot() {
  const first = sgSiblings(null)[0];
  return { parent: null, near: first ? { kind: 'group', ref: first.id } : null };
}

function sgDeleteGroup(id) {
  const parent = sgGroupById(id)?.parent ?? null;
  sessionGroups = sessionGroups.filter((g) => g.id !== id);
  for (const g of sessionGroups) {
    if (g.parent !== id) continue;
    if (!g.bare) g.name = groupTree.freeName(sessionGroups, g.name, parent);
    g.parent = parent;
  }
  if (collapsedProjectGroups.delete(sgKey(id))) persistCollapsedGroups();
  persistSessionGroups();
}

async function sgConfirmDelete(group) {
  const kids = groupTree.named(sessionGroups).filter((g) => g.parent === group.id).length;
  const up = group.parent ? `into “${sgGroupById(group.parent)?.name}”` : 'to the top level';
  const kidsNote = kids ? ` Its ${kids === 1 ? 'subgroup moves' : `${kids} subgroups move`} ${up}.` : '';
  const ok = await confirmModal({
    title: 'Delete this group?',
    message: `Its sessions and projects go back to the list below Groups.${kidsNote}`,
    chip: group.name,
    okLabel: 'Delete group',
  });
  if (ok) {
    const before = sgSnapshot();
    sgDeleteGroup(group.id);
    renderSessions();
    showToast(`Deleted group “${group.name}”`, null, sgUndo(before, group.id));
  }
  return ok;
}

// Move one project of a group next to another — the user's own order inside the group.
function sgReorderProject(groupId, ref, near, after) {
  const group = sgGroupById(groupId);
  const member = sgMemberOf(group, 'project', ref);
  if (!member || ref === near) return;
  const members = insertNear(
    group.members.filter((m) => m !== member),
    (m) => m.type === 'project' && m.ref === near,
    member,
    after,
  );
  if (!members) return;
  group.members = members;
  persistSessionGroups();
}

// Typing a group name should surface the sessions inside it and inside its child groups.
function sgSearchMatchIds(query) {
  const ids = new Set();
  if (!query) return ids;
  const hits = new Set(sessionGroups.filter((g) => fuzzyMatch(g.name, query)).map((g) => g.id));
  if (hits.size === 0) return ids;
  const underHit = (g) => {
    for (let p = g, n = 0; p && n < SG_MAX_DEPTH; p = sgGroupById(p.parent), n++) if (hits.has(p.id)) return true;
    return false;
  };
  const hitIds = new Set(sessionGroups.filter(underHit).map((g) => g.id));
  for (const s of sessions) {
    const group = sgGroupForSession(s);
    if (group && hitIds.has(group.id)) ids.add(s.id);
  }
  return ids;
}

const PAD_SVG =
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>';

function headerPadBtnHtml(key, label) {
  const has = _hasScratchpad(key);
  return `<span class="header-pad-btn${has ? ' has-pad' : ''}" onclick="event.stopPropagation(); showScratchpad('${escAttrJs(key)}')" title="${has ? 'Open' : 'New'} scratchpad for ${escapeHtml(label)} (N)">${PAD_SVG}</span>`;
}

const SG_GROUPS_LABEL = `.sg-section-toggle[data-group-path="${SECTION_GROUPS}"], .sg-new-row`;
const SG_ADD_HTML = '<span class="sg-section-add" role="button" title="New group">+</span>';
const SG_NEW_ROW_HTML =
  '<div class="sg-new-row" role="button" title="Groups hold sessions, projects and other groups"><span class="sg-new-row-idle">+ New group</span><span class="sg-new-row-drop">Drop here to start a group</span></div>';
const GROUP_SVG =
  '<svg class="sg-project-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><title>Group</title><path d="M12 2 2 7l10 5 10-5z"/><path d="m2 12 10 5 10-5"/><path d="m2 17 10 5 10-5"/></svg>';
const SUBGROUP_SVG =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>';

// The empty group whose first name field is open: Escape there takes the group away again.
let sgFreshId = null;

function sgNewGroup(parent = null) {
  const group = sgCreateGroup('', parent, true);
  sgFreshId = group.id;
  sgBeginRename(group.id);
}

function sgFoldAll(collapse) {
  for (const g of groupTree.named(sessionGroups)) {
    if (collapse) collapsedProjectGroups.add(sgKey(g.id));
    else collapsedProjectGroups.delete(sgKey(g.id));
  }
  collapsedProjectGroups.delete(SECTION_GROUPS);
  persistCollapsedGroups();
  renderSessions();
}

// Scrolls to a block and marks it for a moment, so a move shows where the item went.
const sgFlashGroup = (id) => sgFlashBlock({ kind: 'group', ref: id });

function sgFlashBlock(block) {
  const header = sgBlockHeader(block);
  if (!header) return;
  header.scrollIntoView({ block: 'nearest' });
  header.classList.add('sg-flash');
}

function sgHeaderHtml(group, countHtml) {
  const collapsed = sgCollapsed(group.id);
  const editing = sgEditingId === group.id;
  const nameHtml = editing
    ? `<input class="sg-name-input" type="text" value="${escapeHtml(group.name)}" aria-label="Group name" spellcheck="false">`
    : `<span class="group-name">${escapeHtml(group.name)}</span>`;
  const hint = group.transient
    ? 'goes when its sessions leave the Active view'
    : 'drop sessions, projects or groups here; right-click for more';
  const attrs = `class="session-group-header${group.transient ? ' sg-transient' : ''}${collapsed ? ' collapsed' : ''}${group.id === zenGroup ? ' sg-zen' : ''}" draggable="${editing ? 'false' : 'true'}" data-group-id="${escapeHtml(group.id)}" title="${escapeHtml(group.name)} — ${hint}"`;
  const actions = `${group.transient ? '<span class="sg-action sg-keep" title="Keep this group after its sessions end">Keep</span>' : ''}
          <span class="sg-action sg-sub" title="New subgroup in ${escapeHtml(group.name)}">${SUBGROUP_SVG}</span>
          ${terminalAvailable() ? `<span class="sg-action sg-new" title="New session in ${escapeHtml(group.name)}">${PLUS_SVG}</span>` : ''}
          <span class="sg-action sg-rename" title="Rename group (F2)"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg></span>
          <span class="sg-action sg-more" title="Move, delete and more (or right-click)"><svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></span>
          ${headerPadBtnHtml(_groupScratchpadKey(group.id), group.name)}`;
  return `
        <div ${attrs} data-group-path="${escapeHtml(sgKey(group.id))}">
          ${groupChevronSvg()}
          ${GROUP_SVG}
          ${nameHtml}
          ${actions}
          ${countHtml}
        </div>`;
}

//#region SESSION_GROUPS_RENAME
// The name is edited in place. While the field is live, renderSessions() defers (an SSE
// refresh would otherwise replace the input mid-keystroke) — see the guard in renderSessions.
let sgEditingId = null;

function sgIsEditing() {
  return !!sgEditingId && !!sessionsList.querySelector('.sg-name-input');
}

function sgBeginRename(id) {
  sgEditingId = id;
  renderSessions();
  const input = sessionsList.querySelector('.sg-name-input');
  if (!input) {
    sgEditingId = null;
    return;
  }
  input.scrollIntoView({ block: 'nearest' });
  input.select();
}

function sgCommitRename(input, save) {
  const group = sgGroupById(sgEditingId);
  const value = input.value.trim();
  if (save && group && value && sgSiblingNamed(value, group.parent, group.id)) {
    showToast(`This level already has a group named “${value}”`, 'error');
    input.select();
    return;
  }
  sgEditingId = null;
  const fresh = group?.id === sgFreshId;
  sgFreshId = null;
  if (!save && fresh && !group.members.length) {
    sgDeleteGroup(group.id);
  } else if (save && group && value && value !== group.name) {
    group.name = value;
    sgKeep(group);
    persistSessionGroups();
  }
  renderSessions();
}
//#endregion

//#region SESSION_GROUPS_DND
// At most one zone is lit, so the reference is enough - dragover fires many times a second.
let sgLitZone = null;
let sgDragEl = null;
const SG_LIT_CLASSES = ['sg-drop-over', 'sg-insert-before', 'sg-insert-after', 'sg-insert-parent', 'sg-drop-blocked'];
const SG_LIT_SELECTOR = SG_LIT_CLASSES.map((c) => `.${c}`).join(', ');

function sgClearDropTargets() {
  sgLitZone?.classList.remove(...SG_LIT_CLASSES);
  sgLitZone = null;
}

function sgLightDropTarget(zone, cls = 'sg-drop-over') {
  if (sgLitZone === zone && zone.classList.contains(cls)) return;
  sgClearDropTargets();
  zone.classList.add(cls);
  sgLitZone = zone;
}

// A session dropped on the edge of a card in its own list moves next to it. `share` is the part
// of the card's height on each edge that means insert; the middle keeps its group gesture.
function sgInsertHit(card, e, share) {
  const rect = card.getBoundingClientRect();
  const y = e.clientY - rect.top;
  const after = y > rect.height * (1 - share);
  if (!after && y >= rect.height * share) return null;
  return { zone: card, cls: after ? 'sg-insert-after' : 'sg-insert-before', insert: { card, after } };
}

// Outside the Active filter the sidebar sorts ungrouped cards itself, so only a group's members,
// which keep their own order, take an insert there.
function sgSiblingCard(target) {
  if (sgDrag?.kind !== 'session' || !sgDragEl) return null;
  const card = target.closest('.session-item');
  if (!card || card === sgDragEl || card.parentElement !== sgDragEl.parentElement) return null;
  if (sessionFilter === 'active') return card;
  const group = sgGroupOf('session', sgDrag.ref);
  return group && sgGroupOf('session', card.dataset.sessionId) === group ? card : null;
}

function sgDescendsFrom(id, ancestor) {
  for (let p = sgSessionParent(id), n = 0; p && n < SG_MAX_DEPTH; p = sgSessionParent(p), n++) {
    if (p === ancestor) return true;
  }
  return false;
}

// A child group's header drops into its parent group on its top edge, and wherever its own group
// would refuse the drop. Without it a session in the child group has no way up when the parent's
// header is off screen: the gap above is a few pixels.
// A child group renders inside its parent's body, so that body is the parent's drop zone.
function sgParentEdgeHit(target, e, hit) {
  const header = sgDrag?.kind === 'group' ? null : target.closest('.session-group-header[data-group-id]');
  const parentBody = header?.parentElement.closest('.session-group-sessions[data-group-id]');
  if (!parentBody) return null;
  const rect = header.getBoundingClientRect();
  if (e.clientY - rect.top > rect.height * 0.4 && hit) return null;
  const up = sgGroupDropZone(parentBody);
  return up ? { ...up, zone: header, cls: 'sg-insert-parent' } : null;
}

// A dragged group or project goes next to a block on the edge of its header, and to the top level
// on the Groups label. The middle of a group's header takes a dragged group in; for a project,
// sgGroupDropZone says what the middle does.
function sgBlockDragHit(target, e) {
  const { kind, ref: id } = sgDrag;
  const isGroup = kind === 'group';
  if (isGroup && !sgGroupById(id)) return null;
  const from = sgLevelOf(sgDrag);
  const label = target.closest(SG_GROUPS_LABEL);
  if (label) {
    if (!isGroup && label.matches('.sg-new-row')) return null;
    return from === null ? null : { zone: label, blockMove: isGroup ? { parent: null } : sgTopSlot() };
  }
  const header = target.closest(SG_BLOCK_HEADERS);
  const near = header && sgDragPayload(header);
  if (!near || (near.kind === kind && near.ref === id)) return null;
  const parent = sgLevelOf(near);
  if (isGroup && parent === undefined) return null;
  const onMember = near.kind === 'project' && parent !== undefined && !sgBareOf(near.ref);
  let canInto;
  if (near.kind === 'project') canInto = !isGroup && (!onMember || from !== parent);
  else if (isGroup) canInto = from !== near.ref && sgCanNest(id, near.ref);
  else canInto = sgGroupOf('project', id)?.id !== near.ref;
  const rect = header.getBoundingClientRect();
  const y = (e.clientY - rect.top) / rect.height;
  const edge = canInto ? 0.3 : 0.5;
  const allowed = (!isGroup && onMember) || sgCanNest(isGroup ? id : null, parent);
  if (allowed && (y < edge || y >= 1 - edge)) {
    const after = y >= 0.5;
    // Below an open block means below its whole body, so the line is drawn there.
    const body = after && !header.classList.contains('collapsed') ? getGroupSessionsContainer(header) : null;
    return {
      zone: body || header,
      cls: after ? 'sg-insert-after' : 'sg-insert-before',
      ...(parent === undefined ? { listMove: { near: near.ref, after } } : { blockMove: { parent, near, after } }),
    };
  }
  if (!canInto || !isGroup) return null;
  // A drop the move rules refuse still lands, so its toast gives the reason.
  return {
    zone: header,
    cls: sgMoveProblem(id, near.ref) ? 'sg-drop-blocked' : undefined,
    blockMove: { parent: near.ref },
  };
}

function sgDropZone(target, e) {
  if (sgDrag?.kind === 'group') return sgBlockDragHit(target, e);
  const block = sgDrag?.kind === 'project' ? sgBlockDragHit(target, e) : null;
  if (block) return block;
  const hit = sgGroupDropZone(target);
  const edge = sgParentEdgeHit(target, e, hit);
  if (edge) return edge;
  const sibling = sgSiblingCard(target);
  // Where the middle of a card does nothing, the whole card is an insert target.
  return (sibling && sgInsertHit(sibling, e, hit ? 0.25 : 0.5)) || hit;
}

function sgInsertSession(dragId, { card, after }) {
  const ref = card.dataset.sessionId;
  const group = card.closest('.project-group-sessions') ? null : sgGroupOf('session', ref);
  if (group && sgGroupOf('session', dragId)?.id === group.id) {
    // Loose sessions in a named group follow the group's member order, not the sidebar order.
    // A card set next to another becomes its sibling: it takes that card's parent.
    const { parent: _old, ...moved } = sgMemberOf(group, 'session', dragId);
    const parent = sgMemberOf(group, 'session', ref)?.parent;
    if (parent && parent !== dragId && !sgDescendsFrom(parent, dragId)) moved.parent = parent;
    const members = insertNear(
      group.members.filter((m) => !(m.type === 'session' && m.ref === dragId)),
      (m) => m.type === 'session' && m.ref === ref,
      moved,
      after,
    );
    if (!members) return;
    group.members = members;
    persistSessionGroups();
    return;
  }
  const order = insertNear(
    sessionOrder.filter((id) => id !== dragId),
    (id) => id === ref,
    dragId,
    after,
  );
  if (order) sessionOrder = saveOrder(SESSION_ORDER_KEY, sessionOrder, order);
}

function sgDragPayload(el) {
  if (el.classList.contains('session-group-header')) return { kind: 'group', ref: el.dataset.groupId };
  // data-project-path is on real project headers only, so the sentinels drop out by themselves.
  if (el.classList.contains('project-group-header')) {
    return el.dataset.projectPath ? { kind: 'project', ref: el.dataset.projectPath } : null;
  }
  if (el.classList.contains('session-item')) return { kind: 'session', ref: el.dataset.sessionId };
  return null;
}

// Resolve the element under the pointer to a legal drop zone for the in-flight drag.
// Returns {zone} to ungroup, {zone, groupId} to assign, {zone, pairWith}/{zone, pairSession}
// to stack two ungrouped items into a brand-new group, or {zone, newGroup} to start a group.
function sgGroupDropZone(target) {
  if (!sgDrag || sgDrag.kind === 'group') return null;
  const label = target.closest(SG_GROUPS_LABEL);
  if (label) {
    return sgDrag.kind === 'project' && !label.matches('.sg-new-row') ? null : { zone: label, newGroup: true };
  }
  const base =
    '.sg-ungroup-zone, .session-group-header, .session-group-sessions, .project-group-header, .project-group-sessions';
  // A dragged project pairs with the project block it lands in, not with the card under the
  // pointer; a dragged session can stack onto another session.
  const zone = target.closest(sgDrag.kind === 'session' ? `.session-item, ${base}` : base);
  if (!zone) return null;
  const dragGroup = sgGroupOf(sgDrag.kind, sgDrag.ref);
  const dragSession = sgDrag.kind === 'session' ? sessions.find((x) => x.id === sgDrag.ref) : null;
  const anchored = !!dragSession && childAnchors.has(dragSession.id);
  if (zone.classList.contains('sg-ungroup-zone'))
    return dragGroup ? { zone } : anchored ? { zone, unnest: true } : null;
  const fromGroup = dragSession ? sgGroupForSession(dragSession) : dragGroup;
  const fromGroupId = fromGroup?.id || null;
  // A drop that lands on the host the session already has changes nothing, and highlighting it
  // promises a move that never happens.
  const fromHost = dragSession ? sgHostOf(fromGroup, dragSession) : null;
  const groupId = zone.dataset.groupId;
  if (groupId) {
    if (!dragSession) return dragGroup?.id === groupId ? null : { zone, groupId };
    if (fromGroupId !== groupId) return { zone, groupId };
    // Already in this group: its own level is a move only out of a project block or from under
    // a parent session.
    return fromHost || sgSessionParent(dragSession.id) ? { zone, groupId, loose: true, parent: null } : null;
  }
  const targetSessionId = zone.dataset.sessionId;
  if (targetSessionId) {
    if (targetSessionId === sgDrag.ref) return null;
    if (dragSession?.nest?.parent === targetSessionId) return anchored ? null : { zone, nest: true };
    const targetSession = sessions.find((s) => s.id === targetSessionId);
    const targetGroup = targetSession ? sgGroupForSession(targetSession) : null;
    const targetGroupId = targetGroup?.id || null;
    if (targetGroup) {
      // Stacking onto a card nests the dragged session under it, in that card's placement, project
      // block included.
      if (sgSessionParent(sgDrag.ref) === targetSessionId && fromGroupId === targetGroupId) return null;
      if (sgDescendsFrom(targetSessionId, sgDrag.ref)) return null;
      const targetHost = sgHostOf(targetGroup, targetSession);
      return {
        zone,
        groupId: targetGroupId,
        ...(targetHost ? { under: targetHost } : { loose: true }),
        parent: targetSessionId,
      };
    }
    return { zone, pairSession: targetSessionId };
  }
  const path = zone.dataset.projectPath;
  if (!path || path === sgDrag.ref) return null;
  if (anchored && sessionProjectKey(dragSession) === path) return { zone, unnest: true };
  // Dropping onto a project that already sits in a group means "join that group".
  const pathGroup = sgGroupOf('project', path);
  if (pathGroup) {
    if (!dragSession) {
      if (pathGroup.bare) return { zone, pairWith: path };
      if (dragGroup !== pathGroup) return { zone, groupId: pathGroup.id };
      const at = (ref) => pathGroup.members.findIndex((m) => m.type === 'project' && m.ref === ref);
      const near = { kind: 'project', ref: path };
      return { zone, blockMove: { parent: pathGroup.id, near, after: at(sgDrag.ref) < at(path) } };
    }
    return fromHost === path && fromGroupId === pathGroup.id ? null : { zone, groupId: pathGroup.id, under: path };
  }
  // Stacking a session onto its own project block would only fold it back where it sits today.
  if (dragSession && sessionProjectKey(dragSession) === path) return null;
  return { zone, pairWith: path };
}

function sgOnDragStart(e) {
  // With text selected on the page, the browser starts the drag on the text node.
  const target = e.target.closest ? e.target : e.target.parentElement;
  const el = target.closest('.session-group-header, .project-group-header, .session-item');
  if (!el || target.closest(SG_ACTION_SELECTOR)) {
    e.preventDefault();
    return;
  }
  const payload = sgDragPayload(el);
  if (!payload?.ref) {
    e.preventDefault();
    return;
  }
  sgDrag = payload;
  sgDragEl = el;
  el.classList.add('sg-dragging');
  sessionsList.classList.add('sg-dragging-active');
  sessionsList.classList.toggle('sg-dragging-group', payload.kind === 'group');
  sessionsList.classList.toggle('sg-dragging-block', payload.kind !== 'session');
  e.dataTransfer.effectAllowed = 'move';
  try {
    e.dataTransfer.setData('text/plain', JSON.stringify(payload));
  } catch (_) {}
}

function sgOnDragOver(e) {
  const hit = sgDropZone(e.target, e);
  // Moving onto a spot that refuses the drop has to put the previous highlight out, or two zones
  // stay lit and the one under the pointer is not the one that would receive the drop.
  if (!hit) {
    sgClearDropTargets();
    return;
  }
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  sgLightDropTarget(hit.zone, hit.cls);
}

function sgOnDrop(e) {
  const hit = sgDropZone(e.target, e);
  if (!hit) return;
  e.preventDefault();
  e.stopPropagation();
  const drag = sgDrag;
  if (hit.blockMove) {
    sgMoveBlock(drag, hit.blockMove, sgFinishDrag);
    return;
  }
  if (hit.listMove) {
    const before = sgSnapshot();
    const placed = sgGroupOf('project', drag.ref);
    if (placed) {
      sgDetach('project', drag.ref);
      persistSessionGroups();
    }
    sgOrderProject(drag.ref, hit.listMove.near, hit.listMove.after);
    sgFinishDrag();
    if (placed) showToast(sgRemovedText('project', drag.ref, placed), null, sgUndo(before));
    return sgFlashBlock(drag);
  }
  if (hit.insert) {
    sgInsertSession(drag.ref, hit.insert);
    sgFinishDrag();
    return;
  }
  if (hit.nest) {
    setNestChild(drag.ref, true);
    sgFinishDrag();
    return;
  }
  // Any other move takes a `--child` session out of its starter's place for good, so it stays
  // where it was put after it leaves a group.
  if (drag.kind === 'session') setNestChild(drag.ref, false);
  if (hit.unnest) {
    sgFinishDrag();
    return;
  }
  if (hit.newGroup) {
    const group = sgCreateGroup(drag.kind === 'project' ? pathBasename(drag.ref) : '', null, true);
    sgAssign(group.id, drag.kind, drag.ref);
    sgFinishDrag();
    sgBeginRename(group.id);
    return;
  }
  if (hit.pairWith || hit.pairSession) {
    // Stacked onto an ungrouped item: seed a group, then let the user name it in place.
    const target = hit.pairWith
      ? { type: 'project', ref: hit.pairWith, path: hit.pairWith }
      : {
          type: 'session',
          ref: hit.pairSession,
          path: sessionProjectKey(sessions.find((s) => s.id === hit.pairSession)),
        };
    const group = sgGroupAround(target.type, target.ref, target.path ? pathBasename(target.path) : '');
    sgAssign(group.id, drag.kind, drag.ref);
    sgFinishDrag();
    sgBeginRename(group.id);
    return;
  }
  const before = sgSnapshot();
  const from = sgGroupOf(drag.kind, drag.ref);
  let moved = '';
  if (hit.groupId) {
    if (from?.id !== hit.groupId) moved = `Moved to ${sgPathOf(sgGroupById(hit.groupId))}`;
    sgAssign(hit.groupId, drag.kind, drag.ref, {
      under: hit.under,
      loose: hit.loose,
      parent: hit.parent,
    });
    // A drop shows where the card landed; a move from the context menu leaves the group as it was.
    sgReveal(sgGroupById(hit.groupId), true);
  } else {
    sgDetach(drag.kind, drag.ref);
    persistSessionGroups();
    if (from) moved = sgRemovedText(drag.kind, drag.ref, from);
  }
  sgFinishDrag();
  if (moved) showToast(moved, null, sgUndo(before));
}

const sgRemovedText = (kind, ref, from) =>
  kind === 'project' && from.bare
    ? `Moved “${pathBasename(ref)}” back to the project list`
    : `Removed from “${from.name}”`;

// A reorder on one level is undone by the same move; a new level may be off screen, so it is told.
function sgMoveBlock(block, to, render = renderSessions) {
  const before = sgSnapshot();
  const from = sgLevelOf(block);
  const problem = sgPlaceBlock(block, to);
  render();
  if (problem) return showToast(problem, 'error');
  sgFlashBlock(block);
  const level = sgLevelOf(block);
  if (level === from) return;
  const name = block.kind === 'group' ? sgGroupById(block.ref).name : pathBasename(block.ref);
  showToast(sgMovedText(name, level), null, sgUndo(before, block.kind === 'group' ? block.ref : null));
}

function sgFinishDrag() {
  sgDrag = null;
  sgDragEl = null;
  sgClearDropTargets();
  sessionsList.classList.remove('sg-dragging-active', 'sg-dragging-group', 'sg-dragging-block');
  // biome-ignore lint/suspicious/useIterableCallbackReturn: forEach side-effect
  document.querySelectorAll('.sg-dragging').forEach((el) => el.classList.remove('sg-dragging'));
  renderSessions();
}

function sgOnDragEnd() {
  if (!sgDrag) {
    sgClearDropTargets();
    sessionsList.classList.remove('sg-dragging-active');
    return;
  }
  sgFinishDrag();
}

function initSessionGroupsDnd() {
  sessionsList.addEventListener('dragstart', sgOnDragStart);
  sessionsList.addEventListener('dragover', sgOnDragOver);
  sessionsList.addEventListener('dragleave', (e) => {
    const zone = e.target.closest?.(SG_LIT_SELECTOR);
    if (zone && !zone.contains(e.relatedTarget)) sgClearDropTargets();
  });
  sessionsList.addEventListener('drop', sgOnDrop);
  sessionsList.addEventListener('dragend', sgOnDragEnd);
  sessionsList.addEventListener('contextmenu', sgOnContextMenu);
  sessionsList.addEventListener('dblclick', (e) => {
    const header = e.target.closest('.session-group-header .group-name')?.closest('.session-group-header');
    if (header) sgBeginRename(header.dataset.groupId);
  });
  // The Menu key fires contextmenu at the focused element, which by then is our menu.
  document.addEventListener('contextmenu', (e) => {
    if (e.target.closest?.('.sg-menu, .pane-menu')) e.preventDefault();
  });
  sessionsList.addEventListener('keydown', (e) => {
    const input = e.target.closest?.('.sg-name-input');
    if (!input) return;
    // Keep the sidebar's own single-key shortcuts out of the field.
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      sgCommitRename(input, true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      sgCommitRename(input, false);
    }
  });
  sessionsList.addEventListener('focusout', (e) => {
    const input = e.target.closest?.('.sg-name-input');
    if (input && sgEditingId) sgCommitRename(input, true);
  });
  // HTML5 drag-and-drop never fires on touch, and cck ships as a PWA.
  sessionsList.addEventListener('touchstart', sgOnTouchStart, { passive: true });
  sessionsList.addEventListener('touchend', sgCancelLongPress);
  sessionsList.addEventListener('touchmove', sgCancelLongPress, { passive: true });
}
//#endregion

//#region SESSION_GROUPS_MENU
// Non-drag path: right-click or long-press a session / project header.
let sgLongPressTimer = null;

function sgCloseMenu(restore) {
  document.removeEventListener('keydown', sgMenuKeydown, true);
  const menu = document.getElementById('sg-menu');
  if (menu) {
    menu.remove();
    takeMenuFocus(restore);
  }
}

// Run in the capture phase: the global handler would otherwise read these keys as sidebar shortcuts.
function menuKeydown(e, items, close) {
  const i = items.indexOf(document.activeElement);
  e.stopPropagation();
  if (e.key === 'Enter' || e.key === ' ') return;
  e.preventDefault();
  let next = null;
  if (matchKey(e, 'ArrowDown')) next = (i + 1) % items.length;
  else if (matchKey(e, 'ArrowUp')) next = i < 0 ? items.length - 1 : (i - 1 + items.length) % items.length;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = items.length - 1;
  else if (e.key === 'Escape' || e.key === 'Tab') close(true);
  if (next !== null) items[next]?.focus();
}

let menuReturnFocus = null;

// Only when nothing else has taken focus: it is on body, or still inside what is closing.
function restoreFocusTo(el, closing) {
  const now = document.activeElement;
  if (el?.isConnected && (!now || now === document.body || closing?.contains(now))) el.focus();
}

function takeMenuFocus(restore) {
  if (restore) restoreFocusTo(menuReturnFocus);
  menuReturnFocus = null;
}

function placeMenu(menu, x, y) {
  menuReturnFocus = document.activeElement;
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - rect.width - 8)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - rect.height - 8)}px`;
}

function sgMenuKeydown(e) {
  const menu = document.getElementById('sg-menu');
  if (!menu || e.ctrlKey || e.altKey || e.metaKey) return;
  menuKeydown(e, [...menu.querySelectorAll('.sg-menu-item:not([disabled])')], sgCloseMenu);
}

const SG_MENU_TARGETS = '.session-item, .project-group-header, .session-group-header';

function sgOpenMenuForKbSelection() {
  const el = sessionsList.querySelector('.kb-selected');
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  if (el.matches(SG_GROUPS_LABEL)) {
    sgOpenMenu(rect.left + 16, rect.bottom, 'section', '');
    return true;
  }
  if (!el.matches(SG_MENU_TARGETS)) return false;
  const payload = sgDragPayload(el);
  if (!payload?.ref) return false;
  sgOpenMenu(rect.left + 16, rect.bottom, payload.kind, payload.ref);
  return true;
}

// A long list of groups is a picker with a filter, not a menu that runs off the screen.
const SG_MENU_MAX_ROWS = 12;
const sgMenuItem = (attrs, text) => `<button class="sg-menu-item" role="menuitem" ${attrs}>${text}</button>`;

// The groups a move can go to, drawn as the tree the sidebar shows.
const SG_HERE = ' <span class="sg-menu-here">· it is here</span>';

function sgMoveRowsHtml(rows, here = null) {
  if (rows.length > SG_MENU_MAX_ROWS) return sgMenuItem('data-sg-action="find"', 'Find a group…');
  return rows
    .map(({ group, depth }) =>
      sgMenuItem(
        `data-sg-move="${escapeHtml(group.id)}" style="padding-left: ${8 + depth * 12}px" title="${escapeHtml(sgPathOf(group))}"${group.id === here ? ' disabled' : ''}`,
        escapeHtml(group.name) + (group.id === here ? SG_HERE : ''),
      ),
    )
    .join('');
}

function sgSectionMenuHtml() {
  return `
        <div class="sg-menu-label" aria-hidden="true">Groups</div>
        ${sgMenuItem('data-sg-action="add"', 'New group')}
        ${sgMenuItem('data-sg-action="collapse"', 'Collapse all')}
        ${sgMenuItem('data-sg-action="expand"', 'Expand all')}`;
}

function sgNudgeItemsHtml(block) {
  return `${sgNeighbor(block, -1) ? sgMenuItem('data-sg-action="up"', 'Move up') : ''}
        ${sgNeighbor(block, 1) ? sgMenuItem('data-sg-action="down"', 'Move down') : ''}`;
}

function sgGroupMenuHtml(group) {
  const targets = sgTreeRows(sgSubtreeIds(group.id)).filter((r) => sgCanNest(group.id, r.group.id));
  const moves = targets.length
    ? `<div class="sg-menu-label" aria-hidden="true">Move group into</div>
        ${sgMenuItem(`data-sg-move="__top__"${group.parent ? '' : ' disabled'}`, `Top level${group.parent ? '' : SG_HERE}`)}
        ${sgMoveRowsHtml(targets, group.parent)}`
    : '';
  return `
        <div class="sg-menu-label" aria-hidden="true">Group</div>
        ${sgMenuItem('data-sg-action="sub"', 'New subgroup')}
        ${sgMenuItem('data-sg-action="rename" title="F2"', 'Rename')}
        ${terminalAvailable() ? sgMenuItem('data-sg-action="new"', 'New session here') : ''}
        ${group.transient ? sgMenuItem('data-sg-action="keep" title="Keep this group after its sessions end"', 'Keep') : ''}
        ${groupTree.canBeBare(sessionGroups, group) ? sgMenuItem('data-sg-action="bare" title="Keep its place, without the group around it"', 'Show as a project') : ''}
        ${sgNudgeItemsHtml({ kind: 'group', ref: group.id })}
        ${moves}
        <button class="sg-menu-item sg-menu-remove" role="menuitem" data-sg-action="delete" title="Ctrl+D">Delete group</button>`;
}

function sgOpenMenu(x, y, kind, ref) {
  sgCloseMenu();
  sgClosePicker();
  closePaneMenu();
  const menu = document.createElement('div');
  menu.id = 'sg-menu';
  menu.className = 'sg-menu';
  menu.setAttribute('role', 'menu');
  menu.dataset.sgKind = kind;
  menu.dataset.sgRef = ref;
  if (kind === 'section') {
    menu.setAttribute('aria-label', 'Groups');
    menu.innerHTML = sgSectionMenuHtml();
  } else if (kind === 'group') {
    const group = sgGroupById(ref);
    if (!group) return;
    menu.setAttribute('aria-label', 'Group actions');
    menu.innerHTML = sgGroupMenuHtml(group);
  } else {
    sgFillItemMenu(menu, kind, ref);
  }
  placeMenu(menu, x, y);
  document.addEventListener('keydown', sgMenuKeydown, true);
  // Not the first item when that one starts a process (Fork): a stray Enter must be harmless.
  const safe = '.sg-menu-item:not([disabled])';
  const first =
    kind === 'session' || kind === 'project'
      ? menu.querySelector(`${safe}[data-sg-move], ${safe}[data-sg-action="find"]`)
      : null;
  (first || menu.querySelector(safe))?.focus();
}

function sgFillItemMenu(menu, kind, ref) {
  const current = sgGroupOf(kind, ref);
  const label = kind === 'project' ? 'project' : 'session';
  const rows = sgMoveRowsHtml(sgTreeRows().filter((r) => r.group.id !== current?.id));
  const isTop = kind === 'project' && sgLevelOf({ kind, ref }) === null;
  const blockItems =
    kind === 'project'
      ? `${sgNudgeItemsHtml({ kind, ref })}
        ${sgMenuItem(`data-sg-move="__top__"${isTop ? ' disabled' : ''}`, `Top level${isTop ? SG_HERE : ''}`)}`
      : '';
  const canFork = kind === 'session' && !!forkableSession(ref);
  const canEnd = kind === 'session' && runningTerminals.has(ref);
  const canShell = kind === 'session' && terminalAvailable() && !!getSessionBaseDir(ref);
  const marker = kind === 'session' ? sessions.find((s) => s.id === ref)?.nest : null;
  const nestItem = marker?.child
    ? '<button class="sg-menu-item" role="menuitem" data-sg-action="unnest">Unnest</button>'
    : marker?.parent && sessions.some((s) => s.id === marker.parent)
      ? '<button class="sg-menu-item" role="menuitem" data-sg-action="nest">Nest under parent</button>'
      : '';
  const actions =
    nestItem +
    (canFork
      ? '<button class="sg-menu-item" role="menuitem" data-sg-action="fork" title="claude --resume --fork-session">Fork</button>'
      : '') +
    (canShell
      ? '<button class="sg-menu-item" role="menuitem" data-sg-action="shell" title="A plain shell in the session\'s folder, in a pane">New shell</button>'
      : '') +
    (canEnd
      ? '<button class="sg-menu-item" role="menuitem" data-sg-action="end" title="Alt+Shift+`">End terminal</button>'
      : '');
  menu.setAttribute('aria-label', actions ? 'Session actions' : `Move ${label} to group`);
  menu.innerHTML = `
        ${actions ? `<div class="sg-menu-label" aria-hidden="true">Session</div>${actions}` : ''}
        <div class="sg-menu-label" aria-hidden="true">Move ${label}${kind === 'project' ? '' : ' to group'}</div>
        ${blockItems}
        ${rows}
        <button class="sg-menu-item" role="menuitem" data-sg-move="__new__">+ New group…</button>
        ${current ? `<button class="sg-menu-item sg-menu-remove" role="menuitem" data-sg-move="__none__">${kind === 'project' && current.bare ? 'Back to the project list' : `Remove from “${escapeHtml(current.name)}”`}</button>` : ''}`;
}

function sgGroupMenuPick(id, { sgAction: action, sgMove: move }, at) {
  const group = sgGroupById(id);
  if (!group) return;
  if (action === 'new') return openNewSession(sgDefaultFolder(group), false, id);
  if (action === 'sub') return sgNewGroup(id);
  if (action === 'rename') return sgBeginRename(id);
  if (action === 'delete') return sgConfirmDelete(group);
  const into = (parent) => sgMoveBlock({ kind: 'group', ref: id }, { parent });
  if (action === 'up' || action === 'down') return sgNudge({ kind: 'group', ref: id }, action === 'up' ? -1 : 1);
  if (action === 'bare') {
    const before = sgSnapshot();
    sgKeep(group);
    group.bare = true;
    persistSessionGroups();
    renderSessions();
    sgFlashBlock({ kind: 'project', ref: groupTree.bareProject(group) });
    return showToast(`“${group.name}” now shows as a project`, null, sgUndo(before, id));
  }
  if (action === 'find') {
    return sgOpenPicker({
      ...at,
      label: `Move “${group.name}” into`,
      exclude: sgSubtreeIds(id),
      problemOf: (target) => sgMoveProblem(id, target),
      onPick: (g) => into(g.id),
    });
  }
  if (action === 'keep') {
    sgKeep(group);
    persistSessionGroups();
    return renderSessions();
  }
  if (move) into(move === '__top__' ? null : move);
}

function sgMoveItem(kind, ref, groupId) {
  const before = sgSnapshot();
  if (kind === 'session') setNestChild(ref, false);
  sgAssign(groupId, kind, ref);
  const group = sgGroupById(groupId);
  sgReveal(group, true);
  sgAfterMove(groupId, `Moved to ${sgPathOf(group)}`, before);
}

function sgOnContextMenu(e) {
  if (e.target.closest(SG_GROUPS_LABEL)) {
    e.preventDefault();
    return sgOpenMenu(e.clientX, e.clientY, 'section', '');
  }
  const el = e.target.closest(SG_MENU_TARGETS);
  if (!el || e.target.closest('.sg-name-input')) return;
  const payload = sgDragPayload(el);
  if (!payload?.ref) return;
  e.preventDefault();
  sgOpenMenu(e.clientX, e.clientY, payload.kind, payload.ref);
}

function sgCancelLongPress() {
  if (sgLongPressTimer) clearTimeout(sgLongPressTimer);
  sgLongPressTimer = null;
}

function sgOnTouchStart(e) {
  const el = e.target.closest(SG_MENU_TARGETS);
  if (!el || e.target.closest(SG_ACTION_SELECTOR)) return;
  const payload = sgDragPayload(el);
  if (!payload?.ref) return;
  const touch = e.touches[0];
  sgCancelLongPress();
  sgLongPressTimer = setTimeout(() => {
    sgLongPressTimer = null;
    sgOpenMenu(touch.clientX, touch.clientY, payload.kind, payload.ref);
  }, 550);
}

document.addEventListener('click', (e) => {
  const item = e.target.closest('.sg-menu-item');
  if (!item) {
    if (!e.target.closest('.sg-menu')) {
      sgCloseMenu(true);
      sgClosePicker(true);
    }
    return;
  }
  e.stopPropagation();
  const menu = item.closest('.sg-menu');
  const { sgKind, sgRef } = menu.dataset;
  const move = item.dataset.sgMove;
  const rect = menu.getBoundingClientRect();
  const at = { x: rect.left, y: rect.top, returnTo: menuReturnFocus };
  sgCloseMenu();
  if (sgKind === 'section') {
    const action = item.dataset.sgAction;
    return action === 'add' ? sgNewGroup() : sgFoldAll(action === 'collapse');
  }
  if (sgKind === 'group') return sgGroupMenuPick(sgRef, item.dataset, at);
  if (item.dataset.sgAction === 'find') {
    return sgOpenPicker({
      ...at,
      label: `Move ${sgKind} to group`,
      exclude: new Set([sgGroupOf(sgKind, sgRef)?.id]),
      onPick: (g) => sgMoveItem(sgKind, sgRef, g.id),
    });
  }
  if (item.dataset.sgAction === 'fork') return forkSession(sgRef);
  if (item.dataset.sgAction === 'end') return closeTerminalSession(sgRef);
  if (item.dataset.sgAction === 'shell') return openShellForSession(sgRef);
  if (item.dataset.sgAction === 'unnest' || item.dataset.sgAction === 'nest') {
    setNestChild(sgRef, item.dataset.sgAction === 'nest');
    return renderSessions();
  }
  if (sgKind === 'project') {
    const block = { kind: 'project', ref: sgRef };
    if (item.dataset.sgAction === 'up' || item.dataset.sgAction === 'down')
      return sgNudge(block, item.dataset.sgAction === 'up' ? -1 : 1);
    if (move === '__top__') return sgMoveBlock(block, sgTopSlot());
  }
  if (sgKind === 'session') setNestChild(sgRef, false);
  if (move === '__none__') {
    const from = sgGroupOf(sgKind, sgRef);
    const before = sgSnapshot();
    sgDetach(sgKind, sgRef);
    persistSessionGroups();
    if (from) showToast(sgRemovedText(sgKind, sgRef, from), null, sgUndo(before));
  } else if (move === '__new__') {
    // Name it in place rather than through a modal prompt.
    const group = sgGroupAround(sgKind, sgRef, sgKind === 'project' ? pathBasename(sgRef) : '');
    sgBeginRename(group.id);
    return;
  } else {
    return sgMoveItem(sgKind, sgRef, move);
  }
  renderSessions();
});
//#endregion

//#region SESSION_GROUPS_PICKER
// Rows for typed text: the groups whose path matches, best first, then a row that makes the typed
// path when no group has it. With no text, every group as the tree the sidebar shows.
const SG_PICKER_MAX_ROWS = 50;

function sgPickerRows(query, { exclude = new Set() } = {}) {
  const q = query.trim();
  const all = sgTreeRows(exclude).map(({ group, depth }) => ({
    id: group.id,
    name: group.name,
    path: sgPathOf(group),
    depth,
  }));
  if (!q) return all.slice(0, SG_PICKER_MAX_ROWS);
  const lower = q.toLowerCase();
  const rank = ({ name, path }) => {
    const n = name.toLowerCase();
    if (n === lower || path.toLowerCase() === lower) return 0;
    if (n.startsWith(lower)) return 1;
    return path.toLowerCase().includes(lower) ? 2 : 3;
  };
  const words = lower.split(/\s+/);
  const rows = all
    .filter((r) => fuzzyMatch(r.path, q) || words.every((word) => fuzzyMatch(r.path, word)))
    .map((r) => ({ ...r, depth: 0, within: r.path.slice(0, -r.name.length - 1), rank: rank(r) }))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, SG_PICKER_MAX_ROWS);
  const path = sgParsePath(q).steps?.join('/');
  if (path && !all.some((r) => sgSameName(r.path, path))) rows.push({ create: path });
  return rows;
}

function sgPickerRowsHtml(rows, idx) {
  return rows
    .map((r, i) => {
      const attrs = `class="ns-option${i === idx ? ' active' : ''}${r.create ? ' sg-pick-create' : ''}" role="option" data-idx="${i}" aria-selected="${i === idx}"`;
      if (r.create) {
        const steps = r.create.split('/');
        const leaf = steps.pop();
        const where = steps.length ? `new group in ${steps.join('/')}` : 'new top-level group';
        return `<div ${attrs}><span class="ns-option-name">Create “${escapeHtml(leaf)}”</span><span class="ns-option-path">${escapeHtml(where)}</span></div>`;
      }
      const note = r.problem ? 'has a group with this name' : r.within ? `in ${r.within}` : '';
      const within = note ? `<span class="ns-option-path">${escapeHtml(note)}</span>` : '';
      return `<div ${attrs} style="padding-left: ${8 + r.depth * 12}px" title="${escapeHtml(r.path)}"><span class="ns-option-name">${escapeHtml(r.name)}</span>${within}</div>`;
    })
    .join('');
}

function sgHighlightRow(list, idx) {
  for (const row of list.querySelectorAll('.ns-option')) {
    const on = Number(row.dataset.idx) === idx;
    row.classList.toggle('active', on);
    row.setAttribute('aria-selected', on);
    if (on) row.scrollIntoView({ block: 'nearest' });
  }
}

// mousedown, not click: the input's blur would close the list before a click lands.
function sgBindRowList(list, onHover, onPick) {
  list.addEventListener('mousemove', (e) => {
    const row = e.target.closest('.ns-option:not(.active)');
    if (row) onHover(Number(row.dataset.idx));
  });
  list.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const row = e.target.closest('.ns-option');
    if (row) onPick(Number(row.dataset.idx));
  });
}

let sgPicker = null;

function sgClosePicker(restore) {
  if (!sgPicker) return;
  sgPicker.el.remove();
  sgPicker = null;
  takeMenuFocus(restore);
}

function sgRenderPicker() {
  const { el, exclude, problemOf } = sgPicker;
  sgPicker.rows = sgPickerRows(el.querySelector('input').value, { exclude });
  if (problemOf) for (const row of sgPicker.rows) if (row.id) row.problem = problemOf(row.id);
  sgPicker.idx = Math.min(sgPicker.idx, sgPicker.rows.length - 1);
  el.querySelector('.sg-picker-list').innerHTML =
    sgPickerRowsHtml(sgPicker.rows, sgPicker.idx) || '<div class="sg-picker-none">Type a name to make a group</div>';
}

function sgPickerChoose(i) {
  const row = sgPicker?.rows[i];
  if (!row) return;
  const { onPick } = sgPicker;
  sgClosePicker(true);
  const group = row.create ? sgEnsurePath(row.create) : sgGroupById(row.id);
  if (group) onPick(group);
}

// A filter field over the groups, for a move when a menu would be too long. Typing a path that
// no group has offers to make it.
function sgOpenPicker({ x, y, label, exclude, onPick, problemOf, returnTo }) {
  sgCloseMenu();
  sgClosePicker();
  const el = document.createElement('div');
  el.id = 'sg-picker';
  el.className = 'sg-menu sg-picker';
  el.innerHTML = `<div class="sg-menu-label">${escapeHtml(label)}</div>
    <input class="form-input sg-picker-input" type="text" placeholder="Find a group, or type a new name" role="combobox" aria-expanded="true" aria-controls="sg-picker-list" aria-label="${escapeHtml(label)}" autocomplete="off" spellcheck="false">
    <div id="sg-picker-list" class="sg-picker-list" role="listbox"></div>`;
  sgPicker = { el, exclude, onPick, problemOf, rows: [], idx: 0 };
  sgRenderPicker();
  placeMenu(el, x, y);
  if (returnTo) menuReturnFocus = returnTo;
  const input = el.querySelector('input');
  input.addEventListener('input', () => {
    sgPicker.idx = 0;
    sgRenderPicker();
  });
  // The sidebar's single-key shortcuts must not read what is typed here.
  el.addEventListener('keydown', (e) => {
    e.stopPropagation();
    const n = sgPicker.rows.length;
    const step = matchKey(e, 'ArrowDown') ? 1 : matchKey(e, 'ArrowUp') ? -1 : 0;
    if (step) {
      if (n) sgPicker.idx = (sgPicker.idx + step + n) % n;
      sgHighlightRow(el, sgPicker.idx);
    } else if (e.key === 'Enter') sgPickerChoose(sgPicker.idx);
    else if (e.key === 'Escape' || e.key === 'Tab') sgClosePicker(true);
    else return;
    e.preventDefault();
  });
  sgBindRowList(
    el.querySelector('.sg-picker-list'),
    (i) => {
      sgPicker.idx = i;
      sgHighlightRow(el, i);
    },
    sgPickerChoose,
  );
  input.focus();
}
//#endregion
//#endregion

//#region KEYBOARD_NAV
function selectTask(taskId, sessionId) {
  clearTaskSelection();
  selectedTaskId = taskId;
  selectedSessionId = sessionId;
  taskHighlightDimmed = false;
  if (!taskId) return;
  const card =
    document.querySelector(`.task-card[data-task-id="${escSel(taskId)}"][data-session-id="${escSel(sessionId)}"]`) ||
    document.querySelector(`.task-card[data-task-id="${escSel(taskId)}"]`);
  if (card) {
    card.classList.add('selected');
    card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

function getSelectedCardInfo() {
  if (!selectedTaskId) return null;
  for (let ci = 0; ci < COLUMNS.length; ci++) {
    const cards = Array.from(COLUMNS[ci].el.querySelectorAll('.task-card'));
    for (let i = 0; i < cards.length; i++) {
      if (
        cards[i].dataset.taskId === selectedTaskId &&
        (!selectedSessionId || cards[i].dataset.sessionId === selectedSessionId)
      ) {
        return { colIndex: ci, cardIndex: i, card: cards[i] };
      }
    }
  }
  return null;
}

function navigateVertical(direction) {
  const info = getSelectedCardInfo();
  if (!info) {
    for (const col of COLUMNS) {
      const cards = Array.from(col.el.querySelectorAll('.task-card'));
      if (cards.length > 0) {
        selectTask(cards[0].dataset.taskId, cards[0].dataset.sessionId);
        return;
      }
    }
    return;
  }
  const cards = Array.from(COLUMNS[info.colIndex].el.querySelectorAll('.task-card'));
  const newIndex = info.cardIndex + direction;
  if (newIndex >= 0 && newIndex < cards.length) {
    selectTask(cards[newIndex].dataset.taskId, cards[newIndex].dataset.sessionId);
  }
}

function navigateHorizontal(direction) {
  const info = getSelectedCardInfo();
  if (!info) {
    navigateVertical(1);
    return;
  }
  let newColIndex = info.colIndex + direction;
  while (newColIndex >= 0 && newColIndex < COLUMNS.length) {
    const cards = Array.from(COLUMNS[newColIndex].el.querySelectorAll('.task-card'));
    if (cards.length > 0) {
      const clampedIndex = Math.min(info.cardIndex, cards.length - 1);
      selectTask(cards[clampedIndex].dataset.taskId, cards[clampedIndex].dataset.sessionId);
      return;
    }
    newColIndex += direction;
  }
}

function getKbId(el) {
  return el.dataset.sessionId || el.dataset.groupPath || null;
}

// Every collapsible header class and the body class it opens. Order matters only in that a
// header carries exactly one of these.
const COLLAPSIBLE_BODY_CLASS = {
  'pinned-sub-header': 'pinned-sub-items',
  'session-group-header': 'session-group-sessions',
  'sg-section-toggle': 'sg-section-body',
  'project-group-header': 'project-group-sessions',
};
const COLLAPSIBLE_HEADER_SELECTOR = Object.keys(COLLAPSIBLE_BODY_CLASS)
  .map((c) => `.${c}`)
  .join(', ');

function getGroupSessionsContainer(header) {
  const cls = Object.keys(COLLAPSIBLE_BODY_CLASS).find((c) => header.classList.contains(c));
  if (!cls) return null;
  let el = header.nextElementSibling;
  const bodyCls = COLLAPSIBLE_BODY_CLASS[cls];
  while (el && !el.classList.contains(bodyCls)) el = el.nextElementSibling;
  return el;
}

function getNavigableItems() {
  const items = [];
  // A named group nests project blocks inside its body, so the walk has to recurse.
  const walkGroupContainer = (container) => {
    if (!container) return;
    for (const child of container.children) {
      if (child.classList.contains('pinned-sub-section')) {
        const subHeader = child.querySelector('.pinned-sub-header');
        if (subHeader) items.push(subHeader);
        const subItems = child.querySelector('.pinned-sub-items');
        if (subItems && !subItems.classList.contains('collapsed')) {
          for (const s of subItems.querySelectorAll(':scope > .session-item')) items.push(s);
        }
      } else if (child.classList.contains('session-item')) {
        items.push(child);
      } else if (child.classList.contains('project-group-header') || child.classList.contains('session-group-header')) {
        items.push(child);
        if (!collapsedProjectGroups.has(child.dataset.groupPath)) {
          walkGroupContainer(getGroupSessionsContainer(child));
        }
      }
    }
  };
  // A section label sits next to its body div rather than wrapping it, so the top level walks
  // into the body to reach the blocks inside.
  const walkTopLevel = (children) => {
    for (const el of children) {
      if (el.classList.contains('sg-section-empty')) continue;
      if (
        el.classList.contains('project-group-header') ||
        el.classList.contains('session-group-header') ||
        el.classList.contains('sg-section-toggle')
      ) {
        items.push(el);
        if (!el.classList.contains('sg-section-toggle') && !collapsedProjectGroups.has(el.dataset.groupPath)) {
          walkGroupContainer(getGroupSessionsContainer(el));
        }
      } else if (el.classList.contains('session-item')) {
        items.push(el);
      } else if (el.classList.contains('sg-section-body') && !el.classList.contains('collapsed')) {
        walkTopLevel(el.children);
      }
    }
  };
  walkTopLevel(sessionsList.children);
  return items;
}

function getSessionItems() {
  return Array.from(sessionsList.querySelectorAll('.session-item'));
}

function clearKbSelection() {
  const prev = sessionsList.querySelector('.kb-selected');
  if (prev) prev.classList.remove('kb-selected');
}

function clearTaskSelection() {
  const prev = document.querySelector('.task-card.selected');
  if (prev) prev.classList.remove('selected');
}

function selectSessionByIndex(idx, items) {
  items = items || getNavigableItems();
  if (items.length === 0) return;
  clearKbSelection();
  selectedSessionIdx = Math.max(0, Math.min(idx, items.length - 1));
  const el = items[selectedSessionIdx];
  selectedSessionKbId = getKbId(el);
  el.classList.add('kb-selected');
  el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function navigateSession(direction, items) {
  items = items || getNavigableItems();
  if (items.length === 0) return;
  if (selectedSessionIdx < 0) {
    selectSessionByIndex(0, items);
    return;
  }
  const currentEl = items[selectedSessionIdx];
  let newIdx = selectedSessionIdx + direction;
  if (!currentEl?.isConnected) {
    const restoredIdx = selectedSessionKbId ? items.findIndex((el) => getKbId(el) === selectedSessionKbId) : -1;
    newIdx = restoredIdx >= 0 ? restoredIdx : 0;
  }
  if (newIdx < 0) newIdx = items.length - 1;
  else if (newIdx >= items.length) newIdx = 0;
  selectSessionByIndex(newIdx, items);
}

function setGroupCollapsed(header, collapsed) {
  if (!header) return;
  const projectPath = header.dataset.groupPath;
  if (collapsed === collapsedProjectGroups.has(projectPath)) return;
  if (collapsed && projectPath === pinPeekKey) {
    pinPeekKey = null;
    pinPeekClosedFor = currentSessionId;
  }
  if (projectPath === zenPeekKey) zenPeekKey = null;
  if (collapsed) collapsedProjectGroups.add(projectPath);
  else collapsedProjectGroups.delete(projectPath);
  header.classList.toggle('collapsed', collapsed);
  const container = getGroupSessionsContainer(header);
  if (container) container.classList.toggle('collapsed', collapsed);
  persistCollapsedGroups();
}

function persistCollapsedGroups() {
  store.writeJson(COLLAPSED_GROUPS_KEY, [...collapsedProjectGroups, ...[pinPeekKey, zenPeekKey].filter(Boolean)]);
}

let prevActiveSessionIds = null; // null until primed by the first onlyNew pass
let lastListScope = null;

// Expand collapsed project sections that contain active sessions; leave the rest collapsed.
// onlyNew: expand only for sessions that became active since the last call, so a section the
// user manually collapsed stays collapsed until NEW active work lands in it (live refresh path).
// The first onlyNew pass only primes the tracking set — it respects saved collapse state on load.
// onlyNew=false force-expands every section with active work (explicit chip click).
function expandActiveGroups({ onlyNew = false } = {}) {
  const primed = prevActiveSessionIds !== null;
  const activeIds = new Set();
  let changed = false;
  for (const s of sessions) {
    if (!isSessionActive(s)) continue;
    activeIds.add(s.id);
    if (onlyNew && (!primed || prevActiveSessionIds.has(s.id))) continue;
    try {
      if (uncollapseFor(s)) changed = true;
    } catch (err) {
      console.error('uncollapseFor failed for session', s.id, err);
    }
  }
  prevActiveSessionIds = activeIds;
  if (changed) persistCollapsedGroups();
  // renderSessions() re-renders headers/containers from the updated set
}

// Drops every collapse key that could hide this session: its project, a named group wrapping
// the project or the session itself and the project block it renders under there, and the section header that holds it
// (a collapsed Pinned sub-section opens only for the open session, see syncPinPeek):
// Groups for a grouped session, else Projects or Sessions, which depends on the view. Returns
// whether anything changed.
function uncollapseFor(placed) {
  const session = placementOf(placed);
  const group = sgGroupForSession(session);
  const keys = group
    ? [...sgAncestors(group).map((g) => sgKey(g.id)), sgHostOf(group, session), SECTION_GROUPS]
    : [sessionProjectKey(session) || '__ungrouped__', SECTION_PROJECTS, SECTION_SESSIONS];
  let changed = false;
  for (const key of keys) {
    if (key && collapsedProjectGroups.delete(key)) changed = true;
  }
  return changed;
}

function pinnedCollapseKeys(session) {
  if (!isInPinnedGroup(session)) return [];
  const group = sgGroupForSession(session);
  if (!group) return [pinKey(sessionProjectKey(placementOf(session)) || '__ungrouped__')];
  const host = sgHostOf(group, session);
  return [host ? pinKey(host) : `__pinned_group_${group.id}__`];
}

// A Pinned sub-section the user collapsed opens while the open session is in it and closes once
// the user leaves that session. The peek is never saved: persistCollapsedGroups writes the key back.
let pinPeekKey = null;
// The collapsed group or project that zen opened; leaving zen collapses it again, unless the user
// toggled it meanwhile.
let zenPeekKey = null;

function setZenPeek(key) {
  if (zenPeekKey) collapsedProjectGroups.add(zenPeekKey);
  zenPeekKey = key && collapsedProjectGroups.delete(key) ? key : null;
}
let pinPeekClosedFor = null;

function syncPinPeek() {
  if (pinPeekClosedFor !== currentSessionId) pinPeekClosedFor = null;
  const session = currentSessionId && !pinPeekClosedFor ? sessions.find((s) => s.id === currentSessionId) : null;
  const key = session ? (pinnedCollapseKeys(session)[0] ?? null) : null;
  const want = key && (key === pinPeekKey || collapsedProjectGroups.has(key)) ? key : null;
  if (want === pinPeekKey) return;
  if (pinPeekKey) collapsedProjectGroups.add(pinPeekKey);
  if (want) collapsedProjectGroups.delete(want);
  pinPeekKey = want;
}

function isGroupHeader(el) {
  return el.matches(COLLAPSIBLE_HEADER_SELECTOR);
}

function findParentHeader(el) {
  const subContainer = el.closest('.pinned-sub-items');
  if (subContainer?.previousElementSibling?.classList.contains('pinned-sub-header')) {
    return subContainer.previousElementSibling;
  }
  const container = el.closest('.project-group-sessions, .session-group-sessions');
  if (!container) return null;
  let header = container.previousElementSibling;
  while (header && !isGroupHeader(header)) header = header.previousElementSibling;
  return header;
}

function handleSidebarHorizontal(direction) {
  const items = getNavigableItems();
  if (selectedSessionIdx < 0 || selectedSessionIdx >= items.length) return;
  const el = items[selectedSessionIdx];
  const collapse = direction < 0;

  if (isGroupHeader(el)) {
    const isCollapsed = collapsedProjectGroups.has(el.dataset.groupPath);
    if (collapse) {
      if (!isCollapsed) setGroupCollapsed(el, true);
      else {
        // Already closed — step out to the named group that holds this block, if any.
        const parent = findParentHeader(el);
        const parentIdx = parent ? items.indexOf(parent) : -1;
        if (parentIdx >= 0) selectSessionByIndex(parentIdx, items);
      }
    } else if (isCollapsed) {
      setGroupCollapsed(el, false);
    } else {
      navigateSession(1);
    }
    return;
  }

  if (!collapse) {
    activateSelectedSession(items);
    return;
  }

  const header = findParentHeader(el);
  if (!header) return;
  const headerIdx = items.indexOf(header);
  if (headerIdx >= 0) selectSessionByIndex(headerIdx, items);
}

function activateSelectedSession(items) {
  items = items || getNavigableItems();
  if (selectedSessionIdx < 0 || selectedSessionIdx >= items.length) return;
  const el = items[selectedSessionIdx];
  if (isGroupHeader(el)) {
    setGroupCollapsed(el, !collapsedProjectGroups.has(el.dataset.groupPath));
  } else {
    el.click();
  }
}

function setFocusZone(zone, target) {
  passTerminalZoneOn = false;
  clearKbSelection();
  clearTaskSelection();

  focusZone = zone;
  if (zone === 'sidebar') {
    const active = document.activeElement;
    if (active?.closest('#main-content, #pane-views')) active.blur();
    if (!target) holdSidebarPeek();
    const items = getNavigableItems();
    if (items.length > 0) {
      const targetIdx = target ? items.indexOf(target) : -1;
      const activeIdx = items.findIndex((el) => el.classList.contains('active'));
      if (targetIdx >= 0) {
        selectSessionByIndex(targetIdx, items);
      } else if (activeIdx >= 0) {
        selectSessionByIndex(activeIdx);
      } else if (selectedSessionKbId) {
        const restoredIdx = items.findIndex((el) => getKbId(el) === selectedSessionKbId);
        selectSessionByIndex(restoredIdx >= 0 ? restoredIdx : 0);
      } else {
        selectSessionByIndex(0);
      }
    }
  } else {
    closeSidebarPeek();
    // Focusing the board is an explicit nav gesture — restore the highlight.
    taskHighlightDimmed = false;
    // Session changed while in sidebar — reset stale selection
    if (selectedSessionId && selectedSessionId !== currentSessionId) {
      selectedTaskId = null;
      selectedSessionId = null;
    }
    if (selectedTaskId) {
      const card = document.querySelector(
        `.task-card[data-task-id="${escSel(selectedTaskId)}"][data-session-id="${escSel(selectedSessionId)}"]`,
      );
      if (card) card.classList.add('selected');
    } else {
      navigateVertical(1);
      if (!selectedTaskId) document.querySelector('.column-add')?.focus();
    }
    if (selectedTaskId && detailPanel.classList.contains('visible')) {
      showTaskDetail(selectedTaskId, selectedSessionId);
    }
  }
}

// A pointer click puts the keyboard cursor on the row, unless a task card or the terminal holds it.
// Enter's el.click() arrives with detail 0 and already has the cursor.
sessionsList.addEventListener('click', (e) => {
  if (e.detail === 0 || e.target.closest(SG_ACTION_SELECTOR)) return;
  const el = e.target.closest(
    '.session-item, .project-group-header, .session-group-header, .pinned-sub-header, .sg-section-toggle',
  );
  if (!el) return;
  const taskInUse = selectedTaskId && selectedSessionId === (el.dataset.sessionId || currentSessionId);
  if (focusZone === 'sidebar' || (!taskInUse && !terminalPaneFocused())) setFocusZone('sidebar', el);
});

//#endregion

//#region TASK_DETAIL
async function showTaskDetail(taskId, sessionId = null) {
  const actualSessionId = sessionId || currentSessionId;
  let task = actualSessionId === currentSessionId ? findTask(taskId) : null;

  // If task not found in currentTasks, fetch it from the session
  if (!task && sessionId && sessionId !== 'undefined') {
    const tasks = await getJson(apiPath`/api/sessions/${sessionId}`, []);
    task = tasks.find((t) => t.id === taskId);
    if (!task) return;
  }

  if (!task) return;

  selectTask(taskId, actualSessionId);
  detailPanel.classList.add('visible');
  if (!detailPanel.classList.contains('expanded')) yieldRailPanel();

  const statusLabels = {
    completed: '<span class="detail-status completed"><span class="dot"></span>Completed</span>',
    in_progress: '<span class="detail-status in_progress"><span class="dot"></span>In Progress</span>',
    pending: '<span class="detail-status pending"><span class="dot"></span>Pending</span>',
  };

  const blockers = openBlockers(task);
  const isBlocked = blockers.length > 0;
  const depChip = (id, kind) => {
    const dep = findTask(id);
    const label = dep ? `#${id} ${dep.subject}` : `#${id}`;
    return `<button type="button" class="detail-dep ${escapeHtml(kind)}" data-dep-id="${escapeHtml(id)}" title="${escapeHtml(label)}"><span class="dot"></span><span class="detail-dep-text">${escapeHtml(label)}</span></button>`;
  };
  const deps = [
    isBlocked ? ['wait', 'Waiting on', blockers] : null,
    task.blocks?.length ? ['next', 'Unblocks', task.blocks] : null,
  ].filter(Boolean);
  detailContent.classList.toggle('blocked', isBlocked && task.status === 'pending');
  detailContent.innerHTML = `
        <div class="detail-section">
          <div class="detail-label">Task #${task.id}${DETAIL_EDIT_SVG}</div>
          <h2 class="detail-title editable">${escapeHtml(task.subject)}</h2>
        </div>

        <div class="detail-section" style="display: flex; gap: 12px; align-items: center;">
          <div>${statusLabels[task.status] || ''}</div>
          ${task.owner ? renderOwnerBadge(task) : ''}
        </div>

        <div class="detail-section">
          <div class="detail-label">Description${DETAIL_EDIT_SVG}</div>
          <div class="detail-desc editable">${task.description ? renderMarkdown(task.description) : '<em style="color: var(--text-muted);">No description</em>'}</div>
        </div>

        ${
          task.activeForm && task.status === 'in_progress'
            ? `
          <div class="detail-section">
            <div class="detail-box active">
              <strong>Currently:</strong> ${escapeHtml(task.activeForm)}
            </div>
          </div>
        `
            : ''
        }

        ${
          deps.length
            ? `
        <div class="detail-section">
          <div class="detail-label">Dependencies</div>
          <div class="detail-deps">
            ${deps.map(([kind, label, ids]) => `<span class="detail-deps-label ${escapeHtml(kind)}">${label}</span><div class="detail-deps-list">${ids.map((id) => depChip(id, kind)).join('')}</div>`).join('')}
          </div>
        </div>`
            : ''
        }
      `;

  for (const chip of detailContent.querySelectorAll('.detail-dep')) {
    chip.onclick = () => showTaskDetail(chip.dataset.depId, actualSessionId);
  }

  document.getElementById('delete-task-btn').onclick = () => deleteTask(task.id, actualSessionId);
  const titleEl = detailContent.querySelector('.detail-title');
  titleEl.onclick = () => editTitle(titleEl, task, actualSessionId);
  const descEl = detailContent.querySelector('.detail-desc');
  descEl.onclick = () => editDescription(descEl, task, actualSessionId);
}

function editTitle(titleEl, task, sessionId) {
  if (titleEl.querySelector('input')) return;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'detail-title-input';
  input.value = task.subject;

  titleEl.replaceWith(input);
  input.focus();
  input.select();

  const save = async () => {
    const val = input.value.trim();
    if (val && val !== task.subject) {
      await saveTaskField(task.id, sessionId, 'subject', val);
    } else {
      await showTaskDetail(task.id, sessionId);
    }
  };

  input.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      save();
    }
    if (e.key === 'Escape') showTaskDetail(task.id, sessionId);
    // Saving re-renders the panel and drops the input, so native Tab would land on <body>.
    if (e.key === 'Tab') {
      e.preventDefault();
      input.onblur = null;
      const shift = e.shiftKey;
      save().then(() => {
        const target = shift
          ? document.getElementById('delete-task-btn')
          : detailContent.querySelector('.detail-dep') || document.getElementById('close-detail');
        target?.focus();
      });
    }
  };
  input.onblur = () => save();
}

function editDescription(descEl, task, sessionId) {
  if (descEl.querySelector('textarea')) return;
  const wrapper = document.createElement('div');
  const textarea = document.createElement('textarea');
  textarea.className = 'detail-desc-textarea';
  textarea.value = task.description || '';
  textarea.rows = Math.max(5, (task.description || '').split('\n').length + 2);

  const actions = document.createElement('div');
  actions.className = 'edit-actions';

  const saveBtn = document.createElement('button');
  saveBtn.className = 'edit-save';
  saveBtn.textContent = 'Save';

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'edit-cancel';
  cancelBtn.textContent = 'Cancel';

  actions.append(cancelBtn, saveBtn);
  wrapper.append(textarea, actions);
  descEl.replaceWith(wrapper);
  textarea.focus();

  const save = async () => {
    const val = textarea.value;
    if (val !== (task.description || '')) {
      await saveTaskField(task.id, sessionId, 'description', val);
    } else {
      showTaskDetail(task.id, sessionId);
    }
  };

  saveBtn.onclick = save;
  cancelBtn.onclick = () => showTaskDetail(task.id, sessionId);
  wrapper.onkeydown = (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    showTaskDetail(task.id, sessionId);
  };
}

async function saveTaskField(taskId, sessionId, field, value) {
  try {
    const res = await api(apiPath`/api/tasks/${sessionId}/${taskId}`, { method: 'PUT', body: { [field]: value } });

    if (res.ok) {
      lastCurrentTasksHash = null;
      await fetchTasks(sessionId);
      await showTaskDetail(taskId, sessionId);
    }
  } catch (error) {
    console.error('Failed to update task:', error);
  }
}

const DETAIL_LAYOUT_KEY = 'cck-detail-layout';

function setDetailExpanded(expanded) {
  detailPanel.classList.toggle('expanded', expanded);
  const btn = document.getElementById('expand-detail');
  btn.innerHTML = showIcon(expanded ? 'restore' : 'expand');
  btn.title = expanded ? 'Restore (E)' : 'Expand (E)';
  btn.setAttribute('aria-label', expanded ? 'Restore' : 'Expand');
  store.setItem(DETAIL_LAYOUT_KEY, expanded ? 'expanded' : '');
}

function initDetailLayout() {
  document.getElementById('expand-detail').onclick = () =>
    setDetailExpanded(!detailPanel.classList.contains('expanded'));
  setDetailExpanded(store.getItem(DETAIL_LAYOUT_KEY) === 'expanded');
}

function closeDetailPanel() {
  detailPanel.classList.remove('visible');
  // Keep the task selected AND highlighted after closing (no dim-off).
  taskHighlightDimmed = false;
}

//#endregion

//#region DELETE_TASK
// Set while #confirm-modal is open; settles the open confirmModal() promise.
let closeConfirmModal = null;

// chip: the object named in one line. items: [{state, label, meta}] rows, state in busy|wait|idle (a dot) or
// omitted (no dot); steps: plain strings shown as what will happen; warn: a line under the list.
function confirmModal({ title, message, okLabel, chip, items, steps, warn }) {
  const modal = document.getElementById('confirm-modal');
  document.getElementById('confirm-modal-title').textContent = title;
  document.getElementById('confirm-modal-message').textContent = message;
  const chipEl = document.getElementById('confirm-modal-chip');
  chipEl.hidden = !chip;
  chipEl.textContent = chip || '';
  const listEl = document.getElementById('confirm-modal-list');
  const rows = [
    ...(items || []).map(
      (it) =>
        `<div class="confirm-row">${it.state ? `<span class="confirm-dot ${escapeHtml(it.state)}"></span>` : ''}<span class="confirm-row-label">${escapeHtml(it.label)}</span><span class="confirm-row-meta">${escapeHtml(it.meta || '')}</span></div>`,
    ),
    ...(steps || []).map(
      (s) => `<div class="confirm-row confirm-step"><span class="confirm-row-label">${escapeHtml(s)}</span></div>`,
    ),
  ];
  listEl.hidden = !rows.length;
  listEl.innerHTML = rows.join('');
  const warnEl = document.getElementById('confirm-modal-warn');
  warnEl.hidden = !warn;
  warnEl.textContent = warn || '';
  const buttons = [document.getElementById('confirm-cancel-btn'), document.getElementById('confirm-ok-btn')];
  buttons[1].textContent = okLabel;
  const returnFocus = document.activeElement;
  modal.classList.add('visible');
  buttons[1].focus();

  const onKey = (e) => {
    if (matchKey(e, 'ArrowLeft', 'ArrowRight')) {
      e.preventDefault();
      buttons[e.key === 'ArrowLeft' ? 0 : 1].focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      (document.activeElement === buttons[0] ? buttons[0] : buttons[1]).click();
    }
  };
  document.addEventListener('keydown', onKey);
  return new Promise((resolve) => {
    closeConfirmModal = (ok) => {
      modal.classList.remove('visible');
      document.removeEventListener('keydown', onKey);
      closeConfirmModal = null;
      if (!ok) restoreFocusTo(returnFocus, modal);
      resolve(ok);
    };
  });
}

// Set while #name-modal is open: true submits the field, false cancels.
let closeNameModal = null;

// The global key handler skips text fields, so the field handles its own Enter and Esc.
// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function nameModalKey(e) {
  if (e.key !== 'Enter' && e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  closeNameModal?.(e.key === 'Enter');
}

// Resolves with the trimmed name, or null on cancel. validate returns an error line or ''.
function nameModal({ title, message, okLabel, validate, returnFocus = focusOrigin() }) {
  const modal = document.getElementById('name-modal');
  document.getElementById('name-modal-title').textContent = title;
  document.getElementById('name-modal-message').textContent = message;
  document.getElementById('name-modal-ok').textContent = okLabel;
  const input = document.getElementById('name-modal-input');
  input.value = '';
  setFormError('name-modal-error', '');
  modal.classList.add('visible');
  input.focus();

  return new Promise((resolve) => {
    closeNameModal = (submit) => {
      const name = input.value.trim();
      const problem = submit && validate(name);
      if (problem) {
        setFormError('name-modal-error', problem);
        input.focus();
        return;
      }
      modal.classList.remove('visible');
      closeNameModal = null;
      if (!submit) returnFocusTo(returnFocus);
      resolve(submit ? name : null);
    };
  });
}

async function deleteTask(taskId, sessionId) {
  const task = currentTasks.find((t) => t.id === taskId);
  if (!task) return;
  const ok = await confirmModal({
    title: 'Delete this task?',
    message: 'It is removed from the board. This cannot be undone.',
    chip: task.subject,
    okLabel: 'Delete task',
  });
  if (!ok) return;
  const info = taskId === selectedTaskId ? getSelectedCardInfo() : null;
  const colCards = info ? Array.from(COLUMNS[info.colIndex].el.querySelectorAll('.task-card')) : [];
  const next = colCards[info?.cardIndex + 1] || colCards[info?.cardIndex - 1];

  try {
    const res = await api(apiPath`/api/tasks/${sessionId}/${taskId}`, { method: 'DELETE' });

    if (res.ok) {
      closeDetailPanel();
      await refreshCurrentView();
      if (info && focusZone === 'board') {
        if (next) {
          selectTask(next.dataset.taskId, next.dataset.sessionId);
        } else {
          selectedTaskId = null;
          navigateVertical(1);
        }
      }
    } else {
      const error = await res.json().catch(() => ({}));
      showToast(`Failed to delete task: ${error.error || 'Unknown error'}`, 'error');
    }
  } catch (error) {
    console.error('Failed to delete task:', error);
    showToast('Failed to delete task', 'error');
  }
}

//#endregion

//#region HELP
const IS_MAC = /^Mac/i.test(navigator.userAgentData?.platform || navigator.platform || '');

// Each tab shows its groups two to a row; a pair shares grid rows, so the two headings sit level and
// the shorter group leaves empty rows. `combo` joins the keys with a plus (a chord) instead of
// listing them as alternatives. The `hub` tab only works inside Claude Code Hub.
const SHORTCUT_TABS = [
  {
    title: 'Board',
    groups: [
      {
        title: 'Navigate',
        rows: [
          { keys: ['↓'], label: 'Next item' },
          { keys: ['↑'], label: 'Previous item' },
          { keys: ['←'], label: 'Left column / collapse group' },
          { keys: ['→'], label: 'Right column / expand group' },
          { keys: ['Tab'], label: 'Switch sidebar ↔ board' },
          { keys: ['Enter', 'Space'], label: 'Open selected item' },
        ],
      },
      {
        title: 'Board',
        rows: [
          { keys: ['Enter'], label: 'Toggle task detail panel' },
          { keys: ['Ctrl', 'D'], combo: true, label: 'Delete selected task' },
          { keys: ['E'], label: 'Expand / restore task detail panel' },
          { keys: ['N'], label: 'Toggle scratchpad (in the sidebar: the item under the cursor)' },
          { keys: ['Ctrl', 'E'], combo: true, label: 'Set the session scratchpad emoji (in the scratchpad)' },
          { keys: ['Esc'], label: 'Close panel / clear selection' },
        ],
      },
      {
        title: 'Tabs',
        rows: [
          { keys: ['[', ']'], label: 'Previous / next tab (a split counts as one)' },
          {
            keys: ['Ctrl', 'Alt', '1…9'],
            combo: true,
            yields: 'ctrl+alt+1',
            label: 'Go to tab or group N, from the terminal too',
          },
          { keys: ['Alt', '[ / ]'], combo: true, label: 'Previous / next tab, from a shell or the Terminal tab too' },
          { keys: ['|'], label: 'Split with the tab before it / unsplit (or drag a tab onto a side)' },
          { keys: ['Alt', '|'], combo: true, label: 'Split / unsplit, from a shell or the Terminal tab too' },
          { keys: ['Ctrl', 'Click'], combo: true, label: 'Open a file link as a pane beside the current tab' },
          { keys: ['Ctrl', 'Shift', 'Click'], combo: true, label: 'Open a file link as a pane on its own' },
          { keys: ['{', '}'], label: 'Focus left / right side of a split' },
          ...(IS_MAC
            ? []
            : [{ keys: ['Alt', '← / →'], combo: true, label: 'Focus left / right side of a split, from anywhere' }]),
          {
            keys: ['Alt', '{ / }'],
            combo: true,
            label: 'Focus left / right side of a split, from a shell or the Terminal tab too',
          },
          { keys: ['Alt', 'W'], combo: true, label: 'Close the focused pane' },
          { keys: ['Esc'], label: 'From a pane to the sidebar, when nothing in the pane or on the board is open' },
          { keys: ['Shift', 'F10'], combo: true, label: 'Focused tab menu (or Menu key)' },
        ],
      },
      {
        title: 'View',
        rows: [
          { keys: ['H'], label: 'Home: close the session' },
          { keys: ['\\'], label: 'Toggle sidebar' },
          { keys: ['T'], label: 'Toggle theme' },
          { keys: ['Shift', 'S'], combo: true, label: 'Storage manager' },
          { keys: ['←', '→'], label: 'Storage manager: switch tab' },
          {
            keys: ['Ctrl', 'Shift', 'Z'],
            combo: true,
            label: 'Zen mode (current session, or the group or project under the cursor)',
          },
          { keys: ['Ctrl', 'Shift', 'K'], combo: true, label: 'Show, focus or hide Kanbot' },
          { keys: ['J', 'K'], label: 'Scroll a document down / up (a pane or card needs focus)' },
          { keys: ['D', 'U'], label: 'Scroll a document half a page down / up' },
          { keys: ['G'], label: 'Top of a document (Shift+G: bottom)' },
          { keys: ['Ctrl', '+'], combo: true, label: 'Larger modal text' },
          { keys: ['Ctrl', '−'], combo: true, label: 'Smaller modal text' },
          { keys: ['Ctrl', '0'], combo: true, label: 'Reset modal text size' },
          { keys: ['?'], label: 'Show this help' },
        ],
      },
    ],
  },
  {
    title: 'Session',
    groups: [
      {
        title: 'Session',
        rows: [
          { keys: ['P'], label: 'Open plan' },
          { keys: ['Ctrl', 'Shift', 'P'], combo: true, label: 'Session picker' },
          {
            keys: ['Ctrl', 'Alt', 'Shift', 'P'],
            combo: true,
            hubMod: true,
            label: 'Session Inbox',
            cmd: 'sessions.inbox',
          },
          { keys: ['Shift', 'P'], combo: true, label: 'Project picker (this board)' },
          { keys: ['I'], label: 'Session info' },
          { keys: ['.'], label: 'Pin / unpin' },
          { keys: ['>'], label: 'Toggle sticky' },
          { keys: ['Ctrl', 'Shift', '.'], combo: true, label: 'Toggle sticky (from the terminal)' },
          {
            keys: ['Shift', 'F10'],
            combo: true,
            label: 'Session or group menu: move, nest, fork; on the Groups label: new group (or Menu key)',
          },
          { keys: ['F2'], label: 'Rename the selected group' },
          { keys: ['Ctrl', 'D'], combo: true, label: 'Dismiss session, or delete the group under the cursor' },
          { keys: ['Ctrl', 'Shift', 'L'], combo: true, label: 'Toggle session log' },
          { keys: ['Ctrl', 'Shift', 'M'], combo: true, label: 'Open last message' },
          { keys: ['↑', '↓'], label: 'Previous / next message in detail' },
          { keys: ['Ctrl', 'Enter'], combo: true, label: 'Allow / approve the waiting prompt; send review comments' },
        ],
      },
      {
        title: 'Sessions',
        rows: [
          { keys: ['Ctrl', 'Alt', 'N'], combo: true, hubMod: true, label: 'New session', cmd: 'session.new' },
          { keys: ['Ctrl', 'Alt', 'R'], combo: true, hubMod: true, label: 'Resume session (claude -r)' },
          { keys: ['Ctrl', 'Alt', 'S'], combo: true, hubMod: true, label: 'Swap to previous session' },
          { keys: ['Ctrl', 'Alt', 'Shift', 'S'], combo: true, hubMod: true, label: 'Next session that needs you' },
          { keys: ['Ctrl', 'Alt', 'T'], combo: true, hubMod: true, label: 'Shell drawer in the session folder' },
          { keys: ['Ctrl', 'Alt', 'Shift', 'T'], combo: true, hubMod: true, label: 'Shell drawer, no session' },
          { keys: ['Shift', 'C'], combo: true, label: 'Copy session id', cmd: 'session.copyId' },
          { keys: ['Ctrl', 'Shift', 'C'], combo: true, label: 'Copy session name (SendMessage address)' },
        ],
      },
    ],
  },
  {
    title: 'Terminal',
    groups: [
      {
        title: 'Terminal',
        rows: [
          { keys: ['Ctrl', '`'], combo: true, label: 'Show / hide terminal' },
          { keys: ['Alt', '`'], combo: true, label: 'Focus sidebar / content' },
          { keys: ['Ctrl', 'Alt', '`'], combo: true, hubMod: true, label: 'Focus terminal / show card' },
          { keys: ['Alt', 'Shift', '`'], combo: true, label: 'End terminal' },
          { keys: ['Ctrl', 'Shift', '`'], combo: true, label: 'All terminals', cmd: 'terminal.manager' },
          { keys: ['Ctrl', '+/−/0'], combo: true, label: 'Terminal text size' },
        ],
      },
      {
        title: 'Show card (focused)',
        rows: [
          { keys: ['[', ']', '←', '→'], label: 'Previous / next post' },
          { keys: ['Alt', 'Enter'], combo: true, label: 'Fill the page / back to the card' },
          { keys: ['Alt', 'Shift', 'Enter'], combo: true, label: 'Dock on the rail / back to the overlay' },
          { keys: ['Esc'], label: 'Back to the card, else collapse to the header' },
          { keys: ['Alt', 'W'], combo: true, label: 'Close until the next post' },
          { keys: ['Ctrl', 'D'], combo: true, label: 'Remove the post' },
          { keys: ['Ctrl', '+/−/0'], combo: true, label: 'Card text size' },
        ],
      },
    ],
  },
  {
    title: 'Hub',
    hub: true,
    groups: [
      {
        title: 'Hub',
        rows: [
          { keys: ['M'], opens: 'project.plugins', label: 'Jump to marketplace' },
          { keys: ['$'], opens: 'session.cost', label: 'Jump to cost' },
          { keys: ['Ctrl', 'M'], opens: 'project.memory', combo: true, label: 'Jump to memory' },
          {
            keys: ['Ctrl', 'Alt', '←/→'],
            action: ['hub.prevApp', 'hub.nextApp'],
            combo: true,
            hubMod: true,
            label: 'Previous / next hub app',
          },
          {
            keys: ['Alt', '1…9'],
            action: 'hub.appByNumber',
            combo: true,
            hubMod: true,
            label: 'Jump to hub app by number',
          },
          {
            keys: ['Ctrl', 'Alt', 'P'],
            action: 'hub.projectPicker',
            combo: true,
            hubMod: true,
            label: 'Project picker',
          },
          {
            keys: ['Ctrl', 'Alt', 'W'],
            action: 'hub.configDirPicker',
            combo: true,
            hubMod: true,
            label: 'Config dir picker',
          },
          { keys: ['Ctrl', 'Alt', 'A'], action: 'hub.appLauncher', combo: true, hubMod: true, label: 'App launcher' },
        ],
      },
    ],
  },
];

// macOS names Control, Option and Shift by their symbols.
const MAC_KEYS = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧' };
if (IS_MAC) document.getElementById('new-session-btn')?.setAttribute('title', 'New session (⌃⌥N)');

// Ctrl+Enter sends on macOS as Cmd+Enter too (the handlers accept metaKey), so the hints show ⌘ and ⌥ there.
function sendKbd() {
  return `<kbd>${IS_MAC ? '⌘' : 'Ctrl'}</kbd>+<kbd>Enter</kbd>`;
}
// With the terminal on screen, Ctrl+` would leave it.
function termKbd() {
  const mod = terminalSelected() ? (IS_MAC ? '⌥' : 'Alt') : IS_MAC ? '⌃' : 'Ctrl';
  return `<kbd>${mod}</kbd>+<kbd>\`</kbd>`;
}

// The keys of a help row as they read on this system. The hub's modifier is Ctrl+Alt, and on
// macOS Control+Option for the tab numbers too (Windows and Linux use bare Alt for those). A hub
// row shows the keys the hub reports, which the user can change; row.keys until it answers.
function keyChipsHtml(row, parts) {
  parts ??= helpKeys(row);
  const sep = row.combo ? '<span class="sc-plus">+</span>' : '<span class="sc-or">/</span>';
  return parts.map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join(sep);
}

function helpKeys(row, mac = IS_MAC, keyLabel = hub.keyLabel) {
  const live = row.action && keyLabel(row.action);
  if (live) return live;
  // `yields`: the row's key gives way when the hub binds that combo.
  if (row.yields && hub.forwardCombos().includes(row.yields)) return [];
  if (!mac) return row.keys;
  if (row.hubMod) return ['⌃', '⌥', ...row.keys.filter((k) => k !== 'Ctrl' && k !== 'Alt')];
  return row.keys.map((k) => MAC_KEYS[k] || k);
}

// Interleaves each pair's rows left-then-right so CSS grid auto-placement lands
// them on shared row tracks (see .shortcuts in style.css).
function buildHelpShortcuts(groups) {
  const cells = [];
  for (let pair = 0; pair < groups.length; pair += 2) {
    const first = pair === 0 ? ' sc-first' : '';
    const sides = [
      [groups[pair], 'sc-l'],
      [groups[pair + 1], 'sc-r'],
    ].filter(([g]) => g);
    for (const [g, side] of sides)
      cells.push(`<div class="${escapeHtml(`sc-group ${side}${first}`)}">${escapeHtml(g.title)}</div>`);
    for (let i = 0; i < Math.max(...sides.map(([g]) => g.rows.length)); i++) {
      for (const [group, side] of sides) {
        const row = group.rows[i];
        if (row?.say) {
          cells.push(
            `<dt class="${escapeHtml(side)}"><span class="sc-say">${escapeHtml(row.say)}</span></dt><dd class="${escapeHtml(side)}">${escapeHtml(row.label)}</dd>`,
          );
          continue;
        }
        const parts = row && helpKeys(row);
        if (!parts?.length) continue;
        const keys = keyChipsHtml(row, parts);
        const label = escapeHtml(row.label);
        cells.push(`<dt class="${escapeHtml(side)}">${keys}</dt><dd class="${escapeHtml(side)}">${label}</dd>`);
      }
    }
  }
  return cells.join('');
}

let helpTab = 0;
const helpFilter = document.getElementById('help-filter');

// Hub keys do nothing outside Claude Code Hub, except the app links that the --*-url flags set.
const hubRowWorks = (r) => (r.opens ? hub.can(r.opens) : hub.inHub);
// With voice on, the hub lists the commands this app handles. A hub before SDK 1.11 has no voiceCommands.
function voiceHelpGroup() {
  const commands = hub.voiceCommands?.() ?? [];
  if (!commands.length) return [];
  const hold = {
    keys: ['Ctrl', 'Shift', 'Space'],
    action: 'hub.voice',
    combo: true,
    label: 'Hold and say "hub", then a command',
  };
  return [{ title: 'Voice', rows: [hold, ...commands.map((c) => ({ say: `hub, ${c.say}`, label: c.help }))] }];
}

const helpTabs = () =>
  SHORTCUT_TABS.map((t) =>
    t.hub
      ? {
          ...t,
          groups: [...t.groups, ...voiceHelpGroup()]
            .map((g) => ({ ...g, rows: g.rows.filter(hubRowWorks) }))
            .filter((g) => g.rows.length),
        }
      : t,
  ).filter((t) => t.groups.length);

// The matching rows of every tab, in their groups.
function filteredShortcutGroups(query) {
  return helpTabs()
    .flatMap((t) => t.groups)
    .map((g) => ({
      title: g.title,
      rows: g.rows.filter((r) =>
        fuzzyMatch(`${r.label} ${r.say ?? helpKeys(r).join(' ')}`.replaceAll('−', '-'), query),
      ),
    }))
    .filter((g) => g.rows.length);
}

function renderHelp() {
  const tabs = helpTabs();
  helpTab = Math.min(helpTab, tabs.length - 1);
  const query = helpFilter.value.trim();
  document.getElementById('help-tabs').innerHTML = tabs
    .map((t, i) => {
      const on = !query && i === helpTab;
      return `<button type="button" role="tab" class="help-tab${on ? ' active' : ''}" aria-selected="${escapeHtml(String(on))}" data-idx="${i}">${escapeHtml(t.title)}</button>`;
    })
    .join('');
  const groups = query ? filteredShortcutGroups(query) : tabs[helpTab].groups;
  document.getElementById('help-shortcuts').innerHTML = groups.length
    ? buildHelpShortcuts(groups)
    : `<div class="sc-empty">No shortcut matches "${escapeHtml(query)}"</div>`;
}

function clearHelpFilter() {
  helpFilter.value = '';
  renderHelp();
}

function selectHelpTab(idx) {
  helpTab = idx;
  clearHelpFilter();
}

function showHelpModal() {
  clearHelpFilter();
  document.getElementById('help-modal').classList.add('visible');
  helpFilter.focus();
}

document.getElementById('help-tabs').addEventListener('click', (e) => {
  const tab = e.target.closest('[data-idx]');
  if (!tab) return;
  selectHelpTab(Number(tab.dataset.idx));
  helpFilter.focus();
});

helpFilter.addEventListener('input', renderHelp);

// The page's key handler skips text fields, so the filter handles its own Esc and tab keys.
helpFilter.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    if (helpFilter.value) clearHelpFilter();
    else closeHelpModal();
    return;
  }
  const step = matchKey(e, 'ArrowLeft') ? -1 : matchKey(e, 'ArrowRight') ? 1 : 0;
  if (!step || helpFilter.value) return;
  e.preventDefault();
  const n = helpTabs().length;
  selectHelpTab((helpTab + step + n) % n);
});

function closeHelpModal() {
  const modal = document.getElementById('help-modal');
  modal.classList.remove('visible');
}

async function refreshCurrentView() {
  if (currentSessionId) {
    await fetchTasks(currentSessionId);
  } else {
    await fetchSessions();
  }
}

document.getElementById('close-detail').onclick = closeDetailPanel;

//#endregion

//#region SCRATCHPAD
let _scratchpadSaveTimer = null;
const _scratchpadModal = document.getElementById('scratchpad-modal');
const _scratchpadTextarea = document.getElementById('scratchpad-textarea');
const _scratchpadCharcount = document.getElementById('scratchpad-charcount');

let _openScratchpadKey = null;

const SESSION_PAD_PREFIX = 'scratchpad-';
const PROJECT_PAD_PREFIX = `${SESSION_PAD_PREFIX}project:`;
const GROUP_PAD_PREFIX = `${SESSION_PAD_PREFIX}group:`;

function _sessionScratchpadKey(sessionId) {
  return SESSION_PAD_PREFIX + sessionId;
}

function _projectScratchpadKey(projectPath) {
  return PROJECT_PAD_PREFIX + projectPath;
}

function _groupScratchpadKey(groupId) {
  return GROUP_PAD_PREFIX + groupId;
}

// Every kind shares the session prefix, so the longer prefixes are tested first.
function _parsePadKey(key) {
  for (const [kind, prefix] of [
    ['group', GROUP_PAD_PREFIX],
    ['project', PROJECT_PAD_PREFIX],
    ['session', SESSION_PAD_PREFIX],
  ]) {
    if (key.startsWith(prefix)) return { kind, id: key.slice(prefix.length) };
  }
  return null;
}

function _hasScratchpad(key) {
  return !!(store.getItem(key) || '').trim();
}

// Not under SESSION_PAD_PREFIX: _parsePadKey would read it as a session pad.
const PAD_EMOJI_PREFIX = 'pad-emoji-';
const PAD_EMOJIS = [
  '🔥',
  '🚧',
  '🐛',
  '✅',
  '⭐',
  '📌',
  '💡',
  '🧪',
  '🚀',
  '⚠️',
  '🔒',
  '🧹',
  '📝',
  '🎯',
  '🧭',
  '🛠️',
  '🔍',
  '📦',
  '🎨',
  '⏳',
  '❓',
  '💬',
  '🧠',
  '🏁',
];
const PAD_EMOJI_COLS = 8;
const _scratchpadEmojiBtn = document.getElementById('scratchpad-emoji-btn');
const _scratchpadEmojiPicker = document.getElementById('scratchpad-emoji-picker');
const _scratchpadEmojiGrid = document.getElementById('scratchpad-emoji-grid');
const _scratchpadEmojiInput = document.getElementById('scratchpad-emoji-input');
_scratchpadEmojiGrid.style.gridTemplateColumns = `repeat(${PAD_EMOJI_COLS}, 1fr)`;
let _scratchpadEmojiCursor = 0;

function _padEmojiKey(sessionId) {
  return PAD_EMOJI_PREFIX + sessionId;
}

function _scratchpadEmojiSessionId() {
  const pad = _parsePadKey(_openScratchpadKey || '');
  return pad?.kind === 'session' ? pad.id : null;
}

function _firstGrapheme(s) {
  const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s.trim());
  return seg[Symbol.iterator]().next().value?.segment || '';
}

function _syncScratchpadEmojiBtn() {
  const sid = _scratchpadEmojiSessionId();
  _scratchpadEmojiBtn.hidden = !sid;
  const emoji = sid ? store.getItem(_padEmojiKey(sid)) : null;
  _scratchpadEmojiBtn.textContent = emoji || '+';
  _scratchpadEmojiBtn.classList.toggle('set', !!emoji);
  _scratchpadEmojiBtn.title = `${emoji ? 'Change' : 'Set'} scratchpad emoji (Ctrl+E)`;
}

function _markScratchpadEmojiCursor() {
  _scratchpadEmojiGrid.querySelectorAll('button').forEach((b, i) => {
    b.classList.toggle('kb', i === _scratchpadEmojiCursor);
  });
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML onclick
function toggleScratchpadEmojiPicker() {
  if (_scratchpadEmojiPicker.classList.contains('open')) _closeScratchpadEmojiPicker();
  else _openScratchpadEmojiPicker();
}

function _openScratchpadEmojiPicker() {
  const sid = _scratchpadEmojiSessionId();
  if (!sid) return;
  const cur = store.getItem(_padEmojiKey(sid));
  _scratchpadEmojiCursor = Math.max(0, PAD_EMOJIS.indexOf(cur));
  _scratchpadEmojiGrid.innerHTML = PAD_EMOJIS.map(
    (e, i) => `<button type="button" data-i="${i}" class="${e === cur ? 'cur' : ''}">${e}</button>`,
  ).join('');
  _markScratchpadEmojiCursor();
  _scratchpadEmojiInput.value = '';
  _scratchpadEmojiPicker.classList.add('open');
  _scratchpadEmojiPicker.focus();
}

function _closeScratchpadEmojiPicker(refocus = true) {
  if (!_scratchpadEmojiPicker.classList.contains('open')) return;
  _scratchpadEmojiPicker.classList.remove('open');
  if (refocus) _scratchpadTextarea.focus();
}

function setScratchpadEmoji(value) {
  const sid = _scratchpadEmojiSessionId();
  if (!sid) return;
  const emoji = _firstGrapheme(value || '');
  if (emoji) store.setItem(_padEmojiKey(sid), emoji);
  else store.removeItem(_padEmojiKey(sid));
  _syncScratchpadEmojiBtn();
  _closeScratchpadEmojiPicker();
  renderSessions();
}

_scratchpadEmojiGrid.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-i]');
  if (b) setScratchpadEmoji(PAD_EMOJIS[+b.dataset.i]);
});

// Stops propagation so the global handler does not read Escape as "close the scratchpad".
_scratchpadEmojiPicker.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (matchKey(e, 'Escape')) {
    e.preventDefault();
    _closeScratchpadEmojiPicker();
    return;
  }
  if (e.target === _scratchpadEmojiInput) {
    if (matchKey(e, 'Enter') && _scratchpadEmojiInput.value.trim()) {
      e.preventDefault();
      setScratchpadEmoji(_scratchpadEmojiInput.value);
    }
    return;
  }
  const moves = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: PAD_EMOJI_COLS, ArrowUp: -PAD_EMOJI_COLS };
  const move = matchKey(e, e.key) && moves[e.key];
  if (move) {
    e.preventDefault();
    _scratchpadEmojiCursor = Math.min(PAD_EMOJIS.length - 1, Math.max(0, _scratchpadEmojiCursor + move));
    _markScratchpadEmojiCursor();
  } else if (matchKey(e, 'Enter')) {
    e.preventDefault();
    setScratchpadEmoji(PAD_EMOJIS[_scratchpadEmojiCursor]);
  }
});

function _scratchpadKeyOf(el) {
  if (!el) return null;
  if (el.dataset.sessionId) return _sessionScratchpadKey(el.dataset.sessionId);
  if (el.classList.contains('session-group-header')) return _groupScratchpadKey(el.dataset.groupId);
  if (el.classList.contains('project-group-header') && el.dataset.projectPath) {
    return _projectScratchpadKey(el.dataset.projectPath);
  }
  return null;
}

function toggleScratchpad() {
  if (_scratchpadModal.classList.contains('visible')) {
    closeScratchpad();
  } else {
    showScratchpad();
  }
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML onclick
function openSessionScratchpad(sessionId) {
  showScratchpad(_sessionScratchpadKey(sessionId));
}

function showScratchpad(padKey) {
  const key = padKey || (currentSessionId && _sessionScratchpadKey(currentSessionId));
  if (!key) return;
  // Fixed while the note is open: one that cannot be saved stays open when the board changes session.
  _openScratchpadKey = key;
  _scratchpadTextarea.value = store.getItem(key) || '';
  _scratchpadCharcount.textContent = `${_scratchpadTextarea.value.length} chars`;
  _syncScratchpadEmojiBtn();
  _closeScratchpadEmojiPicker(false);
  _scratchpadModal.classList.add('visible');
  _scratchpadTextarea.focus();
}

function closeScratchpad() {
  clearTimeout(_scratchpadSaveTimer);
  if (saveScratchpad()) hideScratchpad();
}

function hideScratchpad() {
  clearTimeout(_scratchpadSaveTimer);
  _scratchpadSaveTimer = null;
  _closeScratchpadEmojiPicker(false);
  _openScratchpadKey = null;
  _scratchpadModal.classList.remove('visible');
}

// False when the browser refused the write.
function saveScratchpad() {
  const key = _openScratchpadKey;
  if (!key) return true;
  const val = _scratchpadTextarea.value;
  const had = _hasScratchpad(key);
  const has = !!val.trim();
  if (has) {
    if (!store.setItem(key, val)) {
      showToast(`Note not saved: ${STORAGE_FAILED}`, 'error', {
        label: 'Close without saving',
        onClick: () => {
          if (_openScratchpadKey === key) hideScratchpad();
        },
      });
      return false;
    }
  } else {
    store.removeItem(key);
  }
  if (had !== has) {
    renderSessions();
  }
  return true;
}

_scratchpadTextarea.addEventListener('input', () => {
  _scratchpadCharcount.textContent = `${_scratchpadTextarea.value.length} chars`;
  if (_scratchpadSaveTimer) clearTimeout(_scratchpadSaveTimer);
  _scratchpadSaveTimer = setTimeout(() => {
    saveScratchpad();
    _scratchpadSaveTimer = null;
  }, 500);
});

// Bound on the textarea: the global handler returns early on TEXTAREA targets.
_scratchpadTextarea.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeScratchpad();
  else if (e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && e.code === 'KeyE' && _scratchpadEmojiSessionId()) {
    e.preventDefault();
    _openScratchpadEmojiPicker();
  }
});

// Vimium eats Escape inside a text field and only blurs it, so the page never sees the key.
// A blur that no click in the modal caused, while the window keeps focus, is that Escape.
let _scratchpadPointerDown = false;
_scratchpadModal.addEventListener('mousedown', () => {
  _scratchpadPointerDown = true;
});
document.addEventListener('mouseup', () => {
  _scratchpadPointerDown = false;
});
_scratchpadTextarea.addEventListener('blur', (e) => {
  if (
    !e.relatedTarget &&
    !_scratchpadPointerDown &&
    _scratchpadModal.classList.contains('visible') &&
    document.hasFocus()
  )
    closeScratchpad();
});

//#endregion

//#region STORAGE_MANAGER

function _getStorageTotalSize() {
  let bytes = 0;
  for (const k of store.keys()) {
    bytes += k.length + store.getItem(k).length;
  }
  return bytes * 2; // UTF-16
}

function _updateStorageTotal() {
  const el = document.getElementById('storage-total');
  if (el) el.textContent = `${(_getStorageTotalSize() / 1024).toFixed(1)} KB`;
}

// From the server, because `sessions` is only the sidebar's loaded page (docs/session-scanning.md).
// Loaded sessions are added for placeholders whose transcript does not exist yet.
let _storageKnownSessions = null;

async function _fetchKnownSessions() {
  const res = await api('/api/sessions/known');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const known = new Map((await res.json()).map((s) => [s.id, s]));
  for (const s of sessions) known.set(s.id, s);
  _storageKnownSessions = known;
  return known;
}

function _storageSessionMap() {
  return _storageKnownSessions ?? new Map(sessions.map((s) => [s.id, s]));
}

function _sessionLabel(session, id) {
  return session ? escapeHtml(session.name || session.slug || id.slice(0, 12)) : escapeHtml(id.slice(0, 12));
}

function _groupByProject(sessionIds) {
  const sessionMap = _storageSessionMap();
  const groups = new Map();
  const orphans = [];
  for (const id of sessionIds) {
    const session = sessionMap.get(id);
    if (!session) {
      orphans.push({ id, session: null });
      continue;
    }
    const project = session.project || '(no project)';
    if (!groups.has(project)) groups.set(project, []);
    groups.get(project).push({ id, session });
  }
  return { groups, orphans };
}

function _projectLabel(project) {
  if (project === '(no project)') return '(no project)';
  return pathBasename(project);
}

function _renderProjectGroup(label, meta, innerHtml) {
  return `<div class="storage-project-group">
    <div class="storage-project-header">
      <span>${label}</span>
      <span class="storage-item-meta">${meta}</span>
    </div>
    <div class="storage-session-group">${innerHtml}</div>
  </div>`;
}

function _renderOrphanGroup(count, innerHtml) {
  return _renderProjectGroup('Orphaned', `<span class="storage-item-badge orphan">${count}</span>`, innerHtml);
}

function _markStorageTab(tab) {
  document.querySelectorAll('.storage-tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === tab);
    t.setAttribute('aria-selected', String(t.dataset.tab === tab));
  });
}

async function showStorageManager() {
  _storageKnownSessions = null;
  _updateStorageTotal();
  _markStorageTab('sessions');
  const modal = document.getElementById('storage-modal');
  modal.classList.add('visible');
  const known = await _fetchKnownSessions().catch(() => null);
  if (!modal.classList.contains('visible')) return;
  _renderStorageTab();
  if (known) _updateOrphanedCount(known);
}

function closeStorageManager() {
  document.getElementById('storage-modal').classList.remove('visible');
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function switchStorageTab(tab) {
  _markStorageTab(tab);
  _renderStorageTab();
}

function stepStorageTab(step) {
  const tabs = [...document.querySelectorAll('.storage-tab')];
  const i = tabs.findIndex((t) => t.classList.contains('active'));
  _markStorageTab(tabs[(i + step + tabs.length) % tabs.length].dataset.tab);
  _renderStorageTab();
}

function _renderStorageTab() {
  const modal = document.getElementById('storage-modal');
  if (!modal?.classList.contains('visible')) return;
  const body = document.getElementById('storage-modal-body');
  const tab = document.querySelector('.storage-tab.active')?.dataset.tab || 'sessions';
  const groupsClean = document.getElementById('storage-groups-clean-btn');
  groupsClean.style.display = tab === 'groups' ? '' : 'none';
  groupsClean.disabled = true;
  if (tab === 'sessions') body.innerHTML = _renderStorageSessions();
  else if (tab === 'dismissed') body.innerHTML = _renderStorageDismissed();
  else if (tab === 'scratchpads') body.innerHTML = _renderStorageScratchpads();
  else if (tab === 'linked-docs') body.innerHTML = _renderStorageLinkedDocs();
  else if (tab === 'groups') _renderStorageGroups(body);
}

function _renderStorageSessions() {
  const pinnedIds = [...new Set([...pinnedSessionIds, ...stickySessionIds])];

  const msgMap = new Map();
  for (const key of store.keys()) {
    if (!key.startsWith(PINNED_MESSAGES_PREFIX)) continue;
    const sid = key.slice(PINNED_MESSAGES_PREFIX.length);
    const pins = loadPins(sid);
    if (pins.length) msgMap.set(sid, { pins });
  }

  const allIds = [...new Set([...pinnedIds, ...msgMap.keys()])];
  if (!allIds.length) return '<div class="storage-empty">No pinned sessions or messages</div>';
  const { groups, orphans } = _groupByProject(allIds);

  function renderMessageItems(id) {
    const g = msgMap.get(id);
    if (!g) return '';
    const eid = escAttrJs(id);
    const header = `<div class="storage-group-header" style="padding-left:12px;">
      <span>${g.pins.length} pinned message${g.pins.length > 1 ? 's' : ''}</span>
      <div class="storage-item-actions">
        <button class="danger" onclick="_storageClearSessionPins('${eid}')">Clear All</button>
      </div>
    </div>`;
    const items = g.pins
      .map((p) => {
        const type = escapeHtml(p.type || '?');
        const text = escapeHtml((p.text || p.tool || p.agentType || '').slice(0, 60));
        const pinId = escAttrJs(p.id || '');
        const sid = escAttrJs(id);
        return `<div class="storage-item storage-item-clickable" style="padding-left:24px;" onclick="_storagePreviewPin('${sid}','${pinId}')">
        <span class="storage-item-badge">${type}</span>
        <span class="storage-item-id">${text}</span>
        <span class="storage-item-meta">${formatDate(p.timestamp)}</span>
        <div class="storage-item-actions">
          <button onclick="event.stopPropagation();_storagePreviewPin('${sid}','${pinId}')">View</button>
          <button class="danger" onclick="event.stopPropagation();_storageUnpinMessage('${sid}','${pinId}')">Unpin</button>
        </div>
      </div>`;
      })
      .join('');
    return header + items;
  }

  function renderSessionItem({ id, session }) {
    const isPinned = isAnyPinned(id);
    const eid = escAttrJs(id);
    const actions = isPinned
      ? `<button onclick="_storageViewSession('${eid}')">View</button>
         <button class="danger" onclick="_storageUnpinSession('${eid}')">Unpin</button>`
      : `<button onclick="_storageViewSession('${eid}')">View</button>`;
    return `<div class="storage-group-header">
      <span>${_sessionLabel(session, id)}</span>
      <div class="storage-item-actions">${actions}</div>
    </div>${renderMessageItems(id)}`;
  }

  let html = '';
  for (const [project, items] of groups) {
    const count = items.length;
    html += _renderProjectGroup(
      escapeHtml(_projectLabel(project)),
      `${count} session${count > 1 ? 's' : ''}`,
      items.map(renderSessionItem).join(''),
    );
  }
  if (orphans.length) {
    html += _renderOrphanGroup(orphans.length, orphans.map(renderSessionItem).join(''));
  }
  return html;
}

function _renderStorageDismissed() {
  const ids = [...dismissedSessionIds.keys()];
  if (!ids.length) return '<div class="storage-empty">No dismissed sessions</div>';
  const { groups, orphans } = _groupByProject(ids);
  const renderItem = ({ id, session }) => `<div class="storage-item">
      <span class="storage-item-id">${_sessionLabel(session, id)}</span>
      <span class="storage-item-meta">dismissed ${formatDate(dismissedSessionIds.get(id))}</span>
      <div class="storage-item-actions">
        <button onclick="_storageViewSession('${escAttrJs(id)}')">View</button>
        <button onclick="_storageRestoreSession('${escAttrJs(id)}')">Restore</button>
      </div>
    </div>`;
  let html = '';
  for (const [project, items] of groups) {
    html += _renderProjectGroup(
      escapeHtml(_projectLabel(project)),
      `${items.length} session${items.length > 1 ? 's' : ''}`,
      items.map(renderItem).join(''),
    );
  }
  if (orphans.length) html += _renderOrphanGroup(orphans.length, orphans.map(renderItem).join(''));
  return html;
}

function _storageRestoreSession(id) {
  setSessionDismissed(id, false);
  _renderStorageTab();
}

async function _storageViewSession(id) {
  closeStorageManager();
  revealedStorageSessionId = id;
  await revealSession(id);
}

function _storageUnpinSession(id) {
  clearSessionPin(id);
  sendPinChange(id);
  renderSessions();
  _renderStorageTab();
  _updateStorageTotal();
}

function _storageClearSessionPins(sessionId) {
  store.removeItem(pinsKey(sessionId));
  if (currentSessionId === sessionId) {
    currentPins = [];
    const el = document.getElementById('message-panel-pinned');
    if (el) el.innerHTML = '';
  }
  _renderStorageTab();
  _updateStorageTotal();
}

function _storageUnpinMessage(sessionId, pinId) {
  const pins = loadPins(sessionId);
  const idx = pins.findIndex((p) => p.id === pinId);
  if (idx < 0) return;
  pins.splice(idx, 1);
  savePins(sessionId, pins);
  if (currentSessionId === sessionId) {
    currentPins = pins;
    const el = document.getElementById('message-panel-pinned');
    if (el) el.innerHTML = renderPinnedSection();
  }
  _renderStorageTab();
  _updateStorageTotal();
}

function _renderStorageScratchpads() {
  const groupItems = [];
  const projectItems = [];
  const scratchBySession = new Map();
  const sessionItem = (id) => {
    if (!scratchBySession.has(id))
      scratchBySession.set(id, { key: _sessionScratchpadKey(id), kind: 'session', id, chars: 0 });
    return scratchBySession.get(id);
  };
  for (const key of store.keys()) {
    if (key.startsWith(PAD_EMOJI_PREFIX)) {
      sessionItem(key.slice(PAD_EMOJI_PREFIX.length)).emoji = store.getItem(key);
      continue;
    }
    const parsed = _parsePadKey(key);
    if (!parsed) continue;
    const chars = (store.getItem(key) || '').length;
    if (parsed.kind === 'session') sessionItem(parsed.id).chars = chars;
    else (parsed.kind === 'group' ? groupItems : projectItems).push({ key, ...parsed, chars });
  }
  if (!groupItems.length && !projectItems.length && !scratchBySession.size) {
    return '<div class="storage-empty">No scratchpads</div>';
  }

  const { groups: projectGroups, orphans } = _groupByProject(scratchBySession.keys());
  const sessionMap = _storageSessionMap();

  function renderScratchItem(item) {
    const jsKey = escAttrJs(item.key);
    let label;
    switch (item.kind) {
      case 'group':
        label = escapeHtml(sgGroupById(item.id)?.name ?? `${item.id} (deleted)`);
        break;
      case 'project':
        label = escapeHtml(_projectLabel(item.id));
        break;
      default:
        label = _sessionLabel(sessionMap.get(item.id), item.id);
    }
    return `<div class="storage-item">
      <span class="storage-item-id" title="${escapeHtml(item.id)}">${item.emoji ? `${escapeHtml(item.emoji)} ` : ''}${label}</span>
      <span class="storage-item-badge">${item.kind}</span>
      <span class="storage-item-meta">${item.chars} chars</span>
      <div class="storage-item-actions">
        <button onclick="_storagePreviewScratchpad('${jsKey}')">View</button>
        <button class="danger" onclick="_storageDeleteScratchpad('${jsKey}')">Delete</button>
      </div>
    </div>`;
  }

  let html = '';

  if (groupItems.length) {
    html += _renderProjectGroup(
      'Group Scratchpads',
      `${groupItems.length}`,
      groupItems.map(renderScratchItem).join(''),
    );
  }

  if (projectItems.length) {
    html += _renderProjectGroup(
      'Project Scratchpads',
      `${projectItems.length}`,
      projectItems.map(renderScratchItem).join(''),
    );
  }

  for (const [project, items] of projectGroups) {
    const matching = items.map((i) => scratchBySession.get(i.id)).filter(Boolean);
    if (!matching.length) continue;
    html += _renderProjectGroup(
      escapeHtml(_projectLabel(project)),
      `${matching.length} scratchpad${matching.length > 1 ? 's' : ''}`,
      matching.map(renderScratchItem).join(''),
    );
  }

  if (orphans.length) {
    const orphanItems = orphans.map((i) => scratchBySession.get(i.id)).filter(Boolean);
    if (orphanItems.length) {
      html += _renderOrphanGroup(orphanItems.length, orphanItems.map(renderScratchItem).join(''));
    }
  }
  return html;
}

function _storagePreviewScratchpad(key) {
  closeStorageManager();
  showScratchpad(key);
}

function _storagePreviewPin(sessionId, pinId) {
  closeStorageManager();
  const pin = loadPins(sessionId).find((p) => p.id === pinId);
  if (!pin) return;
  document.getElementById('msg-detail-pin-btn').style.display = 'none';
  currentMsgDetailIdx = null;
  currentPinDetailId = null;
  syncMsgDetailPaneBtn();
  _renderPinToDetail(pin);
  document.getElementById('msg-detail-modal').classList.add('visible');
}

function _storageDeleteScratchpad(key) {
  store.removeItem(key);
  const pad = _parsePadKey(key);
  if (pad?.kind === 'session' && store.getItem(_padEmojiKey(pad.id))) {
    store.removeItem(_padEmojiKey(pad.id));
    renderSessions();
  }
  _renderStorageTab();
  _updateStorageTotal();
}

function _renderStorageLinkedDocs() {
  const entries = [];
  for (const key of store.keys()) {
    if (!key.startsWith(PREVIEW_STORAGE_PREFIX)) continue;
    const paths = readStoredList(key);
    if (paths.length) entries.push({ sessionId: key.slice(PREVIEW_STORAGE_PREFIX.length), paths });
  }
  if (!entries.length) return '<div class="storage-empty">No linked documents</div>';

  const byId = new Map(entries.map((e) => [e.sessionId, e]));
  const { groups, orphans } = _groupByProject(entries.map((e) => e.sessionId));

  function renderDocRow(sessionId, p) {
    const name = linkedDocLabel(p);
    const sid = escAttrJs(sessionId);
    const jsPath = escAttrJs(p);
    const what = LINKED_DOC_OPENERS[linkedDocOpener(p)].noun;
    return `<div class="storage-item" style="padding-left:24px;">
      <span class="storage-item-id" title="${escapeHtml(p)}">${escapeHtml(name)}</span>
      <div class="storage-item-actions">
        <button onclick="_storagePreviewLinkedDoc('${jsPath}')">View</button>
        <button onclick="copyWithFeedback('${jsPath}', this)" title="Copy ${escapeHtml(what)}" aria-label="Copy ${escapeHtml(what)}">${ICON_COPY}</button>
        <button class="danger" onclick="_storageUnlinkDoc('${sid}','${jsPath}')">Unlink</button>
      </div>
    </div>`;
  }

  function renderSessionItem({ id, session }) {
    const entry = byId.get(id);
    if (!entry) return '';
    const eid = escAttrJs(id);
    const count = entry.paths.length;
    const header = `<div class="storage-group-header">
      <span>${_sessionLabel(session, id)} <span class="storage-item-badge">${count} doc${count > 1 ? 's' : ''}</span></span>
      <div class="storage-item-actions">
        <button class="danger" onclick="_storageClearLinkedDocs('${eid}')">Clear All</button>
      </div>
    </div>`;
    const rows = entry.paths.map((p) => renderDocRow(id, p)).join('');
    return header + rows;
  }

  let html = '';
  for (const [project, items] of groups) {
    const count = items.length;
    html += _renderProjectGroup(
      escapeHtml(_projectLabel(project)),
      `${count} session${count > 1 ? 's' : ''}`,
      items.map(renderSessionItem).join(''),
    );
  }
  if (orphans.length) {
    html += _renderOrphanGroup(orphans.length, orphans.map(renderSessionItem).join(''));
  }
  return html;
}

function _storagePreviewLinkedDoc(path) {
  openLinkedDoc(path);
}

function _storageUnlinkDoc(sessionId, path) {
  linkSessionDoc(sessionId, path, true);
}

function _storageClearLinkedDocs(sessionId) {
  store.removeItem(PREVIEW_STORAGE_PREFIX + sessionId);
  forgetServerLinkedDoc(sessionId);
  // The auto-link record deliberately survives: clearing is unlinking every row at
  // once, and an unlinked pad must not come back on the next read of the transcript.
  afterLinkedDocsChanged(sessionId);
}

async function _storageGroupsClean(group, dryRun) {
  const shown = await getJson('/api/sessions', null, { query: { filter: 'active', limit: 'all', lite: '1' } });
  if (!Array.isArray(shown)) throw new Error('could not list sessions');
  const res = await api('/api/groups/clean', {
    method: 'POST',
    body: { group, dryRun, keep: shown.map((s) => s.id), hide: [...dismissedSessionIds.keys()] },
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
  return res.json();
}

async function _renderStorageGroups(body) {
  body.innerHTML = '<div class="storage-empty">Loading groups…</div>';
  let out;
  try {
    out = await _storageGroupsClean(null, true);
  } catch (e) {
    out = { error: e.message };
  }
  _showStorageGroups(body, out);
}

function _showStorageGroups(body, out) {
  if (document.querySelector('.storage-tab.active')?.dataset.tab !== 'groups') return;
  document.getElementById('storage-groups-clean-btn').disabled = !out.groups?.some((g) => g.hidden);
  if (out.error) {
    body.innerHTML = `<div class="storage-empty">Could not load groups: ${escapeHtml(out.error)}</div>`;
    return;
  }
  if (!out.groups.length) {
    body.innerHTML = '<div class="storage-empty">No groups</div>';
    return;
  }
  const rows = out.groups
    .map((g) => {
      const badge = g.hidden ? ` <span class="storage-item-badge">${g.hidden} hidden</span>` : '';
      return `<div class="storage-group-header storage-group-row">
      <span>${escapeHtml(g.path)}${badge}</span>
      <div class="storage-item-actions">
        <span class="storage-item-meta">${g.members} member${g.members === 1 ? '' : 's'}</span>
        <button class="danger" title="Take out the hidden sessions, here and in the groups under it" onclick="_storageCleanGroup('${escAttrJs(g.id)}')">Clean</button>
        <button class="danger" onclick="_storageDeleteGroup('${escAttrJs(g.id)}')">Delete</button>
      </div>
    </div>`;
    })
    .join('');
  const hidden = out.groups.reduce((n, g) => n + g.hidden, 0);
  body.innerHTML = _renderProjectGroup('Groups', `${hidden} hidden`, rows);
}

async function _storageCleanGroup(group) {
  let out;
  try {
    out = await _storageGroupsClean(group, false);
  } catch (e) {
    showToast(`Clean failed: ${e.message}`, 'error');
    return;
  }
  const n = out.dropped;
  showToast(n ? `Took ${n} hidden session${n === 1 ? '' : 's'} out of the groups` : 'No hidden sessions');
  _showStorageGroups(document.getElementById('storage-modal-body'), out);
}

async function _storageDeleteGroup(id) {
  const group = sgGroupById(id);
  if (!group || !(await sgConfirmDelete(group))) return;
  await sgSaving;
  _renderStorageTab();
}

function _findOrphanedKeys(known) {
  if (!known.size) return [];
  const orphaned = [];
  for (const id of pinnedSessionIds) if (!known.has(id)) orphaned.push(`__pinned__${id}`);
  for (const id of stickySessionIds) if (!known.has(id)) orphaned.push(`__sticky__${id}`);
  const sessionKeyPrefixes = [
    PINNED_MESSAGES_PREFIX,
    PAD_EMOJI_PREFIX,
    PREVIEW_STORAGE_PREFIX,
    PAD_LINKED_PREFIX,
    DROPPED_ARTIFACTS_PREFIX,
  ];
  for (const key of store.keys()) {
    const pad = _parsePadKey(key);
    if (pad?.kind === 'group') {
      if (sgRev !== null && !sgGroupById(pad.id)) orphaned.push(key);
      continue;
    }
    const prefix = pad ? null : sessionKeyPrefixes.find((p) => key.startsWith(p));
    const id = pad?.kind === 'session' ? pad.id : prefix && key.slice(prefix.length);
    if (id && !known.has(id)) orphaned.push(key);
  }
  return orphaned;
}

function _updateOrphanedCount(known) {
  const btn = document.getElementById('storage-cleanup-btn');
  if (!btn) return;
  const count = _findOrphanedKeys(known).length;
  btn.textContent = count ? `Clean Orphaned (${count})` : 'Clean Orphaned';
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML onclick
async function cleanupOrphanedStorage() {
  let known;
  try {
    known = await _fetchKnownSessions();
  } catch {
    showToast('Failed to list sessions — nothing was cleaned', 'error');
    return;
  }
  const orphaned = _findOrphanedKeys(known);
  const unpinned = new Set();
  for (const key of orphaned) {
    const pin = /^__(pinned|sticky)__/.exec(key);
    if (pin) {
      const id = key.slice(pin[0].length);
      clearSessionPin(id);
      unpinned.add(id);
    } else {
      store.removeItem(key);
      // The server copy would bring the links back on the next merge.
      if (key.startsWith(PREVIEW_STORAGE_PREFIX)) forgetServerLinkedDoc(key.slice(PREVIEW_STORAGE_PREFIX.length));
    }
  }
  if (unpinned.size) postPins({ ids: [...unpinned], state: 'none' });
  const removed = orphaned.length;

  showToast(removed ? `Cleaned ${removed} orphaned item${removed > 1 ? 's' : ''}` : 'No orphaned items found');
  renderSessions();
  _renderStorageTab();
  _updateStorageTotal();
  _updateOrphanedCount(known);
}
//#endregion

//#region KEYBOARD_SHORTCUTS
function matchKey(e, ...keys) {
  if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return false;
  return keys.some((k) => e.key === k || e.code === k);
}

function shiftOnly(e, code) {
  return e.code === code && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
}

// The combo of a press as the hub names it: the character on a Latin layout, the US key in the same
// place on any other, so a letter key works whatever the input language.
function comboIs(e, ...combos) {
  return combos.includes(ClaudeHub.comboOf(e));
}

// xterm runs in another process, so blur() in the board leaves it focused and the modal's arrow keys go
// to it. Focusing a board element takes the focus.
function toggleLastMessage() {
  if (document.getElementById('msg-detail-modal').classList.contains('visible')) {
    closeMsgDetailModal();
    return;
  }
  if (!isWaitingFresh() && !currentMessages.length) return;
  msgDetailFromTerminal = terminalPaneFocused();
  msgDetailFollowLatest = true;
  if (isWaitingFresh()) showWaitingDetail();
  else showMsgDetail(currentMessages.length - 1);
  if (msgDetailFromTerminal) document.querySelector('#msg-detail-modal .msg-detail-dialog').focus();
}

function dismissSessionFromList(sid) {
  const prevIdx = selectedSessionIdx;
  if (!setSessionDismissed(sid, true)) return;
  const newItems = getNavigableItems();
  if (isAnyPinned(sid)) {
    const pinnedIdx = newItems.findIndex((el) => el.dataset?.sessionId === sid);
    if (pinnedIdx >= 0) selectSessionByIndex(pinnedIdx, newItems);
    return;
  }
  // Ctrl+Alt+S would reveal the dismissed session, and revealing restores it.
  forgetSwapHistory(sid);
  const fallback =
    currentSessionId === sid
      ? swapHistory.find((id) => !dismissedSessionIds.has(id) && sessions.some((s) => s.id === id))
      : null;
  const targetIdx = newItems.length > 0 ? Math.max(0, prevIdx - 1) : -1;
  // If the dismissed session is currently open, navigate to the previous one
  if (currentSessionId === sid || selectedSessionId === sid) {
    selectedSessionId = null;
    if (fallback) {
      revealSession(fallback).then(() => {
        const items = getNavigableItems();
        const idx = items.findIndex((el) => el.dataset?.sessionId === fallback);
        if (idx >= 0) selectSessionByIndex(idx, items);
      });
    } else if (targetIdx >= 0) {
      const targetSid = newItems[targetIdx]?.dataset?.sessionId;
      if (targetSid) {
        fetchTasks(targetSid).then(() => selectSessionByIndex(targetIdx, getNavigableItems()));
      } else {
        showNoSession();
        selectSessionByIndex(targetIdx, getNavigableItems());
      }
    } else {
      showNoSession();
    }
  } else if (targetIdx >= 0) {
    selectSessionByIndex(targetIdx, newItems);
  }
}

async function confirmDismissBlockers(sid) {
  const pinState = getSessionPinState(sid);
  const pinned = pinState !== 'none';
  const terminal = runningTerminals.has(sid);
  if (!pinned && !terminal) return true;
  const session = sessions.find((s) => s.id === sid);
  const name = session ? sessionDisplayName(session) : sid.slice(0, 8);
  const pinLabel = pinState === 'sticky' ? 'sticky pin' : 'pin';
  const has = [pinned && `a ${pinLabel}`, terminal && 'a running terminal'].filter(Boolean).join(' and ');
  const okLabel = pinned && terminal ? 'Unpin, end and dismiss' : pinned ? 'Unpin and dismiss' : 'End and dismiss';
  const steps = [
    pinned && `Remove the ${pinLabel}`,
    terminal && 'End the terminal',
    'Hide the session from the sidebar',
  ].filter(Boolean);
  const ok = await confirmModal({
    title: `Dismiss “${name}”?`,
    message: `The session has ${has}.`,
    steps,
    okLabel,
  });
  if (!ok) return false;
  if (isAnyPinned(sid)) unpinSession(sid);
  if (terminal) closeTerminalSession(sid);
  return true;
}

async function dismissSession(sid) {
  if (await confirmDismissBlockers(sid)) dismissSessionFromList(sid);
}

function contextSessionId() {
  if (terminalPaneFocused()) return termState.sessionId || currentSessionId;
  if (focusZone !== 'sidebar') return selectedSessionId || currentSessionId;
  return sessionsList.querySelector('.kb-selected')?.dataset.sessionId || currentSessionId;
}

// The board remembers a selected task while its card is not highlighted or not on screen.
function taskSelectionShown() {
  return (
    focusZone === 'board' && !!selectedTaskId && !!document.querySelector('.task-card.selected')?.checkVisibility()
  );
}

function dismissContextSession() {
  const sid = contextSessionId();
  if (sid) dismissSession(sid);
}

const MODAL_ESC_PRIORITY = [
  'name-modal',
  'confirm-modal',
  'preview-modal',
  'msg-detail-modal',
  'tool-stats-modal',
  'plan-modal',
  'loop-modal',
  'workflow-modal',
];
const MODAL_CLOSERS = {
  'preview-modal': () => closePreviewModal(),
  'msg-detail-modal': () => {
    closeMsgDetailModal();
    msgDetailFollowLatest = false;
  },
  'tool-stats-modal': () => closeToolStatsModal(),
  'plan-modal': () => closePlanModal(),
  'loop-modal': () => closeLoopModal(),
  'workflow-modal': () => closeWorkflowModal(),
  'team-modal': () => closeTeamModal(),
  'agent-modal': () => closeAgentModal(),
  'agent-views-modal': () => closeAgentViews(),
  'help-modal': () => closeHelpModal(),
  'session-picker-modal': () => closeSessionPicker(),
  'project-picker-modal': () => closeProjectPicker(),
  'inbox-modal': () => closeInbox(),
  'terminal-manager-modal': () => closeTerminalManager(),
  'new-session-modal': () => closeNewSession(),
  'task-modal': () => closeTaskDialog(),
  'confirm-modal': () => closeConfirmModal?.(false),
  'name-modal': () => closeNameModal?.(false),
  'pane-pop': () => cancelPanePop(),
};

function topModalId() {
  const visible = [...document.querySelectorAll('.modal-overlay.visible')];
  return MODAL_ESC_PRIORITY.find((id) => visible.some((m) => m.id === id)) || visible[visible.length - 1].id;
}

function closeTopModal() {
  const id = topModalId();
  const close = MODAL_CLOSERS[id];
  if (close) close();
  else document.getElementById(id).classList.remove('visible');
}

// Focus is on the dialog, a button or the page behind, not inside the text, so the browser finds no
// scroll box for Page Up and Page Down. The letter keys have no native scroll, so they work there too.
function pageTopModal(e) {
  const box = scrollBoxOf(document.getElementById(topModalId()).querySelector('.modal-zoomable'), '.modal-overlay');
  if (!box) return false;
  if (scrollByKey(e, box)) return true;
  if (!matchKey(e, 'PageDown', 'PageUp') || box.contains(e.target)) return false;
  box.scrollBy({ top: (e.key === 'PageDown' ? 1 : -1) * box.clientHeight * 0.9 });
  return true;
}

function scrollByKey(e, box) {
  const step = scrollStep(ClaudeHub.comboOf(e));
  if (step) box.scrollBy({ top: step(box), behavior: 'instant' });
  return !!step;
}

document.addEventListener('keydown', (e) => {
  // Scale the open modal's reading surface, or the file pane's, instead of letting the browser zoom
  // the whole page. Sits above the text-field guard so it still works with the
  // caret in a field inside the modal.
  const zoom = zoomDelta(e);
  const zoomTo = zoom !== undefined && zoomTarget();
  if (zoomTo) {
    e.preventDefault();
    zoomTo(zoom);
    return;
  }
  if (isShowCardFocused() && !isAnyModalOpen() && showCardKey(e)) {
    e.preventDefault();
    return;
  }
  if (isDockFocused() && !isAnyModalOpen() && dockHeadKey(e)) {
    e.preventDefault();
    return;
  }

  // Above the text-field guard: xterm's input is a textarea, and the toggle must work from it.
  const terminalPrompt = document.getElementById('terminal-prompt');
  if (terminalPrompt.contains(e.target)) {
    if (e.key === 'Escape') {
      e.preventDefault();
      toggleTerminal();
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') return;
    const step = matchKey(e, 'ArrowLeft', 'ArrowUp') ? -1 : matchKey(e, 'ArrowRight', 'ArrowDown') ? 1 : 0;
    if (step) {
      e.preventDefault();
      const buttons = [...terminalPrompt.querySelectorAll('button')];
      const i = buttons.indexOf(e.target);
      buttons[(i + step + buttons.length) % buttons.length]?.focus();
      return;
    }
  }
  const terminalAction = terminalShortcut(e);
  if (terminalAction) {
    e.preventDefault();
    terminalAction();
    return;
  }

  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') {
    return;
  }

  // Modal guard — only Escape, Shift+M, and msg-detail arrow navigation pass through
  if (isAnyModalOpen()) {
    if (e.key === 'Escape') {
      if (_scratchpadModal.classList.contains('visible')) {
        closeScratchpad();
        return;
      }
      // Close only the topmost so a child Esc doesn't also dismiss its parent.
      closeTopModal();
      e.stopImmediatePropagation();
    } else if (matchKey(e, 'PageDown', 'PageUp') || scrollStep(ClaudeHub.comboOf(e))) {
      if (pageTopModal(e)) e.preventDefault();
    } else if (e.key === '?' && document.getElementById('help-modal').classList.contains('visible')) {
      e.preventDefault();
      closeHelpModal();
    } else if (
      matchKey(e, 'ArrowLeft', 'ArrowRight') &&
      [...document.querySelectorAll('.modal-overlay.visible')].at(-1)?.id === 'storage-modal'
    ) {
      e.preventDefault();
      stepStorageTab(matchKey(e, 'ArrowLeft') ? -1 : 1);
    } else if (shiftOnly(e, 'KeyM') && document.getElementById('msg-detail-modal').classList.contains('visible')) {
      e.preventDefault();
      closeMsgDetailModal();
    } else if (document.getElementById('msg-detail-modal').classList.contains('visible')) {
      const askOpen = currentMsgDetailIdx === MSG_DETAIL_WAITING_IDX && isWaitingAnswerable();
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && askOpen && currentWaiting.kind !== 'question') {
        e.preventDefault();
        respondWaiting({ behavior: 'allow' });
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && askOpen) {
        e.preventDefault();
        submitWaitingAnswers();
      } else if (
        askOpen &&
        currentWaiting.kind === 'question' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        /^[1-9]$/.test(e.key)
      ) {
        e.preventDefault();
        pickWaitingOptionByNumber(Number(e.key) - 1);
      } else if (askOpen && currentWaiting.kind === 'question' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        setWaitingTab(waitingTab + (e.key === 'ArrowRight' ? 1 : -1));
      } else if (matchKey(e, 'ArrowDown')) {
        e.preventDefault();
        if (currentMsgDetailIdx === MSG_DETAIL_WAITING_IDX) {
          msgDetailFollowLatest = true;
          showWaitingDetail();
        } else if (currentMsgDetailIdx === currentMessages.length - 1 && isWaitingFresh()) {
          msgDetailFollowLatest = false;
          showWaitingDetail();
        } else if (currentMsgDetailIdx < currentMessages.length - 1) {
          msgDetailFollowLatest = false;
          showMsgDetail(currentMsgDetailIdx + 1);
        } else if (currentMsgDetailIdx === currentMessages.length - 1) {
          msgDetailFollowLatest = true;
          showMsgDetail(currentMsgDetailIdx);
        }
      } else if (matchKey(e, 'ArrowUp')) {
        e.preventDefault();
        if (currentMsgDetailIdx === MSG_DETAIL_WAITING_IDX) {
          if (currentMessages.length) {
            msgDetailFollowLatest = false;
            showMsgDetail(currentMessages.length - 1);
          }
        } else if (currentMsgDetailIdx > 0) {
          msgDetailFollowLatest = false;
          showMsgDetail(currentMsgDetailIdx - 1);
        }
      }
    }
    return;
  }

  if (
    e.key === 'Enter' &&
    (e.ctrlKey || e.metaKey) &&
    !e.altKey &&
    !e.shiftKey &&
    isWaitingFresh() &&
    isWaitingAnswerable() &&
    currentWaiting.kind !== 'question'
  ) {
    e.preventDefault();
    respondWaiting({ behavior: 'allow' });
    return;
  }

  // Global shortcuts
  if (matchKey(e, '\\')) {
    e.preventDefault();
    toggleSidebar();
    return;
  }
  if (matchKey(e, '[', ']') && cyclePaneStrip(e.key === ']' ? 1 : -1)) {
    e.preventDefault();
    focusActivePane();
    return;
  }
  const altOnly = e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
  // The Alt forms work from a shell pane and the Terminal tab, which type the plain [ ] { } |.
  const bracket = e.code === 'BracketLeft' ? -1 : e.code === 'BracketRight' ? 1 : 0;
  if (altOnly && bracket) {
    if (cyclePaneStrip(bracket)) {
      e.preventDefault();
      focusActivePane();
    }
    return;
  }
  const paneNumber = paneNumberOf(e);
  if (paneNumber && selectPaneByNumber(paneNumber)) {
    e.preventDefault();
    return;
  }
  if (altOnly && e.code === 'KeyW' && closeFocusedPane()) {
    e.preventDefault();
    return;
  }
  if (isMenuKey(e) && ((focusZone === 'sidebar' && sgOpenMenuForKbSelection()) || openFocusedPaneMenu())) {
    e.preventDefault();
    return;
  }
  const plainShift = !e.ctrlKey && !e.altKey && !e.metaKey;
  const altShift = e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey;
  if (((plainShift && e.key === '|') || (altShift && e.code === 'Backslash')) && togglePaneSplit()) {
    e.preventDefault();
    return;
  }
  const toSide = plainShift && e.key === '{' ? -1 : plainShift && e.key === '}' ? 1 : altShift ? bracket : 0;
  if (toSide && focusPaneSide(toSide < 0 ? 'l' : 'r')) {
    e.preventDefault();
    focusActivePane();
    return;
  }
  if (shiftOnly(e, 'KeyL')) {
    e.preventDefault();
    toggleMessagePanel();
    return;
  }
  if (shiftOnly(e, 'KeyP')) {
    e.preventDefault();
    openProjectPicker();
    return;
  }
  if (shiftOnly(e, 'KeyM')) {
    e.preventDefault();
    toggleLastMessage();
    return;
  }
  if (shiftOnly(e, 'KeyS')) {
    e.preventDefault();
    showStorageManager();
    return;
  }
  if (shiftOnly(e, 'KeyZ')) {
    e.preventDefault();
    toggleZenMode();
    return;
  }
  if (e.key === '$' && plainShift) {
    e.preventDefault();
    openCost(contextSessionId());
    return;
  }
  if (matchKey(e, 'KeyM')) {
    e.preventDefault();
    openMarketplace(contextSessionId());
    return;
  }
  if (ClaudeHub.comboOf(e) === 'ctrl+m') {
    e.preventDefault();
    openMemory(contextSessionId());
    return;
  }
  if (e.key === '.' || e.key === '>') {
    const sid = sessionsList.querySelector('.kb-selected')?.dataset.sessionId || currentSessionId;
    if (sid) {
      e.preventDefault();
      (e.shiftKey ? toggleSessionSticky : toggleSessionPin)(sid);
      return;
    }
  }

  // Tab toggles focus zone
  if (e.key === 'Tab' && e.target.closest?.(TAB_SURFACES)) return;
  // A focused pane document keeps the arrow, page and space keys for scrolling.
  const inPane = paneViews.contains(e.target);
  if (inPane && e.key !== 'Tab' && e.key !== 'Escape') {
    const doc = e.target.closest('.pane-doc-body');
    if (doc && !e.target.isContentEditable && scrollByKey(e, doc)) e.preventDefault();
    return;
  }
  if (e.key === 'Tab') {
    e.preventDefault();
    if (inPane) e.target.blur();
    // The terminal replaces the board, so it takes the board's place in the Tab cycle.
    if (terminalSelected()) {
      if (focusZone === 'sidebar') focusTerminalPane();
      else leaveTerminalPane();
      return;
    }
    if (focusZone === 'sidebar' && !document.querySelector('.task-card, .column-add')) return;
    setFocusZone(focusZone === 'board' ? 'sidebar' : 'board');
    return;
  }

  // Sidebar navigation
  if (focusZone === 'sidebar') {
    if (matchKey(e, 'ArrowDown')) {
      e.preventDefault();
      navigateSession(1);
      return;
    }
    if (matchKey(e, 'ArrowUp')) {
      e.preventDefault();
      navigateSession(-1);
      return;
    }
    if (matchKey(e, 'ArrowLeft')) {
      e.preventDefault();
      handleSidebarHorizontal(-1);
      return;
    }
    if (matchKey(e, 'ArrowRight')) {
      e.preventDefault();
      handleSidebarHorizontal(1);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activateSelectedSession();
      return;
    }
  }

  // Board navigation
  if (focusZone === 'board') {
    if (matchKey(e, 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight')) {
      e.preventDefault();
      if (!selectedTaskId && !document.querySelector('.task-card.selected')) {
        setFocusZone('sidebar');
        return;
      }
      if (matchKey(e, 'ArrowDown')) navigateVertical(1);
      else if (matchKey(e, 'ArrowUp')) navigateVertical(-1);
      else if (matchKey(e, 'ArrowLeft')) navigateHorizontal(-1);
      else if (matchKey(e, 'ArrowRight')) navigateHorizontal(1);

      if (selectedTaskId && detailPanel.classList.contains('visible')) {
        showTaskDetail(selectedTaskId, selectedSessionId);
      }
      return;
    }

    if ((e.key === 'Enter' || e.key === ' ') && selectedTaskId && e.target.tagName !== 'BUTTON') {
      e.preventDefault();
      if (detailPanel.classList.contains('visible')) {
        const labelEl = document.querySelector('.detail-label');
        const shownId = labelEl?.textContent.match(/\d+/)?.[0];
        if (shownId === selectedTaskId) {
          closeDetailPanel();
        } else {
          showTaskDetail(selectedTaskId, selectedSessionId);
        }
      } else {
        showTaskDetail(selectedTaskId, selectedSessionId);
      }
      return;
    }

    if (matchKey(e, 'KeyE') && detailPanel.classList.contains('visible')) {
      e.preventDefault();
      setDetailExpanded(!detailPanel.classList.contains('expanded'));
      return;
    }
  }

  if (e.key === 'Escape') {
    if (detailPanel.classList.contains('visible')) closeDetailPanel();
    else if (agentLogMode) exitAgentLogMode();
    else if (messagePanelOpen) toggleMessagePanel();
    else if (inPane) setFocusZone('sidebar');
    else if (focusZone === 'sidebar') {
      // Plain unfocus — drop the keyboard cursor without jumping into the board
      dropSidebarZone();
    } else {
      // Nothing open — plain unfocus: drop the task-card selection highlight
      clearTaskSelection();
      selectedTaskId = null;
    }
    return;
  }

  // Shared actions — work in both sidebar and board
  const contextSid = contextSessionId();
  if (matchKey(e, 'KeyP')) {
    e.preventDefault();
    if (contextSid) openPlanForSession(contextSid);
    return;
  }
  if (matchKey(e, 'KeyI')) {
    e.preventDefault();
    if (contextSid) showSessionInfoModal(contextSid);
    return;
  }
  if (matchKey(e, 'KeyN')) {
    e.preventDefault();
    const cursorKey = _scratchpadKeyOf(focusZone === 'sidebar' ? sessionsList.querySelector('.kb-selected') : null);
    if (cursorKey) showScratchpad(cursorKey);
    else toggleScratchpad();
    return;
  }
  if (e.key === 'F2' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && kbSelectedGroup()) {
    e.preventDefault();
    sgBeginRename(kbSelectedGroup().id);
    return;
  }
  if (ClaudeHub.comboOf(e) === 'ctrl+d') {
    e.preventDefault();
    const group = kbSelectedGroup();
    if (group) sgConfirmDelete(group);
    else if (taskSelectionShown()) deleteTask(selectedTaskId, selectedSessionId || currentSessionId);
    else dismissContextSession();
    return;
  }
  if (e.code === 'KeyC' && e.shiftKey && !e.altKey && !e.metaKey) {
    e.preventDefault();
    if (!contextSid) {
      showToast('No session selected');
      return;
    }
    const peerName = e.ctrlKey ? sessions.find((s) => s.id === contextSid)?.peerName : null;
    const [text, label] = e.ctrlKey
      ? [peerName && sendMessageAddress(peerName), 'session name']
      : [contextSid, 'session id'];
    if (!text) {
      showToast('No live session name: the session is not running');
      return;
    }
    copyText(text, label, `Copied ${label}: ${e.ctrlKey ? text : text.slice(0, 8)}`);
    return;
  }
  if (matchKey(e, 'KeyH')) {
    e.preventDefault();
    goHome();
    return;
  }
  if (matchKey(e, 'KeyT')) {
    e.preventDefault();
    toggleTheme();
    return;
  }
  if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
    e.preventDefault();
    showHelpModal();
  }
});

//#endregion

//#region REVIEW
// Comments on rendered content, sent to a session as one batch. Drafts outlive the view in
// this tab, keyed by session and source, so closing a preview loses nothing. Highlights use
// the CSS Custom Highlight API, which marks ranges without touching the DOM the renderer
// built; a draft restored on reopen has no mark and shows in the panel only.
//
// An HTML preview is an iframe on an opaque origin, so its selection is out of reach from
// here. `reviewBridge` runs inside the frame and reports each selection over postMessage;
// the frame keeps its own ranges and marks them by id. A page whose CSP forbids inline
// scripts gets no comments.
const reviewDrafts = new Map();
// Text typed but not added, kept across a teardown the user did not ask for (the content
// refreshed, a modal opened on top) until its review is unmounted.
const reviewUnsent = new Map();
const reviewHighlight = typeof Highlight === 'function' && CSS.highlights ? new Highlight() : null;
const reviewHotHighlight = reviewHighlight ? new Highlight() : null;
const reviewPendingHighlight = reviewHighlight ? new Highlight() : null;
if (reviewHighlight) {
  CSS.highlights.set('review', reviewHighlight);
  CSS.highlights.set('review-hot', reviewHotHighlight);
  CSS.highlights.set('review-pending', reviewPendingHighlight);
}
const REVIEW_MSG = 'cck-review:';
let activeReview = null;
let reviewMarkSeq = 0;
let reviewPopMode = null;
let reviewHoverAt = null;
let reviewHoverFrame = 0;

function reviewKey(sessionId, source) {
  return `${sessionId}|${source.kind}|${source.path ? canonicalPath(source.path) : source.id || source.label}`;
}

function reviewItems() {
  return (activeReview && reviewDrafts.get(activeReview.key)) || [];
}

// Only one review is live. Each modal mounts on top of the stack, keyed by its panel, and
// closing it brings back the review beneath. `reviewBase` (the pane on screen) is live only
// when the stack is empty.
const reviewStack = [];
let reviewBase = null;

// `context(range)` adds view-specific citation fields to a comment on the host DOM;
// `onComment()` runs after a comment is added; `onSent()` runs after a batch is delivered.
function mountReview(opts) {
  dropReviewEntry(opts.panelEl);
  reviewStack.push({ sessionId: currentSessionId, ...opts });
  showTopReview();
}

// Unmounts only the review that panel holds, so a modal under another one keeps it.
function unmountReview(panelEl) {
  dropReviewEntry(panelEl);
  showTopReview();
}

function setBaseReview(opts) {
  if (reviewBase === opts) return;
  reviewBase = opts;
  showTopReview();
}

function dropReviewEntry(panelEl) {
  const i = reviewStack.findIndex((o) => o.panelEl === panelEl);
  if (i >= 0) reviewStack.splice(i, 1);
}

function showTopReview() {
  const opts = reviewStack.at(-1) || reviewBase;
  if (!activeReview || activeReview.opts !== opts) {
    stopReview();
    if (opts) startReview(opts);
  }
  if (!reviewUnsent.size) return;
  const mounted = new Set([...reviewStack, reviewBase].filter(Boolean).map((o) => reviewKey(o.sessionId, o.source)));
  for (const key of reviewUnsent.keys()) if (!mounted.has(key)) reviewUnsent.delete(key);
}

function startReview(opts) {
  const { contentEl, panelEl, hostEl, source, frame, context, onComment, onSent, sessionId } = opts;
  if (!sessionId) return;
  const ctl = new AbortController();
  const { signal } = ctl;
  const key = reviewKey(sessionId, source);
  activeReview = {
    opts,
    contentEl,
    panelEl,
    hostEl,
    source,
    frame,
    context,
    onComment,
    onSent,
    sessionId,
    key,
    ctl,
    hot: null,
  };
  if (!frame) {
    document.addEventListener('mouseup', () => setTimeout(offerReviewComment, 0), { signal });
    onFoundSelection(() => reviewPopMode !== 'editor' && offerReviewComment(), signal);
    contentEl.addEventListener('mousemove', (e) => queueReviewHover(e.clientX, e.clientY), { signal });
  }
  window.addEventListener('message', onReviewFrameMessage, { signal });
  document.addEventListener('mousedown', closeReviewPop, { signal });
  document.addEventListener('keydown', onReviewOfferKey, { capture: true, signal });
  document.addEventListener('scroll', closeReviewOffer, { capture: true, signal });
  panelEl.addEventListener('click', onReviewPanelClick, { signal });
  panelEl.addEventListener('mouseover', onReviewPanelHover, { signal });
  panelEl.addEventListener('dblclick', onReviewPanelDblClick, { signal });
  panelEl.addEventListener('keydown', onReviewPanelKey, { signal });
  panelEl.addEventListener('input', onReviewPanelInput, { signal });
  panelEl.addEventListener('mouseleave', () => setReviewHot(null), { signal });
  if (!frame) anchorReviewItems(contentEl);
  renderReviewPanel();
  restoreUnsentReview();
}

function stopReview() {
  if (activeReview) keepUnsentReview();
  closeReviewPop();
  if (!activeReview) return;
  const { ctl, panelEl, hostEl } = activeReview;
  ctl.abort();
  cancelDictationIn(panelEl);
  for (const c of reviewItems()) {
    c.range = null;
    c.frameId = 0;
  }
  panelEl.replaceChildren();
  panelEl.hidden = true;
  hostEl?.classList.remove('has-review');
  activeReview = null;
  reviewHighlight?.clear();
  reviewHotHighlight?.clear();
  syncReviewSendClaims();
}

// The four helpers below are also handed to `reviewBridge` as source text, so each must use
// only its arguments and the globals of whichever document it runs in.
function reviewTextBefore(root, container, offset) {
  const before = root.ownerDocument.createRange();
  before.setStart(root, 0);
  before.setEnd(container, offset);
  return before.toString();
}

function reviewHeadingBefore(root, node) {
  let found = null;
  for (const h of root.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    if (h.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING || h.contains(node)) found = h;
    else break;
  }
  return found?.textContent.trim().slice(0, 200) || undefined;
}

function reviewRangeAt(x, y, entries) {
  const at = document.caretPositionFromPoint?.(x, y);
  if (!at?.offsetNode) return null;
  for (const [key, range] of entries) if (range?.isPointInRange(at.offsetNode, at.offset)) return key;
  return null;
}

// Closing the browser's find bar selects the match with no mouse event. The page has no focus while
// the bar is open, and the selection can arrive before or after focus comes back.
function onFoundSelection(offer, signal) {
  let focusedAt = Number.NEGATIVE_INFINITY;
  let pressed = false;
  const press = (e) => (pressed = e.type === 'mousedown');
  document.addEventListener('mousedown', press, { capture: true, signal });
  document.addEventListener('mouseup', press, { capture: true, signal });
  window.addEventListener('blur', () => (pressed = false), { signal });
  window.addEventListener('focus', () => (focusedAt = performance.now()), { signal });
  document.addEventListener(
    'selectionchange',
    () => {
      if (!pressed && (!document.hasFocus() || performance.now() - focusedAt < 500)) offer();
    },
    { signal },
  );
}

function queueReviewHover(x, y) {
  reviewHoverAt = [x, y];
  if (reviewHoverFrame) return;
  reviewHoverFrame = requestAnimationFrame(() => {
    reviewHoverFrame = 0;
    const marked = reviewItems().filter((c) => c.range);
    if (!marked.length) return;
    const [hx, hy] = reviewHoverAt;
    setReviewHot(
      reviewRangeAt(
        hx,
        hy,
        marked.map((c) => [c, c.range]),
      ),
      true,
    );
  });
}

function setReviewHot(c, fromText) {
  if (!activeReview || activeReview.hot === c) return;
  activeReview.hot = c;
  reviewHotHighlight?.clear();
  if (c?.range) reviewHotHighlight?.add(c.range);
  if (activeReview.frame) postToReviewFrame('hot', c?.frameId || 0);
  const { panelEl } = activeReview;
  panelEl.querySelector('.review-card.hot')?.classList.remove('hot');
  const i = reviewItems().indexOf(c);
  const card = i >= 0 ? panelEl.querySelector(`.review-card[data-i="${i}"]`) : null;
  card?.classList.add('hot');
  if (fromText) card?.scrollIntoView({ block: 'nearest' });
}

function reviewSelection() {
  const sel = window.getSelection();
  if (!activeReview || !sel || sel.isCollapsed || !sel.rangeCount) return null;
  const { contentEl } = activeReview;
  const range = sel.getRangeAt(0).cloneRange();
  if (!contentEl.contains(range.startContainer)) return null;
  const pastEnd = !contentEl.contains(range.endContainer);
  if (pastEnd) range.setEnd(contentEl, contentEl.childNodes.length);
  const quote = (pastEnd ? range : sel).toString().trim();
  if (!quote) return null;
  return { quote, range, rect: range.getBoundingClientRect() };
}

// A re-render replaces the nodes a range points at, so a comment keeps its text and the
// 32 chars around it, and is found again after a refresh. Port of scratchpad's cmtFindAnchor.
function reviewAnchorOf(root, range) {
  const before = reviewTextBefore(root, range.startContainer, range.startOffset);
  const after = root.ownerDocument.createRange();
  after.selectNodeContents(root);
  after.setStart(range.endContainer, range.endOffset);
  return {
    exact: range.toString(),
    pos: before.length,
    prefix: before.slice(-32),
    suffix: after.toString().slice(0, 32),
  };
}

// The best match scores the most prefix and suffix chars that match outward from the quote;
// a tie goes to the one nearest the old offset. -1 when the quote is gone.
function reviewQuoteAt(text, { exact, pos, prefix, suffix }) {
  let best = -1;
  let bestScore = -1;
  if (!exact) return best;
  for (let at = text.indexOf(exact); at !== -1; at = text.indexOf(exact, at + 1)) {
    let score = 0;
    for (let k = 1; k <= prefix.length && text[at - k] === prefix[prefix.length - k]; k++) score++;
    for (let k = 0; k < suffix.length && text[at + exact.length + k] === suffix[k]; k++) score++;
    if (score > bestScore || (score === bestScore && Math.abs(at - pos) < Math.abs(best - pos))) {
      best = at;
      bestScore = score;
    }
  }
  return best;
}

function reviewTextIndex(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let text = '';
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    nodes.push({ n, start: text.length });
    text += n.nodeValue;
  }
  return { nodes, text };
}

function reviewFindAnchor({ nodes, text }, anchor) {
  const at = reviewQuoteAt(text, anchor);
  if (at < 0) return null;
  const end = at + anchor.exact.length;
  const first = nodes.findLast((x) => x.start <= at);
  const last = nodes.find((x) => end <= x.start + x.n.nodeValue.length);
  const range = document.createRange();
  range.setStart(first.n, at - first.start);
  range.setEnd(last.n, end - last.start);
  return { range, at };
}

function anchorReviewItems(root) {
  const items = reviewItems().filter((c) => c.anchor);
  if (!items.length) return;
  const index = reviewTextIndex(root);
  for (const c of items) {
    const found = reviewFindAnchor(index, c.anchor);
    c.range = found?.range || null;
    if (!found) continue;
    c.pos = c.anchor.pos = found.at;
    reviewHighlight?.add(c.range);
  }
}

const typedReviewText = () => (reviewPopMode === 'editor' ? reviewPopEl().querySelector('textarea').value : '');

// "2 comments", "comment in the editor", or null when closing the review loses nothing.
function unsentReview(sessionId, source) {
  const key = reviewKey(sessionId, source);
  const added = reviewDrafts.get(key)?.length;
  if (added) return `${added} comment${added === 1 ? '' : 's'}`;
  const typing = reviewUnsent.has(key) || (activeReview?.key === key && typedReviewText().trim());
  return typing ? 'comment in the editor' : null;
}

function keepUnsentReview() {
  const { key, picked, editing } = activeReview;
  const text = typedReviewText();
  if (text.trim()) reviewUnsent.set(key, { picked, text });
  else if (editing) reviewUnsent.set(key, { editing });
}

function restoreUnsentReview() {
  const u = reviewUnsent.get(activeReview.key);
  if (!u) return;
  reviewUnsent.delete(activeReview.key);
  if (u.editing) {
    if (reviewItems().includes(u.editing.c)) startReviewEdit(u.editing.c, u.editing.draft);
    return;
  }
  const { anchor } = u.picked;
  const range = anchor && reviewFindAnchor(reviewTextIndex(activeReview.contentEl), anchor)?.range;
  if (range) return openReviewEditor({ ...u.picked, range, rect: range.getBoundingClientRect() }, u.text);
  const why = anchor ? 'The text you commented on changed' : 'The page reloaded';
  showToast(`${why}, so the comment was not added`, 'info', {
    label: 'Copy',
    onClick: () => copyText(u.text, 'the comment'),
  });
}

function onReviewFrameMessage(e) {
  const frameWin = activeReview?.frame?.contentWindow;
  const type =
    typeof e.data?.type === 'string' && e.data.type.startsWith(REVIEW_MSG) && e.data.type.slice(REVIEW_MSG.length);
  if (!frameWin || e.source !== frameWin || !type) return;
  if (type === 'clear') return closeReviewOffer();
  if (type === 'hover') {
    return setReviewHot((e.data.id && reviewItems().find((c) => c.frameId === e.data.id)) || null, true);
  }
  if (type !== 'select' || typeof e.data.quote !== 'string' || !e.data.quote.trim()) return;
  const box = activeReview.frame.getBoundingClientRect();
  const r = e.data.rect || {};
  // The frame reports its own CSS px; a zoomed ancestor (the modal zoom) scales them on the board.
  const z = activeReview.frame.currentCSSZoom || 1;
  const rect = {
    left: box.left + (r.left || 0) * z,
    top: box.top + (r.top || 0) * z,
    bottom: box.top + (r.bottom || 0) * z,
  };
  const c = e.data.context || {};
  const context = { heading: c.heading, element: c.element, selector: c.selector };
  const pos = Number.isFinite(e.data.pos) ? e.data.pos : 0;
  showReviewOffer({ quote: e.data.quote.trim(), context, pos, rect, inFrame: true });
}

function postToReviewFrame(type, id) {
  activeReview?.frame?.contentWindow?.postMessage({ type: REVIEW_MSG + type, id }, '*');
}

// Runs inside the preview iframe as source text, so it must not close over anything outside
// its own body and arguments.
function reviewBridge(textBefore, headingBefore, rangeAt, onFound, comboOf, fieldSelector, keepsArrow) {
  const P = 'cck-review:';
  const marks = new Map();
  let pending = null;
  let hotId = 0;
  let hoverAt = null;
  let hoverFrame = 0;
  const hl = typeof Highlight === 'function' && CSS.highlights ? new Highlight() : null;
  const hot = hl ? new Highlight() : null;
  const pend = hl ? new Highlight() : null;
  if (hl) {
    CSS.highlights.set('cck-review', hl);
    CSS.highlights.set('cck-review-hot', hot);
    CSS.highlights.set('cck-review-pending', pend);
    const style = document.createElement('style');
    style.textContent =
      '::highlight(cck-review){background-color:rgba(240,180,41,.35)}::highlight(cck-review-hot),::highlight(cck-review-pending){background-color:rgba(240,180,41,.7)}';
    (document.head || document.documentElement).append(style);
  }
  const send = (msg) => parent.postMessage({ ...msg, type: P + msg.type }, '*');
  const fields = (form, submitter) => {
    const out = {};
    for (const [k, v] of new FormData(form, submitter)) {
      if (typeof v !== 'string') continue;
      out[k] = k in out ? [].concat(out[k], v) : v;
    }
    return out;
  };
  const labelOf = (el, fallback) => (el?.textContent || el?.value || '').trim().slice(0, 200) || fallback;
  addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-cck-action]');
    if (!b || (b.form?.matches('[data-cck-submit]') && b.type === 'submit')) return;
    e.preventDefault();
    const action = b.dataset.cckAction;
    send({ type: 'action', action, label: labelOf(b, action), data: b.form ? fields(b.form) : {} });
  });
  // The sandbox allows forms so validation runs. Every submit stops here, so a page still cannot
  // navigate its frame with a form: a show card's form-action 'none' does not stop a GET to about:srcdoc.
  addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target.closest?.('form[data-cck-submit]');
    if (!f) return;
    const action = f.dataset.cckSubmit;
    send({ type: 'action', action, label: labelOf(e.submitter, action), data: fields(f, e.submitter) });
  });
  const describe = (node) => {
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el) return {};
    const cls = [...el.classList].slice(0, 3);
    const attrs = [el.tagName.toLowerCase()];
    if (el.id) attrs.push(`id=${JSON.stringify(el.id)}`);
    if (cls.length) attrs.push(`class=${JSON.stringify(cls.join(' '))}`);
    const element = `<${attrs.join(' ')}>`;
    const parts = [];
    for (let n = el; n && n !== document.body && n.nodeType === 1; n = n.parentElement) {
      if (n.id) {
        parts.unshift(`#${n.id}`);
        break;
      }
      const tag = n.tagName.toLowerCase();
      const same = n.parentElement ? [...n.parentElement.children].filter((s) => s.tagName === n.tagName) : [];
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(n) + 1})` : tag);
    }
    return { element, selector: parts.join(' > '), heading: headingBefore(document, el) };
  };
  const sendSelection = () => {
    const sel = getSelection();
    const quote = sel && !sel.isCollapsed && sel.rangeCount ? sel.toString().trim() : '';
    if (!quote) {
      pending = null;
      return;
    }
    pending = sel.getRangeAt(0).cloneRange();
    const r = pending.getBoundingClientRect();
    send({
      type: 'select',
      quote,
      pos: textBefore(document.body, pending.startContainer, pending.startOffset).length,
      rect: { left: r.left, top: r.top, bottom: r.bottom },
      context: describe(pending.commonAncestorContainer),
    });
  };
  document.addEventListener('mouseup', () => setTimeout(sendSelection, 0));
  onFound(() => pend?.size || sendSelection());
  document.addEventListener('mousemove', (e) => {
    if (!marks.size && !hotId) return;
    hoverAt = [e.clientX, e.clientY];
    if (hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      const id = rangeAt(hoverAt[0], hoverAt[1], marks) || 0;
      if (id !== hotId) {
        hotId = id;
        send({ type: 'hover', id });
      }
    });
  });
  const clear = () => {
    if (pending) send({ type: 'clear' });
  };
  document.addEventListener('mousedown', clear);
  document.addEventListener('scroll', clear, true);
  // The sandbox has no allow-top-navigation and the board never sees events in here, so web links
  // and the keys the board claims go up as messages. A srcdoc document resolves relative hrefs,
  // `#id` too, against the board's URL, and loading that here ends on an error page because the
  // board refuses framing; a hash goes to location.hash instead, which stays on about:srcdoc.
  const openLink = (e) => {
    if (e.defaultPrevented || (e.type === 'auxclick' && e.button !== 1)) return;
    const a = e.target.closest?.('a[href]');
    const href = a?.getAttribute('href');
    if (!href) return;
    if (/^https?:\/\//i.test(href)) {
      e.preventDefault();
      send({ type: 'link', href: a.href });
      return;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return;
    e.preventDefault();
    if (href.startsWith('#') && e.type === 'click') location.hash = href;
  };
  document.addEventListener('click', openLink);
  document.addEventListener('auxclick', openLink);
  // The terminal frame's claim format (terminal-frame.js keySigs).
  const keySigs = (e) => {
    const mods = [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', e.metaKey && 'meta']
      .filter(Boolean)
      .join('+');
    return [
      e.code && !e.getModifierState?.('AltGraph') && `${mods}|c:${e.code}`,
      typeof e.key === 'string' && `${mods}|k:${e.key.toLowerCase()}`,
    ].filter(Boolean);
  };
  let claims = new Set();
  let forward = new Set();
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.target.closest?.(fieldSelector) || keepsArrow(e)) return;
    const sigs = keySigs(e);
    const offerKey = pending && sigs.includes('|k:c');
    if (!offerKey && !forward.has(comboOf(e)) && !sigs.some((s) => claims.has(s))) return;
    e.preventDefault();
    send({ type: 'key', key: e.key, code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey });
  });
  let scrollTimer = 0;
  addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => send({ type: 'scroll', x: scrollX, y: scrollY }), 150);
  });
  addEventListener('message', (e) => {
    if (e.source !== parent || typeof e.data?.type !== 'string' || !e.data.type.startsWith(P)) return;
    const type = e.data.type.slice(P.length);
    const range = marks.get(e.data.id);
    if (type === 'claims') {
      claims = new Set(e.data.keys.map((c) => keySigs(c)[0]));
      forward = new Set(e.data.forward);
    } else if (type === 'mark' && pending) {
      marks.set(e.data.id, pending);
      hl?.add(pending);
      pending = null;
      getSelection().removeAllRanges();
    } else if (type === 'pend' && pending) {
      pend?.add(pending);
    } else if (type === 'unpend') {
      pend?.clear();
    } else if (type === 'hot') {
      hot?.clear();
      if (range) hot?.add(range);
    } else if (type === 'unmark' && range) {
      hl?.delete(range);
      hot?.delete(range);
      marks.delete(e.data.id);
    } else if (type === 'reveal' && range) {
      range.startContainer.parentElement?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } else if (type === 'scrollTo') {
      requestAnimationFrame(() => scrollTo(e.data.x, e.data.y));
    }
  });
}

const TEXT_FIELD_SELECTOR =
  'input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=reset], [type=range], [type=color], [type=file], [type=image]), textarea, select, [contenteditable]';

// Runs inside the preview as source text, so it must not close over anything outside its own body.
// The page itself does not count as a sideways scroller, or a card a few pixels too wide would never page.
function keepsArrow(e) {
  if (e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || !/^Arrow(Left|Right)$/.test(e.key)) return false;
  const widgets =
    'input[type=range], input[type=radio], video, audio, [role=slider], [role=spinbutton], [role=radio], [role=tab], [role=option], [role=listbox], [role=menuitem], [role=treeitem], [role=gridcell]';
  if (e.target.closest?.(widgets)) return true;
  for (let el = e.target; el?.matches && !el.matches('html, body'); el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
  }
  return false;
}

const REVIEW_BRIDGE_TAG = `<script data-cck>(${reviewBridge})(${reviewTextBefore}, ${reviewHeadingBefore}, ${reviewRangeAt}, ${onFoundSelection}, ${ClaudeHub.comboOf}, ${JSON.stringify(TEXT_FIELD_SELECTOR)}, ${keepsArrow});</script>`;

// The Vimium extension takes j, k, d, u and g before the page does, and scrolls the element of the
// last trusted DOMActivate, which is a tab or a button after a click there. A click event from a
// script makes Chrome send a trusted one, so this points Vimium at the document the keys belong to.
let aimingVimium = false;
function aimVimium() {
  const doc = isAnyModalOpen()
    ? document.getElementById(topModalId()).querySelector('.modal-zoomable')
    : document.activeElement?.closest('.pane-doc-body');
  if (!doc) return;
  aimingVimium = true;
  doc.dispatchEvent(new MouseEvent('click'));
  aimingVimium = false;
}
window.addEventListener('click', (e) => aimingVimium && e.stopImmediatePropagation(), true);
// After the event, because a click sends its own DOMActivate last.
window.addEventListener('DOMActivate', (e) => {
  if (!aimingVimium && !e.target.closest?.('.modal-zoomable')) setTimeout(aimVimium);
});
document.addEventListener('focusin', (e) => e.target.matches('.pane-doc-body') && setTimeout(aimVimium));
const modalAim = new MutationObserver(aimVimium);
for (const m of document.querySelectorAll('.modal-overlay')) modalAim.observe(m, { attributeFilter: ['class'] });

// How far a scroll key moves a document, null for any other key. Previewed pages get it as source
// text too, so it must not close over anything outside its own body.
function scrollStep(combo) {
  const steps = {
    j: () => 60,
    k: () => -60,
    d: (box) => box.clientHeight / 2,
    u: (box) => -box.clientHeight / 2,
    g: (box) => -box.scrollHeight,
    'shift+g': (box) => box.scrollHeight,
  };
  return Object.hasOwn(steps, combo) ? steps[combo] : null;
}

// The nearest element from `el` up that scrolls, null when it reaches `stop`. Previewed pages get it as source text too.
function scrollBoxOf(el, stop) {
  for (let n = el; n && !n.matches?.(stop); n = n.parentElement) {
    if (n.scrollHeight > n.clientHeight && /auto|scroll/.test(getComputedStyle(n).overflowY)) return n;
  }
  return null;
}

// Runs inside the preview as source text, so it must not close over anything outside its own body.
// It goes first in the head to see every key listener the page adds: a page with its own keys gets
// none of these, because it may act on a key without preventing the default. On window, so the
// bridge's listener on document takes the board's keys first.
function scrollKeys(comboOf, fieldSelector, scrollStep, scrollBoxOf) {
  const add = EventTarget.prototype.addEventListener;
  let pageKeys = false;
  EventTarget.prototype.addEventListener = function (type, ...rest) {
    if (/^key(down|press|up)$/.test(type) && !document.currentScript?.hasAttribute('data-cck')) {
      pageKeys ||= !(this instanceof Element && this.matches(fieldSelector));
    }
    return add.call(this ?? window, type, ...rest);
  };
  const hasKeyProps = () =>
    [window, document, document.documentElement, document.body].some(
      (t) => t?.onkeydown || t?.onkeypress || t?.onkeyup,
    );
  const boxFrom = (el) => scrollBoxOf(el, 'html, body');
  const pageScrolls = (page) =>
    page.scrollHeight > page.clientHeight &&
    ![document.documentElement, document.body].some((n) => /hidden|clip/.test(getComputedStyle(n).overflowY));
  add.call(window, 'keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || pageKeys) return;
    const step = scrollStep(comboOf(e));
    if (!step || e.target.closest?.(fieldSelector) || hasKeyProps()) return;
    const page = document.scrollingElement;
    const box =
      boxFrom(e.target) ||
      (!pageScrolls(page) && boxFrom(document.elementFromPoint(innerWidth / 2, innerHeight / 2))) ||
      page;
    e.preventDefault();
    box.scrollBy({ top: step(box), behavior: 'instant' });
  });
}

const SCROLL_KEYS_TAG = `<script>(${scrollKeys})(${ClaudeHub.comboOf}, ${JSON.stringify(TEXT_FIELD_SELECTOR)}, ${scrollStep}, ${scrollBoxOf});</script>`;

// Frames from createPreviewFrame, which carry the bridge. A URL pane is another site and must
// not drive the board.
const bridgedFrames = new WeakSet();
const paneFrameScroll = new WeakMap();
const hiddenPaneFrames = new WeakSet();

// Chrome resets a frame's scroll to 0 while the frame is display:none and does not give it back.
function restorePaneFrameScroll(view, shown) {
  const frame = view.querySelector(':scope > iframe[srcdoc]');
  if (!frame) return;
  if (!shown) {
    hiddenPaneFrames.add(frame);
  } else if (hiddenPaneFrames.delete(frame)) {
    const s = paneFrameScroll.get(frame);
    if (s) postPaneScroll(frame, s);
  }
}

function postPaneScroll(frame, { x, y }) {
  frame.contentWindow?.postMessage({ type: `${REVIEW_MSG}scrollTo`, x: Number(x) || 0, y: Number(y) || 0 }, '*');
}

function bridgedFrameEls() {
  return [...document.querySelectorAll('iframe[srcdoc]')].filter((f) => bridgedFrames.has(f));
}

// A previewed page always hands back the zoom keys, so Ctrl +/-/0 scales it like a markdown
// preview instead of zooming the whole board. A bridged frame is on screen only in a zoomable view.
const ZOOM_CLAIMS = ['ctrlKey', 'metaKey'].flatMap((mod) =>
  [false, true].flatMap((shiftKey) =>
    Object.keys(ZOOM_KEYS).map((k) =>
      k.length === 1
        ? { [mod]: true, shiftKey, key: k, code: '' }
        : { [mod]: true, shiftKey, key: 'Unidentified', code: k },
    ),
  ),
);

// The board keys a pane gets before the board's inPane return, so they work while a previewed page
// has focus; a new key there needs a row here. Matched by key where the board matches by key, so
// they follow the keyboard layout, and by code where it matches by code. A page that handles one
// first keeps it, and text fields keep every key.
const PANE_CLAIMS = [
  ...['\\', '[', ']', 'ContextMenu', 'Escape'].map((key) => ({ key, code: '' })),
  ...['|', '{', '}', 'F10', '$'].map((key) => ({ shiftKey: true, key, code: '' })),
  { key: 'Unidentified', code: 'KeyM' },
  { ctrlKey: true, key: 'm', code: '' },
  ...['BracketLeft', 'BracketRight', 'KeyW'].map((code) => ({ altKey: true, key: 'Unidentified', code })),
  ...['BracketLeft', 'BracketRight', 'Backslash'].map((code) => ({
    altKey: true,
    shiftKey: true,
    key: 'Unidentified',
    code,
  })),
  ...['KeyL', 'KeyM', 'KeyP', 'KeyS', 'KeyZ'].map((code) => ({ shiftKey: true, key: 'Unidentified', code })),
  ...'123456789'.split('').map((n) => ({ ctrlKey: true, altKey: true, key: 'Unidentified', code: `Digit${n}` })),
];

// Left, Right, Ctrl+D, Alt+Enter and Alt+Shift+Enter act on the show card (showCardKey); other pages keep them. Alt+W and Esc are in PANE_CLAIMS.
const SHOW_CLAIMS = [
  ...['ArrowLeft', 'ArrowRight'].map((key) => ({ key, code: '' })),
  ...['ctrlKey', 'metaKey'].map((mod) => ({ [mod]: true, key: 'd', code: '' })),
  { altKey: true, key: 'Enter', code: '' },
  { altKey: true, shiftKey: true, key: 'Enter', code: '' },
];

// Claimed only while comments wait, so a previewed page keeps Ctrl+Enter otherwise.
const REVIEW_SEND_CLAIMS = ['ctrlKey', 'metaKey'].map((mod) => ({ [mod]: true, key: 'Enter', code: '' }));

function sendBridgeClaims(frames, claims) {
  for (const f of frames) f.contentWindow?.postMessage({ type: `${REVIEW_MSG}claims`, ...claims }, '*');
}

window.addEventListener('message', (e) => {
  const type =
    typeof e.data?.type === 'string' && e.data.type.startsWith(REVIEW_MSG) && e.data.type.slice(REVIEW_MSG.length);
  if (type !== 'link' && type !== 'key' && type !== 'scroll' && type !== 'action') return;
  const frame = bridgedFrameEls().find((f) => f.contentWindow === e.source);
  if (!frame) return;
  if (type === 'action') sendPreviewAction(frame, e.data);
  else if (type === 'scroll') {
    // The report of Chrome's reset to 0 can arrive while the frame is hidden.
    if (!hiddenPaneFrames.has(frame)) paneFrameScroll.set(frame, { x: e.data.x, y: e.data.y });
  } else if (type === 'key') replayKey(e.data, frame);
  else {
    const url = linkUrl(e.data.href);
    if (url) hub.openExternal(url);
  }
});

function reviewPopEl() {
  let el = document.getElementById('review-pop');
  if (!el) {
    el = document.createElement('div');
    el.id = 'review-pop';
    el.addEventListener('mousedown', (e) => e.stopPropagation());
    el.addEventListener('click', (e) => e.stopPropagation());
    document.body.append(el);
  }
  return el;
}

function placeReviewPop(el, r) {
  el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - el.offsetWidth - 8))}px`;
  const above = r.top - el.offsetHeight - 6;
  el.style.top = `${above >= 8 ? above : r.bottom + 6}px`;
}

function closeReviewPop() {
  if (!reviewPopMode) return;
  if (reviewPopMode === 'editor') {
    reviewPendingHighlight?.clear();
    if (activeReview?.frame) postToReviewFrame('unpend');
  }
  reviewPopMode = null;
  const el = reviewPopEl();
  cancelDictationIn(el);
  el.onkeydown = null;
  el.className = '';
  el.replaceChildren();
}

function closeReviewOffer() {
  if (reviewPopMode === 'offer') closeReviewPop();
}

function offerReviewComment() {
  const picked = reviewSelection();
  if (picked) showReviewOffer(picked);
  else if (reviewPopMode !== 'editor') closeReviewPop();
}

function showReviewOffer(picked) {
  const el = reviewPopEl();
  reviewPopMode = 'offer';
  el.className = 'visible offer';
  el.innerHTML = `<button type="button" class="review-offer-btn" title="Comment (C)">${ICON_CHAT}Comment<kbd>C</kbd></button>`;
  el.firstElementChild.addEventListener('click', () => openReviewEditor(picked));
  placeReviewPop(el, picked.rect);
}

function onReviewOfferKey(e) {
  if (isReviewSendKey(e)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    sendReview();
    return;
  }
  if (reviewPopMode !== 'offer' || !comboIs(e, 'c')) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  reviewPopEl().querySelector('.review-offer-btn').click();
}

function isReviewSendKey(e) {
  if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return false;
  if (reviewPopMode === 'editor' || !reviewItems().length) return false;
  // A pane's review stays live under a modal, where Ctrl+Enter belongs to the modal.
  if (activeReview.opts === reviewBase && document.querySelector('.modal-overlay.visible')) return false;
  return !e.target.closest?.(TEXT_FIELD_SELECTOR);
}

function openReviewEditor(picked, text = '') {
  const el = reviewPopEl();
  reviewPopMode = 'editor';
  el.className = 'visible editor';
  if (picked.range) {
    picked.anchor = reviewAnchorOf(activeReview.contentEl, picked.range);
    reviewPendingHighlight?.add(picked.range);
  } else if (picked.inFrame) postToReviewFrame('pend');
  activeReview.picked = picked;
  el.innerHTML = `<div class="mic-field"><textarea class="review-pop-input" rows="3" placeholder="Comment (Ctrl+Enter to add)"></textarea></div>
    <div class="review-pop-actions"><button type="button" data-act="cancel">Cancel</button><button type="button" data-act="add" class="primary">Add</button></div>`;
  const ta = el.querySelector('textarea');
  ta.value = text;
  addMic(ta);
  const add = (comment) => addReviewComment(picked, comment);
  el.onkeydown = (e) => onReviewEditorKey(e, el, add, closeReviewPop);
  el.querySelector('[data-act="cancel"]').addEventListener('click', closeReviewPop);
  el.querySelector('[data-act="add"]').addEventListener('click', () => {
    const comment = reviewEditorText(ta);
    if (comment) add(comment);
  });
  placeReviewPop(el, picked.rect);
  ta.focus();
}

function reviewEditorText(ta) {
  const text = ta.value.trim();
  if (!text) ta.focus();
  return text;
}

function onReviewEditorKey(e, root, save, cancel) {
  e.stopPropagation();
  if (e.key === 'Escape') cancel();
  else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    const text = reviewEditorText(root.querySelector('textarea'));
    if (text) save(text);
  } else loopTab(e, root);
}

function addReviewComment(picked, comment) {
  if (!activeReview) return;
  const { key, contentEl } = activeReview;
  let item;
  if (picked.inFrame) {
    item = {
      quote: picked.quote,
      comment,
      context: picked.context,
      pos: picked.pos,
      range: null,
      frameId: ++reviewMarkSeq,
    };
    postToReviewFrame('mark', item.frameId);
  } else {
    const { range } = picked;
    const context = {
      heading: reviewHeadingBefore(contentEl, range.startContainer),
      ...activeReview.context?.(range),
    };
    const { anchor } = picked;
    item = { quote: picked.quote, comment, context, pos: anchor.pos, anchor, range, frameId: 0 };
    reviewHighlight?.add(range);
    window.getSelection()?.removeAllRanges();
  }
  if (!reviewDrafts.has(key)) reviewDrafts.set(key, []);
  const items = reviewDrafts.get(key);
  items.push(item);
  items.sort((a, b) => a.pos - b.pos);
  closeReviewPop();
  renderReviewPanel();
  activeReview.onComment?.();
}

function unmarkReviewItem(c) {
  if (c.range) reviewHighlight?.delete(c.range);
  else if (c.frameId) postToReviewFrame('unmark', c.frameId);
}

function revealReviewItem(c) {
  if (c.range) c.range.startContainer.parentElement?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  else if (c.frameId) postToReviewFrame('reveal', c.frameId);
}

function removeReviewComment(c) {
  const items = reviewItems();
  const i = items.indexOf(c);
  if (i < 0) return;
  items.splice(i, 1);
  unmarkReviewItem(c);
  if (activeReview.hot === c) setReviewHot(null);
  if (activeReview.editing?.c === c) activeReview.editing = null;
  if (!items.length) reviewDrafts.delete(activeReview.key);
  renderReviewPanel();
}

function clearReviewDrafts(key = activeReview?.key) {
  for (const c of reviewDrafts.get(key) || []) unmarkReviewItem(c);
  reviewDrafts.delete(key);
  if (activeReview) activeReview.editing = null;
  setReviewHot(null);
  renderReviewPanel();
}

function onReviewPanelClick(e) {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'send') return sendReview();
  if (act === 'discard') return clearReviewDrafts();
  const c = reviewCardItem(e.target);
  if (!c || e.target.closest('.review-card-edit')) return;
  if (e.target.closest('.review-remove')) removeReviewComment(c);
  else if (e.target.closest('.review-edit')) startReviewEdit(c);
  else revealReviewItem(c);
}

function reviewCardItem(el) {
  const card = el.closest('.review-card');
  return (card && reviewItems()[Number(card.dataset.i)]) || null;
}

function onReviewPanelDblClick(e) {
  const c = reviewCardItem(e.target);
  if (c && e.target.closest('.review-card-comment')) startReviewEdit(c);
}

// `draft` keeps the typed text when the panel renders again during the edit.
function startReviewEdit(c, draft = c.comment) {
  activeReview.editing = { c, draft };
  renderReviewPanel();
  const ta = activeReview.panelEl.querySelector('.review-card-edit');
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

function endReviewEdit() {
  activeReview.editing = null;
  renderReviewPanel();
}

function saveReviewEdit(comment) {
  activeReview.editing.c.comment = comment;
  endReviewEdit();
}

function onReviewPanelKey(e) {
  const field = e.target.closest('.mic-field');
  if (field) onReviewEditorKey(e, field, saveReviewEdit, endReviewEdit);
}

function onReviewPanelInput(e) {
  if (e.target.matches('.review-card-edit')) activeReview.editing.draft = e.target.value;
}

function onReviewPanelHover(e) {
  setReviewHot(reviewCardItem(e.target));
}

let reviewSendClaimed = false;

function syncReviewSendClaims() {
  const want = reviewItems().length > 0;
  if (want === reviewSendClaimed) return;
  reviewSendClaimed = want;
  pushTerminalClaims();
}

function renderReviewPanel() {
  syncReviewSendClaims();
  if (!activeReview) return;
  const { panelEl, hostEl } = activeReview;
  cancelDictationIn(panelEl);
  const items = reviewItems();
  panelEl.hidden = !items.length;
  hostEl?.classList.toggle('has-review', items.length > 0);
  if (!items.length) return panelEl.replaceChildren();
  panelEl.innerHTML = `<div class="review-panel-head">
      <span>${items.length} comment${items.length > 1 ? 's' : ''}</span>
      <button type="button" data-act="discard" class="review-discard">Discard</button>
      <button type="button" data-act="send" class="primary">Send</button>
    </div>
    <ol class="review-panel-list">${items
      .map((c, i) => {
        const body =
          c === activeReview.editing?.c
            ? `<div class="mic-field"><textarea class="review-card-edit" rows="3" aria-label="Edit comment" placeholder="Ctrl+Enter to save, Esc to cancel">${escapeHtml(activeReview.editing.draft)}</textarea></div>`
            : `<div class="review-card-comment" title="Double-click to edit">${escapeHtml(c.comment)}</div>`;
        return `<li class="review-card${c === activeReview.hot ? ' hot' : ''}" data-i="${i}" title="Show in the document">
        <button type="button" class="review-edit" title="Edit" aria-label="Edit">${DETAIL_EDIT_SVG}</button>
        <button type="button" class="review-remove" title="Remove" aria-label="Remove">×</button>
        <div class="review-card-quote">${c.anchor && !c.range ? '<span class="review-orphan" title="The file changed and this text is no longer in it">not found</span>' : ''}${escapeHtml(c.quote.slice(0, 300))}</div>
        ${body}</li>`;
      })
      .join('')}</ol>`;
  const edit = panelEl.querySelector('.review-card-edit');
  if (edit) addMic(edit);
}

async function toastDelivery({ delivered, markdown }, noun) {
  if (delivered === 'doorbell') return showToast('Queued for the session', 'success');
  if (delivered === 'terminal') return showToast('Pasted into the terminal: press Enter there to send', 'info');
  const copy = async () => {
    const copied = await navigator.clipboard.writeText(markdown).then(
      () => true,
      () => false,
    );
    showToast(
      copied ? `Copied the ${noun}. Paste it into the session.` : `Failed to copy the ${noun}`,
      'info',
      { label: 'Copy again', onClick: copy },
      `Sessions get ${noun}s directly when the cck plugin runs there and board events are on.`,
    );
  };
  await copy();
}

async function sendReview() {
  if (!activeReview) return;
  const { sessionId, source, key, onSent } = activeReview;
  const items = reviewItems();
  if (!items.length) return;
  try {
    const res = await terminalFetch(apiPath`/api/sessions/${sessionId}/review`, 'POST', {
      source,
      comments: items.map(({ quote, comment, context }) => ({ quote, comment, ...context })),
    });
    const data = await res.json();
    if (!res.ok) return showToast(data.error || 'Review failed', 'error');
    await toastDelivery(data, 'review');
    clearReviewDrafts(key);
    if (activeReview?.key === key) onSent?.();
  } catch {
    showToast('Failed to send the review', 'error');
  }
}

// A page script can post an action without a click, so the board sends it only with transient
// user activation, which a click in the frame gives to the board too.
const ACTION_REPEAT_MS = 1000;
let lastAction = null;

function reviewOptsOfFrame(frame) {
  return (
    [...reviewStack, reviewBase, showState.review].find((o) => o?.frame === frame) ||
    paneReviews.get(frame.parentElement) ||
    null
  );
}

async function sendPreviewAction(frame, msg) {
  if (!navigator.userActivation?.isActive) return;
  if (frame === askState.frame) return answerAsk({ action: msg.action, label: msg.label, fields: msg.data });
  const opts = reviewOptsOfFrame(frame);
  if (!opts?.sessionId) return;
  const key = `${msg.action}\n${JSON.stringify(msg.data)}`;
  const now = Date.now();
  if (lastAction?.frame === frame && lastAction.key === key && now - lastAction.at < ACTION_REPEAT_MS) return;
  lastAction = { frame, key, at: now };
  try {
    const res = await terminalFetch(apiPath`/api/sessions/${opts.sessionId}/action`, 'POST', {
      source: opts.source,
      action: msg.action,
      label: msg.label,
      data: msg.data,
    });
    const out = await res.json();
    if (!res.ok) return showToast(out.error || 'Send failed', 'error');
    await toastDelivery(out, 'answer');
  } catch {
    showToast('Failed to send the answer', 'error');
  }
}
//#endregion

//#region MARKDOWN_PREVIEW
const PREVIEW_STORAGE_PREFIX = 'preview-paths-';
const LINKED_DOCS_SENT_KEY = 'linked-docs-sent';
let currentPreviewPath = null;
let currentPreviewContent = null;
// The session a CLI preview was sent for, which need not be the one on screen.
let previewSessionId = null;
let previewReturnFocus = null;

function readStoredList(key) {
  const arr = store.readJson(key);
  return Array.isArray(arr) ? arr : [];
}

function getSessionPreviewPaths(sessionId) {
  return sessionId ? readStoredList(PREVIEW_STORAGE_PREFIX + sessionId) : [];
}

// Windows reaches one file as both `C:\a\b` and `C:/a/b`, and the two sides of a link
// disagree by construction: a pad path is built with `path.join`, a hand-typed one is
// stored as it was typed. Rows are compared through here so the same file cannot be
// listed twice — and lists written before this existed heal on the next link.
function canonicalPath(filePath) {
  const slashed = String(filePath).replace(/\\/g, '/');
  return /^[A-Za-z]:/.test(slashed) ? slashed.toLowerCase() : slashed;
}

function addSessionPreviewPath(sessionId, filePath) {
  if (!sessionId || !filePath) return;
  const key = canonicalPath(filePath);
  const paths = getSessionPreviewPaths(sessionId).filter((p) => canonicalPath(p) !== key);
  paths.unshift(filePath);
  saveSessionPreviewPaths(sessionId, paths);
}

function removeSessionPreviewPath(sessionId, filePath) {
  if (!sessionId) return;
  const key = canonicalPath(filePath);
  saveSessionPreviewPaths(
    sessionId,
    getSessionPreviewPaths(sessionId).filter((p) => canonicalPath(p) !== key),
  );
}

function saveSessionPreviewPaths(sessionId, paths) {
  if (paths.length) store.writeJson(PREVIEW_STORAGE_PREFIX + sessionId, paths.slice(0, MAX_LINKED_DOCS));
  else store.removeItem(PREVIEW_STORAGE_PREFIX + sessionId);
}

// Every surface that shows linked docs — info modal, session card badge, preview
// toolbar toggle, storage manager — refreshes from one place, so a new mutator
// can never forget one of them.
// The one mutator: link/unlink plus the refresh, so no caller can do half of it.
function setSessionDocLink(sessionId, filePath, unlink) {
  if (!sessionId || !filePath) return;
  if (unlink) removeSessionPreviewPath(sessionId, filePath);
  else addSessionPreviewPath(sessionId, filePath);
  afterLinkedDocsChanged(sessionId);
}

// The user's own link or unlink. The server copy follows, because agents read that one.
function linkSessionDoc(sessionId, filePath, unlink) {
  setSessionDocLink(sessionId, filePath, unlink);
  if (unlink) forgetServerLinkedDoc(sessionId, filePath);
  else sendLinkedDocs(sessionId, [filePath]).catch(() => {});
}

async function sendLinkedDocs(sessionId, paths) {
  const res = await api(apiPath`/api/document/links/${sessionId}`, { method: 'POST', body: { paths } });
  if (!res.ok) throw new Error(`Linked docs were not saved (${res.status})`);
}

// Links sent while no tab was open reach the browser only through the server copy.
async function mergeServerLinkedDocs() {
  const bySession = await getJson('/api/document/links');
  if (!bySession) return;
  for (const [sessionId, paths] of Object.entries(bySession)) {
    const local = getSessionPreviewPaths(sessionId);
    const missing = pathsNotIn(local, paths || []);
    if (!missing.length) continue;
    saveSessionPreviewPaths(sessionId, [...missing, ...local]);
    afterLinkedDocsChanged(sessionId);
  }
  await uploadLinkedDocsOnce(bySession);
}

function pathsNotIn(list, paths) {
  const known = new Set(list.map(canonicalPath));
  return paths.filter((p) => !known.has(canonicalPath(p)));
}

// Lists written before the page sent its links to the server. Once per browser: a repeat would
// bring back what another browser has unlinked since.
async function uploadLinkedDocsOnce(bySession) {
  if (store.getItem(LINKED_DOCS_SENT_KEY)) return;
  try {
    for (const key of store.keys().filter((k) => k.startsWith(PREVIEW_STORAGE_PREFIX))) {
      const sessionId = key.slice(PREVIEW_STORAGE_PREFIX.length);
      const stored = readStoredList(key).filter((p) => typeof p === 'string');
      const paths = pathsNotIn(bySession[sessionId] || [], stored);
      if (paths.length) await sendLinkedDocs(sessionId, paths);
    }
    store.setItem(LINKED_DOCS_SENT_KEY, '1');
  } catch (e) {
    console.warn('[linked docs]', e);
  }
}

function forgetServerLinkedDoc(sessionId, filePath) {
  api(apiPath`/api/document/links/${sessionId}`, { method: 'DELETE', query: { path: filePath || null } }).catch(
    () => {},
  );
}

function afterLinkedDocsChanged(sessionId) {
  if (_infoModalSessionId === sessionId) refreshInfoModalLinkedDocs();
  renderSessions();
  updatePreviewLinkBtn();
  _renderStorageTab();
  _updateStorageTotal();
}

function splitFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { fm: null, body: text };
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
    if (kv) fm[kv[1]] = kv[2].replace(/^['"]|['"]$/g, '');
  }
  return { fm, body: m[2] };
}

function renderFrontmatterBlock(fm) {
  const rows = Object.entries(fm)
    .map(
      ([k, v]) =>
        `<div class="fm-row"><span class="fm-k">${escapeHtml(k)}</span><span class="fm-v">${escapeHtml(String(v))}</span></div>`,
    )
    .join('');
  return `<details class="preview-fm" open><summary>frontmatter</summary><div class="fm-grid">${rows}</div></details>`;
}

// Previewed HTML is rendered as authored, not sanitized: the sandbox without
// allow-same-origin puts it on an opaque origin, so it cannot touch this app's
// storage, DOM or API. srcdoc has no base URL, so the server has already embedded
// the document's local assets (lib/inline-assets.js); remote refs load normally.
function createPreviewFrame(className, srcdoc, sandbox = 'allow-scripts allow-popups allow-forms') {
  const frame = document.createElement('iframe');
  frame.className = className;
  frame.setAttribute('sandbox', sandbox);
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.srcdoc = srcdoc;
  bridgedFrames.add(frame);
  frame.addEventListener('load', () => {
    sendBridgeClaimsAll([frame], bridgeClaims(keyClaims()));
    // Focus given before the document loads stays on the frame element, out of the document's keys.
    if (document.activeElement === frame) frame.contentWindow?.focus();
  });
  return frame;
}

function renderHtmlPreview(bodyEl, content, assetBase) {
  bodyEl.innerHTML = '';
  // After the document's end the parser still adds the script to <body>, and it runs after
  // the page's own scripts.
  bodyEl.appendChild(createPreviewFrame('preview-html-frame themed-frame', themedSrcdoc(content, assetBase)));
}

function isAbsolutePath(p) {
  return /^([a-zA-Z]:[\\/]|[\\/])/.test(p);
}

function resolvePath(base, p) {
  if (isAbsolutePath(p)) return p;
  const parts = [];
  for (const part of `${base}/${p}`.split(/[\\/]/)) {
    if (part === '..') parts.pop();
    else if (part !== '.' && (part || !parts.length)) parts.push(part);
  }
  return parts.join('/');
}

function isUrlRef(s) {
  return /^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith('//');
}

function bindPreviewRelativeLinks(bodyEl, baseOf = () => currentPreviewPath) {
  if (bodyEl.dataset.relLinkBound) return;
  bodyEl.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a) return;
    const href = a.getAttribute('href');
    if (!href || href.startsWith('#')) return;
    if (isUrlRef(href)) return;
    const cleanHref = href.replace(/#.*$/, '');
    e.preventDefault();
    const place = linkPlace(e.ctrlKey || e.metaKey, e.shiftKey);
    openPreviewByPath(cleanHref, baseOf(a), openFileInEditor, undefined, place);
  });
  bodyEl.dataset.relLinkBound = '1';
}

// `kind` comes from the server, which is the only place that decides what is previewable.
// hljs gets the extension as the language hint and `highlightAuto` is deliberately not
// the fallback: on a config or data file it guesses wildly, and wrong colors read as a
// broken file. Above the size cap it is skipped outright — it is O(size) with heavy
// backtracking on the main thread, and .jsonl/.log files in a scratchpad reach megabytes.
const HLJS_MAX_CHARS = 256 * 1024;

function langOfPath(path) {
  return typeof path === 'string' ? (path.split('.').pop() || '').toLowerCase() : '';
}

function highlightCode(text, lang) {
  if (typeof hljs === 'undefined' || text.length > HLJS_MAX_CHARS || !hljs.getLanguage(lang)) return null;
  try {
    return hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
  } catch (_) {
    return null;
  }
}

function renderSourcePreview(filePath, content) {
  const ext = langOfPath(filePath);
  const value = highlightCode(content, ext);
  const n = treeHighlight.lineCount(content);
  const gutter = `<span class="src-gutter" aria-hidden="true">${Array.from({ length: n }, (_, i) => i + 1).join('\n')}</span>`;
  const code =
    value != null
      ? `<code class="hljs language-${escapeHtml(ext)}">${value}</code>`
      : `<code class="hljs">${escapeHtml(content)}</code>`;
  return `<pre class="preview-source" data-lines="${n}">${gutter}${code}</pre>`;
}

// Every kind but html, which needs a frame.
function renderPreviewContent(bodyEl, filePath, content, kind) {
  if (kind === 'text') {
    bodyEl.innerHTML = renderSourcePreview(filePath, stripAnsi(content));
  } else if (kind === 'image') {
    const img = document.createElement('img');
    img.className = 'preview-image';
    img.src = `/api/preview/image?${new URLSearchParams({ path: filePath })}`;
    img.alt = filePath.split(/[\\/]/).pop();
    bodyEl.replaceChildren(img);
  } else {
    const { fm, body } = splitFrontmatter(content);
    bodyEl.innerHTML = (fm ? renderFrontmatterBlock(fm) : '') + renderMarkdownFile(body, filePath);
  }
}

// A relative src would resolve against the board's URL, and DOMPurify drops a drive path (`C:/x`
// reads as a scheme), so the hook moves a local image to the image route before that check.
function renderMarkdownFile(text, filePath) {
  if (!filePath || typeof DOMPurify === 'undefined') return renderMarkdown(text);
  DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
    if (node.nodeName === 'IMG' && data.attrName === 'src') data.attrValue = localImageUrl(data.attrValue, filePath);
  });
  try {
    return renderMarkdown(text);
  } finally {
    DOMPurify.removeHook('uponSanitizeAttribute');
  }
}

function localImageUrl(src, base) {
  const fileUrl = /^file:/i.test(src);
  if (src.startsWith('//') || (!fileUrl && !isAbsolutePath(src) && isUrlRef(src))) return src;
  let p = src;
  if (!fileUrl) {
    p = src.replace(/[?#].*$/, '');
    try {
      p = decodeURI(p);
    } catch {}
  }
  return `/api/preview/image?${new URLSearchParams({ path: p, base })}`;
}

function openPreviewModal(filePath, content, kind, sessionId, assetBase) {
  document.getElementById('preview-task').hidden = true;
  currentPreviewPath = filePath;
  currentPreviewContent = kind === 'image' ? null : content;
  document.getElementById('preview-copy-content-btn').style.display = currentPreviewContent == null ? 'none' : '';
  previewSessionId = sessionId;
  const fileName = filePath.split(/[\\/]/).pop();
  document.getElementById('preview-modal-title').textContent = fileName;
  const bodyEl = document.getElementById('preview-modal-body');
  const isHtml = kind === 'html';
  document.querySelector('#preview-modal .modal').classList.toggle('preview-html', isHtml);
  bindPreviewRelativeLinks(bodyEl);
  if (isHtml) renderHtmlPreview(bodyEl, content, assetBase);
  else renderPreviewContent(bodyEl, filePath, content, kind);
  document.getElementById('preview-modal-meta').textContent = filePath;
  document.getElementById('preview-modal').classList.add('visible');
  // A preview the CLI opens finds focus in the terminal frame, whose keys never reach the board's Esc.
  const origin = focusOrigin();
  if (origin === 'terminal' || !document.getElementById('preview-modal').contains(origin)) previewReturnFocus = origin;
  const modalEl = document.querySelector('#preview-modal .modal');
  modalEl.focus({ preventScroll: true });
  // Not before the load: Chrome drops the focus of a frame that still loads.
  const htmlFrame = bodyEl.querySelector(':scope > .preview-html-frame');
  htmlFrame?.addEventListener('load', () => {
    if (document.activeElement === modalEl) focusPaneTarget(htmlFrame);
  });
  updatePreviewLinkBtn();
  syncPreviewPaneBtn();
  if (sessionId && sessionId !== paneSessionId()) fetchPaneLayout(sessionId);
  const panelEl = document.getElementById('preview-review-panel');
  const opts = fileReviewOpts(filePath, kind, bodyEl, isHtml ? bodyEl.querySelector('iframe') : null);
  if (!opts) return unmountReview(panelEl);
  mountReview({
    ...opts,
    sessionId,
    panelEl,
    hostEl: document.querySelector('#preview-modal .modal'),
    onSent: closePreviewModal,
  });
}

// Null for an image, which takes no comments.
function fileReviewOpts(filePath, kind, contentEl, frame) {
  if (kind === 'image') return null;
  return {
    contentEl,
    frame,
    source: { kind: 'file', label: pathBasename(filePath), path: filePath },
    context: kind === 'text' ? (range) => ({ line: sourceLineOf(contentEl, range) }) : null,
  };
}

function sourceLineOf(bodyEl, range) {
  const code = bodyEl.querySelector('.preview-source code');
  if (!code?.contains(range.startContainer)) return undefined;
  return reviewTextBefore(code, range.startContainer, range.startOffset).split('\n').length;
}

function isPreviewLinkedToSession() {
  if (!currentPreviewPath || !previewSessionId) return false;
  const key = canonicalPath(currentPreviewPath);
  return getSessionPreviewPaths(previewSessionId).some((p) => canonicalPath(p) === key);
}

function updatePreviewLinkBtn() {
  const btn = document.getElementById('preview-link-btn');
  if (!btn) return;
  if (!previewSessionId) {
    btn.style.display = 'none';
    return;
  }
  btn.style.display = '';
  const linked = isPreviewLinkedToSession();
  btn.title = linked ? 'Unlink from the session' : 'Link to the session';
  btn.style.color = linked ? 'var(--accent)' : '';
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function togglePreviewSessionLink() {
  if (!currentPreviewPath || !previewSessionId) {
    showToast('Select a session first');
    return;
  }
  const unlink = isPreviewLinkedToSession();
  linkSessionDoc(previewSessionId, currentPreviewPath, unlink);
  showToast(unlink ? 'Unlinked from session' : 'Linked to session');
}

function refreshInfoModalLinkedDocs() {
  const bodyEl = document.getElementById('team-modal-body');
  if (!bodyEl) return;
  const existing = bodyEl.querySelector('.linked-docs-section');
  const wrap = document.createElement('div');
  wrap.innerHTML = renderLinkedDocsHtml(_infoModalSessionId);
  const node = wrap.firstElementChild;
  if (existing) {
    existing.replaceWith(node);
  } else {
    const planCard = bodyEl.querySelector('[data-plan-card]');
    if (planCard?.nextSibling) planCard.parentNode.insertBefore(node, planCard.nextSibling);
    else bodyEl.appendChild(node);
  }
  bindLinkedDocsHandlers(node, _infoModalSessionId);
}

function closePreviewModal() {
  unmountReview(document.getElementById('preview-review-panel'));
  hideModalOverlay('preview-modal');
  // Empty the body so an iframe preview is destroyed and its scripts/timers stop.
  document.getElementById('preview-modal-body').innerHTML = '';
  currentPreviewPath = null;
  currentPreviewContent = null;
  previewSessionId = null;
  returnFocusTo(previewReturnFocus);
  previewReturnFocus = null;
}

function openFileInEditor(filePath) {
  postAndToast('/api/open-in-editor', { file: filePath }, 'in editor');
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
async function copyPreviewPath(el) {
  if (currentPreviewPath && (await copyText(currentPreviewPath, 'path'))) {
    el.animate([{ color: 'var(--success)' }, {}], { duration: 800, easing: 'ease-out' });
  }
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function openPreviewInEditor() {
  if (!currentPreviewPath) return;
  openFileInEditor(currentPreviewPath);
}

// The server is the only place that knows what it can render, so a null `kind` is its
// answer to "not previewable" rather than a failure: callers that have a fallback
// destination pass `onUnsupported` instead of keeping a copy of the extension list here.
// A link followed inside an open preview keeps the preview's session.
async function openPreviewByPath(
  filePath,
  base,
  onUnsupported,
  sessionId = previewSessionId || currentSessionId,
  direct = null,
) {
  if (!filePath) return;
  try {
    const r = await api('/api/preview', { query: { path: filePath, base: base || null } });
    if (!r.ok) {
      showToast('Preview file unavailable', 'error', { label: 'Copy path', onClick: () => copyText(filePath, 'path') });
      return;
    }
    const data = await r.json();
    if (data.exists === false) {
      showToast('File not found', 'error');
      return;
    }
    if (data.dir) {
      openFolder(data.path, direct);
      return;
    }
    if (data.kind === null) {
      if (onUnsupported) onUnsupported(data.path);
      else showToast('Nothing to preview in this file');
      return;
    }
    if (direct && paneSessionId() && !isAnyModalOpen()) {
      openLinkPane(paneSessionId(), data.path, direct);
      return;
    }
    openPreviewModal(data.path, data.content, data.kind, sessionId, data.assetBase);
    return true;
  } catch {
    showToast('Failed to load preview', 'error');
  }
}

const FILE_MANAGER = /^Win/i.test(navigator.userAgentData?.platform || navigator.platform || '')
  ? 'Explorer'
  : IS_MAC
    ? 'Finder'
    : 'file manager';

function revealPath(target) {
  postAndToast('/api/reveal', { path: target }, `in ${FILE_MANAGER}`);
}

// The global or project add-on with this key (the id in its addon.json) takes folders: the board shows it
// in the dock and sends it the folder (`cck-addon:path`).
const FOLDER_ADDON_KEY = 'file-explorer';
const folderWaiting = new Map();

function folderAddon() {
  const { global, project = [] } = addonsOf(dockSid);
  const a = dockSid && [...global, ...project].find((x) => x.key === FOLDER_ADDON_KEY);
  return (a && dockItems().find((p) => p.id === a.id)) || null;
}

function postToFrame(frame, msg) {
  const origin = URL.parse(frame.src)?.origin;
  if (origin) frame.contentWindow?.postMessage(msg, origin);
}

// Sends the waiting folder to the add-on's page and gives the frame focus: this add-on hands the
// board's keys back, so its frame can take it.
function flushFolder(id, frame) {
  const dir = folderWaiting.get(id);
  if (!folderWaiting.delete(id)) return;
  postToFrame(frame, { type: 'cck-addon:path', path: dir });
  focusDockFrame(frame);
}

// Runs on each load of a dock frame: a folder asked for before the page was there goes to it now.
function onDockFrameLoad(id, frame) {
  frame.pageLoaded = true;
  flushFolder(id, frame);
}

function openFolderInAddon(dir, addon) {
  closeSidePanels();
  if (dockActivePane()?.id !== addon.id) {
    saveRail(railOwner(), { open: addon.id });
    renderShow();
  }
  const frame = dockFrames.get(addon.id);
  folderWaiting.set(addon.id, dir);
  if (frame?.pageLoaded) flushFolder(addon.id, frame);
}

// A folder has no preview. The toast offers the file explorer add-on when the dock has it, else
// the OS file manager; `direct` (Ctrl+click in the terminal) goes to the add-on at once.
function openFolder(dir, direct) {
  const explorer = folderAddon();
  if (explorer && direct) return openFolderInAddon(dir, explorer);
  showToast(`Folder: ${pathBasename(dir)}`, 'info', [
    explorer
      ? { label: `Open in ${explorer.title}`, onClick: () => openFolderInAddon(dir, explorer) }
      : { label: `Open in ${FILE_MANAGER}`, onClick: () => revealPath(dir) },
    { label: 'Copy path', onClick: () => copyText(dir, 'path') },
  ]);
}

async function handleSessionOpenEvent(data) {
  const { id } = data;
  if (!id) return;
  const target = await ensureSessionLoaded(id);
  if (!target) {
    showToast(`Session not found: ${id.slice(0, 8)}`);
    return;
  }
  if (sessionFilter !== 'active') {
    sessionFilter = 'active';
    const sel = document.getElementById('session-filter');
    if (sel) sel.value = 'active';
    updateUrl();
  }
  setSessionDismissed(id, false);
  cliOpenedId = id;
  await fetchTasks(id);
  showSessionCard(id);
}

// `claude-code-kanban new` started the PTY; this tab shows it as if its New session dialog had.
// Under the hub the action round trip brings this tab on screen first.
async function handleSessionLaunchedEvent(t) {
  const { id } = t;
  if (!id || !terminalAvailable()) return;
  const claim = await terminalFetch(apiPath`/api/terminal/launched/${id}`, 'POST').catch(() => null);
  if (!claim?.ok) return;
  if (!newSpecs.has(id)) newSpecs.set(id, specFromTerminal({ mode: 'new', startedAt: Date.now(), ...t }));
  setTerminalMode(id, true);
  termState.focusNext = true;
  if (hub.can('session.open')) hub.invoke('session.open', { session: id });
  else openSessionFromOutside(id);
}

async function openSessionFromOutside(id, addon) {
  if (addon) {
    const list = await getJson(`${apiPath`/api/addons`}?session=${encodeURIComponent(id)}`);
    const entry = list && allAddons(list).find((a) => a.id === addon);
    if (entry?.place === 'pane') return openAddonTab(id, addon, list);
    pendingDockAddon = { sid: id, id: addon };
    setTerminalMode(id, true);
    if (list) takeAddons(id, list);
  }
  if (newSpecs.has(id)) openPlaceholder(id);
  else handleSessionOpenEvent({ id });
}

// The link can be in a message window, which would cover the session it opens.
async function openSessionLink(id) {
  if (newSpecs.has(id) || (await ensureSessionLoaded(id))) {
    // At most once each: a dialog can refuse to close.
    let open = document.querySelectorAll('.modal-overlay.visible').length;
    while (open-- && isAnyModalOpen()) closeTopModal();
  }
  openSessionFromOutside(id);
}

// An add-on's tab needs no terminal, so a session with none does not start Claude.
async function openAddonTab(sid, id, list) {
  takeAddons(sid, list);
  defaultToTerminalOnFirstOpen(sid);
  setTerminalMode(sid, false);
  setActiveTab(sid, id);
  if (sid === paneSessionId()) syncTerminal();
  else if (newSpecs.has(sid)) openPlaceholder(sid);
  else await handleSessionOpenEvent({ id: sid });
}

async function handlePreviewOpenEvent(data) {
  const { path: filePath, sessionId } = data;
  if (sessionId && sessionId !== currentSessionId) {
    if (sessions.find((s) => s.id === sessionId)) {
      await fetchTasks(sessionId);
    } else {
      showToast(`Preview received for unknown session ${sessionId.slice(0, 8)}`);
    }
  }
  // The broadcast carries the path only — each tab fetches the document itself.
  openPreviewByPath(filePath, undefined, undefined, currentSessionId);
}

function answerPageQuery(id, body) {
  api(apiPath`/api/screen/${id}`, { method: 'POST', body }).catch(() => {});
}

// `doc preview --close`. `path` is the preview that was open; `unsent` says why it stays.
function closePreviewForCli(force) {
  const path = currentPreviewPath;
  const unsent = path && !force ? unsentReview(previewSessionId, { kind: 'file', path }) : null;
  if (path && !unsent) closePreviewModal();
  return { onScreen: isOnScreen(), path, unsent };
}

// Linked docs live in localStorage, so the CLI can only reach them through a tab:
// the server broadcasts the resolved path and every tab applies it idempotently.
function handleDocumentLinkEvent(data) {
  const { path: filePath, sessionId, unlink, open } = data;
  if (!filePath || !sessionId) return;
  setSessionDocLink(sessionId, filePath, unlink);
  const msg = `${unlink ? 'Unlinked' : 'Linked'} ${linkedDocLabel(filePath)}`;
  // Every tab gets the event; only the one on screen offers to open the URL.
  if (open && isOnScreen()) showToast(msg, 'info', { label: 'Open', onClick: () => hub.openExternal(filePath) });
  else showToast(msg);
}

function getSessionBaseDir(sessionId) {
  const s = sessions.find((x) => x.id === sessionId);
  return s?.cwd || s?.project || '';
}

// Linked paths are stored as bare strings, so the row has to ask what each one is. The
// server owns that answer — /api/file/resolve reports `kind` for any file, previewable
// or not — and it is cached for the tab because a path's kind does not change under it.
// A resolve that fails is cached as unpreviewable: the editor is the right destination
// for a file the server cannot read either, and re-asking on every render of a panel the
// SSE tick repaints would be a poll.
const previewKindByPath = new Map();
const kindResolveInFlight = new Set();

async function loadPreviewKinds(sessionId, paths) {
  const pending = paths.filter((p) => !previewKindByPath.has(p) && !kindResolveInFlight.has(p));
  if (!pending.length) return;
  for (const p of pending) kindResolveInFlight.add(p);
  try {
    await Promise.all(
      pending.map(async (p) => {
        const data = await getJson('/api/file/resolve', {}, { query: { path: p } });
        previewKindByPath.set(p, data.kind ?? null);
      }),
    );
  } finally {
    for (const p of pending) kindResolveInFlight.delete(p);
  }
  afterLinkedDocsChanged(sessionId);
}

// Nothing writes these keys now; the orphan sweep still clears the ones older boards left.
const PAD_LINKED_PREFIX = 'autolinked-pads-';

// A scratchpad manifest opens in the external `scratch` viewer, not the editor —
// the raw JSON is a manifest, not the document the user linked.
function isScratchpadPath(p) {
  return /(^|[\\/])scratchpad\.json$/i.test(p);
}

// `linkedDocOpener` is the only place a linked path is classified; the row's tag,
// tooltip and action are all read from here, so a new destination is one entry.
const SCRATCHPAD_OPEN = 'scratchpad.open';
const LINKED_DOC_OPENERS = {
  preview: { tag: '', hint: '', cls: '', noun: 'path' },
  url: { tag: '', hint: ' — opens in a new tab', cls: ' is-url', noun: 'URL' },
  scratch: {
    tag: '(scratchpad)',
    get hint() {
      return hub.can(SCRATCHPAD_OPEN)
        ? ' — opens in a pane; Shift+click opens the Scratchpads tab; Ctrl+click opens the scratch viewer'
        : ' — opens in the scratch viewer';
    },
    cls: ' is-editor',
    noun: 'path',
    url: '/api/scratchpad/open',
    body: (p) => ({ path: p }),
    toast: 'in the scratch viewer',
  },
  editor: {
    tag: '(editor)',
    hint: ' — opens in editor',
    cls: ' is-editor',
    noun: 'path',
    url: '/api/open-in-editor',
    body: (p) => ({ file: p }),
    toast: 'in editor',
  },
};

// The manifest is checked before previewability, not after: its `.json` is previewable
// text, but the pad is what the user linked, so the viewer wins over the raw file.
// Without the CLI there is nothing to launch, so it falls back to the editor.
function linkedDocOpener(p) {
  if (linkUrl(p)) return 'url';
  if (isScratchpadPath(p)) return appConfig.scratchAvailable ? 'scratch' : 'editor';
  // A path whose kind has not arrived yet renders as previewable, which is what the
  // click does anyway — openPreviewByPath falls back to the editor on a null kind.
  return previewKindByPath.get(p) === null ? 'editor' : 'preview';
}

// Every manifest is called scratchpad.json, so the pad's folder names it. Kept
// independent of the opener: the pad is still the pad when the CLI is missing.
function linkedDocLabel(p) {
  if (linkUrl(p)) return p.replace(/^https?:\/\//i, '').replace(/\/$/, '');
  const parts = p.split(/[\\/]/).filter(Boolean);
  return isScratchpadPath(p) ? parts[parts.length - 2] || parts[parts.length - 1] : parts[parts.length - 1];
}

function openLinkedDoc(p, baseDir) {
  const opener = linkedDocOpener(p);
  if (opener === 'url') {
    hub.openExternal(p);
    return;
  }
  if (opener === 'preview') {
    openPreviewByPath(p, baseDir, openFileInEditor);
    return;
  }
  const { url, body, toast } = LINKED_DOC_OPENERS[opener];
  postAndToast(url, body(p), toast);
}

const LINKED_DOCS_COLLAPSED = 10;
const linkedDocsExpanded = new Set();

function showAllToggle(expandedSet, key, list, limit, btnAttrs) {
  const expanded = expandedSet.has(key);
  const shown = expanded ? list : list.slice(0, limit);
  const moreHtml =
    list.length > limit
      ? `<button type="button" class="expand-toggle-btn list-more" ${btnAttrs}>${expanded ? 'Show less' : `Show all ${list.length}`}</button>`
      : '';
  return { shown, moreHtml };
}

function toggleSetMember(set, key) {
  if (!set.delete(key)) set.add(key);
}

function renderLinkedDocsHtml(sessionId) {
  const paths = getSessionPreviewPaths(sessionId);
  const { shown, moreHtml } = showAllToggle(
    linkedDocsExpanded,
    sessionId,
    paths,
    LINKED_DOCS_COLLAPSED,
    'data-linked-docs-more',
  );
  // Kicked off from the render rather than the three call sites, so a new surface that
  // shows linked docs cannot forget it. Returns at once once every path is cached.
  const rows = shown.map((p) => ({ p, opener: linkedDocOpener(p) }));
  const filePaths = rows.filter((r) => r.opener !== 'url').map((r) => r.p);
  loadPreviewKinds(sessionId, filePaths);
  const baseDir = getSessionBaseDir(sessionId);
  const items = rows
    .map(({ p, opener }) => {
      const { tag, hint, cls, noun } = LINKED_DOC_OPENERS[opener];
      const name = linkedDocLabel(p);
      const isUrl = opener === 'url';
      const rel = baseDir ? toRelativeIfUnder(p, baseDir) : null;
      const pathSpan = rel ? `<span class="linked-doc-path" title="${escapeHtml(p)}">${escapeHtml(rel)}</span>` : '';
      const attr = escapeHtml(p);
      const href = isUrl ? `href="${attr}" target="_blank" rel="noopener"` : 'href="#"';
      return `<li class="linked-doc-item${escapeHtml(cls)}">
        <a ${href} class="linked-doc-link" data-path="${attr}" title="${escapeHtml(p + hint)}">${escapeHtml(name)}</a>${isUrl ? '<span class="linked-doc-external" aria-hidden="true">↗</span>' : ''}
        ${pathSpan}${tag ? `<span class="linked-doc-path">${tag}</span>` : ''}
        <span class="row-actions linked-doc-actions">
          <button type="button" class="linked-doc-copy" data-path="${attr}" title="Copy ${escapeHtml(noun)}" aria-label="Copy ${escapeHtml(noun)} of ${escapeHtml(name)}">${ICON_COPY}</button>
          <button type="button" class="linked-doc-remove" data-path="${attr}" title="Unlink" aria-label="Unlink ${escapeHtml(name)}">&times;</button>
        </span>
      </li>`;
    })
    .join('');
  // Rendered even when empty — the add button has to stay reachable.
  const body = paths.length
    ? `<ul class="linked-doc-list">${items}</ul>${moreHtml}`
    : '<div class="linked-docs-empty">No linked documents yet</div>';
  return `<div class="linked-docs-section panel-section">
    <div class="panel-section-header">
      ${linkSvg(12)}
      <span>Linked documents</span>
      <span class="panel-section-count">${paths.length}</span>
      <button type="button" class="linked-docs-add-btn" title="Link a file or URL" aria-label="Link a file or URL">+</button>
    </div>
    <div class="linked-doc-editor-slot"></div>
    ${body}
  </div>`;
}

function paintSectionSlots(attr, sessionId, html) {
  for (const slot of document.querySelectorAll(`[${attr}="${CSS.escape(sessionId)}"]`)) {
    slot.innerHTML = html;
  }
}

// A panel section whose data is not part of the session object arrives after the panel
// is already on screen, so every one of them needs the same lifecycle: one fetch per
// session at a time, and a patch of the slot — always rendered, empty or not — once the
// data lands. `ttlMs` is for the sections the server does not cache itself; at 0 the
// section re-asks on every render, which is right when the server holds the answer.
function makeSectionLoader({ attr, endpoint, pick, innerHtml, ttlMs = 0 }) {
  const store = new Map();
  const inFlight = new Set();
  return {
    get: (sessionId) => store.get(sessionId)?.data || [],
    repaint: (sessionId) => paintSectionSlots(attr, sessionId, innerHtml(sessionId)),
    async load(sessionId) {
      if (!sessionId || inFlight.has(sessionId)) return;
      const cached = store.get(sessionId);
      if (cached && Date.now() - cached.at < ttlMs) return;
      inFlight.add(sessionId);
      const data = await getJson(apiPath`/api/sessions/${sessionId}/${endpoint}`);
      inFlight.delete(sessionId);
      if (!data) return;
      store.set(sessionId, { at: Date.now(), data: pick(data) });
      paintSectionSlots(attr, sessionId, innerHtml(sessionId));
    },
  };
}

function artifactLabel(a) {
  if (a.title) return a.title;
  return a.path ? pathBasename(a.path).replace(/\.html?$/i, '') : 'Artifact';
}

// The list comes from the transcript on every read, so a dropped artifact is kept out by URL.
const DROPPED_ARTIFACTS_PREFIX = 'artifacts-dropped-';

function droppedArtifacts(sessionId) {
  return new Set(readStoredList(DROPPED_ARTIFACTS_PREFIX + sessionId));
}

function setArtifactDropped(sessionId, url, dropped) {
  const urls = droppedArtifacts(sessionId);
  if (dropped) urls.add(url);
  else urls.delete(url);
  if (urls.size) store.writeJson(DROPPED_ARTIFACTS_PREFIX + sessionId, [...urls]);
  else store.removeItem(DROPPED_ARTIFACTS_PREFIX + sessionId);
  artifactsSection.repaint(sessionId);
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function dropArtifact(sessionId, url) {
  setArtifactDropped(sessionId, url, true);
  showToast('Artifact dropped from the list', 'info', {
    label: 'Undo',
    onClick: () => setArtifactDropped(sessionId, url, false),
  });
}

function artifactsInnerHtml(sessionId) {
  const dropped = droppedArtifacts(sessionId);
  const list = artifactsSection.get(sessionId).filter((a) => !dropped.has(a.url));
  if (!list.length) return '';
  const items = list
    .map(
      (a) => `<li class="artifact-item">
        <a class="artifact-link" href="${escapeHtml(a.url)}" target="_blank" rel="noopener" title="${escapeHtml(a.url)}">${escapeHtml(artifactLabel(a))}</a>
        <span class="row-actions artifact-actions">
          <button type="button" onclick="copyWithFeedback('${escAttrJs(a.url)}', this)" title="Copy link" aria-label="Copy artifact link">${ICON_COPY}</button>
          <button type="button" class="artifact-remove" onclick="dropArtifact('${escAttrJs(sessionId)}','${escAttrJs(a.url)}')" title="Drop from the list" aria-label="Drop ${escapeHtml(artifactLabel(a))} from the list">&times;</button>
        </span>
      </li>`,
    )
    .join('');
  return `<div class="panel-section-header">
      ${ICON_OPEN_EXTERNAL}
      <span>Artifacts</span>
      <span class="panel-section-count">${list.length}</span>
    </div>
    <ul class="artifact-list">${items}</ul>`;
}

function renderArtifactsHtml(sessionId) {
  return `<div class="artifacts-section panel-section" data-artifacts-for="${escapeHtml(sessionId)}">${artifactsInnerHtml(sessionId)}</div>`;
}

const ZEN_BOOKMARKS_COLLAPSED = 3;
const zenBookmarksExpanded = new Set();

function zenBookmarkParts(p) {
  if (p.type === 'tool_use') return { who: p.tool || 'Tool', text: p.description || p.detail || '' };
  if (p.type === 'agent') return { who: p.agentType || 'Agent', text: stripTeammateWrapper(p.lastMessage || '') };
  return { who: p.type === 'assistant' ? 'Claude' : 'You', text: p.text || '' };
}

// Zen shows the open session only, so its pins are currentPins and a row opens through
// showPinnedMsgDetail by index.
function renderZenBookmarksHtml(sessionId) {
  if (sessionId !== currentSessionId || !currentPins.length) return '';
  const { shown, moreHtml } = showAllToggle(
    zenBookmarksExpanded,
    sessionId,
    currentPins,
    ZEN_BOOKMARKS_COLLAPSED,
    `onclick="toggleZenBookmarks('${escAttrJs(sessionId)}')"`,
  );
  const items = shown
    .map((p, i) => {
      const { who, text } = zenBookmarkParts(p);
      const label = truncateAtWord(cleanMessageText(text), 200);
      return `<li class="zen-bookmark-item">
        <span class="zen-bookmark-who">${escapeHtml(who)}</span>
        <button type="button" class="zen-bookmark-link" onclick="showPinnedMsgDetail(${i})" title="${escapeHtml(label)}">${escapeHtml(label || '(empty)')}</button>
        <span class="scratch-file-time">${formatDate(p.timestamp)}</span>
      </li>`;
    })
    .join('');
  return `<div class="zen-bookmarks-section panel-section">
    <div class="panel-section-header">
      ${BOOKMARK_SVG}
      <span>Bookmarks</span>
      <span class="panel-section-count">${currentPins.length}</span>
    </div>
    <ul class="zen-bookmark-list">${items}</ul>${moreHtml}
  </div>`;
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function toggleZenBookmarks(sessionId) {
  toggleSetMember(zenBookmarksExpanded, sessionId);
  const section = document.querySelector('.zen-bookmarks-section');
  if (section) section.outerHTML = renderZenBookmarksHtml(sessionId);
}

// No TTL: the server holds the scan until the transcript grows, so a repeat costs one
// stat, and an artifact published while the panel is open still appears.
const artifactsSection = makeSectionLoader({
  attr: 'data-artifacts-for',
  endpoint: 'artifacts',
  pick: (data) => data.artifacts || [],
  innerHtml: (sessionId) => artifactsInnerHtml(sessionId),
});

// The server decides liveness (a run has no terminal journal entry) and answers with
// nothing once the workflow finishes, so the section empties itself and disappears.
const workflowLiveSection = makeSectionLoader({
  attr: 'data-workflow-live-for',
  endpoint: 'workflow-live',
  pick: (data) => (data.workflow ? [data.workflow] : []),
  innerHtml: (sessionId) => workflowLiveInnerHtml(sessionId),
  // The agent hooks re-render the sidebar on every subagent start and stop, so the TTL is
  // what keeps that burst down to one ask per run step.
  ttlMs: 4000,
});

function workflowLiveInnerHtml(sessionId) {
  const run = workflowLiveSection.get(sessionId)[0];
  if (!run) return '';
  const pct = run.startedCount ? Math.round((run.doneCount / run.startedCount) * 100) : 0;
  const phases = (run.phases || [])
    .map((p) => {
      const state = p.started === 0 ? 'pending' : p.done >= p.started ? 'done' : 'running';
      const count = p.started ? `${p.done}/${p.started}` : '';
      return `<span class="wf-live-phase ${escapeHtml(state)}">
        <span class="wf-live-phase-title">${escapeHtml(p.title)}</span>
        <span class="wf-live-phase-count">${count}</span>
      </span>`;
    })
    .join('');
  const running = run.running?.length
    ? `<div class="wf-live-running" title="${escapeHtml(run.running.join(', '))}">${escapeHtml(run.running.join(' · '))}</div>`
    : '';
  return `<div class="panel-section-header">
      ${WORKFLOW_GEAR_SVG}
      <span>Workflow</span>
      <span class="panel-section-count">${run.doneCount}/${run.startedCount} agents</span>
    </div>
    <div class="wf-live" onclick="showWorkflowModal('${escAttrJs(sessionId)}')" title="Open workflow run">
      <div class="wf-live-name"><span class="pulse"></span>${escapeHtml(run.name || run.id)}</div>
      <div class="progress-bar wf-live-bar"><div class="progress-fill" style="width: ${pct}%"></div></div>
      ${phases ? `<div class="wf-live-phases">${phases}</div>` : ''}
      ${running}
    </div>`;
}

function renderWorkflowLiveHtml(sessionId) {
  return `<div class="workflow-live-section" data-workflow-live-for="${escapeHtml(sessionId)}">${workflowLiveInnerHtml(sessionId)}</div>`;
}

// Every agent start and stop already re-renders the sidebar through the agent-activity
// feed, which is what keeps the card current. The timer is the fallback for a config dir
// with no cck hooks installed: there the last agent's result reaches nobody, and the card
// would sit on a finished run until the next render. Slow on purpose — the hooked case
// never waits for it. The generation guard drops a chain left mid-fetch by an earlier
// render, so renders can't stack up chains.
const WORKFLOW_LIVE_POLL_MS = 30000;
let workflowLivePoll = null;
let workflowLivePollFor = null;

function pollWorkflowLive(sessionId) {
  workflowLiveSection.load(sessionId);
  // A render must not restart the timer: renders arrive far faster than the interval, and
  // each restart would push the fallback tick back out of reach, leaving a finished run on
  // screen forever in a config dir with no hooks.
  if (workflowLivePoll && workflowLivePollFor === sessionId) return;
  clearTimeout(workflowLivePoll);
  workflowLivePollFor = sessionId;
  const tick = async () => {
    workflowLivePoll = null;
    if (workflowLivePollFor !== sessionId) return;
    if (!document.querySelector(`[data-workflow-live-for="${CSS.escape(sessionId)}"]`)) return;
    await workflowLiveSection.load(sessionId);
    if (workflowLivePollFor !== sessionId || !workflowLiveSection.get(sessionId).length) return;
    workflowLivePoll = setTimeout(tick, WORKFLOW_LIVE_POLL_MS);
  };
  workflowLivePoll = setTimeout(tick, WORKFLOW_LIVE_POLL_MS);
}

const SCRATCH_FILES_COLLAPSED = 3;
// Unlike the artifacts scan the server caches nothing here, so a TTL is what stops the
// zen panel — re-rendered on every SSE tick — from turning a readdir plus a stat per
// file into a 2 s poll.
const scratchFilesSection = makeSectionLoader({
  attr: 'data-scratch-files-for',
  endpoint: 'scratchpad-files',
  pick: (data) => data.files || [],
  innerHtml: (sessionId) => scratchFilesInnerHtml(sessionId),
  ttlMs: 10000,
});
// Outlives the cache entries on purpose: a refetch on the TTL must not collapse a list
// the user opened.
const scratchFilesExpanded = new Set();
const SCRATCHPAD_FOLDED_KEY = sectionCollapsedKey('zen-scratchpad');
let scratchpadFolded = store.getItem(SCRATCHPAD_FOLDED_KEY) === 'true';
// Open folders only, keyed by absolute path: path -> { status: 'loading' | 'ready' |
// 'error', children }. Closing a folder drops its entry, so the cache is bounded by
// what is on screen and a reopen shows fresh contents for one readdir.
const scratchFolders = new Map();

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function openScratchFile(filePath) {
  openPreviewByPath(filePath, undefined, openFileInEditor);
}

function scratchRowHtml(f) {
  const escPath = escapeHtml(f.path);
  const isDir = f.kind === 'dir';
  const folder = isDir ? scratchFolders.get(f.path) : null;
  const name = escapeHtml(f.name);
  const link = isDir
    ? `<button type="button" class="scratch-file-link scratch-folder-toggle${folder ? '' : ' collapsed'}" title="${escPath}" ${folder ? 'aria-expanded="true"' : 'aria-expanded="false"'}>${groupChevronSvg(10)}${name}/</button>`
    : `<button type="button" class="scratch-file-link" onclick="openScratchFile(this.closest('li').dataset.file)" title="${escPath}">${name}</button>`;
  let body = '';
  if (folder?.status === 'loading') body = '<div class="scratch-folder-empty">Loading…</div>';
  else if (folder?.status === 'error') body = '<div class="scratch-folder-empty">Failed to load</div>';
  else if (folder && !folder.children.length) body = '<div class="scratch-folder-empty">Empty</div>';
  else if (folder) body = scratchRowsHtml(folder.children);
  return `<li class="scratch-file-item${isDir ? ' scratch-folder-item' : ''}" data-file="${escPath}">
    ${link}
    <span class="scratch-file-time">${formatDate(f.modifiedAt)}</span>
    <span class="row-actions scratch-file-actions">
      <button type="button" onclick="copyWithFeedback(this.closest('li').dataset.file, this)" title="Copy path" aria-label="Copy path">${ICON_COPY}</button>
      <button type="button" onclick="${isDir ? 'openFolderInEditor' : 'openFileInEditor'}(this.closest('li').dataset.file)" title="Open in editor" aria-label="Open in editor">${ICON_OPEN_EXTERNAL}</button>
    </span>
    ${body}
  </li>`;
}

function scratchRowsHtml(rows) {
  return `<ul class="scratch-file-list">${rows.map(scratchRowHtml).join('')}</ul>`;
}

function scratchFilesInnerHtml(sessionId) {
  const list = scratchFilesSection.get(sessionId);
  if (!list.length) return '';
  const { shown, moreHtml } = showAllToggle(
    scratchFilesExpanded,
    sessionId,
    list,
    SCRATCH_FILES_COLLAPSED,
    `onclick="toggleScratchFiles('${escAttrJs(sessionId)}')"`,
  );
  return `${scratchRowsHtml(shown)}${moreHtml}`;
}

// Delegated at the document because the whole zen panel is re-rendered on every SSE tick,
// which would drop a listener bound on the section.
document.addEventListener('click', (e) => {
  const row = e.target.closest('.zen-scratchpad');
  if (row && !e.target.closest('.row-actions')) {
    toggleScratchpadFolded(row);
    return;
  }
  const toggle = e.target.closest('.scratch-folder-toggle');
  if (!toggle) return;
  const section = toggle.closest('[data-scratch-files-for]');
  if (section) toggleScratchFolder(section.dataset.scratchFilesFor, toggle.closest('li').dataset.file);
});

async function toggleScratchFolder(sessionId, dirPath) {
  if (scratchFolders.has(dirPath)) {
    scratchFolders.delete(dirPath);
    scratchFilesSection.repaint(sessionId);
    return;
  }
  scratchFolders.set(dirPath, { status: 'loading', children: [] });
  scratchFilesSection.repaint(sessionId);
  const data = await getJson(apiPath`/api/sessions/${sessionId}/scratchpad-files`, null, { query: { path: dirPath } });
  // An error entry reads "Failed to load"; closing and reopening the folder retries.
  const entry = data ? { status: 'ready', children: data.files || [] } : { status: 'error', children: [] };
  // The user may have closed the folder while the request was in flight.
  if (scratchFolders.has(dirPath)) {
    scratchFolders.set(dirPath, entry);
    scratchFilesSection.repaint(sessionId);
  }
}

function loadScratchFiles(sessionId) {
  if (!scratchpadFolded) scratchFilesSection.load(sessionId);
}

function toggleScratchpadFolded(row) {
  scratchpadFolded = !scratchpadFolded;
  store.setItem(SCRATCHPAD_FOLDED_KEY, scratchpadFolded);
  row.classList.toggle('collapsed', scratchpadFolded);
  const sessionId = row.dataset.scratchSession;
  paintSectionSlots('data-scratch-files-for', sessionId, scratchpadFolded ? '' : scratchFilesInnerHtml(sessionId));
  loadScratchFiles(sessionId);
}

function renderScratchFilesSlot(sessionId, inner) {
  return `<div class="scratch-files-section" data-scratch-files-for="${escapeHtml(sessionId)}">${inner}</div>`;
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function toggleScratchFiles(sessionId) {
  toggleSetMember(scratchFilesExpanded, sessionId);
  scratchFilesSection.repaint(sessionId);
}

// One delegated listener per section: the list is re-rendered on every change, so
// per-row handlers would only be rebound each time anyway.
function bindLinkedDocsHandlers(container, sessionId) {
  if (!container) return;
  container.addEventListener('click', (e) => {
    const hit = e.target.closest(
      '.linked-doc-link, .linked-doc-copy, .linked-doc-remove, .linked-docs-add-btn, [data-linked-docs-more]',
    );
    if (!hit || hit.target === '_blank') return;
    e.preventDefault();
    if (hit.hasAttribute('data-linked-docs-more')) {
      toggleSetMember(linkedDocsExpanded, sessionId);
      const wrap = document.createElement('div');
      wrap.innerHTML = renderLinkedDocsHtml(sessionId);
      container.replaceChildren(...wrap.firstElementChild.childNodes);
    } else if (hit.classList.contains('linked-docs-add-btn')) {
      startLinkedDocInput(container, sessionId);
    } else if (hit.classList.contains('linked-doc-copy')) {
      copyWithFeedback(hit.dataset.path, hit);
    } else if (hit.classList.contains('linked-doc-remove')) {
      linkSessionDoc(sessionId, hit.dataset.path, true);
    } else if (
      !(e.ctrlKey || e.metaKey) &&
      linkedDocOpener(hit.dataset.path) === 'scratch' &&
      hub.can(SCRATCHPAD_OPEN)
    ) {
      if (container.closest('#team-modal')) closeTeamModal();
      if (e.shiftKey) openScratchpadTab(sessionId, hit.dataset.path);
      else openScratchpadPane(sessionId, hit.dataset.path);
    } else {
      openLinkedDoc(hit.dataset.path, getSessionBaseDir(sessionId));
    }
  });
}

function startLinkedDocInput(container, sessionId) {
  const slot = container.querySelector('.linked-doc-editor-slot');
  if (!slot) return;
  slot.innerHTML = `<input class="linked-doc-input" type="text" spellcheck="false" placeholder="Path, file:// or https:// URL">
    <div class="linked-doc-hint">${escapeHtml(getSessionBaseDir(sessionId) || 'no session cwd — absolute paths only')}</div>
    <div class="linked-doc-error"></div>
    <div class="edit-actions">
      <button type="button" class="edit-cancel">Cancel</button>
      <button type="button" class="edit-save">Link</button>
    </div>`;
  const input = slot.querySelector('.linked-doc-input');
  const save = () => linkFileByPath(sessionId, input.value, slot);
  const cancel = () => {
    slot.innerHTML = '';
  };
  slot.querySelector('.edit-save').addEventListener('click', save);
  slot.querySelector('.edit-cancel').addEventListener('click', cancel);
  input.addEventListener('input', () => {
    slot.querySelector('.linked-doc-error').textContent = '';
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      save();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancel();
    }
  });
  input.focus();
}

async function linkFileByPath(sessionId, raw, slot) {
  // Paths pasted from Explorer or a shell often arrive quoted.
  const value = (raw || '').trim().replace(/^["']|["']$/g, '');
  // Reported inline so the input stays open and the path can be corrected in place.
  const fail = (msg) => {
    const err = slot?.querySelector('.linked-doc-error');
    if (err) err.textContent = msg;
    else showToast(msg, 'error');
  };
  if (!value) {
    fail('Enter a file path or URL');
    return;
  }
  let target;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) && !/^file:/i.test(value)) {
    target = linkUrl(value);
    if (!target) {
      fail('Only http and https URLs can be linked');
      return;
    }
  } else {
    try {
      const r = await api('/api/file/resolve', { query: { path: value, base: getSessionBaseDir(sessionId) || null } });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data.exists) {
        fail(data.error || 'File not found');
        return;
      }
      target = data.path;
    } catch {
      fail('Failed to resolve file');
      return;
    }
  }
  // Close the editor before the refresh: a sidebar panel defers its re-render while an
  // input is open, so leaving it up would hide the file that was just linked.
  if (slot) slot.innerHTML = '';
  linkSessionDoc(sessionId, target, false);
  showToast('Linked to session', 'success');
}
//#endregion

//#region SSE
function setupEventSource() {
  let retryDelay = 1000;
  let eventSource;
  let wasConnected = false;
  let failCount = 0;
  const offlineOverlay = document.getElementById('offline-overlay');
  const offlineStatus = document.getElementById('offline-status');

  function showOffline() {
    offlineOverlay.classList.add('visible');
    offlineStatus.textContent = 'Attempting to reconnect...';
  }

  function hideOffline() {
    offlineOverlay.classList.remove('visible');
    failCount = 0;
  }

  let taskRefreshTimer = null;
  let metadataRefreshTimer = null;
  let metadataDeadline = 0;
  let agentRefreshTimer = null;
  const pendingTaskSessionIds = new Set();
  const pendingAgentSessionIds = new Set();

  async function refreshSessionDetail(sessionId) {
    await fetchAgents(sessionId);
    if (!agentLogMode) fetchMessages(sessionId);
  }

  function connect() {
    eventSource = new EventSource('/api/events');

    eventSource.onopen = () => {
      if (wasConnected) {
        console.warn('[SSE] Reconnected after drop — forcing full refresh');
        refetchAddons();
        refreshRelays();
        reloadRestartedAddons();
        fetchSessions().catch(() => {});
        if (currentSessionId) fetchTasks(currentSessionId);
        refetchPaneLayout();
        if (sgRev === null) syncSessionGroups();
        else if (sgUnsent) persistSessionGroups();
        else sgRefresh();
        syncSessionPins();
        if (terminalAvailable())
          loadTerminals()
            .then(renderSessions)
            .catch(() => {});
      }
      wasConnected = true;
      mergeServerLinkedDocs();
      retryDelay = 1000;
      hideOffline();
    };

    eventSource.onerror = () => {
      eventSource.close();
      failCount++;
      console.warn('[SSE] Connection lost, retrying in', retryDelay, 'ms');
      if (failCount >= 2) showOffline();
      setTimeout(connect, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 30000);
    };

    function debouncedRefresh(sessionId, isMetadata) {
      if (isMetadata) {
        // Busy sessions emit events faster than the 2 s quiet period, so a pure debounce would
        // never fire; the deadline caps how long a burst can hold the refresh back.
        metadataDeadline ||= Date.now() + METADATA_MAX_WAIT_MS;
        clearTimeout(metadataRefreshTimer);
        metadataRefreshTimer = setTimeout(
          () => {
            metadataDeadline = 0;
            if (skipOffScreen()) return;
            fetchSessions(false).catch((err) => console.error('[SSE] fetchSessions failed:', err));
            if (currentSessionId) refreshSessionDetail(currentSessionId);
          },
          Math.min(2000, metadataDeadline - Date.now()),
        );
      } else {
        pendingTaskSessionIds.add(sessionId);
        clearTimeout(taskRefreshTimer);
        taskRefreshTimer = setTimeout(async () => {
          if (skipOffScreen()) return;
          await fetchSessions().catch((err) => console.error('[SSE] fetchSessions failed:', err));
          if (currentSessionId && pendingTaskSessionIds.has(currentSessionId)) fetchTasks(currentSessionId);
          pendingTaskSessionIds.clear();
        }, 500);
      }
    }

    eventSource.onmessage = (event) => {
      const data = JSON.parse(event.data);
      if (data.type === 'update' || data.type === 'metadata-update') {
        if (data.type === 'metadata-update') projectsCacheDirty = true;
        debouncedRefresh(data.sessionId, data.type === 'metadata-update');
      }

      if (data.type === 'plan-update') {
        if (!skipOffScreen()) refreshOpenPlan();
      }

      if (data.type === 'terminals-update' && Array.isArray(data.ids)) {
        setRunningTerminals(data.ids, data.awaitingTrust, data.programStatus);
        hintSilentStatus(data.statusSilent);
        refetchUnknownProjects(data.ids);
      }

      if (data.type === 'terminal:ended' && typeof data.id === 'string') onTerminalEnded(data.id);

      if (data.type === 'dispatch-update') onDispatchUpdate();

      if (data.type === 'show:posted') onShowPosted(data);

      if (data.type === 'show:cleared') onShowCleared(data);
      if (data.type === 'show:removed') onShowRemoved(data);
      if (data.type === 'ask:opened') onAskOpened(data);
      if (data.type === 'ask:closed') onAskClosed(data);

      if (data.type === 'agent-update') {
        if (!data.unreadOnly) pendingAgentSessionIds.add(data.sessionId);
        clearTimeout(agentRefreshTimer);
        agentRefreshTimer = setTimeout(() => {
          if (skipOffScreen()) return;
          fetchSessions(false).catch((err) => console.error('[SSE] fetchSessions failed:', err));
          if (currentSessionId && pendingAgentSessionIds.has(currentSessionId)) {
            // An agent starting/stopping adds its Agent tool_use + completion rows to
            // the transcript. Refresh the message log on the same signal so they appear
            // at start, not only when an unrelated metadata/context refresh coincides
            // with completion.
            refreshSessionDetail(currentSessionId);
          }
          pendingAgentSessionIds.clear();
        }, 500);
      }

      if (data.type === 'context-update') {
        debouncedRefresh(data.sessionId, true);
        if (!skipOffScreen()) refreshRateLimits();
      }

      if (data.type === 'preview:open') {
        handlePreviewOpenEvent(data);
      }

      if (data.type === 'preview:close') {
        answerPageQuery(data.id, closePreviewForCli(data.force));
      }

      if (data.type === 'document:link') {
        handleDocumentLinkEvent(data);
      }

      if (data.type === 'session:open') {
        handleSessionOpenEvent(data);
      }

      if (data.type === 'session:launched') {
        handleSessionLaunchedEvent(data);
      }

      // Alone, the page would open a tab without a user gesture, which the browser blocks; the
      // CLI prints the link instead.
      if (data.type === 'session:cost' && hub.inHub) {
        openCost(data.id, { agent: data.agent, pane: false });
      }

      if (data.type === 'session:pin') {
        handleSessionPinEvent(data);
      }

      if (data.type === 'top-bar:changed') {
        setTopBarHidden(data.hidden);
      }

      if (data.type === 'terminal-tab:changed') {
        setTerminalTab(data.enabled);
      }

      if (data.type === 'group:changed') {
        onGroupChanged(data);
      }

      if (data.type === 'pane:changed') {
        applyPaneLayout(data.sessionId, data.layout);
      }

      if (data.type === 'pane:show') {
        handlePaneShowEvent(data);
      }

      if (data.type === 'dock:view') {
        answerPageQuery(data.id, handleDockView(data));
      }

      if (data.type === 'screen:query') {
        answerPageQuery(data.id, screenSnapshot());
      }

      if (data.type === 'addon:changed') {
        refetchAddons();
        if (!data.onlyValues) refreshRelays();
      }

      if (data.type === 'addon:relay') {
        refreshRelays((relay) => relay.sid === data.sessionId && relay.id === data.addonId);
      }

      if (data.type === 'addon:restarted') {
        const ids = Array.isArray(data.ids) ? data.ids : [data.id];
        const open = ids.filter((id) => dockFrames.has(id));
        for (const id of open) dropDockView(id);
        if (open.length) renderShow();
        reloadAddonTabs((view) => ids.includes(view.dataset.addon));
      }

      if (data.type === 'pane:file-changed') {
        onPaneFileChanged(data.path);
      }

      if (data.type === 'team-update') {
        const teamSession = sessions.find((s) => s.isTeam && s.teamName === data.teamName);
        if (teamSession) {
          debouncedRefresh(teamSession.id, false);
        } else if (currentSessionId) {
          debouncedRefresh(currentSessionId, false);
        }
      }
    };
  }

  // When cck comes back on screen (tab visible or hub:active), catch up immediately
  async function catchUp() {
    markOpenSessionRead();
    seeShowCard();
    if (!isOnScreen() || !missedWhileHidden) return;
    missedWhileHidden = false;
    // The full refresh below covers whatever the pending debounces would have fetched.
    for (const t of [taskRefreshTimer, metadataRefreshTimer, agentRefreshTimer]) clearTimeout(t);
    metadataDeadline = 0;
    pendingTaskSessionIds.clear();
    pendingAgentSessionIds.clear();
    fetchSessions().catch(() => {});
    if (currentSessionId) {
      fetchTasks(currentSessionId).catch(() => {});
      await refreshSessionDetail(currentSessionId);
    }
    refreshOpenPlan();
    refreshRateLimits();
    renderAgentFooter();
  }
  document.addEventListener('visibilitychange', catchUp);
  onHubActive = (active) => {
    hubActive = active;
    catchUp();
    if (hubActive && wantsTerminal()) onTerminalShown(terminalSelected());
  };

  // Fallback poll every 30s in case SSE silently drops; skip when not on screen
  setInterval(() => {
    if (!isOnScreen()) {
      if (eventSource?.readyState !== EventSource.OPEN) missedWhileHidden = true;
      return;
    }
    fetchSessions().catch(() => {});
  }, 30000);

  connect();
}

const CONTEXT_COLORS = {
  green: 'var(--success)',
  yellow: 'var(--warning)',
  orange: 'color-mix(in srgb, var(--warning), var(--danger))',
  red: 'var(--danger)',
};
const COST_THRESHOLDS = { green: 0.5, yellow: 2, orange: 5 };
// Status colors as small text measure 3.7–3.9:1 on light surfaces; bars and dots keep the pure color.
const textTone = (color) => `color-mix(in srgb, ${color} 70%, var(--text-primary))`;
const CONTEXT_NEUTRAL = 'color-mix(in srgb, var(--text-primary) 40%, var(--border))';
const DEFAULT_CONTEXT_SOFT_LIMIT = 200000;
let contextSoftLimit = DEFAULT_CONTEXT_SOFT_LIMIT;

//#endregion

//#region CONTEXT_WINDOW
// Red means auto-compact is near: from redFrom of the bar's full scale. With a known compact point
// that is its last 10%; on the bare model window it is the last 20%, because Claude Code's default
// compact point sits below the window by a margin cck does not know. Amber is past the soft limit, a
// fixed token count where long-context quality tends to drop.
function contextLevel(usedTokens, size, softLimit, redFrom) {
  if (size > 0 && usedTokens >= size * redFrom) return 'red';
  if (softLimit > 0 && usedTokens >= softLimit) return 'amber';
  return 'neutral';
}

const ctxLevel = (ctx) => contextLevel(ctx.usedTokens, ctx.size, contextSoftLimit, ctx.redFrom);

function getContextColor(ctx) {
  const level = ctxLevel(ctx);
  return level === 'red' ? CONTEXT_COLORS.red : level === 'amber' ? CONTEXT_COLORS.yellow : CONTEXT_NEUTRAL;
}

function getCostColor(usd) {
  const val = usd || 0;
  if (val < COST_THRESHOLDS.green) return CONTEXT_COLORS.green;
  if (val < COST_THRESHOLDS.yellow) return CONTEXT_COLORS.yellow;
  if (val < COST_THRESHOLDS.orange) return CONTEXT_COLORS.orange;
  return CONTEXT_COLORS.red;
}

function renderMarkers(markers) {
  return markers
    .map(
      (m) =>
        `<div class="context-bar-marker" style="left:${m.pct}%;background:${m.color}" title="${formatTokens(m.tokens / 1000)}"></div>`,
    )
    .join('');
}

function formatTokens(k) {
  if (k >= 1000) return `${(k / 1000).toFixed(1).replace(/\.0$/, '')}M`;
  if (k < 1) return (k * 1000).toFixed(0);
  return `${Math.round(k)}K`;
}

// session.autoCompact ({window, pct} from the session's settings) makes the compaction point the
// bar's full scale, because the status line reports the model's full window regardless.
function getCtx(session) {
  const raw = session?.contextStatus;
  if (!raw) return null;
  const cw = raw.context_window || {};
  const model = raw.model || {};
  const modelName = model.display_name || model.id || '';
  const { modelSize, size, compacts, usedTokens, pct } = contextUse(cw, session.autoCompact);
  const redFrom = compacts ? 0.9 : 0.8;
  const softPct = size > 0 && contextSoftLimit > 0 ? (contextSoftLimit / size) * 100 : 0;
  const markers =
    softPct > 0 && softPct < redFrom * 100
      ? [{ tokens: contextSoftLimit, pct: softPct, color: CONTEXT_COLORS.yellow }]
      : [];
  return {
    pct,
    remaining: 100 - pct,
    size,
    redFrom,
    modelSize,
    compacts,
    usedTokens,
    modelName,
    inputTokens: cw.total_input_tokens || 0,
    outputTokens: cw.total_output_tokens || 0,
    markers,
  };
}

function contextTitle(ctx) {
  const fmt = (n) => formatTokens(n / 1000);
  const used = fmt(ctx.usedTokens);
  return ctx.compacts
    ? `Context: ${used} of ${fmt(ctx.size)} tokens before auto-compact (model window ${fmt(ctx.modelSize)})`
    : `Context: ${used}${ctx.size ? ` of ${fmt(ctx.size)}` : ''} tokens`;
}

function renderContextPercent(session) {
  const ctx = getCtx(session);
  if (!ctx) return '';
  return `<span class="context-percent" style="color:${textTone(getContextColor(ctx))}" title="${escapeHtml(contextTitle(ctx))}">${Math.round(ctx.pct)}%</span>`;
}

function renderContextBar(session) {
  const ctx = getCtx(session);
  if (!ctx) return '';
  const color = getContextColor(ctx);
  return `
        <div class="context-bar" title="${escapeHtml(contextTitle(ctx))}">
          <div class="context-bar-track">
            <div class="context-bar-fill" style="width:${ctx.pct}%;background:${color}"></div>
            ${renderMarkers(ctx.markers)}
          </div>
          <div class="context-bar-labels">
            <span>ctx <span style="color:${textTone(color)}">${Math.round(ctx.pct)}% (${formatTokens(ctx.usedTokens / 1000)})</span></span>
            <span>${Math.round(ctx.remaining)}% free</span>
          </div>
        </div>`;
}

function formatCost(usd) {
  if (!usd) return '$0.00';
  return `$${usd.toFixed(2)}`;
}

const CACHE_TTL = { '5m': { ms: 5 * 60000, write: 1.25 }, '1h': { ms: 60 * 60000, write: 2 } };
// List input price, $ per million tokens. Most specific prefix first.
const INPUT_PRICE_PER_MTOK = [
  ['claude-fable-5', 10],
  ['claude-mythos-5', 10],
  ['claude-opus-5-5', 4],
  ['claude-opus-5', 5],
  ['claude-opus-4', 5],
  ['claude-sonnet-5', 2],
  ['claude-sonnet-4', 3],
  ['claude-haiku-4', 1],
];

// Same token count Claude Code prices in its own estimated_cache_write_usd.
function cacheRewrite(usage, modelId, writeRate) {
  const price = INPUT_PRICE_PER_MTOK.find(([prefix]) => modelId?.startsWith(prefix))?.[1];
  const tokens =
    (usage?.input_tokens || 0) +
    (usage?.cache_read_input_tokens || 0) +
    (usage?.cache_creation_input_tokens || 0) +
    (usage?.output_tokens || 0);
  if (!price || !tokens) return null;
  return { tokens, usd: (tokens / 1e6) * price * writeRate };
}

function formatCacheLeft(expiresAt, expiredText) {
  const left = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
  if (left === 0) return { text: expiredText, color: 'var(--text-muted)' };
  const text = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  const color = left < 120 ? CONTEXT_COLORS.red : left < 300 ? CONTEXT_COLORS.orange : CONTEXT_COLORS.green;
  return { text, color: textTone(color) };
}

let cacheTimerInterval = null;

function tickCacheTimers() {
  const els = document.querySelectorAll('.cache-timer');
  if (!els.length) {
    clearInterval(cacheTimerInterval);
    cacheTimerInterval = null;
    return;
  }
  if (!isOnScreen()) return;
  for (const el of els) {
    const { text, color } = formatCacheLeft(Number(el.dataset.expires), el.dataset.expiredText);
    if (el.textContent === text) continue;
    el.textContent = text;
    el.style.color = color;
  }
}

function renderCacheTimer({ at, ttl, usage, model }) {
  const cache = CACHE_TTL[ttl];
  if (!at || !cache) return '';
  const expiresAt = at + cache.ms;
  const rewrite = cacheRewrite(usage, model, cache.write);
  const expiredText = rewrite ? `expired · ~${formatCost(rewrite.usd)}` : 'expired';
  const { text, color } = formatCacheLeft(expiresAt, expiredText);
  cacheTimerInterval ??= setInterval(tickCacheTimers, 1000);
  const clock = new Date(expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const cost = rewrite
    ? ` It writes ${formatTokens(rewrite.tokens / 1000)} tokens again, about ${formatCost(rewrite.usd)} at list price.`
    : '';
  const title = `Prompt cache, ${ttl} TTL. Expires at ${clock}; the next request after that writes it again.${cost}`;
  return `<div class="stat-item" title="${escapeHtml(title)}"><span class="stat-label">Cache</span><span class="stat-value cache-timer" data-expires="${escapeHtml(expiresAt)}" data-expired-text="${escapeHtml(expiredText)}" style="color:${color}">${text}</span></div>`;
}

// The Cache row and the current-usage rows come from the transcript (session.cache); the rest needs the plugin's file.
function renderContextDetail(session, { tokens = true } = {}) {
  const ctx = getCtx(session);
  const reply = session.cache;
  if (!ctx && !reply) return '';
  const usage = reply?.usage;
  const cost = session.contextStatus?.cost || {};
  const color = ctx && getContextColor(ctx);
  const title = ctx?.modelName || reply?.modelName || 'Context Window';

  const usageRows =
    tokens && usage
      ? `<div class="stat-item"><span class="stat-label">Cache read</span><span class="stat-value">${formatTokens(usage.cache_read_input_tokens / 1000)}</span></div>
            <div class="stat-item"><span class="stat-label">Cache write</span><span class="stat-value">${formatTokens(usage.cache_creation_input_tokens / 1000)}</span></div>
            <div class="stat-item"><span class="stat-label">Current input</span><span class="stat-value">${formatTokens(usage.input_tokens / 1000)}</span></div>
            <div class="stat-item"><span class="stat-label">Current output</span><span class="stat-value">${formatTokens(usage.output_tokens / 1000)}</span></div>
            <div class="stat-divider"></div>`
      : '';
  const totalRows =
    tokens && ctx
      ? `<div class="stat-item"><span class="stat-label">Total input</span><span class="stat-value">${formatTokens(ctx.inputTokens / 1000)}</span></div>
            ${ctx.outputTokens ? `<div class="stat-item"><span class="stat-label">Total output</span><span class="stat-value">${formatTokens(ctx.outputTokens / 1000)}</span></div>` : ''}
            <div class="stat-divider"></div>`
      : '';
  const bar = ctx
    ? `<div class="detail-context-bar">
            <div class="context-bar-track">
              <div class="context-bar-fill" style="width:${ctx.pct}%;background:${color}"></div>
              ${renderMarkers(ctx.markers)}
            </div>
          </div>
          <div class="detail-context-summary">
            <span style="color:${textTone(color)}">${Math.round(ctx.pct)}% used</span>
            <span${ctx.compacts ? ` title="Auto-compact window · model window ${escapeHtml(formatTokens(ctx.modelSize / 1000))}"` : ''}>${formatTokens(ctx.usedTokens / 1000)} / ${formatTokens(ctx.size / 1000)}</span>
          </div>`
    : '';

  return `
        <div class="detail-context">
          <div class="detail-context-title">${escapeHtml(title)}</div>
          ${bar}
          <div class="detail-context-stats">
            ${usageRows}
            ${totalRows}
            ${ctx ? `<div class="stat-item"><span class="stat-label">Cost</span><span class="stat-value" style="color:${textTone(getCostColor(cost.total_cost_usd))}">${formatCost(cost.total_cost_usd)}</span></div>` : ''}
            ${reply ? renderCacheTimer(reply) : ''}
            ${cost.total_duration_ms != null ? `<div class="stat-item"><span class="stat-label">Duration</span><span class="stat-value">${formatDuration(cost.total_duration_ms)}</span></div>` : ''}
            ${cost.total_api_duration_ms != null ? `<div class="stat-item"><span class="stat-label">API time</span><span class="stat-value">${formatDuration(cost.total_api_duration_ms)}</span></div>` : ''}
            ${cost.total_lines_added != null ? `<div class="stat-item"><span class="stat-label">Lines</span><span class="stat-value"><span style="color:${textTone(CONTEXT_COLORS.green)}">+${(cost.total_lines_added || 0).toLocaleString()}</span> / <span style="color:${textTone(CONTEXT_COLORS.red)}">-${(cost.total_lines_removed || 0).toLocaleString()}</span></span></div>` : ''}
          </div>
        </div>`;
}

//#endregion

//#region UTILS
function maybeFollowLatest() {
  if (!msgDetailFollowLatest) return;
  if (isWaitingFresh()) {
    showWaitingDetail();
  } else if (currentMessages.length) {
    showMsgDetail(currentMessages.length - 1);
  }
}

// A new answerable ask opens its modal on its own, but only onto an empty
// screen: an open modal means the user is reading something, so the ask stays
// on the card and the badge until they get to it. Each ask id is offered once,
// so closing the modal does not bring it back on the next poll.
let lastAutoOpenedWaitingId = null;
// Set only on that self-opening path: answering an ask the user never asked to see
// should put the screen back the way it was, where answering one they navigated to
// keeps them following. Cleared with the modal, so a manual reopen is not "auto".
let waitingDetailAutoOpened = false;
function maybeAutoOpenWaiting() {
  if (!isWaitingAnswerable() || !isWaitingFresh()) return;
  if (currentWaiting.id === lastAutoOpenedWaitingId || isAnyModalOpen()) return;
  // The terminal on screen shows the same ask; hiding it lets the next poll open the modal.
  if (termState.shown) return;
  lastAutoOpenedWaitingId = currentWaiting.id;
  msgDetailFollowLatest = true;
  waitingDetailAutoOpened = true;
  maybeFollowLatest();
}

function isWaitingFresh() {
  if (!currentWaiting?.timestamp) return false;
  return Date.now() - new Date(currentWaiting.timestamp).getTime() < WAITING_TTL_MS;
}

// Per-question selections for the AskUserQuestion form, keyed by question text
// (the shape the tool's `answers` input expects). Picks hold arrays of option
// labels (length <= 1 unless multiSelect); free text lives separately so a
// multi-select can combine both, the way the TUI's "Other" row does. Reset
// when the ask changes.
let waitingAnswerDraft = {};
let waitingCustomDraft = {};
let waitingDraftId = null;
let waitingQuestions = [];

function waitingAnswerFor(q) {
  const picks = waitingAnswerDraft[q.question] || [];
  const custom = waitingCustomDraft[q.question] || '';
  if (q.multiSelect) {
    const all = custom ? picks.concat(custom) : picks;
    return all.length ? all : null;
  }
  return picks[0] || custom || null;
}

// The action buttons live in the modal's fixed footer (#msg-detail-waiting-footer),
// not the scrollable body — long content must not push them out of reach.
function renderWaitingFooter(tool, params) {
  if (currentWaiting?.kind === 'plan') {
    return isWaitingAnswerable() ? planApprovalControlsHtml('plan-reject-feedback') : '';
  }
  if (currentWaiting?.kind !== 'question') {
    const buttons = waitingDecisionButtons('waiting-btn');
    const hint = `<span class="waiting-footer-hint">${sendKbd()} allow · ${termKbd()} terminal</span>`;
    return buttons ? hint + buttons : '';
  }
  if (!isWaitingAnswerable()) return '';
  if (tool !== 'AskUserQuestion') return '';
  const questions = Array.isArray(params?.questions) ? params.questions : [];
  if (!questions.length) return '';
  const picked = questions.filter((q) => waitingAnswerFor(q)).length;
  const partial = picked > 0 && picked < questions.length ? ` (${picked}/${questions.length})` : '';
  return `<span class="waiting-footer-hint"><kbd>1</kbd>–<kbd>9</kbd> pick · ${sendKbd()} send</span><button id="waiting-answer-btn" class="waiting-btn-allow" ${picked > 0 ? '' : 'disabled'} onclick="submitWaitingAnswers()">Send answers${partial}</button>`;
}

function renderWaitingActions(tool, params) {
  if (!isWaitingAnswerable() || currentWaiting.kind !== 'question' || tool !== 'AskUserQuestion') return '';
  waitingQuestions = Array.isArray(params?.questions) ? params.questions : [];
  if (!waitingQuestions.length) return '';
  const multiQ = waitingQuestions.length > 1;
  waitingTab = Math.max(0, Math.min(waitingTab, multiQ ? waitingQuestions.length : 0));
  const onReview = multiQ && waitingTab === waitingQuestions.length;
  const tabs = multiQ
    ? `<div class="waiting-qtabs" role="tablist">${waitingQuestions
        .map((q, idx) => {
          const done = !!waitingAnswerFor(q);
          return `<button class="waiting-qtab${idx === waitingTab ? ' active' : ''}${done ? ' done' : ''}" role="tab" onclick="setWaitingTab(${idx})"><span class="waiting-qtab-n">${idx + 1}</span>${escapeHtml(q.header || `Question ${idx + 1}`)}${done ? '<span class="waiting-qtab-check">✓</span>' : ''}</button>`;
        })
        .join(
          '',
        )}<button class="waiting-qtab${onReview ? ' active' : ''}" role="tab" onclick="setWaitingTab(${escapeHtml(String(waitingQuestions.length))})">Review</button><span class="waiting-qtabs-hint"><kbd>←</kbd><kbd>→</kbd> switch</span></div>`
    : '';
  if (onReview) {
    const rows = waitingQuestions
      .map((q) => {
        const a = waitingAnswerFor(q);
        const text = Array.isArray(a) ? a.join(', ') : a;
        return `<div class="waiting-review-row"><div class="waiting-review-q">${escapeHtml(q.header || q.question || '')}</div><div class="waiting-review-a${text ? '' : ' empty'}">${text ? escapeHtml(text) : 'Not answered'}</div></div>`;
      })
      .join('');
    return `<div class="waiting-actions">${tabs}<div class="waiting-review">${rows}</div></div>`;
  }
  const qs = waitingQuestions
    .map((q, idx) => {
      if (idx !== waitingTab && multiQ) return '';
      const picks = waitingAnswerDraft[q.question] || [];
      const opts = (q.options || [])
        .map((o, oi) => {
          const label = waitingOptionLabel(o);
          const desc = typeof o === 'object' ? o?.description || '' : '';
          const descHtml = desc ? `<span class="waiting-option-desc">${renderMarkdown(desc)}</span>` : '';
          // The option `preview` field is the TUI's side-by-side visualization
          // pane (mockups, code snippets, diagrams) — rendered as markdown
          const preview = typeof o === 'object' ? o?.preview || '' : '';
          const previewHtml = preview ? `<span class="waiting-option-preview">${renderMarkdown(preview)}</span>` : '';
          return `<button class="waiting-option${picks.includes(label) ? ' selected' : ''}" data-label="${escapeHtml(label)}" onclick="selectWaitingAnswer(${idx}, this.dataset.label)"><kbd class="waiting-option-key">${oi + 1}</kbd><span class="waiting-option-text"><span class="waiting-option-label">${escapeHtml(label)}</span>${descHtml}${previewHtml}</span></button>`;
        })
        .join('');
      const header = q.header ? `<span class="waiting-question-header">${escapeHtml(q.header)}</span>` : '';
      const multi = q.multiSelect ? '<span class="waiting-question-multi">multi-select</span>' : '';
      const input = `<input type="text" class="waiting-option-input" placeholder="Or type your own answer" value="${escapeHtml(waitingCustomDraft[q.question] || '')}" oninput="setWaitingCustomAnswer(${idx}, this)" onkeydown="if((event.ctrlKey||event.metaKey)&&event.key==='Enter'){event.preventDefault();submitWaitingAnswers()}">`;
      return `<div class="waiting-question">${multiQ ? '' : header}${multi}<div class="waiting-question-text">${renderMarkdown(q.question || '')}</div><div class="waiting-options">${opts}</div>${input}</div>`;
    })
    .join('');
  return `<div class="waiting-actions">${tabs}${qs}</div>`;
}

let waitingTab = 0;

function waitingOptionLabel(o) {
  return typeof o === 'string' ? o : o?.label || '';
}

function setWaitingTab(i) {
  const last = waitingQuestions.length > 1 ? waitingQuestions.length : 0;
  const next = Math.max(0, Math.min(i, last));
  if (next === waitingTab) return;
  waitingTab = next;
  showWaitingDetail();
}

function pickWaitingOptionByNumber(n) {
  const qi = waitingQuestions.length > 1 ? waitingTab : 0;
  const o = waitingQuestions[qi]?.options?.[n];
  if (!o) return;
  selectWaitingAnswer(qi, waitingOptionLabel(o));
}

function selectWaitingAnswer(qi, label) {
  const q = waitingQuestions[qi];
  if (!q) return;
  // Clicking a picked option unpicks it, in both modes
  const picks = waitingAnswerDraft[q.question] || [];
  if (q.multiSelect) {
    waitingAnswerDraft[q.question] = picks.includes(label) ? picks.filter((l) => l !== label) : picks.concat(label);
  } else if (picks.includes(label)) {
    delete waitingAnswerDraft[q.question];
  } else {
    waitingAnswerDraft[q.question] = [label];
    delete waitingCustomDraft[q.question];
    if (waitingQuestions.length > 1 && waitingTab < waitingQuestions.length) waitingTab += 1;
  }
  showWaitingDetail();
}

// Free-text path — the TUI's "type your own answer". Updates the draft and the
// Answer button in place: a full re-render here would drop the input's focus
// on every keystroke.
// biome-ignore lint/correctness/noUnusedVariables: used in HTML oninput
function setWaitingCustomAnswer(qi, el) {
  const q = waitingQuestions[qi];
  if (!q) return;
  const v = el.value.trim();
  if (v) waitingCustomDraft[q.question] = v;
  else delete waitingCustomDraft[q.question];
  if (v && !q.multiSelect) {
    delete waitingAnswerDraft[q.question];
    for (const b of el.closest('.waiting-question')?.querySelectorAll('.waiting-option.selected') || []) {
      b.classList.remove('selected');
    }
  }
  const btn = document.getElementById('waiting-answer-btn');
  if (btn) {
    const picked = waitingQuestions.filter((qq) => waitingAnswerFor(qq)).length;
    btn.disabled = picked === 0;
    btn.textContent =
      picked > 0 && picked < waitingQuestions.length
        ? `Send answers (${picked}/${waitingQuestions.length})`
        : 'Send answers';
  }
}

function submitWaitingAnswers() {
  // Partial submits are fine — send only the questions actually answered.
  // multiSelect answers go as arrays of labels (the shape the TUI validates).
  const answers = {};
  for (const q of waitingQuestions) {
    const a = waitingAnswerFor(q);
    if (a) answers[q.question] = a;
  }
  if (!Object.keys(answers).length) return;
  respondWaiting({ answers });
}

function renderPermissionDiff(oldText, newText) {
  const rows = (text, sign, cls) =>
    String(text)
      .split('\n')
      .map(
        (l) =>
          `<div class="perm-diff-row ${escapeHtml(cls)}"><span class="perm-diff-sign">${sign}</span>${escapeHtml(l)}</div>`,
      )
      .join('');
  return `<div class="perm-diff">${rows(oldText, '−', 'del')}${rows(newText, '+', 'add')}</div>`;
}

// The permission card shows what Claude wants to run in full, not a one-line gist:
// the command or the diff, where it runs, and how long the ask has been waiting.
function renderPermissionSummary(tool, params) {
  const waited = formatDuration(Math.max(0, Date.now() - new Date(currentWaiting.timestamp).getTime()));
  const head = `<div class="perm-head"><span class="perm-tool">${escapeHtml(tool)}</span><span class="perm-wait" title="How long Claude has been waiting">waiting ${escapeHtml(waited)}</span></div>`;
  let body = '';
  if (typeof params.command === 'string') {
    body = `<div class="perm-label">Command</div><pre class="perm-code">${escapeHtml(params.command)}</pre>`;
    if (params.description) body += `<div class="perm-note">${escapeHtml(params.description)}</div>`;
  } else if (typeof params.old_string === 'string' && typeof params.new_string === 'string') {
    body = `<div class="perm-label">${escapeHtml(params.file_path || 'File')}</div>${renderPermissionDiff(params.old_string, params.new_string)}`;
  } else if (typeof params.file_path === 'string') {
    body = `<div class="perm-label">File</div><pre class="perm-code">${escapeHtml(params.file_path)}</pre>`;
  } else if (typeof params.description === 'string') {
    body = `<pre class="perm-code">${escapeHtml(params.description)}</pre>`;
  }
  const cwd = currentWaiting.cwd ? `<div class="perm-cwd">in ${escapeHtml(currentWaiting.cwd)}</div>` : '';
  return `<div class="perm-card">${head}${body}${cwd}</div>`;
}

function showWaitingDetail() {
  if (!isWaitingFresh()) return;
  currentMsgDetailIdx = MSG_DETAIL_WAITING_IDX;
  unmountMsgReview();
  msgHighlightDimmed = false;
  highlightSelectedMsg();
  // Follow-mode poll ticks re-run this whole render — carry any typed reject
  // feedback across the rebuild, but never onto a different ask.
  const sameAsk = currentWaiting.id === waitingDraftId;
  const feedbackDraft = sameAsk ? document.getElementById('plan-reject-feedback')?.value || '' : '';
  if (!sameAsk) {
    waitingDraftId = currentWaiting.id || null;
    waitingAnswerDraft = {};
    waitingCustomDraft = {};
    waitingTab = 0;
  }
  const tool = currentWaiting.toolName || 'unknown';
  const label = getWaitingLabel(currentWaiting.kind, tool);
  const body = document.getElementById('msg-detail-body');
  let inputHtml = '';
  const params = parseWaitingInput();
  if (currentWaiting.toolInput) {
    const pretty = params ? JSON.stringify(params, null, 2) : currentWaiting.toolInput;
    inputHtml = `<pre class="${TINTED_PRE_CLASS}">${escapeHtml(pretty)}</pre>`;
  }
  const actionsHtml = renderWaitingActions(tool, params);
  const footerHtml = renderWaitingFooter(tool, params);
  // With actions on screen the form/buttons are the content — tuck the raw
  // JSON behind a toggle, but keep what the user is approving visible: for a
  // permission ask surface the command (or description) as a one-line summary
  let summaryHtml = '';
  if ((actionsHtml || footerHtml) && inputHtml) {
    if (currentWaiting.kind === 'plan' && typeof params?.plan === 'string' && params.plan) {
      // A plan ask IS the plan — render it in full so it can be reviewed and
      // approved right here (follow mode included) instead of a JSON dump. The
      // raw tool input is dropped entirely to match the saved-plan modal.
      inputHtml = `<div class="detail-desc rendered-md waiting-plan">${renderMarkdown(params.plan)}</div>`;
    } else {
      if (currentWaiting.kind !== 'question' && params) summaryHtml = renderPermissionSummary(tool, params);
      inputHtml = `${summaryHtml}<details class="waiting-raw-input"><summary>Raw tool input</summary>${inputHtml}</details>`;
    }
  }
  body.innerHTML = inputHtml + actionsHtml;
  document.getElementById('msg-detail-waiting-footer').innerHTML = footerHtml;
  if (feedbackDraft) {
    const feedbackEl = document.getElementById('plan-reject-feedback');
    if (feedbackEl) feedbackEl.value = feedbackDraft;
  }
  document.getElementById('msg-detail-title').textContent = label;
  document.getElementById('msg-detail-agent-btn').style.display = 'none';
  const modal = document.getElementById('msg-detail-modal').querySelector('.modal');
  autoSizeModal(modal, body);
  setMsgDetailFollow(msgDetailFollowLatest);
  const overlay = document.getElementById('msg-detail-modal');
  // The permission card's header already shows how long the ask has waited.
  const meta = summaryHtml ? [] : [formatDate(currentWaiting.timestamp), 'waiting'];
  document.getElementById('msg-detail-meta').textContent = meta.join(' · ');
  currentPinDetailId = null;
  updateMsgDetailPinState();
  syncMsgDetailPaneBtn();
  overlay.classList.add('visible');
}

function isSessionActive(s) {
  return s.hasRecentLog || s.hasActiveAgents || s.hasWaitingForUser;
}

function isInPinnedGroup(s) {
  return isPlacedPinned(s.id) && !isPlacedSticky(s.id);
}

const SESSION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sessionDisplayName(session) {
  const raw = session.name || session.id;
  return SESSION_UUID_RE.test(raw) ? raw.slice(0, 8) : raw;
}

// Project paths arrive in the OS spelling, so a Windows path is backslash-separated.
function pathBasename(p) {
  return p.split(/[/\\]/).filter(Boolean).pop() || p;
}

// `session.worktree` is resolved server-side from the `.git` pointer file, so it holds for a
// worktree parked beside its repo as well as one under <repo>/.claude/worktrees/.
// Under its own project group the card leaves the repo name out: the group header shows it.
function renderProjectIdentity(session, hostProject) {
  if (!session.project) return null;
  const underHost = !!hostProject && sessionProjectKey(session) === hostProject;
  const wt = session.worktree;
  if (!wt) {
    return underHost ? null : `<span class="session-project">${escapeHtml(pathBasename(session.project))}</span>`;
  }
  const repo = pathBasename(wt.repo);
  // Worktrees beside the repo are conventionally named `<repo>-<branch>`, and repeating the
  // repo inside a chip that already sits next to it wastes the whole width of the card.
  const name = wt.name.startsWith(repo) ? wt.name.slice(repo.length).replace(/^[-._]/, '') || wt.name : wt.name;
  const chip = `<span class="wt-chip" title="Worktree of ${escapeHtml(wt.repo)}">⑂ ${escapeHtml(name)}</span>`;
  return underHost ? chip : `<span class="session-project">${escapeHtml(repo)}</span>${chip}`;
}

function renderSessionIdentity(projectHtml, gitBranch) {
  if (!projectHtml && !gitBranch) return '';
  const branch = gitBranch
    ? `<span class="session-branch" title="${escapeHtml(gitBranch)}">${escapeHtml(gitBranch)}</span>`
    : '';
  const sep = projectHtml && branch ? '<span class="agent-ident-sep">·</span>' : '';
  return `<div class="session-secondary">${projectHtml || ''}${sep}${branch}</div>`;
}

const SHORT_DATE = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const SHORT_DATE_YEAR = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

function formatDate(dateStr) {
  const date = new Date(dateStr);
  const now = new Date();
  const diff = now - date;

  if (diff < JUST_NOW_MS) return 'just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  if (diff < 7 * 86400000) return `${Math.floor(diff / 86400000)}d ago`;
  return (date.getFullYear() === now.getFullYear() ? SHORT_DATE : SHORT_DATE_YEAR).format(date);
}

// Terminal output reaches the transcript raw. A CSI-only pattern left OSC
// sequences, 8-bit CSI and bare control bytes behind, and those render as tofu.
// One ordered alternation covers every escape family, so both readers make a
// single pass: OSC, SGR (the only one worth keeping — capture group 1 holds its
// parameters), any other CSI, other two-char escapes, then whatever control
// bytes are left, lone introducers included. \t \n \r are deliberately absent.
const ANSI_TOKEN_RE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: escape and control bytes are the target
  /\x1b\][\s\S]*?(?:\x07|\x1b\\|$)|[\x1b\x9b]\[([0-9;]*)m|[\x1b\x9b]\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]|\x1b[ -/]+[0-~]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\x9b]/g;

function stripAnsi(text) {
  if (typeof text !== 'string') return text;
  return text.replace(ANSI_TOKEN_RE, '');
}

const ANSI_COLOR_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
const XTERM_CUBE = [0, 95, 135, 175, 215, 255];

// xterm-256 index -> a colour the browser understands. 0-15 stay named so they
// follow the theme's palette; 16+ are exact and become an inline rgb().
function ansi256Color(n) {
  if (n < 8) return { name: ANSI_COLOR_NAMES[n] };
  if (n < 16) return { name: `bright-${ANSI_COLOR_NAMES[n - 8]}` };
  if (n < 232) {
    const i = n - 16;
    return {
      rgb: `rgb(${XTERM_CUBE[Math.floor(i / 36) % 6]},${XTERM_CUBE[Math.floor(i / 6) % 6]},${XTERM_CUBE[i % 6]})`,
    };
  }
  const v = 8 + (n - 232) * 10;
  return { rgb: `rgb(${v},${v},${v})` };
}

// Attribute codes that only flip a flag: code -> [field, value].
const SGR_FLAGS = {
  1: ['bold', true],
  2: ['dim', true],
  3: ['italic', true],
  4: ['underline', true],
  7: ['inverse', true],
  9: ['strike', true],
  23: ['italic', false],
  24: ['underline', false],
  27: ['inverse', false],
  29: ['strike', false],
};

// Reads one SGR parameter list into `st`. 38/48 consume their own arguments, so
// the list is walked with an index rather than a for..of.
function applySgr(params, st) {
  const codes = params === '' ? [0] : params.split(';').map((p) => (p === '' ? 0 : Number(p)));
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i];
    const flag = SGR_FLAGS[c];
    // 30-37/90-97 are foreground, 40-47/100-107 background; the low digit is the
    // colour index and 9 in that slot means "back to the default".
    const isColor = (c >= 30 && c <= 49) || (c >= 90 && c <= 107);
    if (c === 0) {
      st.fg = st.bg = null;
      st.bold = st.dim = st.italic = st.underline = st.strike = st.inverse = false;
      st.plain = true;
    } else if (flag) {
      st[flag[0]] = flag[1];
      st.plain = false;
    } else if (c === 22) {
      st.bold = st.dim = false;
    } else if (isColor && c !== 38 && c !== 48) {
      const key = (c >= 40 && c <= 49) || c >= 100 ? 'bg' : 'fg';
      const idx = c % 10;
      st[key] = idx === 9 ? null : { name: c >= 90 ? `bright-${ANSI_COLOR_NAMES[idx]}` : ANSI_COLOR_NAMES[idx] };
      if (idx !== 9) st.plain = false;
    } else if (c === 38 || c === 48) {
      st.plain = false;
      const key = c === 38 ? 'fg' : 'bg';
      if (codes[i + 1] === 5) {
        st[key] = ansi256Color(codes[i + 2] || 0);
        i += 2;
      } else if (codes[i + 1] === 2) {
        st[key] = { rgb: `rgb(${codes[i + 2] || 0},${codes[i + 3] || 0},${codes[i + 4] || 0})` };
        i += 4;
      }
    }
  }
}

function wrapAnsiChunk(chunk, st) {
  const escaped = escapeHtml(chunk);
  if (st.plain) return escaped;
  const classes = [];
  const styles = [];
  const fg = st.inverse ? st.bg : st.fg;
  const bg = st.inverse ? st.fg : st.bg;
  if (fg?.name) classes.push(`ansi-fg-${fg.name}`);
  else if (fg?.rgb) styles.push(`color:${fg.rgb}`);
  // `ansi-bg` carries the padding both background forms share; the named form
  // adds the colour class, the 256/truecolor form an inline background.
  if (bg?.name) classes.push('ansi-bg', `ansi-bg-${bg.name}`);
  else if (bg?.rgb) {
    classes.push('ansi-bg');
    styles.push(`background:${bg.rgb}`);
  }
  if (st.inverse && !fg && !bg) classes.push('ansi-inverse');
  if (st.bold) classes.push('ansi-bold');
  if (st.dim) classes.push('ansi-dim');
  if (st.italic) classes.push('ansi-italic');
  if (st.underline) classes.push('ansi-underline');
  if (st.strike) classes.push('ansi-strike');
  if (!classes.length && !styles.length) return escaped;
  // Both values are built from fixed tables and digits parsed out of the SGR
  // parameters, but they land in an attribute, so they go through the escaper.
  const cls = classes.length ? ` class="${escapeHtml(classes.join(' '))}"` : '';
  const style = styles.length ? ` style="${escapeHtml(styles.join(';'))}"` : '';
  return `<span${cls}${style}>${escaped}</span>`;
}

// Renders terminal output as HTML with its SGR colours intact. One pass over
// ANSI_TOKEN_RE: SGR tokens (capture group 1) move the state, every other token
// is noise and is dropped, and the text between them is a chunk. Returns escaped
// HTML — every chunk goes through escapeHtml before it is wrapped.
function ansiToHtml(text) {
  if (typeof text !== 'string') return '';
  const st = {
    fg: null,
    bg: null,
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    strike: false,
    inverse: false,
    plain: true,
  };
  let out = '';
  let last = 0;
  ANSI_TOKEN_RE.lastIndex = 0;
  let m = ANSI_TOKEN_RE.exec(text);
  while (m) {
    if (m.index > last) out += wrapAnsiChunk(text.slice(last, m.index), st);
    if (m[1] !== undefined) applySgr(m[1], st);
    last = m.index + m[0].length;
    m = ANSI_TOKEN_RE.exec(text);
  }
  if (last === 0) return escapeHtml(text);
  if (last < text.length) out += wrapAnsiChunk(text.slice(last), st);
  return out;
}

function stripTeammateWrapper(text) {
  if (typeof text !== 'string') return text;
  const match = text.match(/^<teammate-message[^>]*>\n?([\s\S]*?)(?:<\/teammate-message>\s*)?$/);
  return match ? match[1].trim() : text;
}

// The div.textContent -> innerHTML trick escapes only & < > : innerHTML serializes
// for *text* context, where quotes are correctly left raw. That made every
// attribute interpolation breakable with a bare " . It cannot be patched, so the
// escaping is explicit here.
const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };

function pickRandom(items) {
  return items[Math.floor(Math.random() * items.length)];
}

function escapeHtml(text) {
  if (text == null) return '';
  return String(text).replace(/[&<>"'`]/g, (c) => HTML_ESCAPES[c]);
}

// For a value landing inside a quoted JS string inside an HTML attribute —
// onclick="fn('${escAttrJs(x)}')". The browser HTML-decodes the attribute before
// the JS parser sees it, so the JS escape must happen first and be escaped in turn.
function escAttrJs(value) {
  const js = String(value == null ? '' : value)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
  return escapeHtml(js);
}

// For a value inside a double-quoted CSS attribute selector: [data-x="${escSel(v)}"].
// escapeHtml is wrong here — the DOM holds the decoded value, so &quot; in the
// selector matches nothing, and a bare " would end the selector string.
function escSel(value) {
  return String(value == null ? '' : value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');
}

function toRelativeIfUnder(filePath, baseDir) {
  if (!filePath || !baseDir) return null;
  const fp = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const bd = baseDir.replace(/\\/g, '/').replace(/\/+$/, '');
  const isWin = /^[a-zA-Z]:\//.test(fp) || /^[a-zA-Z]:\//.test(bd);
  const a = isWin ? fp.toLowerCase() : fp;
  const b = isWin ? bd.toLowerCase() : bd;
  if (a === b) return '.';
  if (!a.startsWith(`${b}/`)) return null;
  return fp.slice(bd.length + 1);
}

// DOMPurify's default list plus `file:` and drive paths (`C:/x` reads as a scheme), so a link to a
// local file survives and opens in the preview.
const MARKDOWN_URI =
  /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix|file):|[a-z]:[\\/]|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i;

function renderMarkdown(text) {
  if (typeof DOMPurify !== 'undefined' && typeof marked !== 'undefined') {
    return DOMPurify.sanitize(marked.parse(text), { ALLOWED_URI_REGEXP: MARKDOWN_URI });
  }
  return `<pre style="white-space:pre-wrap;margin:0;">${escapeHtml(text)}</pre>`;
}

function isLightTheme() {
  return document.body.classList.contains('light');
}

const MERMAID_VARS = {
  background: '--bg-surface',
  primaryTextColor: '--text-primary',
  primaryBorderColor: '--accent',
  secondaryColor: '--bg-hover',
  tertiaryColor: '--bg-surface',
  lineColor: '--text-tertiary',
  textColor: '--text-primary',
  titleColor: '--text-primary',
  clusterBkg: '--bg-surface',
  clusterBorder: '--border',
  edgeLabelBackground: '--bg-surface',
  actorLineColor: '--text-tertiary',
  noteBkgColor: '--bg-deep',
  noteBorderColor: '--border',
  noteTextColor: '--text-primary',
  pieStrokeColor: '--bg-surface',
  pieOuterStrokeColor: '--border',
  pieTitleTextColor: '--text-primary',
  pieLegendTextColor: '--text-primary',
};
// --bg-elevated sits too close to the dark page for a node, and the base theme derives near-black ER
// rows from a dark primaryColor.
const MERMAID_MODE_VARS = {
  dark: { primaryColor: '--bg-hover', rowOdd: '--bg-hover', rowEven: '--bg-elevated' },
  light: { primaryColor: '--bg-elevated', rowOdd: '--bg-elevated', rowEven: '--bg-elevated' },
};
let mermaidThemeKey = '';
let colorProbe = null;
const probedColors = new Map();

// Mermaid's color parser knows only plain hex, rgb() and hsl(), and a hub theme may set oklch() or
// relative color syntax; its initialize throws on one, and no diagram renders.
function mermaidColor(value) {
  if (!value || value.startsWith('#')) return value;
  let rgb = probedColors.get(value);
  if (rgb) return rgb;
  colorProbe ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  colorProbe.clearRect(0, 0, 1, 1);
  colorProbe.fillStyle = 'transparent';
  colorProbe.fillStyle = value;
  colorProbe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = colorProbe.getImageData(0, 0, 1, 1).data;
  rgb = a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${+(a / 255).toFixed(3)})`;
  probedColors.set(value, rgb);
  return rgb;
}

// The base theme derives its other colors from these, and it parses colors itself, so it takes
// resolved values rather than var() references.
function mermaidConfig() {
  const css = getComputedStyle(document.body);
  const mode = isLightTheme() ? 'light' : 'dark';
  const themeVariables = {
    darkMode: mode === 'dark',
    pieOpacity: '1',
    pieSectionTextColor: '#fff',
    fontFamily: css.getPropertyValue('--mono').trim(),
  };
  for (const [k, name] of Object.entries({ ...MERMAID_VARS, ...MERMAID_MODE_VARS[mode] })) {
    themeVariables[k] = mermaidColor(css.getPropertyValue(name).trim());
  }
  SHOW_PALETTE[mode].series.forEach((c, i) => {
    themeVariables[`pie${i + 1}`] = c;
    themeVariables[`cScale${i}`] = c;
  });
  // Mermaid 12.0.0 wraps a label only when its measured width equals the limit exactly, and at some display
  // scales (175%) Chrome measures 120.00002 for 120, so the label stays on one line and is cut.
  const wrapCSS =
    'foreignObject > div[style*="max-width"] { display: table !important; white-space: break-spaces !important; }';
  // ER labels are half see-through, so lines cross their text, and ER circles have a fixed white fill.
  const themeCSS = `.relationshipLabelBox, .relationshipLabelBox rect { opacity: 1; } marker circle { fill: ${themeVariables.background}; } ${wrapCSS}`;
  // The default neo look draws borders as an accent-to-gray gradient with a drop shadow.
  return { startOnLoad: false, theme: 'base', look: 'classic', themeVariables, themeCSS };
}

// Mermaid is about 3 MB, so it loads on the first diagram instead of on the page's critical path.
const MERMAID_SCRIPT = {
  src: 'https://cdn.jsdelivr.net/npm/mermaid@12.0.0/dist/mermaid.min.js',
  integrity: 'sha384-xzghz1GQ5u9HCpVskeDPqMsdogD1yvuMQbEK53+wi+G70+6J1AG0L2cfi9PHjDWI',
};
let mermaidLoading = null;

function loadMermaid() {
  mermaidLoading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = MERMAID_SCRIPT.src;
    script.integrity = MERMAID_SCRIPT.integrity;
    script.crossOrigin = 'anonymous';
    script.onload = () => {
      try {
        const config = mermaidConfig();
        mermaidThemeKey = JSON.stringify(config);
        mermaid.initialize(config);
        resolve();
      } catch (err) {
        reject(err);
      }
    };
    script.onerror = () => {
      script.remove();
      mermaidLoading = null;
      reject(new Error('mermaid failed to load'));
    };
    document.head.appendChild(script);
  });
  return mermaidLoading;
}

let mermaidQueue = Promise.resolve();
let mermaidSeq = 0;

// mermaid.render is async, and two renders that overlap draw diagrams over each other.
function queueMermaid(work) {
  mermaidQueue = mermaidQueue.then(work).catch((err) => console.warn(err.message));
}

const MERMAID_PENDING = 'pre.mermaid:not([data-processed])';

function initMermaidBlocks(container) {
  const root = container || document;
  if (!root.querySelector(MERMAID_PENDING)) return;
  // Stamped here, after DOMPurify: it drops an attribute whose value holds `-->`, as most diagrams do.
  const stampPending = () =>
    [...root.querySelectorAll(MERMAID_PENDING)].map((b) => {
      if (!b.hasAttribute('data-original')) b.setAttribute('data-original', b.textContent);
      return b;
    });
  if (typeof mermaid === 'undefined') {
    loadMermaid().then(
      () => initMermaidBlocks(container),
      (err) => {
        console.warn(err.message);
        for (const b of stampPending()) showMermaidError(b, err);
      },
    );
    return;
  }
  queueMermaid(async () => {
    const mono = getComputedStyle(document.body).getPropertyValue('--mono').trim();
    // One block per render, so a bad diagram shows its own error and the others still render.
    // render, not run: run measures labels in place, and under a modal's CSS zoom the measured
    // widths are off, so node boxes clip their text.
    for (const b of stampPending()) {
      // A weight or alphabet no text has used yet is not loaded, and its labels would be measured in the
      // fallback font.
      const loads = ['400', '700'].map((w) => document.fonts.load(`${w} 16px ${mono}`, b.textContent));
      await Promise.all(loads).catch(() => {});
      try {
        const { svg, bindFunctions } = await mermaid.render(`mermaid-${++mermaidSeq}`, b.textContent.trim());
        b.innerHTML = svg;
        b.setAttribute('data-processed', 'true');
        bindFunctions?.(b);
      } catch (err) {
        showMermaidError(b, err);
      }
    }
  });
}

function showMermaidError(block, err) {
  block.setAttribute('data-processed', 'true');
  block.setAttribute('data-mermaid-error', '');
  block.textContent = err?.message || String(err);
}

function reinitMermaidTheme() {
  if (typeof mermaid === 'undefined') return;
  queueMermaid(() => {
    const config = mermaidConfig();
    const key = JSON.stringify(config);
    if (key === mermaidThemeKey) return;
    mermaidThemeKey = key;
    mermaid.initialize(config);
    document.querySelectorAll('pre.mermaid[data-processed]').forEach((el) => {
      el.removeAttribute('data-processed');
      el.removeAttribute('data-mermaid-error');
      el.innerHTML = escapeHtml(el.getAttribute('data-original') || '');
    });
    initMermaidBlocks();
  });
}

// Keyed on the colors for the same reason as the terminal theme: under the hub a theme change
// lands in two steps.
new MutationObserver(reinitMermaidTheme).observe(document.body, {
  attributes: true,
  attributeFilter: ['class', 'data-color-theme', 'style'],
});

const _agentTabTexts = {};

function renderAgentTabs(promptHtml, responseHtml, promptText, responseText) {
  for (const k in _agentTabTexts) delete _agentTabTexts[k];
  const tabs = [];
  const panels = [];
  const id = `at-${Math.random().toString(36).slice(2, 8)}`;
  if (promptHtml) {
    tabs.push({ key: 'prompt', label: 'Prompt' });
    panels.push({ key: 'prompt', html: promptHtml });
    if (promptText) _agentTabTexts[`${id}-prompt`] = promptText;
  }
  if (responseHtml) {
    tabs.push({ key: 'response', label: 'Response' });
    panels.push({ key: 'response', html: responseHtml });
    if (responseText) _agentTabTexts[`${id}-response`] = responseText;
  }
  if (!tabs.length) return '';
  const defaultTab = responseHtml ? 'response' : tabs[0].key;
  const copyBtnHtml = `<button class="agent-tab-copy" title="Copy" onclick="copyAgentTabActive('${id}',this)">${ICON_COPY}</button>`;
  const tabsHtml = tabs
    .map(
      (t) =>
        `<div class="agent-tab${t.key === defaultTab ? ' active' : ''}" data-tab-group="${id}" data-tab-key="${t.key}" onclick="document.querySelectorAll('[data-tab-group=\\'${id}\\']').forEach(el=>{el.classList.toggle('active',el.dataset.tabKey==='${t.key}')})">${t.label}</div>`,
    )
    .join('');
  const panelsHtml = panels
    .map(
      (p) =>
        `<div class="agent-tab-panel${p.key === defaultTab ? ' active' : ''}" data-tab-group="${id}" data-tab-key="${p.key}"><div class="detail-desc rendered-md">${p.html}</div></div>`,
    )
    .join('');
  return `<div class="agent-tabs">${tabsHtml}${copyBtnHtml}</div>${panelsHtml}`;
}

async function copyAgentTab(key, btn) {
  const text = _agentTabTexts[key];
  if (!text) return;
  copyWithFeedback(text, btn);
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
async function copyAgentTabActive(groupId, btn) {
  const activePanel = document.querySelector(`.agent-tab-panel.active[data-tab-group="${groupId}"]`);
  if (!activePanel) return;
  const key = `${groupId}-${activePanel.dataset.tabKey}`;
  copyAgentTab(key, btn);
}

const ownerColor = (hue) => ({
  bg: `color-mix(in srgb, var(--owner-${hue}) 13%, transparent)`,
  color: `var(--owner-${hue})`,
});
const OWNER_HUES = ['blue', 'purple', 'teal', 'orange', 'yellow', 'pink', 'green', 'indigo'];
const ownerColors = OWNER_HUES.map(ownerColor);
const namedColorMap = Object.fromEntries([...OWNER_HUES, 'red', 'cyan'].map((h) => [h, ownerColor(h)]));
const ownerColorCache = {};
const teamColorMap = {};
function isInternalTask(task) {
  return task.metadata && task.metadata._internal === true;
}

function resolveNamedColor(colorName) {
  if (!colorName) return null;
  return namedColorMap[colorName.toLowerCase()] || null;
}

function updateTeamColors(agents, colors) {
  if (colors) Object.assign(teamColorMap, colors);
  for (const a of agents) {
    const name = a.type || a.name;
    if (name && a.color) teamColorMap[name] = a.color;
  }
}

function getOwnerColor(name) {
  if (ownerColorCache[name]) return ownerColorCache[name];
  if (teamColorMap[name]) {
    const c = resolveNamedColor(teamColorMap[name]);
    if (c) {
      ownerColorCache[name] = c;
      return c;
    }
  }
  let hash = 5381;
  for (let i = 0; i < name.length; i++) {
    hash = ((hash * 33) ^ name.charCodeAt(i)) | 0;
  }
  const c = ownerColors[Math.abs(hash) % ownerColors.length];
  ownerColorCache[name] = c;
  return c;
}

//#endregion

//#region FILTERS
// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function toggleFilterMenu(e) {
  // Stops the click reaching .section-header (which would collapse the section) *and*
  // document (which would immediately close the menu we are opening).
  e?.stopPropagation();
  if (closeFilterMenu()) return;
  document.getElementById('filter-menu').classList.add('open');
  document.getElementById('filter-menu-btn')?.setAttribute('aria-expanded', 'true');
  renderFilterState();
  document.addEventListener('click', closeFilterMenu, { once: true });
  // Capture phase: the global keydown handler bails out on form fields, and the path box
  // has focus — Escape would never reach it otherwise.
  document.addEventListener('keydown', filterMenuKeydown, true);
  pfIdx = -1;
  renderProjectOptions();
  const input = document.getElementById('project-filter');
  input?.focus();
  input?.select();
}

function filterMenuKeydown(e) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    if (closeFilterMenu()) document.getElementById('filter-menu-btn')?.focus();
    return;
  }
  loopTab(e, document.getElementById('filter-menu'));
  if (e.target.id !== 'project-filter') return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const n = pfOptions.length;
    if (!n) return;
    pfIdx = e.key === 'ArrowDown' ? (pfIdx + 1) % n : (pfIdx - 1 + n) % n;
    renderProjectOptions();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (pfIdx >= 0 && pfOptions[pfIdx]) pickProject(pfOptions[pfIdx].path);
    else closeFilterMenu();
  }
}

// The menu's project list: projects the path box matches, newest activity first.
const PF_MAX = 7;
let pfOptions = [];
let pfIdx = -1;

function renderProjectOptions() {
  const list = document.getElementById('project-filter-options');
  const input = document.getElementById('project-filter');
  if (!list || !input) return;
  const text = projectFilterText();
  const q = normalizeProjectPath(text.trim());
  const partial = !!q && !isExactProjectPath(q);
  const needle = partial ? q : '';
  const selected = q && !partial ? q : null;
  const byRecent = (a, b) => (b.modifiedAt || '').localeCompare(a.modifiedAt || '');
  pfOptions = (projectsCache || [])
    .map((p) => ({ ...p, norm: normalizeProjectPath(p.path) }))
    .filter((p) => !needle || p.norm.includes(needle))
    .sort(byRecent)
    .slice(0, PF_MAX);
  if (pfIdx >= pfOptions.length) pfIdx = pfOptions.length - 1;
  list.innerHTML = pfOptions.length
    ? pfOptions
        .map((p, i) => {
          const cut = Math.max(p.path.lastIndexOf('/'), p.path.lastIndexOf('\\')) + 1;
          const at = needle ? p.norm.indexOf(needle) : -1;
          const range = at >= 0 ? [at, at + needle.length] : null;
          const isSel = p.norm === selected;
          return `<li id="pf-opt-${i}" role="option" class="pf-opt${i === pfIdx ? ' hl' : ''}" aria-selected="${isSel ? 'true' : 'false'}" data-path="${escapeHtml(p.path)}" title="${escapeHtml(p.path)}">
            <span class="pf-name">${markRange(p.path, cut, p.path.length, range)}</span>
            <span class="pf-dir"><bdi>${markRange(p.path, 0, cut, range)}</bdi></span>
            <span class="pf-age">${p.modifiedAt ? shortAge(p.modifiedAt) : ''}</span>
          </li>`;
        })
        .join('')
    : `<li class="pf-empty">${
        partial ? `No project path contains “${escapeHtml(text.trim())}”` : 'No projects yet'
      }</li>`;
  if (pfIdx >= 0) input.setAttribute('aria-activedescendant', `pf-opt-${pfIdx}`);
  else input.removeAttribute('aria-activedescendant');
  list.querySelector('.pf-opt.hl')?.scrollIntoView({ block: 'nearest' });
}

function shortAge(iso) {
  const min = Math.max(0, (Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 60) return `${Math.floor(min)}m`;
  if (min < 1440) return `${Math.floor(min / 60)}h`;
  if (min < 60 * 24 * 60) return `${Math.floor(min / 1440)}d`;
  return `${Math.floor(min / (1440 * 30))}mo`;
}

// The slice [from, to) of text, with the part inside range marked.
function markRange(text, from, to, range) {
  if (!range || range[1] <= from || range[0] >= to) return escapeHtml(text.slice(from, to));
  const a = Math.max(from, range[0]);
  const b = Math.min(to, range[1]);
  return `${escapeHtml(text.slice(from, a))}<mark>${escapeHtml(text.slice(a, b))}</mark>${escapeHtml(text.slice(b, to))}`;
}

function pickProject(path) {
  filterByProject(path);
  closeFilterMenu();
  document.getElementById('filter-menu-btn')?.focus();
}

document.getElementById('project-filter-options')?.addEventListener('click', (e) => {
  const opt = e.target.closest('.pf-opt');
  if (opt) pickProject(opt.dataset.path);
});

function closeFilterMenu() {
  const menu = document.getElementById('filter-menu');
  if (!menu?.classList.contains('open')) return false;
  menu.classList.remove('open');
  document.getElementById('filter-menu-btn')?.setAttribute('aria-expanded', 'false');
  document.removeEventListener('keydown', filterMenuKeydown, true);
  return true;
}

// One row per filter: whether it differs from the default, and two label forms — terse tokens for the header strip (which has ~15 characters
// before the sidebar's width ellipsises it) and long form for its tooltip.
const FILTERS = [
  {
    active: () => filterProject !== FILTER_DEFAULTS.project,
    short: () => {
      if (filterProject === '__recent__') return 'recent';
      if (!filterProject) return 'all proj';
      const name = pathBasename(filterProject);
      return isExactProjectFilter(filterProject) ? name : `*${name}*`;
    },
    long: () => {
      if (filterProject === '__recent__') return 'projects active in the last 24h';
      if (!filterProject) return 'all projects';
      return isExactProjectFilter(filterProject)
        ? `project ${filterProject}`
        : `project path contains "${filterProject}"`;
    },
  },
  {
    active: () => sessionFilter !== FILTER_DEFAULTS.session,
    short: () => 'inactive',
    long: () => 'including inactive sessions',
  },
];

// Keeps the header (summary + funnel tint) and the popover's controls in sync with state.
// Safe to call on every filter change — it only touches classes, values, and text.
function renderFilterState() {
  const short = [];
  const long = [];
  for (const f of FILTERS) {
    if (!f.active()) continue;
    short.push(f.short());
    long.push(f.long());
  }
  const input = document.getElementById('project-filter');
  if (input) {
    const value = projectFilterText();
    if (input.value !== value) input.value = value;
  }
  const recent = document.getElementById('project-recent-btn');
  recent?.setAttribute('aria-pressed', String(filterProject === '__recent__'));
  for (const b of document.querySelectorAll('[data-session-filter]')) {
    b.setAttribute('aria-checked', String(b.dataset.sessionFilter === sessionFilter));
  }
  if (document.getElementById('filter-menu')?.classList.contains('open')) renderProjectOptions();

  const summary = document.getElementById('filter-summary');
  if (summary) {
    summary.textContent = short.join(' · ');
    summary.title = long.length ? `Active filters: ${long.join(', ')}` : '';
  }
  document.getElementById('filter-menu-btn')?.classList.toggle('has-filters', short.length > 0);
}

// With the sidebar cursor on a group or project header, zen shows that group or project instead
// of the open session. Session zen nests inside group or project zen: leaving it shows the scope,
// and the key on the scope's own header leaves the scope. `all` leaves every level at once.
function toggleZenMode({ all = false } = {}) {
  if (!all && sidebarHidden()) return revealZen();
  if (zenMode) return applyZen(false, all ? null : zenGroup, all ? null : zenProject);
  const el = focusZone === 'sidebar' && sessionsList.querySelector('.kb-selected');
  const sel = el && sgDragPayload(el);
  if (zenGroup || zenProject) {
    const onScopeHeader =
      (sel?.kind === 'group' && sel.ref === zenGroup) || (sel?.kind === 'project' && sel.ref === zenProject);
    return all || onScopeHeader ? applyZen(false, null, null) : applyZen(true, zenGroup, zenProject);
  }
  const group = sel?.kind === 'group' ? sgGroupById(sel.ref)?.id || null : null;
  const project = sel?.kind === 'project' ? sel.ref : null;
  applyZen(!group && !project, group, project);
}

// Leaving zen in a hidden sidebar would open the full list, so there the key only shows zen.
function revealZen() {
  if (!zenMode && !zenGroup && !zenProject) applyZen(true, null, null);
  leaveTerminalPane();
}

function applyZen(mode, group, project) {
  const scopeBefore = `${zenGroup}|${zenProject}`;
  const enteringSessionZen = mode && !zenMode;
  zenMode = mode;
  setZenScope(group, project);
  store.setItem(ZEN_KEY, String(zenMode));
  renderZenState();
  if (zenMode) closeFilterMenu();
  renderSessions();
  // The open session or the scope's sessions may be outside the current server page/filter,
  // and leaving a scope needs the filtered page back. The query reads the scope, not zenMode.
  if (enteringSessionZen || `${zenGroup}|${zenProject}` !== scopeBefore) fetchSessions(false);
}

function setZenScope(group, project) {
  zenGroup = group;
  zenProject = group ? null : project;
  setZenPeek(zenGroup ? sgKey(zenGroup) : zenProject);
  if (zenGroup || zenProject) store.writeJson(ZEN_SCOPE_KEY, { group: zenGroup, project: zenProject });
  else store.removeItem(ZEN_SCOPE_KEY);
}

// A project's zen holds what its block holds in the full list.
function inZenScope(session) {
  const group = sgGroupForSession(session);
  if (zenGroup) return sgSubtreeIds(zenGroup).has(group?.id);
  if (!group) return sessionProjectKey(placementOf(session)) === zenProject;
  return sgHostOf(group, session) === zenProject;
}

// Opening a session the scope hides would leave it off screen, so the scope gives way.
// Not while booting: the restored session may sit outside the restored scope.
function leaveZenScopeFor(sessionId) {
  if ((!zenGroup && !zenProject) || document.body.classList.contains('booting')) return;
  const session = sessions.find((s) => s.id === sessionId);
  if (!session || !inZenScope(session)) applyZen(zenMode, null, null);
}

let terminalOptions = {};
const sentTerminalOptions = {};
const TERMINAL_OPTION_BODY = {
  terminalHost: (v) => ({ conptyDll: v === 'bundled' }),
  terminalShell: (v) => ({ shell: v }),
};

function applyHubSettings(s) {
  document.documentElement.classList.toggle('sidebar-right', s.sidebarSide === 'right');
  sessionsList.classList.toggle('zen-centered', s.zenCentered === true);
  if (s.zenPattern) sessionsList.dataset.zenPattern = s.zenPattern;
  else delete sessionsList.dataset.zenPattern;
  terminalOptions = { terminalHost: s.terminalHost, terminalShell: s.terminalShell };
  syncTerminalOptions();
  const showCardStatus = s.cardStatus !== false;
  const softLimit = s.contextSoftLimit === 'off' ? 0 : Number(s.contextSoftLimit) || DEFAULT_CONTEXT_SOFT_LIMIT;
  const compact = s.contextCompact === true;
  if (showCardStatus !== cardStatus || softLimit !== contextSoftLimit || compact !== contextCompact) {
    cardStatus = showCardStatus;
    contextCompact = compact;
    contextSoftLimit = softLimit;
    renderSessionViews();
  }
}

// The settings can land before /api/config says whether this board has a terminal. The hub saves a
// setting before the board sees it, so a value the server refuses stays selected there; the toast says why.
function syncTerminalOptions() {
  if (!terminalAvailable()) return;
  for (const [key, value] of Object.entries(terminalOptions)) {
    if (!value || value === sentTerminalOptions[key]) continue;
    sentTerminalOptions[key] = value;
    terminalFetch('/api/terminal/options', 'POST', TERMINAL_OPTION_BODY[key](value))
      .then(async (res) => {
        if (res.ok) return;
        const body = await res.json().catch(() => ({}));
        showToast(`Terminal setting not changed: ${body.error || res.status}`, 'error');
      })
      .catch(() => {
        if (sentTerminalOptions[key] === value) delete sentTerminalOptions[key];
      });
  }
}

function renderZenState() {
  const btn = document.getElementById('zen-mode-btn');
  if (!btn) return;
  const on = zenMode || !!zenGroup || !!zenProject;
  btn.classList.toggle('active', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.title = on ? 'Zen mode on — show all sessions (Ctrl+Shift+Z)' : 'Zen mode: current session only (Ctrl+Shift+Z)';
}

function filterBySessions(value) {
  if (value === sessionFilter) return;
  setSessionFilter(value);
  resetSessionPage();
  renderFilterState();
  updateUrl();
  // Instant feedback from cached data, then refetch — the cached list was fetched
  // with the previous filter's server params (e.g. filter=active), so "All Sessions"
  // needs a server round-trip to actually include inactive sessions.
  renderSessions();
  renderActivityChip();
  fetchSessions(false);
}

function setSessionFilter(value) {
  sessionFilter = value;
  if (value !== 'active') activityFilter.clear();
}

function projectFilterText() {
  return filterProject && filterProject !== '__recent__' ? filterProject : '';
}

let filterMatcher = { query: null, match: null };
function matchesProjectFilter(project, repo) {
  if (!filterProject) return true;
  if (filterProject === '__recent__') return recentProjects.has(project);
  if (filterMatcher.query !== filterProject) {
    filterMatcher = { query: filterProject, match: projectMatcher(filterProject) };
  }
  return filterMatcher.match(project, repo);
}

//#endregion

//#region EVENT_DELEGATION
// Selecting text inside a dialog and releasing past its edge puts the mouseup on the
// backdrop, so the synthesized click targets the overlay and the `onclick="close…()"`
// on every .modal-overlay would dismiss it. Only a press that *started* on the
// backdrop counts as a dismissal.
let _overlayPressTarget = null;
document.addEventListener(
  'mousedown',
  (e) => {
    // Only an overlay is ever compared below, so don't hold a reference to any other node —
    // that would keep the last-pressed element (and a detached subtree, after a re-render)
    // alive until the next mousedown anywhere.
    _overlayPressTarget = e.target.classList?.contains('modal-overlay') ? e.target : null;
  },
  true,
);
document.addEventListener(
  'click',
  (e) => {
    if (!e.target.classList?.contains('modal-overlay')) return;
    if (_overlayPressTarget === e.target) return;
    e.stopPropagation();
  },
  true,
);

document.addEventListener('click', (e) => {
  const pathToggle = e.target.closest('[data-group-action="toggle-path"]');
  if (pathToggle) {
    e.stopPropagation();
    const header = pathToggle.closest('.project-group-header');
    let el = header?.nextElementSibling;
    while (el && !el.classList.contains('project-group-breadcrumb')) el = el.nextElementSibling;
    if (el) el.classList.toggle('expanded');
    return;
  }

  const breadcrumb = e.target.closest('.project-group-breadcrumb');
  if (breadcrumb) {
    e.stopPropagation();
    const path = breadcrumb.dataset.fullPath;
    if (path) copyText(path, 'project path');
    return;
  }

  const newBtn = e.target.closest('.project-new-btn');
  if (newBtn) {
    e.stopPropagation();
    openNewSession(newBtn.dataset.projectPath);
    return;
  }

  if (e.target.closest('.pinned-ungroup-btn')) {
    e.stopPropagation();
    store.setItem(GROUP_PINNED_KEY, 'false');
    renderSessions();
    return;
  }

  if (e.target.closest('.pinned-regroup-banner')) {
    store.setItem(GROUP_PINNED_KEY, 'true');
    renderSessions();
    return;
  }

  if (e.target.closest('.sg-section-add, .sg-new-row')) {
    e.stopPropagation();
    sgNewGroup();
    return;
  }

  const sgHeader = e.target.closest('.session-group-header');
  if (sgHeader) {
    if (e.target.closest('.sg-name-input')) return;
    e.stopPropagation();
    const groupId = sgHeader.dataset.groupId;
    const group = sgGroupById(groupId);
    if (!group) return;
    if (e.target.closest('.sg-keep')) {
      sgKeep(group);
      persistSessionGroups();
      renderSessions();
      return;
    }
    if (e.target.closest('.sg-rename')) {
      sgBeginRename(groupId);
      return;
    }
    if (e.target.closest('.sg-sub')) {
      sgNewGroup(groupId);
      return;
    }
    const more = e.target.closest('.sg-more');
    if (more) {
      const rect = more.getBoundingClientRect();
      sgOpenMenu(rect.left, rect.bottom + 2, 'group', groupId);
      return;
    }
    if (e.target.closest('.sg-new')) {
      openNewSession(sgDefaultFolder(group), false, group.id);
      return;
    }
  }

  const header = e.target.closest(COLLAPSIBLE_HEADER_SELECTOR);
  if (header) {
    setGroupCollapsed(header, !collapsedProjectGroups.has(header.dataset.groupPath));
  }
});

// Used in HTML; also called by the hub project shim, so no biome suppression is needed.
function filterByProject(project) {
  clearTimeout(projectFilterTimer);
  filterProject = project || null;
  resetSessionPage();
  renderFilterState();
  fetchSessions(false);
  showNoSession();
}

// The sidebar narrows on every key from the rows it has; the server round trip for rows past
// the limit waits for a pause in typing.
const PROJECT_FILTER_DEBOUNCE_MS = 250;
let projectFilterTimer = null;
// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function typeProjectFilter(value) {
  filterProject = value.trim() ? value : null;
  pfIdx = -1;
  updateUrl();
  renderSessions();
  clearTimeout(projectFilterTimer);
  projectFilterTimer = setTimeout(() => filterByProject(filterProject), PROJECT_FILTER_DEBOUNCE_MS);
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function toggleRecentProjects() {
  filterByProject(filterProject === '__recent__' ? null : '__recent__');
}

let projectsCache = null;

async function loadProjects() {
  if (!projectsCacheDirty && projectsCache) return projectsCache;
  const projects =
    (await getJson('/api/projects')) ??
    [...new Set(sessions.map((s) => s.project).filter(Boolean))].sort().map((p) => ({ path: p, modifiedAt: null }));
  projectsCache = projects;
  projectsCacheDirty = false;
  return projects;
}

async function refreshProjectList() {
  if (!projectsCacheDirty && projectsCache) {
    renderFilterState();
    return;
  }

  const projects = await loadProjects();
  const cutoff = Date.now() - RECENT_PROJECT_HOURS * 60 * 60 * 1000;
  const prevRecent = recentProjects;
  recentProjects = new Set(
    projects
      .filter((p) => p.modifiedAt && new Date(p.modifiedAt).getTime() > cutoff)
      .flatMap((p) => [p.path, ...(p.worktrees || [])]),
  );

  renderFilterState();

  // recentProjects was empty before — sidebar rendered with __recent__ filter
  // dropping every session. Re-render now that we know which projects qualify.
  if (filterProject === '__recent__' && prevRecent.size === 0 && recentProjects.size > 0) {
    renderSessions();
  }
}

function updateThemeColor(isLight) {
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    m.setAttribute('content', isLight ? '#e8e6e3' : '#101114');
  });
}

//#endregion

//#region THEME
function applyTheme(light) {
  document.body.classList.toggle('light', light);
  document.body.classList.toggle('dark-forced', !light);
  document.getElementById('theme-icon-dark').style.display = light ? 'none' : 'block';
  document.getElementById('theme-icon-light').style.display = light ? 'block' : 'none';
  updateThemeColor(light);
  const dark$ = document.getElementById('hljs-theme-dark');
  const light$ = document.getElementById('hljs-theme-light');
  if (dark$) dark$.disabled = light;
  if (light$) light$.disabled = !light;
}

function toggleTheme() {
  const light = !isLightTheme();
  store.setItem(THEME_KEY, light ? 'light' : 'dark');
  applyTheme(light);
}

function loadTheme() {
  const saved = store.getItem(THEME_KEY);
  const system = window.matchMedia('(prefers-color-scheme: light)');
  applyTheme(saved ? saved === 'light' : system.matches);
  // The prefers-color-scheme CSS only covers the first paint; the class decides after that, so it
  // follows the system until the user picks a theme.
  system.addEventListener('change', (e) => {
    if (!store.getItem(THEME_KEY)) applyTheme(e.matches);
  });
  buildThemeMenu();
  const colorTheme = store.getItem(COLOR_THEME_KEY);
  if (colorTheme) document.body.dataset.colorTheme = colorTheme;
  syncColorThemeSelect(colorTheme || 'ember');
}

const COLOR_THEMES = [
  ['ember', 'Ember'],
  ['gruvbox', 'Gruvbox'],
  ['catppuccin', 'Catppuccin'],
  ['tokyo-night', 'Tokyo Night'],
  ['solarized', 'Solarized'],
  ['dracula', 'Dracula'],
  ['nord', 'Nord'],
  ['rose-pine', 'Rosé Pine'],
  ['everforest', 'Everforest'],
  ['kanagawa', 'Kanagawa'],
  ['one-dark', 'One Dark'],
  ['night-owl', 'Night Owl'],
  ['monokai', 'Monokai Pro'],
  ['github', 'GitHub'],
  ['ayu', 'Ayu'],
  ['vitesse', 'Vitesse'],
  ['synthwave', "Synthwave '84"],
];

function buildThemeMenu(themes = COLOR_THEMES) {
  const menu = document.getElementById('themeMenu');
  menu.innerHTML = themes
    .map(
      ([id, label]) =>
        `<button type="button" class="theme-menu-item theme-swatch-${id}" data-theme-id="${id}"
         onclick="event.stopPropagation(); setColorTheme('${id}'); closeThemeMenu()">
         <span class="theme-swatch theme-swatch-${id}"><i class="sw-bg"></i><i class="sw-accent"></i><i class="sw-ink"></i></span>${escapeHtml(label)}
       </button>`,
    )
    .join('');
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function toggleThemeMenu(e) {
  e.stopPropagation();
  if (closeThemeMenu()) return;
  const menu = document.getElementById('themeMenu');
  menu.classList.add('open');
  document.addEventListener('click', closeThemeMenu, { once: true });
  document.addEventListener('keydown', themeMenuKeydown, true);
  (menu.querySelector('.on') || menu.firstElementChild)?.focus();
}

function closeThemeMenu() {
  const menu = document.getElementById('themeMenu');
  if (!menu.classList.contains('open')) return false;
  menu.classList.remove('open');
  document.removeEventListener('keydown', themeMenuKeydown, true);
  return true;
}

function themeMenuKeydown(e) {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  menuKeydown(e, [...document.querySelectorAll('.theme-menu-item')], () => {
    closeThemeMenu();
    document.getElementById('themePickerBtn').focus();
  });
}

function syncColorThemeSelect(id) {
  document.querySelectorAll('.theme-menu-item').forEach((el) => {
    el.classList.toggle('on', el.dataset.themeId === (id || 'ember'));
  });
}

// 'ember' (the :root default) has no override block — selecting it clears the attribute.
function setColorTheme(id) {
  if (!id || id === 'ember') {
    delete document.body.dataset.colorTheme;
    store.removeItem(COLOR_THEME_KEY);
  } else {
    document.body.dataset.colorTheme = id;
    store.setItem(COLOR_THEME_KEY, id);
  }
  syncColorThemeSelect(id);
}

//#endregion

//#region SIDEBAR_LAYOUT
const sidebarHidden = () => !!document.querySelector('.sidebar.collapsed:not(.peek)');

function toggleSidebar() {
  const sidebar = document.querySelector('.sidebar');
  sidebar.classList.remove('peek');
  const collapsed = sidebar.classList.toggle('collapsed');
  store.setItem(SIDEBAR_COLLAPSED_KEY, collapsed);
  if (collapsed) {
    sidebar.style.width = '';
    if (focusZone === 'sidebar') setFocusZone('board');
  } else {
    const w = getComputedStyle(sidebar).getPropertyValue('--sidebar-width');
    if (w) sidebar.style.width = w;
    if (cardToShow) showSessionCard(cardToShow);
  }
}

const SIDEBAR_PEEK_OPEN_MS = 150;
const SIDEBAR_PEEK_CLOSE_MS = 300;
let sidebarPeekTimer = null;
let sidebarPeekHeld = false; // opened by the keyboard, so it stays until the focus leaves

// The collapsed sidebar opens over the board while the mouse or the keyboard focus is on it.
// Only toggleSidebar changes the saved state.
function openSidebarPeek() {
  clearTimeout(sidebarPeekTimer);
  if (!sidebarHidden()) return;
  document.querySelector('.sidebar').classList.add('peek');
  if (cardToShow) showSessionCard(cardToShow);
}

function holdSidebarPeek() {
  openSidebarPeek();
  sidebarPeekHeld = true;
}

function closeSidebarPeek() {
  clearTimeout(sidebarPeekTimer);
  const sidebar = document.querySelector('.sidebar');
  if (!sidebar.classList.contains('peek')) return;
  // Losing the focus or the pointer calls this again.
  if (sidebar.matches(':hover') || (sidebarPeekHeld && focusZone === 'sidebar')) return;
  const active = document.activeElement;
  const inUse =
    sgDrag ||
    document.querySelector('.sg-menu, .sidebar-resize-handle.dragging') ||
    (sidebar.contains(active) && active.matches('input:not([type=checkbox]), textarea'));
  if (inUse) {
    sidebarPeekTimer = setTimeout(closeSidebarPeek, SIDEBAR_PEEK_CLOSE_MS);
    return;
  }
  sidebar.classList.remove('peek');
  sidebarPeekHeld = false;
  sidebar.style.width = '';
  if (focusZone === 'sidebar') setFocusZone('board');
}

// Drops the keyboard cursor without a jump into the board.
function dropSidebarZone() {
  clearKbSelection();
  focusZone = 'board';
  closeSidebarPeek();
}

function initSidebarPeek() {
  const sidebar = document.querySelector('.sidebar');
  sidebar.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    clearTimeout(sidebarPeekTimer);
    // The strip's buttons move when the sidebar opens, so a mouse on or between them must not open it.
    if (!sidebarHidden() || e.buttons || e.target.closest('.sidebar-header')) return;
    sidebarPeekTimer = setTimeout(openSidebarPeek, SIDEBAR_PEEK_OPEN_MS);
  });
  sidebar.addEventListener('pointerleave', () => {
    clearTimeout(sidebarPeekTimer);
    sidebarPeekTimer = setTimeout(closeSidebarPeek, SIDEBAR_PEEK_CLOSE_MS);
  });
  const leave = () => {
    if (focusZone === 'sidebar' && sidebar.classList.contains('peek')) dropSidebarZone();
  };
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.sidebar, .sg-menu, .modal-overlay')) leave();
  });
  // A click in a page tab reaches only the page's own document.
  window.addEventListener('blur', () => {
    if (document.activeElement?.matches('iframe')) leave();
  });
}

function loadSidebarState() {
  const sidebar = document.querySelector('.sidebar');
  if (store.getItem(SIDEBAR_COLLAPSED_KEY) === 'true') {
    sidebar.classList.add('collapsed');
  }
  const w = store.getItem(SIDEBAR_WIDTH_KEY);
  if (w) {
    sidebar.style.setProperty('--sidebar-width', w);
  }
}

function setTopBarHidden(hidden) {
  if (sessionView.classList.contains('top-bar-hidden') === hidden) return;
  sessionView.classList.toggle('top-bar-hidden', hidden);
  if (!shellDrawerEl().hidden) placeShellDrawer(shellDrawer.frame.session);
}

async function toggleTopBar() {
  const hidden = !sessionView.classList.contains('top-bar-hidden');
  if (await saveDirSetting('/api/config/top-bar', { hidden }, 'Top bar')) setTopBarHidden(hidden);
}

function setTerminalTab(on) {
  if (sessionView.classList.contains('terminal-tab') === on) return;
  // Quake style shows the side of a split that was selected.
  const sids = [...paneLayouts.keys()];
  if (!on) sids.filter((sid) => wantsTerminalFor(sid) && activeTabId(sid) !== 'terminal').forEach(leaveTerminalSplit);
  sessionView.classList.toggle('terminal-tab', on);
  if (on) sids.forEach(showTerminalSplit);
  syncTerminal();
}

async function toggleTerminalTab() {
  const value = !sessionView.classList.contains('terminal-tab');
  const body = { value: value ? 'tab' : 'quake' };
  if (await saveDirSetting('/api/config/terminal-tab', body, 'Terminal style')) setTerminalTab(value);
}

// Returns true when the server saved it, else shows a toast.
async function saveDirSetting(path, body, label) {
  let error;
  try {
    const res = await api(path, { method: 'POST', body });
    if (res.ok) return true;
    error = (await res.json().catch(() => null))?.error || `HTTP ${res.status}`;
  } catch (e) {
    error = e.message;
  }
  showToast(`${label} not changed (${error})`, 'error');
  return false;
}

// Shared drag-session lifecycle for every resize grip (sidebar, panels, modal) and the agent view pan:
// the `.dragging` class, text-selection suppression, and document-level
// listener add/remove live here once. Callers keep only their geometry.
// onStart may return false to veto the drag.
function _initDragResize(handle, { onStart, onMove, onEnd }) {
  let startX, startY;

  handle.addEventListener('mousedown', (e) => {
    if (onStart && onStart(e) === false) return;
    startX = e.clientX;
    startY = e.clientY;
    handle.classList.add('dragging');
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    e.preventDefault();
  });

  function move(e) {
    onMove(e.clientX - startX, e.clientY - startY);
  }

  function up() {
    handle.classList.remove('dragging');
    document.body.style.userSelect = '';
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    onEnd?.();
  }
}

function initSidebarResize() {
  const sidebar = document.querySelector('.sidebar');
  const handle = document.getElementById('sidebar-resize');
  let startWidth, sign;

  _initDragResize(handle, {
    onStart() {
      if (sidebar.classList.contains('collapsed') && !sidebar.classList.contains('peek')) return false;
      startWidth = sidebar.offsetWidth;
      sign = growSign(handle, sidebar);
    },
    onMove(dx) {
      const w = Math.min(600, Math.max(200, startWidth + sign * dx));
      sidebar.style.setProperty('--sidebar-width', `${w}px`);
      sidebar.style.width = `${w}px`;
    },
    onEnd() {
      store.setItem(SIDEBAR_WIDTH_KEY, sidebar.style.getPropertyValue('--sidebar-width'));
    },
  });
}

function initPanelResize(panelId, handleId, cssVar, min = 200) {
  initResize(document.getElementById(panelId), document.getElementById(handleId), cssVar, panelWidthKey(panelId), min);
}

// The sidebar side setting moves grips between edges, so the drag direction comes from where the grip is.
function growSign(handle, el) {
  const h = handle.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  return h.left + h.width / 2 > r.left + r.width / 2 ? 1 : -1;
}

function initResize(panel, handle, cssVar, key, min) {
  let startWidth, sign;
  _initDragResize(handle, {
    onStart() {
      startWidth = panel.offsetWidth;
      sign = growSign(handle, panel);
      panel.classList.add('resizing');
    },
    onMove(dx) {
      panel.style.setProperty(cssVar, `${Math.max(min, startWidth + sign * dx)}px`);
    },
    onEnd() {
      panel.classList.remove('resizing');
      store.setItem(key, panel.style.getPropertyValue(cssVar));
    },
  });
}

function loadPanelWidths() {
  [
    ['detail-panel', '--detail-panel-width'],
    ['message-panel', '--message-panel-width'],
    ['inbox-rail', '--ib-rail'],
    ['inbox-list', '--ib-list'],
  ].forEach(([id, cssVar]) => {
    const w = store.getItem(panelWidthKey(id));
    if (w) document.getElementById(id).style.setProperty(cssVar, w);
  });
}

//#endregion

//#region SESSION_INFO
async function showSessionInfoModal(sessionId) {
  const session = sessions.find((s) => s.id === sessionId);
  if (!session) return;

  // Open modal immediately with session metadata (cwd / path / branch are
  // already in-memory). Plan / team / tasks are fetched in the background
  // and re-rendered when they arrive, so the modal doesn't block on network.
  _planSessionId = sessionId;
  const cachedTasks = currentSessionId === sessionId ? currentTasks : [];
  showInfoModal(session, null, cachedTasks, null, null);
  artifactsSection.load(sessionId);

  const rerender = (teamConfig, tasks, planContent, parentInfo) => {
    if (_planSessionId !== sessionId) return; // user opened a different modal
    const modal = document.getElementById('team-modal');
    if (!modal?.classList.contains('visible')) return; // user closed modal — don't reopen
    showInfoModal(session, teamConfig, tasks, planContent, parentInfo);
  };

  const teamPromise = session.isTeam
    ? getJson(apiPath`/api/teams/${session.teamName || sessionId}`)
    : Promise.resolve(null);

  const planPromise = getJson(apiPath`/api/sessions/${sessionId}/plan`).then((data) => {
    if (data?.content) _pendingPlanPath = data.path || null;
    return data?.content || null;
  });

  const tasksPromise =
    cachedTasks.length > 0 ? Promise.resolve(cachedTasks) : getJson(apiPath`/api/sessions/${sessionId}`, []);

  const parentPromise = getJson(apiPath`/api/sessions/${sessionId}/parent`);

  const [teamConfig, planContent, tasks, parentInfo] = await Promise.all([
    teamPromise,
    planPromise,
    tasksPromise,
    parentPromise,
  ]);
  rerender(teamConfig, tasks, planContent, parentInfo);
}

let _infoModalSessionId = null;
let _pendingPlanContent = null;
let _pendingPlanPath = null;

function setPinBtnState(btn, on, onTitle, offTitle) {
  btn.style.display = '';
  btn.classList.toggle('active', on);
  btn.title = on ? onTitle : offTitle;
  btn.querySelector('svg')?.setAttribute('fill', on ? 'currentColor' : 'none');
}

function updatePinBtnsState() {
  const pinBtn = document.getElementById('session-info-pin-btn');
  const stickyBtn = document.getElementById('session-info-sticky-btn');
  if (!pinBtn || !stickyBtn || !_infoModalSessionId) return;
  const state = getSessionPinState(_infoModalSessionId);
  setPinBtnState(pinBtn, state === 'pinned', 'Unpin session', 'Pin session');
  setPinBtnState(stickyBtn, state === 'sticky', 'Remove sticky pin', 'Sticky pin — always show in the list');
}

// Purely cosmetic: the tmp root is identical for every session and the encoded
// project segment is already shown in the Path row, so only the last two segments
// carry information. The full path stays in the tooltip and the copy button.
function abbreviateScratchpadDir(dir) {
  const sep = dir.includes('\\') ? '\\' : '/';
  return dir.split(/[/\\]/).slice(-2).join(sep);
}

function renderScratchpadRow(session) {
  const dir = session?.scratchpadDir;
  if (!dir) return '';
  return `<div class="zen-scratchpad panel-section-header${scratchpadFolded ? ' collapsed' : ''}" data-scratch-session="${escapeHtml(session.id)}" title="${escapeHtml(dir)}">
    ${groupChevronSvg(12)}
    <span>Scratchpad</span>
    <span class="row-actions">
      <button onclick="copyWithFeedback('${escAttrJs(dir)}', this)" title="Copy">${ICON_COPY}</button>
      <button data-folder="${escapeHtml(dir)}" onclick="openFolderInEditor(this.dataset.folder)" title="Open in editor">${ICON_OPEN_EXTERNAL}</button>
    </span>
  </div>
  ${renderScratchFilesSlot(session.id, scratchpadFolded ? '' : scratchFilesInnerHtml(session.id))}`;
}

function showInfoModal(session, teamConfig, tasks, planContent, parentInfo) {
  const modal = document.getElementById('team-modal');
  const titleEl = document.getElementById('team-modal-title');
  const bodyEl = document.getElementById('team-modal-body');

  const titleText = teamConfig
    ? `Team: ${teamConfig.team_name || teamConfig.name || 'Unknown'}`
    : session.name || session.slug || session.id;
  titleEl.innerHTML =
    escapeHtml(titleText) +
    (session.modifiedAt
      ? `<div style="font-size: 12px; font-weight: 400; color: var(--text-tertiary); margin-top: 2px;">${formatDate(session.modifiedAt)} (${new Date(session.modifiedAt).toLocaleString()})</div>`
      : '');

  let html = '';

  // Session & project details as compact key-value rows
  // Each row: [label, value, { openPath?, abbrev?, copy? }] — `value` is authoritative
  // (tooltip + copy); `abbrev` only replaces the rendered text, `copy` the copied text.
  const infoRows = [];
  infoRows.push(['Session', session.id, { openClaudeDir: true, openFile: session.jsonlPath }]);
  if (session.peerName) {
    infoRows.push(['Peer name', session.peerName, { copy: sendMessageAddress(session.peerName) }]);
  }
  if (parentInfo?.parentSessionId) {
    infoRows.push([
      parentInfo.relation === 'compact' ? 'Continued from' : 'Forked from',
      parentInfo.parentSessionId,
      { openClaudeDir: true, openFile: parentInfo.parentJsonlPath, openSession: parentInfo.parentSessionId },
    ]);
  }
  if (session.slug && session.hasPlan) {
    infoRows.push(['Slug', session.slug, { openClaudeDir: true, openFile: session.planPath }]);
  }
  if (session.tasksDir) {
    infoRows.push(['Tasks Dir', session.tasksDir, { openPath: session.tasksDir }]);
  }
  if (session.scratchpadDir) {
    infoRows.push([
      'Scratchpad',
      session.scratchpadDir,
      { openPath: session.scratchpadDir, abbrev: abbreviateScratchpadDir(session.scratchpadDir) },
    ]);
  }
  if (session.sharedTaskList) {
    infoRows.push(['Shared Tasks', session.sharedTaskList]);
  }
  if (teamConfig?.configPath) {
    const configDir = teamConfig.configPath.replace(/[/\\][^/\\]+$/, '');
    infoRows.push(['Team Config', teamConfig.configPath, { openPath: configDir, openFile: teamConfig.configPath }]);
  }
  const projectRows = [];
  if (session.project) {
    projectRows.push(['Project', session.project, { openPath: session.project }]);
    if (session.cwd) {
      projectRows.push(['Working directory', session.cwd, { openPath: session.cwd }]);
    }
    if (session.gitBranch) {
      projectRows.push(['Branch', session.gitBranch]);
    }
    if (session.description) {
      projectRows.push(['Description', session.description]);
    }
  }
  const clickableStyle =
    'font-family: var(--mono); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; color: var(--accent-text); text-decoration: underline; text-decoration-style: dotted; text-underline-offset: 3px;';
  const plainStyle =
    'font-family: var(--mono); font-size: 12px; color: var(--text-primary); user-select: all; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;';
  html += `<div class="team-modal-meta info-grid">`;
  const renderRow = ([label, value, opts]) => {
    html += `<span style="font-weight: 500; color: var(--text-secondary); font-size: 12px; white-space: nowrap;">${label}</span>`;
    if (opts?.openSession) {
      html += `<span onclick="openSessionFromInfo('${escAttrJs(opts.openSession)}')" style="${clickableStyle}" title="Open session in app">${escapeHtml(value)}</span>`;
    } else {
      html += `<span style="${plainStyle}" title="${escapeHtml(value)}">${escapeHtml(opts?.abbrev || value)}</span>`;
    }
    const copyBtn = `<button onclick="copyWithFeedback('${escAttrJs(opts?.copy || value)}', this)" title="Copy">${ICON_COPY}</button>`;
    let openBtn = '';
    if (opts?.openClaudeDir || opts?.openPath) {
      const folder = opts.openClaudeDir ? '' : escapeHtml(opts.openPath);
      const file = opts.openFile ? escapeHtml(opts.openFile) : '';
      openBtn = `<button data-folder="${folder}" data-file="${file}" data-claude-dir="${opts.openClaudeDir ? '1' : ''}" onclick="openFolderInEditor(this.dataset.claudeDir ? undefined : this.dataset.folder, this.dataset.file || undefined)" title="Open in editor">${ICON_OPEN_EXTERNAL}</button>`;
    }
    html += `<span class="row-actions">${copyBtn}${openBtn}</span>`;
  };
  infoRows.forEach(renderRow);
  if (projectRows.length) {
    html += `<div class="stat-divider"></div>`;
    projectRows.forEach(renderRow);
  }
  html += `</div>`;

  const contextHtml = renderContextDetail(session);
  if (contextHtml) {
    html += `<hr style="border: none; border-top: 1px solid var(--border); margin: 12px 0;">`;
    html += contextHtml;
  }

  if (planContent) {
    _pendingPlanContent = planContent;
    const titleMatch = planContent.match(/^#\s+(.+)$/m);
    const planTitle = titleMatch ? titleMatch[1].trim() : null;
    html += `<div class="plan-card" data-plan-card="1" onclick="openPlanModal()">
          <span class="plan-card-icon">📋</span>
          <div class="plan-card-text">
            <div class="plan-card-label">Plan</div>
            ${planTitle ? `<div class="plan-card-title">${escapeHtml(planTitle)}</div>` : ''}
          </div>
          <svg viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2" class="plan-card-chevron"><path d="M9 18l6-6-6-6"/></svg>
        </div>`;
  }

  html += renderLinkedDocsHtml(session.id);
  html += renderArtifactsHtml(session.id);

  // Team info section
  if (teamConfig) {
    const ownerCounts = {};
    const memberDescriptions = {};
    tasks.forEach((t) => {
      if (isInternalTask(t) && t.subject) {
        memberDescriptions[t.subject] = t.description;
      } else if (t.owner) {
        ownerCounts[t.owner] = (ownerCounts[t.owner] || 0) + 1;
      }
    });

    const members = teamConfig.members || [];
    const description = teamConfig.description || '';
    const lead = members.find((m) => m.agentType === 'team-lead' || m.name === 'team-lead');

    if (description) {
      html += `<div class="team-modal-desc">"${escapeHtml(description)}"</div>`;
    }

    html += `<div style="font-size: 12px; font-weight: 500; color: var(--text-secondary); margin-bottom: 10px;">Members (${members.length})</div>`;

    members.forEach((member) => {
      const taskCount = ownerCounts[member.name] || 0;
      const memberDesc = memberDescriptions[member.name];
      const mc = resolveNamedColor(member.color);
      const borderStyle = mc ? ` style="border-left:3px solid ${mc.color}"` : '';
      const nameStyle = mc ? ` style="color:${mc.color}"` : '';
      html += `
            <div class="team-member-card"${borderStyle}>
              <div class="member-name"${nameStyle}>${escapeHtml(member.name)}</div>
              ${member.model ? `<div class="member-detail">Model: ${escapeHtml(member.model)}</div>` : ''}
              ${memberDesc ? `<div class="member-detail" style="margin-top: 4px; font-style: italic; color: var(--text-secondary);">${escapeHtml(memberDesc.split('\n')[0])}</div>` : ''}
              <div class="member-tasks">Tasks: ${taskCount} assigned</div>
            </div>
          `;
    });

    const metaParts = [];
    if (teamConfig.created_at) {
      metaParts.push(`Created: ${new Date(teamConfig.created_at).toLocaleString()}`);
    }
    if (lead) {
      metaParts.push(`Lead: ${lead.name}`);
    }
    if (teamConfig.working_dir) {
      metaParts.push(`Working dir: ${teamConfig.working_dir}`);
    }
    if (metaParts.length > 0) {
      html += `<div class="team-modal-meta">${metaParts.map((p) => escapeHtml(p)).join('<br>')}</div>`;
    }
  }

  bodyEl.innerHTML = html;
  // Bind to the section, not bodyEl: bodyEl outlives the modal, so listeners on it
  // would stack up once per open and fire the click handler N times.
  bindLinkedDocsHandlers(bodyEl.querySelector('.linked-docs-section'), session.id);
  _infoModalSessionId = session.id;
  updatePinBtnsState();
  updateDismissBtnState();
  const agentsBtn = document.getElementById('session-info-agents-btn');
  if (agentsBtn) agentsBtn.style.display = session.id === currentSessionId && currentAgents.length ? '' : 'none';
  const costBtn = document.getElementById('session-info-cost-btn');
  if (costBtn) costBtn.style.display = hub.can('session.cost') ? '' : 'none';
  const mkBtn = document.getElementById('session-info-marketplace-btn');
  const memBtn = document.getElementById('session-info-memory-btn');
  const proj = session.project;
  if (mkBtn) mkBtn.style.display = proj && hub.can('project.plugins') ? '' : 'none';
  if (memBtn) memBtn.style.display = proj && hub.can('project.memory') ? '' : 'none';
  modal.classList.add('visible');
}

function closeTeamModal() {
  document.getElementById('team-modal').classList.remove('visible');
  _planSessionId = null;
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function openSessionFromInfo(sessionId) {
  closeTeamModal();
  fetchTasks(sessionId);
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
async function toggleDismissSession(sessionId) {
  const dismiss = !dismissedSessionIds.has(sessionId);
  if (dismiss && !(await confirmDismissBlockers(sessionId))) return;
  if (dismiss) dismissSessionFromList(sessionId);
  else setSessionDismissed(sessionId, false);
}

function updateDismissBtnState() {
  const btn = document.getElementById('session-info-dismiss-btn');
  if (!btn || !_infoModalSessionId) return;
  const isDismissed = dismissedSessionIds.has(_infoModalSessionId);
  btn.textContent = isDismissed ? 'Show session' : 'Hide session';
  btn.title = isDismissed ? 'Show in the active list again' : 'Hide from the active list';
}

let _planSessionId = null;

//#endregion

//#region SESSION_PICKER
// Snapshot of what the sidebar is showing, taken once per open: the picker only ever offers
// sessions already on screen, and the recency order cannot change while it is up.
let spSource = [];
let spRows = [];
let spIdx = 0;
let spPeekTimer = null;
let spPeekToken = 0;
let spPeekedId = null;
let spFromTerminal = false;
let spRenderedQuery = null;
// Rows ranked by the caller for the query the picker opened with; the first edit drops them.
let spRanked = null;
// Per-open cache: spSource is frozen while the picker is up, so a fetched log stays valid.
const spPeekCache = new Map();
// 'board' offers the sidebar's sessions plus a short tail of the newest others; 'all' offers
// every session, newest first, paged like the sidebar's All filter. Each open starts on 'board'.
let spScope = 'board';
let spRecent = { rows: [], limit: 0, hasMore: true, loading: false };
let spRowEls = [];
// A query that starts with '>' lists commands in place of sessions. A command runs on the session
// that was current when the picker opened; `when` hides it when that session cannot run it.
// A command's key comes from the shortcut help row whose `opens` or `cmd` is the command's id.
let spCommandMode = false;
let spTarget = null;
const SP_COMMANDS = [
  {
    id: 'session.openInEditor',
    title: 'Open project in editor',
    when: (s) => !!s?.project,
    run: (s) => openFolderInEditor(s.project),
  },
  {
    id: 'session.copyId',
    title: 'Copy session ID',
    when: (s) => !!s,
    run: (s) => copyText(s.id, 'session id', `Copied session id: ${s.id.slice(0, 8)}`),
  },
  {
    id: 'session.cost',
    title: 'Show session cost',
    when: (s) => !!s && hub.can('session.cost'),
    run: (s) => openCost(s.id),
  },
  {
    id: 'project.plugins',
    title: 'Show project plugins',
    when: (s) => !!s?.project && hub.can('project.plugins'),
    run: (s) => openMarketplace(s.id),
  },
  {
    id: 'project.memory',
    title: 'Show project memory',
    when: (s) => !!s?.project && hub.can('project.memory'),
    run: (s) => openMemory(s.id),
  },
  {
    id: 'session.new',
    title: 'New session',
    general: true,
    when: terminalAvailable,
    run: (s) => openNewSession(s?.project ?? null),
  },
  {
    id: 'session.shell',
    title: 'New terminal shell',
    when: (s) => !!s && terminalAvailable() && !!getSessionBaseDir(s.id),
    run: (s) => openShellForSession(s.id),
  },
  {
    id: 'session.fork',
    title: 'Fork session',
    when: (s) => !!s && !!forkableSession(s.id),
    run: (s) => forkSession(s.id),
  },
  {
    id: 'session.forkNamed',
    title: 'Fork session with name…',
    when: (s) => !!s && !!forkableSession(s.id),
    run: (s, opts) => forkSessionWithName(s.id, opts),
  },
  {
    id: 'agents.map',
    title: 'Show agent map',
    when: (s) => !!s && s.id === currentSessionId && currentAgents.length > 0,
    run: (_s, opts) => showAgentViews(opts),
  },
  {
    id: 'sessions.inbox',
    title: 'Open session inbox',
    general: true,
    when: () => true,
    run: (_s, opts) => openInbox(opts),
  },
  {
    id: 'board.deleteCompleted',
    title: 'Delete completed tasks',
    when: (s) => !!s && s.id === paneSessionId() && currentTasks.some((t) => t.status === 'completed'),
    run: () => deleteBoardTasks(true),
  },
  {
    id: 'board.deleteAll',
    title: 'Delete all tasks',
    when: (s) => !!s && s.id === paneSessionId() && currentTasks.length > 0,
    run: () => deleteBoardTasks(false),
  },
  {
    id: 'terminal.manager',
    title: 'Open terminal manager',
    general: true,
    when: terminalAvailable,
    run: openTerminalManager,
  },
  {
    id: 'view.toggleTopBar',
    title: 'Toggle top bar',
    general: true,
    when: () => true,
    run: toggleTopBar,
  },
  {
    id: 'view.toggleTerminalTab',
    title: 'Toggle terminal style (Quake / tab)',
    general: true,
    when: () => true,
    run: toggleTerminalTab,
  },
];
const SP_COMMAND_KEYS = new Map(
  SHORTCUT_TABS.flatMap((t) => t.groups.flatMap((g) => g.rows))
    .filter((r) => r.opens || r.cmd)
    .map((r) => [r.opens || r.cmd, r]),
);
const SP_RECENT_PAGE = 50;
const SP_RECENT_TAIL = 5;

// The first load asks for the board's count plus the tail, so the tail is there even when
// the newest sessions are all on the board.
async function spLoadRecent() {
  const state = spRecent;
  if (state.loading || !state.hasMore) return;
  state.loading = true;
  state.limit = state.limit ? state.limit + SP_RECENT_PAGE : spSource.length + SP_RECENT_TAIL;
  try {
    const res = await api('/api/sessions', { query: { limit: state.limit, pins: 'off' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows = await res.json();
    if (state !== spRecent) return;
    state.rows = rows;
    state.hasMore = res.headers.get('X-Has-More') === 'true';
  } catch (error) {
    console.error('Failed to load recent sessions:', error);
    state.hasMore = false;
  } finally {
    state.loading = false;
  }
  if (!isSessionPickerOpen()) return;
  renderSessionPicker();
  spLoadMoreNearEnd();
}

function spSetScope(scope) {
  spScope = scope;
  for (const el of document.querySelectorAll('#session-picker-scope [data-scope]')) {
    el.setAttribute('aria-checked', String(el.dataset.scope === scope));
  }
  renderSessionPicker();
  spLoadMoreNearEnd();
}

// Also run after each load: a page too short to scroll gives no scroll event.
function spLoadMoreNearEnd() {
  if (!spCommandMode && spScope === 'all')
    loadMoreIfNearEnd(document.getElementById('session-picker-list'), spLoadRecent);
}

const spSearch = sessionSearch(() => {
  if (document.getElementById('session-picker-modal').classList.contains('visible')) renderSessionPicker();
});

function openSessionPicker({ query = '', ranked = null } = {}) {
  spFromTerminal = terminalPaneFocused();
  const input = document.getElementById('session-picker-input');
  input.value = query;
  spRanked = ranked;
  spSource = getFilteredSessions().sort((a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt));
  spTarget = sessions.find((s) => s.id === currentSessionId) ?? null;
  spPeekCache.clear();
  spRenderedQuery = null;
  spRecent = { rows: [], limit: 0, hasMore: true, loading: false };
  document.getElementById('session-picker-modal').classList.add('visible');
  spSetScope('board');
  input.focus();
  spLoadRecent();
}

// refocus: false when a session is being opened, which moves the terminal focus itself.
function closeSessionPicker({ refocus = true } = {}) {
  spSetPeeking(false);
  hideModalOverlay('session-picker-modal');
  if (refocus && spFromTerminal && wantsTerminal()) focusTerminalPane();
}

function isSessionPickerOpen() {
  return document.getElementById('session-picker-modal').classList.contains('visible');
}

function toggleSessionPicker() {
  if (isSessionPickerOpen()) closeSessionPicker();
  else openSessionPicker();
}

function spIsPeeking() {
  return _modalEl('session-picker-modal').classList.contains('peeking');
}

function spSetPeeking(on) {
  clearTimeout(spPeekTimer);
  spPeekToken++;
  spPeekedId = null;
  _modalEl('session-picker-modal').classList.toggle('peeking', on);
  if (on) spSchedulePeek();
  else document.getElementById('session-picker-peek').innerHTML = '';
}

function spSchedulePeek() {
  if (!spIsPeeking() || spRows[spIdx]?.id === spPeekedId) return;
  clearTimeout(spPeekTimer);
  spPeekTimer = setTimeout(spLoadPeek, 120);
}

function spRenderPeek(session, messages, note) {
  const pane = document.getElementById('session-picker-peek');
  const body =
    messages === null
      ? ''
      : messages.length
        ? `<div class="sp-peek-items">${renderMessageList(messages, { readOnly: true })}</div>`
        : '<div class="msg-empty">No messages in this session</div>';
  pane.innerHTML = `<div class="sp-peek-title"><span>${escapeHtml(sessionDisplayName(session))}</span><span>${note}</span></div>${body}`;
  pane.scrollTop = pane.scrollHeight;
}

async function spLoadPeek() {
  const session = spRows[spIdx];
  if (!session) {
    document.getElementById('session-picker-peek').innerHTML = '<div class="msg-empty">No session selected</div>';
    return;
  }
  spPeekedId = session.id;
  let messages = spPeekCache.get(session.id);
  if (!messages) {
    const token = ++spPeekToken;
    spRenderPeek(session, null, 'loading…');
    try {
      messages = (await fetchSessionMessagesPage(session.id))?.messages || [];
    } catch (_) {
      messages = [];
    }
    if (token !== spPeekToken) return;
    spPeekCache.set(session.id, messages);
  }
  spRenderPeek(session, messages, `last ${messages.length} entries`);
}

function spMatch(session, query) {
  return textMatch.matchFields(
    {
      name: { text: sessionDisplayName(session), weight: 3 },
      project: { text: session.project && pathBasename(session.project), weight: 2 },
      branch: { text: session.gitBranch, weight: 1 },
      path: { text: session.project, weight: 0, exact: true },
      id: { text: session.id, weight: 0, exact: true },
    },
    query,
  );
}

// Best match first; the sort is stable, so equal matches stay newest first.
function spFilter(rows, query) {
  if (!query) return rows;
  return rows
    .map((s) => ({ s, m: spMatch(s, query) }))
    .filter((r) => r.m)
    .sort((a, b) => b.m.score - a.m.score)
    .map((r) => r.s);
}

// Spelled out rather than interpolated so the class never comes from a variable.
const SP_STATES = {
  waiting: '<span class="sp-state waiting">',
  live: '<span class="sp-state live">',
  active: '<span class="sp-state active">',
  justFinished: '<span class="sp-state just-finished">',
  recent: '<span class="sp-state recent">',
  idle: '<span class="sp-state idle">',
};

const SP_DOT = '<span class="activity-dot"></span>';
const SP_TERMINAL = `<span class="sp-terminal" title="${TERMINAL_TITLE}">${ICON_TERMINAL}</span>`;

function spState(session) {
  if (isWaitingSession(session)) return 'waiting';
  if (isSessionLive(session)) return 'live';
  if (isActiveSession(session)) return 'active';
  if (isJustFinished(session)) return 'justFinished';
  return session.hasRecentActivity ? 'recent' : 'idle';
}

function spDotHtml(session) {
  return `${SP_STATES[spState(session)]}${runningTerminals.has(session.id) ? SP_TERMINAL : SP_DOT}</span>`;
}

function spReportHtml(session) {
  if (reportedBlocked(session.id)) {
    const r = reportedStatus.get(session.id);
    const label = reportKindLabel(r);
    return `<span class="report-chip sp-report" title="${escapeHtml(r.msg || label)}">${label}</span>`;
  }
  return reportedFinish(session.id) === 'error' ? '<span class="report-chip sp-report report-error">Error</span>' : '';
}

function spPinHtml(session) {
  const state = getSessionPinState(session.id);
  if (state === 'sticky') return `<span class="sp-pin sticky" title="Sticky">${SESSION_STAR_SVG}</span>`;
  if (state === 'pinned') return `<span class="sp-pin pinned" title="Pinned">${SESSION_PIN_SVG}</span>`;
  return '<span class="sp-pin"></span>';
}

function renderPickerCommands(list, query) {
  const selectedId = spRows[spIdx]?.id;
  const shown = SP_COMMANDS.filter((c) => c.when(spTarget))
    .map((c) => ({ c, m: textMatch.fuzzyScore(c.title, query) }))
    .filter((r) => r.m);
  shown.sort((a, b) => !!a.c.general - !!b.c.general || b.m.score - a.m.score);
  spRows = shown.map((r) => r.c);
  const firstGeneral = spRows.findIndex((c) => c.general);
  const target = spTarget
    ? `<div class="sp-target">Session: <b>${escapeHtml(sessionDisplayName(spTarget))}</b>${spTarget.project ? ` · ${escapeHtml(pathBasename(spTarget.project))}` : ''}</div>`
    : '<div class="sp-target">No current session</div>';
  const rows = shown
    .map(({ c, m }, i) => {
      const keyRow = SP_COMMAND_KEYS.get(c.id);
      const keys = keyRow ? `<span class="sp-keys">${keyChipsHtml(keyRow)}</span>` : '';
      const section = i > 0 && i === firstGeneral ? '<div class="sp-section">General</div>' : '';
      return `${section}<button class="sp-row" data-idx="${i}"><span class="sp-name">${highlightHits(c.title, m.hits)}</span>${keys}</button>`;
    })
    .join('');
  list.innerHTML = target + (rows || '<div class="sp-empty">No command matches</div>');
  spRowEls = list.querySelectorAll('.sp-row');
  spIdx = -1;
  spSelect(
    Math.max(
      0,
      spRows.findIndex((c) => c.id === selectedId),
    ),
  );
}

function renderSessionPicker() {
  const list = document.getElementById('session-picker-list');
  const raw = document.getElementById('session-picker-input').value.trimStart();
  const commandMode = raw.startsWith('>');
  if (commandMode !== spCommandMode) {
    spCommandMode = commandMode;
    if (commandMode) spSetPeeking(false);
    _modalEl('session-picker-modal').classList.toggle('commands', commandMode);
  }
  if (commandMode) {
    spRenderedQuery = null;
    renderPickerCommands(list, raw.slice(1).trim());
    return;
  }
  const query = raw.trim();
  // Rows that arrive for the same query and scope keep the cursor on its row.
  const renderKey = `${spScope}\n${query}`;
  const selectedId = renderKey === spRenderedQuery ? spRows[spIdx]?.id : null;
  spRenderedQuery = renderKey;
  const all = spScope === 'all';
  const board = new Set(spSource.map((s) => s.id));
  const local = spRanked && !all ? spRanked : spFilter(all ? spRecent.rows : spSource, query);
  const found = spSearch.rows(query, local);
  const tail = !all && !query ? spRecent.rows.filter((s) => !board.has(s.id)).slice(0, SP_RECENT_TAIL) : [];
  const extra = [...found.rows, ...tail];
  spRows = [...local, ...extra];
  if (!spRows.length) {
    spIdx = -1;
    spRowEls = [];
    const empty =
      found.pending || (all && spRecent.loading)
        ? 'Searching all sessions…'
        : all || spSource.length || query.length >= SESSION_SEARCH_MIN
          ? 'No session matches'
          : 'No sessions in the current sidebar filter';
    list.innerHTML = `<div class="sp-empty">${empty}</div>`;
    return;
  }

  // Rows not on the board show their full project path; in the board scope they also sit below
  // the board's rows, under a label.
  const section = !all && extra.length ? '<div class="sp-section">Not on board</div>' : '';
  list.innerHTML = spRows
    .map((s, i) => {
      const outside = !board.has(s.id);
      const below = !all && i >= local.length;
      const project = s.project ? (outside ? s.project : pathBasename(s.project)) : '';
      const hits = (query && spMatch(s, query)?.hits) || {};
      return `${below && i === local.length ? section : ''}<button class="sp-row${s.id === currentSessionId ? ' current' : ''}${below ? ' outside' : ''} ${sessionBarClass(s)}" data-idx="${i}" title="${escapeHtml(s.project ? `${s.id}\n${s.project}` : s.id)}">
        ${spDotHtml(s)}
        <span class="sp-name">${highlightHits(sessionDisplayName(s), hits.name)}</span>
        ${spReportHtml(s)}
        <span class="sp-project">${highlightHits(project, outside ? hits.path : hits.project)}</span>
        ${s.gitBranch ? `<span class="sp-branch">${highlightHits(s.gitBranch, hits.branch)}</span>` : ''}
        <span class="sp-count">${s.completed}/${s.taskCount}</span>
        <span class="sp-time">${formatDate(s.modifiedAt)}</span>
        ${spPinHtml(s)}
      </button>`;
    })
    .join('');
  // The section label sits between rows, so row index and child index differ.
  spRowEls = list.querySelectorAll('.sp-row');
  spIdx = -1;
  const keep = spRows.findIndex((s) => s.id === selectedId);
  spSelect(Math.max(0, keep));
}

function spSelect(idx) {
  spRowEls[spIdx]?.classList.remove('selected');
  spIdx = Math.min(Math.max(idx, 0), spRows.length - 1);
  const row = spRowEls[spIdx];
  row?.classList.add('selected');
  row?.scrollIntoView({ block: 'nearest' });
  spSchedulePeek();
  if (!spCommandMode && spScope === 'all' && spIdx >= spRows.length - 5) spLoadRecent();
}

async function spOpen(idx) {
  if (spCommandMode) {
    const command = spRows[idx];
    if (!command) return;
    const back = spFromTerminal && wantsTerminal() ? 'terminal' : null;
    closeSessionPicker({ refocus: false });
    command.run(spTarget, { returnFocus: back });
    if (back && !isAnyModalOpen()) focusTerminalPane();
    return;
  }
  const session = spRows[idx];
  if (!session) return;
  closeSessionPicker({ refocus: false });
  if (spFromTerminal) termState.focusNext = true;
  await revealSession(session.id);
}

// Vimium eats Escape inside a text input and only blurs it, so the page never sees the key.
// A blur that no click in the dialog caused, while the window keeps focus, is that Escape.
function onVimiumEscape(modalId, input, onEscape) {
  const modal = document.getElementById(modalId);
  let pointerDown = false;
  modal.addEventListener('mousedown', () => {
    pointerDown = true;
  });
  document.addEventListener('mouseup', () => {
    pointerDown = false;
  });
  input.addEventListener('blur', (e) => {
    if (pointerDown || modal.contains(e.relatedTarget)) return;
    if (modal.classList.contains('visible') && document.hasFocus()) onEscape();
  });
}

function initSessionPicker() {
  const input = document.getElementById('session-picker-input');
  input.addEventListener('input', () => {
    spRanked = null;
    renderSessionPicker();
  });
  // Bound on the input: the global handler returns early on INPUT targets.
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSessionPicker();
    else if (matchKey(e, 'ArrowDown') || comboIs(e, 'ctrl+n', 'ctrl+shift+n')) spSelect(spIdx + 1);
    else if (matchKey(e, 'ArrowUp') || comboIs(e, 'ctrl+p')) spSelect(spIdx - 1);
    else if (e.key === 'Enter') spOpen(spIdx);
    else if (e.ctrlKey && e.code === 'Space') {
      if (!spCommandMode) spSetPeeking(!spIsPeeking());
    } else if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (!spCommandMode) spSetScope(spScope === 'all' ? 'board' : 'all');
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });
  const list = document.getElementById('session-picker-list');
  list.addEventListener('click', (e) => {
    const row = e.target.closest('.sp-row');
    if (row) spOpen(Number(row.dataset.idx));
  });
  list.addEventListener('scroll', spLoadMoreNearEnd, { passive: true });
  document.getElementById('session-picker-scope').addEventListener('click', (e) => {
    const scope = e.target.closest('[data-scope]')?.dataset.scope;
    if (scope) spSetScope(scope);
    input.focus();
  });
  onVimiumEscape('session-picker-modal', input, closeSessionPicker);
}
//#endregion

//#region PROJECT_PICKER
// Sets only this board's project filter; a later hub project.changed replaces it.
let ppRows = [];
let ppIdx = 0;
let ppSource = null;
let ppRecentOnly = false;

async function openProjectPicker() {
  const input = document.getElementById('project-picker-input');
  input.value = '';
  renderProjectPicker();
  document.getElementById('project-picker-modal').classList.add('visible');
  input.focus();
  await refreshProjectList();
  ppSource = (projectsCache || [])
    .filter((p) => !p.temp)
    .map((p) => ({ ...p, norm: normalizeProjectPath(p.path) }))
    .sort((a, b) => (b.modifiedAt || '').localeCompare(a.modifiedAt || ''));
  renderProjectPicker();
}

function ppToggleRecentOnly() {
  ppRecentOnly = !ppRecentOnly;
  document.getElementById('pp-recent-chip').setAttribute('aria-pressed', String(ppRecentOnly));
  renderProjectPicker();
  document.getElementById('project-picker-input').focus();
}

// One fetch for both filters: two in a row could land out of order.
function ppSetFilters(project, session) {
  closeProjectPicker();
  if (project === filterProject) return filterBySessions(session);
  setSessionFilter(session);
  filterByProject(project);
}

function closeProjectPicker() {
  hideModalOverlay('project-picker-modal');
}

function renderProjectPicker() {
  const list = document.getElementById('project-picker-list');
  const query = document.getElementById('project-picker-input').value.trim();
  const source = ppSource || [];
  const pool = ppRecentOnly ? source.filter((p) => recentProjects.has(p.path)) : source;
  ppRows = query ? pool.filter((p) => fuzzyMatch(p.path, query)) : pool;
  if (!ppRows.length) {
    ppIdx = -1;
    const empty = ppRecentOnly ? `No project active in the last ${RECENT_PROJECT_HOURS}h` : 'No project matches';
    list.innerHTML = `<div class="sp-empty">${ppSource ? empty : 'Loading projects…'}</div>`;
    return;
  }
  const current = filterProject && normalizeProjectPath(filterProject);
  list.innerHTML = ppRows
    .map((p, i) => {
      return `<button class="sp-row${p.norm === current ? ' current' : ''}${recentProjects.has(p.path) ? ' recent' : ''}" data-idx="${i}">
        <span class="sp-name">${escapeHtml(pathBasename(p.path))}</span>
        <span class="sp-project">${escapeHtml(p.path)}</span>
        ${p.modifiedAt ? `<span class="sp-time">${formatDate(p.modifiedAt)}</span>` : ''}
      </button>`;
    })
    .join('');
  const currentIdx = ppRows.findIndex((p) => p.norm === current);
  ppSelect(query ? 0 : Math.max(0, currentIdx));
}

function ppSelect(idx) {
  const list = document.getElementById('project-picker-list');
  list.children[ppIdx]?.classList.remove('selected');
  ppIdx = Math.min(Math.max(idx, 0), ppRows.length - 1);
  const row = list.children[ppIdx];
  row?.classList.add('selected');
  row?.scrollIntoView({ block: 'nearest' });
}

function ppApply(idx) {
  const row = ppRows[idx];
  if (!row) return;
  ppSetFilters(row.path, ppRecentOnly ? 'active' : 'all');
}

function initProjectPicker() {
  const input = document.getElementById('project-picker-input');
  input.addEventListener('input', renderProjectPicker);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeProjectPicker();
    else if (matchKey(e, 'ArrowDown') || comboIs(e, 'ctrl+n', 'ctrl+shift+n')) ppSelect(ppIdx + 1);
    else if (matchKey(e, 'ArrowUp') || comboIs(e, 'ctrl+p')) ppSelect(ppIdx - 1);
    else if (e.key === 'Enter') ppApply(ppIdx);
    else if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyR') {
      if (!e.repeat) ppToggleRecentOnly();
    } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyC')
      ppSetFilters(FILTER_DEFAULTS.project, FILTER_DEFAULTS.session);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  document.getElementById('project-picker-list').addEventListener('click', (e) => {
    const row = e.target.closest('.sp-row');
    if (row) ppApply(Number(row.dataset.idx));
  });
  onVimiumEscape('project-picker-modal', input, closeProjectPicker);
}
//#endregion

//#region INBOX
// A snapshot of the active and pinned sessions, taken on open and on Refresh. The last reply and prompt of each come
// after the list, in batches, because the server reads them from the transcripts.
const INBOX_BATCH = 50;
const INBOX_STATES = {
  need: 'Waits for your answer',
  unread: 'Finished, not read yet',
  work: 'Working now',
  idle: 'Open, idle',
  closed: 'Closed',
};
const INBOX_LEGEND = { need: 'wait for you', unread: 'unread', work: 'working', idle: 'idle', closed: 'closed' };
let ibRows = null;
let ibShown = [];
let ibProject = null;
let ibSelectedId = null;
// Until the user picks a row, the first one stays selected while the questions load and move up.
let ibPicked = false;
let ibReturnFocus = null;
let ibOpenToken = 0;
let ibLoading = false;
let ibLoadedAt = 0;
let ibLoadError = '';
let ibAgeTimer = null;
const INBOX_AGE_MS = 30 * 1000;
// The name is from before the marks: it keeps the snoozes stored by 7.42.0 and later.
const INBOX_CHOICES_KEY = 'inbox-snoozed';
const INBOX_CHOICES_MAX = 300;
const INBOX_SWITCH = { snooze: 'Snooze', wake: 'Wake', mark: 'Mark as waiting', unmark: 'Unmark' };

function inboxState(s) {
  if (isWaitingSession(s)) return 'need';
  if (isActiveSession(s)) return 'work';
  if (sessionBarClass(s)) return 'unread';
  return s.running ? 'idle' : 'closed';
}

const inInbox = (s) => !dismissedSessionIds.has(s.id) || isAnyPinned(s.id);

// The replies the user snoozed or marked as waiting, oldest first: session id to a reply id, or to its `inbox.markId()`.
const inboxChoices = () => new Map(readStoredList(INBOX_CHOICES_KEY));

function switchInboxWaiting() {
  const idx = ibShown.findIndex((r) => r.id === ibSelectedId);
  const row = ibShown[idx];
  const action = row && inbox.switchOf(row);
  if (!action) return;
  const choice = { snooze: row.reply.id, mark: inbox.markId(row.reply) }[action];
  const choices = inboxChoices();
  choices.delete(row.id);
  if (choice) choices.set(row.id, choice);
  if (!store.writeJson(INBOX_CHOICES_KEY, [...choices].slice(-INBOX_CHOICES_MAX))) {
    showToast('Could not save it: the browser storage is full', 'error');
    return;
  }
  row.choice = choice;
  refreshInboxCount();
  const stops = action === 'snooze' || action === 'unmark';
  ibPicked = true;
  ibSelectedId = ((stops && (ibShown[idx + 1] ?? ibShown[idx - 1])) || row).id;
  renderInbox();
}

// What the waiting rule reads, for the dialog's rows and the count on its button.
const inboxRuleRow = (s, choices) => ({
  id: s.id,
  state: inboxState(s),
  choice: choices.get(s.id),
  sent: ibSent.get(s.id)?.reply,
});

function inboxRow(s, choices) {
  const projectKey = sessionProjectKey(s);
  return {
    ...inboxRuleRow(s, choices),
    session: s,
    name: sessionDisplayName(s),
    projectKey,
    project: projectKey ? pathBasename(projectKey) : 'No project',
    worktree: s.worktree && s.project ? pathBasename(s.project) : '',
    branch: s.gitBranch ?? '',
    at: Date.parse(s.modifiedAt) || 0,
  };
}

async function openInbox({ returnFocus } = {}) {
  const token = ++ibOpenToken;
  const input = document.getElementById('inbox-input');
  ibReturnFocus = returnFocus;
  ibRows = null;
  ibProject = null;
  ibSelectedId = null;
  ibPicked = false;
  ibLoadedAt = 0;
  ibDrafts.clear();
  ibReplyErrors.clear();
  input.value = '';
  renderInbox();
  document.getElementById('inbox-modal').classList.add('visible');
  input.focus();
  clearInterval(ibAgeTimer);
  ibAgeTimer = setInterval(renderInboxAge, INBOX_AGE_MS);
  await runInboxLoad(token);
  if (token === ibOpenToken && !ibRows)
    document.getElementById('inbox-list').innerHTML = '<div class="sp-empty">Could not load the sessions</div>';
}

async function refreshInbox() {
  if (!ibLoading) await runInboxLoad(ibOpenToken);
}

async function runInboxLoad(token) {
  ibLoading = true;
  ibLoadError = '';
  renderInboxAge();
  const error = await loadInboxRows(token);
  if (token !== ibOpenToken) return;
  ibLoading = false;
  ibLoadError = error;
  renderInboxAge();
}

function renderInboxAge() {
  const el = document.getElementById('inbox-updated');
  const age = ibLoadedAt ? `Updated ${formatDate(ibLoadedAt)}` : '';
  el.textContent = ibLoading ? 'Loading…' : [ibLoadError, age].filter(Boolean).join(' · ');
  el.classList.toggle('failed', !!ibLoadError);
  document.getElementById('inbox-refresh').setAttribute('aria-busy', String(ibLoading));
}

// Returns what failed, or ''. Rows that did not load again stay as they were.
async function loadInboxRows(token) {
  const countListBefore = ibCountList;
  const again = !!ibRows;
  const list = await getJson('/api/sessions', null, { query: { filter: 'active', limit: 'all' } });
  if (token !== ibOpenToken) return '';
  if (!list) return 'Could not refresh';
  const choices = inboxChoices();
  const old = new Map(ibRows?.map((r) => [r.id, r]));
  const rows = list.filter(inInbox).map((s) => {
    const was = old.get(s.id);
    return { ...inboxRow(s, choices), reply: was?.reply, prompt: was?.prompt };
  });
  if (again) keepInboxPlace(new Set(rows.map((r) => r.id)));
  ibRows = rows;
  // A refresh draws once more at the end, so the rows do not move with each batch.
  const draw = again ? renderInboxInPlace : renderInbox;
  draw();
  let failed = '';
  for (let i = 0; i < rows.length; i += INBOX_BATCH) {
    const batch = rows.slice(i, i + INBOX_BATCH);
    const found = await getJson('/api/inbox', null, { query: { ids: batch.map((r) => r.id).join(',') } });
    if (token !== ibOpenToken) return '';
    if (!found) failed = 'Could not load all last messages';
    for (const row of batch) {
      if (!found?.[row.id]) continue;
      Object.assign(row, found[row.id]);
      ibReplies.set(row.id, { at: row.session.modifiedAt, reply: row.reply ?? null });
    }
    if (!again) draw();
  }
  if (again) draw();
  if (!failed) ibLoadedAt = Date.now();
  // The count matches the dialog at once, unless the sidebar got a newer list meanwhile.
  if (ibCountList === countListBefore) setInboxCountList(list);
  else refreshInboxCount();
  return failed;
}

// Pins the selection for a refresh. A selected session that is gone hands it to the row below, else above.
function keepInboxPlace(ids) {
  const at = ibShown.findIndex((r) => r.id === ibSelectedId);
  if (at < 0) return;
  const next = [...ibShown.slice(at), ...ibShown.slice(0, at).reverse()].find((r) => ids.has(r.id));
  if (!next) return;
  ibPicked = true;
  ibSelectedId = next.id;
}

function renderInboxInPlace() {
  const places = ['inbox-list', 'inbox-rail'].map((id) => document.getElementById(id)).map((el) => [el, el.scrollTop]);
  renderInbox();
  for (const [el, top] of places) el.scrollTop = top;
}

// The count on the Inbox button: the Inbox's own rows and waiting rule, over the rows that come with
// each session list. It asks for a last reply only when the session rests and changed since its last
// answer, so a session that writes its transcript is never read.
let ibCountList = [];
const ibReplies = new Map();
let ibCounting = false;
// The replies just sent, by session: { reply, text, at }, where reply is the id of the answered one. The
// session list can lag behind the send, so for this long the answered reply does not wait again.
const INBOX_SENT_MS = 60 * 1000;
const ibSent = new Map();

function setInboxCountList(list) {
  ibCountList = list;
  const ids = new Set(list.map((s) => s.id));
  for (const id of ibReplies.keys()) if (!ids.has(id)) ibReplies.delete(id);
  for (const [id, { at }] of ibSent) if (Date.now() - at > INBOX_SENT_MS) ibSent.delete(id);
  refreshInboxCount();
}

function inboxCountRows() {
  const choices = inboxChoices();
  return ibCountList
    .filter((s) => (s.active || isAnyPinned(s.id)) && inInbox(s))
    .map((s) => {
      const known = ibReplies.get(s.id);
      // An undefined reply is not known yet; null is a session with none.
      const reply = known?.at === s.modifiedAt ? known.reply : undefined;
      return { ...inboxRuleRow(s, choices), at: s.modifiedAt, reply };
    });
}

async function refreshInboxCount() {
  if (ibCounting) return;
  ibCounting = true;
  try {
    while (true) {
      const rows = inboxCountRows();
      const ask = rows.filter((r) => r.reply === undefined && inbox.needsReply(r)).slice(0, INBOX_BATCH);
      const found =
        ask.length && !skipOffScreen()
          ? await getJson('/api/inbox', null, { query: { ids: ask.map((r) => r.id).join(','), lite: 1 } })
          : null;
      if (!found) return renderInboxCount(inbox.countMarks(rows).need);
      for (const { id, at } of ask) ibReplies.set(id, { at, reply: found[id]?.reply ?? null });
    }
  } finally {
    ibCounting = false;
  }
}

function renderInboxCount(n) {
  for (const id of ['inbox-btn', 'inbox-strip-btn']) {
    const btn = document.getElementById(id);
    const badge = btn.querySelector('.section-btn-count');
    badge.hidden = !n;
    badge.textContent = n > 9 ? '9+' : n;
    btn.setAttribute('aria-label', `Session Inbox${n ? `, ${n} waiting for you` : ''}`);
  }
}

function closeInbox({ refocus = true } = {}) {
  ibOpenToken++;
  clearInterval(ibAgeTimer);
  ibRows = null;
  hideModalOverlay('inbox-modal');
  if (refocus) returnFocusTo(ibReturnFocus);
  ibReturnFocus = null;
}

const isInboxOpen = () => document.getElementById('inbox-modal').classList.contains('visible');

function toggleInbox() {
  if (isInboxOpen()) return closeInbox();
  let returnFocus = focusOrigin();
  if (isSessionPickerOpen()) {
    returnFocus = spFromTerminal ? 'terminal' : null;
    closeSessionPicker({ refocus: false });
  }
  openInbox({ returnFocus });
}

async function openInboxSession(id) {
  if (!id) return;
  if (ibReturnFocus === 'terminal') termState.focusNext = true;
  closeInbox({ refocus: false });
  await revealSession(id);
}

const ibAge = (at) => (Date.now() - at < JUST_NOW_MS ? 'now' : shortAge(at));

const ibDot = (mark) => `<span class="ib-dot ${escapeHtml(mark)}"></span>`;

function ibMarksHtml(marks) {
  return ['need', 'unread', 'work']
    .map((m) => (marks[m] ? `<span class="ib-pj-mark ${m}" title="${INBOX_STATES[m]}">${marks[m]}</span>` : ''))
    .join('');
}

function ibRowHtml(row, groupId, hits) {
  const mark = inbox.markOf(row);
  const prompt = inboxPrompt(row);
  const said = groupId === 'work' && prompt ? `You asked: ${prompt}` : (row.reply?.line ?? prompt ?? '');
  const text = [
    inbox.isSnoozed(row) && 'Snoozed',
    hits.worktree && `worktree ${highlightHits(row.worktree, hits.worktree)}`,
    hits.branch && `branch ${highlightHits(row.branch, hits.branch)}`,
    groupId !== 'old' && escapeHtml(said),
  ].filter(Boolean);
  return `<div class="ib-row ${escapeHtml(groupId)}" role="option" id="ib-${escapeHtml(row.id)}" data-id="${escapeHtml(row.id)}" aria-selected="false">
      ${ibDot(mark)}
      <div class="ib-main">
        <div class="ib-line"><span class="ib-name">${highlightHits(row.name, hits.name)}</span><span class="ib-project" style="--len:${row.project.length}">${highlightHits(row.project, hits.project)}</span><span class="ib-age">${ibAge(row.at)}${spPinHtml(row.session)}</span></div>
        ${text.length ? `<div class="ib-text">${text.join(' &middot; ')}</div>` : ''}
      </div>
    </div>`;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function inboxEmptyHtml(rows, query, found) {
  if (!ibRows) return 'Loading sessions…';
  if (!rows.length) return 'No active or pinned sessions';
  const next = found ? `${found} in other projects` : `Clear the filter to see all ${plural(rows.length, 'session')}`;
  return `<b>No session matches "${escapeHtml(query)}"</b>${next}`;
}

function renderInbox() {
  const list = document.getElementById('inbox-list');
  const rows = ibRows ?? [];
  const query = document.getElementById('inbox-input').value.trim();
  const matches = inbox.matchRows(rows, query);
  const projects = inbox.projectsOf(rows, Date.now());
  document.getElementById('inbox-legend').innerHTML = Object.entries(inbox.countMarks(rows))
    .filter(([, n]) => n)
    .map(([mark, n]) => `<span>${ibDot(mark)}<b>${n}</b> ${INBOX_LEGEND[mark]}</span>`)
    .join('');
  document.getElementById('inbox-rail').innerHTML = [{ key: null, name: 'All projects', rows }, ...projects]
    .map((p) => ({ ...p, found: p.rows.filter((r) => matches.has(r)) }))
    .map(
      (
        p,
        i,
      ) => `<button type="button" tabindex="-1" class="ib-pj${p.quiet ? ' quiet' : ''}${p.found.length ? '' : ' none'}" data-idx="${i - 1}" aria-pressed="${escapeHtml(String(p.key === ibProject))}" title="${escapeHtml(p.at ? `${p.key ?? p.name} · last work ${formatDate(p.at)}` : p.name)}">
        <span class="ib-pj-name">${escapeHtml(p.name)}</span>${p.key === null ? '' : ibMarksHtml(inbox.countMarks(p.found))}<span class="ib-pj-count">${p.found.length}</span>
      </button>`,
    )
    .join('');
  const shown = [...matches.keys()].filter((r) => ibProject === null || r.projectKey === ibProject);
  const groups = inbox.groupRows(shown, Date.now(), (row) => matches.get(row).score);
  ibShown = groups.flatMap((g) => g.rows);
  list.innerHTML = groups.length
    ? groups
        .map(
          (g) =>
            `<div class="ib-group">${g.title} <span>${g.rows.length}</span></div>${g.rows.map((r) => ibRowHtml(r, g.id, matches.get(r).hits)).join('')}`,
        )
        .join('')
    : `<div class="sp-empty ib-empty">${inboxEmptyHtml(rows, query, matches.size)}</div>`;
  const total = `${plural(rows.length, 'session')} in ${plural(projects.length, 'project')}`;
  document.getElementById('inbox-count').textContent =
    ibShown.length === rows.length ? total : `${ibShown.length} of ${total}`;
  const keep = ibPicked && ibShown.some((r) => r.id === ibSelectedId);
  selectInbox(keep ? ibSelectedId : ibShown[0]?.id);
}

function selectInbox(id) {
  const list = document.getElementById('inbox-list');
  list.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected', 'false');
  ibSelectedId = id ?? null;
  const row = ibShown.find((r) => r.id === id);
  renderInboxDetail(row);
  const input = document.getElementById('inbox-input');
  if (!row) return input.removeAttribute('aria-activedescendant');
  const el = document.getElementById(`ib-${id}`);
  el.setAttribute('aria-selected', 'true');
  input.setAttribute('aria-activedescendant', el.id);
  if (row === ibShown[0]) list.scrollTop = 0;
  else el.scrollIntoView({ block: 'nearest' });
}

function pickInbox(id) {
  ibPicked = true;
  selectInbox(id);
}

function moveInbox(step) {
  const from = ibShown.findIndex((r) => r.id === ibSelectedId);
  pickInbox(ibShown[Math.min(Math.max(from + step, 0), ibShown.length - 1)]?.id);
}

function setInboxProject(key) {
  ibProject = key;
  renderInbox();
  document.querySelector('#inbox-rail [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
}

function stepInboxProject(step) {
  const keys = [null, ...inbox.projectsOf(ibRows ?? [], Date.now()).map((p) => p.key)];
  setInboxProject(keys[Math.min(Math.max(keys.indexOf(ibProject) + step, 0), keys.length - 1)]);
}

// Marks the paragraph or list item that holds the question, which can sit under a long report.
function markInboxAsk(reply, quote) {
  const flat = (text) => text.replace(/\s+/g, ' ').trim();
  const start = flat(quote).slice(0, 40);
  const block = [...reply.querySelectorAll('p, li')].findLast((b) => flat(b.textContent).includes(start));
  block?.classList.add('ib-ask');
}

function renderInboxDetail(row) {
  const el = document.getElementById('inbox-detail');
  const hint = document.getElementById('inbox-switch-hint');
  const action = row && inbox.switchOf(row);
  document.getElementById('inbox-open-hint').hidden = !row;
  hint.hidden = !action;
  if (action) hint.querySelector('span').textContent = INBOX_SWITCH[action].toLowerCase();
  renderInboxReply(row);
  if (!row) {
    el.innerHTML = '';
    return;
  }
  const s = row.session;
  const prompt = inboxPrompt(row);
  const pin = getSessionPinState(s.id);
  const mark = inbox.markOf(row);
  const ctx = getCtx(s);
  const facts = [
    s.taskCount ? `<span>Tasks <b>${s.completed}/${s.taskCount}</b></span>` : '',
    // Yellow means "waits for you" in the Inbox, so only the red level keeps its color.
    ctx
      ? `<span title="${escapeHtml(contextTitle(ctx))}">Context <b${ctxLevel(ctx) === 'red' ? ' class="full"' : ''}>${Math.round(ctx.pct)}%</b></span>`
      : '',
  ].join('');
  const meta = [
    row.project,
    row.worktree && `worktree ${row.worktree}`,
    row.branch && `branch ${row.branch}`,
    pin !== 'none' && pin,
  ].filter(Boolean);
  el.innerHTML = `<div class="ib-state">${ibDot(mark)}<b>${INBOX_STATES[mark]}</b>${inbox.isSnoozed(row) ? ' &middot; snoozed' : inbox.isMarked(row) ? ' &middot; marked by you' : ''} &middot; last work ${formatDate(row.at)}</div>
      <h2 class="ib-title">${escapeHtml(row.name)}</h2>
      <div class="ib-meta">${escapeHtml(meta.join(' · '))}</div>
      ${facts ? `<div class="ib-facts">${facts}</div>` : ''}
      ${prompt ? `<div class="ib-label">Your last prompt</div><div class="ib-prompt">${escapeHtml(prompt)}</div>` : ''}
      ${row.reply ? `<div class="ib-label">${row.reply.kind === 'ask' ? 'Claude asked' : 'Claude said last'}</div><div class="ib-reply rendered-md${mark === 'need' ? ' need' : ''}">${renderMarkdown(row.reply.text)}</div>` : ''}`;
  if (ibDetailId !== row.id) el.scrollTop = 0;
  ibDetailId = row.id;
  if (row.reply?.kind === 'ask') markInboxAsk(el.querySelector('.ib-reply'), row.reply.quote);
}

// Replies the user writes in the dialog: the unsent text, the failure and the request of each session.
const ibDrafts = new Map();
const ibReplyErrors = new Map();
const ibSending = new Set();
let ibDetailId = null;

const inboxPrompt = (row) => (inbox.isSent(row) ? ibSent.get(row.id)?.text : null) ?? row.prompt;

// Why the session takes no reply here, or ''. The server checks again, and it alone sees the prompt box.
function inboxReplyBlock(row) {
  if (!runningTerminals.has(row.id))
    return row.session.running
      ? 'This session runs outside the board, so you cannot reply here.'
      : 'This session is closed. Open it to reply.';
  if (row.state === 'need' || isWaitingSession(row.session)) return 'This session shows a prompt. Open it to answer.';
  return '';
}

// The text box is one element for the life of the page, so a render never costs it the caret or the focus.
function renderInboxReply(row) {
  const box = document.getElementById('inbox-reply');
  const field = document.getElementById('inbox-reply-text');
  const note = document.getElementById('inbox-reply-note');
  const actions = document.getElementById('inbox-actions');
  const draft = ibDrafts.get(row?.id) ?? '';
  const block = row ? inboxReplyBlock(row) : '';
  const sending = ibSending.has(row?.id);
  const error = ibReplyErrors.get(row?.id);
  // Text already written stays in view when the session stops taking replies.
  const show = !!row && (!block || !!draft);
  if (!show && document.activeElement === field) document.getElementById('inbox-input').focus();
  box.hidden = !show;
  document.getElementById('inbox-reply-hint').hidden = !show;
  if (field.value !== draft) field.value = draft;
  field.readOnly = sending;
  note.hidden = !row || !(error || block || sending);
  note.textContent = sending ? 'Sending…' : error || block;
  note.classList.toggle('failed', !sending && !!error);
  const send = show
    ? `<button type="button" tabindex="-1" class="btn btn-primary" data-send${block || sending || !draft.trim() ? ' disabled' : ''}>Send</button>`
    : '';
  const action = row && inbox.switchOf(row);
  const waiting = action
    ? `<button type="button" tabindex="-1" class="btn btn-secondary" data-switch title="Ctrl+S">${INBOX_SWITCH[action]}</button>`
    : '';
  actions.hidden = !row;
  actions.innerHTML = `${send}<button type="button" tabindex="-1" class="btn btn-${show ? 'secondary' : 'primary'}" data-open>Open session</button>${waiting}`;
}

const selectedInboxRow = () => ibShown.find((r) => r.id === ibSelectedId);

function focusInboxReply() {
  const field = document.getElementById('inbox-reply-text');
  // The narrow layout hides the whole panel.
  if (field.offsetParent) field.focus();
  else document.getElementById('inbox-input').focus();
}

async function sendInboxReply() {
  const row = selectedInboxRow();
  const text = (ibDrafts.get(row?.id) ?? '').trim();
  if (!text || ibSending.has(row.id) || inboxReplyBlock(row)) return;
  const { id } = row;
  const token = ibOpenToken;
  const reply = row.reply?.id ?? null;
  ibSending.add(id);
  ibReplyErrors.delete(id);
  renderInboxReply(row);
  const { error } = await newSessionPost(
    `/api/terminal/paste/${encodeURIComponent(id)}`,
    { text, submit: true, onlyIfEmpty: true },
    'Reply failed',
  );
  ibSending.delete(id);
  if (!error) {
    ibSent.set(id, { reply, text, at: Date.now() });
    refreshInboxCount();
  }
  if (token !== ibOpenToken) {
    if (error)
      showToast(`Reply not sent: ${error}`, 'error', { label: 'Copy', onClick: () => copyText(text, 'text') }, text);
    return;
  }
  if (error) {
    ibReplyErrors.set(id, error);
    return renderInboxReply(selectedInboxRow());
  }
  ibDrafts.delete(id);
  const wasSelected = ibSelectedId === id;
  const next = wasSelected && inbox.nextWaiting(ibShown, id);
  // A refresh during the request made new rows.
  const sentRow = ibRows?.find((r) => r.id === id);
  if (sentRow) sentRow.sent = reply;
  ibPicked = true;
  if (next) ibSelectedId = next.id;
  renderInboxInPlace();
  if (next) document.getElementById(`ib-${next.id}`)?.scrollIntoView({ block: 'nearest' });
}

const INBOX_PAGE = 8;

// Keys in the reply box. True when the key is done; the list's keys never act from here.
function inboxReplyKey(e) {
  if (e.isComposing || e.keyCode === 229) return false;
  if (e.key === 'Escape' || e.key === 'Tab') document.getElementById('inbox-input').focus();
  else if (matchKey(e, 'Enter', 'NumpadEnter')) sendInboxReply();
  else return comboIs(e, 'ctrl+s');
  return true;
}

function initInbox() {
  const modal = document.getElementById('inbox-modal');
  const input = document.getElementById('inbox-input');
  const reply = document.getElementById('inbox-reply-text');
  reply.addEventListener('input', () => {
    ibDrafts.set(ibSelectedId, reply.value);
    ibReplyErrors.delete(ibSelectedId);
    renderInboxReply(selectedInboxRow());
  });
  input.addEventListener('input', () => {
    ibPicked = false;
    renderInbox();
  });
  document.getElementById('inbox-clear').addEventListener('click', () => {
    input.value = '';
    input.dispatchEvent(new Event('input'));
    input.focus();
  });
  // On the dialog, not the input: a click in the reply, to select text, moves the focus there.
  modal.addEventListener('keydown', (e) => {
    if (comboIs(e, 'alt+r')) {
      if (!e.repeat) refreshInbox();
    } else if (e.target === reply) {
      if (!inboxReplyKey(e)) return;
    } else if (e.key === 'Escape') closeInbox();
    else if (matchKey(e, 'ArrowDown') || comboIs(e, 'ctrl+n', 'ctrl+shift+n')) moveInbox(1);
    else if (matchKey(e, 'ArrowUp') || comboIs(e, 'ctrl+p')) moveInbox(-1);
    else if (matchKey(e, 'PageDown')) moveInbox(INBOX_PAGE);
    else if (matchKey(e, 'PageUp')) moveInbox(-INBOX_PAGE);
    // With text in the filter, these keys move the caret.
    else if (matchKey(e, 'ArrowRight') && !input.value) stepInboxProject(1);
    else if (matchKey(e, 'ArrowLeft') && !input.value) stepInboxProject(-1);
    else if (matchKey(e, 'Enter')) {
      if (!e.target.closest('button, a')) openInboxSession(ibSelectedId);
      else return;
    } else if (comboIs(e, 'ctrl+s')) switchInboxWaiting();
    else if (e.key === 'Tab') focusInboxReply();
    else {
      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) input.focus();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  });
  document.getElementById('inbox-refresh').addEventListener('click', refreshInbox);
  // Clicks on the rest of the dialog keep the focus where it is.
  modal.addEventListener('mousedown', (e) => {
    if (e.target !== input && !e.target.closest('.ib-scroll, .ib-answer')) e.preventDefault();
  });
  const list = document.getElementById('inbox-list');
  list.addEventListener('click', (e) => {
    const id = e.target.closest('.ib-row')?.dataset.id;
    if (id) pickInbox(id);
  });
  list.addEventListener('dblclick', (e) => openInboxSession(e.target.closest('.ib-row')?.dataset.id));
  document.getElementById('inbox-rail').addEventListener('click', (e) => {
    const idx = e.target.closest('.ib-pj')?.dataset.idx;
    if (idx === undefined) return;
    const key = inbox.projectsOf(ibRows ?? [], Date.now())[idx]?.key ?? null;
    setInboxProject(key === ibProject ? null : key);
  });
  document.getElementById('inbox-actions').addEventListener('click', (e) => {
    if (e.target.closest('[data-send]')) sendInboxReply();
    else if (e.target.closest('[data-open]')) openInboxSession(ibSelectedId);
    else if (e.target.closest('[data-switch]')) switchInboxWaiting();
  });
  makeModalResizable('inbox-modal', _modalEl('inbox-modal'));
  for (const [id, cssVar, min] of [
    ['inbox-rail', '--ib-rail', 120],
    ['inbox-list', '--ib-list', 280],
  ]) {
    initPanelResize(id, `${id}-resize`, cssVar, min);
    document.getElementById(`${id}-resize`).addEventListener('dblclick', () => {
      document.getElementById(id).style.removeProperty(cssVar);
      store.removeItem(panelWidthKey(id));
    });
  }
  onVimiumEscape('inbox-modal', input, closeInbox);
  onVimiumEscape('inbox-modal', reply, () => input.focus());
}
//#endregion

//#region PLAN
function refreshOpenPlan() {
  if (!_planSessionId || !document.getElementById('plan-modal').classList.contains('visible')) return;
  getJson(apiPath`/api/sessions/${_planSessionId}/plan`).then((data) => {
    if (data?.content && (data.content !== _pendingPlanContent || data.path !== _pendingPlanPath)) {
      _pendingPlanContent = data.content;
      _pendingPlanPath = data.path || null;
      document.getElementById('plan-modal-body').innerHTML = renderMarkdown(_pendingPlanContent);
      mountPlanReview();
      syncPlanPaneBtn();
    }
  });
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function showLoopModal(sessionId) {
  const body = document.getElementById('loop-modal-body');
  body.innerHTML = '<div class="modal-status">Loading…</div>';
  document.getElementById('loop-modal').classList.add('visible');
  getJson(apiPath`/api/sessions/${sessionId}/loop`, { wakeups: [], crons: [] }).then(renderLoopModalBody);
}

function fmtLoopDelay(s) {
  if (s == null) return '';
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  return `${(s / 3600).toFixed(1)}h`;
}

function fmtLoopFireTime(timestamp, delaySeconds) {
  if (!timestamp || delaySeconds == null) return { abs: '', rel: '', status: '' };
  return fmtLoopTime(new Date(timestamp).getTime() + delaySeconds * 1000);
}

function fmtLoopTime(fireMs) {
  const diff = fireMs - Date.now();
  const abs = new Date(fireMs).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const absSec = Math.abs(Math.round(diff / 1000));
  const rel =
    absSec < 60 ? `${absSec}s` : absSec < 3600 ? `${Math.round(absSec / 60)}m` : `${(absSec / 3600).toFixed(1)}h`;
  if (diff > 0) return { abs, rel: `in ${rel}`, status: 'pending' };
  return { abs, rel: `${rel} ago`, status: 'fired' };
}

const LOOP_CLOCK_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
const LOOP_CRON_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8v4l3 3"/><circle cx="12" cy="12" r="10"/></svg>';

function loopField(label, value, mono = false) {
  if (!value) return '';
  const inner = mono ? `<code>${escapeHtml(value)}</code>` : escapeHtml(value);
  return `<div class="loop-field"><div class="loop-field-label">${label}</div><div class="loop-field-val">${inner}</div></div>`;
}

function renderLoopRow(item, kind) {
  const when = item.timestamp ? formatDate(item.timestamp) : '';
  let headline = '';
  let footer = '';
  let fields = '';
  if (kind === 'wakeup') {
    const fire = fmtLoopFireTime(item.timestamp, item.delaySeconds);
    const delayLbl = item.delaySeconds != null ? `delay ${fmtLoopDelay(item.delaySeconds)}` : '';
    if (fire.abs) {
      headline = `<div class="loop-headline loop-fire-${fire.status}">${LOOP_CLOCK_SVG}<span class="loop-headline-rel">${fire.status === 'pending' ? 'Fires' : 'Fired'} ${escapeHtml(fire.rel)}</span><span class="loop-headline-abs">${escapeHtml(fire.abs)}</span></div>`;
    }
    fields = loopField('Reason', item.reason) + loopField('Prompt', item.prompt, true);
    footer = `<div class="loop-foot">scheduled ${escapeHtml(when)}${delayLbl ? ` · ${delayLbl}` : ''}</div>`;
  } else {
    // The transcript has the exact next run only until the first one. After that, only past runs.
    const next = item.nextFireAt && fmtLoopTime(item.nextFireAt);
    const last = item.lastFiredAt && fmtLoopTime(item.lastFiredAt);
    const run = next?.status === 'pending' ? `next run ${next.abs}` : last ? `last run ${last.abs}` : '';
    if (item.cron) {
      headline = `<div class="loop-headline">${LOOP_CRON_SVG}<span class="loop-headline-rel"><code>${escapeHtml(item.cron)}</code></span><span class="loop-headline-abs">${escapeHtml(run)}</span></div>`;
    }
    fields = loopField('Description', item.description) + loopField('Prompt', item.prompt, true);
    footer = `<div class="loop-foot">created ${escapeHtml(when)}</div>`;
  }
  return `<div class="loop-row">${headline}${fields}${footer}</div>`;
}

function renderLoopModalBody(data) {
  const body = document.getElementById('loop-modal-body');
  const wakeups = data.wakeups || [];
  const crons = data.crons || [];
  if (!wakeups.length && !crons.length) {
    body.innerHTML = '<div class="modal-empty">No scheduled wakeups or cron jobs.</div>';
    return;
  }
  const section = (title, items, kind) =>
    items.length
      ? `<h4 class="loop-section-title">${title} <span class="loop-count">${items.length}</span></h4>${items.map((i) => renderLoopRow(i, kind)).join('')}`
      : '';
  body.innerHTML = section('Wakeups', wakeups, 'wakeup') + section('Cron jobs', crons, 'cron');
}

function renderLoopBadge(session) {
  const li = session.loopInfo;
  const total = (li?.wakeupCount || 0) + (li?.cronCount || 0);
  if (total === 0) return '';
  let tip = `${li.wakeupCount} wakeup${li.wakeupCount === 1 ? '' : 's'}, ${li.cronCount} cron${li.cronCount === 1 ? '' : 's'}`;
  if (li.latest?.timestamp && li.latest.delaySeconds != null) {
    const f = fmtLoopFireTime(li.latest.timestamp, li.latest.delaySeconds);
    if (f.abs) tip += ` — latest ${f.status === 'pending' ? 'fires' : 'fired'} ${f.rel} (${f.abs})`;
  }
  return `<span class="loop-badge" onclick="event.stopPropagation(); showLoopModal('${escAttrJs(session.id)}')" title="${escapeHtml(tip)}"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg></span>`;
}

function closeLoopModal() {
  document.getElementById('loop-modal').classList.remove('visible');
}

const WORKFLOW_GEAR_SVG =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

// Standard "open in editor" glyph — matches the message-detail / plan modals.
const ICON_OPEN_EDITOR =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>';

function renderWorkflowBadge(session) {
  if (!session.hasWorkflow) return '';
  const n = session.workflowCount || 0;
  const tip = `${n} workflow${n === 1 ? '' : 's'}`;
  return `<span class="workflow-badge" onclick="event.stopPropagation(); showWorkflowModal('${escAttrJs(session.id)}')" title="${escapeHtml(tip)}">${WORKFLOW_GEAR_SVG}</span>`;
}

let _workflowSessionId = null;
let _workflowHeaderId = null;
let _workflowList = [];

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function showWorkflowModal(sessionId) {
  _workflowSessionId = sessionId;
  setWorkflowHeader('Workflows', null);
  const body = document.getElementById('workflow-modal-body');
  body.innerHTML = '<div class="modal-status">Loading…</div>';
  document.getElementById('workflow-modal').classList.add('visible');
  getJson(apiPath`/api/sessions/${sessionId}/workflows`, { workflows: [] }).then((data) => {
    _workflowList = data.workflows || [];
    if (!_workflowList.length) {
      setWorkflowHeader('Workflows', null);
      body.innerHTML = '<div class="modal-empty">No workflows for this session.</div>';
    } else if (_workflowList.length === 1) {
      showWorkflowRun(_workflowList[0].id);
    } else {
      renderWorkflowPicker(_workflowList);
    }
  });
}

function setWorkflowHeader(name, wfId, hasSource = true) {
  const titleText = document.getElementById('workflow-modal-title-text');
  const headerBtn = document.getElementById('workflow-modal-open-btn');
  _workflowHeaderId = wfId || null;
  if (titleText) {
    titleText.textContent = name;
    titleText.title = wfId ? name : '';
  }
  if (headerBtn) headerBtn.style.display = wfId && hasSource ? '' : 'none';
}

// Multiple workflows: pick one to drill into (we show a single run at a time).
function renderWorkflowPicker(workflows) {
  setWorkflowHeader('Workflows', null);
  const body = document.getElementById('workflow-modal-body');
  body.innerHTML = workflows
    .map((w) => {
      const when = w.modifiedAt ? formatDate(w.modifiedAt) : '';
      return `<div class="workflow-row" onclick="showWorkflowRun('${escAttrJs(w.id)}')">
        <div class="workflow-row-head">
          <span class="workflow-row-name">${escapeHtml(w.name || w.id)}</span>
          <span class="workflow-row-id"><code>${escapeHtml(w.id)}</code></span>
          ${w.hasSource === false ? '' : `<button class="icon-btn workflow-open-icon" aria-label="Open in editor" title="Open in editor" onclick="event.stopPropagation(); openWorkflowInEditor('${escAttrJs(w.id)}')">${ICON_OPEN_EDITOR}</button>`}
        </div>
        ${w.description ? `<div class="workflow-row-desc">${escapeHtml(w.description)}</div>` : ''}
        ${when ? `<div class="workflow-row-meta">${escapeHtml(when)}</div>` : ''}
      </div>`;
    })
    .join('');
}

function showWorkflowRun(wfId) {
  const wf = _workflowList.find((w) => w.id === wfId);
  setWorkflowHeader(wf?.name || wfId, wfId, wf?.hasSource !== false);
  const body = document.getElementById('workflow-modal-body');
  body.innerHTML = '<div class="modal-status">Loading…</div>';
  getJson(apiPath`/api/sessions/${_workflowSessionId}/workflows/${wfId}/run`).then((run) => {
    if (!run) {
      body.innerHTML = '<div class="modal-status">Failed to load run state.</div>';
      return;
    }
    renderWorkflowRun(run);
  });
}

function fmtTokens(t) {
  return t >= 1000 ? `${(t / 1000).toFixed(1).replace(/\.0$/, '')}k` : `${t}`;
}

function shortModelName(model) {
  return model ? model.replace(/^claude-/, '').replace(/-\d{8}$/, '') : '';
}

function agentModel(agent) {
  return agent.model || agent.modelAlias || '';
}

function renderWorkflowRun(run) {
  const body = document.getElementById('workflow-modal-body');
  const allDone = run.startedCount > 0 && run.doneCount >= run.startedCount;
  const wall =
    run.startedAt && run.stoppedAt ? formatDuration(new Date(run.stoppedAt) - new Date(run.startedAt)) : null;

  const back =
    _workflowList.length > 1
      ? `<div class="wf-back" onclick="renderWorkflowPicker(_workflowList)">‹ All workflows</div>`
      : '';

  const stats = [`${run.doneCount}/${run.startedCount} agents`, wall ? escapeHtml(wall) : null]
    .filter(Boolean)
    .join(' · ');

  const desc = run.description ? `<div class="wf-run-desc">${escapeHtml(run.description)}</div>` : '';

  const phases = (run.phases || [])
    .map(
      (p) => `<div class="wf-phase">
        <span class="wf-phase-mark${allDone ? ' done' : ''}">${allDone ? '✓' : ''}</span>
        <span class="wf-phase-title">${escapeHtml(p.title)}</span>
        ${p.detail ? `<span class="wf-phase-detail">${escapeHtml(p.detail)}</span>` : ''}
      </div>`,
    )
    .join('');
  const phasesBlock = phases ? `<div class="wf-section-title">Phases</div><div class="wf-phases">${phases}</div>` : '';

  const agents = (run.agents || [])
    .map((a) => {
      const dur = a.durationMs != null ? formatDuration(a.durationMs) : '';
      const running = a.status !== 'done';
      return `<div class="wf-agent" onclick="showAgentModal('${escAttrJs(a.agentId)}')" title="${escapeHtml(a.agentId)}">
        <span class="wf-agent-type">${escapeHtml(a.type || 'agent')}</span>
        <span class="wf-agent-model">${escapeHtml(shortModelName(a.model))}</span>
        <span class="wf-agent-tok">${a.outputTokens ? `${fmtTokens(a.outputTokens)} tok` : ''}</span>
        <span class="wf-agent-dur">${escapeHtml(dur)}</span>
        <span class="wf-agent-status ${running ? 'running' : 'done'}">${running ? '●' : '✓'}</span>
      </div>`;
    })
    .join('');
  const agentsBlock = run.agents?.length
    ? `<div class="wf-section-title">Agents · ${run.agents.length}</div><div class="wf-agents">${agents}</div>`
    : '<div class="wf-section-title">Agents</div><div class="wf-empty">No agent runs recorded yet.</div>';

  body.innerHTML = `<div class="workflow-run">
    ${back}
    ${desc}
    <div class="wf-run-stats">${stats} · <code>${escapeHtml(run.id)}</code></div>
    ${phasesBlock}
    ${agentsBlock}
    <details class="wf-source">
      <summary>Source</summary>
      <div class="workflow-row-code"></div>
    </details>
  </div>`;

  const details = body.querySelector('.wf-source');
  details.addEventListener(
    'toggle',
    () => {
      if (details.open) loadWorkflowCode(run.id, details.querySelector('.workflow-row-code'));
    },
    { once: true },
  );
}

function loadWorkflowCode(wfId, codeEl) {
  if (!codeEl) return;
  codeEl.innerHTML = '<div class="modal-status-tight">Loading…</div>';
  getJson(apiPath`/api/sessions/${_workflowSessionId}/workflows/${wfId}`).then((data) => {
    if (!data?.content) {
      const pending = _workflowList.find((w) => w.id === wfId)?.hasSource === false;
      const text = pending ? 'The script shows when the run ends.' : 'Failed to load script.';
      codeEl.innerHTML = `<div class="modal-status-tight">${text}</div>`;
      return;
    }
    let highlighted;
    if (typeof hljs !== 'undefined' && hljs.getLanguage('javascript')) {
      highlighted = hljs.highlight(data.content, { language: 'javascript' }).value;
    } else {
      highlighted = escapeHtml(data.content);
    }
    codeEl.innerHTML = `<pre><code class="hljs language-javascript">${highlighted}</code></pre>`;
  });
}

function openWorkflowInEditor(wfId) {
  postAndToast(apiPath`/api/sessions/${_workflowSessionId}/workflows/${wfId}/open`, {}, 'in editor');
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function openWorkflowHeaderScript() {
  if (_workflowHeaderId) openWorkflowInEditor(_workflowHeaderId);
}

function closeWorkflowModal() {
  document.getElementById('workflow-modal').classList.remove('visible');
  _workflowSessionId = null;
  _workflowList = [];
  setWorkflowHeader('Workflows', null);
}

function openPlanForSession(sid) {
  getJson(apiPath`/api/sessions/${sid}/plan`).then((data) => {
    if (data?.content) {
      _pendingPlanContent = data.content;
      _pendingPlanPath = data.path || null;
      _planSessionId = sid;
      openPlanModal();
    }
  });
}

function openPlanModal() {
  if (!_pendingPlanContent) return;
  const body = document.getElementById('plan-modal-body');
  body.innerHTML = renderMarkdown(_pendingPlanContent);
  // A saved plan opened while its approval ask is still pending (sidebar
  // click, 'p') is the same review moment — offer Approve/Reject here too.
  document.getElementById('plan-approval-footer')?.remove();
  if (currentWaiting?.kind === 'plan' && isWaitingAnswerable() && _planSessionId === currentSessionId) {
    const controls = document.createElement('div');
    controls.id = 'plan-approval-footer';
    controls.innerHTML = planApprovalControlsHtml('plan-modal-reject-feedback');
    document.querySelector('#plan-modal .modal-footer').prepend(controls);
  }
  syncPlanPaneBtn();
  if (_planSessionId && _planSessionId !== paneSessionId()) fetchPaneLayout(_planSessionId);
  document.getElementById('plan-modal').classList.add('visible');
  mountPlanReview();
  const keyHandler = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (reviewPopMode) return closeReviewPop();
      closePlanModal();
      document.removeEventListener('keydown', keyHandler, true);
    }
  };
  document.addEventListener('keydown', keyHandler, true);
}

function mountPlanReview() {
  if (!_pendingPlanPath || !_planSessionId) return;
  mountReview({
    contentEl: document.getElementById('plan-modal-body'),
    panelEl: document.getElementById('plan-review-panel'),
    hostEl: document.querySelector('#plan-modal .modal'),
    source: { kind: 'file', label: pathBasename(_pendingPlanPath), path: _pendingPlanPath },
    sessionId: _planSessionId,
    onSent: closePlanModal,
  });
}

function closePlanModal() {
  unmountReview(document.getElementById('plan-review-panel'));
  hideModalOverlay('plan-modal');
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function openPlanInEditor() {
  if (!_planSessionId) return;
  postAndToast(apiPath`/api/sessions/${_planSessionId}/plan/open`, {}, 'in editor');
}

function openFolderInEditor(folder, file) {
  const body = {};
  if (folder) body.folder = folder;
  if (file) body.file = file;
  postAndToast('/api/open-folder', body, 'folder');
}

// Opens the app in a pane of `sid` and brings the pane into view. With no session, or `pane: false`
// (a Shift-click), the hub switches to the app's tab instead.
async function openAppAction(action, params, sid, { pane = true, label }) {
  if (!sid || !pane) return hub.invoke(action, params);
  const { url } = await hub.invoke(action, params, { open: 'pane' });
  if (!url) return;
  const onScreen = await postPane(sid, { target: url, title: label });
  if (onScreen !== null) revealPane(sid, onScreen);
}

function openCost(sid, { agent, pane } = {}) {
  const opts = { pane, label: 'Cost' };
  if (sid && agent && hub.can('agent.cost')) return openAppAction('agent.cost', { session: sid, agent }, sid, opts);
  return openAppAction('session.cost', sid ? { session: sid } : {}, sid, opts);
}

function openProjectApp(action, label, sid, { pane } = {}) {
  const project = sessions.find((s) => s.id === sid)?.project;
  return openAppAction(action, project ? { project } : {}, sid, { pane, label });
}
const openMarketplace = (sid, opts) => openProjectApp('project.plugins', 'Marketplace', sid, opts);
const openMemory = (sid, opts) => openProjectApp('project.memory', 'Memory', sid, opts);

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function openAppForInfoModal(open, e) {
  closeTeamModal();
  open(_infoModalSessionId, { pane: !e.shiftKey });
}

//#endregion

//#region TOOL_STATS_MODAL
let _toolStatsSortCol = 'count';
let _toolStatsSortDir = 'desc';
let _toolStatsData = null;

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function showToolStatsModal(sessionId) {
  if (!sessionId) return;
  const body = document.getElementById('tool-stats-modal-body');
  body.innerHTML = '<div class="modal-status">Loading…</div>';
  document.getElementById('tool-stats-modal').classList.add('visible');

  getJson(apiPath`/api/sessions/${sessionId}/tool-stats`).then((data) => {
    if (!data) {
      body.innerHTML = '<div class="modal-status">Failed to load tool statistics.</div>';
      return;
    }
    _toolStatsSortCol = 'count';
    _toolStatsSortDir = 'desc';
    _toolStatsData = data;
    body.innerHTML = renderToolStatsBody(data);
  });
}

function renderToolStatsBody(data) {
  const { totalCalls, uniqueTools, totalFailed, totalRejected, tools } = data;

  const summary = `
    <div class="tool-stats-summary">
      <div class="tool-stats-chip"><span class="tool-stats-chip-val">${totalCalls}</span><span class="tool-stats-chip-lbl">Total calls</span></div>
      <div class="tool-stats-chip"><span class="tool-stats-chip-val">${uniqueTools}</span><span class="tool-stats-chip-lbl">Unique tools</span></div>
      <div class="tool-stats-chip"><span class="tool-stats-chip-val${totalFailed > 0 ? ' failed' : ''}">${totalFailed}</span><span class="tool-stats-chip-lbl">Failed</span></div>
      <div class="tool-stats-chip"><span class="tool-stats-chip-val${totalRejected > 0 ? ' rejected' : ''}">${totalRejected}</span><span class="tool-stats-chip-lbl">Rejected</span></div>
    </div>`;

  if (!tools?.length) {
    return (
      summary +
      '<div class="modal-empty" style="color:var(--text-tertiary)">No tool calls recorded in this session.</div>'
    );
  }

  const sorted = [...tools].sort((a, b) => {
    if (_toolStatsSortCol === 'name')
      return _toolStatsSortDir === 'asc' ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name);
    return _toolStatsSortDir === 'asc'
      ? a[_toolStatsSortCol] - b[_toolStatsSortCol]
      : b[_toolStatsSortCol] - a[_toolStatsSortCol];
  });
  const arrow = (col) => (col === _toolStatsSortCol ? (_toolStatsSortDir === 'asc' ? ' ▲' : ' ▼') : '');

  const table = `<table class="tool-stats-table">
    <thead><tr>
      <th onclick="toolStatsSortBy('name')">Tool${arrow('name')}</th>
      <th onclick="toolStatsSortBy('count')">Calls${arrow('count')}</th>
      <th onclick="toolStatsSortBy('success')">✓ Success${arrow('success')}</th>
      <th onclick="toolStatsSortBy('failed')">✗ Failed${arrow('failed')}</th>
      <th onclick="toolStatsSortBy('rejected')">⊘ Rejected${arrow('rejected')}</th>
      <th onclick="toolStatsSortBy('impact')" title="Share of total tool output by character count">Impact${arrow('impact')}</th>
    </tr></thead>
    <tbody>${sorted
      .map(
        (t) => `<tr>
      <td class="tool-name">${escapeHtml(t.name)}</td>
      <td>${t.count}</td>
      <td>${t.success > 0 ? `<span class="badge-success">${t.success}</span>` : '—'}</td>
      <td>${t.failed > 0 ? `<span class="badge-failed">${t.failed}</span>` : '—'}</td>
      <td>${t.rejected > 0 ? `<span class="badge-rejected">${t.rejected}</span>` : '—'}</td>
      <td class="impact-cell">${
        t.impact != null
          ? `<div class="impact-cell-inner"><div class="impact-bar-wrap"><div class="impact-bar-fill" style="width:${t.impact}%"></div></div><span class="impact-pct">${t.impact < 1 ? '<1' : t.impact}%</span></div>`
          : '—'
      }</td>
    </tr>`,
      )
      .join('')}</tbody>
  </table>`;

  return summary + table;
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function toolStatsSortBy(col) {
  if (_toolStatsSortCol === col) {
    _toolStatsSortDir = _toolStatsSortDir === 'asc' ? 'desc' : 'asc';
  } else {
    _toolStatsSortCol = col;
    _toolStatsSortDir = col === 'name' ? 'asc' : 'desc';
  }
  if (!_toolStatsData) return;
  const body = document.getElementById('tool-stats-modal-body');
  body.innerHTML = renderToolStatsBody(_toolStatsData);
}

function closeToolStatsModal() {
  document.getElementById('tool-stats-modal').classList.remove('visible');
}
//#endregion

//#region OWNER_FILTER
function updateOwnerFilter() {
  const bar = document.getElementById('owner-filter-bar');
  const select = document.getElementById('owner-filter');

  const session = sessions.find((s) => s.id === currentSessionId);
  if (!session?.isTeam) {
    bar.classList.remove('visible');
    return;
  }

  bar.classList.add('visible');
  const owners = [
    ...new Set(
      currentTasks
        .filter((t) => !isInternalTask(t))
        .map((t) => t.owner)
        .filter(Boolean),
    ),
  ].sort();
  select.innerHTML =
    '<option value="">All Members</option>' +
    owners
      .map((o) => {
        const c = getOwnerColor(o);
        return `<option value="${escapeHtml(o)}" style="color:${c.color};background:${c.bg}"${o === ownerFilter ? ' selected' : ''}>${escapeHtml(o)}</option>`;
      })
      .join('');
  const current = ownerFilter ? getOwnerColor(ownerFilter) : null;
  select.style.color = current ? current.color : '';
  select.style.backgroundColor = current ? current.bg : '';
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function filterByOwner(value) {
  ownerFilter = value;
  const select = document.getElementById('owner-filter');
  const c = value ? getOwnerColor(value) : null;
  select.style.color = c ? c.color : '';
  select.style.backgroundColor = c ? c.bg : '';
  updateUrl();
  renderKanban();
}

//#endregion

//#region PANES
// Layouts come from /api/panes and `pane:changed` (the pane contract, lib/panes.js). Every write
// bumps the layout's rev and the event carries the whole layout, so a copy is replaced only by
// a higher rev: the echo of this tab's own write and a late GET both lose to what it holds.
// Which tab is on screen is this browser tab's own state, never the server's.
const PANE_EMPTY_LAYOUT = { panes: [] };
const paneLayouts = new Map();
let paneLayoutSid = null;

// Target → whether the server's probe found it frameable, kept for the page's life; a reload asks again.
const paneFraming = new Map();

// Every origin above a pane's frame. Firefox has no ancestorOrigins, so under the hub there it
// names the board only; a refused frame then shows the browser's own error.
function paneAncestors() {
  return [location.origin, ...(location.ancestorOrigins || [])];
}

function paneFrameable(pane) {
  return pane.kind !== 'url' || paneFraming.get(pane.target) !== false;
}

// allow-scripts with allow-same-origin on the board's or the hub's origin would lift the sandbox.
// The server refuses the board's own names, but under the hub the page is served from the
// hub's proxy port, which only the page knows. Any loopback name reaches the same port.
const PANE_LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function paneOwnOrigin(pane) {
  if (pane.kind !== 'url') return false;
  const u = new URL(pane.target);
  const loopback = PANE_LOOPBACK.has(u.hostname);
  return paneAncestors().some((origin) => {
    const a = new URL(origin);
    const host = a.hostname === u.hostname || (loopback && PANE_LOOPBACK.has(a.hostname));
    return a.protocol === u.protocol && a.port === u.port && host;
  });
}

async function probePaneFraming(sid, pane) {
  const q = new URLSearchParams({ ancestors: paneAncestors().join(',') });
  const { frameable } = await paneRequest('GET', `${apiPath`/api/panes/${sid}/${pane.id}/framing`}?${q}`);
  if (typeof frameable === 'boolean') paneFraming.set(pane.target, frameable);
  return frameable;
}

function paneLayout(sid) {
  return paneLayouts.get(sid) || PANE_EMPTY_LAYOUT;
}

// The session's add-ons in a tab, then its panes, in the default order. The two lists load apart. An
// add-on that is selected or split stands in as `loading` until its list is here, so a late list drops
// neither the selection nor the split.
function tabList(sid) {
  const { panes, row } = paneLayout(sid);
  const addons = addonItems(sid, 'pane');
  if (!addonsLoaded(sid)) {
    const wanted = [lastPaneId(sid), ...(row?.splits || []).flatMap((p) => [p.l, p.r])];
    for (const id of new Set(wanted.filter(isAddonId))) {
      if (!addons.some((a) => a.id === id)) {
        addons.push({ id, kind: 'url', title: 'Loading…', target: '', addon: true, loading: true });
      }
    }
  }
  return [...addons, ...panes];
}

// Session id -> the changes of its tab row that the server has not confirmed yet. The page shows the saved row
// with these on top, and keeps no other copy of it.
const rowChanges = new Map();
const rowSends = new Map();

function tabRow(sid, list = tabList(sid)) {
  const tabs = {
    ids: defaultTabs(list.map((p) => p.id)),
    hidden: hasTerminalTab() ? [] : ['terminal'],
  };
  const row = (rowChanges.get(sid) || []).reduce((r, c) => changeRow(r, tabs, c) ?? r, paneLayout(sid).row);
  return openRow(row, tabs);
}

// The tabs without Board and Terminal, in the order of the row.
function tabPanes(sid) {
  const list = tabList(sid);
  const byId = new Map(list.map((p) => [p.id, p]));
  return tabRow(sid, list).order.flatMap((id) => byId.get(id) || []);
}

// Shows the change at once and drops it when `send` has answered. `send` starts in the same tick.
async function withRowChange(sid, change, send) {
  rowChanges.set(sid, [...(rowChanges.get(sid) || []), change]);
  const res = await send();
  if (res.layout) applyPaneLayout(sid, res.layout);
  holdTab(sid, () => {
    const rest = rowChanges.get(sid).filter((c) => c !== change);
    if (rest.length) rowChanges.set(sid, rest);
    else rowChanges.delete(sid);
  });
  if (res.error && sid === paneSessionId()) syncTabs();
  return res;
}

// A kind of change in tab-order.js. The changes of a session go out one after another, in the order they were made.
async function changeTabRow(sid, change) {
  const sent = Promise.resolve(rowSends.get(sid)).then(() =>
    paneRequest('POST', apiPath`/api/panes/${sid}/row`, change),
  );
  rowSends.set(sid, sent);
  const { error } = await withRowChange(sid, change, () => sent);
  if (rowSends.get(sid) === sent) rowSends.delete(sid);
  if (error) showToast(error, 'error');
}

// Keeps the selected tab while `change` puts it in a split with the terminal or takes it out of one. Before the first
// layout, a terminal on screen can be a split that is not known yet, so nothing is held then.
function holdTab(sid, change) {
  const known = paneLayouts.has(sid) || !wantsTerminalFor(sid);
  const selected = activeTabId(sid);
  const beside = () => {
    const pair = pairOf(sid, 'terminal');
    return pair && partnerIn(pair, 'terminal');
  };
  const was = beside();
  change();
  if (known && beside() !== was && paneTabIds(sid).includes(selected)) setActiveTab(sid, selected);
}

function leaveGoneTab(sid) {
  const active = getActivePaneId(sid);
  if (active === 'board' || tabPanes(sid).some((p) => p.id === active)) return;
  if (isAddonId(active) || paneLayouts.has(sid)) leaveTab(sid, active);
}

function applyPaneLayout(sid, layout) {
  const held = paneLayouts.get(sid);
  if (!layout || (held && layout.rev <= held.rev)) return;
  const groups = held ? getPaneGroups(sid) : [];
  holdTab(sid, () => {
    paneLayouts.set(sid, layout);
    leaveGoneTab(sid);
  });
  openGrownGroups(sid, groups);
  const targets = new Map(layout.panes.map((p) => [p.id, p.target]));
  for (const p of held?.panes || []) {
    if (targets.get(p.id) !== p.target) unmountPane(sid, p.id);
  }
  if (sid === dockSid) renderDockRail();
  if (sid === previewSessionId) syncPreviewPaneBtn();
  if (sid === _planSessionId) syncPlanPaneBtn();
  if (sid !== paneSessionId()) return;
  syncMsgDetailPaneBtn();
  syncTerminal();
}

async function fetchPaneLayout(sid) {
  const layout = await getJson(apiPath`/api/panes/${sid}`);
  if (layout) applyPaneLayout(sid, layout);
}

function refetchPaneLayout() {
  const sid = paneSessionId();
  if (sid) fetchPaneLayout(sid);
}

async function paneRequest(method, path, body) {
  try {
    const r = await api(path, { method, body });
    const data = await r.json().catch(() => ({}));
    return r.ok ? data : { error: data.error || `${method} failed (${r.status})`, code: data.code };
  } catch {
    return { error: 'The board is not reachable', code: 'network' };
  }
}

// Per-session pane state, {[sessionId]: value} in recency order; sessionStorage unless the caller passes `store`.
const PANE_STATE_CAP = 20;

function loadPaneState(key, area = tabStore) {
  const map = area.readJson(key);
  return map && typeof map === 'object' ? map : {};
}

// Puts `sid` last, so the cap drops the least recent session. A null value removes it.
function savePaneState(key, map, sid, value, area = tabStore) {
  delete map[sid];
  if (value != null) map[sid] = value;
  const capped = Object.fromEntries(Object.entries(map).slice(-PANE_STATE_CAP));
  area.writeJson(key, capped);
  return capped;
}

// {[sessionId]: paneId}.
const PANE_ACTIVE_KEY = 'pane-active';
let paneActive = loadPaneState(PANE_ACTIVE_KEY);

const lastPaneId = (sid) => paneActive[sid] || 'board';

// The board or a pane, also while the terminal is selected: then the tab beside it, else the tab it covers.
function getActivePaneId(sid) {
  const pair = pairOf(sid, 'terminal');
  return pair && wantsTerminalFor(sid) ? partnerIn(pair, 'terminal') : lastPaneId(sid);
}

// The selected tab, which can be the Terminal tab.
function activeTabId(sid) {
  if (!hasTerminalTab() || !wantsTerminalFor(sid)) return getActivePaneId(sid);
  // The row tells whether a split is on screen, and until it is here the last tab on screen is the best answer.
  if (!paneLayouts.has(sid)) return tabHistory[sid]?.at(-1) ?? 'terminal';
  const pair = pairOf(sid, 'terminal');
  return pair ? focusedTabOf(sid, pair) : 'terminal';
}

const terminalSelected = () => wantsTerminal() && (!hasTerminalTab() || activeTabId(currentSessionId) === 'terminal');
const terminalCovers = () => wantsTerminal() && !pairOf(currentSessionId, 'terminal');

// With the Terminal tab, the terminal is on screen exactly when the selected tab is it or is split with it.
function setActiveTab(sid, id) {
  if (id !== 'terminal') setActivePaneId(sid, id);
  if (hasTerminalTab()) {
    const pair = id === 'terminal' ? null : pairOf(sid, id);
    const beside = !!pair && !!splitSideOf(pair, 'terminal');
    // Showing the terminal of a session that has none starts Claude, which only a pick of Terminal may do.
    setTerminalMode(sid, id === 'terminal' || (beside && (wantsTerminalFor(sid) || runningTerminals.has(sid))));
  }
  noteTab(sid, id);
}

// {[sessionId]: tab ids in the order they were last selected, the newest last}. It tells the focused side of a
// split and the tab a group goes back to.
const TAB_HISTORY_KEY = 'tab-history';
const TAB_HISTORY_CAP = 20;
let tabHistory = loadPaneState(TAB_HISTORY_KEY);

function noteTab(sid, id) {
  const seen = tabHistory[sid] || [];
  if (seen.at(-1) === id) return;
  const next = [...seen.filter((t) => t !== id), id].slice(-TAB_HISTORY_CAP);
  tabHistory = savePaneState(TAB_HISTORY_KEY, tabHistory, sid, next);
}

const lastSeenTab = (sid, ids) => tabHistory[sid]?.findLast((t) => ids.includes(t));
const focusedTabOf = (sid, { l, r }) => lastSeenTab(sid, [l, r]) ?? l;

// Selects the tab that was on screen before `id`, which closes. A terminal on screen stays there.
function leaveTab(sid, id) {
  const panes = tabPanes(sid);
  const isOpen = (t) =>
    t !== id && (t === 'terminal' ? runningTerminals.has(sid) : t === 'board' || panes.some((p) => p.id === t));
  const seen = (tabHistory[sid] || []).filter(isOpen);
  tabHistory = savePaneState(TAB_HISTORY_KEY, tabHistory, sid, seen);
  const tabs = paneTabIds(sid).filter((t) => t !== 'terminal');
  const i = tabs.indexOf(id);
  const beside = i < 0 ? 'board' : tabs[i + 1] || tabs[i - 1];
  const under = seen.findLast((t) => t !== 'terminal') || beside;
  setActivePaneId(sid, under);
  if (wantsTerminalFor(sid)) return;
  if (seen.at(-1) !== 'terminal') setActiveTab(sid, under);
  else if (hasTerminalTab()) setActiveTab(sid, 'terminal');
  else setTerminalMode(sid, true);
}

// A split with the terminal stays saved when the terminal ends or the style changes to Quake. It only hides here:
// the view goes to the other side, and showTerminalSplit brings the split back.
function leaveTerminalSplit(sid) {
  const beside = pairOf(sid, 'terminal') && getActivePaneId(sid);
  setTerminalMode(sid, false);
  if (beside) setActivePaneId(sid, beside);
}

function showTerminalSplit(sid) {
  const pair = hasTerminalTab() && !wantsTerminalFor(sid) && pairOf(sid, 'terminal');
  if (!pair || !splitSideOf(pair, lastPaneId(sid))) return;
  setActiveTab(sid, lastPaneId(sid));
  if (sid === paneSessionId()) syncTerminal();
}

function syncTabs() {
  if (hasTerminalTab()) syncTerminal();
  else syncPanes();
}

function setActivePaneId(sid, id) {
  if (lastPaneId(sid) === id) return;
  paneActive = savePaneState(PANE_ACTIVE_KEY, paneActive, sid, id === 'board' ? null : id);
  openGroupOf(sid, id);
}

// The split on screen is the one that holds the active tab. Clicks never change a split; only the split keys, drags
// and `pane show` do.
const PANE_SPLIT_RATIO_KEY = 'pane-split-ratio';
const clampSplitRatio = (r) => Math.min(0.85, Math.max(0.15, r));
let paneSplitRatio = clampSplitRatio(Number.parseFloat(store.getItem(PANE_SPLIT_RATIO_KEY)) || 0.5);

const paneTabIds = (sid) => tabRow(sid).order;
const getPanePairs = (sid) => tabRow(sid).splits;
const partnerIn = (pair, id) => pair[otherSide(splitSideOf(pair, id))];
const pairOf = (sid, id) => getPanePairs(sid).find((p) => splitSideOf(p, id)) || null;

function getPaneSplit(sid) {
  const pair = pairOf(sid, getActivePaneId(sid));
  return pair && splitSideOf(pair, 'terminal') && !wantsTerminalFor(sid) ? null : pair;
}

// Terminal is a step for the keys only while a terminal runs, because its tab else starts Claude.
const isIdleTerminal = (sid, id) => id === 'terminal' && !runningTerminals.has(sid);

// Tabs that are not in a split, plus `id`. A split with a terminal that does not run is not on screen.
function freePaneTabs(sid, id) {
  const pairs = getPanePairs(sid).filter((p) => !splitSideOf(p, 'terminal') || !isIdleTerminal(sid, 'terminal'));
  return paneTabIds(sid).filter((t) => t === id || !(isIdleTerminal(sid, t) || pairs.some((p) => splitSideOf(p, t))));
}

// The free tab before it, else the one after it. The terminal takes the tab it covers.
function neighborPair(sid, id) {
  let free = freePaneTabs(sid, id);
  const covered = getActivePaneId(sid);
  if (id === 'terminal' && free.includes(covered)) free = free.filter((t) => t === id || t === covered);
  const i = free.indexOf(id);
  if (i < 0 || free.length < 2) return null;
  return i > 0 ? { l: free[i - 1], r: id } : { l: id, r: free[1] };
}

// {[sessionId]: ids of the groups that are collapsed}, in every window of this browser. The groups are in the tab row.
const CLOSED_GROUPS_KEY = 'pane-closed-groups';
let closedGroups = loadPaneState(CLOSED_GROUPS_KEY, store);

const withClosed = (sid, groups) => groups.map((g) => ({ ...g, closed: !!closedGroups[sid]?.includes(g.id) }));
const getPaneGroups = (sid) => withClosed(sid, tabRow(sid).groups);

function setGroupClosed(sid, groupId, closed) {
  if (!!closedGroups[sid]?.includes(groupId) === closed) return;
  // Another window can have saved the map since.
  const map = loadPaneState(CLOSED_GROUPS_KEY, store);
  const live = getPaneGroups(sid).map((g) => g.id);
  const ids = (map[sid] || []).filter((id) => id !== groupId && live.includes(id));
  if (closed) ids.push(groupId);
  closedGroups = savePaneState(CLOSED_GROUPS_KEY, map, sid, ids.length ? ids : null, store);
}

// A selected tab shows, so its group expands.
function openGroupOf(sid, id) {
  if (!closedGroups[sid]) return;
  const pair = pairOf(sid, id);
  const group = groupOfTabs(getPaneGroups(sid), pair ? [pair.l, pair.r] : [id]);
  if (group) setGroupClosed(sid, group.id, false);
}

// A group that got a tab, such as from `pane add --group` or another window, expands to show it.
function openGrownGroups(sid, was) {
  for (const { id, ids } of was) {
    const now = getPaneGroups(sid).find((g) => g.id === id);
    if (now?.closed && now.ids.some((t) => !ids.includes(t))) setGroupClosed(sid, id, false);
  }
}

function paneStripStops(sid) {
  const row = tabRow(sid);
  return rowStops({ ...row, groups: withClosed(sid, row.groups) });
}

const paneStripItems = (sid) => paneStripStops(sid).flatMap((s) => s.items);

// The items a click or a key can reach: a collapsed group hides its tabs.
const isOpenItem = (it) => !it.group?.closed;
const openStripItems = (sid) => paneStripItems(sid).filter(isOpenItem);

function unpairPanes(sid, pair, keep) {
  const last = getActivePaneId(sid);
  unsplitTab(sid, pair.l);
  if (keep === 'terminal') setActivePaneId(sid, last);
  if (keep) setActiveTab(sid, keep);
  syncTabs();
}

// Returns false when the panes are not on screen, so the key keeps its other meaning.
function togglePaneSplit() {
  const sid = paneSessionId();
  if (!sid || (wantsTerminal() && !hasTerminalTab())) return false;
  const active = activeTabId(sid);
  const split = shownPaneSplit();
  if (split) {
    unpairPanes(sid, split, active);
    return true;
  }
  const pair = neighborPair(sid, active);
  if (!pair) {
    showToast(tabPanes(sid).length ? 'No free tab to split with' : 'Add a pane to split the board with');
    return true;
  }
  changeTabRow(sid, { kind: 'split', ...pair });
  setActiveTab(sid, active);
  syncTabs();
  if (splitPaneFrameFocused()) focusFrame(document.activeElement);
  return true;
}

function shownPaneSplit() {
  const sid = paneSessionId();
  return sid && !terminalCovers() && getPaneSplit(sid);
}

function focusPaneSide(side) {
  const sid = paneSessionId();
  const split = shownPaneSplit();
  if (!split) return false;
  if (activeTabId(sid) !== split[side]) {
    setActiveTab(sid, split[side]);
    syncPanes();
  }
  return true;
}

function dropPaneOnSide(id, side) {
  const sid = paneSessionId();
  if (!sid) return;
  const split = shownPaneSplit();
  const other = otherSide(side);
  const shownId = activeTabId(sid);
  let partner;
  if (split) partner = split[other] === id ? split[side] : split[other];
  else if (shownId !== id) partner = shownId;
  else {
    const pair = neighborPair(sid, id);
    partner = pair && partnerIn(pair, id);
  }
  if (!partner) return;
  changeTabRow(sid, { kind: 'split', [side]: id, [other]: partner });
  setActiveTab(sid, id);
  syncTabs();
}

// Shows the split of the tab and `partner`, which stays selected when it was.
function selectBeside(sid, id, partner, selected) {
  setActivePaneId(sid, id);
  setActiveTab(sid, selected === partner ? partner : id);
}

const unsplitTab = (sid, id) => pairOf(sid, id) && changeTabRow(sid, { kind: 'unsplit', id });

// Quake style has no split with the terminal, so there the tab shows alone.
function placeTab(sid, id, beside) {
  if (beside && (beside !== 'terminal' || hasTerminalTab())) changeTabRow(sid, { kind: 'beside', id, beside });
  else unsplitTab(sid, id);
}

const PANE_FRAME_LIMIT = 3;
const PANE_URL_SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads';
const PANE_ICONS = {
  board:
    '<svg class="kind" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 5v14"/><path d="M12 5v8"/><path d="M18 5v11"/></svg>',
  url: '<svg class="kind" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"/></svg>',
  file: '<svg class="kind" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>',
  message:
    '<svg class="kind" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
  scratchpad:
    '<svg class="kind" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
  shell:
    '<svg class="kind" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
  warning:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12" y2="17"/></svg>',
};
// Map order is recency: the first entry is the one evicted. Keys are `${sessionId}/${paneId}`,
// and the limit spans sessions, so a session switch cannot pile up frames.
// An add-on's key names no session, so a session switch that keeps its URL keeps its page.
const paneFrames = new Map();
const ADDON_VIEW = 'addon';
const paneViewKey = (sid, id) => `${isAddonId(id) ? ADDON_VIEW : sid}/${id}`;
// Entries go with their view, in mountPane's eviction and unmountPane.
const shellFrames = new Map();
const shellDrawer = { frame: null, back: null };
const paneReviews = new WeakMap();
// Off-screen views whose file changed; they reload when shown.
const stalePaneViews = new WeakSet();
const paneReloads = new Map();
const paneViews = document.getElementById('pane-views');
const paneSplitBox = document.getElementById('pane-split');
const paneDivider = document.getElementById('pane-divider');
const paneDrop = document.getElementById('pane-drop');
const paneSplitBtn = document.getElementById('pane-split-btn');
const paneBoard = document.getElementById('board-side');
const terminalPane = document.getElementById('terminal-pane');
const railBox = document.getElementById('rail-box');
const paneLog = document.getElementById('message-panel');
const paneLogHome = { parent: paneLog.parentNode, next: paneLog.nextSibling };
const paneTabs = document.getElementById('pane-tabs');
const panePin = document.getElementById('pane-pin');
const paneStrip = document.getElementById('pane-strip');
const panePop = document.getElementById('pane-pop');
const panePopInput = document.getElementById('pane-pop-input');
const panePopDocs = document.getElementById('pane-pop-docs');
const panePopDetect = document.getElementById('pane-pop-detect');
let paneTabsHtml = '';
let paneDragId = null;
applyAgentFooterCollapsed();

function paneSessionId() {
  return viewMode === 'session' ? currentSessionId : null;
}

function activePane(sid) {
  const id = getActivePaneId(sid);
  return tabPanes(sid).find((p) => p.id === id) || null;
}

let splitKeysClaimed = false;

function syncPanes() {
  const sid = paneSessionId();
  if (sid !== paneLayoutSid) {
    paneLayoutSid = sid;
    // The row comes with the layout, so no tab shows in a place that it leaves a moment later.
    paneStrip.classList.toggle('waiting', !!sid && !paneLayouts.has(sid));
    if (sid) {
      fetchPaneLayout(sid).then(() => {
        if (sid === paneLayoutSid) paneStrip.classList.remove('waiting');
      });
      loadAddons(sid);
    }
  }
  const layout = sid ? paneLayout(sid) : null;
  const pane = sid ? activePane(sid) : null;
  const split = sid ? getPaneSplit(sid) : null;
  if (sid) noteTab(sid, terminalSelected() ? 'terminal' : getActivePaneId(sid));
  sessionView.classList.toggle('has-panes', !!layout);
  const boardSide = split ? splitSideOf(split, 'board') : null;
  const terminalSide = split ? splitSideOf(split, 'terminal') : null;
  sessionView.classList.toggle('pane-mode', split ? !boardSide : !!pane);
  sessionView.classList.toggle('split-mode', !!split);
  const term = terminalCovers();
  if (splitKeysClaimed !== (!!split && !term)) {
    splitKeysClaimed = !splitKeysClaimed;
    pushTerminalClaims();
  }
  sessionView.classList.toggle('terminal-mode', term);
  if (wantsTerminal()) terminalFinish.delete(sid);
  const inTerminal = terminalSelected();
  const besideTerminal = !!terminalSide && inTerminal;
  if (!layout || (term && !hasTerminalTab())) closePanePop();
  // key → side ('' unsplit). The focused side mounts last, so the frame limit evicts it last.
  const sides = new Map();
  if (split) {
    const focusSide = besideTerminal ? terminalSide : splitSideOf(split, pane?.id || 'board');
    for (const side of [otherSide(focusSide), focusSide]) {
      if (side !== boardSide && side !== terminalSide) sides.set(mountPane(sid, paneById(split[side])), side);
    }
    applySplitRatio();
  } else if (pane) {
    sides.set(mountPane(sid, pane), '');
  }
  const focusKey = pane && !besideTerminal ? paneViewKey(sid, pane.id) : null;
  for (const el of paneViews.children) {
    const side = sides.get(el.dataset.key);
    el.classList.toggle('on', side !== undefined);
    markPaneSide(el, side, el.dataset.key === focusKey);
    if (paneLineWanted.size && side !== undefined) applyPaneLine(el);
    restorePaneFrameScroll(el, side !== undefined && !term);
  }
  const boardWasSplit = boardInSplit();
  markPaneSide(paneBoard, boardSide, !!boardSide && !pane && !besideTerminal);
  markPaneSide(terminalPane, terminalSide, besideTerminal);
  if (boardWasSplit !== !!boardSide) applyAgentFooterCollapsed();
  placeSessionLog(term ? null : boardSide);
  // Off screen, a framed page keeps focus and takes keys the user aims at the board.
  const focused = document.activeElement;
  if (paneViews.contains(focused) && (term || !focused.closest('.pane-view.on'))) focused.blur();
  syncPaneReview();
  syncShowCard();
  if (!layout) return;
  for (const b of document.querySelectorAll('.pane-tool')) b.hidden = !pane || inTerminal;
  paneSplitBtn.disabled = !hasTerminalTab() && (!tabPanes(sid).length || term);
  const splitShown = !!split && !term;
  paneSplitBtn.classList.toggle('on', splitShown);
  paneSplitBtn.setAttribute('aria-pressed', String(splitShown));
  paneSplitBtn.title = splitShown
    ? 'Unsplit (|)'
    : term && hasTerminalTab()
      ? 'Split with the last tab'
      : 'Split with the tab before it (|)';
  renderPaneTabs(sid);
}

// With the board in a split, the session log docks in the board's side instead of the window.
function placeSessionLog(boardSide) {
  const parent = boardSide ? paneSplitBox : paneLogHome.parent;
  if (paneLog.parentNode !== parent) {
    const content = document.getElementById('message-panel-content');
    const top = content.scrollTop;
    parent.insertBefore(paneLog, boardSide ? null : paneLogHome.next);
    content.scrollTop = top;
  }
  paneLog.classList.toggle('log-l', boardSide === 'l');
  paneLog.classList.toggle('log-r', boardSide === 'r');
}

function markPaneSide(el, side, focused) {
  el.classList.toggle('side-l', side === 'l');
  el.classList.toggle('side-r', side === 'r');
  el.classList.toggle('pane-focus', focused);
}

const paneLabel = (p) => (p.kind === 'message' ? p.title : p.kind === 'shell' ? p.cwd || 'Shell' : p.target);

function paneMenuLabel(pane, label) {
  const cut =
    pane.kind !== 'url' && pane.kind !== 'message' ? Math.max(label.lastIndexOf('/'), label.lastIndexOf('\\')) + 1 : 0;
  if (!cut || cut === label.length) {
    return `<div class="pane-menu-label" title="${escapeHtml(label)}">${escapeHtml(label)}</div>`;
  }
  return `<div class="pane-menu-label pane-menu-path" title="${escapeHtml(label)}"><span class="pane-menu-dir">&lrm;${escapeHtml(label.slice(0, cut))}&lrm;</span><span class="pane-menu-name">${escapeHtml(label.slice(cut))}</span></div>`;
}

const hasTerminalTab = () => sessionView.classList.contains('terminal-tab') && terminalAvailable();

let paneStopCount = 0;

function renderPaneTabs(sid) {
  const stops = paneStripStops(sid);
  // The terminal hands back only the number keys that have a tab.
  if (paneStopCount !== stops.length) {
    paneStopCount = stops.length;
    pushTerminalClaims();
  }
  // A rebuild mid-drag removes the dragged tab, and then no dragend fires. Mid-rename it drops the input.
  if (paneDragId || stripRename) return;
  const active = activeTabId(sid);
  const shown = shownPaneSplit();
  const state = (id) => (active === id ? ' on' : shown && splitSideOf(shown, id) ? ' shown' : '');
  const tab = (id, cls, inner, tip) =>
    `<div class="pane-tab ${escapeHtml(cls)}${state(id)}" role="tab" draggable="true" data-pane="${escapeHtml(id)}" title="${escapeHtml(tip)}">${inner}</div>`;
  const byId = new Map(tabPanes(sid).map((p) => [p.id, p]));
  const tabHtml = (id) => {
    if (id === 'board') {
      return tab(
        'board',
        'pinned',
        `${PANE_ICONS.board}<span class="pane-title">Board</span><span class="pin-meta">${currentTasks.length}</span>`,
        'Board',
      );
    }
    if (id === 'terminal') {
      const running = runningTerminals.has(sid);
      const mark = terminalMark(sid);
      return tab(
        'terminal',
        running ? 'pinned' : 'pinned idle',
        `${mark ? `<span class="kind tab-mark ${escapeHtml(mark)}">${TERMINAL_MARKS[mark]}</span>` : PANE_ICONS.shell}<span class="pane-title">Terminal</span>`,
        terminalTabTip(sid),
      );
    }
    const p = byId.get(id);
    if (p.addon) {
      return tab(
        id,
        '',
        `<span class="kind addon-glyph">${addonIconHtml(p)}</span><span class="pane-title">${escapeHtml(p.title)}</span>`,
        p.loading ? p.title : `${p.title} · add-on, ${addonScopeText(p)}`,
      );
    }
    const frame = !paneFrameable(p) ? 'blocked' : paneFrames.has(`${sid}/${p.id}`) ? 'loaded' : '';
    const frameTip = frame === 'blocked' ? 'Site refuses framing' : frame ? 'Loaded' : 'Unloaded (loads on open)';
    return tab(
      p.id,
      '',
      `${PANE_ICONS[p.kind] || PANE_ICONS.file}<span class="pane-title">${escapeHtml(p.title)}</span><span class="state ${escapeHtml(frame)}" title="${escapeHtml(frameTip)}"></span><button class="pane-x" data-close="${escapeHtml(p.id)}" title="Close pane (Alt+W)" aria-label="Close pane">×</button>`,
      paneLabel(p),
    );
  };
  const itemHtml = ({ ids, pair }) =>
    pair
      ? `<div class="pane-pair${shown && splitSideOf(shown, pair.l) ? ' on' : ''}">${ids.map(tabHtml).join('<span class="pane-pair-sep"></span>')}</div>`
      : tabHtml(ids[0]);
  const groupHtml = (g, items) => {
    const n = items.flatMap((it) => it.ids).length;
    const tip = g.closed ? `Expand group (${n} tabs)` : 'Collapse group';
    const label =
      (g.name ? `<span>${escapeHtml(g.name)}</span>` : '') +
      (g.closed ? `<span class="pane-group-count">${n}</span>` : '');
    return `<div class="pane-group${g.closed ? ' closed' : ''}" style="${paneGroupStyle(g.color)}"><button class="pane-group-chip" data-group="${escapeHtml(g.id)}" title="${escapeHtml(tip)}">${label}</button>${g.closed ? '' : items.map(itemHtml).join('')}</div>`;
  };
  // Board and Terminal stay in view while they start the strip; the rest scrolls.
  const firstPane = stops.findIndex((s) => !s.items[0].ids.some(isFixedTab));
  const pinCount = firstPane < 0 ? stops.length : firstPane;
  const rest = stops.slice(pinCount);
  const pin = stops
    .slice(0, pinCount)
    .map((s) => itemHtml(s.items[0]))
    .join('');
  const html = rest.map(({ group, items }) => (group ? groupHtml(group, items) : itemHtml(items[0]))).join('');
  // syncPanes runs on every task refresh and search keystroke; skip the rebuild and the reflows.
  if (pin + html === paneTabsHtml) return;
  paneTabsHtml = pin + html;
  panePin.innerHTML = pin;
  paneTabs.innerHTML = html;
  paneTabs.querySelector('.pane-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  updateScrollFades(paneTabs);
}

// Sessions that finished while their terminal was off screen: id → 'done' or 'error'.
const terminalFinish = new Map();
const TERMINAL_MARKS = {
  working: '<span class="tab-spin"></span>',
  waiting: ICON_AGENT_WAITING,
  done: ICON_CHECKMARK,
  error:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><path d="M12 7v6"/><path d="M12 17h.01"/></svg>',
};
const TERMINAL_MARK_TIPS = {
  working: 'Working',
  waiting: 'Waiting for you',
  done: 'Finished',
  error: 'Stopped with an error',
};

function terminalMark(sid) {
  if (!runningTerminals.has(sid)) return null;
  const s = sessions.find((x) => x.id === sid);
  const state = s ? sessionState(s) : 'idle';
  return state === 'idle' ? terminalFinish.get(sid) || null : state;
}

function terminalTabTip(sid) {
  if (!runningTerminals.has(sid)) return 'Resume in terminal';
  const mark = terminalMark(sid);
  if (!mark) return 'Terminal · Shift+click for all terminals';
  const kind = mark === 'waiting' && REPORT_KIND_LABELS[reportedStatus.get(sid)?.kind];
  return `Terminal · ${TERMINAL_MARK_TIPS[mark]}${kind ? `: ${kind}` : ''} · Shift+click for all terminals`;
}

// Runs on each session update; the tip differs for each mark, so an equal tip means nothing to draw.
function syncTerminalTab() {
  const sid = paneSessionId();
  if (!sid || !hasTerminalTab()) return;
  const tab = paneStrip.querySelector('[data-pane="terminal"]');
  if (tab?.title === terminalTabTip(sid)) return;
  renderPaneTabs(sid);
}

function updateScrollFades(el) {
  const { scrollLeft, scrollWidth, clientWidth } = el;
  el.classList.toggle('fade-l', scrollLeft > 1);
  el.classList.toggle('fade-r', scrollLeft + clientWidth < scrollWidth - 1);
}

function watchScrollFades(el) {
  const update = () => updateScrollFades(el);
  el.addEventListener('scroll', update, { passive: true });
  new ResizeObserver(update).observe(el);
}

// A URL pane's page is on another origin, so its key presses never reach the board: the zoom
// keys zoom the whole window and the pane keys do nothing. The bar zooms without keys and
// says when the page has the keyboard; a click on it gives the keys back.
function paneUrlBarHtml() {
  return `<div class="pane-url-bar"><button class="icon-btn" data-pane-zoom="-0.1" title="Smaller" aria-label="Smaller">−</button><button class="icon-btn pane-zoom-val" data-pane-zoom="0" title="Reset size"></button><button class="icon-btn" data-pane-zoom="0.1" title="Larger" aria-label="Larger">+</button><button class="icon-btn pane-keys" title="The page has keyboard focus. Click to turn the board shortcuts back on">Board shortcuts off · click to turn on</button></div>`;
}

function markPaneFrameFocus() {
  const el = document.activeElement;
  const view = el?.classList.contains('pane-url-frame') ? el.parentElement : null;
  for (const v of paneViews.querySelectorAll('.pane-view.frame-focus')) v.classList.remove('frame-focus');
  view?.classList.add('frame-focus');
}

// `extra` is trusted HTML put above the button.
function paneCardHtml(title, text, button, { attr = 'data-pane-open', extra = '' } = {}) {
  const btn = button ? `<button class="btn btn-primary" ${attr}>${escapeHtml(button)}</button>` : '';
  return `<div class="pane-card"><div class="pane-card-box">${PANE_ICONS.warning}<h3>${escapeHtml(title)}</h3><p>${escapeHtml(text)}</p>${extra}${btn}</div></div>`;
}

// Returns the key of the view to show.
function mountPane(sid, pane) {
  const key = paneViewKey(sid, pane.id);
  let existing = paneFrames.get(key);
  if (existing && pane.addon && existing.dataset.target !== pane.target) {
    dropPaneView(key);
    existing = null;
  }
  if (existing) {
    paneFrames.delete(key);
    paneFrames.set(key, existing);
    if (stalePaneViews.delete(existing)) autoReloadPaneView(sid, pane, existing);
    return key;
  }
  const view = document.createElement('div');
  view.className = 'pane-view';
  view.dataset.key = key;
  if (pane.addon) Object.assign(view.dataset, { addon: pane.id, target: pane.target, run: pane.run ? '1' : '' });
  paneViews.appendChild(view);
  paneFrames.set(key, view);
  loadPaneView(sid, pane, view).then(() => {
    // Beside the terminal, a page that is still loading loses the focus again.
    const page = view.querySelector(':scope > .pane-frame:not(.pane-url-frame)');
    if (page) page.addEventListener('load', () => grantPaneFocus(view), { once: true });
    else grantPaneFocus(view);
  });
  while (paneFrames.size > PANE_FRAME_LIMIT) {
    const [oldKey, oldView] = paneFrames.entries().next().value;
    paneFrames.delete(oldKey);
    shellFrames.delete(oldView.querySelector('.pane-shell-frame'));
    oldView.remove();
  }
  return key;
}

// The card in place of a URL pane that cannot be framed, or '' when it can.
function paneBlockedHtml(pane) {
  if (paneOwnOrigin(pane)) {
    return paneCardHtml('A pane cannot show the board or the hub', pane.target, 'Open in new tab');
  }
  if (paneFrameable(pane)) return '';
  return paneCardHtml(
    `${new URL(pane.target).host} does not allow framing`,
    'The site sends X-Frame-Options or a frame-ancestors policy. The pane keeps the link with the session.',
    'Open in new tab',
  );
}

function isLoopbackUrl(url) {
  try {
    return PANE_LOOPBACK.has(new URL(url, location.href).hostname);
  } catch {
    return false;
  }
}

function paneUrlFrame(pane, className) {
  const frame = document.createElement('iframe');
  frame.className = className;
  frame.setAttribute('sandbox', PANE_URL_SANDBOX);
  // A cross-origin frame cannot write the clipboard without this; only local apps get it.
  if (isLoopbackUrl(pane.target)) frame.allow = 'clipboard-write';
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = pane.title;
  frame.src = pane.target;
  // Each load is a new page: it needs the theme and the host keys again.
  frame.addEventListener('load', () => {
    postToShowFrames(() => ({ type: `${SHOW_MSG}tokens`, tokens: showTokens() }), [frame]);
    frame.hostKeysSig = null;
    frame.hostPlainKeys = null;
    pushTerminalClaims();
  });
  return frame;
}

function mountPaneUrlFrame(pane, view) {
  const frame = paneUrlFrame(pane, 'pane-frame pane-url-frame');
  frame.addEventListener('load', () => view.classList.remove('keys-bridged'));
  view.appendChild(frame);
  view.insertAdjacentHTML('beforeend', paneUrlBarHtml());
  applyPageZoom(frame);
  return frame;
}

const paneWaitHtml = (text) =>
  `<div class="pane-card pane-wait"><div class="pane-card-box"><p>${escapeHtml(text)}</p></div></div>`;

const requestAddonStart = (id, body) => paneRequest('POST', apiPath`/api/addons/${id}/start`, body);

function portConflictHtml(pane, { port, by, error }) {
  const anyway = by ? '' : `<button class="btn" data-addon-anyway="${escapeHtml(pane.id)}">Show anyway</button>`;
  const extra = `<div class="pane-card-actions"><button class="btn btn-primary" data-addon-port="${escapeHtml(pane.id)}">Use another port</button>${anyway}</div>`;
  const text = `${pane.title} can start on another port. Drafts and settings that its page saved in the browser stay behind on port ${port}.`;
  return paneCardHtml(error, text, '', { extra });
}

document.addEventListener('click', async (e) => {
  const button = e.target.closest('[data-addon-port], [data-addon-anyway]');
  if (!button) return;
  const { addonPort, addonAnyway } = button.dataset;
  const id = addonPort || addonAnyway;
  button.disabled = true;
  const r = addonPort
    ? await paneRequest('POST', apiPath`/api/addons/${id}/port`)
    : await requestAddonStart(id, { anyway: true });
  button.disabled = false;
  if (r.error && !r.state) showToast(r.error, 'error');
  // Another port changes the address in the list, and the new list loads the page.
  if (addonPort || r.error) return;
  reloadAddonTabs((view) => view.dataset.addon === id);
  dropDockView(id);
  renderDockRail();
});

// The board starts the page's server when its port does not answer (lib/addon-runner.js). Asked on
// each load, because a server can go at any time. Resolves the failure card, or '' when the page can load.
async function startAddon(pane, retryAttr, view) {
  const r = await requestAddonStart(pane.id);
  if (view) view.serverStartedAt = r.startedAt;
  if (r.state === 'up' || r.state === 'none') return '';
  if (r.state === 'conflict') return portConflictHtml(pane, r);
  const extra = r.log ? `<p>Log: <code>${escapeHtml(r.log)}</code></p>` : '';
  return paneCardHtml(`${pane.title} did not start`, r.error || 'No answer', 'Retry', { attr: retryAttr, extra });
}

async function loadAddonView(sid, pane, view) {
  view.innerHTML = pane.loading ? paneWaitHtml(pane.title) : paneBlockedHtml(pane);
  if (view.firstChild) return;
  if (pane.run) {
    view.innerHTML = paneWaitHtml(`Starting ${pane.title}…`);
    const failed = await startAddon(pane, 'data-pane-retry', view);
    if (!view.isConnected) return;
    view.innerHTML = failed;
    if (failed) return;
  }
  mountPaneUrlFrame(pane, view).relay = { sid, id: pane.id };
}

// One on screen loads again at once, a hidden one when it shows.
function reloadAddonTabs(matches) {
  const views = [...paneFrames.values()].filter((view) => view.dataset.addon && matches(view));
  for (const view of views) dropPaneView(view.dataset.key);
  if (views.length) syncPanes();
}

// After a lost connection. A page whose server still runs stays, with what the user typed in it.
async function reloadRestartedAddons() {
  const reloadIfRestarted = async (view) => {
    if (view.querySelector('.pane-url-frame')) {
      const r = await requestAddonStart(view.dataset.addon);
      if (r.code === 'network' || (r.state === 'up' && r.startedAt === view.serverStartedAt)) return;
    }
    reloadAddonTabs((v) => v === view);
  };
  await Promise.all([...paneFrames.values()].filter((view) => view.dataset.run).map(reloadIfRestarted));
}

async function loadPaneView(sid, pane, view, scroll) {
  if (pane.addon) return loadAddonView(sid, pane, view);
  const blocked = paneBlockedHtml(pane);
  if (blocked) {
    view.insertAdjacentHTML('beforeend', blocked);
    return;
  }
  if (pane.kind === 'url') {
    const frame = mountPaneUrlFrame(pane, view);
    // Framed at once; a refusal found by the probe swaps the frame for the card.
    if ((await probePaneFraming(sid, pane)) === false) {
      frame.remove();
      loadPaneView(sid, pane, view);
      if (sid === paneSessionId()) syncPanes();
    }
    return;
  }
  if (pane.kind === 'message') {
    await loadMessagePaneView(sid, pane, view);
    return;
  }
  if (pane.kind === 'scratchpad') {
    await loadScratchpadPaneView(sid, pane, view);
    return;
  }
  if (pane.kind === 'shell') {
    loadShellPaneView(pane, view);
    return;
  }
  const data = await getJson('/api/preview', null, { query: { path: pane.target } });
  if (data?.kind === 'html') {
    // A show card's own zoom follows the text zoom (showBridge), so its frame is not .modal-zoomable.
    const [cls, doc] = pane.show
      ? ['pane-frame show-pane-frame', showSrcdoc(data.content, scroll?.y, modalZoom)]
      : ['pane-frame modal-zoomable themed-frame', themedSrcdoc(data.content, data.assetBase)];
    const frame = createPreviewFrame(cls, doc);
    frame.title = pane.title;
    frame.addEventListener('load', () => {
      if (scroll && !pane.show) postPaneScroll(frame, scroll);
    });
    view.appendChild(frame);
    attachPaneReview(view, sid, fileReviewOpts(data.path, data.kind, frame, frame));
    return;
  }
  if (data?.kind) {
    const body = appendPaneDoc(view);
    body.parentElement.dataset.path = data.path;
    renderPreviewContent(body, data.path, data.content, data.kind);
    if (data.kind === 'markdown') enablePaneTasks(body, sid, pane, view);
    attachPaneReview(view, sid, fileReviewOpts(data.path, data.kind, body, null));
    applyPaneLine(view);
    return;
  }
  const [title, text] = !data
    ? ['Preview unavailable', 'The server could not read this file.']
    : data.exists === false
      ? ['File not found', pane.target]
      : ['Nothing to preview', 'cck cannot render this file.'];
  const button = data && data.exists !== false ? 'Open in editor' : 'Try in preview';
  view.insertAdjacentHTML('beforeend', paneCardHtml(title, text, button));
}

// The pad's viewer belongs to the hub's Scratchpads app; the board asks it for the URL each time it
// mounts the view, because the app stops a viewer that no page has open.
function scratchpadOpenArgs(sid, path) {
  return { path, project: sessions.find((s) => s.id === sid)?.project || '', session: sid };
}

async function loadScratchpadPaneView(sid, pane, view) {
  const { url } = hub.can(SCRATCHPAD_OPEN)
    ? await hub.invoke(SCRATCHPAD_OPEN, scratchpadOpenArgs(sid, pane.target), { open: 'pane' })
    : {};
  if (!url) {
    view.insertAdjacentHTML(
      'beforeend',
      paneCardHtml(
        'Scratchpads app unavailable',
        'Install the Scratchpads hub app to view pads in a pane.',
        'Open in scratch viewer',
      ),
    );
    return;
  }
  mountPaneUrlFrame({ ...pane, target: url }, view);
}

// The target is the message's pin id, `type|timestamp|text`. The log holds only the latest pages,
// so a message not loaded comes from the page that ends at its timestamp.
async function findPaneMessage(sid, target) {
  const own = (list) => list.find((m) => getPinId(m) === target);
  if (sid === currentSessionId && !agentLogMode) {
    const loaded = own(currentMessages);
    if (loaded) return loaded;
  }
  const ts = Date.parse(target.split('|')[1]);
  if (Number.isFinite(ts)) {
    try {
      // Parallel tool calls share one timestamp, so the page is wider than one message.
      const page = await fetchSessionMessagesPage(sid, { before: new Date(ts + 1).toISOString(), limit: 50 });
      const found = page && own(page.messages);
      if (found) return found;
    } catch {}
  }
  return sid === currentSessionId ? own(currentPins) || null : null;
}

function appendPaneDoc(view) {
  const doc = document.createElement('div');
  doc.className = 'pane-doc';
  const body = document.createElement('div');
  body.className = 'pane-doc-body rendered-md modal-zoomable';
  body.tabIndex = -1;
  doc.append(body, paneDocGrip(doc));
  view.appendChild(doc);
  return body;
}

async function loadMessagePaneView(sid, pane, view) {
  const m = await findPaneMessage(sid, pane.target);
  if (!m) {
    view.insertAdjacentHTML(
      'beforeend',
      paneCardHtml('Message not found', 'The session log no longer has this message.'),
    );
    return;
  }
  const meta = [msgDetailTitle(m), ...msgDetailMeta(m)].join(' · ');
  const body = appendPaneDoc(view);
  body.innerHTML = `<div class="pane-msg-meta">${escapeHtml(meta)}</div>${msgDetailContent(m)}`;
  attachPaneReview(view, sid, replyReviewOpts(m, body, sid));
}

const PANE_TASK_QUIET_MS = 2000;
const paneTaskSaved = { path: null, at: 0 };

// The server counts the items again, so a file that changed under the pane is not written.
function enablePaneTasks(body, sid, pane, view) {
  const boxes = [...body.querySelectorAll('input[data-task]')];
  if (!boxes.length) return;
  for (const box of boxes) box.disabled = false;
  body.addEventListener('change', async (e) => {
    const box = e.target;
    const index = boxes.indexOf(box);
    if (index < 0) return;
    const res = await paneRequest('POST', `/api/panes/${sid}/${pane.id}/task`, {
      index,
      count: boxes.length,
      checked: box.checked,
    });
    if (!res.error) {
      paneTaskSaved.path = pane.target;
      paneTaskSaved.at = Date.now();
      return;
    }
    box.checked = !box.checked;
    showToast(res.error, 'error');
    if (res.code === 'stale') reloadPaneView(sid, pane, view);
  });
}

function onPaneFileChanged(filePath) {
  for (const [key, view] of paneFrames) {
    const [sid, paneId] = key.split('/');
    const pane = paneLayout(sid).panes.find((p) => p.id === paneId);
    if (pane?.target !== filePath) continue;
    if (view.classList.contains('on')) autoReloadPaneView(sid, pane, view);
    else stalePaneViews.add(view);
  }
}

let paneUpdatedToastTimer = 0;

// An editor save can fire several change events, so one toast follows the last reload.
async function autoReloadPaneView(sid, pane, view) {
  if (!(await reloadPaneView(sid, pane, view))) return;
  if (paneTaskSaved.path === pane.target && Date.now() - paneTaskSaved.at < PANE_TASK_QUIET_MS) return;
  clearTimeout(paneUpdatedToastTimer);
  paneUpdatedToastTimer = setTimeout(() => {
    if (!document.getElementById('toast').classList.contains('has-action')) showToast('Pane updated', 'info');
  }, 1000);
}

// Builds the new view hidden over the old one and swaps them once it has loaded and scrolled,
// so a reload shows no blank frame and no jump. The newest reload of a view wins; the others
// resolve false.
async function reloadPaneView(sid, pane, view) {
  const key = view.dataset.key;
  const token = {};
  paneReloads.set(key, token);
  const live = () => {
    const ok = paneReloads.get(key) === token && paneFrames.get(key) === view;
    if (!ok && paneReloads.get(key) === token) paneReloads.delete(key);
    return ok;
  };
  const frame = view.querySelector(':scope > .pane-frame');
  const fresh = document.createElement('div');
  fresh.dataset.key = key;
  await loadPaneView(sid, pane, fresh, frame && paneFrameScroll.get(frame));
  if (!live()) return false;
  fresh.className = view.className;
  fresh.style.visibility = 'hidden';
  view.after(fresh);
  const newBody = fresh.querySelector('.pane-doc-body');
  if (newBody) newBody.scrollTop = view.querySelector('.pane-doc-body')?.scrollTop || 0;
  const newFrame = fresh.querySelector(':scope > .pane-frame');
  if (newFrame) {
    await new Promise((resolve) => {
      newFrame.addEventListener('load', resolve, { once: true });
      setTimeout(resolve, 3000);
    });
    // The page scrolls itself one frame after its load.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }
  if (!live()) {
    fresh.remove();
    return false;
  }
  paneReloads.delete(key);
  fresh.className = view.className;
  fresh.style.visibility = '';
  const hadFocus = view.contains(document.activeElement);
  view.remove();
  paneFrames.set(key, fresh);
  const target = hadFocus && paneFocusTarget(fresh);
  if (target) focusPaneTarget(target);
  syncPaneReview();
  return true;
}

// One reading width for every pane, kept apart from the modals': a modal's saved size
// includes its padding and review panel.
const PANE_DOC_W_KEY = 'pane-doc-width';

function applyPaneDocWidth(w) {
  if (w) document.documentElement.style.setProperty('--pane-doc-w', w);
  else document.documentElement.style.removeProperty('--pane-doc-w');
}
applyPaneDocWidth(store.getItem(PANE_DOC_W_KEY));

// The drag sizes only this sheet; the shared width lands once on release, so a
// drag does not restyle the whole page on every move.
function paneDocGrip(doc) {
  let startW;
  return createResizeGrip({
    onStart() {
      startW = doc.offsetWidth;
    },
    // The sheet is centered, so both edges move: double the delta to keep the grip under the cursor.
    onMove(dx) {
      doc.style.maxWidth = `${Math.max(MODAL_MIN_W, startW + dx * 2)}px`;
    },
    onEnd() {
      const w = doc.style.maxWidth;
      if (!w) return;
      doc.style.maxWidth = '';
      store.setItem(PANE_DOC_W_KEY, w);
      applyPaneDocWidth(w);
    },
    onReset() {
      store.removeItem(PANE_DOC_W_KEY);
      applyPaneDocWidth(null);
    },
  });
}

function activePaneView() {
  return terminalSelected() ? null : paneViews.querySelector('.pane-view.on.pane-focus');
}

// A URL page would keep every key from the board, so it gets focus only after its hub:hostReady,
// which says that it hands the board's keys back.
function paneFocusTarget(view) {
  const frame = view?.classList.contains('keys-bridged') ? '.pane-frame' : '.pane-frame:not(.pane-url-frame)';
  return view?.querySelector(`:scope > .pane-doc > .pane-doc-body, :scope > ${frame}`);
}

// The focus request of a pane that cannot take focus yet. The user's next key, click or focus change drops it.
let paneFocusWait = null;

function dropPaneFocusWait() {
  paneFocusWait?.stop.abort();
  paneFocusWait = null;
}

// The key that switches panes also moves focus into the pane, so its content takes the scroll keys.
function focusActivePane() {
  dropPaneFocusWait();
  if (hasTerminalTab() && terminalSelected()) {
    focusTerminalPane();
    return;
  }
  const view = activePaneView();
  const target = paneFocusTarget(view);
  if (target) {
    focusPaneTarget(target);
    return;
  }
  if (paneViews.contains(document.activeElement)) document.activeElement.blur();
  else if (terminalPane.contains(document.activeElement)) {
    terminalHadFocus = false;
    document.activeElement.blur();
  }
  if (!view || (view.firstElementChild && !view.querySelector(':scope > .pane-url-frame, :scope > .pane-wait'))) return;
  const stop = new AbortController();
  paneFocusWait = { key: view.dataset.key, active: document.activeElement, stop };
  for (const type of ['keydown', 'pointerdown', 'focusin']) {
    document.addEventListener(type, dropPaneFocusWait, { capture: true, signal: stop.signal });
  }
}

// A click into another frame, such as the terminal, fires none of those events here, so the focus is checked too.
function grantPaneFocus(view) {
  if (!paneFocusWait || paneFocusWait.key !== view.dataset.key) return;
  const active = document.activeElement;
  const moved = active !== paneFocusWait.active && active !== document.body;
  if (moved || !document.hasFocus() || isAnyModalOpen() || activePaneView() !== view) dropPaneFocusWait();
  else focusActivePane();
}

// Chrome keeps an element that the page focused as `activeElement`, also after a click into another frame.
// Beside the terminal that click selects the other side, so there only the frame's window keeps the focus.
let refocusingFrame = false;
function focusFrame(frame) {
  refocusingFrame = wantsTerminal() && !terminalCovers();
  frame.focus({ preventScroll: true });
  if (refocusingFrame) {
    frame.blur();
    terminalHadFocus = frame === termFrame.el;
  }
  frame.contentWindow.focus();
  refocusingFrame = false;
}

function focusPaneTarget(target) {
  if (target.contentWindow) focusFrame(target);
  else target.focus({ preventScroll: true });
  shellFrames.get(target)?.post('focus');
}

function attachPaneReview(view, sessionId, opts) {
  if (!opts) return;
  const panelEl = document.createElement('aside');
  panelEl.className = 'review-panel';
  panelEl.hidden = true;
  view.appendChild(panelEl);
  paneReviews.set(view, { ...opts, panelEl, hostEl: view, sessionId });
  syncPaneReview();
}

function syncPaneReview() {
  const view = activePaneView();
  setBaseReview((view && paneReviews.get(view)) || showState.review || null);
}

const unmountPane = (sid, paneId) => dropPaneView(paneViewKey(sid, paneId));

function dropPaneView(key) {
  const view = paneFrames.get(key);
  const hadFocus = view?.contains(document.activeElement);
  view?.remove();
  paneFrames.delete(key);
  shellFrames.delete(view?.querySelector('.pane-shell-frame'));
  // Chrome leaves the window without focus when a focused frame is removed, so no key reaches
  // the board until a click. Only when it had focus: under the hub, cck may be off screen.
  if (hadFocus) window.focus();
}

function selectTab(id) {
  if (id === 'terminal') {
    selectTerminal();
    return;
  }
  const sid = paneSessionId();
  if (!sid) return;
  setActiveTab(sid, id);
  closePanePop();
  syncTabs();
  hideTerminal();
}

function selectStripItem({ ids, pair }) {
  const id = pair ? focusedTabOf(paneSessionId(), pair) : ids[0];
  selectTab(pair && isIdleTerminal(paneSessionId(), id) ? partnerIn(pair, id) : id);
}

// 0 for any other key. The hub binds Ctrl+Alt+digit on macOS for its app keys.
function paneNumberOf(e) {
  return hubModDown(e) && /^Digit[1-9]$/.test(e.code) && !hub.forwards(e) ? Number(e.code.slice(5)) : 0;
}

function paneStop(n) {
  const sid = paneSessionId();
  return sid ? paneStripStops(sid)[n - 1] : undefined;
}

// Returns false when no tab has the number, so the key keeps its other meaning.
function selectPaneByNumber(n) {
  const stop = paneStop(n);
  if (!stop) return false;
  const last = lastSeenTab(
    paneSessionId(),
    stop.items.flatMap((it) => it.ids),
  );
  selectStripItem(stop.items.find((it) => it.ids.includes(last)) || stop.items[0]);
  focusActivePane();
  return true;
}

function cyclePaneStrip(step) {
  const sid = paneSessionId();
  if (!sid || (wantsTerminal() && !hasTerminalTab())) return false;
  const active = activeTabId(sid);
  const items = openStripItems(sid).filter(
    (it) => it.ids.includes(active) || it.pair || !isIdleTerminal(sid, it.ids[0]),
  );
  const i = items.findIndex((it) => it.ids.includes(active));
  selectStripItem(items[(i + step + items.length) % items.length]);
  return true;
}

// `to` is a group id, 'new', or null to take the tab out of its group. A split moves as one.
function groupPaneTab(id, to) {
  const sid = paneSessionId();
  const item = sid && paneStripItems(sid).find((it) => it.ids.includes(id));
  if (!item || item.ids.some(joinsNoGroup)) return;
  const create = to === 'new';
  const target = create ? sgNewId() : to;
  changeTabRow(sid, { kind: 'group', ids: [id], to: target, create });
  if (target) setGroupClosed(sid, target, false);
  syncPanes();
  if (create) beginPaneGroupRename(target);
}

function labelPaneGroup(sid, group, label) {
  changeTabRow(sid, { kind: 'label', group, ...label });
  syncPanes();
}

// A collapsed group cannot hold the tab on screen, so collapsing it moves to the next open item.
function togglePaneGroup(groupId) {
  const sid = paneSessionId();
  const group = sid && getPaneGroups(sid).find((g) => g.id === groupId);
  if (!group) return;
  const closing = !group.closed;
  setGroupClosed(sid, groupId, closing);
  const items = paneStripItems(sid);
  const i = items.findIndex((it) => it.ids.includes(getActivePaneId(sid)));
  if (!closing || items[i]?.group?.id !== groupId) {
    syncPanes();
    return;
  }
  const isTarget = (it) => isOpenItem(it) && (it.pair || it.ids[0] !== 'terminal');
  const next = items.slice(i).find(isTarget) || items.slice(0, i).findLast(isTarget);
  if (terminalCovers()) {
    setActivePaneId(sid, next.ids[0]);
    syncPanes();
  } else selectStripItem(next);
}

function ungroupPanes(groupId) {
  const sid = paneSessionId();
  if (!sid) return;
  changeTabRow(sid, { kind: 'ungroup', group: groupId });
  syncPanes();
}

function colorPaneGroup(groupId, color) {
  const sid = paneSessionId();
  if (sid) labelPaneGroup(sid, groupId, { color });
}

function isMenuKey(e) {
  return e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey);
}

function focusedPaneId() {
  const sid = paneSessionId();
  return sid && !terminalSelected() && getActivePaneId(sid);
}

function openFocusedPaneMenu() {
  const id = focusedPaneId();
  const tab = id && paneStrip.querySelector(`.pane-tab[data-pane="${CSS.escape(id)}"]`);
  if (!tab?.offsetParent) return false;
  const rect = tab.getBoundingClientRect();
  return openPaneMenu(rect.left + 16, rect.bottom, id);
}

function closeFocusedPane() {
  const id = focusedPaneId();
  if (!id || id === 'board') return false;
  if (isAddonId(id)) {
    showToast(`${paneById(id)?.title || id} is an add-on. Remove it from its tab menu.`);
    return true;
  }
  closePane(id);
  focusActivePane();
  return true;
}

async function closePane(paneId, sid = paneSessionId()) {
  if (!sid) return;
  const split = getPaneSplit(sid);
  const side = split && splitSideOf(split, paneId);
  const selected = sid === paneSessionId() && activeTabId(sid) === paneId && !terminalSelected();
  // The layout keeps the pane until the server answers, so its split goes now. The server drops it with the pane.
  const closing = withRowChange(sid, { kind: 'unsplit', id: paneId }, () =>
    paneRequest('DELETE', apiPath`/api/panes/${sid}/${paneId}`),
  );
  if (side && split[otherSide(side)] !== 'terminal') {
    setActivePaneId(sid, split[otherSide(side)]);
  } else if (getActivePaneId(sid) === paneId) {
    leaveTab(sid, paneId);
  }
  unmountPane(sid, paneId);
  const focus = selected && !isAnyModalOpen();
  if (focus && terminalSelected()) termState.focusNext = true;
  syncTerminal();
  if (focus) focusActivePane();
  const { error, code } = await closing;
  if (code === 'no_pane') fetchPaneLayout(sid);
  else if (error) showToast(error, 'error');
}

// With no id, the active pane.
function paneById(id) {
  const sid = paneSessionId();
  if (!sid) return null;
  return id == null ? activePane(sid) : tabPanes(sid).find((p) => p.id === id) || null;
}

async function reloadPane(id) {
  const pane = paneById(id);
  if (!pane) return;
  const sid = paneSessionId();
  const view = paneFrames.get(paneViewKey(sid, pane.id));
  if (pane.kind === 'shell') {
    await restartShellPane(sid, pane);
    return;
  }
  if (pane.kind !== 'url' && pane.kind !== 'scratchpad' && view) {
    await reloadPaneView(sid, pane, view);
  } else {
    unmountPane(sid, pane.id);
    paneFraming.delete(pane.target);
    syncPanes();
  }
  showToast('Pane reloaded', 'success');
}

function openPaneExternally(id) {
  const pane = paneById(id);
  if (!pane?.target || pane.kind === 'shell') return;
  if (pane.kind === 'message') {
    openPaneMessageDetail(pane);
    return;
  }
  openLinkedDoc(pane.target, getSessionBaseDir(paneSessionId()));
}

async function openPaneMessageDetail(pane) {
  const sid = paneSessionId();
  const m = await findPaneMessage(sid, pane.target);
  if (sid !== paneSessionId()) return;
  if (!m) {
    showToast('Message not found');
    return;
  }
  const idx = currentMessages.indexOf(m);
  if (idx >= 0) showMsgDetail(idx);
  else showUnloadedMsgDetail(m);
}

function copyPaneTarget(id) {
  const pane = paneById(id);
  if (!pane) return;
  if (pane.kind === 'shell') copyText(pane.cwd || '', 'path');
  else copyText(pane.target, pane.kind === 'url' ? 'URL' : 'path');
}

function closePaneMenu(restore) {
  document.removeEventListener('keydown', paneMenuKeydown, true);
  const menu = document.getElementById('pane-menu');
  if (menu) {
    menu.remove();
    takeMenuFocus(restore);
  }
}

function paneMenuKeydown(e) {
  const menu = document.getElementById('pane-menu');
  if (!menu || e.ctrlKey || e.altKey || e.metaKey) return;
  menuKeydown(e, [...menu.querySelectorAll('.pane-menu-item')], closePaneMenu);
}

async function deleteBoardTasks(onlyCompleted) {
  const sid = paneSessionId();
  if (!sid) return;
  const doomed = currentTasks.filter((t) => !onlyCompleted || t.status === 'completed');
  const count = doomed.length;
  if (!count) {
    showToast(onlyCompleted ? 'No completed tasks' : 'No tasks', 'info');
    return;
  }
  const noun = `${count} ${onlyCompleted ? 'completed ' : ''}task${count === 1 ? '' : 's'}`;
  const shown = doomed.slice(0, 3).map((t) => ({ label: t.subject, meta: t.status.replace('_', ' ') }));
  if (doomed.length > shown.length) shown.push({ label: `+ ${doomed.length - shown.length} more`, meta: '' });
  const ok = await confirmModal({
    title: `Delete ${noun}?`,
    message: onlyCompleted
      ? 'Every completed task in this session. This cannot be undone.'
      : 'Every task in this session. This cannot be undone.',
    items: shown,
    okLabel: `Delete ${noun}`,
  });
  if (!ok) return;
  const q = onlyCompleted ? '?status=completed' : '';
  const res = await paneRequest('DELETE', `${apiPath`/api/tasks/${sid}`}${q}`);
  if (res.error) {
    showToast(`Failed to delete tasks: ${res.error}`, 'error');
    return;
  }
  if (detailPanel.classList.contains('visible')) closeDetailPanel();
  showToast(`Deleted ${res.deleted.length} task${res.deleted.length === 1 ? '' : 's'}`, 'success');
  await refreshCurrentView();
}

// The save function of the tab or group name being edited.
let stripRename = null;

function beginStripRename(el, { className, value, label, maxLength, save }) {
  stripRename = save;
  const input = document.createElement('input');
  input.className = `strip-rename ${className}`;
  input.value = value;
  if (maxLength) input.maxLength = maxLength;
  input.setAttribute('aria-label', label);
  el.replaceWith(input);
  input.focus();
  input.select();
}

async function endStripRename(input, save) {
  const onSave = stripRename;
  if (!onSave) return;
  stripRename = null;
  paneTabsHtml = '';
  if (save) await onSave(input.value.trim());
  syncPanes();
}

function beginPaneRename(id) {
  const pane = paneById(id);
  const tab = paneStrip.querySelector(`.pane-tab[data-pane="${CSS.escape(id)}"]`);
  const title = tab?.querySelector('.pane-title');
  if (!pane || !title) return;
  tab.draggable = false;
  beginStripRename(title, {
    className: 'pane-title-input',
    value: pane.title,
    label: 'Pane title',
    save: async (text) => {
      const sid = paneSessionId();
      if (!sid || !paneById(id) || text === paneById(id).title) return;
      const res = await paneRequest('PATCH', apiPath`/api/panes/${sid}/${id}`, { title: text });
      if (res.error) showToast(res.error, 'error');
      else applyPaneLayout(sid, res.layout);
    },
  });
}

function beginPaneGroupRename(groupId) {
  const sid = paneSessionId();
  const group = sid && getPaneGroups(sid).find((g) => g.id === groupId);
  const chip = paneStrip.querySelector(`[data-group="${CSS.escape(groupId)}"]`);
  if (!group || !chip) return;
  beginStripRename(chip, {
    className: 'pane-group-input',
    value: group.name,
    label: 'Group name',
    maxLength: PANE_GROUP_NAME_MAX,
    save: (name) => labelPaneGroup(sid, groupId, { name: name.slice(0, PANE_GROUP_NAME_MAX) }),
  });
}

const paneMenuItem = (act, label, arg) =>
  `<button class="pane-menu-item" role="menuitem" data-pane-act="${escapeHtml(act)}"${arg == null ? '' : ` data-arg="${escapeHtml(arg)}"`}>${label}</button>`;
const paneGroupStyle = (color) => escapeHtml(`--g: var(--owner-${color})`);
const paneGroupDot = (g) => `<span class="pane-menu-dot" style="${paneGroupStyle(g.color)}"></span>`;

function paneGroupMenuItems(id) {
  const sid = paneSessionId();
  const item = paneStripItems(sid).find((it) => it.ids.includes(id));
  if (!item || item.ids.some(joinsNoGroup)) return '';
  const others = getPaneGroups(sid).filter((g) => g.id !== item.group?.id);
  return (
    paneMenuItem('group', 'Add to new group', 'new') +
    others
      .map((g) => paneMenuItem('group', `Add to ${paneGroupDot(g)}${escapeHtml(g.name || 'unnamed group')}`, g.id))
      .join('') +
    (item.group ? paneMenuItem('group', 'Remove from group', '') : '')
  );
}

function openPaneGroupMenu(x, y, groupId) {
  const sid = paneSessionId();
  const group = sid && getPaneGroups(sid).find((g) => g.id === groupId);
  if (!group) return;
  const swatches = PANE_GROUP_COLORS.map(
    (c) =>
      `<button class="pane-menu-item pane-menu-swatch${c === group.color ? ' on' : ''}" role="menuitemradio" aria-checked="${escapeHtml(String(c === group.color))}" aria-label="${escapeHtml(c)}" title="${escapeHtml(c)}" data-pane-act="groupColor" data-arg="${escapeHtml(c)}" style="${paneGroupStyle(c)}"></button>`,
  ).join('');
  showPaneMenu(
    x,
    y,
    group.id,
    'Group actions',
    `<div class="pane-menu-label">${escapeHtml(group.name || 'Unnamed group')}</div>` +
      paneMenuItem('groupRename', 'Rename') +
      paneMenuItem('groupToggle', group.closed ? 'Expand' : 'Collapse') +
      `<div class="pane-menu-swatches">${swatches}</div>` +
      paneMenuItem('ungroup', 'Ungroup'),
  );
}

function openPaneMenu(x, y, id) {
  if (id === 'board') {
    showPaneMenu(
      x,
      y,
      id,
      'Board actions',
      '<div class="pane-menu-label">Board</div>' +
        paneMenuItem('deleteCompleted', 'Delete completed tasks') +
        paneMenuItem('deleteAll', 'Delete all tasks'),
    );
    return true;
  }
  const pane = paneById(id);
  if (!pane || pane.loading) return false;
  if (pane.addon) {
    showPaneMenu(
      x,
      y,
      id,
      'Add-on actions',
      paneMenuLabel(pane, pane.target) +
        paneMenuItem('copy', 'Copy URL') +
        paneMenuItem('open', 'Open in new tab') +
        paneMenuItem('reload', 'Reload') +
        paneMenuItem('removeAddon', 'Remove add-on'),
    );
    return true;
  }
  const url = pane.kind === 'url';
  const message = pane.kind === 'message';
  const shell = pane.kind === 'shell';
  showPaneMenu(
    x,
    y,
    pane.id,
    'Pane actions',
    paneMenuLabel(pane, paneLabel(pane)) +
      (message ? '' : paneMenuItem('copy', url ? 'Copy URL' : shell ? 'Copy folder path' : 'Copy path')) +
      (shell
        ? ''
        : paneMenuItem(
            'open',
            url
              ? 'Open in new tab'
              : message
                ? 'Open in message dialog'
                : pane.kind === 'scratchpad'
                  ? 'Open in scratch viewer'
                  : 'Open in preview',
          )) +
      (pane.kind === 'scratchpad' && hub.can(SCRATCHPAD_OPEN)
        ? paneMenuItem('openTab', 'Open in Scratchpads tab')
        : '') +
      (message || shell
        ? ''
        : paneMenuItem('link', paneIsLinked(pane) ? 'Remove from linked documents' : 'Add to linked documents')) +
      paneMenuItem('rename', 'Rename') +
      paneMenuItem('reload', shell ? 'Restart shell' : 'Reload') +
      (url ? paneMenuItem('dock', pane.dock ? 'Remove from the dock' : 'Dock on the rail') : '') +
      paneGroupMenuItems(pane.id) +
      paneMenuItem('close', 'Close pane'),
  );
  return true;
}

function paneIsLinked(pane) {
  const key = canonicalPath(pane.target);
  return getSessionPreviewPaths(paneSessionId()).some((p) => canonicalPath(p) === key);
}

function togglePaneDock(id) {
  const pane = paneById(id);
  const sid = paneSessionId();
  if (pane && sid) setPaneDock(sid, id, !pane.dock);
}

async function setPaneDock(sid, id, on) {
  const res = await paneRequest('PATCH', apiPath`/api/panes/${sid}/${id}`, { dock: on });
  if (res.error) return showToast(res.error, 'error');
  applyPaneLayout(sid, res.layout);
  if (on) showToast('Docked: click its icon on the rail', 'success');
  else showToast('Removed from the dock. It stays a pane of the session', 'success');
}

function togglePaneLink(id) {
  const pane = paneById(id);
  const sid = paneSessionId();
  if (!pane || !sid) return;
  const unlink = paneIsLinked(pane);
  linkSessionDoc(sid, pane.target, unlink);
  showToast(unlink ? 'Unlinked from session' : 'Linked to session', 'success');
}

function showPaneMenu(x, y, id, ariaLabel, html) {
  closePaneMenu();
  sgCloseMenu();
  const menu = document.createElement('div');
  menu.id = 'pane-menu';
  menu.className = 'pane-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', ariaLabel);
  menu.dataset.pane = id;
  menu.innerHTML = html;
  placeMenu(menu, x, y);
  document.addEventListener('keydown', paneMenuKeydown, true);
  menu.querySelector('.pane-menu-item').focus();
}

const PANE_MENU_ACTIONS = {
  copy: copyPaneTarget,
  open: openPaneExternally,
  openTab: (id) => {
    const pane = paneById(id);
    if (pane) openScratchpadTab(paneSessionId(), pane.target);
  },
  link: togglePaneLink,
  rename: beginPaneRename,
  reload: reloadPane,
  dock: togglePaneDock,
  removeAddon: (id) => {
    const pane = paneById(id);
    if (pane) removeDockItem(pane, paneSessionId());
  },
  close: closePane,
  group: (id, to) => groupPaneTab(id, to || null),
  groupRename: beginPaneGroupRename,
  groupToggle: togglePaneGroup,
  groupColor: colorPaneGroup,
  ungroup: ungroupPanes,
  deleteCompleted: () => deleteBoardTasks(true),
  deleteAll: () => deleteBoardTasks(false),
};

// The server takes only absolute paths, and linked docs can be relative to the session's folder.
function paneTargetFrom(raw) {
  const value = raw.trim().replace(/^(["'])(.*)\1$/, '$2');
  if (!value) return null;
  const url = linkUrl(value);
  if (!url) return { kind: 'file', target: value };
  if (paneOwnOrigin({ kind: 'url', target: url })) return { error: 'A pane cannot show the board or the hub' };
  return { kind: 'url', target: url };
}

// The same target again answers the existing pane, so this also switches to it.
// `show` also leaves the terminal view when it covers the pane, and moves focus into the pane.
async function addPane(raw, { sid = paneSessionId(), show = false, label } = {}) {
  const t = sid && paneTargetFrom(raw);
  if (!t) return;
  if (t.error) {
    showToast(t.error, 'error');
    return;
  }
  const onScreen = await postPane(sid, { target: t.target, base: getSessionBaseDir(sid) || undefined });
  if (onScreen === null) return;
  if (!show && !onScreen) {
    if (label) toastPaneAdded(sid, onScreen, label);
    return;
  }
  closePanePop();
  if (!show) return syncTabs();
  revealPane(sid, onScreen);
}

// Shows the added pane. True when its session is still on screen, null when the add failed.
async function postPane(sid, body) {
  const res = await paneRequest('POST', apiPath`/api/panes/${sid}`, body);
  if (!res.pane) {
    showToast(res.error, 'error');
    return null;
  }
  setActivePaneId(sid, res.pane.id);
  applyPaneLayout(sid, res.layout);
  if (sid === paneSessionId() && !terminalCovers()) setActiveTab(sid, res.pane.id);
  return sid === paneSessionId();
}

// Pane key → line to show once the pane's source is rendered and on screen. Not stored with the pane.
const paneLineWanted = new Map();

function applyPaneLine(view) {
  const line = paneLineWanted.get(view.dataset.key);
  const body = view.querySelector('.pane-doc-body');
  if (!line || !body || !view.offsetParent) return;
  paneLineWanted.delete(view.dataset.key);
  markSourceLine(body, line);
}

// The user opened it, so it takes the focus, unlike a pane that an agent puts beside the terminal.
async function openLinkPane(sid, target, place) {
  const res = await paneRequest('POST', apiPath`/api/panes/${sid}`, { target });
  if (!res.pane) {
    showToast(res.error, 'error');
    return;
  }
  applyPaneLayout(sid, res.layout);
  if (sid !== paneSessionId()) return;
  const shown = terminalSelected() ? 'terminal' : activeTabId(sid);
  placeTab(sid, res.pane.id, place === 'beside' ? shown : null);
  selectTab(res.pane.id);
  focusActivePane();
}

// The same pad again returns its pane, so a second click only shows it.
async function openScratchpadPane(sid, manifest) {
  const onScreen = await postPane(sid, { kind: 'scratchpad', target: manifest });
  if (onScreen !== null) revealPane(sid, onScreen);
}

function openScratchpadTab(sid, manifest) {
  hub.invoke(SCRATCHPAD_OPEN, scratchpadOpenArgs(sid, manifest));
}

async function openPaneAtLine(sid, { path, line }, base) {
  const onScreen = await postPane(sid, { target: path, base });
  if (onScreen === null) return;
  paneLineWanted.set(`${sid}/${lastPaneId(sid)}`, line);
  if (onScreen) syncTabs();
  toastPaneAdded(sid, onScreen, pathBasename(path));
}

async function openPreviewAtLine({ path, line }, base) {
  await openPreviewByPath(path, base, openFileInEditor);
  if (currentPreviewPath) markSourceLine(document.getElementById('preview-modal-body'), line);
}

// A band under the line, so the text stays as it is; past the end it marks the last line.
function markSourceLine(bodyEl, line) {
  const pre = bodyEl.querySelector('.preview-source');
  if (!pre) return;
  let band = pre.querySelector('.src-line');
  if (!band) {
    band = document.createElement('div');
    band.className = 'src-line';
    band.setAttribute('aria-hidden', 'true');
    pre.prepend(band);
  }
  band.style.setProperty('--line', Math.min(line, Number(pre.dataset.lines) || 1) - 1);
  band.scrollIntoView({ block: 'center', inline: 'nearest' });
}

const FILE_PANE_KINDS = new Set(['file', 'markdown', 'html', 'text', 'image']);

// Same rule as `targetKey` in lib/panes.js, which decides that an add returns the existing pane.
function paneKey(kind, target) {
  return FILE_PANE_KINDS.has(kind) ? `file:${canonicalPath(target)}` : `${kind}:${target}`;
}

function findPane(sid, kind, target) {
  if (!sid || !target) return null;
  const key = paneKey(kind, target);
  return paneLayout(sid).panes.find((p) => paneKey(p.kind, p.target) === key) || null;
}

function syncPaneBtn(btnId, shown, pane) {
  const btn = document.getElementById(btnId);
  btn.style.display = shown ? '' : 'none';
  btn.title = pane ? 'Close its pane' : 'Open in a pane';
  btn.style.color = pane ? 'var(--accent)' : '';
  btn.setAttribute('aria-pressed', String(!!pane));
}

function syncFilePaneBtn(btnId, sid, filePath) {
  syncPaneBtn(btnId, sid && filePath, findPane(sid, 'file', filePath));
}

// Closing the pane keeps the dialog open; opening one closes it, so the pane is in view.
function toggleFilePane(sid, target, closeDialog, label) {
  if (!sid || !target) return;
  const pane = findPane(sid, 'file', target);
  if (pane) {
    closePane(pane.id, sid);
    return;
  }
  closeDialog();
  addPane(target, { sid, label: label || pathBasename(target) });
}

const syncPreviewPaneBtn = () => syncFilePaneBtn('preview-pane-btn', previewSessionId, currentPreviewPath);

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function togglePreviewPane() {
  toggleFilePane(previewSessionId, currentPreviewPath, closePreviewModal);
}

// The plan modal also opens other sessions' plans; the pane goes to the plan's session, wherever it is.
const syncPlanPaneBtn = () => syncFilePaneBtn('plan-pane-btn', _planSessionId, _pendingPlanPath);

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
function togglePlanPane() {
  toggleFilePane(_planSessionId, _pendingPlanPath, closePlanModal, 'Plan');
}

function msgDetailPaneSource() {
  if (agentLogMode || !paneSessionId()) return null;
  if (currentMsgDetailIdx != null) return currentMessages[currentMsgDetailIdx] || null;
  const pin = currentPinDetailId && currentPins.find((p) => p.id === currentPinDetailId);
  return pin && pin.type !== 'agent' ? pin : null;
}

function syncMsgDetailPaneBtn() {
  const m = msgDetailPaneSource();
  const shown = !!m?.timestamp;
  syncPaneBtn('msg-detail-pane-btn', shown, shown && findPane(paneSessionId(), 'message', getPinId(m)));
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
async function toggleMsgPane() {
  const m = msgDetailPaneSource();
  if (!m?.timestamp) return;
  const sid = paneSessionId();
  const pane = findPane(sid, 'message', getPinId(m));
  if (pane) {
    closePane(pane.id, sid);
    return;
  }
  const d = new Date(m.timestamp);
  const title = `${msgDetailTitle(m) || 'Message'} ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
  closeMsgDetailModal();
  if (await postPane(sid, { kind: 'message', target: getPinId(m), title })) syncTabs();
}

let panePopMatches = [];
// -1 means Enter adds the typed value.
let panePopIdx = -1;

function linkedDocPane(sid, doc) {
  const url = linkUrl(doc);
  return url ? findPane(sid, 'url', url) : findPane(sid, 'file', resolvePath(getSessionBaseDir(sid), doc));
}

function describePaneInput() {
  const doc = panePopMatches[panePopIdx];
  const t = doc ? null : paneTargetFrom(panePopInput.value);
  panePopDetect.classList.toggle('error', !!t?.error);
  panePopDetect.textContent = doc
    ? `Enter ${linkedDocPane(paneSessionId(), doc) ? 'switches to' : 'opens'} ${linkedDocLabel(doc)}`
    : !t
      ? 'Search linked docs · http(s) → url pane · a file path → file pane'
      : t.error || (t.kind === 'url' ? 'Kind: url · framed live' : 'Kind: file · rendered like the preview');
}

function renderPanePopDocs() {
  const sid = paneSessionId();
  const docs = getSessionPreviewPaths(sid);
  const query = panePopInput.value.trim();
  panePopMatches = query ? rankFolders(docs, query) : docs;
  panePopIdx = query && panePopMatches.length ? 0 : -1;
  panePopDocs.innerHTML = panePopMatches.length
    ? panePopMatches
        .map(
          (d, i) =>
            `<button class="pane-pop-row${i === panePopIdx ? ' active' : ''}" data-doc="${escapeHtml(d)}" title="${escapeHtml(d)}">${linkUrl(d) ? PANE_ICONS.url : PANE_ICONS.file}<span>${escapeHtml(linkedDocLabel(d))}</span>${linkedDocPane(sid, d) ? '<span class="pane-pop-open">open</span>' : ''}</button>`,
        )
        .join('')
    : `<div class="pane-pop-empty">${docs.length ? 'No linked doc matches. Enter adds what you typed.' : 'This session has no linked docs.'}</div>`;
  describePaneInput();
}

function movePanePopHighlight(step) {
  panePopIdx = Math.max(-1, Math.min(panePopMatches.length - 1, panePopIdx + step));
  panePopDocs.querySelectorAll('.pane-pop-row').forEach((row, i) => {
    row.classList.toggle('active', i === panePopIdx);
    if (i === panePopIdx) row.scrollIntoView({ block: 'nearest' });
  });
  describePaneInput();
}

function openPanePop() {
  const sid = paneSessionId();
  if (!sid) return;
  panePopInput.value = '';
  const shellBtn = document.getElementById('pane-pop-shell');
  const folder = getSessionBaseDir(sid);
  shellBtn.hidden = !terminalAvailable() || !folder;
  shellBtn.querySelector('.pane-pop-shell-dir').textContent = folder ? pathBasename(folder) : '';
  renderPanePopDocs();
  panePop.classList.add('visible');
  panePopInput.focus();
}

function closePanePop() {
  panePop.classList.remove('visible');
}

const addPaneFromPop = (target) => addPane(target, { show: wantsTerminal() });

function cancelPanePop() {
  closePanePop();
  if (terminalSelected()) focusTerminalPane();
}

paneStrip.addEventListener('keydown', (e) => {
  const input = e.target.closest?.('.strip-rename');
  if (input && (e.key === 'Enter' || e.key === 'Escape')) {
    e.preventDefault();
    endStripRename(input, e.key === 'Enter');
  }
});
paneStrip.addEventListener('focusout', (e) => {
  const input = e.target.closest?.('.strip-rename');
  if (input) endStripRename(input, true);
});
// The terminal keeps the keyboard through a click on the strip. A tab takes it, because a cancelled mousedown
// starts no drag; its click or its drop gives the focus to the selected tab.
paneStrip.addEventListener('mousedown', (e) => {
  if (!wantsTerminal() || e.target.closest('.strip-rename')) return;
  if (!e.target.closest('.pane-tab') || e.target.closest('.pane-x')) e.preventDefault();
});
paneStrip.addEventListener('click', (e) => {
  if (e.target.closest('.strip-rename')) return;
  const chip = e.target.closest('[data-group]');
  if (chip) {
    togglePaneGroup(chip.dataset.group);
    return;
  }
  const close = e.target.closest('[data-close]');
  if (close) {
    closePane(close.dataset.close);
    return;
  }
  const tab = e.target.closest('.pane-tab');
  if (!tab) return;
  if (tab.dataset.pane === 'terminal' && e.shiftKey) {
    openTerminalManager();
    return;
  }
  selectTab(tab.dataset.pane);
  focusActivePane();
});
paneStrip.addEventListener('auxclick', (e) => {
  const tab = e.target.closest('.pane-tab[data-pane]');
  if (e.button === 1 && tab && !joinsNoGroup(tab.dataset.pane)) closePane(tab.dataset.pane);
});
paneStrip.addEventListener('contextmenu', (e) => {
  const chip = e.target.closest('[data-group]');
  const tab = e.target.closest('.pane-tab[data-pane]');
  if (!chip && !tab) return;
  e.preventDefault();
  if (chip) openPaneGroupMenu(e.clientX, e.clientY, chip.dataset.group);
  else openPaneMenu(e.clientX, e.clientY, tab.dataset.pane);
});
document.addEventListener('click', (e) => {
  const menu = document.getElementById('pane-menu');
  if (!menu) return;
  const item = e.target.closest('.pane-menu-item');
  const act = item?.dataset.paneAct;
  if (act) PANE_MENU_ACTIONS[act](menu.dataset.pane, item.dataset.arg);
  if (act) closePaneMenu();
  else if (!menu.contains(e.target)) closePaneMenu(true);
});
function focusSideOf(el) {
  if (el?.classList.contains('side-l')) focusPaneSide('l');
  else if (el?.classList.contains('side-r')) focusPaneSide('r');
}

// A click inside a pane's frame never reaches this document, but it takes focus from the window.
// That blur is also the only sign that a click in a split moved into a pane's frame.
window.addEventListener('blur', () => {
  closePaneMenu();
  setTimeout(() => {
    syncPaneFrameFocus();
    watchPaneFrameFocus();
  });
});
window.addEventListener('focus', () => {
  clearInterval(paneFrameFocusPoll);
  markPaneFrameFocus();
});

function syncPaneFrameFocus() {
  focusSideOf(document.activeElement?.closest?.('.pane-view.on, .terminal-pane'));
  markPaneFrameFocus();
}

function splitPaneFrameFocused() {
  const el = document.activeElement;
  return el?.tagName === 'IFRAME' && (paneViews.contains(el) || terminalPane.contains(el)) && !!shownPaneSplit();
}

// A click from one frame into another fires no event in this document, so while a split's frame
// has focus the board checks which one it is: one pointer compare four times a second.
let paneFrameFocusPoll = 0;
function watchPaneFrameFocus() {
  clearInterval(paneFrameFocusPoll);
  if (!splitPaneFrameFocused()) return;
  let last = document.activeElement;
  paneFrameFocusPoll = setInterval(() => {
    const el = document.activeElement;
    if (el === last) return;
    last = el;
    if (!splitPaneFrameFocused()) {
      clearInterval(paneFrameFocusPoll);
      return;
    }
    terminalHadFocus = terminalPaneFocused();
    syncPaneFrameFocus();
  }, 250);
}
paneSplitBox.addEventListener(
  'pointerdown',
  (e) => focusSideOf(paneLog.contains(e.target) ? paneBoard : e.target.closest('.side-l, .side-r')),
  true,
);

function endPaneDrag() {
  if (!paneDragId) return;
  paneDragId = null;
  markPaneDrop(null);
  paneSplitBox.classList.remove('dropping');
  for (const el of paneDrop.children) el.classList.remove('hot');
  paneStrip.querySelector('.pane-tab.dragging')?.classList.remove('dragging');
  syncPanes();
}

paneStrip.addEventListener('dragstart', (e) => {
  const tab = e.target.closest('.pane-tab');
  if (!tab || !paneSessionId()) return;
  paneDragId = tab.dataset.pane;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', paneDragId);
  tab.classList.add('dragging');
  paneSplitBox.classList.add('dropping');
});

// A split shows as one strip item, so a drop moves the dragged tab's whole item. A moved item joins the group it
// lands in, and a drop on a group's chip adds it to that group. Board and Terminal join no group, so they go to
// either side of it. Off the tabs, a split tab's drop ends its split.
function paneDropAction(e) {
  const sid = paneSessionId();
  const tab = e.target.closest?.('.pane-tab');
  const chip = e.target.closest?.('[data-group]');
  if (!sid || !paneDragId) return null;
  if (e.target.closest?.('.pane-group, .pane-pair, .pane-tab')) {
    const stops = paneStripStops(sid);
    const from = itemWith(stops, paneDragId);
    if (!from) return null;
    const fixed = from.ids.some(joinsNoGroup);
    if (chip && !fixed) return { kind: 'group', sid, el: chip, group: chip.dataset.group };
    // A tab that joins no group moves past the whole group.
    const groupEl = fixed && e.target.closest('.pane-group');
    const to = groupEl
      ? stops.find((s) => s.group?.id === groupEl.querySelector('[data-group]').dataset.group)?.items
      : tab && [itemWith(stops, tab.dataset.pane)];
    if (!to?.[0] || to[0] === from) return null;
    const el = groupEl || tab.closest('.pane-pair') || tab;
    const box = el.getBoundingClientRect();
    const after = e.clientX > box.left + box.width / 2;
    return { kind: 'move', sid, el, near: tab?.dataset.pane ?? to[0].ids[0], after };
  }
  const pair = pairOf(sid, paneDragId);
  return pair ? { kind: 'unpair', sid, pair } : null;
}

function markPaneDrop(action) {
  paneStrip.classList.toggle('drop-hot', action?.kind === 'unpair');
  for (const el of paneStrip.querySelectorAll('.pane-tab, .pane-pair, .pane-group, .pane-group-chip')) {
    const on = el === action?.el;
    el.classList.toggle('drop-in', on && action.kind === 'group');
    el.classList.toggle('drop-before', on && action.kind === 'move' && !action.after);
    el.classList.toggle('drop-after', on && action.kind === 'move' && action.after);
  }
}

function focusAfterDrag() {
  if (hasTerminalTab()) focusActivePane();
}

paneStrip.addEventListener('dragend', () => {
  if (!paneDragId) return;
  endPaneDrag();
  focusAfterDrag();
});
paneStrip.addEventListener('dragover', (e) => {
  const action = paneDropAction(e);
  markPaneDrop(action);
  if (action) e.preventDefault();
});
paneStrip.addEventListener('dragleave', (e) => {
  if (!paneStrip.contains(e.relatedTarget)) markPaneDrop(null);
});
paneStrip.addEventListener('drop', (e) => {
  const action = paneDropAction(e);
  if (!action) return;
  e.preventDefault();
  const { sid, pair } = action;
  const id = paneDragId;
  const keep = pair && splitSideOf(shownPaneSplit() || {}, id) ? partnerIn(pair, id) : null;
  endPaneDrag();
  if (action.kind === 'group') groupPaneTab(id, action.group);
  else if (action.kind === 'move') {
    changeTabRow(sid, { kind: 'move', id, near: action.near, after: action.after });
    syncPanes();
  } else unpairPanes(sid, pair, keep);
  focusAfterDrag();
});
paneDrop.addEventListener('dragover', (e) => {
  if (!paneDragId) return;
  e.preventDefault();
  const half = e.target.closest('[data-side]');
  for (const el of paneDrop.children) el.classList.toggle('hot', el === half);
});
paneDrop.addEventListener('dragleave', (e) => {
  if (!paneDrop.contains(e.relatedTarget)) for (const el of paneDrop.children) el.classList.remove('hot');
});
paneDrop.addEventListener('drop', (e) => {
  e.preventDefault();
  const id = paneDragId;
  const side = e.target.closest('[data-side]')?.dataset.side;
  endPaneDrag();
  if (id && side) dropPaneOnSide(id, side);
  focusAfterDrag();
});

// syncPanes calls this on every refresh; an unchanged value is not written again.
function applySplitRatio() {
  const value = `${paneSplitRatio * 100}%`;
  if (paneSplitBox.style.getPropertyValue('--pane-split') !== value)
    paneSplitBox.style.setProperty('--pane-split', value);
}

{
  let start;
  let width;
  let collapse = null;
  _initDragResize(paneDivider, {
    onStart() {
      start = paneSplitRatio;
      width = paneSplitBox.clientWidth;
      paneSplitBox.classList.add('resizing');
      // The terminal keeps its size until the drop, or Claude Code redraws on every move.
      if (termFrame.el) termFrame.el.style.width = `${termFrame.el.offsetWidth}px`;
    },
    onMove(dx) {
      const raw = start + dx / width;
      collapse = raw < 0.1 ? 'l' : raw > 0.9 ? 'r' : null;
      paneSplitBox.classList.toggle('collapse-l', collapse === 'l');
      paneSplitBox.classList.toggle('collapse-r', collapse === 'r');
      paneSplitRatio = clampSplitRatio(raw);
      applySplitRatio();
    },
    onEnd() {
      paneSplitBox.classList.remove('resizing', 'collapse-l', 'collapse-r');
      if (termFrame.el) termFrame.el.style.width = '';
      const hidden = collapse;
      collapse = null;
      const sid = paneSessionId();
      const split = hidden && sid && getPaneSplit(sid);
      if (!split) {
        store.setItem(PANE_SPLIT_RATIO_KEY, String(paneSplitRatio));
        fitDockWidth();
        return;
      }
      paneSplitRatio = start;
      applySplitRatio();
      unpairPanes(sid, split, split[otherSide(hidden)]);
    },
  });
  paneDivider.addEventListener('dblclick', () => {
    paneSplitRatio = 0.5;
    store.removeItem(PANE_SPLIT_RATIO_KEY);
    applySplitRatio();
    fitDockWidth();
  });
}

paneViews.addEventListener('click', (e) => {
  if (e.target.closest('[data-pane-open]')) openPaneExternally();
  const retry = e.target.closest('[data-pane-retry]');
  if (retry) reloadAddonTabs((view) => view.contains(retry));
  const zoom = e.target.closest('[data-pane-zoom]');
  if (zoom) adjustPageZoom(zoom.closest('.pane-view'), Number(zoom.dataset.paneZoom));
});
// The page keeps the keyboard: losing it would hide the notice beside the button and move the button away mid-click.
paneViews.addEventListener('mousedown', (e) => {
  if (e.target.closest('[data-pane-zoom]')) e.preventDefault();
});
bindPreviewRelativeLinks(paneViews, (a) => a.closest('.pane-doc')?.dataset.path);
watchScrollFades(paneTabs);
watchScrollFades(document.getElementById('agent-footer-content'));
paneTabs.addEventListener(
  'wheel',
  (e) => {
    if (!e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    if (paneTabs.scrollWidth <= paneTabs.clientWidth) return;
    e.preventDefault();
    paneTabs.scrollLeft += e.deltaY;
  },
  { passive: false },
);
document.getElementById('pane-add').addEventListener('click', openPanePop);
paneSplitBtn.addEventListener('click', togglePaneSplit);
document.getElementById('pane-reload').addEventListener('click', () => reloadPane());
document.getElementById('pane-open').addEventListener('click', () => openPaneExternally());
panePopDocs.addEventListener('click', (e) => {
  const row = e.target.closest('[data-doc]');
  if (row) addPaneFromPop(row.dataset.doc);
});
panePopInput.addEventListener('input', renderPanePopDocs);
panePop.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    cancelPanePop();
    return;
  }
  if (e.target !== panePopInput) return;
  if (e.key === 'Enter' && e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
    e.preventDefault();
    if (!document.getElementById('pane-pop-shell').hidden) addShellPane();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    addPaneFromPop(panePopMatches[panePopIdx] ?? panePopInput.value);
  } else if (matchKey(e, 'ArrowDown', 'ArrowUp')) {
    e.preventDefault();
    movePanePopHighlight(e.key === 'ArrowDown' ? 1 : -1);
  }
});
//#endregion

//#region TERMINAL
// The kanban and the terminal share one slot: terminal mode hides #main-content and shows
// the pane. The PTY lives on the server (lib/terminal.js) and outlives the pane, so
// leaving the session view or switching sessions drops only the socket; coming back
// reattaches and the server replays the screen.
const TERMINAL_TOKEN_KEY = 'terminal-token';
const TERMINAL_TOKEN_RE = /^[0-9a-f]{64}$/;
const TERMINAL_MODES_KEY = 'terminal-sessions';
const TERMINAL_SEEN_KEY = 'terminal-seen-sessions';
const TERMINAL_FONT_KEY = 'terminal-font-size';
const TERMINAL_FONT_MIN = 8;
const TERMINAL_FONT_MAX = 32;
const TERMINAL_FRAME_ISOLATED_MS = 5000;
const TERMINAL_FRAME_LOAD_MS = 10000;
const TERMINAL_FRAME_ALIVE_MS = 5000;
const TERMINAL_MSG = 'cck-term:';
const TERMINAL_RETRY_MS = [500, 1000, 2000, 4000, 8000];
const TERMINAL_STABLE_MS = 5000;
const STALE_TOKEN_MSG = 'The terminal token is out of date. Reload the hub window.';
// Read at load, before the first updateUrl() rewrites the URL without the fragment.
let terminalToken = readTerminalToken();
const termState = {
  socket: null,
  sessionId: null,
  fontSize: null,
  syncedView: null,
  panelHidden: false,
  shown: false,
  attached: false,
  closeGuard: false,
  focusNext: false,
  openedByUser: null,
  retryTimer: null,
};
const termFrame = {
  el: null,
  origin: null,
  ready: null,
  resolve: null,
  inited: false,
  reload: false,
  claims: '',
  theme: '',
  sameOrigin: false,
};

function resetTerminalFrame(patch) {
  Object.assign(termFrame, { inited: false, reload: false, claims: '', theme: '', ...patch });
}
let terminalSocketSeq = 0;

// The hub passes the token in the fragment, which is never sent to a server or logged.
function readTerminalToken() {
  const m = /[#&]t=([^&]*)/.exec(location.hash);
  if (m && TERMINAL_TOKEN_RE.test(m[1])) {
    storeTerminalToken(m[1]);
    history.replaceState(null, '', location.pathname + location.search);
    return m[1];
  }
  return tabStore.getItem(TERMINAL_TOKEN_KEY);
}

function storeTerminalToken(token) {
  tabStore.setItem(TERMINAL_TOKEN_KEY, token);
}

let tokenRefresh = null;

// The hub mints a new token each run, and this page can outlive a hub restart. Resolves true only
// for a token that differs from the one that just failed, so a caller retries at most once.
function refreshTerminalToken() {
  tokenRefresh ??= hub
    .terminalToken()
    .then((token) => {
      if (!TERMINAL_TOKEN_RE.test(token) || token === terminalToken) return false;
      terminalToken = token;
      storeTerminalToken(token);
      return true;
    })
    .finally(() => {
      tokenRefresh = null;
    });
  return tokenRefresh;
}

function terminalAvailable() {
  return !!appConfig.terminal?.available && !!terminalToken;
}

// {[sessionId]: whether this window shows its terminal}. A window that has not chosen yet takes the choice that
// another one saved last, so a change in one window moves no tab in the others.
const TERMINAL_SHOWN_KEY = 'terminal-shown';
let terminalShown = loadPaneState(TERMINAL_SHOWN_KEY);
const terminalModeOn = (sid) => terminalShown[sid] ?? readStoredList(TERMINAL_MODES_KEY).includes(sid);

function setTerminalMode(sessionId, on) {
  if (terminalShown[sessionId] === on) return;
  terminalShown = savePaneState(TERMINAL_SHOWN_KEY, terminalShown, sessionId, on);
  const modes = new Set(readStoredList(TERMINAL_MODES_KEY));
  if (on) modes.add(sessionId);
  else modes.delete(sessionId);
  store.writeJson(TERMINAL_MODES_KEY, [...modes].slice(-50));
}

// A session started elsewhere (dispatch, another board) runs in a terminal this board never turned on,
// so its first open shows the terminal. Later opens keep what the user chose.
function defaultToTerminalOnFirstOpen(sessionId) {
  if (!runningTerminals.has(sessionId)) return;
  const seen = readStoredList(TERMINAL_SEEN_KEY);
  if (seen.includes(sessionId)) return;
  store.writeJson(TERMINAL_SEEN_KEY, [...seen, sessionId].slice(-200));
  setTerminalMode(sessionId, true);
}

function wantsTerminal() {
  return viewMode === 'session' && wantsTerminalFor(currentSessionId);
}

function wantsTerminalFor(sessionId) {
  return terminalAvailable() && !!sessionId && terminalModeOn(sessionId);
}

// The tab the user came from, which can be outside the terminal's split. The tab beside it when that one is closed.
function tabBeforeTerminal(sid) {
  const last = lastPaneId(sid);
  return paneTabIds(sid).includes(last) ? last : getActivePaneId(sid);
}

function toggleTerminal() {
  if (!terminalAvailable() || viewMode !== 'session' || !currentSessionId) return;
  if (hasTerminalTab()) {
    selectTab(terminalSelected() ? tabBeforeTerminal(currentSessionId) : 'terminal');
    if (!terminalSelected()) focusActivePane();
    return;
  }
  setTerminalMode(currentSessionId, !terminalModeOn(currentSessionId));
  termState.focusNext = true;
  syncTerminal();
  if (!wantsTerminal()) focusActivePane();
}

function selectTerminal() {
  const onScreen = wantsTerminal();
  setActiveTab(currentSessionId, 'terminal');
  closePanePop();
  if (!onScreen) termState.focusNext = true;
  syncTerminal();
  if (onScreen) focusTerminalPane();
}

function hideTerminal() {
  if (!terminalCovers()) return;
  setTerminalMode(currentSessionId, false);
  syncTerminal();
}

// The rail and an add-on count as the terminal while it is selected, so what takes the focus from them gives it back
// to the terminal. The show card does not.
function terminalPaneFocused() {
  const active = document.activeElement;
  if (active.closest('#show-card')) return false;
  return terminalPane.contains(active) || (!!active.closest('#dock-addon, #dock-rail') && terminalSelected());
}

// Kanban's own session keys (new, resume, swap) use the hub's modifier, so the hub leaves them alone.
// AltGr reaches the page as Ctrl+Alt; when it types a character (Polish AltGr+S is 'ś'), the press is text.
function hubModDown(e) {
  return e.ctrlKey && e.altKey && !e.metaKey && !e.shiftKey && !e.getModifierState?.('AltGraph');
}

function inPageField(e) {
  const field = e.target?.closest?.(TEXT_FIELD_SELECTOR);
  return !!field && !field.closest('#terminal-pane, #show-card');
}

// `probe` asks which keys the terminal frame hands back, and the frame sees keys only while it has focus.
function terminalShortcut(e, probe = false) {
  const ctrlAlt = hubModDown(e);
  const ctrlShift = e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey;
  const ctrlAltShift = e.ctrlKey && e.altKey && e.shiftKey && !e.metaKey && !e.getModifierState?.('AltGraph');
  // Ctrl+_ is Claude Code's undo, so the zoom keys leave it to the terminal. An open ask card,
  // which sits in the terminal pane, takes them for its own text zoom.
  const zoom = e.key === '_' ? undefined : zoomDelta(e);
  if (
    zoom !== undefined &&
    (termFrame.inited || shellDrawer.frame) &&
    (probe || (terminalPaneFocused() && !isAskOnScreen()) || shellDrawerFocused())
  ) {
    return () => adjustTerminalFontSize(Math.sign(zoom));
  }
  if (ctrlAlt && e.code === 'KeyS') return swapToPreviousSession;
  const paneNumber = paneNumberOf(e);
  if (paneNumber) {
    const hasTab = probe ? paneNumber <= paneStopCount : paneStop(paneNumber) && !(inPageField(e) || isAnyModalOpen());
    if (hasTab && wantsTerminal()) return () => selectPaneByNumber(paneNumber);
  }
  if ((ctrlAlt || ctrlAltShift) && e.code === 'KeyT' && terminalAvailable()) {
    return () => toggleShellDrawer(!e.shiftKey);
  }
  if (ctrlAltShift && e.code === 'KeyS') return nextNeedsYou;
  if (ctrlAltShift && e.code === 'KeyP') return toggleInbox;
  if (matchKey(e, 'KeyR') && terminalConnectSlow() && terminalSelected() && !inPageField(e)) return reconnectTerminal;
  // Cancelling the default also stops Chrome's system print dialog, which this page has no use for.
  if (ctrlShift && e.code === 'KeyP') return toggleSessionPicker;
  // Ctrl+Shift+Z is redo in a text field, so only the terminal's own textarea gives it up.
  if (ctrlShift && e.code === 'KeyZ') return inPageField(e) ? null : toggleZenMode;
  if (ctrlShift && e.code === 'KeyK') return kanbotAvailable() ? pressKanbotKey : null;
  if (ctrlShift && e.code === 'KeyL') return toggleMessagePanel;
  if (ctrlShift && e.code === 'KeyM') return toggleLastMessage;
  if (ctrlShift && e.code === 'KeyD') return dismissContextSession;
  if (ctrlShift && e.code === 'Period') return currentSessionId ? () => toggleSessionSticky(currentSessionId) : null;
  if (ctrlAlt && (e.code === 'KeyN' || e.code === 'KeyR') && terminalAvailable()) {
    return () => openNewSession(null, e.code === 'KeyR');
  }
  // On macOS, Option+arrows move by word in the terminal and in text fields.
  const side = e.code === 'ArrowLeft' ? 'l' : e.code === 'ArrowRight' ? 'r' : null;
  if (side && e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
    if (IS_MAC || !shownPaneSplit() || (!probe && isAnyModalOpen())) return null;
    return () => {
      focusPaneSide(side);
      focusActivePane();
    };
  }
  if ((e.code === 'ArrowUp' || e.code === 'ArrowDown') && e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
    if (!(probe || terminalPaneFocused() || focusArea() === 'panel') || railIds(dockItems()).length < 2) return null;
    return () => stepDockRail(e.code === 'ArrowDown' ? 1 : -1);
  }
  if (e.code !== 'Backquote' || e.metaKey) return null;
  if (e.ctrlKey && !e.altKey && !e.shiftKey) {
    const area = focusArea();
    if (area === 'drawer') return leaveShellDrawer;
    if (area === 'panel') return leaveDockItem;
  }
  if (ctrlAlt) return toggleShowFocus;
  if (e.ctrlKey && !e.altKey) return e.shiftKey ? openTerminalManager : toggleTerminal;
  if (e.altKey && !e.ctrlKey && !e.shiftKey) return toggleSidebarFocus;
  if (!e.altKey || !e.shiftKey || e.ctrlKey) return null;
  if (termState.attached && wantsTerminal()) return () => closeTerminalSession();
  if (viewMode === 'session' && runningTerminals.has(currentSessionId)) {
    return () => closeTerminalSession(currentSessionId);
  }
  return null;
}

function setSwapHistory(ids) {
  swapHistory = [...new Set(ids.filter(Boolean))].slice(0, SWAP_HISTORY_MAX);
  store.writeJson(SWAP_KEY, swapHistory);
}

function pushSwapHistory(id) {
  if (swapHistory[0] !== id) setSwapHistory([id, ...swapHistory]);
}

function forgetSwapHistory(id) {
  if (swapHistory.includes(id)) setSwapHistory(swapHistory.filter((x) => x !== id));
}

async function swapToPreviousSession() {
  const target = swapHistory.find((id) => id !== currentSessionId);
  if (!target) return;
  if (terminalPaneFocused() || isShowCardFocused()) termState.focusNext = true;
  await revealSession(target);
}

// Where the keys go: 'drawer', 'panel' (the card or an add-on), 'content' (the terminal or a pane), 'sidebar' or null.
// A click from one frame into another can leave activeElement on the first, so what the card and the dock pages
// report comes first.
function focusArea() {
  if (shellDrawerFocused()) return 'drawer';
  const active = document.activeElement ?? document.body;
  const inCard = active.tagName !== 'IFRAME' && active.closest('#show-card');
  if (isDockFocused() || isShowCardFocused() || inCard) return 'panel';
  if (terminalPane.contains(active) || paneViews.contains(active) || active.closest('#show-card, #dock-rail'))
    return 'content';
  return active.closest('.sidebar') ? 'sidebar' : null;
}

function dropPanelFocus() {
  if (dockFocusFrame) setDockFrameFocused(dockFocusFrame, false);
  showState.frameFocused = false;
}

// Where the keys go when they leave the panel, also after it closed: the terminal, or the tab or side on screen.
function leavePanel() {
  if (terminalSelected()) {
    focusTerminalPane();
    return;
  }
  dropPanelFocus();
  document.activeElement.blur();
  if (activePaneView()) focusActivePane();
  else if (document.querySelector('.task-card, .column-add')) setFocusZone('board');
}

function focusContent(from) {
  const target = contentTarget();
  if (from === 'sidebar') document.activeElement.blur();
  if (!target) {
    if (terminalClosed() && !isAnyModalOpen()) toggleTerminal();
    else if (!isAnyModalOpen() && document.querySelector('.task-card, .column-add')) setFocusZone('board');
    return;
  }
  dropSidebarZone();
  if (target === 'terminal') focusTerminalPane();
  else focusPaneTarget(target);
}

// The board stands where the terminal was, so the way back into the content opens the terminal again.
function terminalClosed() {
  return viewMode === 'session' && terminalAvailable() && !wantsTerminal() && !runningTerminals.has(currentSessionId);
}

function contentTarget() {
  if (!shellDrawerEl().hidden && shellDrawer.frame) return shellDrawer.frame.el;
  return terminalSelected() ? 'terminal' : viewMode === 'session' && paneFocusTarget(activePaneView());
}

// Moves between the sidebar and the content on screen, and never changes the tab. A click into a frame
// from another origin fires no focusin, so focusZone can still say 'sidebar' there: the real focus decides.
function toggleSidebarFocus() {
  const area = focusArea();
  const onBoard = !area && focusZone !== 'sidebar' && !contentTarget();
  if (isAnyModalOpen() || area === 'sidebar' || !(area || onBoard)) {
    focusContent(area);
    return;
  }
  dropPanelFocus();
  leaveTerminalPane();
}

function toggleShowFocus() {
  if (focusArea() === 'panel') {
    leavePanel();
    return;
  }
  if (!railWanted()) return;
  const items = dockItems();
  const pick = itemToFocus(railOf(railOwner()), railIds(items));
  if (!pick) return;
  closeSidePanels();
  const onScreen = dockOnScreen(items);
  if (pick !== RAIL_CARD) {
    if (onScreen !== pick) dockRailCommand(pick);
    focusDockItem(pick);
    return;
  }
  if (onScreen && onScreen !== RAIL_CARD) showState.docked = true;
  if (onScreen !== RAIL_CARD || showState.collapsed) {
    openCardHere();
    renderShow();
  }
  focusShowBody();
}

// Idempotent: runs on every view change, so whichever path changed the view lands here.
function syncTerminal() {
  const btn = document.getElementById('terminal-toggle');
  const on = wantsTerminal();
  // A focused frame keeps the keys after its pane hides, and then the board never sees them.
  const hides = railWanted() ? '#terminal-pane' : '#terminal-pane, #show-card, #dock-addon, #dock-rail';
  if (!on && document.activeElement.closest(hides)) document.activeElement.blur();
  const arrived = viewMode === 'session' ? currentSessionId : null;
  if (shellDrawer.frame?.session && shellDrawer.frame.session !== arrived) hideShellDrawer();
  if (btn) {
    const show = terminalAvailable() && !hasTerminalTab() && viewMode === 'session' && currentSessionId;
    btn.style.display = show ? '' : 'none';
    btn.classList.toggle('active', on);
  }
  syncPanes();
  const view = `${arrived}:${on}`;
  // Only on a change of session or terminal state, so a panel opened by hand over the terminal stays.
  if (view !== termState.syncedView) {
    termState.syncedView = view;
    // The terminal shows the same conversation, so the log panel only takes width; it comes back when the terminal goes,
    // unless the rail's panel has its place.
    if (on && messagePanelOpen) {
      toggleMessagePanel();
      termState.panelHidden = true;
    } else if (!on && arrived && termState.panelHidden && !railPanelBeside()) toggleMessagePanel();
  }
  pushTerminalClaims();
  if (!on) {
    // A hidden xterm textarea drops focus, but a display:none iframe keeps it and would take keys unseen.
    if (termState.shown && terminalPaneFocused()) {
      terminalHadFocus = false;
      document.activeElement.blur();
    }
    termState.shown = false;
    termState.focusNext = false;
    termState.openedByUser = null;
    syncCloseGuard();
    // Hiding keeps the socket so Ctrl+` back is instant.
    const keepSocket = termState.sessionId === currentSessionId && viewMode === 'session';
    if (termState.sessionId && !keepSocket) detachTerminal();
    return;
  }
  const wasShown = termState.shown;
  termState.shown = true;
  syncCloseGuard();
  if (termState.sessionId !== currentSessionId) openTerminal(currentSessionId, terminalOpenMode(currentSessionId));
  else if (!wasShown) onTerminalShown(takeTerminalFocus(currentSessionId));
}

// Only paths the user drives call this; restores, deep links and refreshes call fetchTasks, so they never take focus.
async function openSession(sessionId) {
  setSessionDismissed(sessionId, false);
  // Awaited only when missing, so opening a loaded session stays synchronous up to fetchTasks.
  if (!sessions.some((s) => s.id === sessionId)) await ensureSessionLoaded(sessionId);
  defaultToTerminalOnFirstOpen(sessionId);
  const alreadyOpen = sessionId === currentSessionId && viewMode === 'session' && termState.shown;
  if (!alreadyOpen) termState.openedByUser = sessionId;
  else if (termState.attached && promptAwaitsUser(sessionId)) focusTerminalPane();
  markSessionRead(sessionId);
  return fetchTasks(sessionId);
}

// Selecting a session only shows its terminal; focus follows an explicit toggle, a new session, or
// the user opening a session that waits on a prompt, since answering it is why they opened it.
function takeTerminalFocus(sessionId) {
  const opened = termState.openedByUser === sessionId;
  termState.openedByUser = null;
  const focus = termState.focusNext || newSpecs.has(sessionId) || (opened && promptAwaitsUser(sessionId));
  termState.focusNext = false;
  return focus;
}

// The terminal attaches asynchronously; by then the user may be typing elsewhere or reading a modal.
// A session on the trust dialog has no transcript yet, so it may not be in `sessions`.
function promptAwaitsUser(sessionId) {
  if (isAnyModalOpen() || document.activeElement?.matches(TEXT_FIELD_SELECTOR)) return false;
  if (trustWaiting.has(sessionId)) return true;
  const session = sessions.find((s) => s.id === sessionId);
  return !!session && isWaitingSession(session);
}

function onTerminalShown(focus = true) {
  requestAnimationFrame(() => {
    terminalFrameSend('refresh');
    if (focus) focusTerminalPane();
  });
}

function focusTerminalPane() {
  focusSideOf(terminalPane);
  const prompt = document.getElementById('terminal-prompt');
  if (prompt.classList.contains('visible')) prompt.querySelector('button')?.focus();
  else if (termFrame.inited) {
    focusFrame(termFrame.el);
    terminalFrameSend('focus');
  }
  // After a page load the frame may still be loading; its socket's ready takes the focus then.
  else termState.focusNext = true;
}

// Where the focus goes back to when an overlay that took it hides. A frame keeps the keys after it
// hides, so the focus leaves it first.
function focusOrigin() {
  return terminalPaneFocused() ? 'terminal' : document.activeElement;
}

function returnFocusTo(origin) {
  document.activeElement.blur();
  if (origin === 'terminal') focusTerminalPane();
  else if (origin?.isConnected) focusPaneTarget(origin);
}

function leaveTerminalPane() {
  terminalHadFocus = false;
  document.activeElement.blur();
  setFocusZone('sidebar');
}

// Chrome puts frames in one process per site, and a site ignores the port. Served from another
// loopback name, the terminal runs in its own renderer, so board work never delays a key or a frame.
// localhost maps to [::1], not 127.0.0.1: Chrome reaches localhost over IPv6, and some Windows
// machines drop fresh IPv4 loopback connects in bursts, which stalls a socket for seconds.
// A board on [::1] keeps the terminal in its process, because frame-ancestors cannot name an IPv6
// literal; so does any other host, which has no second name.
function terminalFrameOrigin(loc = location) {
  const other = { localhost: '[::1]', '127.0.0.1': 'localhost' }[loc.hostname];
  return other ? `${loc.protocol}//${other}${loc.port ? `:${loc.port}` : ''}` : loc.origin;
}

function ensureTerminalFrame() {
  if (termFrame.ready) return termFrame.ready;
  const isolated = termFrame.sameOrigin ? location.origin : terminalFrameOrigin();
  // A host that does not answer on the other name (IPv6 turned off) still gets a terminal, in this
  // process, and later loads skip the wait.
  const ready = loadTerminalFrame(isolated, TERMINAL_FRAME_ISOLATED_MS).catch(async (err) => {
    if (isolated === location.origin) throw err;
    await loadTerminalFrame(location.origin, TERMINAL_FRAME_LOAD_MS);
    termFrame.sameOrigin = true;
  });
  termFrame.ready = ready;
  ready.catch(() => {
    if (termFrame.ready === ready) termFrame.ready = null;
  });
  return ready;
}

function createTerminalFrame(
  className,
  title,
  origin = termFrame.sameOrigin ? location.origin : terminalFrameOrigin(),
) {
  const el = document.createElement('iframe');
  el.className = className;
  el.title = title;
  el.allow = 'clipboard-read; clipboard-write';
  el.src = `${origin}/terminal.html#p=${encodeURIComponent(location.origin)}`;
  return { el, origin };
}

// The answer to a frame's `loaded`: the frame is new, so it gets everything again.
function initTerminalFrame(frameState, post) {
  const themeOptions = terminalThemeOptions();
  frameState.inited = false;
  frameState.claims = null;
  frameState.theme = JSON.stringify(themeOptions);
  post('init', terminalInitOptions(themeOptions));
}

function loadTerminalFrame(origin, timeoutMs) {
  termFrame.el?.remove();
  const { el } = createTerminalFrame('terminal-frame', 'Terminal', origin);
  resetTerminalFrame({ el, origin });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (termFrame.el !== el || termFrame.inited) return;
      el.remove();
      termFrame.el = null;
      reject(new Error('The terminal did not load.'));
    }, timeoutMs);
    termFrame.resolve = () => {
      clearTimeout(timer);
      resolve();
    };
    document.getElementById('terminal-host').appendChild(el);
  });
}

function sendTerminalTheme() {
  const options = terminalThemeOptions();
  const key = JSON.stringify(options);
  for (const [frame, post] of [
    [termFrame, postToTerminalFrame],
    [kanbotState, postToKanbotFrame],
    ...[...shellFrames.values()].map((s) => [s, s.post]),
  ]) {
    if (!frame.inited || key === frame.theme) continue;
    frame.theme = key;
    post('theme', { options });
  }
}

// Keyed on the colors, and style is watched, because under the hub a theme change lands in two
// steps: the class flips while the old pick's inline vars are still on body, then the SDK swaps them.
new MutationObserver(sendTerminalTheme).observe(document.body, {
  attributes: true,
  attributeFilter: ['class', 'data-color-theme', 'style'],
});

function postToTerminalFrame(t, data) {
  termFrame.el.contentWindow?.postMessage({ ...data, type: TERMINAL_MSG + t }, termFrame.origin);
}

function terminalFrameSend(t, data) {
  if (termFrame.inited) postToTerminalFrame(t, data);
}

window.addEventListener('message', (e) => {
  if (!termFrame.el || e.source !== termFrame.el.contentWindow || e.origin !== termFrame.origin) return;
  const m = e.data;
  if (typeof m?.type === 'string' && m.type.startsWith(TERMINAL_MSG))
    onTerminalFrameMessage(m.type.slice(TERMINAL_MSG.length), m);
});

function terminalInitOptions(themeOptions) {
  return {
    fontFamily:
      appConfig.terminal.fontFamily ||
      getComputedStyle(document.body).getPropertyValue('--font-mono').trim() ||
      'monospace',
    fontSize: currentTerminalFontSize(),
    scrollback: appConfig.terminal.scrollback,
    themeOptions,
  };
}

function openTerminalLink({ href, ctrl, shift }) {
  if (typeof href === 'string' && isLocalHref(href)) return openLocalHref(href, linkPlace(ctrl, shift));
  const url = linkUrl(href);
  if (url) hub.openExternal(url);
}

function sessionFolders(sid) {
  const s = sessions.find((x) => x.id === sid);
  return [s?.cwd, s?.project];
}

async function answerTerminalPaths({ id, paths }, bases, post) {
  const found = await getJson('/api/file/existing', {}, { method: 'POST', body: { paths, bases } });
  post('paths', { id, paths, found });
}

function onTerminalFrameMessage(t, m) {
  const socket = termState.socket;
  const current = socket && m.socketId === socket.id;
  if (t === 'loaded') {
    // A second load is the frame reloaded (its context menu), with no terminal and no socket.
    const themeOptions = terminalThemeOptions();
    resetTerminalFrame({ reload: termFrame.reload || termFrame.inited, theme: JSON.stringify(themeOptions) });
    postToTerminalFrame('init', terminalInitOptions(themeOptions));
  } else if (t === 'term') {
    termFrame.inited = true;
    pushTerminalClaims();
    // A theme change between init and now was dropped.
    sendTerminalTheme();
    termFrame.resolve?.();
    if (termFrame.reload) {
      termFrame.reload = false;
      reconnectTerminal();
    }
  } else if (t === 'key') replayKey(m, isTabKey(m) ? termFrame.el : document.getElementById('terminal-key-proxy'));
  else if (t === 'link') openTerminalLink(m);
  else if (t === 'paths') answerTerminalPaths(m, sessionFolders(termState.sessionId), postToTerminalFrame);
  // Chrome does not always fire focusin on the iframe element when its content takes focus.
  else if (t === 'focused') {
    terminalHadFocus = terminalPaneFocused();
    if (terminalHadFocus) {
      focusSideOf(terminalPane);
      watchPaneFrameFocus();
    }
  } else if (t === 'opening') {
    if (current) clearTimeout(socket.aliveTimer);
  } else if (t === 'output') {
    if (current && terminalBootTimer) hideTerminalBoot();
  } else if (t === 'ws') {
    if (!current) return;
    if (m.msg?.t === 'ready') socket.readyAt = Date.now();
    else if (m.msg?.t === 'error') socket.refused = true;
    onTerminalMessage(socket.sessionId, m.msg, m.tail);
  } else if (t === 'close') {
    if (current) onTerminalSocketClose(socket, m.code);
  }
}

// The frame hands back the keys the board acts on. Replaying them on a textarea inside the pane gives
// the document listeners the target they saw when xterm lived here: the shortcut runs, the SDK
// forwards a hub key, and the text-field guard keeps the board's own keys out.
function replayKey(m, target) {
  target.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: m.key,
      code: m.code,
      ctrlKey: !!m.ctrl,
      altKey: !!m.alt,
      shiftKey: !!m.shift,
      metaKey: !!m.meta,
      bubbles: true,
      cancelable: true,
    }),
  );
}

// [code, key, key with Shift] on a US layout. Each is probed by code alone and by key alone, so a claim
// holds on any layout exactly when the shortcut would. Hub keys are not probed: the frame gets the
// hub's combos and matches them with the SDK's comboOf.
const TERMINAL_PROBE_KEYS = [
  ...[...'abcdefghijklmnopqrstuvwxyz'].map((k) => [`Key${k.toUpperCase()}`, k, k.toUpperCase()]),
  ...[...')!@#$%^&*('].map((s, n) => [`Digit${n}`, String(n), s]),
  ['Backquote', '`', '~'],
  ['Equal', '=', '+'],
  ['Minus', '-', '_'],
  ['Period', '.', '>'],
  ['NumpadAdd', '+', '+'],
  ['NumpadSubtract', '-', '-'],
  ['Numpad0', '0', '0'],
  ...['Left', 'Right', 'Up', 'Down'].map((d) => [`Arrow${d}`, `Arrow${d}`, `Arrow${d}`]),
];

function terminalClaims() {
  const keys = [];
  for (let bits = 0; bits < 16; bits++) {
    const mods = { ctrlKey: !!(bits & 1), altKey: !!(bits & 2), shiftKey: !!(bits & 4), metaKey: !!(bits & 8) };
    for (const [code, base, shifted] of TERMINAL_PROBE_KEYS) {
      const key = mods.shiftKey ? shifted : base;
      for (const probe of [
        { ...mods, key: 'Unidentified', code },
        { ...mods, key, code: '' },
      ]) {
        if (terminalShortcut(probe, true)) keys.push(probe);
      }
    }
  }
  return keys;
}

let terminalClaimsQueued = false;

// The claims depend on state (the hub's welcome, a slow connect, the session), so every change re-sends
// them. One state change calls this several times, and the probe is about 1,500 shortcut checks.
function keyClaims() {
  return { keys: terminalClaims(), forward: hub.forwardCombos() };
}

function bridgeClaims(claims) {
  const review = reviewItems().length ? REVIEW_SEND_CLAIMS : [];
  return { ...claims, keys: [...claims.keys, ...ZOOM_CLAIMS, ...PANE_CLAIMS, ...review] };
}

function sendBridgeClaimsAll(frames, base) {
  const rest = frames.filter((f) => f !== showState.frame);
  sendBridgeClaims(rest, base);
  if (rest.length < frames.length)
    sendBridgeClaims([showState.frame], { ...base, keys: [...base.keys, ...SHOW_CLAIMS] });
}

// A hub app in a URL pane runs the SDK, which hands back these keys (hub protocol §5.2). Only keys with
// Ctrl, Alt or Meta, so the page keeps Escape, brackets and its own letter keys, plus the plain keys
// its hub:hostReady named.
function sendHostKeys(frames, bridged) {
  const modified = (k) => k.ctrlKey || k.altKey || k.metaKey;
  for (const f of frames) {
    const plain = f.hostPlainKeys || [];
    const keys = bridged.keys.filter((k) => modified(k) || plain.includes(k.key));
    const sig = JSON.stringify(keys);
    const origin = URL.parse(f.src)?.origin;
    if (!origin || origin === 'null' || f.hostKeysSig === sig) continue;
    f.hostKeysSig = sig;
    f.contentWindow?.postMessage({ type: 'hub:hostKeys', keys }, origin);
  }
}

const urlPaneFrames = () => [...paneViews.querySelectorAll('.pane-url-frame')];

// The server is asked each time, because another program can take the port of an add-on whose server ended.
async function isAddonOrigin(sid, origin) {
  for (const a of allAddons(addonsOf(sid))) {
    if (URL.parse(a.url)?.origin !== origin) continue;
    if (!a.run || (await requestAddonStart(a.id)).state === 'up') return true;
  }
  return false;
}

// The dock or URL pane frame a message came from, when the message's origin is that frame's page.
function pageFrameOf(e) {
  const dock = dockFrameEls().find((f) => f.contentWindow === e.source);
  const frame = dock || urlPaneFrames().find((f) => f.contentWindow === e.source);
  return frame && URL.parse(frame.src)?.origin === e.origin ? { dock, frame } : {};
}

// An add-on page asks the board to open a local path (`cck-addon:open` {path, pane?, reveal?}):
// the preview modal, with `pane` a pane of the session, with `reveal` the file manager.
window.addEventListener('message', async (e) => {
  const { type, path: target, reveal, pane } = e.data || {};
  if (type !== 'cck-addon:open' || typeof target !== 'string' || !isLocalHref(target)) return;
  const { dock, frame } = pageFrameOf(e);
  const sid = dock ? dockSid : paneSessionId();
  if (!frame || !(await isAddonOrigin(sid, e.origin))) return;
  if (reveal === true) revealPath(target);
  else if (pane === true) addPane(target, { sid, show: true });
  else openPreviewByPath(target, undefined, undefined, sid);
});

// Any click on the board activates it, so the page must hold the focus too.
const userActedIn = (frame) =>
  navigator.userActivation?.isActive && document.activeElement === frame && document.hasFocus();

// The relay between an add-on page and its session (lib/addon-relay.js). `frame.relay` is {sid, id, on}: the session
// and the add-on the frame was made for, and whether its page connected. It never comes from the page.
const relayPath = ({ id, sid }) => apiPath`/api/addons/${id}/relay/${sid}`;

// One read at a time for each frame. A change that comes in during a read starts one more.
async function sendRelayState(frame) {
  const { relay } = frame;
  if (!relay?.on) return;
  relay.stale = true;
  if (relay.reading) return;
  relay.reading = true;
  while (relay.stale) {
    relay.stale = false;
    const { sid } = relay;
    const { record, code } = await paneRequest('GET', relayPath(relay));
    if (relay.stale) continue;
    const state = { type: 'cck-addon:state', v: 1 };
    if (record) postToFrame(frame, { ...state, relay: true, sessionId: sid, record });
    else if (code === 'no_contract' || code === 'no_addon') postToFrame(frame, { ...state, relay: false });
  }
  relay.reading = false;
}

function refreshRelays(matches = () => true) {
  for (const f of [...dockFrameEls(), ...urlPaneFrames()]) if (f.relay && matches(f.relay)) sendRelayState(f);
}

// A dock frame whose URL is the same in the next session stays, and its page then serves that session.
function moveDockRelays(sid) {
  for (const f of dockFrameEls()) {
    if (!f.relay) continue;
    f.relay.sid = sid;
    sendRelayState(f);
    sendSettings(f);
  }
}

const pageRefused = (message) => ({ ok: false, errors: [{ at: '', message }] });

// What an add-on page sends counts as the user's, so it needs the user's click or key. Null when the board takes it.
function pageRefusal(frame, sessionId) {
  if (!userActedIn(frame)) {
    return pageRefused('The board takes this only right after a click or a key press in the page');
  }
  // The page can still show the session before a switch, whose request ids can be the same.
  return sessionId === frame.relay.sid ? null : pageRefused('The page shows another session now. Send it again');
}

async function setPageSettings(frame, { values }) {
  const { id, sid } = frame.relay;
  const out = await paneRequest('PUT', apiPath`/api/addons/${id}/settings`, { session: sid, scope: 'session', values });
  return out.error ? pageRefused(out.error) : { ok: true };
}

// The page of an add-on gets the values of its settings when it connects and when one changes.
function sendSettings(frame) {
  const { relay } = frame;
  const addon = relay?.on && allAddons(addonsOf(relay.sid)).find((a) => a.id === relay.id);
  if (!addon?.settings) return;
  const values = Object.fromEntries(addon.settings.map(({ key }) => [key, addon.values[key].value]));
  const sig = JSON.stringify([relay.sid, values]);
  if (sig === relay.settingsSig) return;
  relay.settingsSig = sig;
  postToFrame(frame, { type: 'cck-addon:settings', v: 1, sessionId: relay.sid, values });
}

function refreshSettings(sid) {
  for (const f of [...dockFrameEls(), ...urlPaneFrames()]) if (f.relay?.sid === sid) sendSettings(f);
}

async function relayPush(frame, { type, items, push }) {
  const { relay } = frame;
  const path = `${relayPath(relay)}/push${type === 'cck-addon:deliver' ? `/${encodeURIComponent(push)}/deliver` : ''}`;
  const out = await newSessionPost(path, { items }, 'Not sent');
  if (out.error) return out.errors ? { ok: false, errors: out.errors } : pageRefused(out.error);
  if (out.markdown) toastDelivery(out, 'answer');
  return { ok: true, push: out.push, delivered: out.delivered };
}

window.addEventListener('message', async (e) => {
  const { type, v, n } = e.data || {};
  if (!['cck-addon:connect', 'cck-addon:push', 'cck-addon:deliver', 'cck-addon:set'].includes(type)) return;
  const { frame } = pageFrameOf(e);
  if (!frame?.relay) return;
  if (type === 'cck-addon:connect') {
    if (v !== 1) return;
    frame.relay.on = true;
    frame.relay.settingsSig = null;
    sendRelayState(frame);
    sendSettings(frame);
    return;
  }
  const handle = type === 'cck-addon:set' ? setPageSettings : relayPush;
  const result = pageRefusal(frame, e.data.sessionId) ?? (await handle(frame, e.data));
  postToFrame(frame, { type: 'cck-addon:pushResult', n, ...result });
});

window.addEventListener('message', (e) => {
  const type = e.data?.type;
  if (type !== 'hub:hostKey' && type !== 'hub:hostReady') return;
  const { dock, frame } = pageFrameOf(e);
  if (!frame) return;
  if (type === 'hub:hostReady') {
    if (!dock) {
      frame.parentElement.classList.add('keys-bridged');
      grantPaneFocus(frame.parentElement);
    } else {
      frame.keysShared = true;
      const waits = dockFrames.get(dockFocusWait) === dock && document.activeElement.closest('#dock-addon');
      if (waits) focusDockItem(dockFocusWait);
    }
    const plain = Array.isArray(e.data.plainKeys) ? e.data.plainKeys.filter((k) => typeof k === 'string') : [];
    if (plain.length) {
      frame.hostPlainKeys = plain;
      pushTerminalClaims();
    }
    return;
  }
  // A page has focus when it gets a keydown, even one that never posts its focus.
  if (dock) setDockFrameFocused(dock, true);
  replayKey(e.data, frame);
});

function pushTerminalClaims() {
  if (terminalClaimsQueued) return;
  terminalClaimsQueued = true;
  queueMicrotask(() => {
    terminalClaimsQueued = false;
    const bridged = bridgedFrameEls();
    const urlFrames = urlPaneFrames();
    const dockEls = dockFrameEls();
    if (
      !termFrame.inited &&
      !kanbotState.inited &&
      !bridged.length &&
      !urlFrames.length &&
      !dockEls.length &&
      !shellFrames.size
    )
      return;
    const claims = keyClaims();
    const base = bridgeClaims(claims);
    sendBridgeClaimsAll(bridged, base);
    // These pages hold no review comments and can have a Send button of their own, so they keep Ctrl+Enter.
    const ownKeys = base.keys.filter((k) => !REVIEW_SEND_CLAIMS.includes(k));
    const pageKeys = [...ownKeys, ...claims.forward.flatMap(comboClaims)];
    sendHostKeys(urlFrames, { keys: pageKeys });
    sendHostKeys(dockEls, { keys: [...pageKeys, ...DOCK_CLAIMS] });
    const sig = JSON.stringify(claims);
    sendFrameClaims(kanbotState, claims, sig, postToKanbotFrame);
    const termClaims = hasTerminalTab()
      ? { ...claims, keys: [...claims.keys, ...TAB_KEY_CLAIMS], keepTyped: IS_MAC ? '[]{}|€' : '' }
      : claims;
    sendFrameClaims(termFrame, termClaims, JSON.stringify(termClaims), terminalFrameSend);
    if (!shellFrames.size) return;
    const shellClaims = { ...claims, keys: [...claims.keys, ...SHELL_PANE_CLAIMS] };
    const shellSig = JSON.stringify(shellClaims);
    for (const s of shellFrames.values()) sendFrameClaims(s, shellClaims, shellSig, s.post);
  });
}

function sendFrameClaims(frameState, claims, sig, send) {
  if (!frameState.inited || sig === frameState.claims) return;
  frameState.claims = sig;
  send('claims', claims);
}

function terminalTheme() {
  const css = getComputedStyle(document.body);
  const v = (name) => css.getPropertyValue(name).trim();
  const theme = {
    background: v('--bg-deep'),
    foreground: v('--text-primary'),
    cursor: v('--accent'),
    cursorAccent: v('--bg-deep'),
    selectionBackground: v('--accent-dim'),
  };
  for (const name of ANSI_COLOR_NAMES) {
    theme[name] = v(`--ansi-${name}`);
    theme[`bright${name[0].toUpperCase()}${name.slice(1)}`] = v(`--ansi-bright-${name}`);
  }
  return theme;
}

function terminalThemeOptions() {
  return {
    theme: terminalTheme(),
    // Claude Code on a dark theme (pinned, or output from before it saw the OSC 11 reply) draws
    // fixed 256/truecolor values no palette reaches; 3 keeps them readable and still blue.
    minimumContrastRatio: isLightTheme() ? 3 : 1,
  };
}

function clampTerminalFont(v) {
  return Math.min(TERMINAL_FONT_MAX, Math.max(TERMINAL_FONT_MIN, v));
}

function terminalFontSize() {
  const saved = Number.parseInt(store.getItem(TERMINAL_FONT_KEY), 10);
  return saved ? clampTerminalFont(saved) : appConfig.terminal.fontSize;
}

function currentTerminalFontSize() {
  termState.fontSize ??= terminalFontSize();
  return termState.fontSize;
}

function adjustTerminalFontSize(step) {
  const current = currentTerminalFontSize();
  const size = step === 0 ? appConfig.terminal.fontSize : clampTerminalFont(current + step);
  if (size !== current) {
    if (step === 0) store.removeItem(TERMINAL_FONT_KEY);
    else store.setItem(TERMINAL_FONT_KEY, String(size));
    termState.fontSize = size;
    terminalFrameSend('font', { size });
    for (const s of shellFrames.values()) if (s.inited) s.post('font', { size });
    layoutShow();
  }
  showToast(`Terminal ${size}px`);
}

function setTerminalStatus(text) {
  document.getElementById('terminal-status').textContent = text;
}

function hideTerminalPrompt() {
  document.getElementById('terminal-prompt').classList.remove('visible');
}

const TERMINAL_BOOT_VERBS = ['Waking Claude…', 'Clawding…', 'Warming up the terminal…', 'Summoning the session…'];
const TERMINAL_BOOT_MAX_MS = 15000;
// The server answers `ready` as soon as the socket attaches, even before Claude draws, so a wait
// this long is the connection: under the hub a loopback connect can hang until its timeout.
const TERMINAL_SLOW_CONNECT_MS = 1500;
let terminalBootTimer = null;
let terminalSlowTimer = null;

// A new PTY shows only a blinking cursor until Claude draws its first frame.
function showTerminalBoot() {
  document.getElementById('terminal-boot-verb').textContent = pickRandom(TERMINAL_BOOT_VERBS);
  document.getElementById('terminal-boot').classList.add('visible');
  clearTimeout(terminalBootTimer);
  terminalBootTimer = setTimeout(() => {
    if (!terminalConnectSlow()) hideTerminalBoot();
  }, TERMINAL_BOOT_MAX_MS);
}

function hideTerminalBoot() {
  clearTimeout(terminalBootTimer);
  terminalBootTimer = null;
  clearTerminalSlow();
  document.getElementById('terminal-boot').classList.remove('visible');
}

function clearTerminalSlow() {
  clearTimeout(terminalSlowTimer);
  terminalSlowTimer = null;
  document.getElementById('terminal-boot').classList.remove('slow');
  pushTerminalClaims();
}

function terminalConnectSlow() {
  return document.getElementById('terminal-boot').classList.contains('slow');
}

function reconnectTerminal() {
  const id = termState.sessionId;
  if (id) openTerminal(id, terminalOpenMode(id));
}

function showTerminalPrompt(sessionId, title, detail, choices, output = '') {
  const el = document.getElementById('terminal-prompt');
  const tail = output ? `<pre class="${TINTED_PRE_CLASS} terminal-prompt-output">${escapeHtml(output)}</pre>` : '';
  el.innerHTML = `<div class="terminal-prompt-text"><div class="terminal-prompt-title">${escapeHtml(title)}</div><div>${escapeHtml(detail)}</div></div>${tail}<div class="terminal-prompt-actions">${choices
    .map(
      ([mode, label]) =>
        `<button type="button" class="btn btn-secondary" data-mode="${escapeHtml(mode)}">${escapeHtml(label)}</button>`,
    )
    .join('')}</div><div class="sp-hint"><kbd>Esc</kbd> hides the terminal</div>`;
  hideTerminalBoot();
  el.querySelectorAll('button[data-mode]').forEach((b) => {
    b.onclick = () => openTerminal(sessionId, b.dataset.mode);
  });
  el.classList.add('visible');
  el.querySelector('button')?.focus();
}

// Closing the page leaves the PTY running, but Ctrl+W meant for the prompt closes the tab, so ask first.
// Under the hub the top frame asks: browsers do not reliably show the dialog for a frame.
function setTerminalAttached(on) {
  termState.attached = on;
  syncCloseGuard();
  pushTerminalClaims();
}

// A hidden pane stays attached, but Ctrl+W can only be meant for a terminal on screen.
function syncCloseGuard() {
  const on = (termState.attached && termState.shown) || kanbotOnScreen();
  if (termState.closeGuard === on) return;
  termState.closeGuard = on;
  hub.closeGuard(on);
}

window.addEventListener('beforeunload', (e) => {
  if (termState.closeGuard && !hub.inHub) e.preventDefault();
});

// A config-dir switch in the hub reloads this page, and coming back should put the cursor where it was.
// The hub's palette takes focus first and clears activeElement here, so the last focus inside this
// page is tracked instead; focus leaving the frame keeps it.
let terminalHadFocus = false;
let passTerminalZoneOn = false;
document.addEventListener('focusin', () => {
  terminalHadFocus = terminalPaneFocused();
});
document.addEventListener('focusout', (e) => {
  if (e.relatedTarget) return;
  setTimeout(() => {
    if (document.hasFocus()) terminalHadFocus = terminalPaneFocused();
  });
});
// The hub hands focus back by focusing this frame after a palette closes, and focus does not
// pass on into the nested terminal frame by itself. The hub makes this frame inert while the
// palette is open, which can blur the terminal frame, so activeElement no longer says it had focus.
// Without inert (the app launcher), activeElement stays the frame element while the frame has no focus.
// Chrome fires this before focusin when a click or a focus() call in this page takes focus from the
// frame, so it waits a task and gives way to whatever took focus.
let boardPointerDown = false;
document.addEventListener(
  'pointerdown',
  () => {
    boardPointerDown = true;
    passTerminalZoneOn = false;
  },
  true,
);
for (const type of ['pointerup', 'pointercancel']) {
  document.addEventListener(type, () => (boardPointerDown = false), true);
}
window.addEventListener('focus', () => {
  if (boardPointerDown || refocusingFrame) return;
  setTimeout(() => {
    const active = document.activeElement;
    if (active.matches('.pane-view.on > .pane-frame')) focusPaneTarget(active);
    if (terminalHadFocus && termState.shown && (active === document.body || active === termFrame.el)) {
      focusTerminalPane();
    }
  });
});
// A board with no session open passes the zone on, so a stop at an empty config dir keeps it. So does a
// board whose session has no terminal for an inherited terminal zone, until the user picks a zone here.
window.addEventListener('pagehide', () => {
  if (termState.attached && termState.shown && terminalHadFocus) tabStore.setItem(FOCUS_ZONE_KEY, 'terminal');
  else if (passTerminalZoneOn) return;
  else if (currentSessionId || focusZone === 'sidebar') tabStore.setItem(FOCUS_ZONE_KEY, focusZone);
});

// While the hub shows another app this frame cannot take focus, so terminalHadFocus lets the
// window focus handler finish the restore when the hub focuses this frame.
function restoreTerminalFocus(zone, sessionId) {
  if (zone !== 'terminal') return;
  if (!wantsTerminalFor(sessionId)) {
    passTerminalZoneOn = true;
    return;
  }
  termState.focusNext = true;
  terminalHadFocus = true;
}

// The terminal stands in for the board, so it takes the board zone however focus arrives
// (Tab, Alt+`, a click); leaveTerminalPane hands it back to the sidebar.
function takeBoardZone() {
  if (focusZone === 'sidebar') dropSidebarZone();
}
terminalPane.addEventListener('focusin', takeBoardZone);
terminalPane.addEventListener('focusin', () => focusSideOf(terminalPane));
railBox.addEventListener('focusin', (e) => {
  if (e.target.closest('#show-card, #dock-addon, #dock-rail')) takeBoardZone();
});
paneViews.addEventListener('focusin', takeBoardZone);

function detachTerminal() {
  const had = termState.socket;
  termState.socket = null;
  termState.sessionId = null;
  clearTimeout(termState.retryTimer);
  termState.retryTimer = null;
  setTerminalAttached(false);
  if (had) terminalFrameSend('detach');
  hideTerminalPrompt();
  hideTerminalBoot();
}

// The frame owns the socket and xterm; the board picks the session, the mode and when to retry.
async function openTerminal(sessionId, mode, attempt = 0) {
  detachTerminal();
  termState.sessionId = sessionId;
  const socket = { id: ++terminalSocketSeq, sessionId, mode, attempt, readyAt: 0, refused: false };
  termState.socket = socket;
  if (!attempt) setTerminalStatus('');
  // Even a settled await resumes only after the caller's render, so a loaded frame is used at once.
  if (!termFrame.inited) {
    try {
      await ensureTerminalFrame();
    } catch (e) {
      if (termState.socket === socket) setTerminalStatus(e.message);
      return;
    }
    if (termState.socket !== socket) return;
  }
  if (!attempt) {
    showTerminalBoot();
    terminalSlowTimer = setTimeout(() => {
      if (termState.socket !== socket) return;
      document.getElementById('terminal-boot').classList.add('slow');
      pushTerminalClaims();
    }, TERMINAL_SLOW_CONNECT_MS);
  }
  const spec = newSpecs.get(sessionId);
  terminalFrameSend('open', {
    socketId: socket.id,
    reset: !attempt,
    hello: {
      token: terminalToken,
      id: sessionId,
      mode,
      ...(spec?.mode === mode && {
        cwd: spec.cwd,
        name: spec.name,
        worktree: spec.worktree,
        model: spec.model,
        effort: spec.effort,
        prompt: spec.prompt,
        edit: spec.edit,
        extraArgs: spec.extraArgs,
        forkOf: spec.forkOf,
      }),
    },
  });
  // Chrome shows a crashed frame as a sad face and does not reload it, so a dead frame only shows as silence.
  socket.aliveTimer = setTimeout(() => {
    if (termState.socket !== socket) return;
    dropTerminalFrame();
    openTerminal(sessionId, mode, attempt);
  }, TERMINAL_FRAME_ALIVE_MS);
}

function dropTerminalFrame() {
  termFrame.el?.remove();
  resetTerminalFrame({ el: null, ready: null });
}

function onTerminalSocketClose(socket, code) {
  termState.socket = null;
  setTerminalAttached(false);
  const { sessionId, mode, attempt } = socket;
  // A refusal already shows the server's reason, and retrying would only repeat it, unless the
  // reason was a token that the hub has since replaced (4001).
  if (socket.refused && code === 4001) {
    refreshTerminalToken().then((ok) => {
      if (ok && termState.sessionId === sessionId) openTerminal(sessionId, mode, attempt + 1);
    });
    return;
  }
  if (socket.refused || document.getElementById('terminal-prompt').classList.contains('visible')) return;
  const stable = socket.readyAt && Date.now() - socket.readyAt > TERMINAL_STABLE_MS;
  retryTerminal(sessionId, stable ? 0 : attempt);
}

function terminalOpenMode(sessionId) {
  return newSpecs.get(sessionId)?.mode ?? 'auto';
}

// The server moved the PTY to the session picked in `claude --resume`; reattaching under that id
// replays the same screen, and the placeholder gives way to the real card.
function adoptPickedSession(oldId, id, terminalId) {
  const focused = terminalPaneFocused();
  setSwapHistory(swapHistory.map((x) => (x === oldId ? id : x)));
  setTerminalMode(id, true);
  // Known before the next list, so the rail's panel stays open and the terminal keeps its size.
  if (terminalId) terminalIds.set(id, terminalId);
  forgetPlaceholder(oldId);
  if (currentSessionId !== oldId || viewMode !== 'session') return renderSessions();
  termState.focusNext = focused;
  fetchTasks(id);
}

// The PTY outlives the socket, so a dropped connection (cck restart, sleep, proxy hiccup) reattaches
// to the same screen. Only a socket that stayed up resets the backoff, so a server that accepts and
// then drops every socket still runs out of attempts.
function retryTerminal(sessionId, attempt) {
  const delay = TERMINAL_RETRY_MS[attempt];
  if (delay === undefined) {
    setTerminalStatus('');
    showTerminalPrompt(sessionId, 'Disconnected', 'The connection to the terminal was lost.', [
      [terminalOpenMode(sessionId), 'Reconnect'],
    ]);
    return;
  }
  setTerminalStatus('Reconnecting…');
  termState.retryTimer = setTimeout(() => {
    termState.retryTimer = null;
    if (termState.sessionId === sessionId) openTerminal(sessionId, terminalOpenMode(sessionId), attempt + 1);
  }, delay);
}

function onTerminalMessage(sessionId, msg, tail = '') {
  if (msg.t === 'ready') {
    // The server has the prompt now; a later start of the same placeholder must not send it again.
    const spec = newSpecs.get(sessionId);
    if (spec) {
      spec.prompted ||= !!spec.prompt;
      spec.prompt = null;
    }
    clearTerminalSlow();
    hideTerminalPrompt();
    setTerminalStatus('');
    setTerminalAttached(true);
    if (takeTerminalFocus(sessionId)) focusTerminalPane();
  } else if (msg.t === 'rekey' && typeof msg.id === 'string') {
    adoptPickedSession(sessionId, msg.id, msg.terminalId);
    if (msg.duplicate) showToast('That session is already open here, so this terminal switched to it', 'info');
    else if (msg.elsewhere)
      showToast('That session also runs in another terminal; both write the same transcript', 'error');
  } else if (msg.t === 'live') {
    showTerminalPrompt(
      sessionId,
      'Running in another terminal',
      'Resuming it here too makes both processes write to the same transcript.',
      [
        ['resume', 'Resume anyway'],
        ['shell', 'Shell only'],
      ],
    );
  } else if (msg.t === 'exit') {
    setTerminalAttached(false);
    // A failed exit shows its last lines in the prompt, so the cause stays readable.
    const clean = msg.code === 0 || msg.ended;
    // With no first message there is no transcript to resume, only the same new session to start again.
    const unsent = newSpecs.has(sessionId);
    if (unsent && clean) {
      dropPlaceholder(sessionId);
      return;
    }
    showTerminalPrompt(
      sessionId,
      msg.ended ? 'The terminal was ended' : 'The shell exited',
      clean ? 'Choose how to start again.' : `Exit code ${msg.code}.`,
      unsent
        ? [
            [terminalOpenMode(sessionId), 'Start again'],
            ['shell', 'Shell'],
          ]
        : [
            ['resume', 'Resume'],
            ['shell', 'Shell'],
          ],
      clean ? '' : tail,
    );
  } else if (msg.t === 'error') {
    hideTerminalBoot();
    setTerminalStatus(msg.msg || 'Terminal error');
  }
}

// Detaching first means no exit message reaches the pane, so no Resume prompt shows before the board.
// Terminal mode must go too: left on, opening the session again reconnects in 'auto' and resumes claude.
async function closeTerminalSession(id = termState.sessionId) {
  exitTerminalMode(id);
  await terminalFetch(apiPath`/api/terminals/${id}`, 'DELETE').catch(() => {});
  dropPlaceholder(id);
}

function exitTerminalMode(id) {
  if (id === termState.sessionId) {
    if (terminalPaneFocused()) leaveTerminalPane();
    detachTerminal();
  }
  leaveTerminalSplit(id);
  syncTerminal();
}

// An end from another tab or `dispatch end` must clear terminal mode here too, or focusing the
// session reconnects in 'auto' and resumes claude. The mode set is shared by same-origin tabs, so the
// tab that ended it may have cleared it already while this tab still shows its pane.
function onTerminalEnded(id) {
  if (id === termState.sessionId || terminalModeOn(id)) exitTerminalMode(id);
  dropPlaceholder(id);
}

function openTerminalManager() {
  if (!terminalAvailable()) return;
  // Esc typed in xterm goes to Claude, so the modal would not close on it.
  if (terminalPaneFocused()) leaveTerminalPane();
  document.getElementById('terminal-manager-modal').classList.add('visible');
  renderTerminalManager();
  clearInterval(terminalProcTimer);
  pollTerminalProcStats();
  terminalProcTimer = setInterval(pollTerminalProcStats, TERMINAL_PROC_POLL_MS);
}

function closeTerminalManager() {
  clearInterval(terminalProcTimer);
  hideModalOverlay('terminal-manager-modal');
}

// Each poll costs one OS process query on the server, so it runs only while the modal is on screen.
const TERMINAL_PROC_POLL_MS = 5000;
let terminalProcTimer = 0;
let terminalProcStats = {};

function formatTerminalProc(s) {
  if (!s) return '';
  return `${Math.round(s.rss / 1048576)} MB${s.cpu === null ? '' : ` · ${s.cpu}% CPU`}`;
}

async function pollTerminalProcStats() {
  if (!isOnScreen()) return;
  let cck;
  let host;
  const stats = await getJson('/api/terminals/stats', null, { cache: 'no-store' });
  if (!stats) return;
  ({ cck, host, terminals: terminalProcStats } = stats);
  const parts = [cck && `cck ${formatTerminalProc(cck)}`, host && `terminal host ${formatTerminalProc(host)}`];
  document.getElementById('terminal-manager-stats').textContent = parts.filter(Boolean).join(' · ');
  for (const el of document.querySelectorAll('#terminal-manager-body [data-proc]')) {
    el.textContent = formatTerminalProc(terminalProcStats[el.dataset.proc]);
  }
}

async function renderTerminalManager() {
  const body = document.getElementById('terminal-manager-body');
  let list = [];
  try {
    list = await loadTerminals();
  } catch (e) {
    body.innerHTML = `<div class="terminal-manager-empty">${escapeHtml(e.message)}</div>`;
    return;
  }
  const max = appConfig.terminal?.maxSessions;
  document.getElementById('terminal-manager-count').textContent = max
    ? `${list.length} of ${max} running`
    : `${list.length} running`;
  document.getElementById('terminal-manager-end-all').hidden = list.length < 2;
  if (!list.length) {
    body.innerHTML = '<div class="terminal-manager-empty">No terminals running</div>';
    return;
  }
  list.sort((a, b) => b.startedAt - a.startedAt);
  body.innerHTML = list
    .map((t) => {
      const session = sessions.find((s) => s.id === t.id);
      const name = t.kanbot
        ? 'Kanbot'
        : t.pane
          ? `Shell pane · ${pathBasename(t.cwd)}`
          : session
            ? sessionDisplayName(session)
            : t.id.slice(0, 8);
      const here = t.id === termState.sessionId ? '<span class="terminal-manager-here">this tab</span>' : '';
      const attached = t.clients ? `${t.clients} attached` : 'detached';
      return `<div class="terminal-manager-row${t.clients ? ' attached' : ''}">
        <span class="terminal-manager-dot"></span>
        <div class="terminal-manager-info">
          <div class="terminal-manager-name"><span class="terminal-manager-title">${escapeHtml(name)}</span>${here}</div>
          <div class="terminal-manager-meta">
            <span class="terminal-manager-mode">${escapeHtml(t.mode)}</span>
            <span title="${escapeHtml(`pid ${t.pid}`)}">up ${formatDuration(Date.now() - t.startedAt)}</span>
            <span>${attached}</span>
            <span class="terminal-manager-proc" data-proc="${escapeHtml(t.id)}" title="Memory and CPU of the claude process. Tools it runs are not counted. 100% CPU is one core.">${escapeHtml(formatTerminalProc(terminalProcStats[t.id]))}</span>
            <span class="terminal-manager-cwd" title="${escapeHtml(t.cwd)}">${escapeHtml(pathBasename(t.cwd))}</span>
          </div>
        </div>
        <div class="terminal-manager-actions">
          ${t.pane ? '' : `<button type="button" class="btn btn-secondary" data-open="${escapeHtml(t.id)}"${t.kanbot ? ' data-kanbot' : ''}>Open</button>`}
          <button type="button" class="btn btn-secondary terminal-manager-end" data-end="${escapeHtml(t.id)}" data-started="${escapeHtml(String(Number(t.startedAt) || 0))}">End</button>
        </div>
      </div>`;
    })
    .join('');
  body.querySelectorAll('[data-open]').forEach((b) => {
    b.onclick = () => {
      closeTerminalManager();
      if ('kanbot' in b.dataset) toggleKanbot(true);
      else showSessionTerminal(b.dataset.open);
    };
  });
  body.querySelectorAll('[data-end]').forEach((b) => {
    b.onclick = async () => {
      b.disabled = true;
      await closeTerminalSession(b.dataset.end);
      renderTerminalManager();
    };
  });
}

async function terminalFetch(url, method, body) {
  const send = () => api(url, { method, body, headers: { 'X-Terminal-Token': terminalToken || '' } });
  const res = await send();
  return res.status === 401 && (await refreshTerminalToken()) ? send() : res;
}

const TERMINAL_DOT_STATE = { working: 'busy', waiting: 'wait', idle: 'idle' };

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
async function endAllTerminals() {
  const items = [...document.querySelectorAll('#terminal-manager-body [data-end]')].map((b) => {
    const id = b.dataset.end;
    const session = sessions.find((s) => s.id === id);
    const label = session ? sessionState(session) : 'idle';
    const state = TERMINAL_DOT_STATE[label];
    const started = Number(b.dataset.started);
    const meta = [
      label,
      started && `up ${formatDuration(Date.now() - started)}`,
      formatTerminalProc(terminalProcStats[id]),
    ]
      .filter(Boolean)
      .join(' · ');
    return { id, state, label: session ? sessionDisplayName(session) : id.slice(0, 8), meta };
  });
  const ids = items.map((i) => i.id);
  const notIdle = items.filter((i) => i.state !== 'idle').length;
  if (notIdle) {
    const ok = await confirmModal({
      title: `End ${ids.length} terminals?`,
      message: 'The Claude Code processes stop. Sessions stay on the board and can be resumed.',
      items,
      warn: `${notIdle} ${notIdle === 1 ? 'is' : 'are'} not idle. Work in progress is cut off.`,
      okLabel: `End ${ids.length} terminals`,
    });
    if (!ok) return;
  }
  await Promise.all(ids.map((id) => closeTerminalSession(id)));
  renderTerminalManager();
}

//#endregion

//#region KANBOT
// The board's own assistant (docs/kanbot.md): a claude session the server keeps hidden from the list,
// shown in a popover through a second terminal frame on the board terminal's frame origin.
const KANBOT_SVG =
  '<svg data-hub-part="kanbot" viewBox="0 0 16 13" width="16" height="13" shape-rendering="crispEdges" aria-hidden="true">' +
  '<path fill="#d97757" d="M3 0h10v4h3v3h-3v3H3V7H0V4h3z"/>' +
  '<path fill="#d97757" d="M4 10h1v3H4zM6 10h1v3H6zM9 10h1v3H9zM11 10h1v3h-1z"/>' +
  '<path fill="#1f1e1d" d="M5 2h1v2H5zM10 2h1v2h-1z"/></svg>';
const KANBOT_LAYOUT_KEY = 'cck-kanbot-layout';
const KANBOT_WIDTH_KEY = 'cck-kanbot-width';
const kanbotState = {
  el: null,
  frame: null,
  origin: null,
  ptyId: null,
  inited: false,
  attached: false,
  ended: false,
  socketId: 0,
  theme: null,
  claims: null,
  returnFocus: null,
};

function kanbotFocused() {
  return !!kanbotState.el?.contains(document.activeElement);
}

function kanbotAvailable() {
  return !!appConfig.kanbot && terminalAvailable();
}

function kanbotButton() {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'footer-kanbot';
  b.title = 'Kanbot, the board assistant';
  b.setAttribute('aria-label', b.title);
  b.innerHTML = KANBOT_SVG;
  b.onclick = toggleKanbot;
  return b;
}

function ensureKanbotPopover() {
  if (kanbotState.el) return kanbotState.el;
  const el = document.createElement('div');
  el.className = 'kanbot-popover';
  el.innerHTML = `<div class="kanbot-head">${KANBOT_SVG}<strong>Kanbot</strong><span class="kanbot-status"></span><button type="button" class="kanbot-collapse" aria-label="Hide" title="Hide, Kanbot keeps running">–</button><button type="button" class="kanbot-dock">${showIcon('dock')}</button><button type="button" class="kanbot-expand"></button><button type="button" class="kanbot-close" aria-label="End" title="End the session, the next open resumes the chat">×</button></div><div class="kanbot-body"></div><div class="panel-resize-handle kanbot-resize"></div>`;
  el.querySelector('.kanbot-dock').onclick = () => setKanbotLayout(el.classList.contains('docked') ? '' : 'docked');
  el.querySelector('.kanbot-expand').onclick = () =>
    setKanbotLayout(el.classList.contains('expanded') ? '' : 'expanded');
  el.querySelector('.kanbot-collapse').onclick = () => toggleKanbot(false);
  el.querySelector('.kanbot-close').onclick = endKanbot;
  const width = store.getItem(KANBOT_WIDTH_KEY);
  if (width) el.style.setProperty('--kanbot-width', width);
  initResize(el, el.querySelector('.kanbot-resize'), '--kanbot-width', KANBOT_WIDTH_KEY, 320);
  document.body.appendChild(el);
  kanbotState.el = el;
  setKanbotLayout(store.getItem(KANBOT_LAYOUT_KEY) || '');
  return el;
}

function setKanbotLayout(layout, save = true) {
  const el = kanbotState.el;
  const docked = layout === 'docked';
  const expanded = layout === 'expanded';
  el.classList.toggle('docked', docked);
  el.classList.toggle('expanded', expanded);
  const dock = el.querySelector('.kanbot-dock');
  dock.classList.toggle('active', docked);
  dock.title = docked ? 'Undock' : 'Dock to the right';
  dock.setAttribute('aria-label', dock.title);
  dock.setAttribute('aria-pressed', String(docked));
  const expand = el.querySelector('.kanbot-expand');
  expand.innerHTML = showIcon(expanded ? 'restore' : 'expand');
  expand.title = expanded ? 'Restore' : 'Expand';
  expand.setAttribute('aria-label', expand.title);
  if (save) store.setItem(KANBOT_LAYOUT_KEY, layout);
  postToKanbotFrame('focus');
}

function setKanbotStatus(text) {
  kanbotState.el.querySelector('.kanbot-status').textContent = text;
}

function postToKanbotFrame(t, data) {
  kanbotState.frame?.contentWindow?.postMessage({ ...data, type: TERMINAL_MSG + t }, kanbotState.origin);
}

function kanbotOnScreen() {
  return kanbotState.attached && !!kanbotState.el?.classList.contains('visible');
}

function endKanbot() {
  const id = kanbotState.ptyId;
  toggleKanbot(false);
  kanbotState.ptyId = null;
  if (id) terminalFetch(apiPath`/api/terminals/${id}`, 'DELETE').catch(() => {});
}

function setKanbotAttached(on) {
  kanbotState.attached = on;
  syncCloseGuard();
}

// `layout` applies for this page only; the saved layout comes back on reload.
function toggleKanbot(force, layout) {
  const el = ensureKanbotPopover();
  if (layout) setKanbotLayout(layout, false);
  const show = typeof force === 'boolean' ? force : !el.classList.contains('visible');
  const wasShown = el.classList.contains('visible');
  el.classList.toggle('visible', show);
  if (!show) {
    const hadFocus = kanbotFocused();
    postToKanbotFrame('detach');
    setKanbotAttached(false);
    const back = kanbotState.returnFocus;
    kanbotState.returnFocus = null;
    if (hadFocus) returnFocusTo(back);
    return;
  }
  if (!wasShown && !kanbotFocused()) kanbotState.returnFocus = focusOrigin();
  kanbotState.frame?.focus();
  if (!kanbotState.frame) {
    const { el: frame, origin } = createTerminalFrame('kanbot-frame', 'Kanbot');
    kanbotState.origin = origin;
    kanbotState.frame = frame;
    el.querySelector('.kanbot-body').appendChild(frame);
    return;
  }
  if (kanbotState.inited) {
    postToKanbotFrame('refresh');
    postToKanbotFrame('focus');
    if (!kanbotState.attached) openKanbot();
  }
}

function pressKanbotKey() {
  if (!kanbotState.el?.classList.contains('visible') || kanbotFocused()) return toggleKanbot();
  kanbotState.returnFocus = focusOrigin();
  toggleKanbot(true);
}

async function openKanbot() {
  setKanbotStatus('starting…');
  let res;
  try {
    res = await terminalFetch('/api/kanbot/start', 'POST', {});
  } catch {
    setKanbotStatus('board unreachable, retrying…');
    setTimeout(() => {
      if (kanbotState.el.classList.contains('visible') && !kanbotState.attached) openKanbot();
    }, 3000);
    return;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return setKanbotStatus(data.error || `error ${res.status}`);
  kanbotState.ended = false;
  kanbotState.ptyId = data.ptyId;
  setKanbotStatus(data.sessionId ? data.sessionId.slice(0, 8) : '');
  postToKanbotFrame('open', {
    socketId: ++kanbotState.socketId,
    reset: true,
    hello: { token: terminalToken, id: data.ptyId, mode: 'auto' },
  });
  postToKanbotFrame('focus');
}

window.addEventListener('message', (e) => {
  if (!kanbotState.frame || e.source !== kanbotState.frame.contentWindow || e.origin !== kanbotState.origin) return;
  const m = e.data;
  if (typeof m?.type !== 'string' || !m.type.startsWith(TERMINAL_MSG)) return;
  const t = m.type.slice(TERMINAL_MSG.length);
  if (t === 'loaded') {
    initTerminalFrame(kanbotState, postToKanbotFrame);
    return;
  }
  if (t === 'term') {
    kanbotState.inited = true;
    const claims = keyClaims();
    sendFrameClaims(kanbotState, claims, JSON.stringify(claims), postToKanbotFrame);
    // The first show created the frame after its focus call, so the frame takes focus once it is up.
    if (kanbotState.el.classList.contains('visible')) kanbotState.frame.focus();
    openKanbot();
    return;
  }
  if (t === 'key') {
    replayKey(m, document.getElementById('terminal-key-proxy'));
    return;
  }
  if (m.socketId !== kanbotState.socketId) return;
  if (t === 'ws') {
    if (m.msg?.t === 'ready') setKanbotAttached(true);
    else if (m.msg?.t === 'rekey' && typeof m.msg.id === 'string') kanbotState.ptyId = m.msg.id;
    else if (m.msg?.t === 'exit') {
      setKanbotAttached(false);
      kanbotState.ended = true;
      setKanbotStatus('ended, reopen to resume');
    } else if (m.msg?.t === 'error') setKanbotStatus(m.msg.msg || 'error');
  } else if (t === 'close') {
    setKanbotAttached(false);
    if (!kanbotState.ended && kanbotState.el.classList.contains('visible')) setTimeout(openKanbot, 1000);
  }
});

//#endregion

//#region SHELL_PANES
// A plain shell in a pane (kind `shell`): its own terminal frame, like Kanbot's, on a PTY in shell mode
// that belongs to no session. The PTY outlives the frame, so an evicted view attaches again and gets
// its screen back; closing the pane ends it on the server.
// Only keys a shell does not type: the pane switch and close keys and the session tab keys.
const SHELL_PANE_CLAIMS = [
  ...['BracketLeft', 'BracketRight', 'KeyW'].map((code) => ({ altKey: true, key: 'Unidentified', code })),
  ...['BracketLeft', 'BracketRight', 'Backslash'].map((code) => ({
    altKey: true,
    shiftKey: true,
    key: 'Unidentified',
    code,
  })),
  ...'123456789'.split('').map((n) => ({ ctrlKey: true, altKey: true, key: 'Unidentified', code: `Digit${n}` })),
];
// The Terminal tab keeps Alt+W, since it cannot be closed, and claims its own digits.
const TAB_KEY_CLAIMS = SHELL_PANE_CLAIMS.filter((c) => c.altKey && !c.ctrlKey && c.code !== 'KeyW');
const isTabKey = (m) =>
  m.alt && !m.ctrl && !m.meta && TAB_KEY_CLAIMS.some((c) => c.code === m.code && !!c.shiftKey === !!m.shift);
const SHELL_RETRY_MS = 1000;
const SHELL_RETRIES = 5;

function loadShellPaneView(pane, view) {
  if (!terminalAvailable()) {
    view.insertAdjacentHTML(
      'beforeend',
      paneCardHtml(
        'The terminal is off',
        'A shell pane runs in the embedded terminal, which this board does not have.',
      ),
    );
    return;
  }
  addShellFrame(view, 'pane-frame pane-shell-frame', pane.title, pane.target);
}

function addShellFrame(parent, className, title, ptyId) {
  const { el, origin } = createTerminalFrame(className, title);
  const post = (t, data) => el.contentWindow?.postMessage({ ...data, type: TERMINAL_MSG + t }, origin);
  const s = { el, origin, post, ptyId, inited: false, socketId: 0, ended: false, retries: 0 };
  shellFrames.set(el, s);
  parent.appendChild(el);
  return s;
}

function shellFolders(s) {
  const sid = paneSessionId();
  if (s === shellDrawer.frame) return s.ptyId === shellDrawerTarget(true)?.id ? sessionFolders(sid) : [];
  return [paneLayout(sid)?.panes.find((p) => p.target === s.ptyId)?.cwd];
}

function openShellFrame(s) {
  s.ended = false;
  setShellCard(s.el);
  s.post('open', { socketId: ++s.socketId, reset: true, hello: { token: terminalToken, id: s.ptyId, mode: 'shell' } });
}

// No title takes the card away.
function setShellCard(el, title, text, button) {
  const view = el.parentElement;
  view?.querySelector('.pane-shell-card')?.remove();
  el.hidden = !!title;
  if (!title || !view) return;
  view.insertAdjacentHTML('beforeend', paneCardHtml(title, text, button, { attr: 'data-shell-restart' }));
  view.lastElementChild.classList.add('pane-shell-card');
}

async function restartShellPane(sid, pane) {
  await terminalFetch(apiPath`/api/terminals/${pane.target}`, 'DELETE').catch(() => {});
  unmountPane(sid, pane.id);
  syncPanes();
  focusActivePane();
}

function addShellPane() {
  const sid = paneSessionId();
  if (!sid) return;
  const typed = panePopInput.value.trim();
  closePanePop();
  openShellForSession(sid, typed && !linkUrl(typed) ? typed : undefined);
}

// Panes hide behind the Claude terminal, so the session leaves terminal mode to show the shell.
// The server checks `folder`, so a typed path that is no folder ends in its error toast.
async function openShellForSession(sid, folder = getSessionBaseDir(sid)) {
  if (!folder) {
    showToast('This session has no folder to start a shell in', 'error');
    return;
  }
  if (sid !== paneSessionId()) await openSession(sid);
  if (!hasTerminalTab() && wantsTerminalFor(sid)) exitTerminalMode(sid);
  if (await postPane(sid, { kind: 'shell', target: folder })) await revealPane(sid, true);
}

window.addEventListener('message', (e) => {
  const m = e.data;
  if (!shellFrames.size || typeof m?.type !== 'string' || !m.type.startsWith(TERMINAL_MSG)) return;
  let s = null;
  for (const f of shellFrames.values()) if (f.el.contentWindow === e.source) s = f;
  if (!s || e.origin !== s.origin) return;
  const el = s.el;
  const t = m.type.slice(TERMINAL_MSG.length);
  if (t === 'loaded') {
    initTerminalFrame(s, s.post);
    return;
  }
  if (t === 'term') {
    s.inited = true;
    pushTerminalClaims();
    if (s.ptyId) openShellFrame(s);
    if (document.activeElement === el) s.post('focus');
    return;
  }
  if (t === 'key') {
    replayKey(m, el);
    return;
  }
  if (t === 'link') {
    openTerminalLink(m);
    return;
  }
  if (t === 'paths') {
    answerTerminalPaths(m, shellFolders(s), s.post);
    return;
  }
  if (t === 'focused') {
    focusSideOf(el.closest('.pane-view'));
    return;
  }
  if (m.socketId !== s.socketId) return;
  if (t === 'ws') {
    if (m.msg?.t === 'ready') s.retries = 0;
    else if (m.msg?.t === 'exit') {
      s.ended = true;
      if (s === shellDrawer.frame) return dropShellDrawer();
      const clean = m.msg.code === 0 || m.msg.ended;
      setShellCard(
        el,
        'The shell exited',
        clean ? 'Start a new shell in this pane.' : `Exit code ${m.msg.code}.`,
        'Restart',
      );
    } else if (m.msg?.t === 'error') {
      s.ended = true;
      if (m.msg.msg === STALE_TOKEN_MSG) {
        refreshTerminalToken().then((ok) => ok && el.isConnected && openShellFrame(s));
        return;
      }
      if (s === shellDrawer.frame) return dropShellDrawer(m.msg.msg || 'The shell did not start');
      setShellCard(el, 'The shell did not start', m.msg.msg || 'Terminal error', 'Try again');
    }
  } else if (t === 'close' && !s.ended && el.isConnected) {
    if (s.retries++ < SHELL_RETRIES) setTimeout(() => el.isConnected && !s.ended && openShellFrame(s), SHELL_RETRY_MS);
    else if (s === shellDrawer.frame) dropShellDrawer('Lost the connection to the shell');
    else setShellCard(el, 'Lost the connection to the shell', 'The shell may still run on the board.', 'Reconnect');
  }
});

paneViews.addEventListener('click', (e) => {
  const view = e.target.closest('[data-shell-restart]')?.closest('.pane-view');
  const el = view?.querySelector('.pane-shell-frame');
  const s = el && shellFrames.get(el);
  if (!s?.inited) return;
  s.retries = 0;
  openShellFrame(s);
  focusPaneTarget(el);
});

//#endregion

//#region SHELL_DRAWER
// A shell over the board: Ctrl+Alt+T for the open session's, in its folder and under the session
// header, and Ctrl+Alt+Shift+T for one that belongs to no session, in the home folder and over the
// header. One frame serves both, and a key for the other shell attaches it to that PTY. Hiding keeps
// the frame and its socket; `exit` drops them.
const SHELL_DRAWER_KEY = 'shellDrawerPty';
const SHELL_DRAWER_USED_KEY = 'shellDrawerUsed';

function shellDrawerEl() {
  return document.getElementById('shell-drawer');
}

function shellDrawerFocused() {
  return !!shellDrawer.frame && document.activeElement === shellDrawer.frame.el;
}

// A session id is a version 4 UUID. The same id with version 8 names the session's shell, and the
// server starts it in the session's folder (`resolveSessionFolder`), so nothing stores the id.
function shellDrawerTarget(forSession) {
  if (!forSession) {
    let id = store.getItem(SHELL_DRAWER_KEY);
    if (!id) {
      id = crypto.randomUUID();
      store.setItem(SHELL_DRAWER_KEY, id);
    }
    return { id };
  }
  const sid = viewMode === 'session' ? currentSessionId : null;
  if (!sid || !SESSION_UUID_RE.test(sid) || !getSessionBaseDir(sid)) return null;
  return { id: `${sid.slice(0, 14)}8${sid.slice(15)}`, session: sid };
}

function placeShellDrawer(session) {
  const el = shellDrawerEl();
  el.style.top = `${session ? sessionView.querySelector('.view-header').offsetHeight : 0}px`;
  el.classList.toggle('global', !session);
}

function mountShellDrawer() {
  shellDrawer.frame = addShellFrame(shellDrawerEl(), 'shell-drawer-frame', 'Shell', null);
  return shellDrawer.frame;
}

function toggleShellDrawer(forSession) {
  const target = shellDrawerTarget(forSession);
  if (!target) return showToast('Open a session that has a folder to use its shell', 'error');
  const el = shellDrawerEl();
  if (!el.hidden && shellDrawer.frame.ptyId === target.id) return hideShellDrawer();
  if (el.hidden) shellDrawer.back = focusOrigin();
  const s = shellDrawer.frame ?? mountShellDrawer();
  placeShellDrawer(target.session);
  el.hidden = false;
  s.session = target.session;
  if (s.ptyId !== target.id) {
    s.ptyId = target.id;
    s.retries = 0;
    if (s.inited) openShellFrame(s);
  }
  store.setItem(SHELL_DRAWER_USED_KEY, '1');
  s.el.focus();
  s.post('refresh');
  s.post('focus');
}

function hideShellDrawer() {
  const el = shellDrawerEl();
  if (el.hidden) return;
  const hadFocus = shellDrawerFocused();
  el.hidden = true;
  const back = shellDrawer.back;
  shellDrawer.back = null;
  if (hadFocus) returnFocusTo(back);
}

// Ctrl+` in the drawer goes to Claude's terminal, wherever the focus was before.
function leaveShellDrawer() {
  if (wantsTerminal()) shellDrawer.back = 'terminal';
  hideShellDrawer();
}

function dropShellDrawer(error) {
  hideShellDrawer();
  const s = shellDrawer.frame;
  if (!s) return;
  shellFrames.delete(s.el);
  s.el.remove();
  shellDrawer.frame = null;
  pushTerminalClaims();
  if (error) showToast(error, 'error');
}

// A board whose drawer was used before loads the frame early, without a socket or a shell, so the
// first press only has to attach.
function prewarmShellDrawer() {
  if (!shellDrawer.frame && terminalAvailable() && store.getItem(SHELL_DRAWER_USED_KEY)) mountShellDrawer();
}

//#endregion

//#region ASK
// The question the session in the embedded terminal asks with the ask tool; the tool call waits for
// the answer. Hiding keeps the frame, so a half-filled card comes back as it was. Only an answer, a
// skip or the agent's interrupt ends the question.
const ASK_MSG = 'cck-ask:';
const askState = { terminalId: null, ask: null, frame: null, frameH: 0, hidden: false, busy: false, seq: 0 };

// Runs inside the card as source text, ahead of the card's own scripts. The JSON round trip makes
// the answer cloneable, and a value that is not JSON throws in the card.
function askBridge() {
  window.cck = {
    send: (data) => parent.postMessage({ type: 'cck-ask:send', data: JSON.parse(JSON.stringify(data ?? null)) }, '*'),
  };
}

const ASK_BRIDGE_TAG = `<script>(${askBridge})();</script>`;

function askEl() {
  return document.getElementById('ask-modal');
}

function isAskOnScreen() {
  return !!askState.ask && !askEl().hidden;
}

function syncAsk(tid) {
  if (tid === askState.terminalId) return;
  askState.terminalId = tid;
  setAsk(null);
  if (tid) loadAsk(tid);
}

async function loadAsk(tid) {
  const seq = ++askState.seq;
  const data = await getJson(apiPath`/api/terminals/${tid}/ask`, null, { cache: 'no-store' });
  if (seq !== askState.seq || tid !== askState.terminalId) return;
  const a = data?.ask ?? null;
  if (a?.id !== askState.ask?.id) setAsk(a);
}

function setAsk(a) {
  const modal = askEl();
  const body = modal.querySelector('.ask-body');
  Object.assign(askState, { ask: a, frame: null, frameH: 0, hidden: false, busy: false });
  body.replaceChildren();
  if (a) {
    modal.querySelector('.ask-title').textContent = a.title;
    modal.querySelector('.ask-box').dataset.size = a.size;
    if (a.content == null) {
      body.innerHTML = '<p class="ask-missing">The card file is gone. Skip, so the agent stops waiting.</p>';
    } else {
      const frame = createPreviewFrame('ask-frame', showSrcdoc(a.content, 0, modalZoom, ASK_BRIDGE_TAG), SHOW_SANDBOX);
      frame.addEventListener('load', () => {
        if (askState.frame === frame && !askState.hidden) frame.focus();
      });
      askState.frame = frame;
      body.append(frame);
    }
  }
  renderAsk();
}

function renderAsk() {
  const a = askState.ask;
  askEl().hidden = !a || askState.hidden;
  const chip = document.getElementById('ask-reopen');
  chip.hidden = !a || !askState.hidden;
  if (a) {
    chip.querySelector('.ask-reopen-n').textContent = a.title;
    chip.title = `Open the question: ${a.title}`;
  }
  layoutAsk();
}

// A full card fills the modal; a smaller one takes its content's height, up to the terminal's.
function layoutAsk() {
  const frame = askState.frame;
  const box = askEl().querySelector('.ask-box');
  if (!frame || askEl().hidden || box.dataset.size === 'full') return;
  const host = document.getElementById('terminal-host');
  const chrome = box.querySelector('.ask-head').offsetHeight + box.querySelector('.ask-foot').offsetHeight + 2;
  frame.style.height = `${Math.max(SHOW_MIN_H, Math.min(askState.frameH || SHOW_MIN_H, host.clientHeight - 32 - chrome))}px`;
}

function hideAsk() {
  askState.hidden = true;
  renderAsk();
  focusTerminalPane();
}

function reopenAsk() {
  askState.hidden = false;
  renderAsk();
  askState.frame?.focus();
}

async function endAsk(body) {
  const a = askState.ask;
  const tid = askState.terminalId;
  if (!a || !tid || askState.busy) return;
  askState.busy = true;
  try {
    const res = await terminalFetch(apiPath`/api/terminals/${tid}/ask/${a.id}`, 'POST', body);
    if (res.status === 404) showToast('The question is no longer open');
    else if (!res.ok) {
      const out = await res.json().catch(() => ({}));
      return showToast(out.error || `Send failed (HTTP ${res.status})`, 'error');
    }
    if (askState.ask?.id !== a.id) return;
    setAsk(null);
    focusTerminalPane();
  } catch {
    showToast('Failed to send the answer', 'error');
  } finally {
    if (askState.ask?.id === a.id) askState.busy = false;
  }
}

function answerAsk(data) {
  return endAsk({ status: 'answered', data });
}

function onAskOpened(d) {
  if (typeof d.terminalId !== 'string') return;
  if (d.terminalId === askState.terminalId) return loadAsk(d.terminalId);
  if (askState.terminalId || !wantsTerminal()) return;
  if (!terminalIds.has(currentSessionId)) showState.lookup = null;
  syncShowCard();
}

function onAskClosed(d) {
  if (d.terminalId !== askState.terminalId || askState.ask?.id !== d.id) return;
  if (d.status === 'cancelled') showToast('The agent stopped waiting for the answer');
  setAsk(null);
}

// A script can send without a click, so a send needs transient user activation, as a card action does.
window.addEventListener('message', (e) => {
  const frame = askState.frame;
  if (!frame || e.source !== frame.contentWindow || typeof e.data?.type !== 'string') return;
  if (e.data.type === `${ASK_MSG}send`) {
    if (navigator.userActivation?.isActive) answerAsk(e.data.data);
  } else if (e.data.type === `${SHOW_MSG}height`) {
    askState.frameH = Number(e.data.h) || askState.frameH;
    layoutAsk();
  }
});

function initAsk() {
  const modal = askEl();
  modal.addEventListener('click', (e) => {
    const cmd = e.target === modal ? 'hide' : e.target.closest('[data-ask]')?.dataset.ask;
    if (cmd === 'hide') hideAsk();
    else if (cmd === 'skip') endAsk({ status: 'dismissed' });
  });
  document.getElementById('ask-reopen').addEventListener('click', reopenAsk);
  // Capture, ahead of the board's own Escape. The card's frame hands Escape back as a key on the frame.
  window.addEventListener(
    'keydown',
    (e) => {
      if (modal.hidden || !modal.contains(e.target)) return;
      if (e.key !== 'Escape') return loopTab(e, modal);
      e.preventDefault();
      e.stopImmediatePropagation();
      hideAsk();
    },
    true,
  );
  window.addEventListener('resize', layoutAsk);
}
//#endregion

//#region SHOW
// The card the session in the embedded terminal posts to with the show tool. It belongs to the
// terminal, not the session: /clear and the --resume picker change the session id, the terminal id
// stays. Its rail also holds the dock add-ons. In Tab style the rail is beside every tab of the session, in Quake
// style only beside the terminal.
const SHOW_MSG = 'cck-show:';
const SHOW_SIZE_KEY = 'cck-show-size-v2';
const RAILS_KEY = 'cck-rails-v1';
// The three maps that RAILS_KEY replaced, read once.
const OLD_RAIL_KEYS = ['cck-show-view-v1', 'cck-dock-addon-v1', 'cck-dock-last-v1'];
const SHOW_MIN_W = 280;
const SHOW_MIN_H = 120;
const SHOW_INSET = 8;
const SHOW_DOCK_KEY = 'cck-show-dock-w';
const SHOW_DOCK_TERM_MIN = 320;
const PANE_DIVIDER_HALF = 3;
const DOCK_EXPANDED_KEY = 'cck-dock-expanded-v1';
const SHOW_SANDBOX = 'allow-scripts allow-forms';
const SHOW_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; frame-src 'none'; connect-src 'none'; form-action 'none'";
// The card's token contract (the show skill lists these names) mapped to the board's theme vars.
const SHOW_TOKENS = {
  '--color-bg': '--bg-surface',
  '--color-bg-subtle': '--bg-deep',
  '--color-text': '--text-primary',
  // --text-muted is too faint for body text on the card.
  '--color-text-muted': '--text-tertiary',
  '--color-border': '--border',
  '--color-accent': '--accent',
  '--color-info': '--info',
  '--color-success': '--success',
  '--color-warning': '--warning',
  '--color-danger': '--danger',
};
// One chart palette for every color theme, checked against each theme in show-card.test.js.
const SHOW_PALETTE = {
  light: {
    series: ['#2a78d6', '#c4511c', '#008a72', '#ad6f00', '#c4467a', '#008300', '#4a3aa7', '#d03a3a'],
    ramp: ['#5598e7', '#2a78d6', '#1c5cab', '#104281', '#0a2b57'],
  },
  dark: {
    series: ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#2a9a2a', '#9085e9', '#e66767'],
    ramp: ['#256abf', '#3987e5', '#6da7ec', '#9ec5f4', '#cde2fb'],
  },
};
// Bundled fonts do not load in the opaque-origin srcdoc.
const SHOW_FONTS = {
  '--font-sans': "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  '--font-mono': "ui-monospace, 'Cascadia Mono', Consolas, 'SF Mono', monospace",
};
const SHOW_FRAME_BASE =
  `html{color-scheme:var(--color-scheme);font-size:13px}body{margin:0;padding:.9rem 1.1rem;background:var(--color-bg);color:var(--color-text);font:1rem/1.5 var(--font-sans)}` +
  'h1,h2,h3,h4{margin:0 0 .5em;font-weight:600;line-height:1.3}h1{font-size:1.25rem}h2{font-size:1.1rem}h3,h4{font-size:1rem}p{margin:0 0 .6em}a{color:var(--color-accent)}' +
  'code,pre,kbd{font-family:var(--font-mono);font-size:.92rem}pre{padding:.6rem .8rem;border-radius:6px;background:var(--color-bg-subtle);border:1px solid var(--color-border);overflow:auto}' +
  'table{border-collapse:collapse;font-size:.92rem}th,td{border:1px solid var(--color-border);padding:.3rem .6rem;text-align:left}th{background:var(--color-bg-subtle)}hr{border:0;border-top:1px solid var(--color-border)}' +
  'button{font:inherit;font-size:.92rem;padding:.4rem .9rem;border-radius:6px;border:1px solid var(--color-border);background:transparent;color:var(--color-text);cursor:pointer}' +
  'button.primary{background:var(--color-accent);border-color:var(--color-accent);color:#fff}input,select,textarea{font:inherit;color:var(--color-text)}';
const SHOW_MERMAID_INIT =
  '%%{init: {"themeVariables": {"fontSize": "12px"}, "flowchart": {"nodeSpacing": 28, "rankSpacing": 28, "padding": 6}}}%%\n';
const SHOW_ICONS = {
  prev: '<path d="M15 18l-6-6 6-6"/>',
  next: '<path d="M9 18l6-6-6-6"/>',
  collapse: '<path d="M18 15l-6-6-6 6"/>',
  uncollapse: '<path d="M6 9l6 6 6-6"/>',
  expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
  restore: '<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/>',
  dock: '<path d="M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM15 3v18"/>',
  clear: '<path d="M3 6h18M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/>',
  close: '<path d="M18 6L6 18M6 6l12 12"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>',
  upgrade: '<circle cx="12" cy="12" r="9"/><path d="M12 16V8M8.5 11.5 12 8l3.5 3.5"/>',
  pane: '<use href="#icon-pane"/>',
  card: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M13 4v7h8"/>',
  external: '<path d="M15 3h6v6M10 14L21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  reload: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
};

// PTY id → terminal id, from the terminal list. A terminal started after the last list read is
// missing until a post asks for it.
const terminalIds = new Map();
const showState = {
  pty: null,
  terminalId: null,
  sessionId: null,
  posts: [],
  idx: 0,
  expanded: false,
  collapsed: false,
  docked: false,
  held: false,
  loading: false,
  opening: null,
  marked: {},
  rendered: null,
  frame: null,
  frameH: 0,
  frameY: 0,
  frameFocused: false,
  listSeq: 0,
  listDone: 0,
  bodySeq: 0,
  lookup: null,
  review: null,
  path: null,
};
let showSize = store.readJson(SHOW_SIZE_KEY);
let showDockW = store.readJson(SHOW_DOCK_KEY);
// What the rail was last drawn for (syncShowCard), and the tab in it.
let railDrawn = '';
let railTab = null;
let showHostObserver = null;
// Terminal id or sessionOwner → its record (public/rail.js). A terminal with none yet starts with the card collapsed.
// Ids gone from the terminal list are pruned.
const rails = store.readJson(RAILS_KEY) ?? takeOldRails();
let dockExpanded = store.getItem(DOCK_EXPANDED_KEY) === '1';
// Dock item id → its view, kept while its filled URL stays the same. A view hidden for
// DOCK_UNLOAD_MS goes, so a page that polls stops until it is opened again.
const dockFrames = new Map();
const dockHideTimers = new Map();
const DOCK_UNLOAD_MS = 60_000;
let dockSid = null;
// {sid, id}: the add-on that session.open asked to dock, once that session's rail lists it.
let pendingDockAddon = null;
// {[sessionId]: {global, session, params, order}}, for the dock and the tabs. A session with no list
// yet shows the global add-ons of the last list, so their pages are kept when the URL stays the same.
const addonLists = new Map();
let lastGlobalAddons = [];
// Session id -> the token of its newest request; an older answer is dropped.
const addonRequests = new Map();
let dockRailHtml = '';
let dockRailClaimed = false;
let dockObserver = null;

function takeOldRails() {
  const taken = railsFromMaps(...OLD_RAIL_KEYS.map((key) => store.readJson(key, {})));
  store.writeJson(RAILS_KEY, taken);
  for (const key of OLD_RAIL_KEYS) store.removeItem(key);
  return taken;
}

const railOf = (owner) => rails[owner] ?? newRail();

function saveRail(owner, change) {
  if (!owner) return;
  const next = cleanRail({ ...railOf(owner), ...change });
  if (JSON.stringify(rails[owner]) === JSON.stringify(next)) return;
  rails[owner] = next;
  for (const old of staleSessionRails(rails)) delete rails[old];
  store.writeJson(RAILS_KEY, rails);
}

// None while a terminal runs whose id is not known yet.
function railOwner() {
  const { pty, terminalId } = showState;
  return terminalId ?? (pty && !runningTerminals.has(pty) ? sessionOwner(pty) : null);
}

const railWanted = () => wantsTerminal() || (hasTerminalTab() && !!paneSessionId());

// A floating card is over the terminal, so away from it only a docked card shows. `held`: a new post opened the card
// while the user was on another tab, so it waits for the terminal.
const cardPlaced = () => wantsTerminal() || (showState.docked && !showState.collapsed && !showState.held);

// In Tab style the rail's panel and a side panel of the window take turns in one place.
const railPanelBeside = () => hasTerminalTab() && railBox.classList.contains('show-docked');

function closeRailPanel() {
  saveRail(railOwner(), { open: null });
  renderShow();
}

function yieldRailPanel() {
  if (!railPanelBeside() || showState.pty !== currentSessionId) return;
  if (paneLog.parentNode === paneSplitBox && !detailPanel.classList.contains('visible')) return;
  const focused = dockItemHasFocus();
  closeRailPanel();
  if (focused) leavePanel();
}

function closeSidePanels() {
  if (!hasTerminalTab()) return false;
  const log = messagePanelOpen && paneLog.parentNode !== paneSplitBox;
  const details = detailPanel.matches('.visible:not(.expanded)');
  if (log) toggleMessagePanel();
  if (details) closeDetailPanel();
  return log || details;
}

function showCardEl() {
  return document.getElementById('show-card');
}

// Focus that moves from the terminal's frame (another process) into the card's frame leaves the
// board's activeElement on the terminal frame and fires no event here, so the card's frame
// reports its own focus and blur (showBridge).
function isShowCardFocused() {
  if (showState.frameFocused && showState.frame?.isConnected) return true;
  const el = document.activeElement;
  return el?.tagName !== 'IFRAME' && !!el?.closest('#show-card .show-body');
}

// Deferred, because a blur in the board comes before activeElement changes.
function syncShowFocus() {
  setTimeout(() => showCardEl()?.classList.toggle('focused', isShowCardFocused()));
}

// An HTML card's own keys and scroll keys reach it only inside its frame.
function focusShowBody() {
  const frame = showState.frame;
  if (frame?.isConnected && frame.loaded) frame.focus();
  else showCardEl()?.querySelector('.show-body')?.focus();
}

const SHOW_KEY_COMMANDS = { 'alt+Enter': 'expand', 'alt+shift+Enter': 'dock', 'alt+w': 'close' };

// Docked, the card is a dock item, so it shares the dock's expand with the add-ons.
const showExpanded = () => (showState.docked ? dockExpanded : showState.expanded);

const expandTitle = (on, home) => (on ? `Back to the ${home} · Alt+Enter or Esc` : 'Fill the page · Alt+Enter');

// The body keeps focus, because a render replaces an HTML card's frame.
function showCardKey(e) {
  const next = matchKey(e, ']', 'ArrowRight');
  if (next || matchKey(e, '[', 'ArrowLeft')) {
    showCommand(next ? 'next' : 'prev');
    focusShowBody();
    return true;
  }
  const combo = ClaudeHub.comboOf(e);
  let cmd = SHOW_KEY_COMMANDS[combo];
  if (combo === 'Escape') cmd = showExpanded() ? 'expand' : 'collapse';
  if (cmd) {
    showCommand(cmd);
    if (cmd === 'expand' || cmd === 'dock') focusShowBody();
    else leavePanel();
    return true;
  }
  const p = showState.posts[showState.idx];
  if (combo !== 'ctrl+d' || !p) return false;
  confirmModal({
    title: 'Remove this post?',
    message: 'It is taken off the card.',
    chip: p.title,
    okLabel: 'Remove post',
  }).then((ok) => {
    if (!ok || showState.posts[showState.idx]?.id !== p.id) return;
    showCommand('remove');
    focusAfterShowRemove();
  });
  return true;
}

// The removed post took the focused body or button with it.
function focusAfterShowRemove() {
  if (showState.posts.length) focusShowBody();
  else leavePanel();
}

function showIcon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${SHOW_ICONS[name]}</svg>`;
}

// An empty list can be a host that has not restored its terminals yet, so it prunes nothing.
function rememberTerminalIds(list) {
  const before = [...terminalIds];
  terminalIds.clear();
  for (const t of list) if (t.terminalId) terminalIds.set(t.id, t.terminalId);
  for (const [pty, tid] of before) if (!terminalIds.has(pty)) leaveRailTo(pty, tid);
  if (!terminalIds.size) return;
  const live = new Set(terminalIds.values());
  const gone = Object.keys(rails).filter((owner) => !isSessionOwner(owner) && !live.has(owner));
  if (!gone.length) return;
  for (const tid of gone) delete rails[tid];
  store.writeJson(RAILS_KEY, rails);
}

// A terminal that /clear or the resume picker gave to another session did not end, so it keeps its record.
function leaveRailTo(pty, tid) {
  const moved = [...terminalIds].some(([id, t]) => t === tid && id !== pty);
  if (rails[tid] && !moved) saveRail(sessionOwner(pty), addonsOfRail(rails[tid]));
}

// A new terminal goes on with what its session had open without one.
function takeSessionRail(pty, tid) {
  const owner = sessionOwner(pty);
  if (rails[tid] || !rails[owner]) return;
  const { open, last } = rails[owner];
  delete rails[owner];
  saveRail(tid, { last, ...(open && { open }) });
}

// A session resumed after its terminal ended runs under the same PTY id in a new terminal, with a
// new terminal id, so the next view change looks it up again.
function forgetEndedTerminals() {
  for (const id of terminalFinish.keys()) if (!runningTerminals.has(id)) terminalFinish.delete(id);
  for (const [pty, tid] of terminalIds) {
    if (runningTerminals.has(pty)) continue;
    leaveRailTo(pty, tid);
    terminalIds.delete(pty);
  }
  if (!runningTerminals.has(showState.lookup)) showState.lookup = null;
}

// `post` is the id of the selected card; a view without one keeps the saved id, so an empty list
// while a terminal's posts load does not forget it.
function setShowView(tid, { collapsed, expanded, docked, marked }, post) {
  saveRail(tid, { collapsed, expanded, docked, marked, ...(post && { post }) });
}

function saveShowView() {
  setShowView(showState.terminalId, showState, showState.posts[showState.idx]?.id);
}

function resetShowPosts() {
  showState.posts = [];
  showState.marked = {};
  showState.rendered = null;
}

// Runs on every view change, so it returns at once unless something that the rail shows changed.
function syncShowCard() {
  const pty = railWanted() ? currentSessionId : null;
  if (pty && runningTerminals.has(pty) && !terminalIds.has(pty) && showState.lookup !== pty) {
    showState.lookup = pty;
    loadTerminals().catch(() => {});
  }
  const tid = pty ? (terminalIds.get(pty) ?? null) : null;
  const onTerminal = wantsTerminal();
  syncAsk(onTerminal ? tid : null);
  const tab = pty && hasTerminalTab() && paneLayouts.has(pty) ? activeTabId(pty) : null;
  const drawn = [pty, tid, onTerminal, runningTerminals.has(pty), hasTerminalTab(), !!shownPaneSplit()].join();
  // An expanded item would hide the tab that comes on screen.
  const covers = dockExpanded && pty === showState.pty && tab && railTab && tab !== railTab;
  if (covers) saveDockExpanded(false);
  railTab = tab;
  if (drawn === railDrawn && !covers) return;
  railDrawn = drawn;
  if (onTerminal) showState.held = false;
  if (pty === showState.pty && tid === showState.terminalId) {
    renderShow();
    return;
  }
  if (tid) takeSessionRail(pty, tid);
  const view = railOf(tid);
  Object.assign(showState, { pty, terminalId: tid, sessionId: null, idx: 0, opening: null, held: false });
  for (const f of CARD_FLAGS) showState[f] = !!view[f];
  showState.loading = !!tid;
  resetShowPosts();
  Object.assign(showState.marked, view.marked);
  renderShow();
  if (tid) loadShowPosts(tid).then((ok) => ok && renderShow());
}

// Selects `shownId` (by default the selected card) when the list still holds it, else the newest.
async function loadShowPosts(tid, { shownId } = {}) {
  shownId ??= showState.posts[showState.idx]?.id ?? railOf(tid).post;
  const seq = ++showState.listSeq;
  const data = await getJson(apiPath`/api/terminals/${tid}/show`, null, { cache: 'no-store' });
  if (seq !== showState.listSeq || tid !== showState.terminalId) return false;
  showState.listDone = seq;
  showState.loading = false;
  showState.sessionId = data?.sessionId ?? null;
  showState.posts = Array.isArray(data?.posts) ? data.posts : [];
  const at = showState.posts.findIndex((p) => p.id === shownId);
  showState.idx = at < 0 ? Math.max(0, showState.posts.length - 1) : at;
  const opened = showState.posts.findIndex((p) => p.id === showState.opening);
  showState.opening = null;
  if (opened >= 0 && !isAddonOpen(railOf(tid))) {
    showState.idx = opened;
    openShowCard();
    showState.held = !wantsTerminal();
  }
  for (const id of Object.keys(showState.marked)) {
    if (!showState.posts.some((p) => p.id === id)) delete showState.marked[id];
  }
  return true;
}

// The user sees the selected card: its body is up, on a page and in a tab that are on screen.
function showCardInView() {
  return isOnScreen() && cardOpen() && cardPlaced() && !showState.collapsed;
}

function seeShowCard() {
  if (showState.marked[showState.posts[showState.idx]?.id] && showCardInView()) renderShow();
}

function markShowPost(marked, { id, replaced }) {
  marked[id] ??= replaced ? 'updated' : 'new';
}

// A new card opens a collapsed card, and so does the first card of a session unless an add-on is in its
// place. Every other post only marks its card.
function postOpensCard({ terminalId, replaced, count }, view) {
  if (replaced) return false;
  const rail = railOf(terminalId);
  return count === 1 ? !isAddonOpen(rail) : !!view.collapsed && rail.open === RAIL_CARD;
}

async function onShowPosted(d) {
  if (typeof d.terminalId !== 'string') return;
  if (d.terminalId !== showState.terminalId) {
    rememberShowPost(d);
    if (showState.terminalId || !railWanted()) return;
    if (!terminalIds.has(currentSessionId)) showState.lookup = null;
    syncShowCard();
    return;
  }
  markShowPost(showState.marked, d);
  // Left to the list load that wins: the save of the card's file can overtake this one.
  if (postOpensCard(d, showState)) showState.opening = d.id;
  if (showState.rendered?.id === d.id) showState.rendered.stale = true;
  if (!(await loadShowPosts(d.terminalId))) {
    if (d.terminalId !== showState.terminalId) rememberShowPost(d);
    return;
  }
  const i = showState.posts.findIndex((p) => p.id === d.id);
  if (i >= 0 && !showCardInView()) showState.idx = i;
  renderShow();
}

function rememberShowPost(d) {
  const view = { ...railOf(d.terminalId) };
  view.marked = { ...view.marked };
  markShowPost(view.marked, d);
  if (postOpensCard(d, view)) openShowCard(d.terminalId, view);
  setShowView(d.terminalId, view, d.id);
}

function onShowCleared(d) {
  if (d.terminalId !== showState.terminalId) return;
  resetShowPosts();
  renderShow();
}

function dropShowPost(id) {
  const i = showState.posts.findIndex((p) => p.id === id);
  if (i < 0) return false;
  showState.posts.splice(i, 1);
  delete showState.marked[id];
  if (i < showState.idx || showState.idx >= showState.posts.length) showState.idx--;
  return true;
}

function onShowRemoved(d) {
  if (d.terminalId !== showState.terminalId || d.sessionId !== showState.sessionId) return;
  if (dropShowPost(d.id)) renderShow();
}

// `attr` names the data attribute that the header's click handler reads: show or dock.
function showBtnHtml(attr, cmd, icon, title, disabled = false, pressed = null) {
  return `<button type="button" class="show-btn${cmd === 'remove' ? ' remove' : ''}${pressed ? ' active' : ''}" data-${attr}="${escapeHtml(cmd)}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}"${pressed === null ? '' : pressed ? ' aria-pressed="true"' : ' aria-pressed="false"'}${disabled ? ' disabled' : ''}>${showIcon(icon)}</button>`;
}

function showHeaderHtml(p) {
  const n = showState.posts.length;
  const i = showState.idx;
  const key = p.key ? `<span class="show-sep">·</span><span class="show-key">${escapeHtml(p.key)}</span>` : '';
  const btn = (...args) => showBtnHtml('show', ...args);
  const { collapsed, docked } = showState;
  // Collapsed, the header is all there is, so it carries the mark of its own card too.
  const mark = Object.keys(showState.marked).some((id) => collapsed || id !== p.id);
  const expanded = showExpanded();
  const dockTitle = docked ? 'Back to the overlay · Alt+Shift+Enter' : 'Dock on the rail · Alt+Shift+Enter';
  const dock = btn('dock', 'dock', dockTitle, false, docked);
  const expand = btn('expand', expanded ? 'restore' : 'expand', expandTitle(expanded, docked ? 'dock' : 'card'));
  return `<span class="show-nav"><span class="show-title" title="${escapeHtml(p.title)}">${escapeHtml(p.title)}</span>${key}</span>
    <span class="show-pager">${btn('prev', 'prev', 'Previous post', i === 0)}<span class="show-pos${mark ? ' dot' : ''}"${mark ? ' title="A card is new or updated"' : ''}>${i + 1}/${n}</span>${btn('next', 'next', 'Next post', i === n - 1)}</span>
    <span class="show-actions">${btn('pane', 'pane', 'Open in a pane of the session')}${dock}${btn('collapse', collapsed ? 'uncollapse' : 'collapse', collapsed ? 'Show the post' : 'Collapse to the header · Esc')}${expand}${btn('remove', 'clear', 'Remove this post · Ctrl+D · Shift+click clears every post')}${btn('close', 'close', 'Close · Alt+W')}</span>`;
}

function showTicksHtml() {
  return showState.posts
    .map((p, i) => {
      const marked = showState.marked[p.id];
      const title = marked ? `${p.title} · ${marked}` : p.title;
      return `<button type="button" class="show-tick${i === showState.idx ? ' on' : ''}${marked ? ' dot' : ''}" data-go="${i}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}"></button>`;
    })
    .join('');
}

const hasShowMarks = () => Object.keys(showState.marked).length > 0;
const cardChosen = () => railOf(railOwner()).open === RAIL_CARD;
const cardOpen = () => cardChosen() && showState.posts.length > 0;

// The card as one of the rail's items: all that the rail reads of it. A docked card keeps its space while its posts
// load, so the terminal does not resize twice.
function cardItem() {
  const { posts, loading, docked, collapsed } = showState;
  return {
    count: posts.length,
    marked: hasShowMarks(),
    takesSpace: docked && !collapsed && cardPlaced() && cardChosen() && (loading || posts.length > 0),
  };
}

function renderShow(opts) {
  drawShowCard(opts);
  renderDockRail();
  layoutShow();
}

function drawShowCard({ flash = false } = {}) {
  const n = showState.posts.length;
  if (n) showState.idx = Math.min(Math.max(0, showState.idx), n - 1);
  if (showCardInView()) delete showState.marked[showState.posts[showState.idx].id];
  saveShowView();
  const card = showCardEl();
  const chip = document.getElementById('show-reopen');
  const open = cardOpen() && cardPlaced();
  const docked = open && showState.docked && !showState.collapsed;
  chip.hidden = !n || open;
  chip.classList.toggle('dot', hasShowMarks());
  chip.querySelector('.show-reopen-n').textContent = `show · ${n}`;
  card.classList.toggle('open', open);
  card.classList.toggle('docked', docked);
  placeShowCard(card, docked);
  if (!open) {
    showState.rendered = null;
    showState.frame = null;
    setShowReview(null);
    showHostObserver?.disconnect();
    showHostObserver = null;
    card.replaceChildren();
    return;
  }
  const p = showState.posts[showState.idx];
  card.classList.toggle('expanded', showExpanded() && !showState.collapsed);
  card.classList.toggle('collapsed', showState.collapsed);
  if (!card.firstChild) {
    card.innerHTML = `<header class="show-head"></header><div class="show-ticks"></div><div class="show-body" tabindex="-1"></div>
      <aside class="review-panel show-review" hidden></aside>
      <div class="show-grip" title="Resize · double-click to fit"><svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M1 1v8h8M1 5l4 4"/></svg></div>
      <div class="show-dock-edge" title="Resize · double-click to reset"></div>`;
  }
  card.querySelector('.show-head').innerHTML = showHeaderHtml(p);
  card.querySelector('.show-ticks').innerHTML = showTicksHtml();
  const r = showState.rendered;
  if (!showState.collapsed && (!r || r.stale || r.id !== p.id || r.updatedAt !== p.updatedAt)) {
    renderShowBody(p, r?.id === p.id);
  }
  if (flash) {
    card.classList.remove('flash');
    void card.offsetWidth;
    card.classList.add('flash');
  }
  if (!showHostObserver) {
    showHostObserver = new ResizeObserver(() => layoutShow());
    showHostObserver.observe(document.getElementById('terminal-host'));
    showHostObserver.observe(card.querySelector('.show-review'));
  }
}

// Docked, the card is beside the page of the session, else over the terminal. moveBefore keeps its frame loaded.
function placeShowCard(card, docked) {
  const next = document.getElementById(docked ? 'dock-addon' : 'ask-modal');
  const home = next.parentNode;
  if (card.parentNode === home) return;
  if (home.moveBefore) home.moveBefore(card, next);
  else home.insertBefore(card, next);
}

async function renderShowBody(p, samePost) {
  const seq = ++showState.bodySeq;
  const tid = showState.terminalId;
  showState.rendered = { id: p.id, updatedAt: p.updatedAt };
  const data = await getJson(apiPath`/api/terminals/${tid}/show/${p.id}`, null, { cache: 'no-store' });
  const card = showCardEl();
  const body = card.querySelector('.show-body');
  if (seq !== showState.bodySeq || !body) return;
  showState.path = data && !data.waiting ? data.path : null;
  const html = data?.kind === 'html' && !data.waiting;
  // A new frame or document drops focus to the page, and Ctrl +/- then zooms the terminal.
  const refocus = isShowCardFocused() ? focusShowBody : () => {};
  card.classList.toggle('html', html);
  if (html) {
    const restoreY = samePost && showState.frame ? showState.frameY : 0;
    showState.frameY = restoreY;
    if (samePost && showState.frame?.isConnected) {
      showState.frame.srcdoc = showSrcdoc(data.content, restoreY, showZoom);
    } else {
      showState.frameH = 0;
      body.replaceChildren(createShowFrame(p.title, showSrcdoc(data.content, 0, showZoom)));
    }
    refocus();
    setShowReview(showReviewOpts(p, data, body, showState.frame));
    layoutShow();
    return;
  }
  showState.frame = null;
  const keepScroll = samePost ? body.scrollTop : 0;
  const md = document.createElement('div');
  md.className = 'show-md';
  if (!data) md.innerHTML = '<p class="show-gone">This post is gone.</p>';
  else if (data.waiting) md.innerHTML = '<p class="show-gone">Waiting for content.</p>';
  else renderPreviewContent(md, data.file || p.file || '', data.content ?? '', data.kind);
  for (const pre of md.querySelectorAll('pre.mermaid')) {
    if (/^\s*(---|%%\{)/.test(pre.textContent)) continue;
    pre.textContent = SHOW_MERMAID_INIT + pre.textContent;
  }
  body.replaceChildren(md);
  refocus();
  body.scrollTop = keepScroll;
  setShowReview(data && !data.waiting ? showReviewOpts(p, data, md, null) : null);
  layoutShow();
}

function showReviewOpts(p, data, contentEl, frame) {
  const opts = fileReviewOpts(data.path ?? '', data.kind, contentEl, frame);
  if (!opts) return null;
  const card = showCardEl();
  return {
    ...opts,
    panelEl: card.querySelector('.show-review'),
    hostEl: card,
    sessionId: showState.sessionId,
    source: {
      kind: 'show',
      id: p.id,
      label: `the show card "${p.title}"`,
      locate: data.path ? `The card shows ${data.path}.` : null,
    },
  };
}

// The card's review is the base review in the terminal view, like a pane's elsewhere.
function setShowReview(opts) {
  if (showState.review === opts) return;
  showState.review = opts;
  syncPaneReview();
}

// No allow-popups: it opens window.open as a way out. The CSP blocks fetch and remote sub-resources,
// but not navigation or WebRTC; the real guard is that only the terminal's own agent can post.
function createShowFrame(title, srcdoc) {
  const frame = createPreviewFrame('show-frame', srcdoc, SHOW_SANDBOX);
  frame.title = title;
  // Focus given before the first document loads stays on the frame element, out of the document's
  // keys, and the document never reports focus or blur, so the body holds focus until then.
  frame.addEventListener('load', () => {
    const waited = !frame.loaded && document.activeElement === frame.parentElement;
    frame.loaded = true;
    if (waited) frame.focus();
  });
  showState.frame = frame;
  showState.frameFocused = false;
  return frame;
}

function showTokens() {
  const css = getComputedStyle(document.body);
  const mode = isLightTheme() ? 'light' : 'dark';
  const out = { ...SHOW_FONTS, '--color-scheme': mode };
  for (const [token, v] of Object.entries(SHOW_TOKENS)) out[token] = css.getPropertyValue(v).trim();
  for (const [kind, colors] of Object.entries(SHOW_PALETTE[mode])) {
    for (const [i, c] of colors.entries()) out[`--color-${kind}-${i + 1}`] = c;
  }
  return out;
}

function showTokenCss() {
  return Object.entries(showTokens())
    .map(([k, v]) => `${k}:${v}`)
    .join(';');
}

function withHeadFirst(content, head) {
  const at = /<head[^>]*>/i.exec(content) || /<html[^>]*>/i.exec(content) || /<!doctype[^>]*>/i.exec(content);
  const inject = at?.[0].toLowerCase().startsWith('<head') ? head : `<head>${head}</head>`;
  const cut = at ? at.index + at[0].length : 0;
  return content.slice(0, cut) + inject + content.slice(cut);
}

// The board's scrollbar rules do not reach into a frame, which would show the OS default.
// Grey, not a board token, because the page paints its own background.
const FRAME_SCROLLBAR_CSS = ':where(html){scrollbar-width:thin;scrollbar-color:rgba(128,128,128,.45) transparent}';

// A whole document gets the tokens and base styles first in its head, so its own styles win.
function showSrcdoc(content, restoreY, textZoom, extraHead = '') {
  const head = `<meta http-equiv="Content-Security-Policy" content="${SHOW_CSP}"><style>:root{${showTokenCss()}}${SHOW_FRAME_BASE}${FRAME_SCROLLBAR_CSS}</style>${SCROLL_KEYS_TAG}${extraHead}`;
  const bridge = `<script>(${showBridge})(${Math.max(0, Math.round(restoreY) || 0)}, ${textZoom});</script>${REVIEW_BRIDGE_TAG}`;
  if (!/^\s*(<!doctype|<html)/i.test(content)) {
    return `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${content}${bridge}</body></html>`;
  }
  return withHeadFirst(content, head) + bridge;
}

// An HTML file preview gets only the tokens, first in its head: its own :root rules win, and
// a page that declares its defaults in :where(:root) follows the board theme. The base is for
// a relative URL the page builds in script, which the server's inlining cannot see.
function themedSrcdoc(content, assetBase) {
  const base = assetBase ? `<base href="${escapeHtml(assetBase)}">` : '';
  const head = `${base}<style id="cck-tokens">:root{${showTokenCss()}}${FRAME_SCROLLBAR_CSS}</style>${SCROLL_KEYS_TAG}`;
  return withHeadFirst(content, head) + THEME_BRIDGE_TAG + REVIEW_BRIDGE_TAG;
}

// Runs inside the preview as source text, so it must not close over anything outside its own body.
// It rewrites the injected rule, not inline styles, so the page's own :root still wins after a switch.
function themeBridge(prefix) {
  addEventListener('message', (e) => {
    if (e.source !== parent || e.data?.type !== `${prefix}tokens`) return;
    const rule = document.getElementById('cck-tokens')?.sheet?.cssRules[0];
    if (!rule) return;
    for (const [k, v] of Object.entries(e.data.tokens)) rule.style.setProperty(k, v);
  });
}

const THEME_BRIDGE_TAG = `<script>(${themeBridge})(${JSON.stringify(SHOW_MSG)});</script>`;

// Runs inside the card as source text, so it must not close over anything outside its own body.
// Keys and links go through reviewBridge, which the card loads next to this.
function showBridge(restoreY, textZoom) {
  const P = 'cck-show:';
  const send = (msg) => parent.postMessage({ ...msg, type: P + msg.type }, '*');
  const restore = () => {
    if (restoreY) scrollTo(0, restoreY);
  };
  restore();
  addEventListener('load', restore);
  // Zoom, not a root font size, because most cards are sized in px: 1 up to a 480px card, 16/13 at 1000px, at most 18/13.
  // The board's text zoom (Ctrl +/-) multiplies it; the zoom shrinks innerWidth, so the fit reads the unzoomed width.
  const fit = () => {
    const width = innerWidth * (Number.parseFloat(document.documentElement.style.zoom) || 1);
    const z = Math.min(Math.max((10.2 + width * 0.0058) / 13, 1), 18 / 13) * textZoom;
    document.documentElement.style.zoom = z !== 1 ? z.toFixed(3) : '';
  };
  fit();
  addEventListener('resize', fit);
  let lastH = -1;
  const measure = () => {
    const b = document.body;
    const cs = getComputedStyle(b);
    const h = Math.ceil(b.getBoundingClientRect().height + parseFloat(cs.marginTop) + parseFloat(cs.marginBottom));
    if (h === lastH) return;
    lastH = h;
    send({ type: 'height', h });
  };
  new ResizeObserver(measure).observe(document.body);
  addEventListener('focus', () => send({ type: 'focus', on: true }));
  addEventListener('blur', () => send({ type: 'focus', on: false }));
  let raf = 0;
  addEventListener('scroll', () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      send({ type: 'scroll', y: scrollY });
    });
  });
  addEventListener('message', (e) => {
    if (e.source !== parent) return;
    if (e.data?.type === `${P}zoom`) {
      textZoom = Number(e.data.z) || 1;
      fit();
    } else if (e.data?.type === `${P}tokens`) {
      for (const [k, v] of Object.entries(e.data.tokens)) document.documentElement.style.setProperty(k, v);
    }
  });
}

window.addEventListener('message', (e) => {
  const frame = showState.frame;
  if (!frame || e.source !== frame.contentWindow || typeof e.data?.type !== 'string') return;
  if (e.data.type === `${SHOW_MSG}scroll`) showState.frameY = Number(e.data.y) || 0;
  else if (e.data.type === `${SHOW_MSG}focus`) {
    showState.frameFocused = e.data.on === true;
    syncShowFocus();
  } else if (e.data.type === `${SHOW_MSG}height`) {
    showState.frameH = Number(e.data.h) || 0;
    layoutShow();
  }
});

// The same body attributes the terminal theme watches; a markdown card follows the board's CSS.
// The body's style also changes on every drag, so a push with the same tokens is dropped.
// A theme switch changes the class and the style in separate steps, so one frame collects them.
let sentTokens = '';
let tokensRaf = 0;
new MutationObserver(() => {
  if (tokensRaf) return;
  tokensRaf = requestAnimationFrame(() => {
    tokensRaf = 0;
    postToShowFrames(() => {
      const tokens = showTokens();
      const key = JSON.stringify(tokens);
      if (key === sentTokens) return null;
      sentTokens = key;
      return { type: `${SHOW_MSG}tokens`, tokens };
    });
  });
}).observe(document.body, { attributes: true, attributeFilter: ['class', 'data-color-theme', 'style'] });

const TEXT_ZOOM_FRAMES = '.show-pane-frame, .themed-frame, .ask-frame, .dock-addon-frame';
const PANE_SHOW_FRAMES = `${TEXT_ZOOM_FRAMES}, .pane-url-frame`;

// Builds the message only when a frame is there, because showTokens forces a style recalc.
function postToShowFrames(makeMsg, frames = [showState.frame, ...document.querySelectorAll(PANE_SHOW_FRAMES)]) {
  frames = [...frames].filter((f) => f?.contentWindow);
  if (!frames.length) return;
  const msg = makeMsg();
  if (!msg) return;
  for (const f of frames) f.contentWindow.postMessage(msg, '*');
}

function showFitSize(w, h) {
  return { w: Math.min(Math.max(360, Math.round(w * 0.4)), 640, w - 2 * SHOW_INSET), h: Math.round(h * 0.6) };
}

function showClampSize(size, w, h) {
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
  return { w: clamp(size.w, SHOW_MIN_W, w - 2 * SHOW_INSET), h: clamp(size.h, SHOW_MIN_H, h - 2 * SHOW_INSET) };
}

function layoutShow() {
  const card = showCardEl();
  if (!card.classList.contains('open') || railBox.classList.contains('addon-docked')) return;
  const { clientWidth: w, clientHeight: h } = card.parentNode;
  if (w <= 0 || !h) return;
  const fit = showFitSize(w, h);
  card.style.setProperty('--show-fit-w', `${fit.w}px`);
  card.style.setProperty('--show-fit-h', `${fit.h}px`);
  card.style.setProperty('--show-term-font', `${currentTerminalFontSize()}px`);
  const docked = card.classList.contains('docked');
  const sized = !!showSize && !showState.expanded && !showState.collapsed && !docked;
  card.classList.toggle('sized', sized);
  if (sized) {
    const s = showClampSize(showSize, w, h);
    card.style.setProperty('--show-w', `${s.w}px`);
    card.style.setProperty('--show-h', `${s.h}px`);
  }
  const frame = showState.frame;
  if (!frame) return;
  const peek = !card.classList.contains('expanded') && !sized && !docked;
  const chrome =
    card.querySelector('.show-head').offsetHeight +
    card.querySelector('.show-ticks').offsetHeight +
    card.querySelector('.show-review').offsetHeight +
    2;
  frame.style.flex = peek ? 'none' : '1';
  frame.style.height = peek ? `${Math.min(showState.frameH || SHOW_MIN_H, fit.h - chrome)}px` : '';
}

// The panel gets 40% of the width until dragged, and always leaves the page beside it `room`.
function showDockWidth(want, w, room) {
  return Math.max(SHOW_MIN_W, Math.min(want ?? Math.round(w * 0.4), w - room));
}

// What the page beside the panel needs, for both sides of a split. 0 when that leaves no place for the panel in Tab
// style: there it lies over the page.
function dockRoom(w) {
  const side = Math.min(paneSplitRatio, 1 - paneSplitRatio);
  const room = shownPaneSplit() ? Math.ceil((SHOW_DOCK_TERM_MIN + PANE_DIVIDER_HALF) / side) : SHOW_DOCK_TERM_MIN;
  return hasTerminalTab() && w - room < SHOW_MIN_W ? 0 : room;
}

// The box holds the width, because the page beside the panel reads it too.
// Each change refits the terminal and resizes its PTY, so a drag sets it only at the end.
function setShowDockWidth(px) {
  const value = `${px}px`;
  if (railBox.style.getPropertyValue('--show-dock-w') !== value) railBox.style.setProperty('--show-dock-w', value);
}

// The width for the panel and the page. The rail is 0 wide while hidden.
function dockHostWidth() {
  return railBox.clientWidth - document.getElementById('dock-rail').offsetWidth;
}

function fitDockWidth() {
  if (!railBox.classList.contains('show-docked')) return;
  const w = dockHostWidth();
  if (w <= 0) return;
  const room = dockRoom(w);
  railBox.classList.toggle('panel-over', !room || dockExpanded);
  setShowDockWidth(showDockWidth(showDockW, w, room));
}

// A terminal with no posts has no session from the show list yet, so its PTY id stands in,
// which is the session it started.
function dockSessionId() {
  return railWanted() ? (showState.sessionId ?? currentSessionId) : null;
}

function dockPanes(sid) {
  return sid ? paneLayout(sid).panes.filter((p) => p.dock) : [];
}

function fillAddonUrl(url, values) {
  return url.replace(/\{([^{}]*)\}/g, (m, k) => (values[k] == null ? m : encodeURIComponent(values[k])));
}

function addonValues(sid) {
  const s = sessions.find((x) => x.id === sid);
  const cwd = s?.cwd || s?.project || newSpecs.get(sid)?.cwd || '';
  return { sessionId: sid, cwd, project: s?.project || cwd };
}

const addonsOf = (sid) => addonLists.get(sid) || { global: lastGlobalAddons, session: [] };
// A board from before the project scope sends no `project`.
const allAddons = ({ global, project = [], session }) => [...global, ...project, ...session];
const addonScopeText = ({ global, project }) =>
  global ? 'every session' : project ? `every session of the project ${project}` : 'this session';
const addonsLoaded = (sid) => addonLists.has(sid) && !addonRequests.has(sid);
const addonGlyph = (p) => p.icon || [...p.title][0]?.toUpperCase() || '?';

// A mask takes the color of the text, and a script or a link in the file cannot run.
function addonIconHtml(p) {
  if (!p.iconSvg) return escapeHtml(addonGlyph(p));
  const style = `--icon:url("data:image/svg+xml,${encodeURIComponent(p.iconSvg)}")`;
  return `<span class="addon-icon" style="${escapeHtml(style)}"></span>`;
}

// The add-ons in one place with their URLs filled: the global ones, the project's, then the session's.
function addonItems(sid, place) {
  const list = addonsOf(sid);
  const { global, project = [], projectPath } = list;
  const entries = allAddons(list).filter((a) => a.place === place);
  if (!entries.length) return [];
  const values = addonValues(sid);
  return entries.map((a) => ({
    id: a.id,
    kind: 'url',
    title: a.title,
    icon: a.icon,
    iconSvg: a.iconSvg,
    target: fillAddonUrl(a.url, values),
    addon: true,
    global: global.includes(a),
    project: project.includes(a) ? projectPath : null,
    run: !!a.run,
    hasSettings: !!a.settings,
  }));
}

// The rail's items after the card: global add-ons, the project's, the session's, then its docked URL panes.
// The same filled URL shows once.
function dockItems(sid = dockSid) {
  if (!sid) return [];
  const items = [];
  const seen = new Set();
  const push = (item) => {
    if (seen.has(item.target)) return;
    seen.add(item.target);
    items.push(item);
  };
  for (const p of [...addonItems(sid, 'rail'), ...dockPanes(sid)]) push(p);
  const { order } = addonsOf(sid);
  if (!order?.length) return items;
  const rank = new Map(order.map((id, i) => [id, i]));
  const at = (p) => rank.get(p.id) ?? order.length;
  return items.sort((a, b) => at(a) - at(b));
}

// Saves the session's rail order at once on this page, then on the server, whose `addon:changed` refetch brings
// the other boards along.
async function saveAddonOrder(sid, order) {
  const list = addonLists.get(sid);
  if (list) addonLists.set(sid, { ...list, order });
  const r = await paneRequest('PUT', apiPath`/api/addons/order`, { session: sid, order });
  if (r.error) {
    showToast(r.error, 'error');
    fetchAddons(sid);
  }
}

function setDockOrder(order) {
  const sid = dockSid;
  if (!addonLists.has(sid)) {
    renderDockRail();
    showToast('Order not saved: the add-ons are still loading');
    return;
  }
  saveAddonOrder(sid, order);
  renderDockRail();
}

function loadAddons(sid) {
  if (!addonLists.has(sid) && !addonRequests.has(sid)) fetchAddons(sid);
}

const addonsOnScreen = () => new Set([dockSid, paneSessionId()].filter(Boolean));

// Until the list loads the rail and the tabs lack the session's add-ons, so a failed first load is tried again.
async function fetchAddons(sid, retryMs = 2000) {
  const token = {};
  addonRequests.set(sid, token);
  const list = await getJson(`${apiPath`/api/addons`}?session=${encodeURIComponent(sid)}`);
  if (addonRequests.get(sid) !== token) return;
  if (!list && !addonLists.has(sid) && addonsOnScreen().has(sid)) {
    setTimeout(() => {
      if (addonRequests.get(sid) === token) fetchAddons(sid, Math.min(retryMs * 2, 30000));
    }, retryMs);
    return;
  }
  addonRequests.delete(sid);
  if (list) applyAddons(sid, list);
}

// A list asked for outside fetchAddons; an answer still on its way is older.
function takeAddons(sid, list) {
  addonRequests.delete(sid);
  applyAddons(sid, list);
}

function applyAddons(sid, list) {
  const was = addonItems(sid, 'pane');
  addonLists.set(sid, list);
  // The values of settings are this session's, so another session waits for its own list.
  lastGlobalAddons = list.global.filter((a) => !a.settings);
  const ids = new Set(addonItems(sid, 'pane').map((p) => p.id));
  for (const p of was) if (!ids.has(p.id)) unmountPane(sid, p.id);
  leaveGoneTab(sid);
  refreshSettings(sid);
  if (sid === dockSid) renderDockRail();
  if (sid === paneSessionId()) syncTerminal();
}

// A new session's project is known from its terminal, which starts after the first list came.
function refetchUnknownProjects(ids) {
  for (const sid of addonsOnScreen()) {
    if (ids.includes(sid) && addonLists.get(sid)?.projectPath === null) fetchAddons(sid);
  }
}

// The lists of sessions off screen load again when they show.
function refetchAddons() {
  const shown = addonsOnScreen();
  addonRequests.clear();
  for (const sid of addonLists.keys()) if (!shown.has(sid)) addonLists.delete(sid);
  for (const sid of shown) fetchAddons(sid);
}

function dockActivePane(items = dockItems()) {
  const { open } = railOf(railOwner());
  return items.find((p) => p.id === open) || null;
}

function dropDockView(id) {
  dockFrames.get(id)?.remove();
  dockFrames.delete(id);
  clearTimeout(dockHideTimers.get(id));
  dockHideTimers.delete(id);
}

const railIds = (items) =>
  railItems(
    items.map((p) => p.id),
    cardItem().count > 0,
  );

function dockOnScreen(items = dockItems()) {
  const id = shownItem(railOf(railOwner()), railIds(items));
  return id === RAIL_CARD && !cardPlaced() ? null : id;
}

function dockRailButton(id, label, title, on, dot) {
  return `<button type="button" class="dock-rail-btn${on ? ' on' : ''}${dot ? ' dot' : ''}" data-rail="${escapeHtml(id)}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}" aria-pressed="${on ? 'true' : 'false'}">${label}</button>`;
}

// The hub installs add-ons, so without it, or with a hub that has no picker, there is no button.
function dockRailAdd() {
  if (!hub.can('hub.addons')) return '';
  return `<button type="button" class="dock-rail-btn dock-rail-add" data-rail-add title="Add an add-on" aria-label="Add an add-on">+</button>`;
}

// Runs from every renderShow, so it does no work past a class toggle until a session has add-ons. It reads the card
// only through cardItem.
function renderDockRail() {
  const sid = dockSessionId();
  const moved = sid !== dockSid;
  if (moved) {
    dockSid = sid;
    if (sid && !paneLayouts.has(sid)) fetchPaneLayout(sid);
    if (sid) loadAddons(sid);
  }
  const addons = dockItems(sid);
  if (pendingDockAddon?.sid === sid && addons.some((p) => p.id === pendingDockAddon.id)) {
    saveRail(railOwner(), { open: pendingDockAddon.id });
    pendingDockAddon = null;
  }
  // The address of an add-on with settings is known only from the session's own list.
  const waits = sid && !addonLists.has(sid);
  for (const [id, view] of dockFrames) {
    if (waits && view.relay?.hasSettings) continue;
    if (!addons.some((p) => p.id === id && p.target === view.dataset.target)) dropDockView(id);
  }
  if (moved) moveDockRelays(sid);
  const tabStyle = hasTerminalTab();
  const on = !!sid && (tabStyle || addons.length > 0);
  const rail = document.getElementById('dock-rail');
  const card = cardItem();
  const active = dockActivePane(addons);
  const onScreen = dockOnScreen(addons);
  if (onScreen) saveRail(railOwner(), { last: onScreen });
  railBox.classList.toggle('dock-rail-on', on);
  railBox.classList.toggle('terminal-on', wantsTerminal());
  sessionView.classList.toggle('rail-tabs', on);
  document.querySelector('.app').classList.toggle('rail-beside', on && tabStyle);
  rail.hidden = !on;
  const docked = !!active || card.takesSpace;
  railBox.classList.toggle('show-docked', docked);
  railBox.classList.toggle('addon-docked', !!active);
  if (!docked) railBox.classList.remove('panel-over');
  let html = '';
  if (on) {
    if (card.count) {
      html += dockRailButton(RAIL_CARD, showIcon('card'), `Show · ${card.count}`, onScreen === RAIL_CARD, card.marked);
    }
    for (const p of addons) {
      html += dockRailButton(p.id, addonIconHtml(p), p.title, p === active, false);
    }
    html += dockRailAdd();
  }
  if (html !== dockRailHtml) {
    dockRailHtml = html;
    rail.innerHTML = html;
  }
  const claimed = railIds(addons).length > 1;
  if (claimed !== dockRailClaimed) {
    dockRailClaimed = claimed;
    pushTerminalClaims();
  }
  renderDockAddon(active);
  if (docked && !dockObserver) {
    dockObserver = new ResizeObserver(fitDockWidth);
    dockObserver.observe(railBox);
  } else if (!docked) {
    dockObserver?.disconnect();
    dockObserver = null;
  }
  fitDockWidth();
}

function renderDockAddon(pane) {
  const panel = document.getElementById('dock-addon');
  panel.hidden = !pane;
  if (pane) {
    if (!panel.firstChild) {
      panel.innerHTML = `<header class="show-head dock-addon-head" tabindex="-1"><span class="show-nav"><span class="show-title"></span></span>
      <span class="show-actions">${showBtnHtml('dock', 'pane', 'pane', 'Open as a pane of the session')}
      ${showBtnHtml('dock', 'open', 'external', 'Open in a new tab')}
      ${showBtnHtml('dock', 'expand', 'expand', 'Fill the page · Alt+Enter')}
      ${showBtnHtml('dock', 'reload', 'reload', 'Reload')}
      ${showBtnHtml('dock', 'remove', 'clear', 'Remove from the rail')}
      ${showBtnHtml('dock', 'close', 'close', 'Hide the dock · Alt+W')}</span></header>
      <div class="dock-addon-body"></div><div class="show-dock-edge" title="Resize · double-click to reset"></div>`;
    }
    const title = panel.querySelector('.show-title');
    title.textContent = pane.title;
    title.title = pane.global || pane.project ? `${pane.title} · ${addonScopeText(pane)}` : pane.title;
    const open = panel.querySelector('[data-dock="open"]');
    open.title = `Open ${pane.target} in a new tab`;
    open.setAttribute('aria-label', open.title);
    panel.querySelector('[data-dock="pane"]').hidden = !pane.addon;
    panel.classList.toggle('expanded', dockExpanded);
    panel.style.setProperty('--show-term-font', `${currentTerminalFontSize()}px`);
    const expand = panel.querySelector('[data-dock="expand"]');
    const label = expandTitle(dockExpanded, 'dock');
    if (expand.title !== label) {
      expand.innerHTML = showIcon(dockExpanded ? 'restore' : 'expand');
      expand.title = label;
      expand.setAttribute('aria-label', label);
    }
    if (!dockFrames.has(pane.id)) {
      const view = createDockView(pane);
      panel.querySelector('.dock-addon-body').appendChild(view);
      dockFrames.set(pane.id, view);
    }
  }
  for (const [id, view] of dockFrames) {
    view.hidden = id !== pane?.id;
    if (!view.hidden) {
      clearTimeout(dockHideTimers.get(id));
      dockHideTimers.delete(id);
    } else if (!dockHideTimers.has(id))
      dockHideTimers.set(
        id,
        setTimeout(() => dropDockView(id), DOCK_UNLOAD_MS),
      );
  }
  syncDockFocus();
}

function dockCardView(pane, html) {
  const view = document.createElement('div');
  view.className = 'dock-addon-view';
  view.dataset.target = pane.target;
  view.innerHTML = html;
  return view;
}

function createDockView(pane) {
  const blocked = paneBlockedHtml(pane);
  if (blocked) return dockCardView(pane, blocked);
  return pane.run ? startDockAddon(pane) : createDockFrame(pane);
}

function createDockFrame(pane) {
  const frame = paneUrlFrame(pane, 'dock-addon-frame');
  frame.dataset.target = pane.target;
  frame.addEventListener('load', () => onDockFrameLoad(pane.id, frame));
  if (pane.addon) frame.relay = { sid: dockSid, id: pane.id, hasSettings: pane.hasSettings };
  if (pane.addon || paneFraming.get(pane.target)) return frame;
  const sid = dockSid;
  probePaneFraming(sid, pane).then((frameable) => {
    if (frameable !== false || dockFrames.get(pane.id) !== frame) return;
    dropDockView(pane.id);
    if (sid === dockSid) renderDockRail();
  });
  return frame;
}

function startDockAddon(pane) {
  const view = dockCardView(pane, paneWaitHtml(`Starting ${pane.title}…`));
  startAddon(pane, 'data-dock="reload"').then((failed) => {
    if (dockFrames.get(pane.id) !== view) return;
    if (failed) {
      view.innerHTML = failed;
      return;
    }
    const frame = createDockFrame(pane);
    frame.hidden = view.hidden;
    dockFrames.set(pane.id, frame);
    view.replaceWith(frame);
  });
  return view;
}

async function removeDockItem(item, sid = dockSid) {
  if (!item.addon) return setPaneDock(sid, item.id, false);
  if (item.global || item.project) {
    const ok = await confirmModal({
      title: `Remove this add-on from every session${item.project ? ' of the project' : ''}?`,
      message: item.project
        ? `It was added for the project ${item.project}, so each session of the project has it.`
        : 'It was added with --global, so each session has it.',
      chip: item.title,
      okLabel: 'Remove',
    });
    if (!ok) return;
  }
  const r = await paneRequest('DELETE', `${apiPath`/api/addons/${item.id}`}?session=${encodeURIComponent(sid)}`);
  if (r.error) showToast(r.error, 'error');
}

// Page-wide, like the session log's full width. The panel lies over the page down to the terminal's prompt rows,
// and the terminal gets the full width, so each change resizes its PTY once.
function saveDockExpanded(on) {
  dockExpanded = on;
  store.setItem(DOCK_EXPANDED_KEY, on ? '1' : '');
}

function setDockExpanded(on) {
  saveDockExpanded(on);
  renderShow();
}

// Alt+Enter toggles the full width and Esc goes back; Esc in the dock leaves it.
function dockHeadKey(e) {
  const combo = ClaudeHub.comboOf(e);
  if (combo !== 'alt+w' && combo !== 'alt+Enter' && combo !== 'Escape') return false;
  const pane = dockActivePane();
  if (!pane) return false;
  if (combo === 'alt+w') {
    closeRailPanel();
    leavePanel();
  } else if (combo === 'alt+Enter') setDockExpanded(!dockExpanded);
  else if (combo === 'Escape' && dockExpanded) setDockExpanded(false);
  else leavePanel();
  return true;
}

// Focus moving from the terminal's frame into a dock page leaves this document's activeElement on the
// terminal frame and fires no event here, so the page posts its own focus (skills/addon/references/build.md).
let dockFocusFrame = null;

const dockFrameFocused = () => !!dockFocusFrame?.isConnected && !dockFocusFrame.hidden;

function isDockFocused() {
  return dockFrameFocused() || !!document.activeElement?.closest('#dock-addon');
}

function setDockFrameFocused(frame, on) {
  if (on) dockFocusFrame = frame;
  else if (dockFocusFrame === frame) dockFocusFrame = null;
  syncDockFocus();
}

function syncDockFocus() {
  document.getElementById('dock-addon').classList.toggle('focused', dockFrameFocused());
}

const dockFrameEls = () => [...dockFrames.values()].filter((v) => v.tagName === 'IFRAME');

window.addEventListener('message', (e) => {
  if (e.data?.type !== `${SHOW_MSG}focus`) return;
  const frame = dockFrameEls().find((f) => f.contentWindow === e.source);
  if (frame) setDockFrameFocused(frame, e.data.on === true);
  // A page built for the dock says that it hands keys back only with this message.
  else {
    const view = urlPaneFrames().find((f) => f.contentWindow === e.source)?.parentElement;
    if (view?.dataset.addon) view.classList.add('keys-bridged');
  }
});

// A dock page gets the pane keys plus these (hub protocol §5.2). A page with no hub SDK cannot
// forward the hub's own combos, so they go as claims too.
const DOCK_CLAIMS = [{ altKey: true, key: 'Enter', code: '' }];

function comboClaims(combo) {
  const parts = combo.split('+');
  const key = parts.pop() || '+';
  const mods = Object.fromEntries(parts.filter(Boolean).map((m) => [`${m}Key`, true]));
  const code = /^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : /^[1-9]$/.test(key) ? `Digit${key}` : '';
  return [{ ...mods, key, code: '' }, ...(code ? [{ ...mods, key: 'Unidentified', code }] : [])];
}

// A frame on another origin would keep the keys, so the focus goes to the header.
function focusDockHead() {
  document.querySelector('#dock-addon .dock-addon-head')?.focus();
}

// The add-on that Ctrl+Alt+` opened: its page gets the focus from the header once it shares its keys.
let dockFocusWait = null;

function focusDockItem(id) {
  const frame = dockFrames.get(id);
  const toPage = hasTerminalTab();
  const ready = toPage && frame?.keysShared;
  dockFocusWait = toPage && !ready ? id : null;
  if (ready) focusDockFrame(frame);
  else focusDockHead();
}

function focusDockFrame(frame) {
  frame.focus({ preventScroll: true });
  frame.contentWindow?.focus();
}

function openShowCard(tid = railOwner(), view = showState) {
  saveRail(tid, { open: RAIL_CARD });
  view.collapsed = false;
  view.held = false;
}

function openCardHere() {
  if (!wantsTerminal()) showState.docked = true;
  openShowCard();
}

// `card show|hide` and `addon show|hide`. The rail and the card's buttons toggle; this sets, for a
// terminal, or a session that has none, on screen or not, so a repeat changes nothing.
function handleDockView({ terminalId, sessionId, item, action, target, place }) {
  const tid = terminalId ?? terminalIds.get(sessionId) ?? sessionOwner(sessionId);
  const live = tid === railOwner();
  const view = live ? showState : { ...railOf(tid) };
  const show = action === 'show';
  if (live) showState.opening = null;
  if (live && show) closeSidePanels();
  const before = live && { on: dockOnScreen(), post: showState.rendered?.id, focused: dockItemHasFocus() };
  if (item === 'addon') {
    if (show) saveRail(tid, { open: target });
    else if (isAddonOpen(railOf(tid))) saveRail(tid, { open: null });
  } else if (show) {
    openShowCard(tid, view);
    if (place) view.docked = place === 'dock';
  } else if (!isAddonOpen(railOf(tid))) saveRail(tid, { open: null });
  const post = item === 'card' ? target : undefined;
  if (!isSessionOwner(tid)) setShowView(tid, view, post);
  if (live) drawDockView(tid, item, post, before);
  const shown = live && (item !== 'card' || !show || cardPlaced());
  return { onScreen: isOnScreen(), shown, post: railOf(tid).post, docked: !!view.docked };
}

function drawDockView(tid, item, post, before) {
  const draw = () => {
    renderShow();
    if (before.focused) moveDockFocus(before);
  };
  const at = showState.posts.findIndex((p) => p.id === post);
  const missing = !!post && at < 0;
  if (at >= 0) showState.idx = at;
  // The old card would show for a moment while the list that holds the new one loads.
  if (!missing || !showState.posts.length) draw();
  // A list still on its way would put its own post on screen, or open a card just closed.
  const overtakes = showState.listSeq !== showState.listDone && (post || railOf(tid).open !== RAIL_CARD);
  if (item === 'card' && (missing || overtakes)) loadShowPosts(tid, { shownId: post }).then((ok) => ok && draw());
}

function dockItemHasFocus() {
  if (!isOnScreen() || !document.hasFocus()) return false;
  // A click in an add-on's page is in another process, and Chrome leaves activeElement on the terminal's frame.
  if (dockActivePane() && terminalCovers() && terminalPaneFocused()) return true;
  return focusArea() === 'panel';
}

// Ctrl+` from the panel. An expanded item covers the terminal, so it goes back to its size first.
function leaveDockItem() {
  if (dockActivePane()) {
    if (dockExpanded) setDockExpanded(false);
  } else if (showExpanded() && !showState.collapsed) showCommand('expand');
  if (wantsTerminal()) focusTerminalPane();
  else {
    dropPanelFocus();
    selectTerminal();
  }
}

// Focus stays in the card when another post takes its place, else what had it is gone.
function moveDockFocus({ on, post }) {
  const now = dockOnScreen();
  if (now !== on) leavePanel();
  else if (now === RAIL_CARD && showState.rendered?.id !== post) focusShowBody();
}

// Show and each add-on take the dock in turn; the one on screen hides it.
// A side panel of the window lies over the panel, so the first click only takes it away.
function dockRailCommand(id) {
  const covered = closeSidePanels();
  const open = dockOnScreen() === id && !(id === RAIL_CARD && showState.collapsed);
  if (open) {
    if (!covered) closeRailPanel();
    return;
  }
  if (id === RAIL_CARD) openCardHere();
  else saveRail(railOwner(), { open: id });
  renderShow();
}

function stepDockRail(dir) {
  const items = railIds(dockItems());
  const cur = dockOnScreen();
  const next = stepItem(items, cur, dir);
  if (!next || next === cur) return;
  dockRailCommand(next);
  if (next === RAIL_CARD) focusShowBody();
  else focusDockHead();
}

// The panel follows the pointer over the terminal; the terminal takes the new width on release.
function startDockDrag(e, panel) {
  const edge = e.target.closest('.show-dock-edge');
  if (!edge || e.button !== 0) return;
  e.preventDefault();
  edge.setPointerCapture(e.pointerId);
  const hostW = dockHostWidth();
  const room = dockRoom(hostW);
  const start = { x: e.clientX, w: panel.offsetWidth };
  const sign = growSign(edge, panel);
  let w = start.w;
  let raf = 0;
  document.body.classList.add('show-resizing');
  const move = (ev) => {
    w = showDockWidth(Math.round(start.w + sign * (ev.clientX - start.x)), hostW, room);
    raf ||= requestAnimationFrame(() => {
      raf = 0;
      panel.style.setProperty('--show-dock-drag', `${w}px`);
    });
  };
  const up = () => {
    cancelAnimationFrame(raf);
    edge.removeEventListener('pointermove', move);
    edge.removeEventListener('pointerup', up);
    edge.removeEventListener('pointercancel', up);
    document.body.classList.remove('show-resizing');
    panel.style.removeProperty('--show-dock-drag');
    showDockW = w;
    store.writeJson(SHOW_DOCK_KEY, showDockW);
    fitDockWidth();
  };
  edge.addEventListener('pointermove', move);
  edge.addEventListener('pointerup', up);
  edge.addEventListener('pointercancel', up);
}

function resetDockWidth() {
  showDockW = null;
  store.removeItem(SHOW_DOCK_KEY);
  fitDockWidth();
}

// Dragging a rail icon moves it among the others; the drop saves the session's order. The card
// stays first, as it is not an add-on.
let dockRailDragged = false;
const DOCK_RAIL_MOVABLE = '[data-rail]:not([data-rail="show"])';

// The listeners sit on window, so a release outside the rail still ends the drag.
function startDockRailDrag(e, rail) {
  const btn = e.target.closest(DOCK_RAIL_MOVABLE);
  if (!btn || e.button !== 0) return;
  const startY = e.clientY;
  const others = [...rail.querySelectorAll(DOCK_RAIL_MOVABLE)].filter((b) => b !== btn);
  let dragging = false;
  const move = (ev) => {
    if (!dragging) {
      if (Math.abs(ev.clientY - startY) < 4) return;
      dragging = true;
      btn.classList.add('dragging');
    }
    const before = others.find((b) => {
      const r = b.getBoundingClientRect();
      return ev.clientY < r.top + r.height / 2;
    });
    if (before) {
      if (btn.nextElementSibling !== before) rail.insertBefore(btn, before);
    } else others.at(-1)?.after(btn);
  };
  const end = (ev) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    if (!dragging) return;
    btn.classList.remove('dragging');
    dockRailDragged = true;
    setTimeout(() => {
      dockRailDragged = false;
    });
    const order = [...rail.querySelectorAll(DOCK_RAIL_MOVABLE)].map((b) => b.dataset.rail);
    dockRailHtml = '';
    if (
      ev.type !== 'pointercancel' &&
      order.join() !==
        dockItems()
          .map((p) => p.id)
          .join()
    )
      setDockOrder(order);
    else renderDockRail();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}

function initDockRail() {
  const rail = document.getElementById('dock-rail');
  rail.addEventListener('pointerdown', (e) => startDockRailDrag(e, rail));
  rail.addEventListener('click', (e) => {
    if (dockRailDragged) return;
    if (e.target.closest('[data-rail-add]')) hub.invoke('hub.addons');
    const b = e.target.closest('[data-rail]');
    if (b) dockRailCommand(b.dataset.rail);
  });
  const panel = document.getElementById('dock-addon');
  panel.addEventListener('click', (e) => {
    const pane = dockActivePane();
    if (!pane) return;
    if (e.target.closest('[data-dock="close"]')) closeRailPanel();
    else if (e.target.closest('[data-dock="expand"]')) setDockExpanded(!dockExpanded);
    else if (e.target.closest('[data-dock="remove"]')) removeDockItem(pane);
    else if (e.target.closest('[data-dock="pane"]')) addPane(pane.target, { sid: dockSid, show: true });
    else if (e.target.closest('[data-dock="reload"]')) {
      dropDockView(pane.id);
      renderDockRail();
    } else if (e.target.closest('[data-dock="open"], [data-pane-open]')) hub.openExternal(pane.target);
  });
  panel.addEventListener('pointerdown', (e) => startDockDrag(e, panel));
  panel.addEventListener('dblclick', (e) => {
    if (e.target.closest('.show-dock-edge')) resetDockWidth();
  });
}

async function openShowInPane() {
  const sid = showState.sessionId;
  const target = showState.path;
  if (!sid || !target) return showToast('The post has no file yet');
  const title = showState.posts[showState.idx]?.title;
  const onScreen = await postPane(sid, { target, title, show: true, base: getSessionBaseDir(sid) || undefined });
  toastPaneAdded(sid, onScreen, 'Card');
}

// `onScreen` is postPane's result: null failed, true is already in view unless the terminal covers it.
async function revealPane(sid, onScreen, { focus = true } = {}) {
  if (hasTerminalTab()) setActiveTab(sid, lastPaneId(sid));
  if (hasTerminalTab() && sid === paneSessionId()) syncTerminal();
  else if (onScreen && !wantsTerminal()) syncPanes();
  else if (sid === currentSessionId && wantsTerminal()) hideTerminal();
  else await openSession(sid);
  if (focus && sid === paneSessionId()) focusActivePane();
}

// `pane show terminal`. The server has checked that it runs, so nothing here starts one.
function handleTerminalShowEvent(sid, { beside, alone }) {
  const show = () => {
    const selected = activeTabId(sid);
    setTerminalMode(sid, true);
    if (beside && inSplit(sid, beside, 'terminal')) selectBeside(sid, beside, 'terminal', selected);
    else noteTab(sid, 'terminal');
  };
  if (sid === paneSessionId()) {
    show();
    syncTerminal();
    return;
  }
  if (!beside && !alone) show();
  offerTab(`The terminal of ${sessionCardOf(sid).name}`, () => {
    show();
    openSession(sid);
  });
}

function offerTab(name, open) {
  showToast(`${name} is ready to view`, 'success', { label: 'Open', onClick: open });
}

const inSplit = (sid, id, other) => !!splitSideOf(pairOf(sid, id) || {}, other);

// `pane show` and `pane add --show`. The server has saved the split, and the page has its row by now. Another
// session on screen stays there and gets a toast.
function handlePaneShowEvent({ sessionId: sid, paneId, title, beside, alone }) {
  if (paneId === 'terminal') return handleTerminalShowEvent(sid, { beside, alone });
  const typing = terminalPaneFocused();
  if (sid === paneSessionId() && beside && inSplit(sid, paneId, beside)) {
    selectBeside(sid, paneId, beside, activeTabId(sid));
    if (terminalCovers()) hideTerminal();
    else syncTabs();
    if (typing && !terminalSelected()) focusActivePane();
    return;
  }
  // Beside the terminal it is in view already, and the user goes on typing.
  const split = sid === paneSessionId() && terminalSelected() && shownPaneSplit();
  if (split && splitSideOf(split, paneId)) return;
  setActivePaneId(sid, paneId);
  // An agent's pane takes no focus, except from the terminal that it covers.
  if (sid === paneSessionId()) revealPane(sid, true, { focus: typing });
  else if (paneId !== 'board') {
    offerTab(title, () => revealPane(sid, false));
  }
}

// What the page shows now, for `claude-code-kanban screen` (formatScreen in lib/screen.js).
function screenSnapshot() {
  const sid = paneSessionId();
  const terminal = wantsTerminal();
  const rail = railWanted();
  const split = sid ? getPaneSplit(sid) : null;
  const dockId = rail ? dockOnScreen() : null;
  const task = detailPanel.classList.contains('visible') && currentTasks.find((t) => t.id === selectedTaskId);
  return {
    onScreen: isOnScreen(),
    focusedAt: lastFocusAt,
    session: sid ? sessionCardOf(sid) : null,
    terminal: terminal ? (terminalCovers() ? 'shown' : 'split') : sid && terminalAvailable() ? 'hidden' : null,
    shown: split ? [split.l, split.r] : sid ? [getActivePaneId(sid)] : [],
    panes: sid
      ? tabPanes(sid).map((p) => ({ id: p.id, kind: p.addon ? 'add-on' : p.kind, title: p.title, target: p.target }))
      : [],
    // In the order of Ctrl+Alt+<number>.
    tabs: sid
      ? paneStripStops(sid).map(({ group, items }) => ({
          group: group ? group.name || '' : null,
          ids: items.flatMap((it) => it.ids),
        }))
      : [],
    card: rail ? showCardSnapshot(dockId === RAIL_CARD) : null,
    dock: rail ? dockItems().map(({ id, title }) => ({ id, title, open: id === dockId })) : [],
    dialogs: visibleDialogs(),
    drawer: !shellDrawerEl().hidden,
    ask: terminal && isAskOnScreen(),
    panels: [task && `task #${task.id} ${task.subject}`, messagePanelOpen && 'session log'].filter(Boolean),
    sidebar: sidebarCardsInView(),
  };
}

function showCardSnapshot(open) {
  const { posts, idx, collapsed, docked } = showState;
  const p = posts[idx];
  if (!p) return null;
  const closed = cardOpen() ? 'over the terminal, out of view' : 'closed';
  const place = !open ? closed : collapsed ? 'collapsed' : docked ? 'docked' : 'floating';
  return { title: p.title, key: p.key, position: idx + 1, count: posts.length, place };
}

function visibleDialogs() {
  const open = [...document.querySelectorAll('.modal-overlay.visible')];
  if (!open.length) return [];
  const top = topModalId();
  return open
    .sort((a, b) => (b.id === top) - (a.id === top))
    .map((el) => ({
      title:
        el.querySelector('.modal-title, .confirm-title')?.textContent.trim() ||
        el.id.replace(/-modal$/, '').replaceAll('-', ' '),
      path: el.id === 'preview-modal' ? currentPreviewPath : null,
    }));
}

function sidebarCardsInView() {
  if (sidebarHidden()) return [];
  const box = document.getElementById('sessions-list');
  const { top, bottom } = box.getBoundingClientRect();
  return [...box.querySelectorAll('.session-item[data-session-id]')]
    .filter((el) => {
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.bottom > top + r.height / 2 && r.top < bottom - r.height / 2;
    })
    .map((el) => sessionCardOf(el.dataset.sessionId));
}

function sessionCardOf(id) {
  return { id, name: sessionDisplayName(sessions.find((s) => s.id === id) || { id }) };
}

function toastPaneAdded(sid, onScreen, label) {
  if (onScreen === null || (onScreen && (!wantsTerminal() || hasTerminalTab()))) return;
  showToast(`${label} added as a pane`, 'success', { label: 'Open', onClick: () => revealPane(sid, false) });
}

function showCommand(cmd) {
  const tid = showState.terminalId;
  if (cmd === 'pane') {
    openShowInPane();
    return;
  }
  if (cmd === 'prev' || cmd === 'next') {
    const i = showState.idx + (cmd === 'prev' ? -1 : 1);
    if (i < 0 || i >= showState.posts.length) return;
    showState.idx = i;
    showState.collapsed = false;
  } else if (cmd === 'collapse') showState.collapsed = !showState.collapsed;
  else if (cmd === 'dock') {
    showState.docked = !showState.docked;
    showState.collapsed = false;
  } else if (cmd === 'expand') {
    showState.collapsed = false;
    if (showState.docked) return setDockExpanded(!dockExpanded);
    showState.expanded = !showState.expanded;
  } else if (cmd === 'close') return closeRailPanel();
  else if (cmd === 'remove') {
    const id = showState.posts[showState.idx]?.id;
    if (!id) return;
    dropShowPost(id);
    terminalFetch(apiPath`/api/terminals/${tid}/show/${id}`, 'DELETE')
      .then((res) => {
        if (res.ok || res.status === 404) return;
        showToast(`Could not remove the post (HTTP ${res.status})`, 'error');
        loadShowPosts(tid).then((ok) => ok && renderShow());
      })
      .catch((e) => showToast(e.message, 'error'));
  } else if (cmd === 'clear') {
    resetShowPosts();
    terminalFetch(apiPath`/api/terminals/${tid}/show`, 'DELETE')
      .then((res) => {
        if (!res.ok && res.status !== 404) showToast(`Could not clear the posts (HTTP ${res.status})`, 'error');
      })
      .catch((e) => showToast(e.message, 'error'));
  }
  renderShow();
}

function initShowCard() {
  const card = showCardEl();
  card.addEventListener('focusin', syncShowFocus);
  card.addEventListener('focusout', syncShowFocus);
  // A click on the header gives the card focus, so its keys and zoom apply next. Close and
  // collapse hide the body and leave focus where it was.
  card.addEventListener('mousedown', (e) => {
    if (!e.target.closest('.show-head, .show-ticks')) return;
    e.preventDefault();
    if (showState.collapsed || e.target.closest('[data-show="close"], [data-show="collapse"]')) return;
    focusShowBody();
  });
  card.addEventListener('click', (e) => {
    const b = e.target.closest('[data-show]');
    if (b) {
      if (!b.disabled) showCommand(b.dataset.show === 'remove' && e.shiftKey ? 'clear' : b.dataset.show);
      if (b.dataset.show === 'collapse' && !showState.collapsed) focusShowBody();
      if (b.dataset.show === 'remove') focusAfterShowRemove();
      return;
    }
    const t = e.target.closest('[data-go]');
    if (!t) return;
    showState.idx = Number(t.dataset.go);
    showState.collapsed = false;
    renderShow();
  });
  // Pointer capture keeps the drag when the pointer crosses the card's frame or the terminal's.
  card.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('.show-grip');
    if (!grip || e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const r = card.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, w: r.width, h: r.height };
    let last = e;
    let raf = 0;
    document.body.classList.add('show-resizing');
    const move = (ev) => {
      last = ev;
      raf ||= requestAnimationFrame(() => {
        raf = 0;
        showSize = { w: Math.round(start.w + start.x - last.clientX), h: Math.round(start.h + last.clientY - start.y) };
        layoutShow();
      });
    };
    const up = () => {
      cancelAnimationFrame(raf);
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', up);
      document.body.classList.remove('show-resizing');
      const host = document.getElementById('terminal-host');
      if (showSize) showSize = showClampSize(showSize, host.clientWidth, host.clientHeight);
      store.writeJson(SHOW_SIZE_KEY, showSize);
      layoutShow();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
  });
  card.addEventListener('pointerdown', (e) => startDockDrag(e, card));
  card.addEventListener('dblclick', (e) => {
    if (e.target.closest('.show-dock-edge')) {
      resetDockWidth();
      return;
    }
    if (!e.target.closest('.show-grip')) return;
    showSize = null;
    store.removeItem(SHOW_SIZE_KEY);
    layoutShow();
  });
  document.getElementById('show-reopen').addEventListener('click', () => {
    openShowCard();
    renderShow({ flash: true });
  });
}

//#endregion

//#region NEW_SESSION
// claude writes no transcript until the first message, so until then the sidebar shows a
// placeholder built from the form. newSpecs holds one entry per such session; the entry
// goes when the real session shows up in /api/sessions.
const NEW_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/;
const NEW_WORKTREE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const NS_MAX_MATCHES = 8;
const TYPED_FOLDER_RE = /^(~(?=$|[\\/])|[\\/]|[A-Za-z]:[\\/])/;
const PLUS_SVG =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
const FOLDER_SVG =
  '<svg class="sg-project-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><title>Project</title><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';
const newSpecs = new Map();
// Sessions another session started (`dispatch start`), shown where they will stay until
// their transcript appears. Kept apart from newSpecs: their prompt is already sent.
const dispatchSpecs = new Map();
const ns = {
  projects: [],
  hidden: {},
  picked: [],
  matches: [],
  idx: -1,
  folder: '',
  known: false,
  busy: false,
  resume: false,
  images: [],
  extraArgs: [],
  groupId: null,
  groupRows: [],
  groupIdx: -1,
};
// Must match ATTACHMENT_TYPES and the upload limit in server.js.
const NS_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const NS_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const NEW_SESSION_STAY_KEY = 'new-session-stay';
const NEW_SESSION_EDIT_KEY = 'new-session-edit';
const NEW_SESSION_HIDDEN_KEY = 'new-session-hidden-folders';

const PLACEHOLDER_NAMES = { pick: 'Resume session', dispatch: 'Started session', new: 'New session' };
const PLACEHOLDER_HINTS = {
  pick: 'pick a session to resume',
  dispatch: 'starting',
  new: 'waiting for your first message',
  prompted: 'starting',
  edit: 'press Enter in the terminal to start',
};

// The parent may be outside the loaded list, so its short id stands in for its name.
function forkLabel(parentId) {
  return `Fork of ${sessionDisplayName(sessions.find((s) => s.id === parentId) || { id: parentId })}`;
}

function placeholderSession(id, spec) {
  return {
    id,
    placeholder: true,
    mode: spec.mode,
    edit: !!spec.edit,
    prompted: !!(spec.prompted || spec.prompt),
    name: spec.name || (spec.forkOf && forkLabel(spec.forkOf)) || PLACEHOLDER_NAMES[spec.mode] || PLACEHOLDER_NAMES.new,
    dispatched: spec.mode === 'dispatch' ? { parent: spec.parent || null, child: !!spec.child } : undefined,
    nest: spec.mode === 'dispatch' ? spec.nest : spec.forkOf ? { parent: spec.forkOf, child: true } : undefined,
    project: spec.cwd,
    worktree: spec.worktree ? { repo: spec.cwd, name: spec.worktree === true ? 'new' : spec.worktree } : null,
    modifiedAt: new Date(spec.startedAt).toISOString(),
    hasMessages: true,
    hasRecentActivity: true,
    taskCount: 0,
    completed: 0,
  };
}

function mergePlaceholders(list) {
  if (!newSpecs.size && !dispatchSpecs.size) return list;
  const ids = new Set(list.map((s) => s.id));
  for (const specs of [newSpecs, dispatchSpecs]) {
    for (const id of [...specs.keys()]) if (ids.has(id)) specs.delete(id);
  }
  const pending = [...newSpecs, ...dispatchSpecs].sort((a, b) => b[1].startedAt - a[1].startedAt);
  const placeholders = pending.map(([id, spec]) => placeholderSession(id, spec));
  revealNewPlaceholders(placeholders);
  return [...placeholders, ...list];
}

// Ids whose sections were expanded once; a section the user collapses again stays collapsed.
const revealedPlaceholderIds = new Set();

function revealNewPlaceholders(placeholders) {
  let changed = false;
  for (const p of placeholders) {
    if (revealedPlaceholderIds.has(p.id)) continue;
    revealedPlaceholderIds.add(p.id);
    if (uncollapseFor(p)) changed = true;
  }
  if (changed) persistCollapsedGroups();
}

async function loadDispatches() {
  const data = await getJson('/api/dispatch', null, { cache: 'no-store' });
  if (!data) return;
  dispatchSpecs.clear();
  for (const r of data.running || []) {
    if (!r.session || sessions.some((s) => s.id === r.session && !s.placeholder)) continue;
    dispatchSpecs.set(r.session, {
      mode: 'dispatch',
      cwd: r.cwd,
      name: r.name,
      worktree: r.worktree,
      group: r.group,
      parent: r.parent,
      child: r.child,
      nest: r.nest,
      startedAt: r.startedAt,
    });
  }
}

async function onDispatchUpdate() {
  await loadDispatches();
  refreshPlaceholders();
  fetchSessions(false).catch(() => {});
}

function refreshPlaceholders() {
  sessions = mergePlaceholders(sessions.filter((s) => !s.placeholder));
  renderSessions();
}

// With no first message there is no transcript, so an ended placeholder leaves nothing to come back to.
function dropPlaceholder(id) {
  if (!forgetPlaceholder(id)) return;
  if (currentSessionId === id && viewMode === 'session') showNoSession();
  else renderSessions();
}

function forgetPlaceholder(id) {
  if (!newSpecs.delete(id)) return false;
  if (sgGroupOf('session', id)) {
    sgDetach('session', id);
    persistSessionGroups();
  }
  setTerminalMode(id, false);
  // Before the socket's close handler runs, or it would reconnect and start the session again.
  if (termState.sessionId === id) detachTerminal();
  sessions = sessions.filter((s) => s.id !== id);
  forgetSwapHistory(id);
  return true;
}

function renderPlaceholderCard(session, depth, hostProject) {
  const isActive = session.id === currentSessionId && viewMode === 'session';
  const projectHtml = renderProjectIdentity(session, hostProject);
  return `
          <button onclick="openSession('${escAttrJs(session.id)}')" data-session-id="${escapeHtml(session.id)}" class="session-item session-placeholder ${isActive ? 'active' : ''}${childDepthClass(depth)}" title="${escapeHtml(`${session.id} | ${session.project}`)}">
            <div class="session-name">${escapeHtml(session.name)}</div>
            ${renderSessionIdentity(projectHtml, null)}
            ${
              trustWaiting.has(session.id)
                ? `<div class="session-waiting"><span class="agent-badge agent-badge-waiting" title="Waiting for user">${ICON_AGENT_WAITING}</span>trust this folder?</div>`
                : `<div class="session-waiting"><span class="pulse"></span>${PLACEHOLDER_HINTS[session.edit ? 'edit' : session.prompted ? 'prompted' : session.mode] || PLACEHOLDER_HINTS.new}</div>`
            }
          </button>
        `;
}

// After a reload the form is gone, but the PTY still runs; its hello options come back from the server.
function specFromTerminal(t) {
  return {
    cwd: t.cwd,
    name: t.name,
    worktree: t.worktree,
    mode: t.mode,
    edit: t.edit,
    forkOf: t.forkOf,
    prompted: t.prompted,
    startedAt: t.startedAt,
  };
}

async function restorePendingSessions() {
  document.getElementById('new-session-btn').hidden = !terminalAvailable();
  const terminals = terminalAvailable() ? loadTerminals() : null;
  await loadDispatches();
  try {
    for (const t of terminals ? await terminals : []) {
      if (t.kanbot || (t.mode !== 'new' && t.mode !== 'pick') || newSpecs.has(t.id) || dispatchSpecs.has(t.id))
        continue;
      newSpecs.set(t.id, specFromTerminal(t));
    }
  } catch (_) {}
  // Sessions that were already running keep the collapse state saved before the reload.
  for (const id of [...newSpecs.keys(), ...dispatchSpecs.keys()]) revealedPlaceholderIds.add(id);
}

async function loadTerminals() {
  const res = await api('/api/terminals', { cache: 'no-store' });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  const list = data.sessions || [];
  noteRunningTerminals(list.map((t) => t.id));
  setTrustWaiting(list.filter((t) => t.awaitingTrust).map((t) => t.id));
  reportedStatus = new Map(list.filter((t) => t.programStatus).map((t) => [t.id, t.programStatus]));
  reportsLoaded = true;
  schedulePublish();
  markOpenSessionRead();
  hintSilentStatus(list.filter((t) => t.statusSilent).map((t) => t.id));
  rememberTerminalIds(list);
  syncShowCard();
  syncTerminalTab();
  pushTerminalClaims();
  if (ibRows) renderInboxReply(selectedInboxRow());
  renderActivityChip();
  refreshInboxCount();
  return list;
}

// A dispatched session never had its terminal toggled on, so the dialog would stay out of sight.
function setTrustWaiting(ids) {
  const before = trustWaiting;
  trustWaiting = new Set(ids);
  for (const id of trustWaiting) {
    if (before.has(id)) continue;
    setTerminalMode(id, true);
    if (id !== currentSessionId || viewMode !== 'session') continue;
    if (termState.shown && termState.attached) {
      if (promptAwaitsUser(id)) focusTerminalPane();
    } else {
      termState.openedByUser = id;
      syncTerminal();
    }
  }
}

function noteRunningTerminals(ids) {
  const started = ids.filter((id) => !runningTerminals.has(id));
  runningTerminals = new Set(ids);
  for (const id of started) showTerminalSplit(id);
}

function setRunningTerminals(ids, awaitingTrust = [], programStatus = {}) {
  noteRunningTerminals(ids);
  reportedStatus = new Map(Object.entries(programStatus));
  reportsLoaded = true;
  markOpenSessionRead();
  setTrustWaiting(awaitingTrust);
  forgetEndedTerminals();
  syncShowCard();
  syncTerminalTab();
  pushTerminalClaims();
  if (ibRows) renderInboxReply(selectedInboxRow());
  if (ids.some((id) => !sessions.some((s) => s.id === id))) fetchSessions(false).catch(() => {});
  else renderSessionViews();
  renderActivityChip();
  refreshInboxCount();
}

// Once per page: a program asked for status reports and none came, so the reply was lost.
let silentStatusHinted = false;
function hintSilentStatus(ids) {
  if (silentStatusHinted || !ids?.length || store.getItem(SILENT_STATUS_HINT_KEY) === 'off') return;
  silentStatusHinted = true;
  showToast(
    'Claude Code cannot report its status in this terminal',
    'info',
    { label: "Don't show again", onClick: () => store.setItem(SILENT_STATUS_HINT_KEY, 'off') },
    'Set Terminal host (Windows) to Bundled in the Kanban settings, then start a new terminal.',
  );
}

function showSessionTerminal(sessionId) {
  setTerminalMode(sessionId, true);
  if (currentSessionId === sessionId && viewMode === 'session') syncTerminal();
  else fetchTasks(sessionId);
}

// `ns.groupId` is the group picked from the list or passed in. It holds while the field still shows
// that group's path, because two groups can have one path.
function setNewSessionGroup(groupId) {
  const group = groupId ? sgGroupById(groupId) : null;
  ns.groupId = group?.id ?? null;
  document.getElementById('ns-group').value = group ? sgPathOf(group) : '';
  closeGroupList();
}

// What the Group field names: a group that exists, a path to make, or nothing.
function newSessionGroupTarget() {
  const text = document.getElementById('ns-group').value.trim();
  if (ns.resume || !text) return null;
  const picked = ns.groupId ? sgGroupById(ns.groupId) : null;
  if (picked && sgSameName(sgPathOf(picked), text)) return { group: picked };
  const named = groupTree.named(sessionGroups).filter((g) => sgSameName(g.name, text));
  const hit = sgFindPath(text) || (named.length === 1 ? named[0] : null);
  if (hit) return { group: hit };
  const { steps, error } = sgParsePath(text);
  return steps ? { create: steps.join('/') } : { error: `Group: ${error}` };
}

// Before the placeholder's first merge, so that merge reveals the group and not the project.
function joinNewSessionGroup(id) {
  const target = newSessionGroupTarget();
  const group = target?.group || (target?.create ? sgEnsurePath(target.create) : null);
  if (group) sgAssign(group.id, 'session', id, { project: newSpecs.get(id).cwd });
}

function renderGroupList() {
  const input = document.getElementById('ns-group');
  const list = document.getElementById('ns-group-list');
  const picked = ns.groupId ? sgGroupById(ns.groupId) : null;
  const text = picked && sgSameName(sgPathOf(picked), input.value) ? '' : input.value;
  ns.groupRows = sgPickerRows(text);
  if (!ns.groupRows.length) return closeGroupList();
  ns.groupIdx = text
    ? Math.min(ns.groupIdx, ns.groupRows.length - 1)
    : ns.groupRows.findIndex((r) => r.id === picked?.id);
  list.innerHTML = sgPickerRowsHtml(ns.groupRows, ns.groupIdx);
  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  renderGroupHint();
}

// The field's text names a group to make only while no listed match is highlighted.
function renderGroupHint(target = newSessionGroupTarget()) {
  const hint = document.getElementById('ns-group-hint');
  const path = target?.create;
  const match = groupListOpen() && ns.groupRows[ns.groupIdx];
  const steps = path ? path.split('/') : [];
  const made = steps.filter((_, i) => !sgFindPath(steps.slice(0, i + 1).join('/'))).map((step) => `“${step}”`);
  const leaf = steps.pop();
  hint.hidden = !path;
  hint.textContent = !path
    ? ''
    : match && !match.create
      ? `Enter picks “${match.path}”. No group has the path “${path}” yet.`
      : made.length > 1
        ? `Makes the groups ${made.join(' and ')} when the session starts`
        : `Makes the group “${leaf}” ${steps.length ? `in “${steps.join('/')}”` : 'at the top level'} when the session starts`;
}

function closeGroupList() {
  document.getElementById('ns-group-list').hidden = true;
  document.getElementById('ns-group').setAttribute('aria-expanded', 'false');
  ns.groupIdx = -1;
  renderGroupHint();
}

function groupListOpen() {
  return !document.getElementById('ns-group-list').hidden;
}

function moveGroupHighlight(step) {
  const n = ns.groupRows.length;
  if (!n) return;
  ns.groupIdx = (ns.groupIdx + step + n) % n;
  sgHighlightRow(document.getElementById('ns-group-list'), ns.groupIdx);
  renderGroupHint();
}

function pickGroupOption(i) {
  const row = ns.groupRows[i];
  if (!row) return;
  ns.groupId = row.id ?? null;
  document.getElementById('ns-group').value = row.create ?? row.path;
  closeGroupList();
  renderNewSessionForm();
}

function openNewSession(folder, resume = false, groupId = null) {
  if (!terminalAvailable() || document.getElementById('new-session-modal').classList.contains('visible')) return;
  if (terminalPaneFocused()) leaveTerminalPane();
  ns.resume = resume;
  setNewSessionGroup(resume ? null : groupId);
  ns.extraArgs = [];
  document.querySelector('.new-session-modal').classList.toggle('ns-resume', resume);
  document.getElementById('ns-title').textContent = resume ? 'Resume session' : 'New session';
  for (const id of ['ns-name', 'ns-wt-name', 'ns-prompt']) document.getElementById(id).value = '';
  document.getElementById('ns-wt').checked = false;
  document.getElementById('ns-model').value = '';
  document.getElementById('ns-effort').value = '';
  clearNewSessionImages();
  document.getElementById('ns-stay').checked = store.getItem(NEW_SESSION_STAY_KEY) === 'true';
  document.getElementById('ns-edit').checked = store.getItem(NEW_SESSION_EDIT_KEY) === 'true';
  setNewSessionError('');
  const session = viewMode === 'session' ? sessions.find((s) => s.id === currentSessionId) : null;
  const current = session?.worktree?.repo || session?.project;
  setNewSessionFolder(folder || current || '');
  document.getElementById('new-session-modal').classList.add('visible');
  const input = document.getElementById('ns-folder');
  input.focus();
  input.select();
  return loadProjects().then((list) => {
    const projects = list.filter((p) => !p.temp).sort((a, b) => (b.modifiedAt || '').localeCompare(a.modifiedAt || ''));
    ns.projects = projects.map((p) => p.path);
    ns.hidden = hiddenFolders(projects);
    if (!ns.known) setNewSessionFolder(input.value, true);
    if (folderListOpen()) renderFolderList();
  });
}

function closeNewSession() {
  hideModalOverlay('new-session-modal');
  setNewSessionVoice(false);
  closeFolderList();
  closeImagePreview();
  clearNewSessionImages();
  cancelDictationIn(document.getElementById('new-session-modal'));
}

function addNewSessionImages(files) {
  for (const file of files) {
    if (!NS_IMAGE_TYPES.includes(file.type)) {
      setNewSessionError(`${file.name || 'File'}: use a PNG, JPEG, GIF or WebP image.`);
      continue;
    }
    if (file.size > NS_IMAGE_MAX_BYTES) {
      setNewSessionError(`${file.name || 'Image'}: larger than ${NS_IMAGE_MAX_BYTES / 1024 / 1024} MB.`);
      continue;
    }
    ns.images.push({ file, url: URL.createObjectURL(file) });
  }
  renderNewSessionImages();
}

function removeNewSessionImage(i) {
  const [img] = ns.images.splice(i, 1);
  if (img) URL.revokeObjectURL(img.url);
  renderNewSessionImages();
}

function clearNewSessionImages() {
  for (const img of ns.images) URL.revokeObjectURL(img.url);
  ns.images = [];
  renderNewSessionImages();
}

function renderNewSessionImages() {
  const strip = document.getElementById('ns-images');
  strip.hidden = !ns.images.length;
  strip.innerHTML = ns.images
    .map(
      (img, i) =>
        `<button type="button" class="ns-thumb" data-preview="${i}" title="${escapeHtml(img.file.name || 'Pasted image')}"><img src="${escapeHtml(img.url)}" alt=""><span class="ns-thumb-remove" data-remove="${i}" title="Remove" aria-label="Remove image">×</span></button>`,
    )
    .join('');
}

function openImagePreview(i) {
  const img = ns.images[i];
  if (!img) return;
  const box = document.getElementById('ns-lightbox');
  box.querySelector('img').src = img.url;
  box.hidden = false;
}

function closeImagePreview() {
  const box = document.getElementById('ns-lightbox');
  if (box.hidden) return false;
  box.hidden = true;
  box.querySelector('img').removeAttribute('src');
  return true;
}

async function uploadNewSessionImage(sessionId, file) {
  const r = await newSessionPost(`/api/terminal/attachments/${encodeURIComponent(sessionId)}`, file, 'Upload failed');
  if (r.error) throw new Error(r.error);
  return r.path;
}

async function withImagePaths(id, prompt) {
  const paths = await Promise.all(ns.images.map((img) => uploadNewSessionImage(id, img.file)));
  const list = `Attached images:\n${paths.map((p) => `- ${p}`).join('\n')}`;
  return prompt ? `${prompt}\n\n${list}` : list;
}

function knownFolders() {
  return [...new Set([...ns.picked, ...ns.projects])];
}

// A removed folder comes back once a session runs in it after the removal.
// Drops those from the stored map, so it does not grow.
function hiddenFolders(projects) {
  const map = store.readJson(NEW_SESSION_HIDDEN_KEY, {});
  const modified = new Map(projects.map((p) => [p.path, p.modifiedAt || '']));
  const kept = Object.fromEntries(
    Object.entries(map).filter(([path, at]) => modified.has(path) && modified.get(path) <= at),
  );
  if (Object.keys(kept).length !== Object.keys(map).length) store.writeJson(NEW_SESSION_HIDDEN_KEY, kept);
  return kept;
}

function setFolderHidden(path, hidden) {
  if (hidden) ns.hidden[path] = new Date().toISOString();
  else delete ns.hidden[path];
  store.writeJson(NEW_SESSION_HIDDEN_KEY, ns.hidden);
}

function suggestedFolders() {
  return knownFolders().filter((p) => !Object.hasOwn(ns.hidden, p));
}

function hideFolderOption(i) {
  const path = ns.matches[i];
  if (!path) return;
  setFolderHidden(path, true);
  ns.picked = ns.picked.filter((p) => p !== path);
  renderFolderList();
}

// The field holds free text. A known project, a folder the dialog returned, or a typed absolute
// or ~ path counts as chosen; the server expands ~ and refuses a folder that does not exist.
// The sidebar's projects count too, so a prefilled folder is usable before /api/projects answers.
function setNewSessionFolder(value, keepList) {
  const input = document.getElementById('ns-folder');
  input.value = value;
  ns.known = !!value && (knownFolders().includes(value) || sessions.some((s) => !s.placeholder && s.project === value));
  ns.folder = ns.known ? value : TYPED_FOLDER_RE.test(value.trim()) ? value.trim() : '';
  if (!keepList) closeFolderList();
  renderNewSessionForm();
}

function folderRank(path, q) {
  const name = pathBasename(path).toLowerCase();
  if (name === q) return 0;
  if (name.startsWith(q)) return 1;
  if (name.includes(q)) return 2;
  return path.toLowerCase().includes(q) ? 3 : 4;
}

function rankFolders(paths, query) {
  const q = query.toLowerCase();
  return paths
    .filter((p) => fuzzyMatch(p, query))
    .map((p) => ({ p, r: folderRank(p, q) }))
    .sort((a, b) => a.r - b.r)
    .map((x) => x.p);
}

function renderFolderList() {
  const input = document.getElementById('ns-folder');
  const list = document.getElementById('ns-folder-list');
  const query = input.value.trim();
  const all = suggestedFolders();
  ns.matches = (query && !ns.known ? rankFolders(all, query) : all).slice(0, NS_MAX_MATCHES);
  if (!ns.matches.length) return closeFolderList();
  if (ns.idx >= ns.matches.length) ns.idx = ns.matches.length - 1;
  list.innerHTML = ns.matches
    .map(
      (p, i) =>
        `<div class="ns-option${i === ns.idx ? ' active' : ''}" role="option" data-idx="${i}" aria-selected="${i === ns.idx}" title="${escapeHtml(p)}"><span class="ns-option-name">${escapeHtml(pathBasename(p))}</span><span class="ns-option-path">${escapeHtml(p)}</span><button type="button" class="ns-option-remove" data-hide="${i}" tabindex="-1" title="Remove from suggestions (Shift+Delete)" aria-label="Remove from suggestions">×</button></div>`,
    )
    .join('');
  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
}

function moveFolderHighlight(step) {
  const n = ns.matches.length;
  if (!n) return;
  ns.idx = (ns.idx + step + n) % n;
  for (const row of document.querySelectorAll('#ns-folder-list .ns-option')) {
    const on = Number(row.dataset.idx) === ns.idx;
    row.classList.toggle('active', on);
    row.setAttribute('aria-selected', on);
  }
}

function closeFolderList() {
  document.getElementById('ns-folder-list').hidden = true;
  document.getElementById('ns-folder').setAttribute('aria-expanded', 'false');
  ns.idx = -1;
}

function folderListOpen() {
  return !document.getElementById('ns-folder-list').hidden;
}

function newSessionValues() {
  const wtOn = document.getElementById('ns-wt').checked;
  const wtName = document.getElementById('ns-wt-name').value.trim();
  const edit = !ns.resume && document.getElementById('ns-edit').checked;
  return {
    cwd: ns.folder,
    name: document.getElementById('ns-name').value.trim() || null,
    worktree: wtOn ? wtName || true : false,
    model: document.getElementById('ns-model').value || null,
    effort: document.getElementById('ns-effort').value || null,
    prompt: document.getElementById('ns-prompt').value.trim() || null,
    edit,
    stay: !ns.resume && !edit && document.getElementById('ns-stay').checked,
    extraArgs: ns.resume ? [] : ns.extraArgs,
  };
}

function newSessionProblem(v) {
  if (v.name && !NEW_NAME_RE.test(v.name))
    return 'Name: use letters, digits, spaces and . _ -, starting with a letter or digit.';
  if (typeof v.worktree === 'string' && !NEW_WORKTREE_RE.test(v.worktree))
    return 'Worktree name: use letters, digits and . _ -, starting with a letter or digit.';
  return '';
}

function setNewSessionError(text) {
  setFormError('ns-error', text);
}

function setFormError(id, text) {
  const el = document.getElementById(id);
  el.textContent = text;
  el.hidden = !text;
}

function renderNewSessionForm() {
  const v = newSessionValues();
  const wtOn = v.worktree !== false;
  const wtInput = document.getElementById('ns-wt-name');
  wtInput.disabled = !wtOn;
  const hint = document.getElementById('ns-wt-hint');
  hint.hidden = !wtOn;
  hint.textContent = `.claude/worktrees/${typeof v.worktree === 'string' ? v.worktree : '<name chosen by Claude>'}`;
  document.getElementById('ns-stay').disabled = v.edit;
  document.getElementById('ns-args-row').hidden = !v.extraArgs.length;
  document.getElementById('ns-args').textContent = v.extraArgs.join(' ');
  const group = newSessionGroupTarget();
  renderGroupHint(group);
  const problem = newSessionProblem(v) || group?.error || '';
  setNewSessionError(problem);
  const start = document.getElementById('ns-start');
  start.disabled = !v.cwd || !!problem || ns.busy;
  const verb = ns.resume ? 'Resume' : v.edit ? 'Open' : 'Start';
  start.textContent = v.cwd ? `${verb} in ${pathBasename(v.cwd)}` : verb;
}

// Resolves to the response body, or to { error } with the message for the dialog, and the list `errors` if the board sent one.
async function newSessionPost(url, body, failure) {
  try {
    const res = await terminalFetch(url, 'POST', body);
    const out = await res.json().catch(() => ({}));
    if (res.ok) return out;
    return {
      error: res.status === 401 ? STALE_TOKEN_MSG : out.error || `${failure} (${res.status})`,
      ...(out.errors && { errors: out.errors }),
    };
  } catch (e) {
    return { error: e instanceof TypeError ? 'The board did not answer' : e.message };
  }
}

function setNewSessionBusy(on) {
  ns.busy = on;
  renderNewSessionForm();
}

// biome-ignore lint/correctness/noUnusedVariables: used in HTML
async function browseNewSessionFolder() {
  if (ns.busy) return;
  closeFolderList();
  const btn = document.getElementById('ns-browse');
  btn.textContent = 'Opening…';
  setNewSessionBusy(true);
  const start = ns.folder || ns.picked[0] || ns.projects[0];
  const r = await newSessionPost('/api/terminal/pick-folder', start ? { start } : null, 'Folder dialog failed');
  if (r.path) {
    ns.picked = [r.path, ...ns.picked.filter((p) => p !== r.path)];
    setFolderHidden(r.path, false);
    setNewSessionFolder(r.path);
  }
  btn.textContent = 'Browse…';
  setNewSessionBusy(false);
  if (r.error) setNewSessionError(r.error);
  document.getElementById(ns.folder ? fieldAfterFolder() : 'ns-folder').focus();
}

function fieldAfterFolder() {
  return ns.resume ? 'ns-start' : 'ns-name';
}

async function startNewSession() {
  const v = newSessionValues();
  if (!v.cwd || newSessionProblem(v) || newSessionGroupTarget()?.error || ns.busy) return;
  if (!ns.known) {
    setNewSessionBusy(true);
    const r = await newSessionPost('/api/terminal/folder', { path: v.cwd }, 'Folder check failed');
    setNewSessionBusy(false);
    if (r.error) return setNewSessionError(r.error);
    v.cwd = r.path;
  }
  const id = crypto.randomUUID();
  if (!ns.resume && ns.images.length) {
    setNewSessionBusy(true);
    const prompt = await withImagePaths(id, v.prompt).catch((e) => e);
    setNewSessionBusy(false);
    if (prompt instanceof Error) return setNewSessionError(prompt.message);
    v.prompt = prompt;
  }
  newSpecs.set(id, { ...(ns.resume ? { cwd: v.cwd } : v), mode: ns.resume ? 'pick' : 'new', startedAt: Date.now() });
  setTerminalMode(id, true);
  joinNewSessionGroup(id);
  if (v.stay) return startNewSessionInBackground(id, v);
  closeNewSession();
  openPlaceholder(id);
}

function openPlaceholder(id) {
  sessions = mergePlaceholders(sessions.filter((s) => !s.placeholder));
  fetchTasks(id).then(() => sessionsList.querySelector('.session-item.active')?.scrollIntoView({ block: 'nearest' }));
}

function forkableSession(id) {
  return terminalAvailable() ? sessions.find((s) => s.id === id && !s.placeholder) : undefined;
}

// The fork gets its own id up front, so it runs as a new session and needs no rekey.
function forkSession(parentId, name) {
  const parent = forkableSession(parentId);
  if (!parent) return;
  const id = crypto.randomUUID();
  newSpecs.set(id, {
    cwd: parent.project,
    forkOf: parentId,
    mode: 'new',
    startedAt: Date.now(),
    name,
  });
  setTerminalMode(id, true);
  openPlaceholder(id);
}

async function forkSessionWithName(parentId, { returnFocus } = {}) {
  const name = await nameModal({
    title: 'Fork session',
    message: `${forkLabel(parentId)}: give the new session a name.`,
    okLabel: 'Fork',
    validate: (v) => (v ? newSessionProblem({ name: v }) : 'Enter a name.'),
    returnFocus,
  });
  if (name) forkSession(parentId, name);
}

async function startNewSessionInBackground(id, v) {
  refreshPlaceholders();
  setNewSessionBusy(true);
  const r = await newSessionPost('/api/terminal/start', { id, ...v, claudeArgs: v.extraArgs }, 'Start failed');
  setNewSessionBusy(false);
  if (r.error) {
    dropPlaceholder(id);
    return setNewSessionError(r.error);
  }
  // A server started before the page's code changed ignores the id and picks its own.
  if (r.session !== id) {
    const spec = newSpecs.get(id);
    forgetPlaceholder(id);
    newSpecs.set(r.session, spec);
    setTerminalMode(r.session, true);
    joinNewSessionGroup(r.session);
    refreshPlaceholders();
  }
  closeNewSession();
}

const SpeechRecognitionApi = window.SpeechRecognition || window.webkitSpeechRecognition;
// One dictation at a time: { btn, rec } in the browser, { btn, insert } under the hub.
let dictation = null;
const HUB_DICTATE = 'voice.dictate';
const MIC_HTML = `<button type="button" class="mic-btn" title="Dictate" aria-label="Dictate" aria-pressed="false"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5"/></svg></button>`;

// Puts a mic after a textarea that sits in a `.mic-field`. No browser speech input, no mic.
function addMic(field, onError = (msg) => showToast(msg, 'error')) {
  if (!SpeechRecognitionApi) return;
  field.insertAdjacentHTML('afterend', MIC_HTML);
  const btn = field.nextElementSibling;
  // mousedown would blur the textarea and lose the caret the dictation inserts at.
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleDictation(field, btn, onError);
  });
}

// Replaces the selection the field had when dictation began, so interim results rewrite
// themselves in place instead of piling up. Fires `input`, as typing would.
function fieldInserter(field) {
  const before = field.value.slice(0, field.selectionStart);
  const after = field.value.slice(field.selectionEnd);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  return (text) => {
    field.value = before + lead + text + after;
    const caret = before.length + lead.length + text.length;
    field.setSelectionRange(caret, caret);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
}

function toggleDictation(field, btn, onError) {
  if (dictation?.btn !== btn) cancelDictation();
  if (hub.can(HUB_DICTATE)) return toggleHubDictation(field, btn, onError);
  if (dictation) return dictation.rec.stop();
  const insert = fieldInserter(field);
  const rec = new SpeechRecognitionApi();
  rec.lang = navigator.language;
  rec.interimResults = true;
  rec.onresult = (e) => insert(Array.from(e.results, (r) => r[0].transcript).join(''));
  rec.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed')
      onError('Microphone access is blocked for this page.');
    else if (e.error !== 'no-speech' && e.error !== 'aborted') onError(`Dictation failed: ${e.error}`);
  };
  rec.onend = () => {
    btn.setAttribute('aria-pressed', 'false');
    if (dictation?.rec === rec) dictation = null;
  };
  dictation = { btn, rec };
  btn.setAttribute('aria-pressed', 'true');
  field.focus();
  rec.start();
}

// Under a hub with voice on, the mic uses the hub's speech provider: the text arrives once, on the second click.
async function toggleHubDictation(field, btn, onError) {
  const running = dictation?.insert;
  const insert = running ?? fieldInserter(field);
  dictation = running ? null : { btn, insert };
  btn.setAttribute('aria-pressed', String(!running));
  field.focus();
  const r = await hub.invoke(HUB_DICTATE, { op: running ? 'stop' : 'start' });
  if (!r.ok) {
    if (dictation?.insert === insert) dictation = null;
    btn.setAttribute('aria-pressed', 'false');
    return onError(`Dictation failed: ${r.reason}`);
  }
  if (running && r.text && field.isConnected) insert(r.text);
}

// Drops the running dictation without inserting text.
function cancelDictation() {
  if (!dictation) return;
  const { btn, rec } = dictation;
  dictation = null;
  btn.setAttribute('aria-pressed', 'false');
  if (rec) rec.abort();
  else hub.invoke(HUB_DICTATE, { op: 'cancel' });
}

// For a field about to close or render again.
function cancelDictationIn(root) {
  if (dictation && root.contains(dictation.btn)) cancelDictation();
}

function pickFolderOption(i) {
  const path = ns.matches[i];
  if (!path) return;
  setNewSessionFolder(path);
  document.getElementById(fieldAfterFolder()).focus();
}

function initNewSession() {
  const modal = document.getElementById('new-session-modal');
  const input = document.getElementById('ns-folder');
  const list = document.getElementById('ns-folder-list');
  input.addEventListener('input', () => {
    setNewSessionFolder(input.value, true);
    if (ns.known) return closeFolderList();
    ns.idx = ns.folder ? -1 : 0;
    renderFolderList();
  });
  input.addEventListener('focus', () => {
    if (!ns.known) renderFolderList();
  });
  input.addEventListener('click', () => {
    if (!folderListOpen()) renderFolderList();
  });
  input.addEventListener('blur', () =>
    setTimeout(() => {
      if (!list.contains(document.activeElement)) closeFolderList();
    }, 0),
  );
  // mousedown, not click: the input's blur would close the list before a click lands.
  list.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const hide = e.target.closest('[data-hide]');
    if (hide) return hideFolderOption(Number(hide.dataset.hide));
    const row = e.target.closest('.ns-option');
    if (row) pickFolderOption(Number(row.dataset.idx));
  });
  const groupInput = document.getElementById('ns-group');
  groupInput.addEventListener('input', () => {
    ns.groupIdx = 0;
    renderGroupList();
    renderNewSessionForm();
  });
  groupInput.addEventListener('click', () => {
    if (!groupListOpen()) renderGroupList();
  });
  groupInput.addEventListener('blur', closeGroupList);
  sgBindRowList(document.getElementById('ns-group-list'), (i) => moveGroupHighlight(i - ns.groupIdx), pickGroupOption);
  document.getElementById('ns-wt').addEventListener('change', (e) => {
    renderNewSessionForm();
    if (e.target.checked) document.getElementById('ns-wt-name').focus();
  });
  document
    .getElementById('ns-stay')
    .addEventListener('change', (e) => store.setItem(NEW_SESSION_STAY_KEY, String(e.target.checked)));
  document.getElementById('ns-edit').addEventListener('change', (e) => {
    store.setItem(NEW_SESSION_EDIT_KEY, String(e.target.checked));
    renderNewSessionForm();
  });
  for (const id of ['ns-name', 'ns-wt-name', 'ns-prompt', 'ns-model', 'ns-effort']) {
    document.getElementById(id).addEventListener('input', renderNewSessionForm);
  }
  const prompt = document.getElementById('ns-prompt');
  addMic(prompt, setNewSessionError);
  const promptField = prompt.closest('.ns-prompt-field');
  prompt.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    addNewSessionImages(files);
  });
  promptField.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
  });
  promptField.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    addNewSessionImages(e.dataTransfer.files);
  });
  document.getElementById('ns-images').addEventListener('click', (e) => {
    const remove = e.target.closest('[data-remove]');
    if (remove) return removeNewSessionImage(Number(remove.dataset.remove));
    const thumb = e.target.closest('[data-preview]');
    if (thumb) openImagePreview(Number(thumb.dataset.preview));
  });
  document.getElementById('ns-lightbox').addEventListener('click', closeImagePreview);
  // Bound on the dialog: the global handler returns early on INPUT and TEXTAREA targets.
  modal.addEventListener('keydown', (e) => {
    const inFolder = e.target === input;
    const inGroup = e.target === groupInput;
    if (e.key === 'Escape') {
      if (closeImagePreview()) prompt.focus();
      else if (folderListOpen()) closeFolderList();
      else if (groupListOpen()) closeGroupList();
      else closeNewSession();
    } else if (inGroup && matchKey(e, 'ArrowDown')) {
      if (!groupListOpen()) renderGroupList();
      else moveGroupHighlight(1);
    } else if (inGroup && matchKey(e, 'ArrowUp') && groupListOpen()) {
      moveGroupHighlight(-1);
    } else if (inGroup && e.key === 'Enter' && groupListOpen() && ns.groupIdx >= 0) {
      pickGroupOption(ns.groupIdx);
    } else if (inFolder && matchKey(e, 'ArrowDown')) {
      if (!folderListOpen()) renderFolderList();
      else moveFolderHighlight(1);
    } else if (inFolder && matchKey(e, 'ArrowUp') && folderListOpen()) {
      moveFolderHighlight(-1);
    } else if (inFolder && e.key === 'Delete' && e.shiftKey && folderListOpen() && ns.idx >= 0) {
      hideFolderOption(ns.idx);
    } else if (inFolder && e.key === 'Enter' && folderListOpen() && ns.idx >= 0 && ns.matches[ns.idx] !== ns.folder) {
      pickFolderOption(ns.idx);
    } else if (e.target === prompt && e.key === 'Backspace' && !prompt.value && ns.images.length) {
      removeNewSessionImage(ns.images.length - 1);
    } else if (e.key === 'Enter' && (e.target.tagName !== 'TEXTAREA' || e.ctrlKey || e.metaKey)) {
      if (e.target.tagName === 'BUTTON') return;
      startNewSession();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });
}

initNewSession();
//#endregion

//#region PWA
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js');
}

//#endregion

//#region INIT
loadTheme();
if (store.getItem(sectionCollapsedKey('sessions-filters')) === 'true') {
  document.getElementById('sessions-filters').classList.add('collapsed');
  document.getElementById('sessions-chevron').classList.add('rotated');
}

// Capture phase: a message preview opens its detail on any click, so a fold stops the click first.
function onCallstackFold(e) {
  if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
  const fold = e.target.closest?.('code.ct .ct-has');
  if (!fold) return;
  // A drag that selects text ends in a click, and a review comment needs the selection.
  if (e.type === 'click' && (e.target.closest('.ct-loc') || !window.getSelection().isCollapsed)) return;
  e.preventDefault();
  e.stopPropagation();
  treeHighlight.toggleFold(fold);
}
document.addEventListener('click', onCallstackFold, true);
document.addEventListener('keydown', onCallstackFold, true);

// A path:line note opens its file at that line: as a pane of the session, or in the preview with
// Shift, from a modal, or with no session.
function onCallstackLoc(e) {
  const el = e.target.closest?.('code.ct .ct-loc');
  const loc = el && treeHighlight.parseLoc(el.textContent);
  // Shift+click extends the selection to the link, so a selection there is the click's own.
  if (!loc || (!e.shiftKey && !window.getSelection().isCollapsed)) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.shiftKey) window.getSelection().collapseToEnd();
  const onCard = !!el.closest('#show-card');
  const sid = onCard ? showState.sessionId : currentSessionId;
  const base = (onCard && showState.posts[showState.idx]?.base) || (sid && getSessionBaseDir(sid)) || undefined;
  if (e.shiftKey || !sid || el.closest('.modal-overlay')) openPreviewAtLine(loc, base);
  else openPaneAtLine(sid, loc, base);
}
document.addEventListener('click', onCallstackLoc, true);

// Capture phase for the same reason as onCallstackFold.
function onMdQuoteCopy(e) {
  const btn = e.target.closest?.('.md-quote-copy');
  if (!btn) return;
  e.stopPropagation();
  copyWithFeedback(btn.dataset.copy, btn);
}
document.addEventListener('click', onMdQuoteCopy, true);

document.addEventListener('DOMContentLoaded', () => {
  if (typeof marked !== 'undefined') {
    const renderer = new marked.Renderer();
    renderer.blockquote = function (token) {
      const copy = `<button type="button" class="md-quote-copy" data-copy="${escapeHtml(token.text.trim())}" title="Copy quote" aria-label="Copy quote">${ICON_COPY}</button>`;
      return `<blockquote class="md-quote">${copy}\n${this.parser.parse(token.tokens)}</blockquote>\n`;
    };
    renderer.checkbox = ({ checked }) => `<input data-task${checked ? ' checked' : ''} disabled type="checkbox">`;
    if (typeof hljs !== 'undefined') {
      renderer.code = ({ text, lang }) => {
        if (lang === 'mermaid') {
          return `<pre class="mermaid">${escapeHtml(text)}</pre>`;
        }
        if (treeHighlight.wantsTree(lang, text)) {
          return treeHighlight.renderTree(text);
        }
        let highlighted;
        if (lang && hljs.getLanguage(lang)) {
          highlighted = hljs.highlight(text, { language: lang }).value;
        } else {
          highlighted = hljs.highlightAuto(text).value;
        }
        return `<pre><code class="hljs language-${escapeHtml(lang || '')}">${highlighted}</code></pre>`;
      };
    }
    marked.use({ renderer });
  }

  let mermaidPending = false;
  const mo = new MutationObserver(() => {
    if (mermaidPending) return;
    mermaidPending = true;
    queueMicrotask(() => {
      mermaidPending = false;
      initMermaidBlocks();
    });
  });
  mo.observe(document.body, { childList: true, subtree: true });
});

loadSidebarState();
for (const p of readStoredList(COLLAPSED_GROUPS_KEY)) collapsedProjectGroups.add(p);
setZenScope(zenGroup, zenProject);
syncSessionGroups();
initSessionGroupsDnd();
initSessionPicker();
initProjectPicker();
initInbox();
initShowCard();
initDockRail();
initAsk();
for (const k of readStoredList(ACTIVITY_FILTER_KEY)) activityFilter.add(k);
initSidebarResize();
initSidebarPeek();
applyModalZoom();
applyShowZoom();
loadModalFullscreen();
initModalResize();
initAgentViewsZoom();
loadPanelWidths();
initPanelResize('detail-panel', 'detail-panel-resize', '--detail-panel-width');
initDetailLayout();
initPanelResize('message-panel', 'message-panel-resize', '--message-panel-width');
initMessagePanelFull();

const msgContentEl = document.getElementById('message-panel-content');
const jumpLatestBtn = document.createElement('button');
jumpLatestBtn.id = 'msg-jump-latest';
jumpLatestBtn.className = 'msg-jump-latest';
jumpLatestBtn.style.display = 'none';
jumpLatestBtn.textContent = '\u2193 Latest';
jumpLatestBtn.onclick = function () {
  msgContentEl.scrollTop = msgContentEl.scrollHeight;
  msgUserScrolledUp = false;
  this.style.display = 'none';
};
msgContentEl.parentElement.appendChild(jumpLatestBtn);

let msgScrollThrottled = false;
msgContentEl.addEventListener('scroll', () => {
  if (msgScrollThrottled) return;
  msgScrollThrottled = true;
  requestAnimationFrame(() => {
    msgScrollThrottled = false;
    const el = msgContentEl;
    if (el.scrollTop === 0 && msgHasMore && !msgLoadingMore) {
      loadOlderMessages();
    }
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 50;
    msgUserScrolledUp = !nearBottom;
    jumpLatestBtn.style.display = msgUserScrolledUp ? '' : 'none';
  });
});
// Load older messages on wheel-up when content doesn't overflow
msgContentEl.addEventListener('wheel', function (e) {
  if (e.deltaY < 0 && this.scrollTop === 0 && msgHasMore && !msgLoadingMore) {
    loadOlderMessages();
  }
});

const footerState = { version: null, plugin: null, limitsKey: null, timer: null, resetTimer: null };
function formatResetIn(epochSec) {
  if (!epochSec) return null;
  const ms = epochSec * 1000 - Date.now();
  if (ms <= 0) return 'now';
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  if (h < 24) return rm ? `${h}h ${rm}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  return rh ? `${d}d ${rh}h` : `${d}d`;
}
function makeLimitCell(label, bucket) {
  const pct = bucket?.used_percentage;
  const cell = document.createElement('span');
  cell.className = 'footer-limit-cell';
  const reset = formatResetIn(bucket?.resets_at);
  if (reset) cell.title = `${label}: resets in ${reset}`;
  cell.append(document.createTextNode(`${label} `));
  const strong = document.createElement('strong');
  strong.textContent = pct == null ? '-%' : `${Math.ceil(pct)}%`;
  cell.appendChild(strong);
  if (reset) {
    const r = document.createElement('span');
    r.className = 'footer-limit-reset';
    r.textContent = ` (${reset})`;
    cell.appendChild(r);
  }
  return cell;
}
function makeLimitSpan(rl) {
  const span = document.createElement('span');
  span.className = 'footer-limits';
  span.title = 'Plan usage: 5-hour and 7-day limits, used % (time until reset)';
  span.append(
    'Usage ',
    makeLimitCell('5h', rl?.five_hour),
    document.createTextNode(' · '),
    makeLimitCell('7d', rl?.seven_day),
  );
  return span;
}
function renderSidebarFooter(rateLimits) {
  const el = document.getElementById('sidebar-footer');
  if (!el) return;
  footerState.rl = rateLimits;
  const fh = rateLimits?.five_hour?.used_percentage ?? null;
  const sd = rateLimits?.seven_day?.used_percentage ?? null;
  const children = [];
  if (footerState.version) {
    const v = document.createElement('span');
    v.className = 'footer-version';
    if (kanbotAvailable()) v.append(kanbotButton());
    v.append(`v${footerState.version}`);
    const warn = pluginWarning(footerState.plugin);
    if (warn) v.append(warn);
    children.push(v);
  }
  if (fh != null || sd != null) children.push(makeLimitSpan(rateLimits));
  el.replaceChildren(...children);
}
function pluginWarning(plugin) {
  const problem =
    plugin &&
    {
      missing: 'The claude-code-kanban plugin is not installed',
      disabled: `The claude-code-kanban plugin ${plugin.installed} is disabled`,
      mismatch: `Plugin ${plugin.installed} is installed, this board ships ${plugin.bundled}`,
    }[plugin.state];
  if (!problem) return null;
  let fix = 'Enable it with /plugin in Claude Code.';
  if (plugin.state !== 'disabled')
    fix = hub.can('hub.updates')
      ? 'Click to update the plugins.'
      : `Click to copy: ${plugin.installCommand}\nThen restart open sessions, they keep the old hooks.`;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'footer-plugin-warning';
  btn.dataset.state = plugin.state;
  const [icon, word] = { missing: ['upgrade', 'install'], disabled: ['alert', 'off'], mismatch: ['upgrade', 'update'] }[
    plugin.state
  ];
  btn.innerHTML = showIcon(icon) + word;
  btn.title = `${problem} (${plugin.configDir}).\n${fix}`;
  btn.setAttribute('aria-label', problem);
  if (plugin.state !== 'disabled') {
    btn.addEventListener('click', () =>
      hub.can('hub.updates') ? hub.invoke('hub.updates') : copyText(plugin.installCommand, 'install command'),
    );
  }
  return btn;
}

function refreshRateLimits() {
  if (footerState.timer) return;
  footerState.timer = setTimeout(() => {
    footerState.timer = null;
    // The route answers null when no session has reported limits, so failure needs its own value.
    getJson('/api/rate-limits', false).then((rl) => {
      if (rl === false) return;
      scheduleRateLimitReset(rl);
      const fh = rl?.five_hour?.used_percentage ?? null;
      const sd = rl?.seven_day?.used_percentage ?? null;
      const key = `${fh}|${sd}`;
      if (key === footerState.limitsKey) return;
      footerState.limitsKey = key;
      renderSidebarFooter(rl);
    });
  }, 1500);
}

// No context-update comes when a window resets on an idle board, so refetch at the earliest reset.
function scheduleRateLimitReset(rl) {
  clearTimeout(footerState.resetTimer);
  footerState.resetTimer = null;
  const resets = Object.values(rl || {})
    .map((b) => b?.resets_at)
    .filter((s) => s > 0);
  if (!resets.length) return;
  const ms = Math.min(...resets) * 1000 - Date.now() + 1000;
  footerState.resetTimer = setTimeout(refreshRateLimits, Math.min(Math.max(ms, 0), 2 ** 31 - 1));
}
getJson('/api/version', {}).then((d) => {
  footerState.version = d.version;
  footerState.plugin = d.plugin ?? null;
  renderSidebarFooter(null);
  refreshRateLimits();
});

const urlState = getUrlState();
const lastView = loadLastView();
sessionFilter = urlState.filter || FILTER_DEFAULTS.session;
// The URL wins; the persisted view only fills in when it carries a project key, so 'all' (null)
// restores as 'all' and pre-existing blobs without the key still default to '__recent__'.
filterProject = urlState.project || (lastView && 'project' in lastView ? lastView.project : FILTER_DEFAULTS.project);
ownerFilter = urlState.owner || '';
searchQuery = urlState.search || '';

renderFilterState();
renderZenState();
syncSessionPins();
setupEventSource();

if (urlState.search) {
  document.getElementById('search-input').value = urlState.search;
  document.getElementById('search-clear-btn').classList.add('visible');
}

{
  const verbs = ['Clawding…', 'Shuffling cards…', 'Herding tasks…', 'Waking sessions…', 'Sorting the board…'];
  document.getElementById('boot-verb').textContent = pickRandom(verbs);
}

getJson('/api/config')
  .then((c) => {
    if (c) appConfig = c;
    pageZooms = new Map(Object.entries(appConfig.pageZoom ?? {}));
    // Before the first session opens, so a hidden bar never shows on load.
    setTopBarHidden(!!appConfig.topBar?.hidden);
    setTerminalTab(!!appConfig.terminalTab?.enabled);
    syncTerminalOptions();
    renderHomeKeys();
    if (appConfig.kanbot && footerState.version) renderSidebarFooter(footerState.rl);
  })
  .then(restorePendingSessions)
  .then(() => fetchSessions(true, urlState.session || (lastView?.view === 'session' ? lastView.session : null)))
  .then(async () => {
    requestIdleCallback(prewarmShellDrawer);
    const focusZoneBeforeReload = tabStore.getItem(FOCUS_ZONE_KEY);
    if (urlState.session) {
      restoreTerminalFocus(focusZoneBeforeReload, urlState.session);
      await fetchTasks(urlState.session);
    } else {
      const last = loadLastView();
      if (last?.view === 'session' && last.session && sessions.some((s) => s.id === last.session)) {
        restoreTerminalFocus(focusZoneBeforeReload, last.session);
        await fetchTasks(last.session);
      } else {
        showNoSession();
      }
    }
    if (focusZoneBeforeReload === 'sidebar') setFocusZone('sidebar');
    if (urlState.messages && currentSessionId) {
      toggleMessagePanel();
      // Re-render after panel layout settles so scroll dimensions are correct
      requestAnimationFrame(() => {
        if (currentMessages.length) renderMessages(currentMessages);
      });
    }
  })
  .finally(() => {
    document.body.classList.remove('booting');
    sessionsList.removeAttribute('aria-busy');
  });

window.addEventListener('popstate', () => {
  const s = getUrlState();
  sessionFilter = s.filter || FILTER_DEFAULTS.session;
  resetSessionPage();
  filterProject = s.project || FILTER_DEFAULTS.project;
  ownerFilter = s.owner || '';
  searchQuery = s.search || '';
  renderFilterState();
  // fetchSessions derives query params from the globals set above — refetch so
  // back/forward across a filter change doesn't render a stale server-filtered list.
  fetchSessions(false);
  if (s.session) fetchTasks(s.session);
  else showNoSession();
  if (s.messages !== messagePanelOpen) toggleMessagePanel();
});
//#endregion

// #region HUB_INTEGRATION
const costDetail = (session) => `?view=detail&session=${encodeURIComponent(session)}`;
const projectQuery = (project) => `?${new URLSearchParams({ project })}`;
const hub = ClaudeHub.connect({
  // A function, because the --*-url flags arrive with /api/config after connect.
  standalone: () => ({
    ...(appConfig.costUrl && {
      'session.cost': (p) => p.session && new URL(costDetail(p.session), appConfig.costUrl).href,
    }),
    ...(appConfig.marketplaceUrl && {
      'project.plugins': (p) => p.project && new URL(projectQuery(p.project), appConfig.marketplaceUrl).href,
    }),
    ...(appConfig.memoryUrl && {
      'project.memory': (p) => p.project && new URL(projectQuery(p.project), appConfig.memoryUrl).href,
    }),
  }),
});

// The terminal, the panes, the click listener here and the SDK's own all open a link through this.
const openOutside = hub.openExternal;
hub.openExternal = (url) => {
  const id = sessionLinkId(url);
  if (id) openSessionLink(id);
  else openOutside(url);
};

hub.onActive((active) => {
  onHubActive(active);
  pushTerminalClaims();
});
hub.onStatus(pushTerminalClaims);
// A hub before SDK 1.12 has no onKeys.
hub.onKeys?.(pushTerminalClaims);
hub.onSettings(applyHubSettings);
hub.handle('session.open', (p) => p.session && openSessionFromOutside(p.session, p.addon));
hub.handle('session.find', (p) => findSessionFromHub(p));
hub.handle('session.paste', (p) => pasteFromHub(p));
hub.handle('task.add', (p) => addTaskFromHub(p));
hub.handle('session.approve', () => answerWaitingFromHub('allow'));
hub.handle('session.deny', (p) => answerWaitingFromHub('deny', p.message));
hub.handle('session.next', () => nextNeedsYou());
hub.handle('inbox.open', () => {
  if (!isInboxOpen()) toggleInbox();
});
hub.handle('task.live', (p) => liveTaskFromHub(p));
// After pending session.live calls, so the hub's clear of words typed into the terminal lands there, not in the dialog.
hub.handle('session.new', (p) => {
  hubNewSession = liveChain.then(() => newSessionFromHub(p)).catch((e) => console.error('[hub] session.new', e));
});
hub.handle('session.live', (p) => {
  liveChain = liveChain.then(() => liveFromHub(p)).catch((e) => console.error('[hub] session.live', e));
});

// Action params are strings, so flags come as "true" and `args` as claude args split on spaces
// (the terminal refuses quotes in them anyway).
function hubNewSessionValues(p) {
  const onScreen = viewMode === 'session' ? sessions.find((s) => s.id === currentSessionId)?.project : null;
  const filtered = filterProject && filterProject !== '__recent__' ? filterProject : null;
  const wt = p.worktree?.trim();
  const edit = p.edit === 'true';
  return {
    cwd: p.cwd || onScreen || filtered || '',
    name: p.name?.trim() || null,
    worktree: wt === 'true' ? true : wt && wt !== 'false' ? wt : false,
    model: p.model || null,
    effort: p.effort || null,
    prompt: p.prompt?.trim() || null,
    edit,
    stay: !edit && p.stay === 'true',
    extraArgs: p.args?.trim() ? p.args.trim().split(/\s+/) : [],
  };
}

function newSessionFromHub(p) {
  if (!terminalAvailable()) return showToast('The embedded terminal is off', 'error');
  const v = hubNewSessionValues(p);
  const problem = newSessionProblem(v);
  if (problem) return showToast(problem, 'error');
  return newSessionDialogFromHub(v);
}

// The dialog with the hub's values filled in, a folder picked (else the most recent project) and Start focused,
// so the user sees what starts and one Enter starts it.
async function newSessionDialogFromHub(v) {
  const opened = openNewSession(v.cwd);
  if (!opened) return;
  const set = (id, value) => {
    document.getElementById(id).value = value ?? '';
  };
  set('ns-name', v.name);
  set('ns-prompt', v.prompt);
  set('ns-model', v.model);
  set('ns-effort', v.effort);
  set('ns-wt-name', typeof v.worktree === 'string' ? v.worktree : '');
  document.getElementById('ns-wt').checked = v.worktree !== false;
  if (v.edit) document.getElementById('ns-edit').checked = true;
  if (v.stay) document.getElementById('ns-stay').checked = true;
  ns.extraArgs = v.extraArgs;
  renderNewSessionForm();
  await opened;
  if (!ns.folder && ns.projects[0]) setNewSessionFolder(ns.projects[0]);
  if (ns.folder) document.getElementById('ns-start').focus();
}

// session.find from the hub: spoken words name a session in the list. Each session scores the share
// of the words found in its name, project and branch; a clear best opens at once, else a toast
// offers the closest.
const FIND_MIN_SCORE = 0.6;
const FIND_MIN_LEAD = 0.25;
const FIND_SKIP = new Set(['the', 'an', 'my', 'session', 'on', 'in', 'of', 'for', 'to', 'and', 'with', 'about']);
const findWords = (s) =>
  String(s ?? '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1 && !FIND_SKIP.has(w));
// Speech drops or adds endings ("test" for "tests"), so words of 4+ letters match on a shared start.
const wordFound = (w, words) =>
  words.some((x) => x === w || (Math.min(x.length, w.length) >= 4 && (x.startsWith(w) || w.startsWith(x))));

function rankSessions(name) {
  const said = findWords(name);
  if (!said.length) return [];
  return sessions
    .filter((s) => !s.placeholder)
    .map((s) => {
      const words = findWords(
        `${sessionDisplayName(s)} ${s.project ? pathBasename(s.project) : ''} ${s.gitBranch ?? ''}`,
      );
      return { s, score: said.filter((w) => wordFound(w, words)).length / said.length };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || Date.parse(b.s.modifiedAt) - Date.parse(a.s.modifiedAt));
}

function findSessionFromHub({ name }) {
  const ranked = rankSessions(name ?? '');
  const [best, next] = ranked;
  if (best && best.score >= FIND_MIN_SCORE && (!next || best.score - next.score >= FIND_MIN_LEAD)) {
    return revealSession(best.s.id);
  }
  if (isSessionPickerOpen()) closeSessionPicker({ refocus: false });
  openSessionPicker({ query: name?.trim() ?? '', ranked: ranked.length ? ranked.map((r) => r.s) : null });
}

function answerWaitingFromHub(behavior, message) {
  if (!isWaitingAnswerable()) return showToast('Nothing to answer on this session', 'info');
  if (currentWaiting.kind === 'question') {
    showWaitingDetail();
    return showToast('Pick the answer on the card', 'info');
  }
  if (behavior === 'deny') return denyWaiting(message);
  return respondWaiting({ behavior });
}

function needsYouQueue() {
  const live = sessions.filter((s) => (!s.placeholder || trustWaiting.has(s.id)) && !dismissedSessionIds.has(s.id));
  return [...live.filter(isWaitingSession), ...live.filter((s) => !isWaitingSession(s) && sessionBarClass(s))];
}

// Opening a session marks it read or answered, which drops it from the queue, so the next press
// goes on in the order the queue had when this one was opened, not back to the start.
let needsYouLast = { id: null, after: [] };

function nextNeedsYou() {
  const queue = needsYouQueue();
  const at = queue.findIndex((s) => s.id === currentSessionId);
  let i = (at + 1) % queue.length;
  if (at < 0 && needsYouLast.id === currentSessionId) {
    const ahead = needsYouLast.after.find((id) => queue.some((s) => s.id === id));
    if (ahead) i = queue.findIndex((s) => s.id === ahead);
  }
  const next = queue[i];
  if (!next || next.id === currentSessionId) return showToast('No other session needs you', 'info');
  const ids = queue.map((s) => s.id);
  needsYouLast = { id: next.id, after: [...ids.slice(i + 1), ...ids.slice(0, i)] };
  if (terminalPaneFocused() || isShowCardFocused()) termState.focusNext = true;
  return revealSession(next.id);
}

// voice.context tells the hub's voice help what fits now: the open session's ask as the title, and per
// action false to hide its row or a help text. The agent footer renders every second, so the ask is
// parsed once per marker.
let publishedVoiceContext = '';
let askTitle = { id: null, title: null };

function waitingTitle() {
  if (!isWaitingAnswerable() || currentWaiting.kind === 'question') return null;
  if (askTitle.id === currentWaiting.id) return askTitle.title;
  const tool = currentWaiting.toolName || 'unknown';
  const detail = deriveWaitingDetail(tool, parseWaitingInput());
  const title = isPlanAsk(currentWaiting.kind, tool)
    ? detail || getWaitingPill(currentWaiting.kind, tool)
    : `${tool} ${detail}`.trim();
  askTitle = { id: currentWaiting.id, title };
  return title;
}

function publishVoiceContext() {
  const title = waitingTitle();
  const answerable = !!title;
  const others = needsYouQueue().filter((s) => s.id !== currentSessionId).length;
  const payload = {
    title,
    rows: {
      'session.approve': answerable,
      'session.deny': answerable,
      'session.next': others > 0 && `${others} more ${others === 1 ? 'needs' : 'need'} you`,
    },
  };
  const json = JSON.stringify(payload);
  if (json === publishedVoiceContext) return;
  publishedVoiceContext = json;
  hub.publish('voice.context', payload);
}

// Voice while the New session dialog is open is dictation into its prompt; Enter on Start sends it.
function voiceIntoNewSession(text) {
  fieldInserter(document.getElementById('ns-prompt'))(text.trim());
  if (ns.folder) document.getElementById('ns-start').focus();
}

// The hub's voice control sends dictated text here; with no session named, it goes to the one on screen,
// else to the open session when its terminal runs behind the board or a pane.
const newSessionOpen = () => document.getElementById('new-session-modal').classList.contains('visible');
const hubTargetSession = (session) =>
  session ||
  (viewMode === 'session' &&
    (termState.shown ? termState.sessionId : runningTerminals.has(currentSessionId) && currentSessionId));
const noSessionToast = (text) =>
  showToast('No session on screen', 'info', { label: 'Copy', onClick: () => copyText(text, 'text') }, text);
function typedInBackgroundToast(id) {
  if (termState.shown && termState.sessionId === id) return;
  const s = sessions.find((x) => x.id === id);
  showToast(`Typed into ${s ? sessionDisplayName(s) : id.slice(0, 8)}`, 'success', {
    label: 'Show',
    onClick: () => showSessionTerminal(id),
  });
}

async function pasteFromHub({ session, text, submit }) {
  if (!text) return;
  if (!session && newSessionOpen()) return voiceIntoNewSession(text);
  const id = hubTargetSession(session);
  if (!id) return noSessionToast(text);
  const res = await terminalFetch(`/api/terminal/paste/${encodeURIComponent(id)}`, 'POST', {
    text,
    submit: submit === 'true',
  });
  if (res.ok) typedInBackgroundToast(id);
  else showToast((await res.json().catch(() => ({}))).error || `Paste failed (${res.status})`, 'error');
}

// session.live: one key hold sends the words so far many times, then once with final. Calls run in
// order, after a session.new sent just before them has opened its dialog.
let hubNewSession = Promise.resolve();
let liveChain = Promise.resolve();
let liveText = { insert: null, typed: '', at: 0 };
// A hold sends text about once a second, so a longer gap means the last hold ended without its
// final call (the hub page reloaded) and its typed words are not this hold's to erase.
const LIVE_GAP_MS = 10_000;

function setNewSessionVoice(on) {
  const modal = document.querySelector('.new-session-modal');
  setModalVoice(modal, [document.getElementById('ns-prompt')], on ? 'listening' : '', () => setNewSessionVoice(false));
}

// `cancel` comes with an empty final text, which removes what the hold typed; "close" also closes
// the New session dialog that the hold opened.
async function liveFromHub({ session, text, final, submit, cancel }) {
  await hubNewSession;
  const done = final === 'true';
  if (Date.now() - liveText.at > LIVE_GAP_MS) liveText = { insert: null, typed: '', at: 0 };
  liveText.at = Date.now();
  const hold = liveText;
  if (done) liveText = { insert: null, typed: '', at: 0 };
  if (!session && newSessionOpen()) {
    const prompt = document.getElementById('ns-prompt');
    hold.insert ??= fieldInserter(prompt);
    hold.insert(text.trim());
    prompt.scrollTop = prompt.scrollHeight;
    setNewSessionVoice(!done);
    if (cancel === 'close') closeNewSession();
    else if (done && !cancel && ns.folder) document.getElementById('ns-start').focus();
    return;
  }
  const id = hubTargetSession(session);
  if (!id) {
    if (done && text) noSessionToast(text);
    return;
  }
  const res = await terminalFetch(`/api/terminal/type/${encodeURIComponent(id)}`, 'POST', {
    from: hold.typed,
    text,
    submit: done && submit === 'true',
  });
  if (res.ok) {
    hold.typed = text;
    if (done && text) typedInBackgroundToast(id);
  } else if (done) showToast((await res.json().catch(() => ({}))).error || `Typing failed (${res.status})`, 'error');
}

// session.changed goes out once the switch settles, so arrowing through the list sends one event.
// voice.context shares the timer; each publisher skips a payload it already sent.
let publishTimer = 0;
let publishedSessionId;
let publishedSessionName;
let publishedSource = 'user';
let cliOpenedId = null;

function schedulePublish() {
  clearTimeout(publishTimer);
  publishTimer = setTimeout(() => {
    publishSession();
    publishVoiceContext();
    publishAttention();
  }, 150);
}

// attention.changed lists the sessions whose terminal reports blocked, for the hub's title,
// taskbar badge, toast and notification. Only the id, name and kind cross: the program's msg stays on
// the board. The hub takes the first payload as what already waited, so an empty one goes out too.
let publishedAttention = null;
const ATTENTION_MAX = 20;

function publishAttention() {
  if (!reportsLoaded) return;
  const blocked = [];
  for (const [id, r] of reportedStatus) {
    if (!reportedBlocked(id)) continue;
    const s = sessions.find((x) => x.id === id);
    blocked.push({ id, name: s ? sessionDisplayName(s) : id.slice(0, 8), kind: r.kind });
    if (blocked.length === ATTENTION_MAX) break;
  }
  const key = JSON.stringify(blocked);
  if (key === publishedAttention) return;
  publishedAttention = key;
  hub.publish('attention.changed', { blocked });
}

function publishSession() {
  const s = currentSessionId ? sessions.find((x) => x.id === currentSessionId) : null;
  // A placeholder publishes once its real row replaces it.
  if (currentSessionId && (!s || s.placeholder)) return;
  const name = s?.name || null;
  const switched = currentSessionId !== publishedSessionId;
  if (!switched && name === publishedSessionName) return;
  if (switched) publishedSource = currentSessionId === cliOpenedId ? 'cli' : 'user';
  publishedSessionId = currentSessionId;
  publishedSessionName = name;
  cliOpenedId = null;
  hub.publish(
    'session.changed',
    s && {
      sessionId: s.id,
      project: s.project,
      name,
      gitBranch: s.gitBranch || null,
      live: isSessionActive(s),
      source: publishedSource,
    },
  );
}

function webUrl(href) {
  let url;
  try {
    url = new URL(href, window.location.href);
  } catch (_) {
    return null;
  }
  return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
}

function isLocalHref(href) {
  return /^(file:|~[\\/])/i.test(href) || (isAbsolutePath(href) && !href.startsWith('//'));
}

// Ctrl+click (Cmd on macOS) opens a file as a pane, beside the selected tab or, with Shift, on its own, and a folder
// at once. From a dialog, which covers the panes, a file opens in the preview.
const linkPlace = (ctrl, shift) => (ctrl ? (shift ? 'alone' : 'beside') : null);

function openLocalHref(href, direct) {
  openPreviewByPath(href.replace(/#.*$/, ''), undefined, openFileInEditor, undefined, direct);
}

// Capture, because the modals stop a click's propagation, and stopped here so a link in a message
// preview does not also open the row. Under the hub the SDK has already opened a web link
// outside (defaultPrevented), and leaves a link to a hub app alone.
document.addEventListener(
  'click',
  (e) => {
    if (e.button !== 0) return;
    const href = e.target.closest?.('a[href]')?.getAttribute('href');
    if (!href) return;
    const url = webUrl(href);
    const external = url && (url.origin !== window.location.origin || sessionLinkId(url.href));
    if (e.defaultPrevented) {
      if (external) e.stopPropagation();
      return;
    }
    const local = isLocalHref(href);
    if (!local && (!external || (hub.inHub && !sessionLinkId(url.href)))) return;
    e.preventDefault();
    e.stopPropagation();
    if (local) openLocalHref(href, linkPlace(e.ctrlKey || e.metaKey, e.shiftKey));
    else hub.openExternal(url.href);
  },
  true,
);

(function initHubTheme() {
  const getTheme = () => (document.body.classList.contains('light') ? 'light' : 'dark');
  const getColorTheme = () => document.body.dataset.colorTheme || 'ember';
  const report = hub.bindTheme({
    get: () => ({ theme: getTheme(), colorTheme: getColorTheme() }),
    set: ({ theme, colorTheme }) => {
      if (colorTheme !== getColorTheme()) setColorTheme(colorTheme);
      if (theme !== getTheme()) window.toggleTheme();
    },
  });
  new MutationObserver(report).observe(document.body, {
    attributes: true,
    attributeFilter: ['class', 'data-color-theme'],
  });
})();

// Under the hub the picker lists the hub's themes, which include the user's own (protocol section 6, rule 5).
hub.onThemes((themes) => {
  buildThemeMenu(themes.map((t) => [t.id, t.label]));
  syncColorThemeSelect(document.body.dataset.colorTheme);
});

hub.subscribe('project.changed', (p) => {
  const dirPath = p?.project;
  if (typeof dirPath !== 'string' || !dirPath || dirPath === filterProject) return;
  filterByProject(dirPath);
});
// #endregion HUB_INTEGRATION

// #region MOD_SURFACE
// Hub mods change the board through the names in mod-surface.json (docs/hub-contract.md, Mods).
// With no mod installed, or an older hub's SDK that has no ClaudeHub.mod, the renders stay unwrapped.
if (ClaudeHub.mod?.list.length) {
  for (const [name, event] of [
    ['renderSessions', 'sessions.rendered'],
    ['renderKanban', 'board.rendered'],
    ['renderActivityChip', 'activity.rendered'],
  ]) {
    const render = window[name];
    window[name] = function emitAfterRender(...args) {
      const out = render.apply(this, args);
      ClaudeHub.mod.emit(event, out);
      return out;
    };
  }
}
// #endregion MOD_SURFACE
