import type { ModeEdge, ModeEdgeWhen, ModeGraph, ModeNode, ModePermission, ThinkingMode } from "../../../types/git";

export const nodeWidth = 220;
export const nodeHeight = 86;
const gapX = 24;
const gapY = 44;
const padX = 32;
const padY = 24;
const pitch = nodeWidth + gapX;

export const MODE_ZOOM_STEPS = [40, 50, 67, 75, 85, 100, 115, 125, 150, 175, 200] as const;

export function stepModeGraphZoom(current: number, delta: -1 | 1): number {
  if (delta > 0) {
    return MODE_ZOOM_STEPS.find((step) => step > current) ?? MODE_ZOOM_STEPS[MODE_ZOOM_STEPS.length - 1];
  }
  for (let index = MODE_ZOOM_STEPS.length - 1; index >= 0; index -= 1) {
    if (MODE_ZOOM_STEPS[index] < current) return MODE_ZOOM_STEPS[index];
  }
  return MODE_ZOOM_STEPS[0];
}

export function fitModeGraphZoom(graph: { width: number; height: number }, viewWidth: number, viewHeight: number): number {
  if (graph.width <= 0 || graph.height <= 0 || viewWidth <= 0 || viewHeight <= 0) return 100;
  const raw = Math.floor(Math.min(viewWidth / graph.width, viewHeight / graph.height) * 100);
  return Math.max(40, Math.min(100, raw));
}

export type LayoutNode = ModeNode & {
  rank: number;
  column: number;
  x: number;
  y: number;
};

export type LayoutEdge = ModeEdge & {
  path: string;
  x: number;
  y: number;
  labelX: number;
  labelY: number;
};

export function layoutModeGraph(graph: ModeGraph): {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  width: number;
  height: number;
} {
  const incoming = new Map(graph.nodes.map((node) => [node.id, [] as string[]]));
  for (const edge of graph.edges) incoming.get(edge.to)?.push(edge.from);
  const ranks: Record<string, number> = {};
  const visiting = new Set<string>();
  const rankOf = (id: string): number => {
    if (ranks[id] != null) return ranks[id];
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const parents = incoming.get(id) ?? [];
    ranks[id] = parents.length ? Math.max(...parents.map(rankOf)) + 1 : 0;
    visiting.delete(id);
    return ranks[id];
  };
  for (const node of graph.nodes) rankOf(node.id);
  const rows: ModeNode[][] = [];
  for (const node of graph.nodes) {
    const rank = ranks[node.id] ?? 0;
    (rows[rank] ??= []).push(node);
  }
  const columns = Math.max(1, ...rows.map((row) => row.length));
  const width = Math.max(columns * pitch - gapX + padX * 2, nodeWidth + padX * 2);
  const height = Math.max(0, rows.length * (nodeHeight + gapY) - gapY) + padY * 2;
  const nodes: LayoutNode[] = rows.flatMap((row, rank) => row.map((node, column) => ({
    ...node,
    rank,
    column,
    x: (width - nodeWidth) / 2 + (column - (row.length - 1) / 2) * pitch,
    y: padY + rank * (nodeHeight + gapY),
  })));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const edges: LayoutEdge[] = graph.edges.flatMap((edge) => {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) return [];
    const startX = from.x + nodeWidth / 2;
    const startY = from.y + nodeHeight;
    const endX = to.x + nodeWidth / 2;
    const endY = to.y;
    const midY = startY + (endY - startY) / 2;
    if (to.rank === from.rank + 1) {
      const ctrl = Math.max(18, (endY - startY) * 0.55);
      const path = `M${startX} ${startY} C${startX} ${startY + ctrl} ${endX} ${endY - ctrl} ${endX} ${endY}`;
      return [{ ...edge, path, x: endX, y: endY, labelX: (startX + endX) / 2, labelY: midY }];
    }
    const sideOffset = startX <= endX ? nodeWidth / 2 + 18 : -(nodeWidth / 2 + 18);
    const laneX = Math.max(14, Math.min(width - 14, (startX + endX) / 2 + sideOffset));
    const path = `M${startX} ${startY} C${startX} ${startY + 24} ${laneX} ${startY + 24} ${laneX} ${midY} C${laneX} ${endY - 24} ${endX} ${endY - 24} ${endX} ${endY}`;
    return [{ ...edge, path, x: endX, y: endY, labelX: laneX, labelY: midY }];
  });
  return { nodes, edges, width, height };
}

export function uniqueNodeId(graph: ModeGraph, kind: ModeNode["kind"]): string {
  const taken = new Set(graph.nodes.map((item) => item.id));
  let index = 1;
  while (taken.has(`${kind}-${index}`)) index += 1;
  return `${kind}-${index}`;
}

export function createsCycle(graph: ModeGraph, from: string, to: string): boolean {
  if (from === to) return true;
  const stack = [to];
  const visited = new Set<string>();
  while (stack.length) {
    const current = stack.pop()!;
    if (current === from) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const edge of graph.edges) {
      if (edge.from === current) stack.push(edge.to);
    }
  }
  return false;
}

export function canAddEdge(graph: ModeGraph, from: string, to: string): boolean {
  if (!from || !to || from === to) return false;
  if (!graph.nodes.some((item) => item.id === from) || !graph.nodes.some((item) => item.id === to)) return false;
  if (graph.edges.some((edge) => edge.from === from && edge.to === to)) return false;
  return !createsCycle(graph, from, to);
}

export function addEdge(graph: ModeGraph, from: string, to: string, when: ModeEdgeWhen = "always"): ModeGraph {
  if (!canAddEdge(graph, from, to)) return graph;
  return {
    ...graph,
    edges: [...graph.edges, { from, to, when }],
  };
}

export function updateEdge(graph: ModeGraph, from: string, to: string, when: ModeEdgeWhen): ModeGraph {
  return {
    ...graph,
    edges: graph.edges.map((edge) => (edge.from === from && edge.to === to ? { ...edge, when } : edge)),
  };
}

export function removeEdge(graph: ModeGraph, from: string, to: string): ModeGraph {
  return {
    ...graph,
    edges: graph.edges.filter((edge) => !(edge.from === from && edge.to === to)),
  };
}

export function defaultNodeInstruction(kind: ModeNode["kind"]): string {
  switch (kind) {
    case "jev":
      return "";
    case "review":
      return "Review the work and actual diffs. Start with FIX if changes are needed, otherwise summarize findings.";
    case "verify":
      return "Inspect and verify the work without editing files. Start with FAILED if checks fail.";
    case "route":
      return "Assess the request and route the next step. Start with ESCALATE if higher-level intervention is needed.";
    case "parallel":
      return "Fan out to parallel branches.";
    case "join":
      return "Collect reports from parallel branches.";
    case "finish":
      return "Review the step reports, inspect the actual work, and give one final response.";
    default:
      return "Continue the request using any prior step reports as evidence.";
  }
}

export type AddNodeOptions = {
  provider?: string | null;
  model?: string | null;
  thinking?: ThinkingMode | null;
  permission?: ModePermission;
  instruction?: string;
  isolate?: boolean;
  afterId?: string | null;
  placement?: "sequential" | "parallel";
};

function pushEdge(edges: ModeEdge[], from: string, to: string, when: ModeEdgeWhen = "always") {
  if (from === to || edges.some((edge) => edge.from === from && edge.to === to)) return;
  edges.push({ from, to, when });
}

export function addNodeWithId(
  graph: ModeGraph,
  kind: ModeNode["kind"],
  title: string,
  options: AddNodeOptions = {},
): { graph: ModeGraph; id: string } {
  const id = uniqueNodeId(graph, kind);
  const readOnly = kind === "verify" || kind === "review";
  const node: ModeNode = {
    id,
    kind,
    title: title.trim() || kind[0].toUpperCase() + kind.slice(1),
    instruction: options.instruction ?? defaultNodeInstruction(kind),
    provider: options.provider ?? null,
    model: options.model ?? null,
    thinking: options.thinking ?? null,
    permission: options.permission ?? (readOnly ? "read-project-strict" : "inherit"),
    tools: null,
    isolate: options.isolate ?? (kind !== "finish" && kind !== "parallel" && kind !== "join"),
  };

  if (kind === "jev") {
    const edges = [...graph.edges];
    for (const entry of graph.nodes.filter(item => !graph.edges.some(edge => edge.to === item.id))) {
      pushEdge(edges, id, entry.id);
    }
    return { graph: { nodes: [{ ...node, isolate: false }, ...graph.nodes], edges }, id };
  }
  const finish = graph.nodes.find((item) => item.kind === "finish");
  const placement = options.placement ?? "sequential";
  const requestedAnchor = options.afterId ? graph.nodes.find((item) => item.id === options.afterId) : undefined;
  const anchor = requestedAnchor && requestedAnchor.kind !== "finish"
    ? requestedAnchor
    : [...graph.nodes].reverse().find((item) => item.kind !== "finish" && item.kind !== "engine");

  if (placement === "parallel" && anchor && anchor.kind !== "engine") {
    const anchorIndex = graph.nodes.findIndex((item) => item.id === anchor.id);
    const nodes = [...graph.nodes];
    nodes.splice(anchorIndex + 1, 0, node);
    const nextEdges: ModeEdge[] = [...graph.edges];
    const parents = graph.edges.filter((edge) => edge.to === anchor.id);
    const children = graph.edges.filter((edge) => edge.from === anchor.id && edge.when === "always");
    for (const parent of parents) pushEdge(nextEdges, parent.from, node.id, parent.when);
    if (children.length) {
      for (const child of children) pushEdge(nextEdges, node.id, child.to, "always");
    } else if (finish) {
      pushEdge(nextEdges, node.id, finish.id, "always");
    }
    return { graph: { nodes, edges: nextEdges }, id };
  }

  if (anchor && anchor.kind === "parallel") {
    const anchorIndex = graph.nodes.findIndex((item) => item.id === anchor.id);
    const nodes = [...graph.nodes];
    nodes.splice(anchorIndex + 1, 0, node);
    const nextEdges: ModeEdge[] = [...graph.edges];
    pushEdge(nextEdges, anchor.id, node.id, "always");
    const join = graph.nodes.find((item) => item.kind === "join");
    const target = join ?? finish;
    if (target) pushEdge(nextEdges, node.id, target.id, "always");
    return { graph: { nodes, edges: nextEdges }, id };
  }

  if (anchor && requestedAnchor && requestedAnchor.kind !== "finish") {
    const anchorIndex = graph.nodes.findIndex((item) => item.id === anchor.id);
    const nodes = [...graph.nodes];
    nodes.splice(anchorIndex + 1, 0, node);
    const outgoing = graph.edges.filter((edge) => edge.from === anchor.id);
    const nextEdges = graph.edges.filter((edge) => edge.from !== anchor.id);
    pushEdge(nextEdges, anchor.id, node.id, "always");
    if (outgoing.length) {
      for (const edge of outgoing) pushEdge(nextEdges, node.id, edge.to, edge.when);
    } else if (finish) {
      pushEdge(nextEdges, node.id, finish.id, "always");
    }
    return { graph: { nodes, edges: nextEdges }, id };
  }

  const nodes = finish
    ? [...graph.nodes.filter((item) => item.id !== finish.id), node, finish]
    : [...graph.nodes, node];
  const edges = graph.edges.filter((edge) => edge.to !== finish?.id);
  const previous = nodes.filter((item) => item.kind !== "finish").at(-2);
  const nextEdges: ModeEdge[] = [...edges];
  if (previous) pushEdge(nextEdges, previous.id, node.id, "always");
  if (finish) pushEdge(nextEdges, node.id, finish.id, "always");
  return { graph: { nodes, edges: nextEdges }, id };
}

export function addNode(graph: ModeGraph, kind: ModeNode["kind"], title: string, options?: AddNodeOptions): ModeGraph {
  return addNodeWithId(graph, kind, title, options).graph;
}

export function duplicateNode(
  graph: ModeGraph,
  id: string,
  placement: "sequential" | "parallel" = "parallel",
): { graph: ModeGraph; id: string } {
  const source = graph.nodes.find((item) => item.id === id);
  if (!source || source.kind === "finish" || source.kind === "engine") return { graph, id };
  const created = addNodeWithId(graph, source.kind, `${source.title} copy`, {
    provider: source.provider,
    model: source.model,
    thinking: source.thinking,
    permission: source.permission,
    instruction: source.instruction,
    isolate: source.isolate,
    afterId: source.id,
    placement,
  });
  const nodes = created.graph.nodes.map((item) => (item.id === created.id ? { ...item, tools: source.tools ? [...source.tools] : null } : item));
  return { graph: { ...created.graph, nodes }, id: created.id };
}

export function removeNode(graph: ModeGraph, id: string): ModeGraph {
  const node = graph.nodes.find((item) => item.id === id);
  if (!node || node.kind === "finish" || node.kind === "engine" || graph.nodes.length <= 2) return graph;
  const parents = graph.edges.filter((edge) => edge.to === id).map((edge) => edge.from);
  const children = graph.edges.filter((edge) => edge.from === id).map((edge) => edge.to);
  const edges = graph.edges.filter((edge) => edge.from !== id && edge.to !== id);
  for (const from of parents) {
    for (const to of children) {
      pushEdge(edges, from, to, "always");
    }
  }
  return { nodes: graph.nodes.filter((item) => item.id !== id), edges };
}

export function moveNodeOrder(graph: ModeGraph, id: string, direction: -1 | 1): ModeGraph {
  const index = graph.nodes.findIndex((item) => item.id === id);
  if (index < 0) return graph;
  const node = graph.nodes[index];
  if (node.kind === "finish" || node.kind === "engine") return graph;
  const targetIndex = index + direction;
  if (targetIndex < 0 || targetIndex >= graph.nodes.length) return graph;
  const other = graph.nodes[targetIndex];
  if (other.kind === "finish" || other.kind === "engine") return graph;

  const nodes = [...graph.nodes];
  nodes[index] = other;
  nodes[targetIndex] = node;

  const direct = graph.edges.find((edge) =>
    (direction === 1 && edge.from === node.id && edge.to === other.id)
    || (direction === -1 && edge.from === other.id && edge.to === node.id),
  );
  if (!direct) {
    return { ...graph, nodes };
  }

  const first = direction === 1 ? node.id : other.id;
  const second = direction === 1 ? other.id : node.id;
  const nextEdges = graph.edges.map((edge) => {
    if (edge.from === first && edge.to === second) return { ...edge, from: second, to: first };
    if (edge.to === first) return { ...edge, to: second };
    if (edge.from === second) return { ...edge, from: first };
    if (edge.from === first) return { ...edge, from: second };
    if (edge.to === second) return { ...edge, to: first };
    return edge;
  });
  const candidate = { nodes, edges: nextEdges };
  const hasLoop = nextEdges.some((edge) => edge.from === edge.to)
    || nextEdges.some((edge) => createsCycle({ nodes, edges: nextEdges.filter((item) => item !== edge) }, edge.from, edge.to));
  return hasLoop ? { ...graph, nodes } : candidate;
}
