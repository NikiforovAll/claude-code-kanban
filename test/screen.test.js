const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createPageQuery, pickScreen, formatScreen, pickClosed, formatClosed, pickDockView } = require('../lib/screen');

const ME = '9e036ae8-f9e4-4386-a3c4-864470974843';
const OTHER = '4343eea0-0000-4000-8000-000000000001';
const plan = { id: 'p3', kind: 'markdown', title: 'Plan', target: 'C:\\work\\plan.md' };
const notes = { id: 'p4', kind: 'markdown', title: 'Notes', target: 'C:\\work\\notes.md' };
const screenOf = (over) => ({
  onScreen: true,
  session: { id: ME, name: 'mine' },
  terminal: 'hidden',
  shown: ['board'],
  panes: [plan, notes],
  tabs: ['terminal', 'board', 'p3', 'p4'].map((id) => ({ group: null, ids: [id] })),
  card: null,
  dock: [],
  dialogs: [],
  panels: [],
  sidebar: [],
  ...over,
});
const print = (over, caller = ME, status = 'ok') => formatScreen({ status, screen: screenOf(over) }, caller);

function pages(answers, { pick = pickScreen, all, ...opts } = {}) {
  const q = createPageQuery({
    ask: ({ id }) => {
      for (const [ms, a] of answers) if (a) setTimeout(() => q.answer(id, a), ms);
    },
    pageCount: () => answers.length,
    answerMs: 120,
    restMs: 20,
    ...opts,
  });
  return q.query({ type: 'x' }, pick, { all });
}

describe('closed tabs', () => {
  it('are named after the open ones', () => {
    assert.match(print({ closed: [{ id: 'board', title: 'Board' }, { id: 'a3', title: 'Changes' }] }), /\nClosed tabs: board, a3 "Changes" \(add-on\)/);
    assert.doesNotMatch(print({}), /Closed tabs/);
  });
});

describe('screen query', () => {
  it('says when no page is open and when none answers', async () => {
    assert.deepEqual(await pages([]), { status: 'no_page' });
    assert.deepEqual(await pages([[0, null]]), { status: 'no_answer' });
  });

  it('takes the page on screen that had focus last', async () => {
    const a = { onScreen: true, focusedAt: 5, n: 'a' };
    const b = { onScreen: true, focusedAt: 9, n: 'b' };
    const hidden = { onScreen: false, focusedAt: 99, n: 'hidden' };
    assert.equal((await pages([[0, hidden], [0, a], [0, b]])).screen.n, 'b');
    assert.equal((await pages([[0, hidden]])).status, 'off_screen');
  });

  it('does not wait the full time for a frozen tab once the page on screen has answered', async () => {
    const t = Date.now();
    const r = await pages([[0, { onScreen: true }], [0, null]], { answerMs: 5000 });
    assert.equal(r.status, 'ok');
    assert.ok(Date.now() - t < 2000);
  });

  it('drops an answer to a query that is over', async () => {
    const q = createPageQuery({ ask: () => {}, pageCount: () => 1, answerMs: 5 });
    await q.query({ type: 'x' }, pickScreen);
    assert.equal(q.answer('gone', {}), false);
  });
});

describe('preview close', () => {
  const plan = { path: 'C:\\work\\plan.md', unsent: null };
  const kept = { path: 'C:\\work\\risks.md', unsent: '2 comments' };
  const close = async (answers) => formatClosed(await pages(answers, { pick: pickClosed, all: true }));

  it('names a preview once when several pages closed it', async () => {
    assert.equal(await close([[0, plan], [0, plan], [0, { path: null }]]), 'Preview closed: C:\\work\\plan.md');
  });

  it('says why a preview stays open and how to close it', async () => {
    const out = await close([[0, plan], [0, kept]]);
    assert.match(out, /^Preview closed: C:\\work\\plan\.md\nPreview kept open, the user has not sent their 2 comments: C:\\work\\risks\.md\n.*--force/);
  });

  it('tells no preview from no page and no answer', async () => {
    assert.equal(await close([[0, { path: null, unsent: null }]]), 'No preview is open.');
    assert.equal(await close([]), 'No board page is open.');
    assert.match(await close([[0, null]]), /did not answer/);
  });

  it('waits for a slow page behind the one on screen', async () => {
    assert.match(await close([[0, { onScreen: true, path: null }], [60, plan]]), /^Preview closed/);
  });

  it('sends the page the event with an id', async () => {
    let seen;
    const q = createPageQuery({ ask: (event) => { seen = event; q.answer(event.id, { path: null }); }, pageCount: () => 1 });
    await q.query({ type: 'preview:close', force: true }, pickClosed, { all: true });
    assert.deepEqual([seen.type, seen.force, typeof seen.id], ['preview:close', true, 'string']);
  });
});

describe('dock view', () => {
  const ask = (answers) => pages(answers, { pick: pickDockView });

  it('is shown only when the page on screen shows that terminal', async () => {
    const seen = { onScreen: true, shown: true, post: 'a', docked: true };
    assert.deepEqual(await ask([[0, { ...seen, onScreen: false }], [0, seen]]), { status: 'shown', post: 'a', docked: true });
    assert.equal((await ask([[0, { ...seen, shown: false }]])).status, 'saved');
    assert.equal((await ask([[0, { ...seen, onScreen: false }]])).status, 'saved');
    assert.equal((await ask([])).status, 'no_page');
    assert.equal((await ask([[0, null]])).status, 'no_answer');
  });
});

describe('screen text', () => {
  const P3 = 'p3 "Plan"  C:\\work\\plan.md';
  const P4 = 'p4 "Notes"  C:\\work\\notes.md';

  it('prints one line per tab, the card and the dock, and no usage hints', () => {
    const out = print({
      terminal: 'shown',
      card: { title: 'Dock states', key: 'dock-states', position: 1, count: 2, place: 'docked' },
      dock: [{ id: 'a8', title: 'Changes', open: false }, { id: 'a4', title: 'Files', open: true }],
      sidebar: [{ id: ME, name: 'mine' }, { id: OTHER, name: 'api' }],
    });
    assert.equal(out, `The user is looking at session 9e036ae8 "mine". This is your session.

Tabs:
  1. terminal  (visible)
  2. board
  3. ${P3}
  4. ${P4}
Show card: "Dock states" (dock-states, 1 of 2, docked)
Dock pages: Changes, Files (visible)

Sessions in the sidebar, top to bottom:
  1. 9e036ae8  mine  (open)
  2. 4343eea0  api`);
  });

  it('says whose session it is, and leaves out what is not there', () => {
    const out = print({ session: { id: OTHER, name: 'api' }, card: { title: 'T', key: null, position: 1, count: 1, place: 'floating' } });
    assert.match(out, /^The user is looking at session 4343eea0 "api"\. This is not your session\.\n/);
    assert.match(out, /Show card: "T" \(1 of 1, floating\)$/);
    assert.doesNotMatch(print({}), /Show card|Dock pages|Over|Side|sidebar/);
  });

  it('puts the tabs of a group or a split under one number, and marks the sides on screen', () => {
    const tabs = [{ group: null, ids: ['terminal', 'p3'] }, { group: 'Docs', ids: ['p4', 'board'] }, { group: 'One', ids: ['p3'] }];
    const out = print({ terminal: 'split', shown: ['terminal', 'p3'], tabs: tabs.slice(0, 2) });
    assert.ok(out.endsWith(`Tabs:
  1. split
       terminal  (visible, left)
       ${P3}  (visible, right)
  2. group "Docs"
       ${P4}
       board`), out);
    assert.match(print({ tabs: tabs.slice(2) }), /1\. p3 "Plan"/);
  });

  it('names what covers the tabs above them: dialogs, and the terminal in Quake style', () => {
    const over = { terminal: 'shown', shown: ['p3'], dialogs: [{ title: 'risks.md', path: 'C:\\work\\risks.md' }], panels: ['session log'] };
    const quake = print({ ...over, tabs: [{ group: null, ids: ['board'] }, { group: null, ids: ['p3'] }] });
    assert.ok(quake.includes(`
Over the tabs: dialog "risks.md" of C:\\work\\risks.md
Over the tabs: terminal
Side panel: session log

Tabs:
  1. board
  2. ${P3}`), quake);
    assert.doesNotMatch(quake, /\(visible/);
    assert.doesNotMatch(print(over), /Over the tabs: terminal/);
  });

  it('keeps a title on one line and drops the query of a URL', () => {
    const out = print({ panes: [{ id: 'p3', kind: 'url', title: 'a\nTabs:', target: 'https://x.test/a?token=s#h' }] });
    assert.ok(out.includes('p3 "a Tabs:"  https://x.test/a\n'));
    const addon = { id: 'p3', kind: 'add-on', title: 'Changes', target: 'http://localhost:4117/?cwd=C%3A' };
    assert.ok(print({ panes: [addon] }).includes('p3 "Changes" (add-on)  http://localhost:4117/\n'));
    assert.ok(!out.includes('token'));
  });

  it('answers with no session open, off screen and with no page', () => {
    assert.match(print({ session: null, shown: [], panes: [], tabs: [], terminal: null }), /^No session is open on the board\.$/);
    assert.match(print({}, ME, 'off_screen'), /^The board is open, but the user has another tab or app in front/);
    assert.equal(formatScreen({ status: 'no_page' }, ME), 'No board page is open.');
  });
});
