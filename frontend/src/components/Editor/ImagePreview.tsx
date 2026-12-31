import { Minus, Plus } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type SyntheticEvent } from "react";
import { cn } from "../../lib/cn";
import { observeResize } from "../../lib/observe-resize";
import { fileName } from "../../lib/paths";
import { messageOf } from "../../lib/tree";
import { readBinaryFile } from "../../lib/workbench-client";

const MIN_SCALE = 0.01;
const MAX_SCALE = 40;
const ZOOM_FACTOR = 1.25;
const WHEEL_DIVISOR = 280;
const FIT_PAD = 48;
const PAN_STEP = 48;
const DRAG_THRESHOLD = 3;

const FIT_VIEW: View = { mode: "fit" };

type Size = { w: number; h: number };
type Frame = { scale: number; x: number; y: number };
type View = { mode: "fit" } | { mode: "free"; scale: number; x: number; y: number };
type Drag = { pointerId: number; originX: number; originY: number; panX: number; panY: number; scale: number; moved: boolean };

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatZoom(scale: number) {
  const percent = scale * 100;
  if (percent < 10) return `${percent.toFixed(1)}%`;
  return `${Math.round(percent)}%`;
}

function fitScale(viewW: number, viewH: number, imgW: number, imgH: number) {
  if (viewW <= 0 || viewH <= 0 || imgW <= 0 || imgH <= 0) return 1;
  const availW = Math.max(1, viewW - FIT_PAD);
  const availH = Math.max(1, viewH - FIT_PAD);
  return Math.min(1, availW / imgW, availH / imgH);
}

function zoomFloor(fitted: number) {
  return Math.min(MIN_SCALE, fitted);
}

function clampScale(scale: number, floor: number) {
  return Math.min(MAX_SCALE, Math.max(floor, scale));
}

function wheelPixels(delta: number, mode: number, page: number) {
  if (mode === WheelEvent.DOM_DELTA_LINE) return delta * 16;
  if (mode === WheelEvent.DOM_DELTA_PAGE) return delta * page;
  return delta;
}

function readFrame(natural: Size | null, viewport: Size, view: View): Frame {
  const fitted = natural ? fitScale(viewport.w, viewport.h, natural.w, natural.h) : 1;
  if (view.mode === "fit") return { scale: fitted, x: 0, y: 0 };
  return { scale: view.scale, x: view.x, y: view.y };
}

/** Keeps the image point under the cursor fixed while the scale changes. */
function zoomAround(frame: Frame, clientX: number, clientY: number, nextScale: number, rect: DOMRect): View {
  const cx = clientX - rect.left - rect.width / 2;
  const cy = clientY - rect.top - rect.height / 2;
  const ratio = frame.scale === 0 ? 1 : nextScale / frame.scale;
  return {
    mode: "free",
    scale: nextScale,
    x: cx - (cx - frame.x) * ratio,
    y: cy - (cy - frame.y) * ratio,
  };
}

const zoomButton = "flex size-5 items-center justify-center rounded hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40";

type ImagePreviewProps = { path: string } & (
  | { project: string; mtimeMs: number; loaded?: never; id?: never }
  | { project?: never; mtimeMs?: never; loaded: { source: string; size: number }; id: string }
);

export function ImagePreview({ project, path, mtimeMs, loaded, id = "image-preview" }: ImagePreviewProps) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const naturalRef = useRef<Size | null>(null);
  const viewportRef = useRef<Size>({ w: 0, h: 0 });
  const viewRef = useRef<View>(FIT_VIEW);
  const dragRef = useRef<Drag | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [size, setSize] = useState(0);
  const [natural, setNatural] = useState<Size | null>(null);
  const [viewport, setViewport] = useState<Size>({ w: 0, h: 0 });
  const [view, setView] = useState<View>(FIT_VIEW);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const commit = (next: View) => {
    viewRef.current = next;
    setView(next);
  };

  const frameOf = () => readFrame(naturalRef.current, viewportRef.current, viewRef.current);

  const floorOf = () => {
    const current = naturalRef.current;
    if (!current) return MIN_SCALE;
    return zoomFloor(fitScale(viewportRef.current.w, viewportRef.current.h, current.w, current.h));
  };

  const zoomAt = (clientX: number, clientY: number, nextScale: number) => {
    const canvas = canvasRef.current;
    if (!canvas || !naturalRef.current) return;
    const frame = frameOf();
    const scale = clampScale(nextScale, floorOf());
    if (viewRef.current.mode === "fit" && Math.abs(scale - frame.scale) < 1e-6) return;
    commit(zoomAround(frame, clientX, clientY, scale, canvas.getBoundingClientRect()));
  };

  const zoomBy = (factor: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, frameOf().scale * factor);
  };

  const panBy = (dx: number, dy: number) => {
    if (!naturalRef.current) return;
    const frame = frameOf();
    commit({ mode: "free", scale: frame.scale, x: frame.x + dx, y: frame.y + dy });
  };

  const showActual = () => commit({ mode: "free", scale: 1, x: 0, y: 0 });
  const showFit = () => commit(FIT_VIEW);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const measure = () => {
      const next = { w: canvas.clientWidth, h: canvas.clientHeight };
      if (viewportRef.current.w === next.w && viewportRef.current.h === next.h) return;
      viewportRef.current = next;
      setViewport(next);
    };
    measure();
    const stopResize = observeResize(canvas, measure);
    return stopResize;
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      const current = naturalRef.current;
      if (!current) return;
      event.preventDefault();
      event.stopPropagation();
      const width = canvas.clientWidth || 1;
      const height = canvas.clientHeight || 1;
      const dx = wheelPixels(event.deltaX, event.deltaMode, width);
      const dy = wheelPixels(event.deltaY, event.deltaMode, height);
      if (Math.abs(dx) < 0.4 && Math.abs(dy) < 0.4) return;
      const frame = readFrame(current, viewportRef.current, viewRef.current);
      if (!event.ctrlKey && Math.abs(dx) > Math.abs(dy)) {
        commit({ mode: "free", scale: frame.scale, x: frame.x - dx, y: frame.y });
        return;
      }
      const floor = zoomFloor(fitScale(viewportRef.current.w, viewportRef.current.h, current.w, current.h));
      const nextScale = clampScale(frame.scale * Math.exp(-dy / WHEEL_DIVISOR), floor);
      if (viewRef.current.mode === "fit" && Math.abs(nextScale - frame.scale) < 1e-6) return;
      commit(zoomAround(frame, event.clientX, event.clientY, nextScale, canvas.getBoundingClientRect()));
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const { cursor, userSelect } = document.body.style;
    document.body.style.cursor = "grabbing";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = cursor;
      document.body.style.userSelect = userSelect;
    };
  }, [dragging]);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setSource(null);
    setSize(0);
    setNatural(null);
    naturalRef.current = null;
    commit(FIT_VIEW);
    if (loaded) {
      setSource(loaded.source);
      setSize(loaded.size);
      return;
    }
    void readBinaryFile(project, path)
      .then((file) => {
        if (cancelled) return;
        setSource(`data:${file.mime};base64,${file.base64}`);
        setSize(file.size);
      })
      .catch((caught) => {
        if (!cancelled) setError(messageOf(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [project, path, mtimeMs, loaded]);

  const fitted = natural ? fitScale(viewport.w, viewport.h, natural.w, natural.h) : 1;
  const scale = view.mode === "fit" ? fitted : view.scale;
  const x = view.mode === "fit" ? 0 : view.x;
  const y = view.mode === "fit" ? 0 : view.y;
  const ready = Boolean(source && natural && viewport.w > 0 && viewport.h > 0);
  const floor = zoomFloor(fitted);
  const atMin = scale <= floor + 1e-4;
  const atMax = scale >= MAX_SCALE - 1e-4;

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !naturalRef.current) return;
    const frame = frameOf();
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    dragRef.current = {
      pointerId: event.pointerId,
      originX: event.clientX,
      originY: event.clientY,
      panX: frame.x,
      panY: frame.y,
      scale: frame.scale,
      moved: false,
    };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.originX;
    const dy = event.clientY - drag.originY;
    if (!drag.moved) {
      if (dx * dx + dy * dy < DRAG_THRESHOLD * DRAG_THRESHOLD) return;
      drag.moved = true;
      setDragging(true);
    }
    commit({ mode: "free", scale: drag.scale, x: drag.panX + dx, y: drag.panY + dy });
  };

  const onDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!naturalRef.current || !canvasRef.current) return;
    event.preventDefault();
    const frame = frameOf();
    const atActual = viewRef.current.mode === "free" && Math.abs(frame.scale - 1) < 0.02;
    if (atActual) {
      showFit();
      return;
    }
    commit(zoomAround(frame, event.clientX, event.clientY, 1, canvasRef.current.getBoundingClientRect()));
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing || !naturalRef.current) return;
    const key = event.key;
    if (key === "+" || key === "=" || key === "Add") {
      event.preventDefault();
      zoomBy(ZOOM_FACTOR);
      return;
    }
    if (key === "-" || key === "_" || key === "Subtract") {
      event.preventDefault();
      zoomBy(1 / ZOOM_FACTOR);
      return;
    }
    if (key === "0") {
      event.preventDefault();
      showActual();
      return;
    }
    if (key === "Home" || key === "f" || key === "F") {
      event.preventDefault();
      showFit();
      return;
    }
    const step = event.shiftKey ? PAN_STEP * 4 : PAN_STEP;
    if (key === "ArrowLeft") panBy(step, 0);
    else if (key === "ArrowRight") panBy(-step, 0);
    else if (key === "ArrowUp") panBy(0, step);
    else if (key === "ArrowDown") panBy(0, -step);
    else return;
    event.preventDefault();
  };

  const onLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    const image = event.currentTarget;
    const w = image.naturalWidth || image.width;
    const h = image.naturalHeight || image.height;
    if (!w || !h) {
      setError("This image has no display size.");
      return;
    }
    const next = { w, h };
    naturalRef.current = next;
    setNatural(next);
  };

  return (
    <div id={id} className="flex min-h-0 flex-1 flex-col">
      <div
        id={id + "-canvas"}
        ref={canvasRef}
        tabIndex={ready ? 0 : -1}
        aria-label={ready && natural ? `${fileName(path)}, ${formatZoom(scale)}. Scroll to zoom, drag to pan.` : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={onDoubleClick}
        onKeyDown={onKeyDown}
        onDragStart={(event) => event.preventDefault()}
        className={cn(
          "checkerboard relative min-h-0 min-w-0 flex-1 touch-none overflow-hidden outline-none select-none focus-visible:ring-2 focus-visible:ring-sky-400 focus-visible:ring-inset",
          ready && !dragging && "cursor-grab",
          dragging && "cursor-grabbing",
        )}
      >
        {error ? (
          <p id={id + "-error"} className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-red-300">
            {error}
          </p>
        ) : !natural ? (
          <p id={id + "-loading"} className="absolute inset-0 flex items-center justify-center text-sm text-zinc-500">
            Loading image…
          </p>
        ) : null}
        {source && !error ? (
          <div
            id={id + "-stage"}
            className={cn("pointer-events-none absolute top-1/2 left-1/2 origin-center", !ready && "invisible")}
            style={natural ? { width: natural.w, height: natural.h, transform: `translate(calc(-50% + ${x}px), calc(-50% + ${y}px)) scale(${scale})` } : undefined}
          >
            <img
              id={id + "-image"}
              src={source}
              alt={fileName(path)}
              draggable={false}
              decoding="async"
              onLoad={onLoad}
              style={{ imageRendering: scale >= 2 ? "pixelated" : "auto" }}
              className={natural ? "block h-full w-full max-h-none max-w-none" : "block max-h-none max-w-none"}
            />
          </div>
        ) : null}
      </div>
      <div id={id + "-footer"} className="flex h-7 shrink-0 items-center gap-3 border-t border-zinc-800 px-3 text-[11px] text-zinc-400">
        <span id={id + "-name"} className="min-w-0 truncate">
          {fileName(path)}
        </span>
        {natural ? (
          <span id={id + "-dimensions"} className="shrink-0">
            {natural.w} × {natural.h}
          </span>
        ) : null}
        {size ? (
          <span id={id + "-size"} className="shrink-0">
            {formatSize(size)}
          </span>
        ) : null}
        {natural ? (
          <div id={id + "-zoom"} className="ml-auto flex shrink-0 items-center">
            <button id={id + "-zoom-out"} type="button" title="Zoom out" aria-label="Zoom out" disabled={atMin} onClick={() => zoomBy(1 / ZOOM_FACTOR)} className={zoomButton}>
              <Minus id={id + "-zoom-out-icon"} size={12} />
            </button>
            <button
              id={id + "-zoom-level"}
              type="button"
              title="Actual size (0)" aria-label={`Actual size, currently ${formatZoom(scale)}`}
              onClick={showActual}
              className="h-5 min-w-12 rounded px-1 tabular-nums hover:bg-zinc-800 hover:text-zinc-100"
            >
              {formatZoom(scale)}
            </button>
            <button id={id + "-zoom-in"} type="button" title="Zoom in" aria-label="Zoom in" disabled={atMax} onClick={() => zoomBy(ZOOM_FACTOR)} className={zoomButton}>
              <Plus id={id + "-zoom-in-icon"} size={12} />
            </button>
            <button
              id={id + "-fit"}
              type="button"
              title="Fit to window (F)"
              aria-pressed={view.mode === "fit"}
              onClick={showFit}
              className={cn("h-5 rounded px-1.5 hover:bg-zinc-800 hover:text-zinc-100", view.mode === "fit" && "bg-zinc-800 text-zinc-100")}
            >
              Fit
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
