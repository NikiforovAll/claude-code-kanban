// Pure logic of the Inbox dialog: which group a session is in, the projects rail and the filter.
const inbox = (() => {
  const { matchFields } = typeof module === 'object' && module.exports ? require('./text-match') : textMatch;
  const WEEK_MS = 7 * 24 * 3600 * 1000;
  const GROUPS = [
    { id: 'need', title: 'Waiting for your answer' },
    { id: 'unread', title: 'Finished, not read yet' },
    { id: 'work', title: 'Working now' },
    { id: 'recent', title: 'Left off this week' },
    { id: 'old', title: 'No work for over a week' },
  ];

  // A question counts only while the session rests: a working one has moved on, and an unread one
  // is new to the user whatever it says.
  const restsOnAsk = (row) => (row.state === 'idle' || row.state === 'closed') && row.reply?.kind === 'ask';

  function markOf(row) {
    return restsOnAsk(row) && !isSnoozed(row) ? 'need' : row.state;
  }

  // A snooze holds for one reply: the next one has another id.
  const canSnooze = (row) => restsOnAsk(row) && !!row.reply.id;
  const isSnoozed = (row) => canSnooze(row) && row.snoozedReply === row.reply.id;

  function groupOf(row, now) {
    const mark = markOf(row);
    if (mark === 'need' || mark === 'unread' || mark === 'work') return mark;
    return now - row.at <= WEEK_MS ? 'recent' : 'old';
  }

  // The best match first in each group, and the newest first among equal ones.
  function groupRows(rows, now, scoreOf = () => 0) {
    const byId = new Map(GROUPS.map((g) => [g.id, []]));
    for (const row of [...rows].sort((a, b) => scoreOf(b) - scoreOf(a) || b.at - a.at))
      byId.get(groupOf(row, now)).push(row);
    return GROUPS.map((g) => ({ ...g, rows: byId.get(g.id) })).filter((g) => g.rows.length);
  }

  // Map of each matching row to its { score, hits }.
  function matchRows(rows, query, projectKey) {
    const found = new Map();
    for (const row of rows) {
      if (projectKey !== null && row.projectKey !== projectKey) continue;
      const match = matchFields(
        {
          name: { text: row.name, weight: 3 },
          project: { text: row.project, weight: 2 },
          worktree: { text: row.worktree, weight: 1 },
          branch: { text: row.branch, weight: 1 },
        },
        query,
      );
      if (match) found.set(row, match);
    }
    return found;
  }

  function countMarks(rows) {
    const counts = { need: 0, unread: 0, work: 0, idle: 0, closed: 0 };
    for (const row of rows) counts[markOf(row)]++;
    return counts;
  }

  // Newest work first.
  function projectsOf(rows, now) {
    const byKey = new Map();
    for (const row of rows) {
      const p = byKey.get(row.projectKey);
      if (p) p.rows.push(row);
      else byKey.set(row.projectKey, { key: row.projectKey, name: row.project, rows: [row] });
    }
    return [...byKey.values()]
      .map((p) => ({ ...p, at: Math.max(...p.rows.map((r) => r.at)), marks: countMarks(p.rows) }))
      .map((p) => ({ ...p, quiet: now - p.at > WEEK_MS }))
      .sort((a, b) => b.at - a.at);
  }

  return { markOf, canSnooze, isSnoozed, groupRows, matchRows, countMarks, projectsOf };
})();

if (typeof module === 'object' && module.exports) module.exports = inbox;
