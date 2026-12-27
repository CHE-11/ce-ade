import type { ModeEdge, ModeGraph, ModeNode } from "../../../types/git";

export const nodeWidth = 148;
export const nodeHeight = 56;
const gap = 34;
const pitch = nodeWidth + 16;

export function layoutModeGraph(graph: ModeGraph) {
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
  const width = columns * pitch + 28;
  const height = Math.max(0, rows.length * (nodeHeight + gap) - gap) + 16;
  const nodes = rows.flatMap((row, rank) => row.map((node, column) => ({
    ...node,
    rank,
    column,
    x: (width - nodeWidth) / 2 + (column - (row.length - 1) / 2) * pitch,
    y: 8 + rank * (nodeHeight + gap),
  })));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const edges = graph.edges.flatMap((edge) => {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) return [];
    const x = from.x + nodeWidth / 2;
    const y = from.y + nodeHeight;
    const end = to.x + nodeWidth / 2;
    const mid = y + gap / 2;
    const path = to.rank === from.rank + 1
      ? `M${x} ${y} C${x} ${mid + 8} ${end} ${mid - 8} ${end} ${to.y}`
      : `M${x} ${y} V${mid} H${end} V${to.y}`;
    return [{ ...edge, path, x: end, y: to.y }];
  });
  return { nodes, edges, width, height };
}

export function addNode(graph: ModeGraph, kind: ModeNode["kind"], title: string): ModeGraph {
  const id = `${kind}-${graph.nodes.length + 1}`;
  const finish = graph.nodes.find((node) => node.kind === "finish");
  const node: ModeNode = {
    id,
    kind,
    title,
    instruction: kind === "verify" || kind === "review" ? "Inspect the work. Do not edit." : "Continue the request.",
    provider: null,
    model: null,
    thinking: null,
    permission: kind === "verify" || kind === "review" ? "read-project-strict" : "inherit",
    tools: null,
    isolate: kind !== "finish",
  };
  const nodes = finish ? [...graph.nodes.filter((item) => item.id !== finish.id), node, finish] : [...graph.nodes, node];
  const edges = graph.edges.filter((edge) => edge.to !== finish?.id);
  const previous = nodes.filter((item) => item.kind !== "finish").at(-2);
  const nextEdges: ModeEdge[] = [...edges];
  if (previous) nextEdges.push({ from: previous.id, to: node.id, when: "always" });
  if (finish) nextEdges.push({ from: node.id, to: finish.id, when: "always" });
  return { nodes, edges: nextEdges };
}

export function removeNode(graph: ModeGraph, id: string): ModeGraph {
  const node = graph.nodes.find((item) => item.id === id);
  if (!node || node.kind === "finish" || graph.nodes.length <= 2) return graph;
  const parents = graph.edges.filter((edge) => edge.to === id).map((edge) => edge.from);
  const children = graph.edges.filter((edge) => edge.from === id).map((edge) => edge.to);
  const edges = graph.edges.filter((edge) => edge.from !== id && edge.to !== id);
  for (const from of parents) for (const to of children) {
    if (from !== to && !edges.some((edge) => edge.from === from && edge.to === to)) edges.push({ from, to, when: "always" });
  }
  return { nodes: graph.nodes.filter((item) => item.id !== id), edges };
}
