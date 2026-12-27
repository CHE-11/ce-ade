import { memo, useMemo } from "react";
import type { ModeGraph } from "../../../../../types/git";
import { layoutModeGraph, nodeHeight, nodeWidth } from "../../../lib/mode-graph";

const kindFill: Record<string, string> = {
  turn: "#2e1065",
  route: "#451a03",
  parallel: "#0c4a6e",
  join: "#27272a",
  review: "#064e3b",
  verify: "#064e3b",
  engine: "#4c0519",
  finish: "#0c4a6e",
};

export const ModesFlow = memo(function ModesFlow({
  id, graph, selected, onSelect,
}: {
  id: string;
  graph: ModeGraph;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const layout = useMemo(() => layoutModeGraph(graph), [graph]);
  return (
    <div id={id} className="relative min-h-0 flex-1 overflow-auto bg-zinc-950">
      <svg id={`${id}-svg`} width={Math.max(layout.width, 320)} height={Math.max(layout.height, 180)} className="block">
        {layout.edges.map((edge) => (
          <g id={`${id}-edge-${edge.from}-${edge.to}`} key={`${edge.from}-${edge.to}-${edge.when}`}>
            <path id={`${id}-edge-${edge.from}-${edge.to}-path`} d={edge.path} fill="none" stroke="#52525b" strokeWidth="1.5" />
            {edge.when !== "always" ? (
              <text id={`${id}-edge-${edge.from}-${edge.to}-label`} x={edge.x} y={edge.y - 6} textAnchor="middle" className="fill-zinc-500 text-[9px]">{edge.when}</text>
            ) : null}
          </g>
        ))}
        {layout.nodes.map((node) => (
          <g id={`${id}-node-${node.id}`} key={node.id} transform={`translate(${node.x} ${node.y})`} className="cursor-pointer" onClick={() => onSelect(node.id)}>
            <rect
              id={`${id}-node-${node.id}-card`}
              width={nodeWidth}
              height={nodeHeight}
              rx="8"
              className="stroke-zinc-600"
              fill={kindFill[node.kind] ?? "#18181b"}
              stroke={selected === node.id ? "#7dd3fc" : undefined}
              strokeWidth={selected === node.id ? 2 : 1}
            />
            <text id={`${id}-node-${node.id}-title`} x={12} y={22} className="fill-zinc-100 text-[11px] font-medium">{node.title}</text>
            <text id={`${id}-node-${node.id}-kind`} x={12} y={38} className="fill-zinc-500 text-[10px]">{node.kind}{node.provider ? ` · ${node.provider}` : ""}{node.model ? ` · ${node.model}` : ""}</text>
          </g>
        ))}
      </svg>
    </div>
  );
});
