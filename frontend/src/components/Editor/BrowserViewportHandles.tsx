import { useRef } from "react";
import { dragDistance, resize } from "@/lib/browser-viewport";
import type { BrowserViewport } from "../../../../types/git";

export function BrowserViewportHandles({ id, preview, scale, area, change }: {
  area: { width: number; height: number };
  id: string; preview: BrowserViewport; scale: number; change: (p: BrowserViewport) => void;
}) {
  const drag = useRef<{ x:number; y:number; scale:number; initial:BrowserViewport; area: typeof area } | null>(null);
  return <>{(["width","height","both"] as const).map((axis,i) =>
    <button id={id+"-"+axis} key={axis} aria-label={"Resize viewport "+axis}
      className={"absolute touch-none rounded bg-zinc-600 hover:bg-sky-400 focus-visible:bg-sky-400 "+[
        "-right-2.5 top-1/3 h-1/3 w-2 cursor-ew-resize",
        "-bottom-2.5 left-1/3 h-2 w-1/3 cursor-ns-resize",
        "-bottom-2.5 -right-2.5 size-2 cursor-nwse-resize",
      ][i]}
      onPointerDown={e => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x:e.clientX, y:e.clientY, scale, initial:preview, area };
      }}
      onPointerMove={e => {
        const d = drag.current;
        if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const dx = i === 1 ? 0 : dragDistance(d.initial.width * d.scale, d.area.width, e.clientX - d.x);
        const dy = i === 0 ? 0 : dragDistance(d.initial.height * d.scale, d.area.height, e.clientY - d.y);
        change(resize(d.initial, dx, dy, d.scale));
      }}
      onPointerCancel={() => { if (drag.current) change(drag.current.initial); drag.current = null; }}
      onLostPointerCapture={() => { drag.current = null; }}
      onKeyDown={e => {
        const dx = e.key==="ArrowLeft" ? -1 : e.key==="ArrowRight" ? 1 : 0;
        const dy = e.key==="ArrowUp" ? -1 : e.key==="ArrowDown" ? 1 : 0;
        if (!dx && !dy) return;
        e.preventDefault();
        change(resize(preview, i===1 ? 0 : dx, i===0 ? 0 : dy, e.shiftKey ? 0.1 : 1));
      }} />)}</>;
}
