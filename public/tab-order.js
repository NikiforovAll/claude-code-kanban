// Loaded by the page as a plain script and by cli.js through require, so `pane move` starts from the row the user sees.

// An add-on goes after the nearest tab before it in the saved order that is still open, so a closed pane
// moves no add-on. One that is not in the order goes first. The panes keep the order of their layout.
function orderTabs(addons, panes, order) {
  const rest = new Map(addons.map((a) => [a.id, a]));
  const tabs = [...panes];
  let at = 0;
  for (const id of order) {
    const addon = rest.get(id);
    if (addon) {
      tabs.splice(at++, 0, addon);
      rest.delete(id);
    } else at = tabs.findIndex((t) => t.id === id) + 1 || at;
  }
  return [...rest.values(), ...tabs];
}

if (typeof module === 'object' && module.exports) module.exports = { orderTabs };
