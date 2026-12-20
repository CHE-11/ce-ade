import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, GitFork, List, Maximize2, Minus, Plus, Scan, X } from "lucide-react";
import type { SwarmSnapshot } from "../../../../types/git";
import { cn } from "../../lib/cn";
import { fitGraphZoom, nodeHeight, nodeWidth, stepGraphZoom, taskGraph, taskStatus } from "../../lib/swarm-graph";

type Props = {
  id: string;
  workers: SwarmSnapshot["workers"];
  paused: boolean;
  inspect: (index: number) => void;
};

const colors: Record<string, string> = {
  running: "text-sky-300",
  done: "text-emerald-300",
  blocked: "text-amber-300",
  failed: "text-red-300",
  interrupted: "text-amber-300",
};

const tool = "inline-flex h-6 min-w-6 items-center justify-center rounded px-1 text-zinc-300 hover:bg-zinc-700 hover:text-white focus-visible:ring-1 focus-visible:ring-violet-300 disabled:opacity-40";

export const SwarmTaskGraph = memo(function SwarmTaskGraph(props: Props) {
  const { id, workers } = props;
  const graph = useMemo(() => taskGraph(workers), [workers]);
  const [selection, select] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (expanded) dialog.current?.showModal();
  }, [expanded]);
  const shared = { ...props, graph, selection, select };
  return <>
    <GraphView {...shared} expand={() => setExpanded(true)} />
    {expanded && <dialog id={id+"-dialog"} ref={dialog} data-covers-browser="" aria-modal="true" aria-labelledby={id+"-title"}
      className="m-auto h-[90vh] max-h-none w-[94vw] max-w-none overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900 p-0 text-xs text-zinc-300 shadow-2xl backdrop:bg-black/65"
      onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}
      onClose={() => setExpanded(false)}>
      <div id={id+"-panel"} className="flex h-full flex-col">
        <div id={id+"-titlebar"} className="flex items-center justify-between border-b border-zinc-800 px-4 py-2">
          <h2 id={id+"-title"} className="text-sm font-semibold text-zinc-100">Swarm task dependencies</h2>
          <button id={id+"-close"} type="button" className={tool} aria-label="Close graph" title="Close graph (Esc)"
            onClick={() => dialog.current?.close()}><X size={16}/></button>
        </div>
        <GraphView {...shared} id={id+"-large"} inspect={index => {
          dialog.current?.close();
          props.inspect(index);
        }}/>
      </div>
    </dialog>}
  </>;
});

type ViewProps = Props & {
  graph: ReturnType<typeof taskGraph>;
  selection: number | null;
  select: (index: number | null) => void;
  expand?: () => void;
};

function GraphView({ id, workers, paused, inspect, graph, selection, select, expand }: ViewProps) {
  const expanded = !expand;
  const [list, setList] = useState(false);
  const [zoom, setZoom] = useState<number | null>(expanded ? null : 100);
  const [fit, setFit] = useState(100);
  const current = selection ?? workers.findIndex(w => w.state === "running");
  const node = graph.nodes[current] ?? graph.nodes[0];
  const viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ x: number; y: number; clientX: number; clientY: number } | null>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const scale = zoom ?? fit;
  const hasNodes = !!node;
  useLayoutEffect(() => {
    const pane = viewport.current;
    if (!pane || list) return;
    const measure = () => {
      // Inline height follows the content. Fit against its cap to avoid a resize loop.
      const height = expanded ? pane.offsetHeight : parseFloat(getComputedStyle(pane).maxHeight);
      if (pane.offsetWidth && height) setFit(fitGraphZoom(graph, pane.offsetWidth - 2, height - 2));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    measure();
    return () => observer.disconnect();
  }, [expanded, graph.width, graph.height, list, hasNodes]);
  useLayoutEffect(() => {
    const pane = viewport.current;
    if (!pane || list) return;
    const wheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.deltaY || !canvas.current || pane.offsetWidth < 360) return;
      event.preventDefault();
      event.stopPropagation();
      const next = stepGraphZoom(scale, event.deltaY < 0 ? 1 : -1);
      if (scale === next) return;
      const { clientX, clientY } = event;
      const box = canvas.current.getBoundingClientRect();
      anchor.current = { x: (clientX - box.left) / box.width, y: (clientY - box.top) / box.height, clientX, clientY };
      setZoom(next);
    };
    pane.addEventListener("wheel", wheel, { passive: false });
    return () => pane.removeEventListener("wheel", wheel);
  }, [scale, list, hasNodes]);
  useLayoutEffect(() => {
    const pane = viewport.current;
    const target = selected.current;
    if (!pane || !target) return;
    // Wheel zoom keeps the point under the cursor stable, even when panned away from the selection.
    if (anchor.current && canvas.current) {
      const { x, y, clientX, clientY } = anchor.current;
      anchor.current = null;
      const canvasBox = canvas.current.getBoundingClientRect();
      pane.scrollLeft += canvasBox.left + x * canvasBox.width - clientX;
      pane.scrollTop += canvasBox.top + y * canvasBox.height - clientY;
      return;
    }
    // Keep the chat anchored. Only scroll the graph when the selection is off screen.
    const box = target.getBoundingClientRect();
    const frame = pane.getBoundingClientRect();
    if (box.left < frame.left || box.right > frame.left + pane.clientWidth) {
      pane.scrollLeft += box.left - frame.left + (box.width - pane.clientWidth) / 2;
    }
    if (box.top < frame.top || box.bottom > frame.top + pane.clientHeight) {
      pane.scrollTop += box.top - frame.top + (box.height - pane.clientHeight) / 2;
    }
  }, [node?.index, graph.width, graph.height, list, scale]);
  if (!node) return <p id={id+"-empty"} className="text-zinc-400">No assignments in this run.</p>;

  const worker = workers[node.index];
  const status = taskStatus(workers, node, paused);
  const label = (i: number) => `${i+1}. ${workers[i].task.role}`;
  const related = new Set([...node.parents, ...node.next, ...node.blockers]);
  const chain = new Set([node.index]);
  for (const direction of ["parents", "next"] as const) {
    const queue = [...node[direction]];
    while (queue.length) {
      const index=queue.pop()!;
      if (chain.has(index)) continue;
      chain.add(index);
      queue.push(...graph.nodes[index][direction]);
    }
  }
  function jump(i: number) {
    select(i);
    const target = document.getElementById(id+"-node-"+i);
    target?.focus({ preventScroll: true });

  }
  function links(key: string, title: string, indices: number[]) {
    if (!indices.length) return null;
    return <div id={id+key} className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span id={id+key+"-label"} className="text-zinc-400">{title}</span>
      {indices.map(i => <button id={id+key+i} key={i} type="button" onClick={() => jump(i)}
        className="break-words text-left text-violet-200 underline decoration-violet-400/40 hover:decoration-violet-200">
        {label(i)} · {workers[i].state}
      </button>)}
    </div>;
  }

  return <section id={id} className={cn("@container min-w-0", expanded ? "flex min-h-0 flex-1 flex-col gap-2 p-3" : "space-y-2")} aria-label="Task dependencies">
    <div id={id+"-header"} className="flex flex-wrap items-center gap-1">
      <span id={id+"-hint"} className="mr-auto text-zinc-400">{chain.size} linked tasks · {node.blockers.length} blockers</span>
      <button id={id+"-follow"} type="button" aria-pressed={selection===null} onClick={()=>select(null)}
        className="rounded px-1.5 py-1 hover:bg-zinc-800">{selection===null?"Following active":"Follow active"}</button>
      <button id={id+"-layout"} type="button" onClick={() => setList(!list)}
        className="hidden items-center gap-1 rounded px-1.5 py-1 text-zinc-300 hover:bg-zinc-800 @min-[360px]:flex">
        {list ? <GitFork size={13}/> : <List size={13}/>} {list ? "Show graph" : "Show list"}
      </button>
      {!list && <div id={id+"-zoom"} className="hidden items-center gap-0.5 rounded-md border border-zinc-700 bg-black/15 p-0.5 @min-[360px]:flex">
        <button id={id+"-zoom-out"} type="button" className={tool} title="Zoom out" aria-label="Zoom out"
          disabled={scale <= 10} onClick={() => setZoom(stepGraphZoom(scale, -1))}><Minus size={14}/></button>
        <button id={id+"-reset"} type="button" className={cn(tool, "w-11 tabular-nums")} title="Reset zoom to 100%"
          onClick={() => setZoom(100)}>{scale}%</button>
        <button id={id+"-zoom-in"} type="button" className={tool} title="Zoom in" aria-label="Zoom in"
          disabled={scale >= 300} onClick={() => setZoom(stepGraphZoom(scale, 1))}><Plus size={14}/></button>
        <button id={id+"-fit"} type="button" className={cn(tool, "gap-1 px-1.5", zoom === null && "bg-violet-400/15 text-violet-200")}
          title="Fit all tasks" aria-pressed={zoom === null} onClick={() => setZoom(null)}><Scan size={13}/> Fit</button>
      </div>}
      {expand && <button id={id+"-expand"} type="button" aria-haspopup="dialog" aria-label="Expand task graph" title="Expand task graph"
        className={cn(tool, "gap-1 px-1.5 text-violet-200")} onClick={expand}><Maximize2 size={13}/> Expand</button>}
    </div>
    <div id={id+"-viewport"} ref={viewport} className={cn("flex flex-col overflow-auto rounded-md border border-zinc-800 bg-black/20",
      expanded ? "min-h-0 flex-1 overscroll-contain" : "max-h-80")}>
      <div id={id+"-layout-body"} ref={canvas} className={cn("relative flex shrink-0 flex-col gap-1 p-1",
        !list && "@min-[360px]:m-auto @min-[360px]:block @min-[360px]:h-(--graph-height) @min-[360px]:w-(--graph-width) @min-[360px]:p-0 @min-[360px]:[zoom:var(--graph-zoom)]")}
        style={{ "--graph-zoom": scale / 100, "--graph-height": graph.height+"px", "--graph-width": graph.width+"px" } as React.CSSProperties}>
        {!list && <svg id={id+"-lines"} aria-hidden="true" width={graph.width} height={graph.height}
          className="pointer-events-none absolute inset-0 hidden @min-[360px]:block">
          {graph.edges.map(edge => {
            const selected = edge.from === node.index || edge.to === node.index;
            return <path id={id+"-edge-"+edge.from+"-"+edge.to} key={edge.from+"-"+edge.to}
              d={edge.path} fill="none" stroke="currentColor" strokeWidth={selected ? 2 : 1.5}
              className={cn("text-zinc-600", chain.has(edge.from) && chain.has(edge.to) && "text-violet-500/70", selected && "text-violet-400",
                node.blockers.includes(edge.from) && "text-amber-400")}/>;
          })}
        </svg>}
        {graph.nodes.map(n => {
          const state = taskStatus(workers, n, paused);
          const isSelected = n.index === node.index;
          return <button id={id+"-node-"+n.index} ref={isSelected ? selected : null} key={n.index} type="button" aria-pressed={isSelected}
            title={[workers[n.index].branch?.name,workers[n.index].task.goal].filter(Boolean).join("\n")} onClick={() => select(n.index)}
            style={{ "--x": n.x+"px", "--y": n.y+"px", "--w": nodeWidth+"px", "--h": nodeHeight+"px" } as React.CSSProperties}
            className={cn("min-w-0 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-left hover:border-violet-400 focus-visible:ring-2 focus-visible:ring-violet-300",
              !list && "@min-[360px]:absolute @min-[360px]:left-(--x) @min-[360px]:top-(--y) @min-[360px]:w-(--w) @min-[360px]:h-(--h)",
              !chain.has(n.index) && "opacity-50 hover:opacity-100 focus:opacity-100",
              related.has(n.index) && "border-violet-400/60", isSelected && "border-violet-300 bg-violet-950")}>
            <span id={id+"-name-"+n.index} className="block truncate font-medium text-zinc-100">{label(n.index)}</span>
            <span id={id+"-state-"+n.index} className={cn("block truncate text-[11px] capitalize", colors[state] ?? "text-zinc-400")}>
              {state}{workers[n.index].branch?.commit ? " · "+workers[n.index].branch?.commit.slice(0,8) : n.parents.length ? " · after "+n.parents.map(i => i+1).join(", ") : ""}
            </span>
          </button>;
        })}
      </div>
    </div>
    <div id={id+"-inspect"} className={cn("space-y-1.5 rounded-md bg-zinc-800/50 p-2", expanded && "max-h-[28vh] overflow-auto")}>
      {worker.branch && <div className="select-text break-all font-mono text-xs">{worker.branch.name}</div>}
      <div id={id+"-selection"} className="flex flex-wrap items-center justify-between gap-1">
        <strong id={id+"-role"} className="break-words">{label(node.index)} · {status}</strong>
        <button id={id+"-agent"} type="button" onClick={() => inspect(node.index)}
          className="flex items-center gap-1 rounded px-1 py-0.5 text-violet-200 hover:bg-violet-400/10">
          Inspect agent <ArrowUpRight size={13}/>
        </button>
      </div>
      <p id={id+"-goal"} className="whitespace-pre-wrap break-words">{worker.task.goal}</p>
      {links("-blocked", "Blocked by", node.blockers)}
      {links("-parents", "Depends on", node.parents)}
      {links("-next", "Needed by", node.next)}
      {status === "paused" && <p id={id+"-paused"} className="text-zinc-400">Ready when dispatch resumes.</p>}
      {status === "queued" && <p id={id+"-queued"} className="text-zinc-400">Dependencies complete. Waiting for dispatch.</p>}
    </div>
  </section>;
}
