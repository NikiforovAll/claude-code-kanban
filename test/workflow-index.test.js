const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildWorkflowIndex, parseWorkflowRecord } = require('../lib/workflow-index');

const SCRIPT_ONLY = '11111111-1111-4111-8111-111111111111';
const RECORD_ONLY = '22222222-2222-4222-8222-222222222222';
const RUNNING = '33333333-3333-4333-8333-333333333333';
const SPLIT = '44444444-4444-4444-8444-444444444444';
const NONE = '55555555-5555-4555-8555-555555555555';

function put(root, rel, text = '') {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

describe('buildWorkflowIndex', () => {
  let root;
  let index;

  before(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-wf-index-'));
    put(root, `proj-a/${SCRIPT_ONLY}/workflows/scripts/brief-wf_aaa-1.js`);
    put(root, `proj-a/${RECORD_ONLY}/workflows/wf_bbb-2.json`, '{}');
    put(root, `proj-a/${RECORD_ONLY}/workflows/notes.json`, '{}');
    put(root, `proj-a/${RECORD_ONLY}/workflows/wf_..json`, '{}');
    put(root, `proj-a/${RUNNING}/subagents/workflows/wf_ccc-3/journal.jsonl`);
    put(root, `proj-a/${RUNNING}/subagents/workflows/tmp/journal.jsonl`);
    put(root, `proj-a/${SPLIT}/workflows/scripts/review-wf_ddd-4.js`);
    put(root, `proj-a/${SPLIT}/workflows/wf_ddd-4.json`, '{}');
    put(root, `proj-b/${SPLIT}/subagents/workflows/wf_ddd-4/journal.jsonl`);
    put(root, `proj-a/${NONE}/subagents/agent-a1.jsonl`);
    put(root, `proj-a/not-a-session/workflows/wf_eee-5.json`, '{}');
    index = buildWorkflowIndex(root);
  });

  after(() => fs.rmSync(root, { recursive: true, force: true }));

  it('lists a run that has only a script file', () => {
    const [run] = index.get(SCRIPT_ONLY);
    assert.equal(index.get(SCRIPT_ONLY).length, 1);
    assert.equal(run.id, 'wf_aaa-1');
    assert.equal(run.name, 'brief');
    assert.ok(run.path.endsWith('brief-wf_aaa-1.js'));
    assert.equal(run.recordPath, null);
    assert.equal(run.runDir, null);
    assert.ok(run.mtimeMs > 0);
  });

  it('lists a run that has only a run record, and skips other files', () => {
    const runs = index.get(RECORD_ONLY);
    assert.deepEqual(
      runs.map((r) => r.id),
      ['wf_bbb-2'],
    );
    assert.equal(runs[0].path, null);
    assert.equal(runs[0].name, 'wf_bbb-2');
    assert.ok(runs[0].recordPath.endsWith('wf_bbb-2.json'));
    assert.ok(runs[0].mtimeMs > 0);
  });

  it('lists a run that has only a run folder, and skips other folders', () => {
    const runs = index.get(RUNNING);
    assert.deepEqual(
      runs.map((r) => r.id),
      ['wf_ccc-3'],
    );
    assert.equal(runs[0].path, null);
    assert.equal(runs[0].recordPath, null);
    assert.ok(runs[0].runDir.endsWith('wf_ccc-3'));
    assert.ok(runs[0].mtimeMs > 0);
  });

  it('merges the traces of one run across project folders', () => {
    const runs = index.get(SPLIT);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].name, 'review');
    assert.ok(runs[0].path.includes('proj-a'));
    assert.ok(runs[0].recordPath.includes('proj-a'));
    assert.ok(runs[0].runDir.includes('proj-b'));
  });

  it('has no entry for a session without workflows or a folder that is not a session', () => {
    assert.equal(index.has(NONE), false);
    assert.equal(index.size, 4);
  });

  it('returns an empty index for a missing projects folder', () => {
    assert.equal(buildWorkflowIndex(path.join(root, 'missing')).size, 0);
  });
});

describe('parseWorkflowRecord', () => {
  const script = "export const meta = {\n  name: 'review',\n  description: 'Review it',\n  phases: [{ title: 'Review' }, { title: 'Verify', detail: 'check' }],\n}\n";

  it('takes the meta from the script the record holds', () => {
    const { script: kept, meta } = parseWorkflowRecord(JSON.stringify({ script, workflowName: 'other', result: { big: 1 } }));
    assert.equal(kept, script);
    assert.equal(meta.name, 'review');
    assert.equal(meta.description, 'Review it');
    assert.deepEqual(meta.phases, [
      { title: 'Review', detail: null },
      { title: 'Verify', detail: 'check' },
    ]);
  });

  it('falls back to the record fields when the script has no meta', () => {
    const { script: kept, meta } = parseWorkflowRecord(
      JSON.stringify({ workflowName: 'named', summary: 'What it did', phases: [{ title: 'One' }, { nope: 1 }, null] }),
    );
    assert.equal(kept, null);
    assert.equal(meta.name, 'named');
    assert.equal(meta.description, 'What it did');
    assert.deepEqual(meta.phases, [{ title: 'One', detail: null }]);
  });
});
