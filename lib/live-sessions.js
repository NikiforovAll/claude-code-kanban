'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Claude Code's live-session registry: one <pid>.json per claude, `kind` interactive or bg.
function readRegistry(sessionsDir) {
  const sessions = [];
  let files;
  try {
    files = fs.readdirSync(sessionsDir).filter((f) => f.endsWith('.json'));
  } catch {
    return sessions;
  }
  for (const file of files) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(sessionsDir, file), 'utf8'));
      if (s?.sessionId) {
        sessions.push({ kind: s.kind || null, sessionId: s.sessionId, pid: s.pid || null, cwd: s.cwd || null, startedAt: s.startedAt || 0, status: s.status || null, statusUpdatedAt: s.statusUpdatedAt || null, name: s.name || null });
      }
    } catch { /* skip invalid */ }
  }
  return sessions;
}

const interactiveOnly = (entries) => entries.filter((s) => s.kind === 'interactive');
const readLiveSessions = (sessionsDir) => interactiveOnly(readRegistry(sessionsDir));

// EPERM means the process exists but belongs to someone else.
function isPidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// A registry file outlives a crashed claude, so the pid is probed rather than trusted.
function isSessionLive(sessions, sessionId, exceptPid = null) {
  return sessions.some((s) => {
    if (s.sessionId !== sessionId || !s.pid || s.pid === exceptPid) return false;
    return isPidAlive(s.pid);
  });
}

// After a crash the file keeps its last status and Windows can give the pid to another process.
const BUSY_MAX_AGE_MS = 12 * 60 * 60 * 1000;

// Session id -> 'busy' or 'idle'. Any other status is left out: the caller has no verdict to use.
function registryStates(entries, now, isAlive = isPidAlive) {
  const states = new Map();
  for (const s of entries) {
    if (s.status === 'busy') {
      if (s.pid && now - s.statusUpdatedAt <= BUSY_MAX_AGE_MS && isAlive(s.pid)) states.set(s.sessionId, 'busy');
    } else if (s.status === 'idle' && !states.has(s.sessionId)) {
      states.set(s.sessionId, 'idle');
    }
  }
  return states;
}

// /clear and /resume keep claude's process and registry file and swap its sessionId, so the id
// that pid held before is finished even though its transcript was written moments ago. `replaced`
// maps that id to when the swap was seen; an id that shows up live again leaves it.
function noteReplacedSessions(prev, next, replaced, now, ttlMs) {
  for (const [id, at] of replaced) if (now - at > ttlMs) replaced.delete(id);
  if (prev) {
    const byPid = new Map(next.filter((s) => s.pid).map((s) => [s.pid, s.sessionId]));
    for (const s of prev) {
      const id = s.pid && byPid.get(s.pid);
      if (id && id !== s.sessionId) replaced.set(s.sessionId, now);
    }
  }
  for (const s of next) replaced.delete(s.sessionId);
}

module.exports = { readRegistry, interactiveOnly, readLiveSessions, registryStates, isPidAlive, isSessionLive, noteReplacedSessions };
