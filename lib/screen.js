const { randomUUID } = require('node:crypto');
const { oneLine } = require('./one-line');

const ANSWER_MS = 600;
// Chrome freezes background tabs, so once the page on screen has answered the others get only this long.
const REST_MS = 80;

// Nothing is stored: a query goes to every open page and each answers with what it shows now.
function createScreenQuery({ ask, pageCount, answerMs = ANSWER_MS, restMs = REST_MS }) {
  const waiting = new Map();

  function query() {
    const expected = pageCount();
    if (!expected) return Promise.resolve({ status: 'no_page' });
    const id = randomUUID();
    const answers = [];
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(pickScreen(answers));
      };
      let timer = setTimeout(done, answerMs);
      waiting.set(id, (screen) => {
        answers.push(screen);
        if (answers.length >= expected) return done();
        if (!screen.onScreen) return;
        clearTimeout(timer);
        timer = setTimeout(done, restMs);
      });
      ask(id);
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

const text = (value) => oneLine(value, 200);
const list = (value) => (Array.isArray(value) ? value : []);

function paneTarget(pane) {
  if (pane.kind === 'shell') return 'shell';
  if (pane.kind !== 'url') return text(pane.target);
  try {
    const u = new URL(pane.target);
    return u.origin + u.pathname;
  } catch {
    return 'url';
  }
}

function sessionLines(screen, callerId) {
  const { session } = screen;
  if (!session) {
    return [screen.project ? `The user is looking at the project ${text(screen.project)}, with no session open.` : 'No session is open on the board.'];
  }
  const id = text(session.id).slice(0, 8);
  const whose = session.id === callerId
    ? 'This is your session.'
    : `${callerId ? 'This is not your session: add' : 'Add'} --session ${id} to pane commands.`;
  return [`The user is looking at session ${id} "${text(session.name)}". ${whose}`];
}

function formatScreen({ status, screen }, callerId) {
  if (status === 'no_page') return 'No board page is open.';
  if (status === 'no_answer') return 'A board page is open but did not answer. Ask the user to reload it.';

  const out = sessionLines(screen, callerId);
  if (status === 'off_screen') out.unshift('The board is open, but the user has another tab or app in front of it. When they return they see this:');

  const panes = new Map(list(screen.panes).map((p) => [p.id, p]));
  const dock = screen.dock || {};
  const shown = list(screen.shown);
  const terminal = screen.terminal === 'shown';
  const name = (id) => {
    const p = panes.get(id);
    return p ? `pane ${p.id} "${text(p.title)}"  ${paneTarget(p)}` : 'board (tasks)';
  };

  const over = [
    ...list(screen.dialogs).map((d) => `dialog "${text(d.title)}"${d.path ? ` of ${text(d.path)}` : ''} (only the user can close it)`),
    ...(screen.drawer ? ['shell drawer (only the user can close it)'] : []),
    ...(screen.ask ? ['question card that waits for the user\'s answer'] : []),
  ];
  const base = terminal
    ? ['terminal']
    : shown.length > 1
      ? [`split, left:  ${name(shown[0])}`, `split, right: ${name(shown[1])}`]
      : shown.map(name);
  const layers = [...over, ...base];
  const visible = over.length ? layers.map((line, i) => `${i ? 'under that' : 'on top'}: ${line}`) : layers;
  if (dock.open) visible.push(`next to the terminal: ${text(dock.open.title)}`);
  for (const panel of list(screen.panels)) visible.push(`side panel: ${text(panel)}`);

  const hidden = [];
  if (screen.session) {
    const notDocked = (id) => id !== dock.open?.id;
    if (terminal) hidden.push(...shown.filter(notDocked).map((id) => `${name(id)}  (shows when the terminal is hidden)`));
    hidden.push(...['board', ...panes.keys()].filter((id) => !shown.includes(id) && notDocked(id)).map(name));
    if (screen.terminal === 'hidden') hidden.push('terminal (only the user can show it)');
    const rest = list(dock.others).map((d) => text(d.title));
    if (rest.length) hidden.push(`dock pages: ${rest.join(', ')}`);
  }

  if (visible.length) out.push('', 'Visible now:', ...visible.map((l) => `  ${l}`));
  if (hidden.length) out.push('', 'Not visible:', ...hidden.map((l) => `  ${l}`));
  const cards = list(screen.sidebar);
  if (cards.length) {
    out.push('', 'Sessions in the sidebar, top to bottom:');
    for (const [i, s] of cards.entries()) {
      out.push(`  ${i + 1}. ${text(s.id).slice(0, 8)}  ${text(s.name)}${s.id === screen.session?.id ? '  (open)' : ''}`);
    }
  }
  return out.join('\n');
}

module.exports = { createScreenQuery, formatScreen };
