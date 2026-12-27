import { useCallback, useEffect, useRef, useState, type DragEvent, type RefObject } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { usePrompts } from "../../../lib/editor-actions";
import { addProjectFolders } from "../../../lib/open-project";
import { openFiles } from "../../../lib/standalone";
import { messageOf } from "../../../lib/tree";
import { foldersPresent } from "../../../lib/workbench-client";

function pointInTree(node: HTMLElement | null, position: { x: number; y: number }) {
  if (!node || node.getClientRects().length === 0) return false;
  const rect = node.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  const x = position.x / scale;
  const y = position.y / scale;
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

function groupAtPoint(position: { x: number; y: number }) {
  const scale = window.devicePixelRatio || 1;
  const node = document.elementFromPoint(position.x / scale, position.y / scale);
  if (!(node instanceof Element)) return null;
  return node.closest("[data-group-id]")?.getAttribute("data-group-id") ?? null;
}

function groupFromTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) return null;
  return target.closest("[data-group-id]")?.getAttribute("data-group-id") ?? null;
}

/** Adds folders dropped from the file manager as projects, and opens dropped files. */
export function useProjectDrop(rootRef: RefObject<HTMLElement | null>, enabled = true) {
  const [dragOver, setDragOver] = useState(false);
  const acceptedDrop = useRef(0);
  const addDropped = useCallback(async (paths: string[], groupId?: string | null) => {
    const now = Date.now();
    if (now - acceptedDrop.current < 400) return;
    acceptedDrop.current = now;
    try {
      const isFolder = await foldersPresent(paths);
      const folders = paths.filter((_, index) => isFolder[index]);
      if (folders.length > 0) await addProjectFolders(folders, groupId);
      const files = paths.filter((_, index) => !isFolder[index]);
      if (files.length) await openFiles(files, "agent");
    } catch (caught) {
      usePrompts.getState().setNotice(messageOf(caught));
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let unlisten: (() => void) | null = null;
    let cancel = false;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (cancel) return;
        const payload = event.payload;
        if (payload.type === "leave") {
          setDragOver(false);
          return;
        }
        const inside = pointInTree(rootRef.current, payload.position);
        if (payload.type === "drop") {
          setDragOver(false);
          if (inside) void addDropped(payload.paths, groupAtPoint(payload.position));
          return;
        }
        setDragOver(inside);
      })
      .then((stop) => {
        if (cancel) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      cancel = true;
      unlisten?.();
    };
  }, [addDropped, enabled]);

  const dropHandlers = {
    onDragOver: (event: DragEvent) => {
      if (![...event.dataTransfer.types].includes("Files")) return;
      event.preventDefault();
      setDragOver(true);
    },
    onDragLeave: (event: DragEvent) => {
      const next = event.relatedTarget;
      if (next instanceof Node && event.currentTarget.contains(next)) return;
      setDragOver(false);
    },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      setDragOver(false);
      const paths = [...event.dataTransfer.files]
        .map((file) => (file as File & { path?: string }).path)
        .filter((path): path is string => Boolean(path));
      if (paths.length > 0) void addDropped(paths, groupFromTarget(event.target));
    },
  };
  return { dragOver, dropHandlers };
}
