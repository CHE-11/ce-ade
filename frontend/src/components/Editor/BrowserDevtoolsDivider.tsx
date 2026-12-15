import { useRef } from "react";
import { split } from "@/lib/browser-devtools";

export function BrowserDevtoolsDivider({ id, width, ratio, change }: {
  id: string; width: number; ratio: number; change: (ratio: number) => void;
}) {
  const start = useRef(0);
  const set = (x: number) => change(split(width, x / Math.max(1,width-8)) / Math.max(1,width-8));
  return <div id={id} role="separator" aria-orientation="vertical" aria-label="Resize developer tools"
    aria-valuenow={Math.round(ratio*100)} tabIndex={0}
    className="w-2 shrink-0 cursor-col-resize touch-none bg-zinc-800 hover:bg-sky-600 focus-visible:bg-sky-600"
    onDoubleClick={() => change(0.62)}
    onKeyDown={e => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        set(split(width,ratio)+(e.key === "ArrowLeft" ? -12 : 12));
      }
    }}
    onPointerDown={e => {
      start.current = e.clientX - split(width,ratio);
      e.currentTarget.setPointerCapture(e.pointerId);
    }}
    onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) set(e.clientX-start.current); }} />;
}
