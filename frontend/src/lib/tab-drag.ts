import { useSyncExternalStore } from "react";
import { mediaFromPath, mediaInfo } from "./agent-media";
import { filePath } from "./paths";
import { useAgents } from "./stores/agents";
import { MAX_GROUPS, useEditor, type SplitDirection } from "./stores/editor";

export type TabDropZone = "left" | "right" | "up" | "down" | "center";

export type TabDrag = {
  tabId: string;
  title: string;
  x: number;
  y: number;
  /** Editor body under the pointer. */
  groupId: string | null;
  zone: TabDropZone | null;
  /** Tab strip under the pointer, when reordering. */
  tabGroupId: string | null;
  dropIndex: number | null;
  /** Agent composer under the pointer, when a file tab can be attached. */
  composerId: string | null;
};

type Gesture = {
  pointerId: number;
  tabId: string;
  title: string;
  originX: number;
  originY: number;
  moved: boolean;
  handle: HTMLElement;
};

type PointerDown = {
  button: number;
  pointerId: number;
  clientX: number;
  clientY: number;
  currentTarget: EventTarget | null;
  target: EventTarget | null;
};

let drag: TabDrag | null = null;
let gesture: Gesture | null = null;
let swallowClick = false;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getTabDrag() {
  return drag;
}

export function useTabDrag() {
  return useSyncExternalStore(subscribe, getTabDrag);
}

export function useTabDragging() {
  return useSyncExternalStore(subscribe, () => drag !== null);
}

export function useTabDraggingId() {
  return useSyncExternalStore(subscribe, () => drag?.tabId ?? null);
}

export function useTabStripDropIndex(groupId: string) {
  return useSyncExternalStore(subscribe, () => (drag?.tabGroupId === groupId ? drag.dropIndex : null));
}

export function useTabBodyZone(groupId: string) {
  return useSyncExternalStore(subscribe, () => (drag?.groupId === groupId ? drag.zone : null));
}

export function useTabComposerOver(composerId: string) {
  return useSyncExternalStore(subscribe, () => drag?.composerId === composerId);
}

function setDrag(next: TabDrag | null) {
  if (next === drag) return;
  if (
    next &&
    drag &&
    next.tabId === drag.tabId &&
    next.title === drag.title &&
    next.x === drag.x &&
    next.y === drag.y &&
    next.groupId === drag.groupId &&
    next.zone === drag.zone &&
    next.tabGroupId === drag.tabGroupId &&
    next.dropIndex === drag.dropIndex &&
    next.composerId === drag.composerId
  ) {
    return;
  }
  drag = next;
  emit();
}

function zoneAt(x: number, y: number, rect: DOMRect, canSplit: boolean, forceEdge: boolean): TabDropZone {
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
  if (forceEdge || edges[0].distance <= 0.22) return edges[0].zone;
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

function placeAt(x: number, y: number, tabId: string): Pick<TabDrag, "groupId" | "zone" | "tabGroupId" | "dropIndex" | "composerId"> {
  const empty = { groupId: null, zone: null, tabGroupId: null, dropIndex: null, composerId: null };
  const el = document.elementFromPoint(x, y);
  if (!(el instanceof Element)) return empty;
  const tab = useEditor.getState().tabs[tabId];
  const chat = el.closest<HTMLElement>("[data-ai-chat-composer]");
  if (chat?.id && tab?.kind === "file") {
    return { groupId: null, zone: null, tabGroupId: null, dropIndex: null, composerId: chat.id };
  }
  const composer = el.closest<HTMLElement>("[data-agent-composer]");
  if (composer?.id && tab?.kind === "file") {
    return { groupId: null, zone: null, tabGroupId: null, dropIndex: null, composerId: composer.id };
  }
  const strip = el.closest<HTMLElement>("[data-tab-strip]");
  if (strip?.dataset.tabStrip) {
    return { groupId: null, zone: null, tabGroupId: strip.dataset.tabStrip, dropIndex: indexInStrip(strip, x), composerId: null };
  }
  const body = el.closest<HTMLElement>("[data-editor-body]");
  if (!body?.dataset.editorBody) return empty;
  const groupId = body.dataset.editorBody;
  const state = useEditor.getState();
  const canSplit = state.groups.length < MAX_GROUPS;
  const alreadyHere = state.groups.some((group) => group.id === groupId && group.tabs.includes(tabId));
  return {
    groupId,
    zone: zoneAt(x, y, body.getBoundingClientRect(), canSplit, alreadyHere),
    tabGroupId: null,
    dropIndex: null,
    composerId: null,
  };
}

/** Attaches a project file the same way the composer attaches the open file. */
function attachFileTab(path: string) {
  useAgents.getState().addContext({ path, startLine: null, endLine: null, text: null, language: "" });
  if (!mediaInfo(path)) return;
  const project = useAgents.getState().project;
  void mediaFromPath(project, project ? filePath(project, path) : path).then((result) => {
    if ("media" in result) useAgents.getState().addMedia(result.media);
    else useAgents.getState().showNotice(result.error);
  });
}

function applyTabDrop(current: TabDrag) {
  const editor = useEditor.getState();
  if (current.composerId) {
    const tab = editor.tabs[current.tabId];
    if (tab?.kind === "file") {
      const node = document.getElementById(current.composerId);
      if (node?.hasAttribute("data-ai-chat-composer")) {
        node.dispatchEvent(new CustomEvent("ce-ade-attach-path", { detail: { path: tab.path, relativePath: tab.path, folder: false, project: "" } }));
      } else {
        attachFileTab(tab.path);
      }
    }
    return;
  }
  if (current.tabGroupId !== null && current.dropIndex !== null) {
    const group = editor.groups.find((item) => item.id === current.tabGroupId);
    if (!group) return;
    const from = group.tabs.indexOf(current.tabId);
    const index = from >= 0 && from < current.dropIndex ? current.dropIndex - 1 : current.dropIndex;
    if (from !== index) editor.moveTab(current.tabId, current.tabGroupId, index);
    return;
  }
  if (!current.groupId || !current.zone) return;
  const joining = current.zone === "center" || editor.groups.length >= MAX_GROUPS;
  const alreadyHere = editor.groups.some((item) => item.id === current.groupId && item.tabs.includes(current.tabId));
  if (joining) {
    if (!alreadyHere) editor.moveTab(current.tabId, current.groupId);
    return;
  }
  editor.splitWith(current.groupId, current.zone as SplitDirection, current.tabId);
}

function endGesture(commit: boolean) {
  window.removeEventListener("pointermove", onMove);
  window.removeEventListener("pointerup", onUp);
  window.removeEventListener("pointercancel", onUp);
  window.removeEventListener("keydown", onKey, true);
  document.body.classList.remove("tab-dragging");
  const moved = gesture?.moved ?? false;
  const current = drag;
  gesture = null;
  setDrag(null);
  if (!moved) return;
  swallowClick = true;
  window.setTimeout(() => {
    swallowClick = false;
  }, 0);
  if (commit && current) applyTabDrop(current);
}

function onMove(event: PointerEvent) {
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  if (!gesture.moved) {
    if (Math.hypot(event.clientX - gesture.originX, event.clientY - gesture.originY) < 5) return;
    gesture.moved = true;
    document.body.classList.add("tab-dragging");
    try {
      gesture.handle.setPointerCapture(gesture.pointerId);
    } catch {
      // The tab can unmount if the strip re-renders mid-drag.
    }
  }
  event.preventDefault();
  const place = placeAt(event.clientX, event.clientY, gesture.tabId);
  setDrag({ tabId: gesture.tabId, title: gesture.title, x: event.clientX, y: event.clientY, ...place });
}

function onUp(event: PointerEvent) {
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  endGesture(event.type !== "pointercancel");
}

function onKey(event: KeyboardEvent) {
  if (event.key !== "Escape" || !gesture) return;
  event.preventDefault();
  event.stopPropagation();
  endGesture(false);
}

if (typeof window !== "undefined") {
  window.addEventListener(
    "click",
    (event) => {
      if (!swallowClick) return;
      swallowClick = false;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
}

/** Pointer tracking. WebView2 does not deliver an HTML5 drop onto the editor surface. */
export function startTabGesture(event: PointerDown, tabId: string, title: string) {
  if (event.button !== 0 || gesture) return;
  if (!(event.currentTarget instanceof HTMLElement)) return;
  if (event.target instanceof Element && event.target.closest("button")) return;
  gesture = {
    pointerId: event.pointerId,
    tabId,
    title,
    originX: event.clientX,
    originY: event.clientY,
    moved: false,
    handle: event.currentTarget,
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
  window.addEventListener("keydown", onKey, true);
}
