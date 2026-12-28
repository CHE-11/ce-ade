import { panes, type Layout, type Pane } from "./chat-panes";
import { projectKey } from "./paths";

const MAX_KNOWLEDGE_PANES = 4;

// A non-file tab must survive workspace path conversion without reaching file I/O.
export const GRAPH_TAB = "knowledge://graph";
const TAG_PREFIX = "knowledge://tag/";

export function tagTab(tag: string) {
  return TAG_PREFIX + tag;
}

export function tabTag(path: string) {
  return path.startsWith(TAG_PREFIX) ? path.slice(TAG_PREFIX.length) : "";
}

export function isVirtualTab(path: string) {
  return path === GRAPH_TAB || !!tabTag(path);
}

export function paneById(tree: Layout, id: string) {
  return panes(tree).find(pane => pane.id === id) ?? panes(tree)[0];
}

export function mapLayout(tree: Layout, update: (pane: Pane) => Pane): Layout {
  if (tree.kind === "pane") return update(tree);
  const first = mapLayout(tree.first, update);
  const second = mapLayout(tree.second, update);
  return first === tree.first && second === tree.second ? tree : { ...tree, first, second };
}

export function openInLayout(tree: Layout, paneId: string, path: string): Layout {
  const target = paneById(tree, paneId);
  return mapLayout(tree, pane => {
    if (pane.id !== target.id) return pane;
    const tabs = pane.tabs.includes(path) ? pane.tabs : [...pane.tabs, path];
    return { ...pane, tabs, active: path };
  });
}

export function replaceActiveTab(tree: Layout, paneId: string, path: string): Layout {
  return mapLayout(tree, pane => {
    if (pane.id !== paneId || !pane.active || pane.tabs.includes(path)) return pane;
    return { ...pane, active: path, tabs: pane.tabs.map(tab => tab === pane.active ? path : tab) };
  });
}

export function activateInLayout(tree: Layout, path: string, preferredPaneId?: string) {
  const matches = panes(tree).filter(pane => pane.tabs.includes(path));
  const target = matches.find(pane => pane.id === preferredPaneId) ?? matches[0];
  return target ? { paneId: target.id, layout: openInLayout(tree, target.id, path) } : null;
}

export function openGraphInLayout(tree: Layout, paneId: string) {
  const existing = activateInLayout(tree, GRAPH_TAB);
  if (existing) return existing;
  const target = paneById(tree, paneId);
  return { layout: openInLayout(tree, target.id, GRAPH_TAB), paneId: target.id };
}

export function closeInLayout(tree: Layout, paneId: string, path: string): Layout {
  const next = mapLayout(tree, pane => {
    if (pane.id !== paneId) return pane;
    const tabs = pane.tabs.filter(tab => tab !== path);
    const active = pane.active === path ? tabs[Math.max(0, pane.tabs.indexOf(path) - 1)] ?? tabs[0] ?? "" : pane.active;
    return { ...pane, tabs, active };
  });
  return collapseEmpty(next);
}

function collapseEmpty(tree: Layout): Layout {
  if (tree.kind === "pane") return tree;
  const first = collapseEmpty(tree.first);
  const second = collapseEmpty(tree.second);
  const firstEmpty = first.kind === "pane" && !first.tabs.length;
  const secondEmpty = second.kind === "pane" && !second.tabs.length;
  if (firstEmpty && secondEmpty) return first;
  if (firstEmpty) return second;
  if (secondEmpty) return first;
  return first === tree.first && second === tree.second ? tree : { ...tree, first, second };
}

export function splitLayout(tree: Layout, paneId: string, direction: "right" | "down"): Layout {
  const target = paneById(tree, paneId);
  if (!target.active || isVirtualTab(target.active)) return tree;
  const fresh: Pane = { kind: "pane", id: crypto.randomUUID(), tabs: [target.active], active: target.active };
  return mapSplit(tree, target.id, pane => ({
    kind: "split",
    id: crypto.randomUUID(),
    row: direction === "right",
    ratio: 0.5,
    first: pane,
    second: fresh,
  }));
}

function mapSplit(tree: Layout, id: string, update: (pane: Pane) => Layout): Layout {
  if (tree.kind === "pane") return tree.id === id ? update(tree) : tree;
  const first = mapSplit(tree.first, id, update);
  const second = mapSplit(tree.second, id, update);
  return first === tree.first && second === tree.second ? tree : { ...tree, first, second };
}

export function layoutPaths(tree: Layout) {
  return [...new Set(panes(tree).flatMap(pane => pane.tabs).filter(path => !isVirtualTab(path)))];
}

export function rewriteLayoutPaths(tree: Layout, map: (path: string) => string | null): Layout {
  return collapseEmpty(mapLayout(tree, pane => {
    const rewrite = (path: string) => isVirtualTab(path) ? path : map(path);
    const tabs = pane.tabs.map(rewrite).filter((path): path is string => Boolean(path));
    const active = pane.active ? rewrite(pane.active) : "";
    return { ...pane, tabs, active: active && tabs.includes(active) ? active : tabs[0] ?? "" };
  }));
}

export function keepLiveLayout(tree: Layout, live: Iterable<string>) {
  const keys = new Set([...live].map(projectKey));
  return rewriteLayoutPaths(tree, path => keys.has(projectKey(path)) ? path : null);
}

export type KnowledgeDropDirection = "left" | "right" | "up" | "down";

function paneNamed(tree: Layout, paneId: string) {
  return panes(tree).find(pane => pane.id === paneId) ?? null;
}

function insertTab(pane: Pane, path: string, index: number): Pane {
  const tabs = pane.tabs.filter(tab => tab !== path);
  const at = Math.max(0, Math.min(index, tabs.length));
  tabs.splice(at, 0, path);
  return { ...pane, tabs, active: path };
}

/** Move one open note. The same path may stay open in another pane. */
export function moveTabInLayout(
  tree: Layout,
  path: string,
  fromPaneId: string,
  toPaneId: string,
  direction?: KnowledgeDropDirection,
  index?: number,
): Layout {
  const from = paneNamed(tree, fromPaneId);
  const to = paneNamed(tree, toPaneId);
  if (!from || !to || !from.tabs.includes(path)) return tree;

  if (!direction && from.id === to.id) {
    const fromIndex = from.tabs.indexOf(path);
    const dropIndex = index ?? from.tabs.length;
    const nextIndex = fromIndex < dropIndex ? dropIndex - 1 : dropIndex;
    if (nextIndex === fromIndex) return mapLayout(tree, pane => pane.id === from.id ? { ...pane, active: path } : pane);
    return mapLayout(tree, pane => pane.id === from.id ? insertTab(pane, path, nextIndex) : pane);
  }

  if (direction && from.id === to.id && from.tabs.length === 1) return tree;

  const removed = closeInLayout(tree, from.id, path);
  const target = paneNamed(removed, to.id);
  if (!target) return tree;

  if (!direction) {
    if (target.tabs.includes(path)) {
      return mapLayout(removed, pane => pane.id === target.id ? { ...pane, active: path } : pane);
    }
    const dropIndex = index ?? target.tabs.length;
    return mapLayout(removed, pane => pane.id === target.id ? insertTab(pane, path, dropIndex) : pane);
  }

  const fresh: Pane = { kind: "pane", id: crypto.randomUUID(), tabs: [path], active: path };
  const before = direction === "left" || direction === "up";
  return mapSplit(removed, target.id, pane => ({
    kind: "split",
    id: crypto.randomUUID(),
    row: direction === "left" || direction === "right",
    ratio: 0.5,
    first: before ? fresh : pane,
    second: before ? pane : fresh,
  }));
}

export function closeTabsInLayout(tree: Layout, paneId: string, paths: readonly string[]) {
  return paths.reduce((layout, path) => closeInLayout(layout, paneId, path), tree);
}

export function applyKnowledgeTabDrop(tree: Layout, drop: {
  path: string;
  paneId: string;
  targetPaneId: string | null;
  zone: KnowledgeDropDirection | "center" | null;
  stripPaneId: string | null;
  dropIndex: number | null;
}): Layout {
  if (drop.stripPaneId != null && drop.dropIndex != null) {
    return moveTabInLayout(tree, drop.path, drop.paneId, drop.stripPaneId, undefined, drop.dropIndex);
  }
  if (!drop.targetPaneId || !drop.zone) return tree;
  if (drop.zone === "center" || panes(tree).length >= MAX_KNOWLEDGE_PANES) {
    if (drop.zone === "center" && drop.paneId === drop.targetPaneId) {
      return mapLayout(tree, pane => pane.id === drop.paneId ? { ...pane, active: drop.path } : pane);
    }
    return moveTabInLayout(tree, drop.path, drop.paneId, drop.targetPaneId);
  }
  return moveTabInLayout(tree, drop.path, drop.paneId, drop.targetPaneId, drop.zone);
}
