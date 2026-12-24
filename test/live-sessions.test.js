const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { noteReplacedSessions, readRegistry, readLiveSessions, registryStates } = require('../lib/live-sessions');

describe('registryStates', () => {
  const NOW = 1e12;
  const HOUR = 3600 * 1000;
  const entry = (o) => ({ sessionId: 'a', pid: 1, status: 'busy', statusUpdatedAt: NOW, ...o });
  const state = (entries, alive = () => true) => registryStates(entries, NOW, alive).get('a');

  it('takes busy only from a live process with a fresh status', () => {
    assert.equal(state([entry()]), 'busy');
    assert.equal(state([entry()], () => false), undefined);
    assert.equal(state([entry({ statusUpdatedAt: NOW - 11 * HOUR })]), 'busy');
    assert.equal(state([entry({ statusUpdatedAt: NOW - 13 * HOUR })]), undefined);
    assert.equal(state([entry({ statusUpdatedAt: null })]), undefined);
    assert.equal(state([entry({ pid: null })]), undefined);
  });

  it('lets busy win over idle in either order', () => {
    const idle = entry({ pid: 2, status: 'idle' });
    assert.equal(state([entry(), idle]), 'busy');
    assert.equal(state([idle, entry()]), 'busy');
    assert.equal(state([idle, entry()], (pid) => pid === 2), 'idle');
  });

  it('gives no verdict for another status', () => {
    assert.equal(state([entry({ status: 'waiting' })]), undefined);
    assert.equal(state([entry({ status: null })]), undefined);
  });

  it('probes only busy processes', () => {
    const probed = [];
    state([entry({ status: 'idle' }), entry({ pid: 5 })], (pid) => probed.push(pid));
    assert.deepEqual(probed, [5]);
  });
});

describe('readRegistry', () => {
  it('keeps background sessions, which readLiveSessions leaves out', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-registry-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, '1.json'), JSON.stringify({ sessionId: 'a', pid: 1, kind: 'interactive' }));
    fs.writeFileSync(path.join(dir, '2.json'), JSON.stringify({ sessionId: 'b', pid: 2, kind: 'bg', status: 'busy' }));
    fs.writeFileSync(path.join(dir, '3.json'), '{');
    assert.deepEqual(readRegistry(dir).map((s) => s.sessionId).sort(), ['a', 'b']);
    assert.deepEqual(readLiveSessions(dir).map((s) => s.sessionId), ['a']);
  });
});

describe('noteReplacedSessions', () => {
  const TTL = 1000;

  it('marks the id a pid held before /clear', () => {
    const replaced = new Map();
    noteReplacedSessions(null, [{ pid: 7, sessionId: 'a' }], replaced, 0, TTL);
    assert.equal(replaced.size, 0);
    noteReplacedSessions([{ pid: 7, sessionId: 'a' }], [{ pid: 7, sessionId: 'b' }], replaced, 10, TTL);
    assert.deepEqual([...replaced], [['a', 10]]);
  });

  it('ignores an exit and a new process', () => {
    const replaced = new Map();
    noteReplacedSessions([{ pid: 7, sessionId: 'a' }], [{ pid: 8, sessionId: 'b' }], replaced, 10, TTL);
    assert.equal(replaced.size, 0);
  });

  it('clears an id that is live again, and one older than the ttl', () => {
    const replaced = new Map([['a', 0], ['old', 0]]);
    noteReplacedSessions([], [{ pid: 9, sessionId: 'a' }], replaced, TTL + 1, TTL);
    assert.equal(replaced.size, 0);
  });
});
