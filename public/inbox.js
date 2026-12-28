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

  // A reply sent from the Inbox answers the last reply on file until the session writes a new one.
  const isSent = (row) =>
    row.sent !== undefined && finished(row) && row.reply !== undefined && (row.reply?.id ?? null) === row.sent;

  // A question counts only while the session rests: a working one has moved on, and an unread one
  // is new to the user whatever it says.
  const rests = (row) => row.state === 'idle' || row.state === 'closed';
  const finished = (row) => rests(row) || row.state === 'unread';
  const restsOnAsk = (row) => rests(row) && row.reply?.kind === 'ask' && !isSent(row);

  function markOf(row) {
    if (isSent(row)) return 'work';
    return isMarked(row) || (restsOnAsk(row) && !isSnoozed(row)) ? 'need' : row.state;
  }

  // The user's word on the last reply: a snoozed question does not wait, and a marked reply waits
  // whatever it says. The choice holds for one reply: the next one has another id.
  const canSwitch = (row) => finished(row) && !isSent(row) && !!row.reply?.id;
  const isSnoozed = (row) => canSwitch(row) && restsOnAsk(row) && row.choice === row.reply.id;
  const isMarked = (row) => canSwitch(row) && row.choice === markId(row.reply);

  // An answer ends a mark also when no new reply follows, as after an interrupt.
  const markId = (reply) => `marked:${reply.id}${reply.answered ? ':answered' : ''}`;

  // What the key does to the row now: 'snooze' and 'unmark' stop the wait, 'wake' and 'mark' start it. Null for none.
  function switchOf(row) {
    if (!canSwitch(row)) return null;
    if (markOf(row) === 'need') return restsOnAsk(row) ? 'snooze' : 'unmark';
    return isSnoozed(row) ? 'wake' : 'mark';
  }

  // Whether the count must know the last reply. An unread session waits only by the user's choice.
  const needsReply = (row) => rests(row) || (row.state === 'unread' && row.choice !== undefined);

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
  function matchRows(rows, query) {
    const found = new Map();
    for (const row of rows) {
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

  // The next session that waits, below the given one first. Null when none does.
  function nextWaiting(rows, id) {
    const at = rows.findIndex((r) => r.id === id);
    return [...rows.slice(at + 1), ...rows.slice(0, Math.max(at, 0))].find((r) => markOf(r) === 'need') ?? null;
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
      .map((p) => ({ ...p, at: Math.max(...p.rows.map((r) => r.at)) }))
      .map((p) => ({ ...p, quiet: now - p.at > WEEK_MS }))
      .sort((a, b) => b.at - a.at);
  }

  return {
    isSent,
    nextWaiting,
    markOf,
    isSnoozed,
    isMarked,
    markId,
    switchOf,
    needsReply,
    groupRows,
    matchRows,
    countMarks,
    projectsOf,
  };
})();

if (typeof module === 'object' && module.exports) module.exports = inbox;
