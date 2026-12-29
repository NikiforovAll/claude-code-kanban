const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { Terminal } = require('@xterm/headless');
const { SerializeAddon } = require('@xterm/addon-serialize');
const { withLinks } = require('../lib/terminal-links');

const make = (opts) => new Terminal({ cols: 40, rows: 6, allowProposedApi: true, ...opts });
const write = (term, text) => new Promise((r) => term.write(text, r));
const link = (uri, text) => `\x1b]8;;${uri}\x07${text}\x1b]8;;\x07`;

function snapshot(term) {
  const addon = new SerializeAddon();
  addon.activate(withLinks(term));
  return addon.serialize();
}

function read(term) {
  const buf = term.buffer.active;
  return Array.from({ length: buf.length }, (_, y) => {
    const line = buf.getLine(y);
    const uris = [];
    for (let x = 0; x < line.length; x++) {
      const cell = line.getCell(x);
      const id = cell.hasExtendedAttrs() && cell.getChars() ? cell.extended.urlId : 0;
      uris.push(id ? term._core._oscLinkService.getLinkData(id).uri : '');
    }
    return { text: line.translateToString(), uris };
  });
}

async function roundTrip(text, opts) {
  const from = make(opts);
  await write(from, text);
  const to = make(opts);
  await write(to, snapshot(from));
  assert.deepEqual(read(to), read(from));
  assert.equal(to.buffer.active.cursorX, from.buffer.active.cursorX);
  assert.equal(to.buffer.active.cursorY, from.buffer.active.cursorY);
  return read(to);
}

describe('links in a terminal snapshot', () => {
  it('keeps the address, and does not spread it to the text around', async () => {
    const [row] = await roundTrip(`see ${link('http://a/s/1', 'worker')} now`);
    assert.deepEqual([row.uris[3], row.uris[4], row.uris[9], row.uris[10]], ['', 'http://a/s/1', 'http://a/s/1', '']);
  });

  it('keeps two links that touch, a link before empty cells, and a styled one', async () => {
    await roundTrip(`${link('http://a/1', 'one')}${link('http://a/2', 'two')}\r\n\x1b[1;34m${link('http://a/3', 'three')}\x1b[0m\r\nplain`);
  });

  it('keeps a link over a line wrap, with wide characters', async () => {
    await roundTrip(`${'x'.repeat(35)}${link('http://a/1', 'long name')}\r\n${link('http://a/2', '日本')}z\r\n${'x'.repeat(39)}${link('http://a/3', '日本')}`);
  });

  it('keeps links in the scrollback and on the alternate screen', async () => {
    await roundTrip(`${link('http://a/1', 'old')}\r\n${'line\r\n'.repeat(12)}`);
    await roundTrip(`${link('http://a/1', 'main')}\x1b[?1049h\x1b[H${link('http://a/2', 'alt')}`);
  });

  it('gives the same bytes as the addon alone when there is no link', async () => {
    const term = make();
    await write(term, '\x1b[31mred\x1b[0m plain\r\n\x1b[4mline\x1b[0m\r\n日本');
    const addon = new SerializeAddon();
    addon.activate(term);
    assert.equal(snapshot(term), addon.serialize());
  });
});
