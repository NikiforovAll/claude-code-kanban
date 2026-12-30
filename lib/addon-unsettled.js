// How many items of an add-on wait for the user, for one session and one add-on. The add-on's own server counts them:
// after each write of the record (lib/addon-relay.js) the board posts it `{sessionId, record}` on the path that the
// contract names in `unsettled`, and it answers `{"count": n}`. The board only keeps the number.

const path = require('node:path');
const { readFileSync } = require('node:fs');
const { sampleUrl, addressOf } = require('./addon-address');
const { isObject } = require('./addon-contract');
const { writeJsonAtomic } = require('./write-json-atomic');

const MAX_COUNT = 999;
const ANSWER_MS = 5000;

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(ANSWER_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * @param {object} o
 * @param {string} o.dir the folder of the relay records: `<session id>/unsettled.json` has the numbers of the session, so
 *   they expire with the records
 * @param {(sessionId: string, addonId: string) => {entry: object, path: string}|null} o.sourceOf the store entry and the
 *   path to ask, null for an add-on that gives no number
 * @param {(entry: object) => Promise<{state: string, error?: string}>} o.ensure the runner's: it starts the server, and
 *   refuses a port that another program has
 * @param {(change: {sessionId: string, addonId: string, count: number}) => void} [o.onChange] after each answer
 */
function createAddonUnsettled({ dir, sourceOf, ensure, post = postJson, onChange = () => {}, log = console.warn }) {
  // One question at a time for each record. A write during it leaves its record in `next`.
  const asking = new Map();
  const fileOf = (sessionId) => path.join(dir, sessionId, 'unsettled.json');

  function read(sessionId) {
    try {
      const saved = JSON.parse(readFileSync(fileOf(sessionId), 'utf8'));
      return isObject(saved) ? saved : {};
    } catch {
      return {};
    }
  }

  function save(sessionId, addonId, { addedAt, rev }, count) {
    const saved = read(sessionId);
    const last = saved[addonId];
    // Another board on the config dir can have the answer for a later write.
    if (last?.addedAt === addedAt && last.rev > rev) return;
    writeJsonAtomic(fileOf(sessionId), { ...saved, [addonId]: { addedAt, rev, count } });
    onChange({ sessionId, addonId, count });
  }

  async function ask(sessionId, { entry, path: route }, record) {
    const { state, error } = await ensure(entry);
    if (state !== 'up') throw new Error(error || 'it has no run command');
    const count = (await post(new URL(route, sampleUrl(addressOf(entry))).href, { sessionId, record }))?.count;
    if (!Number.isInteger(count) || count < 0) throw new Error('the answer has no count that is a whole number from 0 up');
    return Math.min(count, MAX_COUNT);
  }

  /** Asks for the number of a record that was just written. It never rejects: without an answer the last number stays. */
  async function update(sessionId, addonId, record, { reset = false } = {}) {
    const key = `${sessionId}/${addonId}`;
    const running = asking.get(key);
    if (running) {
      running.next = { record, reset: reset || !!running.next?.reset };
      return;
    }
    const turn = { next: { record, reset } };
    asking.set(key, turn);
    while (turn.next) {
      const now = turn.next;
      turn.next = null;
      try {
        const source = sourceOf(sessionId, addonId);
        if (!source) continue;
        if (now.reset && read(sessionId)[addonId]?.count) save(sessionId, addonId, now.record, 0);
        const count = await ask(sessionId, source, now.record);
        if (!turn.next) save(sessionId, addonId, now.record, count);
      } catch (e) {
        log(`[addons] ${addonId}: the number of unsettled items stays as it was, ${e.cause?.code || e.message}`);
      }
    }
    asking.delete(key);
  }

  /** The numbers of a session as `{<add-on id>: count}`, for the `entries` that still give one. One small file is read. */
  function counts(sessionId, entries) {
    const saved = read(sessionId);
    return Object.fromEntries(
      entries.filter(({ id, addedAt }) => saved[id]?.addedAt === addedAt && sourceOf(sessionId, id)).map(({ id }) => [id, saved[id].count]),
    );
  }

  return { update, counts };
}

module.exports = { createAddonUnsettled, MAX_COUNT };
