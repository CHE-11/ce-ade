import type { SplitDirection } from "./stores/editor";

export type Pane = { kind: "pane"; id: string; tabs: string[]; active: string };
type Split = { kind: "split"; id: string; row: boolean; ratio: number; first: Layout; second: Layout };
export type Layout = Pane | Split;
export type Box = { x: number; y: number; width: number; height: number };

export function panes(tree: Layout): Pane[] {
  return tree.kind === "pane" ? [tree] : [...panes(tree.first), ...panes(tree.second)];
}

// Keep content keyed by tab, independent of the split tree. Reparenting a
// terminal or native browser when a split collapses would restart its session.
export function positions(tree: Layout) {
  const groups = new Map<Pane, Box>();
  const dividers = new Map<Split, Box>();
  function visit(node: Layout, box: Box) {
    if (node.kind === "pane") {
      groups.set(node, box);
      return;
    }
    dividers.set(node, box);
    const size = node.row ? "width" : "height";
    const axis = node.row ? "x" : "y";
    const offset = box[size] * node.ratio;
    visit(node.first, { ...box, [size]: offset });
    visit(node.second, { ...box, [axis]: box[axis] + offset, [size]: box[size] - offset });
  }
  visit(tree, { x: 0, y: 0, width: 100, height: 100 });
  return { groups, dividers };
}

function edit(tree: Layout, id: string, update: (node: Layout) => Layout): Layout {
  if (tree.id === id) return update(tree);
  if (tree.kind === "pane") return tree;
  const first = edit(tree.first, id, update);
  const second = edit(tree.second, id, update);
  return first === tree.first && second === tree.second ? tree : { ...tree, first, second };
}

export function resize(tree: Layout, id: string, ratio: number) {
  return edit(tree, id, node => node.kind === "split"
    ? { ...node, ratio: Math.min(.85, Math.max(.15, ratio)) } : node);
}

function prune(tree: Layout, keep: Set<string>): Layout | null {
  if (tree.kind === "split") {
    const first = prune(tree.first, keep);
    const second = prune(tree.second, keep);
    if (!first || !second) return first ?? second;
    return first === tree.first && second === tree.second ? tree : { ...tree, first, second };
  }
  const tabs = tree.tabs.filter(key => keep.has(key));
  if (tabs.length === tree.tabs.length) return tree;
  if (!tabs.length) return null;
  const active = keep.has(tree.active) ? tree.active : tabs[Math.min(tree.tabs.indexOf(tree.active), tabs.length - 1)];
  return { ...tree, tabs, active };
}

export function syncLayout(tree: Layout, ids: string[], selected: string, previous: string): Layout {
  const live = new Set(ids);
  const prior = panes(tree).find(p => p.active === previous);
  const next = prune(tree, live);
  if (!next) return { kind: "pane", id: "chat", tabs: ids, active: selected };
  const groups = panes(next);
  const known = new Set(groups.flatMap(p => p.tabs));
  const added = ids.filter(id => !known.has(id));
  const focused = groups.find(p => p.id === prior?.id) ?? groups[0];
  const target = groups.find(p => p.tabs.includes(selected)) ?? focused;
  let result = next;
  if (added.length) result = edit(result, focused.id, () => ({ ...focused, tabs: [...focused.tabs, ...added] }));
  if (target.active !== selected && live.has(selected)) {
    result = edit(result, target.id, node => ({ ...node, active: selected }));
  }
  return result;
}

export function moveTabs(tree: Layout, keys: string[], target: string, direction?: SplitDirection, index?: number): Layout {
  const groups = panes(tree);
  const dest = groups.find(p => p.id === target);
  if (!dest || !keys.length) return tree;
  const moving = new Set(keys);
  const remaining = groups.flatMap(p => p.tabs).filter(key => !moving.has(key));
  const base = prune(tree, new Set(remaining));
  if (!base || !panes(base).some(p => p.id === target)) return tree;
  return edit(base, target, node => {
    if (node.kind !== "pane") return node;
    if (!direction) {
      const at = dest.tabs.slice(0, index ?? dest.tabs.length).filter(key => !moving.has(key)).length;
      return { ...node, tabs: [...node.tabs.slice(0, at), ...keys, ...node.tabs.slice(at)], active: keys[0] };
    }
    const fresh: Pane = { kind: "pane", id: crypto.randomUUID(), tabs: keys, active: keys[0] };
    const before = direction === "left" || direction === "up";
    return { kind: "split", id: crypto.randomUUID(), row: direction === "left" || direction === "right",
      ratio: .5, first: before ? fresh : node, second: before ? node : fresh };
  });
}

export function reorderPane(tree: Layout, pane: Pane, tabs: string[]) {
  return edit(tree, pane.id, () => ({ ...pane, tabs }));
}
