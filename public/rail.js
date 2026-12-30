// What the rail and its panel hold, apart from the page. Each owner (a terminal, or a session that has none) has one record:
// `{open, last, collapsed, expanded, docked, away, post, marked}`. `open` is the item in the panel, RAIL_CARD, the id of an
// add-on or null, and `last` the item last on screen. The rest is the show card's view: its flags, the id of the
// selected post, and the posts not seen yet as {id: 'new' | 'updated'}. `away`: the user opened the card on a tab without the
// terminal, so while it floats it shows on these tabs too.

const RAIL_CARD = 'show';
const CARD_FLAGS = ['collapsed', 'expanded', 'docked', 'away'];
const SESSION_OWNER = 's:';
const SESSION_RAILS_MAX = 100;

const newRail = () => ({ open: RAIL_CARD, collapsed: true });
const isAddonOpen = (rail) => !!rail.open && rail.open !== RAIL_CARD;

// Always the same keys in the same order, so two records with the same content are the same JSON.
function cleanRail(rail) {
  const next = { open: rail.open ?? null };
  if (rail.last) next.last = rail.last;
  for (const flag of CARD_FLAGS) if (rail[flag]) next[flag] = true;
  if (rail.post) next.post = rail.post;
  if (Object.keys(rail.marked ?? {}).length) next.marked = { ...rail.marked };
  return next;
}

// Before cck 7.49 the card's view, the open add-on and the last item were three maps. The oldest views are a string.
function railsFromMaps(views, addons, last) {
  const rails = {};
  for (const tid of new Set([views, addons, last].flatMap(Object.keys))) {
    const view = typeof views[tid] === 'string' ? { [views[tid]]: true } : (views[tid] ?? newRail());
    rails[tid] = cleanRail({ ...view, open: addons[tid] ?? (view.closed ? null : RAIL_CARD), last: last[tid] });
  }
  return rails;
}

const sessionOwner = (sid) => SESSION_OWNER + sid;
const isSessionOwner = (owner) => owner.startsWith(SESSION_OWNER);

// A session keeps its add-on when its terminal ends or starts. The show card stays with the terminal.
const addonsOfRail = ({ open, last }) => ({
  open: open === RAIL_CARD ? null : open,
  last: last === RAIL_CARD ? null : last,
});

// The oldest records of sessions over the limit. No list tells which of these sessions are gone.
const staleSessionRails = (rails) => Object.keys(rails).filter(isSessionOwner).slice(0, -SESSION_RAILS_MAX);

const railItems = (ids, hasCard) => (hasCard ? [RAIL_CARD, ...ids] : ids);

// The item in the panel: an add-on that was removed, or a card with no posts, shows nothing.
const shownItem = (rail, items) => (items.includes(rail.open) ? rail.open : null);

const itemToFocus = (rail, items) => (items.includes(rail.last) ? rail.last : (items[0] ?? null));

// The user asks for a panel, so an add-on comes before a card that was never on screen.
const itemToPeek = (rail, items) =>
  items.includes(rail.last) ? rail.last : (items.find((id) => id !== RAIL_CARD) ?? items[0] ?? null);

// With nothing in the panel, down starts at the first item and up at the last.
function stepItem(items, current, dir) {
  const i = items.indexOf(current);
  return items[i < 0 ? (dir > 0 ? 0 : items.length - 1) : (i + dir + items.length) % items.length] ?? null;
}

if (typeof module === 'object' && module.exports) {
  module.exports = {
    RAIL_CARD,
    CARD_FLAGS,
    newRail,
    isAddonOpen,
    cleanRail,
    railsFromMaps,
    sessionOwner,
    isSessionOwner,
    addonsOfRail,
    staleSessionRails,
    railItems,
    shownItem,
    itemToFocus,
    itemToPeek,
    stepItem,
  };
}
