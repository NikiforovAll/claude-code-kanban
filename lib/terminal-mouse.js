// SerializeAddon restores the mouse mode but not its encoding, so after a viewer attached again the wheel and
// clicks went out in the X10 form, which Claude's full-screen mode does not read. xterm's public API has no
// encoding: `coreMouseService` is an internal of the pinned @xterm/headless. test/terminal-mouse.test.js guards it.
const ENCODINGS = { SGR: '\x1b[?1006h', SGR_PIXELS: '\x1b[?1016h' };

const mouseEncoding = (term) => ENCODINGS[term._core.coreMouseService?.activeEncoding] || '';

module.exports = { mouseEncoding };
