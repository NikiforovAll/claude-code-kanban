const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { Terminal } = require('@xterm/headless');
const { SerializeAddon } = require('@xterm/addon-serialize');
const { mouseEncoding } = require('../lib/terminal-mouse');

const make = () => new Terminal({ cols: 40, rows: 6, allowProposedApi: true });
const write = (term, text) => new Promise((r) => term.write(text, r));

describe('mouse encoding in the copy of a terminal', () => {
  for (const [name, set] of [['SGR', '\x1b[?1006h'], ['SGR_PIXELS', '\x1b[?1016h'], ['DEFAULT', '']]) {
    it(`restores ${name}`, async () => {
      const term = make();
      const addon = new SerializeAddon();
      addon.activate(term);
      await write(term, `\x1b[?1049h\x1b[?1003h${set}`);
      const copy = make();
      await write(copy, addon.serialize() + mouseEncoding(term));
      assert.equal(copy.modes.mouseTrackingMode, 'any');
      assert.equal(copy._core.coreMouseService.activeEncoding, name);
    });
  }
});
