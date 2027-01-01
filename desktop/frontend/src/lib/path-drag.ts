import type { DragDropEvent } from "@tauri-apps/api/webview";
import { useSyncExternalStore } from "react";
import { dirName, filePath } from "./paths";
import { useEditor } from "./stores/editor";

export type PathHover = {
  sourcePanelId: string;
  relativePath: string;
  /** Explorer panel under the pointer, when it is the same project. */
  hoverPanelId: string | null;
  /** Folder the file would move into. `""` is the project root. */
  explorerFolder: string | null;
};

export type PathPoint = {
  sourcePanelId: string;
  label: string;
  x: number;
  y: number;
};

type PathDrag = PathHover & PathPoint & { composerId: string | null };

type AgentDragItem = { project: string; path: string; folder: boolean };

type Gesture = {
  agentItems?: AgentDragItem[];
  explorerKey?: string;
  pointerId: number;
  sourcePanelId: string;
  project: string;
  path: string;
  relativePath: string;
  folder: boolean;
  label: string;
  originX: number;
  originY: number;
  moved: boolean;
  handle: HTMLElement;
  onMove?: (folder: string) => void;
};

type PointerDown = {
  button: number;
  pointerId: number;
  clientX: number;
  clientY: number;
  currentTarget: EventTarget | null;
  target: EventTarget | null;
};

type Start = {
  agentItems?: AgentDragItem[];
  explorerKey?: string;
  panelId: string;
  project: string;
  /** Path stored on the agent chip. Absolute when the explorer opens files that way. */
  path: string;
  relativePath: string;
  folder: boolean;
  label: string;
  onMove?: (folder: string) => void;
};

let drag: PathDrag | null = null;
let gesture: Gesture | null = null;
let swallowClick = false;
let hoverSnap: PathHover | null = null;
let composerSnap: string | null = null;
let pointSnap: PathPoint | null = null;

const hoverListeners = new Set<() => void>();
const composerListeners = new Set<() => void>();
const pointListeners = new Set<() => void>();

function emit(listeners: Set<() => void>) {
  for (const listener of listeners) listener();
}

function subscribeHover(listener: () => void) {
  hoverListeners.add(listener);
  return () => hoverListeners.delete(listener);
}

function subscribeComposer(listener: () => void) {
  composerListeners.add(listener);
  return () => composerListeners.delete(listener);
}

function subscribePoint(listener: () => void) {
  pointListeners.add(listener);
  return () => pointListeners.delete(listener);
}

export function usePathDragHover() {
  return useSyncExternalStore(subscribeHover, () => hoverSnap);
}

/** Id of the agent composer under the pointer, or null. */
export function usePathDragComposer() {
  return useSyncExternalStore(subscribeComposer, () => composerSnap);
}

export function usePathDragPoint() {
  return useSyncExternalStore(subscribePoint, () => pointSnap);
}

function sameHover(left: PathHover | null, right: PathHover | null) {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.sourcePanelId === right.sourcePanelId &&
    left.relativePath === right.relativePath &&
    left.hoverPanelId === right.hoverPanelId &&
    left.explorerFolder === right.explorerFolder
  );
}

function samePoint(left: PathPoint | null, right: PathPoint | null) {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.sourcePanelId === right.sourcePanelId && left.label === right.label && left.x === right.x && left.y === right.y;
}

function publish(next: PathDrag | null) {
  drag = next;
  const hover = next
    ? { sourcePanelId: next.sourcePanelId, relativePath: next.relativePath, hoverPanelId: next.hoverPanelId, explorerFolder: next.explorerFolder }
    : null;
  if (!sameHover(hoverSnap, hover)) {
    hoverSnap = hover;
    emit(hoverListeners);
  }
  const composerId = next?.composerId ?? null;
  if (composerSnap !== composerId) {
    composerSnap = composerId;
    emit(composerListeners);
  }
  const point = next ? { sourcePanelId: next.sourcePanelId, label: next.label, x: next.x, y: next.y } : null;
  if (!samePoint(pointSnap, point)) {
    pointSnap = point;
    emit(pointListeners);
  }
}

function folderInPanel(panel: HTMLElement, el: Element) {
  const row = el.closest<HTMLElement>("[data-explorer-drop]");
  if (!row || !panel.contains(row)) return "";
  const path = row.dataset.explorerDrop ?? "";
  return row.dataset.explorerFolder === "true" ? path : dirName(path);
}

type MarkdownDrop = { paths: string[]; x: number; y: number };
const markdownDrops = new WeakMap<HTMLElement, (drop: MarkdownDrop) => void>();
let highlighted: HTMLElement | null = null;

/** Only mounted, editable document surfaces intercept the usual open-file drop. */
export function registerMarkdownDrop(host: HTMLElement, insert: (drop: MarkdownDrop) => void) {
  markdownDrops.set(host, insert);
  host.dataset.markdownDrop = "";
  return () => {
    if (highlighted === host) highlightMarkdownDrop(null);
    markdownDrops.delete(host);
    delete host.dataset.markdownDrop;
  };
}

function highlightMarkdownDrop(target: Element | null) {
  const next = target?.closest<HTMLElement>("[data-markdown-drop]") ?? null;
  if (highlighted === next) return;
  if (highlighted) delete highlighted.dataset.markdownHover;
  highlighted = next;
  if (next) next.dataset.markdownHover = "";
}

/** Convert native pixels once. Only unhandled drops should open new editor tabs. */
export function nativeFileDropTarget(payload: DragDropEvent) {
  if (payload.type === "leave" || document.querySelector("[aria-modal=true]")) {
    highlightMarkdownDrop(null);
    return null;
  }
  const x = payload.position.x / window.devicePixelRatio;
  const y = payload.position.y / window.devicePixelRatio;
  const target = document.elementFromPoint(x, y);
  highlightMarkdownDrop(payload.type === "drop" ? null : target);
  if (payload.type !== "drop" || !target) return null;
  return dropMarkdownFiles(target, { paths: payload.paths, x, y }) ? null : target;
}

function dropMarkdownFiles(target: Element, drop: MarkdownDrop) {
  const host = target.closest<HTMLElement>("[data-markdown-drop]");
  const insert = host && markdownDrops.get(host);
  if (!insert) return false;
  if (drop.paths.length) insert(drop);
  return true;
}

function placeAt(x: number, y: number): Pick<PathDrag, "composerId" | "hoverPanelId" | "explorerFolder"> {
  const empty = { composerId: null, hoverPanelId: null, explorerFolder: null };
  const el = document.elementFromPoint(x, y);
  highlightMarkdownDrop(el);
  if (!(el instanceof Element) || !gesture) return empty;
  const chat = el.closest<HTMLElement>("[data-ai-chat-composer]")
    ?? el.closest("[data-chat-column]")?.querySelector<HTMLElement>("[data-ai-chat-composer]");
  if (chat?.id) return { ...empty, composerId: chat.id };
  const composer = el.closest<HTMLElement>("[data-agent-composer]");
  if (composer?.id) return { ...empty, composerId: composer.id };
  const panel = el.closest<HTMLElement>("[data-explorer-panel]");
  if (!gesture.onMove || !panel || panel.dataset.explorerProject !== gesture.explorerKey) return empty;
  const hoverPanelId = panel.dataset.explorerPanel;
  if (!hoverPanelId) return empty;
  return { ...empty, hoverPanelId, explorerFolder: folderInPanel(panel, el) };
}

export function editorDropGroup(target: Element) {
  if (!target.closest("#editor-area") || target.closest("[data-explorer-panel]")) return null;
  const pane = target.closest<HTMLElement>("[data-tab-strip], [data-editor-body]");
  return pane?.dataset.tabStrip ?? pane?.dataset.editorBody ?? null;
}

function endGesture(commit: boolean, release?: PointerEvent) {
  window.removeEventListener("pointermove", onMove);
  window.removeEventListener("pointerup", onUp);
  window.removeEventListener("pointercancel", onUp);
  window.removeEventListener("keydown", onKey, true);
  document.body.classList.remove("path-dragging");
  highlightMarkdownDrop(null);
  const current = gesture;
  const snapshot = drag;
  const moved = current?.moved ?? false;
  gesture = null;
  publish(null);
  if (!moved || !current) return;
  swallowClick = true;
  window.setTimeout(() => {
    swallowClick = false;
  }, 0);
  if (!commit || !snapshot) return;
  const target = release && document.elementFromPoint(release.clientX, release.clientY);
  if (snapshot.composerId) {
    document.getElementById(snapshot.composerId)?.dispatchEvent(
      new CustomEvent("ce-ade-attach-path", {
        detail: current.agentItems?.length ? current.agentItems : {
          path: current.path,
          relativePath: current.relativePath,
          folder: current.folder,
          project: current.project,
        },
      }),
    );
    return;
  }
  if (snapshot.hoverPanelId && snapshot.explorerFolder != null) {
    current.onMove?.(snapshot.explorerFolder);
    return;
  }
  if (!target || !release) return;
  const items = current.agentItems?.length ? current.agentItems : [current];
  const paths = items.filter(item => !item.folder).map(item => filePath(item.project, item.path));
  if (dropMarkdownFiles(target, { paths, x: release.clientX, y: release.clientY })) return;
  const group = editorDropGroup(target);
  if (group && useEditor.getState().project) {
    for (const path of paths) useEditor.getState().openFile(path, { group });
  }
}

function onMove(event: PointerEvent) {
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  if (!gesture.moved) {
    if (Math.hypot(event.clientX - gesture.originX, event.clientY - gesture.originY) < 5) return;
    gesture.moved = true;
    document.body.classList.add("path-dragging");
    try {
      gesture.handle.setPointerCapture(gesture.pointerId);
    } catch {
      // The row can unmount if the tree refreshes mid-drag.
    }
  }
  event.preventDefault();
  publish({
    sourcePanelId: gesture.sourcePanelId,
    relativePath: gesture.relativePath,
    label: gesture.label,
    x: event.clientX,
    y: event.clientY,
    ...placeAt(event.clientX, event.clientY),
  });
}

function onUp(event: PointerEvent) {
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  endGesture(event.type !== "pointercancel", event);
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

/** Drops an in-progress drag from this panel without attaching or moving. */
export function cancelPathDrag(panelId: string) {
  if (gesture?.sourcePanelId !== panelId) return;
  endGesture(false);
}

/**
 * Pointer tracking. Tauri's Windows drag-drop handler replaces WebView2's drop target,
 * so an HTML5 drag from the explorer never delivers dragover or drop to the composer.
 */
export function startPathDrag(event: PointerDown, spec: Start) {
  if (event.button !== 0 || gesture) return;
  if (!(event.currentTarget instanceof HTMLElement)) return;
  const control = event.target instanceof Element ? event.target.closest("input, textarea, button") : null;
  if (control && control !== event.currentTarget) return;
  gesture = {
    agentItems: spec.agentItems,
    explorerKey: spec.explorerKey,
    pointerId: event.pointerId,
    sourcePanelId: spec.panelId,
    project: spec.project,
    path: spec.path,
    relativePath: spec.relativePath,
    folder: spec.folder,
    label: spec.label,
    originX: event.clientX,
    originY: event.clientY,
    moved: false,
    handle: event.currentTarget,
    onMove: spec.onMove,
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
  window.addEventListener("keydown", onKey, true);
}
