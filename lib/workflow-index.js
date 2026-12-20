'use strict';

const path = require('node:path');
const { readdirSync, statSync } = require('node:fs');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WF_ID_RE = /^wf_[a-z0-9-]+$/i;
const RECORD_RE = /^(wf_[a-z0-9-]+)\.json$/i;
const SCRIPT_RE = /^(.*)-(wf_[a-z0-9-]+)$/i;

function listDir(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function statOf(file) {
  try {
    return statSync(file);
  } catch {
    return null;
  }
}

// The Workflow tool leaves up to three traces of a run under a session dir:
//   workflows/scripts/<name>-<wf_id>.js   only when the script was passed inline
//   workflows/<wf_id>.json                the run record, written when the run ends
//   subagents/workflows/<wf_id>/          journal and agent transcripts, from launch
// A run started from a script path has no script file, and a run's traces can sit
// under different project dirs, so runs merge by session id and workflow id over
// the whole scan. No file content is read here.
function buildWorkflowIndex(projectsDir) {
  const bySession = new Map();
  const runOf = (sessionId, id) => {
    let runs = bySession.get(sessionId);
    if (!runs) {
      runs = new Map();
      bySession.set(sessionId, runs);
    }
    let run = runs.get(id);
    if (!run) {
      run = { id, name: id, path: null, recordPath: null, runDir: null, mtimeMs: 0 };
      runs.set(id, run);
    }
    return run;
  };

  for (const proj of listDir(projectsDir)) {
    if (!proj.isDirectory()) continue;
    const projPath = path.join(projectsDir, proj.name);
    for (const sess of listDir(projPath)) {
      if (!sess.isDirectory() || !UUID_RE.test(sess.name)) continue;
      const sessionDir = path.join(projPath, sess.name);
      const workflowsDir = path.join(sessionDir, 'workflows');

      for (const entry of listDir(workflowsDir)) {
        if (entry.isDirectory() && entry.name === 'scripts') {
          const scriptsDir = path.join(workflowsDir, 'scripts');
          for (const f of listDir(scriptsDir)) {
            if (!f.isFile() || !f.name.endsWith('.js')) continue;
            const base = f.name.slice(0, -3);
            const m = base.match(SCRIPT_RE);
            const run = runOf(sess.name, m ? m[2] : base);
            run.name = m ? m[1] : base;
            run.path = path.join(scriptsDir, f.name);
            run.mtimeMs ||= statOf(run.path)?.mtimeMs || 0;
          }
          continue;
        }
        const m = entry.isFile() && entry.name.match(RECORD_RE);
        if (!m) continue;
        const run = runOf(sess.name, m[1]);
        run.recordPath = path.join(workflowsDir, entry.name);
      }

      const runsDir = path.join(sessionDir, 'subagents', 'workflows');
      for (const entry of listDir(runsDir)) {
        if (!entry.isDirectory() || !WF_ID_RE.test(entry.name)) continue;
        const run = runOf(sess.name, entry.name);
        run.runDir = path.join(runsDir, entry.name);
        const st = statOf(run.runDir);
        // Launch time first, so a long run is not pushed down the list by short
        // runs that ended after it started. The record's time is the end time.
        run.mtimeMs = st?.birthtimeMs || run.mtimeMs || st?.mtimeMs || 0;
      }
    }
  }

  const index = new Map();
  for (const [sessionId, runs] of bySession) {
    for (const run of runs.values()) {
      if (!run.mtimeMs && run.recordPath) run.mtimeMs = statOf(run.recordPath)?.mtimeMs || 0;
    }
    index.set(sessionId, [...runs.values()]);
  }
  return index;
}

// meta.phases and meta.name/description are pure literals per the Workflow tool
// contract, so pull them by regex rather than executing the untrusted script.
// name/description take the first match (the meta block is at the top of the file).
// Pull a quoted string value for `key` out of `src` (matches ', ", or `).
function matchStr(src, key) {
  const m = src.match(new RegExp(`${key}\\s*:\\s*(['"\`])([\\s\\S]*?)\\1`));
  return m ? m[2] : null;
}

function parseWorkflowMeta(source) {
  const meta = { name: matchStr(source, 'name'), description: matchStr(source, 'description'), phases: [] };
  const phasesM = source.match(/phases\s*:\s*\[([\s\S]*?)\]/);
  if (phasesM) {
    for (const m of phasesM[1].matchAll(/\{[\s\S]*?\}/g)) {
      const title = matchStr(m[0], 'title');
      if (title) meta.phases.push({ title, detail: matchStr(m[0], 'detail') });
    }
  }
  return meta;
}

// Keeps the script and its meta only: the record also holds the run's result and logs.
function parseWorkflowRecord(text) {
  const record = JSON.parse(text);
  const script = typeof record.script === 'string' ? record.script : null;
  const meta = parseWorkflowMeta(script || '');
  if (!meta.name && typeof record.workflowName === 'string') meta.name = record.workflowName;
  if (!meta.description && typeof record.summary === 'string') meta.description = record.summary;
  if (!meta.phases.length && Array.isArray(record.phases)) {
    meta.phases = record.phases
      .filter((p) => p && typeof p.title === 'string')
      .map((p) => ({ title: p.title, detail: typeof p.detail === 'string' ? p.detail : null }));
  }
  return { script, meta };
}

module.exports = { buildWorkflowIndex, parseWorkflowMeta, parseWorkflowRecord };
