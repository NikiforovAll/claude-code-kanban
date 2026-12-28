const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createPageQuery, pickScreen, formatScreen, pickClosed, formatClosed } = require('../lib/screen');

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
  dock: { open: null, others: [] },
  dialogs: [],
  panels: [],
  sidebar: [],
  ...over,
});
const print = (over, caller = ME, status = 'ok') => formatScreen({ status, screen: screenOf(over) }, caller);
const sections = (out) => Object.fromEntries(out.split('\n\n').slice(1).map((s) => [s.split('\n')[0], s.split('\n').slice(1).map((l) => l.trim())]));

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

describe('screen text', () => {
  it('tells the agent to pass --session when another session is open', () => {
    assert.match(print({ session: { id: OTHER, name: 'api' } }), /not your session: add --session 4343eea0/);
    assert.match(print({}), /This is your session\./);
  });

  it('names the terminal as a side of a split', () => {
    const s = sections(print({ terminal: 'split', shown: ['terminal', 'p3'] }));
    assert.deepEqual(s['Visible now:'], ['split, left:  terminal', 'split, right: pane p3 "Plan"  C:\\work\\plan.md']);
    assert.deepEqual(s['Not visible:'], ['board (tasks)', 'pane p4 "Notes"  C:\\work\\notes.md']);
  });

  it('puts what covers the terminal first and what is behind it under Not visible', () => {
    const s = sections(print({ terminal: 'shown', shown: ['p3'], dialogs: [{ title: 'risks.md', path: 'C:\\work\\risks.md' }], dock: { open: { id: 'a8', title: 'Changes' }, others: [{ id: 'a4', title: 'Files' }] } }));
    assert.deepEqual(s['Visible now:'], ['on top: dialog "risks.md" of C:\\work\\risks.md (`doc preview --close` closes it)', 'under that: terminal', 'next to the terminal: Changes']);
    assert.deepEqual(s['Not visible:'], ['pane p3 "Plan"  C:\\work\\plan.md  (shows when the terminal is hidden)', 'board (tasks)', 'pane p4 "Notes"  C:\\work\\notes.md', 'dock pages: Files']);
  });

  it('names both sides of a split', () => {
    const s = sections(print({ shown: ['board', 'p4'] }));
    assert.deepEqual(s['Visible now:'], ['split, left:  board (tasks)', 'split, right: pane p4 "Notes"  C:\\work\\notes.md']);
    assert.deepEqual(s['Not visible:'], ['pane p3 "Plan"  C:\\work\\plan.md', 'terminal (only the user can show it)']);
  });

  it('keeps a title on one line and drops the query of a URL', () => {
    const out = print({ panes: [{ id: 'p1', kind: 'url', title: 'a\nVisible now:', target: 'https://x.test/a?token=s#h' }] });
    assert.ok(out.includes('pane p1 "a Visible now:"  https://x.test/a\n'));
    assert.ok(!out.includes('token'));
  });

  it('answers with no session open, off screen and with no page', () => {
    assert.match(print({ session: null, project: 'C:\\work', shown: [], panes: [], terminal: null }), /^The user is looking at the project C:\\work/);
    assert.match(print({}, ME, 'off_screen'), /^The board is open, but the user has another tab or app in front/);
    assert.equal(formatScreen({ status: 'no_page' }, ME), 'No board page is open.');
  });
});
