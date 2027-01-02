'use strict';

// The panes that run a block of the terminal backend (lib/terminal-backends.js). Such a pane is a shell pane with a
// `block`, the type; `parent` is the target of the pane whose block opened it.

const { httpError } = require('./http-error');

const PANE_FIELDS = new Set(['target', 'base', 'title', 'kind', 'show', 'block']);

/**
 * @param {object} o
 * @param {object} o.panes  the pane store
 * @param {object} o.terminal  the terminal client
 * @param {(sessionId: string, id: string, beside: string) => void} o.placeBeside
 * @param {(event: object) => void} o.broadcast
 */
function createBlockPanes({ panes, terminal, placeBeside, broadcast }) {
  // The request needs no token, so it names only the type: with options, a local program could plant a command or
  // an open port in a pane.
  async function resolve(body) {
    const extra = Object.keys(body).find((k) => !PANE_FIELDS.has(k));
    if (extra) throw httpError(400, `A block pane takes no ${extra}`, 'bad_block');
    const list = await terminal.blockTypes().catch((e) => {
      throw httpError(503, e.message, 'no_blocks');
    });
    if (!list) throw httpError(409, 'No terminal backend that runs blocks is on', 'no_blocks');
    const known = list.types.find((t) => t.type === body.block);
    if (!known) throw httpError(400, `Unknown block: ${body.block}`, 'bad_block');
    return { block: known.type, title: known.title };
  }

  const EVENTS = {
    opened({ id, parent, type, title, beside, focus }) {
      try {
        const family = panes.blockFamily(parent);
        if (!family) throw new Error('its pane is gone');
        const { sessionId } = family;
        const near = beside && family.panes.find((p) => p.target === beside);
        const { cwd } = near || family.panes[0];
        const { pane } = panes.add(sessionId, { kind: 'shell', target: id, title: title || type, cwd, block: type, parent, apart: !near, autoTitle: true });
        if (near) placeBeside(sessionId, pane.id, near.id);
        if (!near && !focus) return;
        const from = focus ? family.panes.map((p) => p.id) : [];
        broadcast({ type: 'pane:show', sessionId, paneId: pane.id, title: pane.title, beside: near?.id, from });
      } catch (e) {
        console.log(`No tab for the block ${type}: ${e.message}`);
        end({ target: id, parent });
      }
    },
    closed({ id }) {
      const pane = panes.shellPane(id);
      if (pane) panes.remove(pane.sessionId, pane.id);
    },
    title({ id, title }) {
      const pane = panes.shellPane(id);
      if (title && pane) panes.rename(pane.sessionId, pane.id, title, { auto: true });
    },
  };

  function end({ target, parent }) {
    return terminal.endBlock({ id: target, parent }).catch(() => {});
  }

  return {
    resolve,
    end,
    onEvent: (event) => EVENTS[event.t]?.(event),
    blockOf(id) {
      const pane = panes.shellPane(id);
      return pane?.block ? { type: pane.block, parent: pane.parent } : null;
    },
  };
}

module.exports = { createBlockPanes };
