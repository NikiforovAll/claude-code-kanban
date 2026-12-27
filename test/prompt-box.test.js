const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { Terminal } = require('@xterm/headless');
const { promptBoxState } = require('../lib/prompt-box');

const RULE = '─'.repeat(40);
const CURSOR = '\x1b[7m \x1b[27m';
const on = (c) => `\x1b[7m${c}\x1b[27m`;
const dim = (t) => `\x1b[2m${t}\x1b[22m`;
const box = (...lines) => ['Claude said something.', RULE, ...lines, RULE, '  ? for shortcuts'];

async function stateOf(lines, rows = 12) {
  const term = new Terminal({ cols: 40, rows, allowProposedApi: true });
  await new Promise((r) => term.write(lines.join('\r\n'), r));
  return promptBoxState(term);
}

describe('promptBoxState', () => {
  it('reads a box with no text of the user as empty', async () => {
    assert.equal(await stateOf(box(`❯ ${CURSOR}`)), 'empty');
    assert.equal(await stateOf(box('❯')), 'empty');
    assert.equal(await stateOf(box(`❯ ${on('r')}${dim('un the tests')}`)), 'empty');
    assert.equal(await stateOf(box(`❯ ${dim('Press up to edit queued messages')}`)), 'empty');
    assert.equal(await stateOf(box(`❯ ${on('T')}${dim('ry a long suggestion that')}`, `  ${dim('wraps')}`)), 'empty');
  });

  it('finds text wherever the cursor is', async () => {
    for (const lines of [
      [`❯ hello${CURSOR}`],
      [`❯ ${on('h')}ello`],
      [`❯ ${on('h')}`],
      ['❯ hello'],
      [`❯ /he${CURSOR}`],
      [`❯ /he${on('l')}${dim('p')}`],
      [`❯ [Pasted text #1 +39 lines]${CURSOR}`],
      ['❯ first', `  second${CURSOR}`],
      ['❯', `  second${CURSOR}`],
      ['❯', `  ${CURSOR}`],
      [`❯   ${CURSOR}`],
    ])
      assert.equal(await stateOf(box(...lines)), 'text', JSON.stringify(lines));
  });

  it('counts shell mode as text', async () => {
    assert.equal(await stateOf(box(`! ${CURSOR}`)), 'text');
    assert.equal(await stateOf(box(`! ls${CURSOR}`)), 'text');
  });

  it('is null with no whole box on the screen', async () => {
    assert.equal(await stateOf(['Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ' esc to cancel']), null);
    assert.equal(await stateOf([RULE, ' ❯ 1. Yes', '   2. No', RULE]), null);
    assert.equal(await stateOf(['❯ an earlier prompt', '', 'Its reply']), null);
    assert.equal(await stateOf(box('❯ row 0', ...Array.from({ length: 20 }, (_, i) => `  row ${i + 1}`))), null);
  });

  it('takes the box, not an earlier prompt or a menu row', async () => {
    assert.equal(await stateOf(['❯ an earlier prompt', '  ❯ /help', ...box(`❯ ${CURSOR}`)]), 'empty');
  });
});
