import { useEffect, useState } from "react";
import type { VaultNote } from "@/lib/knowledge-index";

export type HoverTarget = {
  x: number;
  y: number;
  title: string;
  body: string;
  path?: string;
};

type Props = {
  target: HoverTarget | null;
  onOpen?: (path: string) => void;
};

export function KnowledgeHoverPreview({ target, onOpen }: Props) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!target) {
      setVisible(false);
      return;
    }
    const timer = window.setTimeout(() => setVisible(true), 280);
    return () => window.clearTimeout(timer);
  }, [target]);
  useEffect(() => {
    if (!target?.path || !onOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Control" || event.key === "Meta") onOpen(target.path!);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onOpen, target]);
  if (!target || !visible) return null;
  return (
    <div
      id="knowledge-hover-preview"
      className="pointer-events-none fixed z-40 w-72 rounded-md border border-zinc-700 bg-zinc-900 p-3 shadow-xl"
      style={{ left: Math.min(target.x + 12, window.innerWidth - 300), top: Math.min(target.y + 16, window.innerHeight - 180) }}
    >
      <p id="knowledge-hover-preview-title" className="truncate text-xs font-medium text-zinc-100">{target.title}</p>
      <p id="knowledge-hover-preview-body" className="mt-1 line-clamp-6 text-[11px] leading-5 text-zinc-400">{target.body}</p>
      <p id="knowledge-hover-preview-hint" className="mt-2 text-[10px] text-zinc-500">Ctrl-hover or Ctrl-click to open</p>
    </div>
  );
}

export function noteHover(note: VaultNote | undefined, x: number, y: number): HoverTarget | null {
  if (!note) return null;
  return { x, y, title: note.title, body: note.text.replace(/^---[\s\S]*?---\s*/, "").trim().slice(0, 280) || note.path, path: note.absolute };
}

export function tagHover(tag: string, notes: readonly VaultNote[], x: number, y: number): HoverTarget {
  const hits = notes.filter(note => note.tags.includes(tag)).slice(0, 8);
  return { x, y, title: "#" + tag, body: hits.map(note => note.title).join("\n") || "No notes with this tag." };
}
