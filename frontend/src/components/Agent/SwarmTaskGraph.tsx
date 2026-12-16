import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, GitFork, List } from "lucide-react";
import type { SwarmSnapshot } from "../../../../types/git";
import { cn } from "../../lib/cn";
import { nodeHeight, nodeWidth, taskGraph, taskStatus } from "../../lib/swarm-graph";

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

export const SwarmTaskGraph = memo(function SwarmTaskGraph({ id, workers, paused, inspect }: Props) {
  const graph = useMemo(() => taskGraph(workers), [workers]);
  const [selection, select] = useState<number | null>(null);
  const [list, setList] = useState(false);
  const current = selection ?? workers.findIndex(w => w.state === "running");
  const node = graph.nodes[current] ?? graph.nodes[0];
  const viewport = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const pane = viewport.current;
    const target = selected.current;
    if (!pane || !target) return;
    // Keep the chat anchored. Only scroll the graph when the selection is off screen.
    const box = target.getBoundingClientRect();
    const frame = pane.getBoundingClientRect();
    if (box.left < frame.left || box.right > frame.left + pane.clientWidth) {
      pane.scrollLeft += box.left - frame.left + (box.width - pane.clientWidth) / 2;
    }
    if (box.top < frame.top || box.bottom > frame.top + pane.clientHeight) {
      pane.scrollTop += box.top - frame.top + (box.height - pane.clientHeight) / 2;
    }
  }, [node?.index, graph.width, graph.height, list]);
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

  return <section id={id} className="@container min-w-0 space-y-2" aria-label="Task dependencies">
    <div id={id+"-header"} className="flex flex-wrap items-center justify-between gap-2">
      <span id={id+"-hint"} className="text-zinc-400">{chain.size} linked tasks · {node.blockers.length} blockers</span>
      <button id={id+"-follow"} type="button" aria-pressed={selection===null} onClick={()=>select(null)}
        className="rounded px-1.5 py-1 hover:bg-zinc-800">{selection===null?"Following active":"Follow active"}</button>
      <button id={id+"-layout"} type="button" onClick={() => setList(!list)}
        className="hidden items-center gap-1 rounded px-1.5 py-1 text-zinc-300 hover:bg-zinc-800 @min-[360px]:flex">
        {list ? <GitFork size={13}/> : <List size={13}/>} {list ? "Show graph" : "Show list"}
      </button>
    </div>
    <div id={id+"-viewport"} ref={viewport} className="max-h-80 overflow-auto rounded-md border border-zinc-800 bg-black/20">
      <div id={id+"-layout-body"} className={cn("relative mx-auto flex flex-col gap-1 p-1",
        !list && "@min-[360px]:block @min-[360px]:h-(--graph-height) @min-[360px]:w-(--graph-width) @min-[360px]:p-0")}
        style={{ "--graph-height": graph.height+"px", "--graph-width": graph.width+"px" } as React.CSSProperties}>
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
            title={workers[n.index].task.goal} onClick={() => select(n.index)}
            style={{ "--x": n.x+"px", "--y": n.y+"px", "--w": nodeWidth+"px", "--h": nodeHeight+"px" } as React.CSSProperties}
            className={cn("min-w-0 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-left hover:border-violet-400 focus-visible:ring-2 focus-visible:ring-violet-300",
              !list && "@min-[360px]:absolute @min-[360px]:left-(--x) @min-[360px]:top-(--y) @min-[360px]:w-(--w) @min-[360px]:h-(--h)",
              !chain.has(n.index) && "opacity-50 hover:opacity-100 focus:opacity-100",
              related.has(n.index) && "border-violet-400/60", isSelected && "border-violet-300 bg-violet-950")}>
            <span id={id+"-name-"+n.index} className="block truncate font-medium text-zinc-100">{label(n.index)}</span>
            <span id={id+"-state-"+n.index} className={cn("block truncate text-[11px] capitalize", colors[state] ?? "text-zinc-400")}>
              {state}{n.parents.length ? " · after "+n.parents.map(i => i+1).join(", ") : ""}
            </span>
          </button>;
        })}
      </div>
    </div>
    <div id={id+"-inspect"} className="space-y-1.5 rounded-md bg-zinc-800/50 p-2">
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
});
