import { useSyncExternalStore } from "react";
import { MAX_GROUPS, useEditor } from "./stores/editor";
import { isToolId, type RailBand, type RailItem, type SideId, type EditorToolId } from "./stores/layout";
import type { TabDropZone } from "./tab-drag";

export type RailHover = { side: SideId; band: RailBand; index: number };

/** Where a sidebar icon will land if dropped on the editor. */
export type RailEditorDrop = {
  groupId: string;
  zone: TabDropZone | null;
  tabGroupId: string | null;
  dropIndex: number | null;
};

export type RailDrag = {
  tool: RailItem;
  x: number;
  y: number;
  hover: RailHover | null;
  bottomIndex: number | null;
  editor: RailEditorDrop | null;
};

let drag: RailDrag | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function sameEditor(left: RailEditorDrop | null, right: RailEditorDrop | null) {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.groupId === right.groupId && left.zone === right.zone && left.tabGroupId === right.tabGroupId && left.dropIndex === right.dropIndex;
}

function same(left: RailDrag | null, right: RailDrag | null) {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.tool === right.tool && left.x === right.x && left.y === right.y && left.bottomIndex === right.bottomIndex && left.hover?.side === right.hover?.side && left.hover?.band === right.hover?.band && left.hover?.index === right.hover?.index && sameEditor(left.editor, right.editor);
}

export function getRailDrag() {
  return drag;
}

export function setRailDrag(next: RailDrag | null) {
  if (same(drag, next)) return;
  drag = next;
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useRailDrag() {
  return useSyncExternalStore(subscribe, getRailDrag);
}

export function useRailToolDragging() {
  return useSyncExternalStore(subscribe, () => drag !== null && isToolId(drag.tool));
}

export function useRailBottomDropIndex() {
  return useSyncExternalStore(subscribe, () => drag?.bottomIndex ?? null);
}

export function useRailStripDropIndex(groupId: string) {
  return useSyncExternalStore(subscribe, () => (drag?.editor?.tabGroupId === groupId ? drag.editor.dropIndex : null));
}

export function useRailBodyZone(groupId: string) {
  return useSyncExternalStore(subscribe, () => (drag?.editor?.groupId === groupId && !drag.editor.tabGroupId ? drag.editor.zone : null));
}

function zoneAt(x: number, y: number, rect: DOMRect, canSplit: boolean): TabDropZone {
  if (!canSplit) return "center";
  const px = (x - rect.left) / Math.max(1, rect.width);
  const py = (y - rect.top) / Math.max(1, rect.height);
  const edges: { zone: TabDropZone; distance: number }[] = [
    { zone: "left", distance: px },
    { zone: "right", distance: 1 - px },
    { zone: "up", distance: py },
    { zone: "down", distance: 1 - py },
  ];
  edges.sort((left, right) => left.distance - right.distance);
  if (edges[0].distance <= 0.22) return edges[0].zone;
  return "center";
}

function indexInStrip(strip: HTMLElement, x: number) {
  const tabs = strip.querySelectorAll<HTMLElement>("[data-tab-id]");
  let index = 0;
  for (const tab of tabs) {
    const rect = tab.getBoundingClientRect();
    if (x < rect.left + rect.width / 2) return index;
    index += 1;
  }
  return index;
}

/** Editor group or tab strip under the pointer, while a sidebar icon is being dragged. */
export function editorDropAt(x: number, y: number): RailEditorDrop | null {
  const el = document.elementFromPoint(x, y);
  if (!(el instanceof Element)) return null;
  if (el.closest("#activity-rail, #activity-rail-right")) return null;
  const strip = el.closest<HTMLElement>("[data-tab-strip]");
  if (strip?.dataset.tabStrip) {
    return { groupId: strip.dataset.tabStrip, zone: null, tabGroupId: strip.dataset.tabStrip, dropIndex: indexInStrip(strip, x) };
  }
  const body = el.closest<HTMLElement>("[data-editor-body]");
  if (!body?.dataset.editorBody) return null;
  const groupId = body.dataset.editorBody;
  const state = useEditor.getState();
  const group = state.groups.find((item) => item.id === groupId);
  const canSplit = state.groups.length < MAX_GROUPS && (group?.tabs.length ?? 0) > 0;
  return { groupId, zone: zoneAt(x, y, body.getBoundingClientRect(), canSplit), tabGroupId: null, dropIndex: null };
}

/** Opens the dragged sidebar tool as an editor tab. The sidebar icon and open panel stay put. */
export function dropRailTool(tool: EditorToolId, drop: RailEditorDrop) {
  const editor = useEditor.getState();
  const groupId = editor.groups.some((group) => group.id === drop.groupId) ? drop.groupId : editor.activeGroup;
  if (drop.tabGroupId !== null && drop.dropIndex !== null) {
    editor.openView(tool, { group: drop.tabGroupId, index: drop.dropIndex });
    return;
  }
  const zone = drop.zone;
  if (zone && zone !== "center") {
    const id = editor.openView(tool, { group: groupId });
    editor.splitWith(groupId, zone, id);
    return;
  }
  editor.openView(tool, { group: groupId });
}
