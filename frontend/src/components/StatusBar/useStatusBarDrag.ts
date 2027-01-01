import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { cn } from "../../lib/cn";

type Target = { key: string; after: boolean };
type Drag = { source: string; vertical: boolean; target: Target | null };

function dropTarget(event: PointerEvent, vertical: boolean): Target | null {
  const container = event.currentTarget.closest(vertical ? "[role=menu]" : "footer");
  if (!container) return null;
  const { clientX: x, clientY: y } = event;
  const bounds = container.getBoundingClientRect();
  if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return null;
  if (vertical && event.type === "pointermove") {
    if (y < bounds.top + 24) container.scrollTop -= 12;
    if (y > bounds.bottom - 24) container.scrollTop += 12;
  }

  let closest: Target | null = null;
  let distance = Infinity;
  for (const item of container.querySelectorAll<HTMLElement>("[data-status-item]")) {
    const rect = item.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const offset = vertical ? y - rect.top : x - rect.left;
    const size = vertical ? rect.height : rect.width;
    const gap = Math.max(0, -offset, offset - size);
    if (gap < distance) {
      closest = { key: item.dataset.statusItem!, after: offset >= size / 2 };
      distance = gap;
    }
  }
  return closest;
}

export function useStatusBarDrag(enabled: boolean, move: (source: string, target: Target) => void) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const [drag, setDrag] = useState<Drag | null>(null);

  useEffect(() => {
    function cancel() {
      if (start.current) suppressClick.current = true;
      start.current = null;
      setDrag(null);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || !start.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
    };
  }, []);

  return (key: string, vertical: boolean, className?: string) => {
    const active = drag?.vertical === vertical;
    const target = active && drag.target?.key === key ? drag.target : null;
    return {
      "data-status-item": key,
      className: cn("relative select-none", className,
        active && "cursor-grabbing [&_*]:cursor-grabbing",
        active && drag.source === key && "opacity-50",
        target && "after:pointer-events-none after:absolute after:z-10 after:bg-sky-400",
        target && (vertical ? "after:inset-x-1 after:h-0.5" : "after:inset-y-0.5 after:w-0.5"),
        target && (vertical
          ? target.after ? "after:bottom-0" : "after:top-0"
          : target.after ? "after:right-0" : "after:left-0")),
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (event.button !== 0 || !event.isPrimary || !(event.target instanceof Element)) return;
        suppressClick.current = false;
        if (!enabled || !event.currentTarget.contains(event.target) || event.target.closest("[popover]")) return;
        const button = event.target.closest("button");
        // The flexible space around tasks is a drop target even when tasks are hidden.
        if (!vertical && key === "tasks" && !button) return;
        // Capture on the control so a changing icon can't interrupt a drag or swallow a click.
        (button ?? event.currentTarget).setPointerCapture(event.pointerId);
        start.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      },
      onPointerMove(event: PointerEvent<HTMLDivElement>) {
        const origin = start.current;
        if (!origin || origin.id !== event.pointerId) return;
        if (!suppressClick.current && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) < 5) return;
        suppressClick.current = true;
        const target = dropTarget(event, vertical);
        setDrag(prev => prev?.source === key && prev.target?.key === target?.key && prev.target?.after === target?.after
          ? prev : { source: key, vertical, target });
      },
      onPointerUp(event: PointerEvent<HTMLDivElement>) {
        if (start.current?.id !== event.pointerId) return;
        start.current = null;
        setDrag(null);
        const to = suppressClick.current && dropTarget(event, vertical);
        if (to && to.key !== key) move(key, to);
      },
      onLostPointerCapture(event: PointerEvent<HTMLDivElement>) {
        if (start.current?.id !== event.pointerId) return;
        start.current = null;
        setDrag(null);
      },
      onClickCapture(event: MouseEvent<HTMLDivElement>) {
        if (!suppressClick.current || !event.detail) return;
        event.preventDefault();
        event.stopPropagation();
      },
    };
  };
}
