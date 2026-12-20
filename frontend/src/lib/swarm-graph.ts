import type { SwarmSnapshot } from "../../../types/git";

type Workers = SwarmSnapshot["workers"];
export const nodeWidth = 150;
export const nodeHeight = 58;
const gap = 36;
const pitch = nodeWidth + 14;

export function fitGraphZoom(graph: { width: number; height: number }, width: number, height: number) {
  return Math.max(10, Math.min(150, Math.floor(100 * Math.min(width / graph.width, height / graph.height))));
}

export function stepGraphZoom(percent: number, direction: 1 | -1) {
  return Math.max(10, Math.min(300, percent + direction * 25));
}

// The runtime reserves index zero for the planner. An assignment without
// explicit prerequisites branches directly from the planner.
export function taskGraph(workers: Workers) {
  const ranks: number[] = [];
  const rows: number[][] = [];
  const next = workers.map(() => [] as number[]);
  const roots: number[][] = [];
  const stopped = new Set(["blocked", "failed", "cancelled", "interrupted"]);
  const tasks = workers.map((worker, index) => {
    const valid = [...new Set(worker.task.after.filter(i => Number.isInteger(i) && i >= 0 && i < index))];
    const parents = valid.length || index === 0 ? valid : [0];
    const rank = Math.max(-1, ...parents.map(i => ranks[i])) + 1;
    ranks.push(rank);
    const row = rows[rank] ??= [];
    const column = row.length;
    row.push(index);
    for (const parent of parents) next[parent].push(index);
    const waiting = parents.filter(i => workers[i].state !== "done");
    const blockers = [...new Set(waiting.flatMap(i => roots[i]))];
    roots.push(blockers.length ? blockers : stopped.has(worker.state) ? [index] : []);
    return { index, rank, column, parents, waiting, blockers, next: next[index] };
  });

  const columns = Math.max(1, ...rows.map(row => row.length));
  const width = columns * pitch + 36;
  const height = Math.max(0, rows.length * (nodeHeight + gap) - gap) + 12;
  const nodes = tasks.map(task => ({
    ...task,
    x: (width - nodeWidth) / 2 + (task.column - (rows[task.rank].length - 1) / 2) * pitch,
    y: 6 + task.rank * (nodeHeight + gap),
  }));
  const edges = nodes.flatMap(to => to.parents.map(index => {
    const from = nodes[index];
    const x = from.x + nodeWidth / 2;
    const y = from.y + nodeHeight;
    const end = to.x + nodeWidth / 2;
    const mid = y + gap / 2;
    // Long edges run through a side gutter so they never cross an intermediate card.
    const gutter = x + end <= width ? 9 : width - 9;
    const path = to.rank === from.rank + 1
      ? `M${x} ${y} C${x} ${mid + 8} ${end} ${mid - 8} ${end} ${to.y}`
      : `M${x} ${y} V${mid} H${gutter} V${to.y-gap/2} H${end} V${to.y}`;
    return { from: index, to: to.index, path };
  }));
  return { nodes, edges, width, height };
}

export function taskStatus(workers: Workers, node: ReturnType<typeof taskGraph>["nodes"][number], paused: boolean) {
  const state = workers[node.index].state;
  if (state !== "queued") return state;
  if (node.blockers.length) return "blocked";
  if (node.waiting.length) return "waiting";
  if (workers[node.index].reviewFor == null && node.parents.some(parent => {
    const owner = workers[parent];
    if (!parent || !owner.branch) return false;
    const review = workers.find(w => w.reviewFor === parent && w.attempt === owner.attempt);
    return review?.state !== "done" || review.result.split("\n",1)[0].trim() !== "PASS";
  })) return "awaiting review";
  return paused ? "paused" : "queued";
}
