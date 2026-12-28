import { useLayoutEffect, useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { VaultNote } from "@/lib/knowledge-index";

export type HoverTarget = {
  item: VaultNote | string;
  element: Element;
  x: number;
  y: number;
  modified: boolean;
};

export type HoverHandler = (item: VaultNote | string, event: ReactMouseEvent) => void;

export function KnowledgeHoverPreview({ target, notes, onDismiss }: {
  target: HoverTarget;
  notes: readonly VaultNote[];
  onDismiss: (target: null) => void;
}) {
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    let { x, y } = target;
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    const dismiss = () => {
      controller.abort();
      onDismiss(null);
    };
    const update = (event: MouseEvent | KeyboardEvent) => {
      if (!target.element.isConnected) return dismiss();
      if ("clientX" in event) {
        x = event.clientX;
        y = event.clientY;
      }
      setCursor(event.ctrlKey || event.metaKey ? { x, y } : null);
    };
    setCursor(target.modified ? { x, y } : null);
    window.addEventListener("mousemove", update, options);
    window.addEventListener("keydown", update, options);
    window.addEventListener("keyup", update, options);
    window.addEventListener("blur", dismiss, options);
    window.addEventListener("pointerdown", dismiss, options);
    window.addEventListener("scroll", dismiss, options);
    target.element.addEventListener("mouseleave", dismiss, options);
    return () => controller.abort();
  }, [target, onDismiss]);

  const item = cursor ? target.item : null;
  const body = useMemo(() => {
    if (!item) return "";
    if (typeof item === "string") {
      return notes.filter(note => note.tags.includes(item)).slice(0, 8).map(note => note.title).join("\n") || "No notes with this tag.";
    }
    return item.text.replace(/^---[\s\S]*?---\s*/, "").trim().slice(0, 280) || item.path;
  }, [item, notes]);
  if (!cursor || !item) return null;
  const title = typeof item === "string" ? "#" + item : item.title;
  return (
    <div
      id="knowledge-hover-preview"
      className="pointer-events-none fixed z-40 w-72 max-w-full rounded-md border border-zinc-700 bg-zinc-900 p-3 shadow-xl"
      style={{ left: Math.max(0, Math.min(cursor.x + 12, window.innerWidth - 300)), top: Math.max(0, Math.min(cursor.y + 16, window.innerHeight - 200)) }}
    >
      <p id="knowledge-hover-preview-title" className="truncate text-xs font-medium text-zinc-100">{title}</p>
      <p id="knowledge-hover-preview-body" className="mt-1 line-clamp-6 text-[11px] leading-5 break-words whitespace-pre-line text-zinc-400">{body}</p>
      <p id="knowledge-hover-preview-hint" className="mt-2 text-[10px] text-zinc-500">Release Ctrl to hide the preview</p>
    </div>
  );
}
