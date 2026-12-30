const { randomUUID } = require('node:crypto');
const { oneLine } = require('./one-line');
const { isAddonId } = require('../public/tab-order');

const ANSWER_MS = 600;
// Chrome freezes background tabs, so once the page on screen has answered the others get only this long.
const REST_MS = 80;

// Nothing is stored: an event goes to every open page and each answers it once.
function createPageQuery({ ask, pageCount, answerMs = ANSWER_MS, restMs = REST_MS }) {
  const waiting = new Map();

  // `pick` makes the result from the answers. `all` waits for every page, not only the one on screen.
  function query(event, pick, { all = false } = {}) {
    const expected = pageCount();
    if (!expected) return Promise.resolve({ status: 'no_page' });
    const id = randomUUID();
    const answers = [];
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(pick(answers));
      };
      let timer = setTimeout(done, answerMs);
      waiting.set(id, (screen) => {
        answers.push(screen);
        if (answers.length >= expected) return done();
        if (all || !screen.onScreen) return;
        clearTimeout(timer);
        timer = setTimeout(done, restMs);
      });
      ask({ ...event, id });
    });
  }

  function answer(id, screen) {
    const take = waiting.get(id);
    if (!take || !screen || typeof screen !== 'object') return false;
    take(screen);
    return true;
  }

  return { query, answer };
}

function pickScreen(answers) {
  if (!answers.length) return { status: 'no_answer' };
  const [screen] = [...answers].sort((a, b) => !!b.onScreen - !!a.onScreen || (b.focusedAt || 0) - (a.focusedAt || 0));
  return { status: screen.onScreen ? 'ok' : 'off_screen', screen };
}

const NO_ANSWER = {
  no_page: 'No board page is open.',
  no_answer: 'A board page is open but did not answer. Ask the user to reload it.',
};

// Each page closed its own preview, or kept it because it holds comments the user has not sent.
function pickClosed(answers) {
  if (!answers.length) return { status: 'no_answer' };
  const open = answers.filter((a) => a.path);
  return {
    status: 'ok',
    closed: [...new Set(open.filter((a) => !a.unsent).map((a) => a.path))],
    kept: open.filter((a) => a.unsent),
  };
}

// The page the user looks at tells whether the change is on screen; any other page only saved it.
function pickDockView(answers) {
  if (!answers.length) return { status: 'no_answer' };
  const seen = answers.find((a) => a.onScreen && a.shown);
  const { post, docked } = seen || answers[0];
  return { status: seen ? 'shown' : 'saved', post, docked };
}

const text = (value) => oneLine(value, 200);
const list = (value) => (Array.isArray(value) ? value : []);

function paneTarget(pane) {
  if (pane.kind === 'shell') return 'shell';
  if (pane.kind !== 'url' && pane.kind !== 'add-on') return text(pane.target);
  try {
    const u = new URL(pane.target);
    return u.origin + u.pathname;
  } catch {
    return 'url';
  }
}

function sessionLines(screen, callerId) {
  const { session } = screen;
  if (!session) return ['No session is open on the board.'];
  const whose = session.id === callerId ? 'This is your session.' : 'This is not your session.';
  return [`The user is looking at session ${text(session.id).slice(0, 8)} "${text(session.name)}". ${whose}`];
}

function tabLines(screen) {
  const panes = new Map(list(screen.panes).map((p) => [p.id, p]));
  const shown = screen.terminal === 'shown' ? ['terminal'] : list(screen.shown);
  const line = (id) => {
    const p = panes.get(id);
    const at = shown.indexOf(id);
    const side = shown.length > 1 ? [', left', ', right'][at] : '';
    return (p ? `${text(p.id)} "${text(p.title)}"${p.kind === 'add-on' ? ' (add-on)' : ''}  ${paneTarget(p)}` : text(id)) + (at < 0 ? '' : `  (visible${side})`);
  };
  return list(screen.tabs).flatMap(({ group, ids }, i) => {
    const n = `  ${i + 1}. `;
    if (ids.length === 1) return [n + line(ids[0])];
    const head = group === null ? 'split' : group ? `group "${text(group)}"` : 'group';
    return [n + head, ...ids.map((id) => `       ${line(id)}`)];
  });
}

function formatScreen({ status, screen }, callerId) {
  if (NO_ANSWER[status]) return NO_ANSWER[status];

  const out = sessionLines(screen, callerId);
  if (status === 'off_screen') out.unshift('The board is open, but the user has another tab or app in front of it. When they return they see this:');

  const tabs = tabLines(screen);
  // In Quake style the terminal is no tab: it covers them.
  const terminalOver = screen.terminal === 'shown' && !list(screen.tabs).some((t) => t.ids.includes('terminal'));
  const over = [
    ...list(screen.dialogs).map((d) => `dialog "${text(d.title)}"${d.path ? ` of ${text(d.path)}` : ''}`),
    ...(screen.drawer ? ['shell drawer'] : []),
    ...(screen.ask ? ['question card that waits for the user\'s answer'] : []),
    ...(terminalOver ? ['terminal'] : []),
  ].map((l) => `Over the tabs: ${l}`);
  over.push(...list(screen.panels).map((p) => `Side panel: ${text(p)}`));
  if (over.length) out.push('', ...over);

  const closed = list(screen.closed).map((t) => (isAddonId(t.id) ? `${t.id} "${text(t.title)}" (add-on)` : text(t.id)));
  const { card } = screen;
  const docks = list(screen.dock).map((d) => text(d.title) + (d.open ? ' (visible)' : ''));
  const under = [
    ...(tabs.length ? ['Tabs:', ...tabs] : []),
    ...(closed.length ? [`Closed tabs: ${closed.join(', ')}`] : []),
    ...(card ? [`Show card: "${text(card.title)}" (${[card.key && text(card.key), `${card.position} of ${card.count}`, card.place].filter(Boolean).join(', ')})`] : []),
    ...(docks.length ? [`Dock pages: ${docks.join(', ')}`] : []),
  ];
  if (under.length) out.push('', ...under);

  const cards = list(screen.sidebar);
  if (cards.length) {
    out.push('', 'Sessions in the sidebar, top to bottom:');
    for (const [i, s] of cards.entries()) {
      out.push(`  ${i + 1}. ${text(s.id).slice(0, 8)}  ${text(s.name)}${s.id === screen.session?.id ? '  (open)' : ''}`);
    }
  }
  return out.join('\n');
}

function formatClosed({ status, closed, kept }) {
  if (NO_ANSWER[status]) return NO_ANSWER[status];
  const out = closed.map((p) => `Preview closed: ${text(p)}`);
  for (const { path, unsent } of kept) out.push(`Preview kept open, the user has not sent their ${text(unsent)}: ${text(path)}`);
  if (kept.length) out.push('Ask the user first, then add --force to close it. Added comments come back when the file opens again; text not added is lost.');
  return out.length ? out.join('\n') : 'No preview is open.';
}

module.exports = { createPageQuery, pickScreen, formatScreen, pickClosed, formatClosed, pickDockView, NO_ANSWER };
