'use strict';

// Reads claude's prompt box from a headless xterm: a rule line, `❯` (or `!` in shell mode) at the
// left edge, the text with its other lines indented, and a rule line.
// Checked against Claude Code 2.1.358.
const RULE = /^─{3,}/;
const PROMPT = /^[❯!](?=\s|$)/;
const TEXT_COL = 2;

// 'empty', 'text', or null when no whole prompt box is on the screen (a dialog, a menu, a very tall draft).
// Shell mode counts as text: a paste there would run as a command.
function promptBoxState(term) {
  const buf = term.buffer.active;
  const lines = Array.from({ length: term.rows }, (_, y) => buf.getLine(buf.viewportY + y));
  const texts = lines.map((l) => l?.translateToString(true) ?? '');
  const first = texts.findLastIndex((t, y) => PROMPT.test(t) && RULE.test(texts[y - 1] ?? ''));
  if (first < 0) return null;
  const end = texts.findIndex((t, y) => y > first && RULE.test(t));
  if (end < 0) return null;
  if (texts[first].startsWith('!')) return 'text';

  // Placeholders and suggestions are dim. The cursor is an inverse cell, and it covers their first letter.
  let coveredLetter = false;
  let dim = false;
  for (let y = first; y < end; y++) {
    for (let x = TEXT_COL; x < term.cols; x++) {
      const cell = lines[y].getCell(x);
      const blank = !cell.getChars().trim();
      if (cell.isInverse()) {
        if (y > first || x > TEXT_COL) return 'text';
        coveredLetter = !blank;
      } else if (!blank) {
        if (!cell.isDim()) return 'text';
        dim = true;
      }
    }
  }
  return coveredLetter && !dim ? 'text' : 'empty';
}

module.exports = { promptBoxState };
