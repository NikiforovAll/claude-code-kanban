// SerializeAddon drops OSC 8 links, so a named link was plain text after a viewer attached again.
// It writes each cell as `getChars()`, so the cell at each edge of a link carries the open or close
// sequence there. xterm's public API has no links: `_line._extendedAttrs`, `extended.urlId` and
// `_oscLinkService` are internals of the pinned @xterm/headless. test/terminal-links.test.js guards them.
const CLOSE = '\x1b]8;;\x1b\\';

const urlIdOf = (cell) => (cell?.hasExtendedAttrs() && cell.getChars() ? cell.extended.urlId : 0);

function withLinks(term) {
  const wrapLine = (buffer, line, probe) => {
    const urlIdAt = (col) => urlIdOf(line.getCell(col, probe));
    const before = (col) => (line.getCell(col - 1, probe)?.getWidth() === 0 ? col - 2 : col - 1);
    return Object.create(line, {
      getCell: {
        value: (col, into) => {
          const cell = line.getCell(col, into);
          const id = urlIdOf(cell);
          const link = id && term._core._oscLinkService.getLinkData(id);
          if (!link) return cell;
          const open = urlIdAt(before(col)) === id ? '' : `\x1b]8;${link.id ? `id=${link.id}` : ''};${link.uri}\x1b\\`;
          const close = urlIdAt(col + cell.getWidth()) === id ? '' : CLOSE;
          if (!open && !close) return cell;
          // `into` is used again for the next cells, so it must not keep these characters.
          const chars = cell.getChars();
          const edge = line.getCell(col, buffer.getNullCell());
          edge.getChars = () => open + chars + close;
          return edge;
        },
      },
    });
  };

  const wrapBuffer = (buffer) => {
    const probe = buffer.getNullCell();
    return Object.create(buffer, {
      getLine: {
        value: (row) => {
          const line = buffer.getLine(row);
          const hasLink = line && Object.values(line._line._extendedAttrs).some((a) => a?.urlId);
          return hasLink ? wrapLine(buffer, line, probe) : line;
        },
      },
    });
  };

  const buffers = Object.create(term.buffer, {
    normal: { get: () => wrapBuffer(term.buffer.normal) },
    alternate: { get: () => wrapBuffer(term.buffer.alternate) },
  });
  return Object.create(term, { buffer: { value: buffers } });
}

module.exports = { withLinks };
