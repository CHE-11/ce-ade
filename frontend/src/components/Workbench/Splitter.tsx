import type { KeyboardEvent, PointerEvent } from "react";
import { cn } from "../../lib/cn";

type Props = {
  id: string;
  /** `vertical` sits between columns, `horizontal` between rows. */
  orientation: "vertical" | "horizontal";
  size: number;
  min: number;
  max: number;
  /** The panel grows when the pointer moves left or up, as with right and bottom panels. */
  invert?: boolean;
  onResize: (size: number) => void;
  onCommit?: (size: number) => void;
  onReset?: () => void;
  label: string;
};

export function Splitter({ id, orientation, size, min, max, invert = false, onResize, onCommit, onReset, label }: Props) {
  const clamp = (value: number) => Math.round(Math.min(max, Math.max(min, value)));

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const start = orientation === "vertical" ? event.clientX : event.clientY;
    const startSize = size;
    let latest = startSize;
    document.body.classList.add(orientation === "vertical" ? "resizing-columns" : "resizing-rows");
    const move = (moveEvent: globalThis.PointerEvent) => {
      const position = orientation === "vertical" ? moveEvent.clientX : moveEvent.clientY;
      const delta = (position - start) * (invert ? -1 : 1);
      latest = clamp(startSize + delta);
      onResize(latest);
    };
    const up = () => {
      document.body.classList.remove("resizing-columns", "resizing-rows");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      onCommit?.(latest);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const grow = orientation === "vertical" ? (invert ? "ArrowLeft" : "ArrowRight") : invert ? "ArrowUp" : "ArrowDown";
    const shrink = orientation === "vertical" ? (invert ? "ArrowRight" : "ArrowLeft") : invert ? "ArrowDown" : "ArrowUp";
    if (event.key !== grow && event.key !== shrink) return;
    event.preventDefault();
    const next = clamp(size + (event.key === grow ? 16 : -16));
    onResize(next);
    onCommit?.(next);
  };

  return (
    <div
      id={id}
      role="separator"
      aria-label={label}
      aria-orientation={orientation}
      aria-valuenow={size}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
      className={cn("splitter", orientation === "vertical" ? "splitter-vertical" : "splitter-horizontal")}
    />
  );
}
