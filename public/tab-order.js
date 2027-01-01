// The tab row of a session: `{order, groups, splits, closed}`, saved with its panes (lib/panes.js). Loaded by the page as a
// plain script and by the server through require, so a drag and `pane move` change the row by the same rules.
//
// `order` lists tab ids and is empty until a move. A group is `{id, name, color, ids}` and holds panes only; it shows at
// the place of its first tab. A split is `{l, r}`, and a tab is in one at most. With its tabs in two groups, `home` is
// the tab whose group the split shows in.
// `closed` lists the board and the add-ons that the user closed; they keep their place in `order`.
// `tabs` is what the session has now: `ids` in the default order, in `hidden` the ids with no tab on screen, which keep
// their place and their splits, and `idle` when its terminal does not run.

const PANE_GROUP_COLORS = ['blue', 'purple', 'teal', 'orange', 'yellow', 'pink', 'green', 'red'];
const PANE_GROUP_NAME_MAX = 40;

const isAddonId = (id) => /^a\d+$/.test(id);
const isPaneId = (id) => /^p\d+$/.test(id);
const isFixedTab = (id) => id === 'board' || id === 'terminal';
const joinsNoGroup = (id) => isFixedTab(id) || isAddonId(id);
// A pane is removed instead, and the terminal has no close button.
const comesBack = (id) => id === 'board' || isAddonId(id);

// `first` is the First tab setting. Any other value than 'board' gives the terminal.
const defaultTabs = (ids, first) => [...(first === 'board' ? ['board', 'terminal'] : ['terminal', 'board']), ...ids];

const splitSideOf = (split, id) => (split.l === id ? 'l' : split.r === id ? 'r' : null);
const otherSide = (side) => (side === 'l' ? 'r' : 'l');
const withoutTabs = (splits, ...ids) => splits.filter((p) => !ids.some((id) => splitSideOf(p, id)));

// Keeps what has the right types. Ids of tabs that are gone stay until a change; liveRow leaves them out.
function cleanRow(raw) {
  const list = (value) => (Array.isArray(value) ? value : []);
  const ids = (value) => list(value).filter((id) => typeof id === 'string');
  return {
    order: ids(raw?.order),
    groups: list(raw?.groups)
      .filter((g) => typeof g?.id === 'string')
      .map((g) => ({
        id: g.id,
        name: typeof g.name === 'string' ? g.name : '',
        color: PANE_GROUP_COLORS.includes(g.color) ? g.color : PANE_GROUP_COLORS[0],
        ids: ids(g.ids),
      })),
    splits: list(raw?.splits)
      .filter((p) => typeof p?.l === 'string' && typeof p.r === 'string')
      .map(({ l, r, home }) => ({ l, r, ...(home === l || home === r ? { home } : {}) })),
    closed: ids(raw?.closed).filter(comesBack),
  };
}

// A new pane goes last. A new add-on goes after Board and Terminal, so it never takes their place.
function placeNewTabs(saved, ids) {
  const isNew = (id) => !saved.includes(id);
  const at = Math.max(saved.indexOf('board'), saved.indexOf('terminal')) + 1;
  return [
    ...saved.slice(0, at),
    ...ids.filter((id) => isNew(id) && isAddonId(id)),
    ...saved.slice(at),
    ...ids.filter((id) => isNew(id) && !isAddonId(id)),
  ];
}

// The row with only tabs that are open. An id counts once, in the first group or split that names it.
function liveRow(row, ids) {
  const saved = [...new Set(row?.order)].filter((id) => ids.includes(id));
  const grouped = new Set();
  const split = new Set();
  const take = (id, taken) => ids.includes(id) && !taken.has(id) && !!taken.add(id);
  return {
    order: saved.length ? placeNewTabs(saved, ids) : ids,
    groups: (row?.groups ?? [])
      .map((g) => ({ ...g, ids: g.ids.filter((id) => !joinsNoGroup(id) && take(id, grouped)) }))
      .filter((g) => g.ids.length),
    splits: (row?.splits ?? []).filter(({ l, r }) => {
      const ok = l !== r && [l, r].every((id) => ids.includes(id) && !split.has(id));
      if (ok) split.add(l).add(r);
      return ok;
    }),
    closed: [...new Set(row?.closed)].filter((id) => ids.includes(id)),
  };
}

// The closed tabs of the live row. The board shows while there is nothing else to show.
function closedTabs(live, tabs) {
  return live.closed.filter((id) => !tabs.hidden?.includes(id) && (id !== 'board' || boardCanGo(live, tabs)));
}

const boardCanGo = ({ order, closed }, tabs) =>
  order.some(
    (id) => id !== 'board' && !tabs.hidden?.includes(id) && !closed.includes(id) && !(id === 'terminal' && tabs.idle),
  );

// `shown` is the live row without the splits of a tab that is off screen.
function viewRow(row, tabs) {
  const live = liveRow(row, tabs.ids);
  const closed = closedTabs(live, tabs);
  const off = [...(tabs.hidden ?? []), ...closed];
  return { live, closed, off, shown: { ...live, splits: withoutTabs(live.splits, ...off) } };
}

// The row as the board shows it.
function openRow(row, tabs) {
  const { shown, closed, off } = viewRow(row, tabs);
  return { ...shown, order: shown.order.filter((id) => !off.includes(id)), closed };
}

const canClose = (row, tabs, id) =>
  comesBack(id) && tabs.ids.includes(id) && (id !== 'board' || boardCanGo(liveRow(row, tabs.ids), tabs));

// A split is in the group of either side, its `home` first, and a split with a tab that joins no group is in none.
function groupOfTabs(groups, ids, home) {
  if (ids.some(joinsNoGroup)) return null;
  const withTab = (tabs) => groups.find((g) => tabs.some((t) => g.ids.includes(t)));
  return withTab([home]) || withTab(ids) || null;
}

// The row as the number keys count it, {group, items}: a group is one stop, open or collapsed. An item is
// {ids, pair, group}: a lone tab, or a split at the place of its first tab. A group's items follow its first one.
function rowStops({ order, groups, splits }) {
  const stops = [];
  const groupStops = new Map();
  const seen = new Set();
  for (const id of order) {
    const pair = splits.find((p) => splitSideOf(p, id)) || null;
    if (pair && seen.has(pair)) continue;
    if (pair) seen.add(pair);
    const ids = pair ? [pair.l, pair.r] : [id];
    const group = groupOfTabs(groups, ids, pair?.home);
    const item = { ids, pair, group };
    const stop = group && groupStops.get(group.id);
    if (stop) stop.items.push(item);
    else {
      stops.push({ group, items: [item] });
      if (group) groupStops.set(group.id, stops.at(-1));
    }
  }
  return stops;
}

const itemWith = (stops, id) => stops.flatMap((s) => s.items).find((it) => it.ids.includes(id));

// The change that moves the tab `id` one step in the row on screen, or null at its end. The edge of an open group is a
// step of its own, and a collapsed one (`closed`) is passed. It names the neighbor, so it can be applied twice.
function stepMove(stops, id, step) {
  const item = itemWith(stops, id);
  if (!item) return null;
  const at = stops.findIndex((s) => s.items.includes(item));
  const { group, items } = stops[at];
  const after = step > 0;
  const next = stops[at + step];
  if (group) {
    const i = items.indexOf(item);
    const inside = items[i + step];
    if (inside) return { kind: 'move', id, near: inside.ids[0], after };
    if (items.length === 1) return { kind: 'group', ids: [id], to: null };
    return { kind: 'move', id, near: items[i - step].ids[0], after, past: true };
  }
  if (!next) return null;
  const near = next.items.at(after ? 0 : -1).ids[0];
  if (next.group && !next.group.closed && !item.ids.some(joinsNoGroup))
    return { kind: 'move', id, near, after: !after };
  return { kind: 'move', id, near, after, past: !!next.group };
}

// `home` is saved only when the tabs are in two groups. The same split on other sides keeps its own.
function splitOf({ groups, splits }, { l, r }, home) {
  const same = splits.find((p) => splitSideOf(p, l) && splitSideOf(p, r));
  const [a, b] = [l, r].map((id) => groups.find((g) => g.ids.includes(id)));
  const tab = same ? same.home : home;
  return { l, r, ...(a && b && a !== b && (tab === l || tab === r) ? { home: tab } : {}) };
}

const regroup = (groups, ids, to) =>
  groups.map((g) => {
    const rest = g.ids.filter((id) => !ids.includes(id));
    return { ...g, ids: g.id === to ? [...rest, ...ids] : rest };
  });

const opened = ({ closed }, ...ids) => closed.filter((id) => !ids.includes(id));

// Each takes the live row and the change, and returns the fields that change, or null for a change that
// cannot be made. A closed tab is no tab here, but a split opens it.
const ROW_CHANGES = {
  // A split moves as one. A pane joins the group it lands in or leaves its own; a tab that joins no group
  // goes past the whole group, and so does any tab with `past`.
  move({ shown, isTab }, { id, near, after, past }) {
    if (!isTab(id) || !isTab(near) || id === near || typeof after !== 'boolean') return null;
    const before = rowStops(shown);
    const from = itemWith(before, id);
    const target = itemWith(before, near);
    if (from === target) return {};
    const group = past || from.ids.some(joinsNoGroup) ? null : (target.group?.id ?? null);
    const regrouped = (from.group?.id ?? null) !== group;
    const groups = regrouped ? regroup(shown.groups, from.ids, group) : shown.groups;
    // Without the moved tab, because a group shows at its first one.
    const stops = rowStops({ ...shown, groups, order: shown.order.filter((t) => !from.ids.includes(t)) });
    const others = stops.flatMap((s) => s.items);
    const nextTo =
      target.group && !group ? stops.find((s) => s.group?.id === target.group.id).items : [itemWith(stops, near)];
    others.splice(others.indexOf(nextTo.at(after ? -1 : 0)) + (after ? 1 : 0), 0, from);
    const order = others.flatMap((it) => it.ids);
    if (regrouped) return { order, groups };
    return order.join() === shown.order.join() ? {} : { order };
  },

  // `home` is the tab the user was on.
  split({ live, canShow }, { l, r, home }) {
    if (!canShow(l) || !canShow(r) || l === r) return null;
    return { splits: [...withoutTabs(live.splits, l, r), splitOf(live, { l, r }, home)], closed: opened(live, l, r) };
  },

  // `beside` keeps its side when it is in a split, and else goes left.
  beside({ live, shown, canShow }, { id, beside }) {
    if (!canShow(id) || !canShow(beside) || id === beside) return null;
    const pair = shown.splits.find((p) => splitSideOf(p, beside));
    if (pair && splitSideOf(pair, id)) return {};
    const side = pair ? splitSideOf(pair, beside) : 'l';
    return {
      splits: [
        ...withoutTabs(live.splits, id, beside),
        splitOf(live, { [side]: beside, [otherSide(side)]: id }, beside),
      ],
      closed: opened(live, id, beside),
    };
  },

  unsplit({ live, shown, isTab }, { id }) {
    if (!isTab(id)) return null;
    const pair = shown.splits.find((p) => splitSideOf(p, id));
    return pair ? { splits: withoutTabs(live.splits, id) } : {};
  },

  // To the group `to`, else to the one with this name, else to a new one with the id `to` when `create` is set.
  // With no `to` the tabs leave their group. A split goes as one.
  group({ shown }, { ids, to, name, create }) {
    if (!Array.isArray(ids)) return null;
    const stops = rowStops(shown);
    const panes = ids
      .map((id) => itemWith(stops, id)?.ids)
      .filter((tabs) => tabs && !tabs.some(joinsNoGroup))
      .flat();
    if (!panes.length) return null;
    const { groups } = shown;
    if (!to) return { groups: regroup(groups, panes, null) };
    const same = (g) => !!name && g.name.toLowerCase() === name.toLowerCase();
    const target = groups.find((g) => g.id === to) ?? groups.find(same);
    if (target) return { groups: regroup(groups, panes, target.id) };
    if (!create) return null;
    const rest = regroup(groups, panes, null);
    const used = new Set(rest.filter((g) => g.ids.length).map((g) => g.color));
    const color =
      PANE_GROUP_COLORS.find((c) => !used.has(c)) ?? PANE_GROUP_COLORS[groups.length % PANE_GROUP_COLORS.length];
    return { groups: [...rest, { id: to, name: name || '', color, ids: [...new Set(panes)] }] };
  },

  label({ shown }, { group, name, color }) {
    if (!shown.groups.some((g) => g.id === group)) return null;
    if (color !== undefined && !PANE_GROUP_COLORS.includes(color)) return null;
    const change = { ...(name !== undefined && { name }), ...(color !== undefined && { color }) };
    return { groups: shown.groups.map((g) => (g.id === group ? { ...g, ...change } : g)) };
  },

  ungroup({ shown }, { group }) {
    return { groups: shown.groups.filter((g) => g.id !== group) };
  },

  close({ live, tabs }, { id }) {
    if (!canClose(live, tabs, id)) return null;
    return { closed: [...opened(live, id), id], splits: withoutTabs(live.splits, id) };
  },

  open({ live }, { id }) {
    return live.order.includes(id) ? { closed: opened(live, id) } : null;
  },
};

// The row after a change, without tabs that are gone, or null when the change cannot be made.
function changeRow(row, tabs, change) {
  if (!Object.hasOwn(ROW_CHANGES, change?.kind)) return null;
  const { live, shown, off } = viewRow(row, tabs);
  const isTab = (id) => tabs.ids.includes(id) && !off.includes(id);
  const canShow = (id) => tabs.ids.includes(id) && !tabs.hidden?.includes(id);
  const next = ROW_CHANGES[change.kind]({ live, shown, tabs, isTab, canShow }, change);
  if (!next) return null;
  const {
    order = row?.order?.length ? live.order : [],
    groups = live.groups,
    splits = live.splits,
    closed = live.closed,
  } = next;
  return { order, groups: groups.filter((g) => g.ids.length), splits, closed };
}

if (typeof module === 'object' && module.exports) {
  module.exports = {
    PANE_GROUP_NAME_MAX,
    isAddonId,
    isPaneId,
    isFixedTab,
    defaultTabs,
    cleanRow,
    openRow,
    rowStops,
    stepMove,
    changeRow,
  };
}
