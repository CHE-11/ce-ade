import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Minus, Plus, Scan } from "lucide-react";
import { cn } from "@/lib/cn";
import { fitCamera, fitGraph, forceLayout, graphLabels, zoomAt } from "@/lib/knowledge-graph-layout";
import { graphEdges, type VaultNote } from "@/lib/knowledge-index";

const tool = "inline-flex h-6 min-w-6 items-center justify-center rounded text-zinc-300 hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-sky-400 disabled:opacity-40";
const arrows = new Map([["ArrowLeft", [48, 0]], ["ArrowRight", [-48, 0]], ["ArrowUp", [0, 48]], ["ArrowDown", [0, -48]]]);

export function KnowledgeGraphCanvas({ notes, active, onOpen }: {
  notes: VaultNote[];
  active: string;
  onOpen: (path: string) => void;
}) {
  const pane = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [camera, setCamera] = useState(fitCamera);
  const [hover, setHover] = useState("");
  const [focus, setFocus] = useState("");
  const zoom = (factor: number) => setCamera(view => zoomAt(view, factor));

  useLayoutEffect(() => {
    const el = pane.current!;
    const resize = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setSize({ width, height });
    });
    resize.observe(el);
    function wheel(event: WheelEvent) {
      if (!event.deltaY) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = el.getBoundingClientRect();
      const anchor = { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 };
      const delta = event.deltaY * (event.deltaMode === 0 ? 1 : 16);
      const factor = Math.exp(-Math.max(-0.4, Math.min(0.4, delta * (event.ctrlKey ? 0.01 : 0.002))));
      setCamera(view => zoomAt(view, factor, anchor));
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      resize.disconnect();
      el.removeEventListener("wheel", wheel);
    };
  }, []);

  const graph = useMemo(() => {
    const index = new Map(notes.map((note, i) => [note.path, i]));
    const links = graphEdges(notes).filter(edge => index.has(edge.to));
    return {
      points: forceLayout(notes.map(note => note.path), links),
      edges: links.map(edge => ({ from: index.get(edge.from)!, to: index.get(edge.to)! })),
    };
  }, [notes]);
  const fitted = useMemo(() => fitGraph(graph.points, size), [graph, size]);
  const points = useMemo(() => fitted.map((p, i) => {
    const note = notes[i];
    const degree = graph.points[i].degree;
    return {
      id: note.path, note, i, degree,
      x: size.width / 2 + camera.x + p.x * camera.zoom,
      y: size.height / 2 + camera.y + p.y * camera.zoom,
      priority: note.absolute === active ? Infinity : degree,
      labelWidth: Math.min(110 + 28 * camera.zoom, note.title.length * 7 + 14),
    };
  }), [active, camera, fitted, graph, notes, size]);
  const visible = useMemo(() => points.filter(p => p.x >= 0 && p.x <= size.width && p.y >= 0 && p.y <= size.height), [points, size]);
  const labels = useMemo(() => graphLabels(visible, size), [visible, size]);
  const target = visible.find(p => p.id === (hover || focus));
  const selected = target ?? visible.find(p => p.note.absolute === active);
  const density = Math.min(1, Math.sqrt(size.width * size.height / visible.length) / 48);
  const neighbors = new Set<number>();
  if (selected) {
    for (const { from, to } of graph.edges) {
      if (from === selected.i) neighbors.add(to);
      if (to === selected.i) neighbors.add(from);
    }
  }

  return (
    <>
      <div
        id="knowledge-graph-canvas"
        ref={pane}
        tabIndex={0}
        role="group"
        aria-label="Knowledge graph. Scroll to zoom, drag to pan, or use plus, minus, arrow keys and 0 to fit."
        className="relative min-h-40 flex-1 cursor-grab touch-none overflow-clip rounded select-none focus-visible:outline-1 focus-visible:outline-sky-500 active:cursor-grabbing"
        onKeyDown={event => {
          if (event.ctrlKey || event.altKey || event.metaKey) return;
          const pan = arrows.get(event.key);
          if (pan) setCamera(view => ({ ...view, x: view.x + pan[0], y: view.y + pan[1] }));
          else if (event.key === "+" || event.key === "=") zoom(1.25);
          else if (event.key === "-") zoom(0.8);
          else if (event.key === "0") setCamera(fitCamera);
          else return;
          event.preventDefault();
          event.stopPropagation();
        }}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
          const button = (event.target as Element).closest("button");
          (button ?? event.currentTarget).setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          const start = drag.current;
          if (!start || start.id !== event.pointerId) return;
          const dx = event.clientX - start.x;
          const dy = event.clientY - start.y;
          if (!start.moved && Math.hypot(dx, dy) < 4) return;
          // Transfer capture only after a drag so a normal click still reaches the note.
          if (!start.moved) event.currentTarget.setPointerCapture(event.pointerId);
          start.moved = true;
          start.x = event.clientX;
          start.y = event.clientY;
          setCamera(view => ({ ...view, x: view.x + dx, y: view.y + dy }));
        }}
        onPointerUp={() => { drag.current = null; }}
        onPointerCancel={() => { drag.current = null; }}
      >
        <svg id="knowledge-graph-svg" aria-hidden="true" className="pointer-events-none absolute inset-0 size-full">
          {graph.edges.map(({ from, to }, index) => {
            const lit = from === selected?.i || to === selected?.i;
            return (
              <line id={"knowledge-graph-edge-" + index} key={index}
                x1={points[from].x} y1={points[from].y} x2={points[to].x} y2={points[to].y}
                className={cn("stroke-zinc-500", lit ? "stroke-sky-400/70" : target ? "opacity-15" : "opacity-35")} />
            );
          })}
        </svg>
        {visible.map(({ note, id, i, degree, x, y }) => {
          const current = note.absolute === active;
          const highlighted = selected?.i === i;
          const diameter = current ? 13 : Math.max(3, density * Math.min(12, 6 + Math.sqrt(degree) * 1.4));
          const label = labels.get(id);
          return (
            <button
              id={"knowledge-graph-node-" + i}
              key={id}
              type="button"
              aria-label={note.title}
              title={note.title + "\n" + note.path}
              className={cn("absolute grid size-[20px] cursor-pointer place-items-center rounded-full focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-sky-400",
                current && "z-1",
                target && !highlighted && !neighbors.has(i) && !current && "opacity-40")}
              style={{ left: x - 10, top: y - 10 }}
              onPointerEnter={() => setHover(id)}
              onPointerLeave={() => setHover("")}
              onFocus={() => setFocus(id)}
              onBlur={() => setFocus("")}
              onClick={() => onOpen(note.absolute)}
            >
              <span id={"knowledge-graph-dot-" + i} style={{ width: diameter, height: diameter }}
                className={cn("rounded-full", degree ? "bg-zinc-400" : "bg-zinc-500",
                  neighbors.has(i) && "bg-sky-300", (current || highlighted) && "bg-sky-400 ring-4 ring-sky-400/20")} />
              {label && (
                <span id={"knowledge-graph-label-" + i}
                  className={cn("absolute truncate rounded-sm bg-zinc-950/85 px-1 text-center text-[12px] leading-[18px] text-zinc-300",
                    (current || highlighted) && "font-medium text-sky-300")}
                  style={{ left: label.x - x + 10, top: label.y - y + 10, width: label.width }}>
                  {note.title}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div id="knowledge-graph-toolbar" className="mt-2 flex shrink-0 items-center gap-1 border-t border-zinc-800 pt-2 text-[11px]">
        <span id="knowledge-graph-summary" className="min-w-0 flex-1 truncate text-zinc-400" title={selected?.id}>
          {selected && <span id="knowledge-graph-selection" className="text-sky-300">{selected.note.title} · </span>}
          {target ? target.id : notes.length + (notes.length === 1 ? " note" : " notes") + " · Scroll to zoom · Drag to pan"}
        </span>
        <button id="knowledge-graph-zoom-out" type="button" title="Zoom out (-)" aria-label="Zoom out" className={tool} disabled={camera.zoom <= 0.25} onClick={() => zoom(0.8)}>
          <Minus size={14} />
        </button>
        <span id="knowledge-graph-zoom" className="w-10 text-center text-zinc-300 tabular-nums">{Math.round(camera.zoom * 100)}%</span>
        <button id="knowledge-graph-zoom-in" type="button" title="Zoom in (+)" aria-label="Zoom in" className={tool} disabled={camera.zoom >= 32} onClick={() => zoom(1.25)}>
          <Plus size={14} />
        </button>
        <button id="knowledge-graph-fit" type="button" title="Fit graph (0)" className={cn(tool, "gap-1 px-1.5")} onClick={() => setCamera(fitCamera)}>
          <Scan size={14} /> Fit
        </button>
      </div>
    </>
  );
}
