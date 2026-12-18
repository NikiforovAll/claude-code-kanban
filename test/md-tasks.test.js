const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { taskOffsets, setTask } = require('../lib/md-tasks');

describe('setTask', () => {
  it('checks and clears the item at the index and leaves the rest of the file', () => {
    const text = '# Plan\r\n\r\n- [ ] one\r\n- [x] two\r\n  1. [ ] three\r\n';
    assert.equal(setTask(text, 0, 3, true), text.replace('[ ] one', '[x] one'));
    assert.equal(setTask(text, 1, 3, false), text.replace('[x] two', '[ ] two'));
    assert.equal(setTask(text, 2, 3, true), text.replace('[ ] three', '[x] three'));
  });

  it('returns the same text when the item already has the state', () => {
    const text = '* [X] done\n';
    assert.equal(setTask(text, 0, 1, true), text);
  });

  it('skips fenced code, plain brackets and an item with no text', () => {
    const text = ['- [ ] real', '```md', '- [ ] in code', '```', '~~~~', '```', '- [ ] in code', '~~~~', '- [ ]', '[ ] no list', '> - [ ] quoted'].join('\n');
    assert.equal(taskOffsets(text).length, 2);
    assert.equal(setTask(text, 1, 2, true), text.replace('> - [ ] quoted', '> - [x] quoted'));
  });

  it('changes nothing when the count or the index does not fit the file', () => {
    const text = '- [ ] one\n- [ ] two\n';
    assert.equal(setTask(text, 0, 3, true), null);
    assert.equal(setTask(text, 2, 2, true), null);
    assert.equal(setTask(text, -1, 2, true), null);
    assert.equal(setTask(text, '0', 2, true), null);
  });
});
