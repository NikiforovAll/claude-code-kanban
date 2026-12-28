const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, writeFileSync, rmSync } = require('fs');
const os = require('os');
const path = require('path');
const { readLastExchange, replySummary } = require('../lib/inbox');
const { markOf, switchOf, markId, isSnoozed, isSent, nextWaiting, countMarks, groupRows, matchRows, projectsOf } = require('../public/inbox');

const user = (content, extra) => ({ type: 'user', message: { role: 'user', content }, ...extra });
const said = (text, extra) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, ...extra });
const queued = (prompt, kind = 'human') => ({ type: 'attachment', attachment: { type: 'queued_command', prompt, origin: { kind } } });
const toolResult = (text) => user([{ type: 'tool_result', tool_use_id: 't', content: text }]);

async function last(...records) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'inbox-'));
  const file = path.join(dir, 's.jsonl');
  try {
    writeFileSync(file, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`);
    return await readLastExchange(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('replySummary', () => {
  it('takes the question a reply ends on', () => {
    assert.deepEqual(replySummary('Done. All **tests** pass.\n\nShould I commit it?'), { kind: 'ask', line: 'Should I commit it?', quote: 'Should I commit it?' });
    assert.equal(replySummary('Two ways.\n\nPush now? It takes a minute.').line, 'Push now?');
    assert.equal(replySummary('A is fast.\nB is small.\n\nYour call.').kind, 'ask');
    assert.equal(replySummary('It is posted. I left the order open, because it\'s your decision.').kind, 'ask');
    assert.equal(replySummary('I applied your decision to both files.').kind, 'said');
  });

  it('takes a decision handed over in a statement', () => {
    const asks = [
      'I did not approve the change; that\'s yours to do.',
      'The release still waits for your go-ahead.',
      'I won\'t touch the code until you decide.',
      'Two questions from the review are still open.',
      'Tell me when the server is back, and I\'ll run the check.',
    ];
    for (const line of asks) assert.deepEqual(replySummary(`Built the page.\n\n${line}`), { kind: 'ask', line, quote: line });
    const opening = 'I put two cards up for you to decide.';
    assert.equal(replySummary(`${opening}\n\nCard A is small.\n\nCard B is fast.\n\nBoth work.\n\nTests pass.`).line, opening);
    assert.equal(replySummary('Done.\n\nIf the color looks wrong, tell me and I\'ll change it.').kind, 'said');
  });

  it('finds the question above a list of options', () => {
    assert.equal(replySummary('Ready.\n\nShould I build it? It needs:\n- a setting\n- a color\n- a marker\n- tests').line, 'Should I build it?');
    assert.deepEqual(replySummary('Built.\n\nOne decision for you:\n1. Keep the old name.\n2. Rename it.'), { kind: 'ask', line: 'One decision for you: Keep the old name.', quote: 'One decision for you:' });
  });

  it('adds the sentence before a question that is too short alone', () => {
    assert.equal(replySummary('Done.\n\nI can also count the rows. Shall I?').line, 'I can also count the rows. Shall I?');
  });

  it('does not take an earlier question, a question in code or an offer', () => {
    assert.equal(replySummary('Why did it fail? A stale lock.\n\nI removed it.\n\nTests pass.\n\nPushed.').kind, 'said');
    assert.equal(replySummary('Fixed the pattern.\n```\na?\n```').kind, 'said');
    assert.equal(replySummary('Pushed. Let me know if it breaks.').kind, 'said');
    assert.equal(replySummary('Pushed. Want me to also update the docs?').kind, 'said');
    assert.equal(replySummary('Pushed. Anything else?').kind, 'said');
  });

  it('does not take a question for someone else', () => {
    assert.equal(replySummary('The draft for the team:\n\n> Which date works for you?').kind, 'said');
    assert.equal(replySummary('To check on the server:\n1. Does the API list the frames?\n2. Is the log empty?').kind, 'said');
    assert.equal(replySummary('It now reads `limit ??` and falls back to 10.').kind, 'said');
  });
});

describe('readLastExchange', () => {
  it('returns the last reply and the last prompt', async () => {
    const r = await last(user('first'), said('one'), user('fix the login'), said('Fixed the login page and its tests.', { uuid: 'r2' }));
    assert.deepEqual(r, { reply: { id: 'r2', kind: 'said', line: 'Fixed the login page and its tests.', text: 'Fixed the login page and its tests.' }, prompt: 'fix the login' });
  });

  it('does not wait when the user has written since the question', async () => {
    assert.equal((await last(user('a'), said('Commit it?'), user('yes'))).reply.kind, 'said');
    assert.equal((await last(user('a'), said('Done.'), user('go on'))).reply.answered, true);
    assert.equal((await last(user('a'), said('Commit it?'), queued('yes'))).prompt, 'yes');
  });

  it('skips records the user did not write', async () => {
    const r = await last(
      user('real prompt'),
      said('Which one?'),
      user('from a peer', { origin: { kind: 'peer' } }),
      queued('done', 'task-notification'),
      user('The claude-code-kanban plugin sent a message:\nx'),
      user('<system-reminder>x</system-reminder>'),
      user('<command-name>/model</command-name>'),
      user('summary', { isCompactSummary: true }),
      toolResult('x'),
      said('from a subagent', { isSidechain: true }),
    );
    assert.equal(r.prompt, 'real prompt');
    assert.equal(r.reply.kind, 'ask');
  });

  it('shows a skill run as the user typed it', async () => {
    const run = '<command-message>simplify</command-message>\n<command-name>/simplify</command-name>\n<command-args>and commit</command-args>';
    assert.equal((await last(user(run), said('ok'))).prompt, '/simplify and commit');
  });

  it('reads back over chunk borders and long lines', async () => {
    const big = Array.from({ length: 30 }, () => toolResult('é'.repeat(60000)));
    const r = await last(user('héllo'), said('Ship it?'), ...big, toolResult('x'.repeat(900000)));
    assert.equal(r.prompt, 'héllo');
    assert.equal(r.reply.line, 'Ship it?');
  });

  it('stops at the reply when only that is asked for', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'inbox-'));
    const file = path.join(dir, 's.jsonl');
    try {
      writeFileSync(file, `${[user('Go'), said('Ship it?')].map((r) => JSON.stringify(r)).join('\n')}\n`);
      const { reply, prompt } = await readLastExchange(file, { replyOnly: true });
      assert.deepEqual([reply.kind, prompt], ['ask', undefined]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gives nulls for a transcript with no exchange', async () => {
    assert.deepEqual(await last({ type: 'mode' }), { reply: null, prompt: null });
  });
});

describe('inbox groups', () => {
  const now = Date.parse('2026-01-20T12:00:00Z');
  const day = 86400000;
  const row = (name, state, days, more) => ({ name, state, at: now - days * day, project: 'shop', projectKey: '/shop', ...more });
  const ask = { reply: { kind: 'ask', line: 'Ship?' } };

  it('puts a resting session with a question first, and splits the rest by age', () => {
    const rows = [row('old', 'closed', 9), row('week', 'idle', 2), row('busy', 'work', 0, ask), row('q', 'closed', 12, ask), row('perm', 'need', 0), row('done', 'unread', 0, ask)];
    assert.deepEqual(
      groupRows(rows, now).map((g) => [g.id, g.rows.map((r) => r.name)]),
      [['need', ['perm', 'q']], ['unread', ['done']], ['work', ['busy']], ['recent', ['week']], ['old', ['old']]],
    );
    assert.equal(markOf(rows[1]), 'idle');
  });

  it('snoozes one reply, not the session', () => {
    const asked = (id) => ({ reply: { id, kind: 'ask', line: 'Ship?' }, choice: 'r1' });
    const same = row('same', 'idle', 0, asked('r1'));
    assert.equal(isSnoozed(same), true);
    assert.equal(markOf(same), 'idle');
    assert.equal(countMarks([same]).need, 0);
    assert.deepEqual(groupRows([same], now).map((g) => g.id), ['recent']);
    assert.equal(markOf(row('next', 'idle', 0, asked('r2'))), 'need');
    const prompt = row('perm', 'need', 0, asked('r1'));
    assert.equal(markOf(prompt), 'need');
    assert.equal(switchOf(prompt), null);
  });

  it('marks one reply as waiting, whatever it says', () => {
    const plain = (id, kind = 'said') => ({ reply: { id, kind, line: 'Done.' }, choice: 'marked:r1' });
    const at = (state, extra) => row('s', state, 0, extra);
    for (const state of ['idle', 'closed', 'unread']) {
      assert.equal(markOf(at(state, plain('r1'))), 'need');
      assert.equal(switchOf(at(state, plain('r1'))), 'unmark');
      assert.equal(markOf(at(state, plain('r2'))), state);
      assert.equal(switchOf(at(state, plain('r2'))), 'mark');
    }
    const answered = { reply: { id: 'r1', kind: 'said', answered: true } };
    assert.equal(markOf(at('idle', { ...answered, choice: 'marked:r1' })), 'idle');
    assert.equal(markOf(at('idle', { ...answered, choice: markId(answered.reply) })), 'need');
    assert.equal(markOf(at('work', plain('r1'))), 'work');
    assert.equal(switchOf(at('work', plain('r1'))), null);
    assert.equal(markOf(at('idle', { ...plain('r1'), sent: 'r1' })), 'work');
    assert.equal(switchOf(at('idle', { reply: null })), null);
  });

  it('switches a question between waiting and not, one step a press', () => {
    const ask = { reply: { id: 'r1', kind: 'ask' } };
    assert.equal(switchOf(row('s', 'idle', 0, ask)), 'snooze');
    assert.equal(switchOf(row('s', 'idle', 0, { ...ask, choice: 'r1' })), 'wake');
    assert.equal(switchOf(row('s', 'unread', 0, ask)), 'mark');
    assert.equal(switchOf(row('s', 'idle', 0, { ...ask, choice: 'marked:r1' })), 'snooze');
  });

  it('puts the best match first in a group, and the newest first among equal ones', () => {
    const rows = [row('Search', 'idle', 0, { branch: 'login' }), row('Fix login', 'idle', 3), row('Add login', 'idle', 2)];
    const found = matchRows(rows, 'login');
    const [group] = groupRows([...found.keys()], now, (r) => found.get(r).score);
    assert.deepEqual(group.rows.map((r) => r.name), ['Add login', 'Fix login', 'Search']);
  });

  it('filters by every word, and orders projects by last work', () => {
    const rows = [row('Fix login', 'idle', 3), row('Search', 'idle', 1, { project: 'docs', projectKey: '/docs', branch: 'login-page', prompt: 'index it', ...ask })];
    const names = (query) => [...matchRows(rows, query).keys()].map((r) => r.name);
    assert.deepEqual(names('LOGIN'), ['Fix login', 'Search']);
    assert.deepEqual(names('login docs'), ['Search']);
    assert.deepEqual([names('index'), names('ship')], [[], []]);
    assert.deepEqual(projectsOf(rows, now).map((p) => [p.name, p.quiet]), [['docs', false], ['shop', false]]);
  });
});

describe('a reply sent from the Inbox', () => {
  const asked = { id: 'a', state: 'idle', reply: { id: 'r1', kind: 'ask' } };

  it('puts the session under Working until it writes a new reply', () => {
    assert.equal(markOf({ ...asked, sent: 'r1' }), 'work');
    assert.equal(markOf({ ...asked, state: 'unread', sent: 'r1' }), 'work');
    assert.equal(markOf({ ...asked, sent: 'r1', reply: { id: 'r2', kind: 'ask' } }), 'need');
    assert.equal(markOf({ ...asked, state: 'need', sent: 'r1' }), 'need');
    assert.equal(switchOf({ ...asked, sent: 'r1' }), null);
    assert.equal(isSent({ ...asked, sent: null, reply: null }), true);
    assert.equal(isSent({ ...asked, sent: null, reply: undefined }), false);
    assert.equal(isSent(asked), false);
  });

  it('gives the next waiting session, below first', () => {
    const row = (id, state) => ({ id, state });
    const rows = [row('a', 'need'), row('b', 'need'), row('c', 'work'), row('d', 'need')];
    assert.equal(nextWaiting(rows, 'b').id, 'd');
    assert.equal(nextWaiting(rows, 'd').id, 'a');
    assert.equal(nextWaiting([row('a', 'need'), row('c', 'work')], 'a'), null);
  });
});
