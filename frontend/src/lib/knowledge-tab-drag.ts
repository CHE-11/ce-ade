import { isVirtualTab } from "./knowledge-layout";
import { useSyncExternalStore } from "react";
import { zoneAt, type TabDropZone } from "./tab-drag";

export type KnowledgeTabDrag = {
  path: string;
  paneId: string;
  title: string;
  x: number;
  y: number;
  targetPaneId: string | null;
  zone: TabDropZone | null;
  stripPaneId: string | null;
  dropIndex: number | null;
  /** Chat composer under the pointer. Dropping there mentions the file and leaves the tab in place. */
  composerId: string | null;
};

type Gesture = {
  pointerId: number;
  path: string;
  paneId: string;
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

let drag: KnowledgeTabDrag | null = null;
let gesture: Gesture | null = null;
let swallowClick = false;
let dropHandler: ((drag: KnowledgeTabDrag) => void) | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setDrag(next: KnowledgeTabDrag | null) {
  drag = next;
  emit();
}

export function setKnowledgeTabDropHandler(handler: ((drag: KnowledgeTabDrag) => void) | null) {
  dropHandler = handler;
}

export function useKnowledgeTabDrag() {
  return useSyncExternalStore(subscribe, () => drag);
}

export function useKnowledgeTabDragging(paneId: string, path: string) {
  return useSyncExternalStore(subscribe, () => drag?.paneId === paneId && drag.path === path);
}

export function useKnowledgeStripDrop(paneId: string) {
  return useSyncExternalStore(subscribe, () => drag?.stripPaneId === paneId ? drag.dropIndex : null);
}

export function useKnowledgeBodyZone(paneId: string) {
  return useSyncExternalStore(subscribe, () => drag?.targetPaneId === paneId ? drag.zone : null);
}

export function useKnowledgeTabOverComposer(composerId: string) {
  return useSyncExternalStore(subscribe, () => drag?.composerId === composerId);
}

function indexInStrip(strip: HTMLElement, x: number) {
  const tabs = strip.querySelectorAll<HTMLElement>("[data-knowledge-tab]");
  let index = 0;
  for (const tab of tabs) {
    const rect = tab.getBoundingClientRect();
    if (x < rect.left + rect.width / 2) return index;
    index += 1;
  }
  return index;
}

function tabSelector(path: string) {
  const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(path) : path.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  return `[data-knowledge-tab="${escaped}"]`;
}

function placeAt(x: number, y: number, path: string): Pick<KnowledgeTabDrag, "targetPaneId" | "zone" | "stripPaneId" | "dropIndex" | "composerId"> {
  const empty = { targetPaneId: null, zone: null, stripPaneId: null, dropIndex: null, composerId: null };
  const el = document.elementFromPoint(x, y);
  if (!(el instanceof Element)) return empty;
  const composer = el.closest<HTMLElement>("[data-agent-composer]");
  if (composer?.id) return isVirtualTab(path) ? empty : { ...empty, composerId: composer.id };
  const strip = el.closest<HTMLElement>("[data-knowledge-strip]");
  if (strip?.dataset.knowledgeStrip) {
    return { ...empty, stripPaneId: strip.dataset.knowledgeStrip, dropIndex: indexInStrip(strip, x) };
  }
  const body = el.closest<HTMLElement>("[data-knowledge-body]");
  if (!body?.dataset.knowledgeBody) return empty;
  const paneId = body.dataset.knowledgeBody;
  const alreadyHere = Boolean(document.querySelector(`[data-knowledge-strip="${paneId}"] ${tabSelector(path)}`));
  const canSplit = document.querySelectorAll("[data-knowledge-body]").length < 4;
  return {
    ...empty,
    targetPaneId: paneId,
    zone: zoneAt(x, y, body.getBoundingClientRect(), canSplit, alreadyHere),
  };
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
  if (!commit || !current) return;
  if (current.composerId) {
    document.getElementById(current.composerId)?.dispatchEvent(
      new CustomEvent("ce-ade-attach-path", { detail: { path: current.path, folder: false } }),
    );
    return;
  }
  dropHandler?.(current);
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
  setDrag({
    path: gesture.path,
    paneId: gesture.paneId,
    title: gesture.title,
    x: event.clientX,
    y: event.clientY,
    ...placeAt(event.clientX, event.clientY, gesture.path),
  });
}

function onUp(event: PointerEvent) {
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  if (drag && gesture.moved && event.type === "pointerup") onMove(event);
  endGesture(event.type !== "pointercancel");
}

function onKey(event: KeyboardEvent) {
  if (event.key !== "Escape" || !gesture) return;
  event.preventDefault();
  event.stopPropagation();
  endGesture(false);
}

if (typeof window !== "undefined") {
  window.addEventListener("click", event => {
    if (!swallowClick) return;
    swallowClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
}

export function startKnowledgeTabGesture(event: PointerDown, path: string, paneId: string, title: string) {
  if (event.button !== 0 || gesture) return;
  if (!(event.currentTarget instanceof HTMLElement)) return;
  if (event.target instanceof Element && event.target.closest("[data-knowledge-tab-close]")) return;
  gesture = {
    pointerId: event.pointerId,
    path,
    paneId,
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
