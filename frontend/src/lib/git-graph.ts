import type { GraphCommit } from "../../../types/git";

export const GRAPH_ROW_HEIGHT = 32;
export const GRAPH_COLUMN_WIDTH = 18;
export const GRAPH_GUTTER = 10;

export type GraphEdge = {
  fromRow: number;
  /** Parent row. Null when that commit is not loaded yet. */
  toRow: number | null;
  fromColumn: number;
  toColumn: number;
  color: number;
  firstParent: boolean;
  fromHash: string;
  toHash: string;
};

export type GraphRow = {
  commit: GraphCommit;
  column: number;
  color: number;
};

export type GraphLayout = {
  rows: GraphRow[];
  edges: GraphEdge[];
};

type Slot = {
  hash: string;
  color: number;
} | null;

type PendingEdge = {
  fromRow: number;
  fromColumn: number;
  toColumn: number;
  color: number;
  firstParent: boolean;
  fromHash: string;
  toHash: string;
};

export function layoutGraph(commits: readonly GraphCommit[]): GraphLayout {
  const slots: Slot[] = [];
  const pending: PendingEdge[] = [];
  let nextColor = 0;
  const rows: GraphRow[] = [];

  const takeColor = () => {
    const color = nextColor;
    nextColor += 1;
    return color;
  };

  const findHash = (hash: string) => slots.findIndex((slot) => slot?.hash === hash);

  for (const commit of commits) {
    const fromRow = rows.length;
    let column = findHash(commit.hash);
    let color: number;

    if (column === -1) {
      column = slots.indexOf(null);
      color = takeColor();
      const slot = { hash: commit.hash, color };
      if (column === -1) {
        column = slots.length;
        slots.push(slot);
      } else {
        slots[column] = slot;
      }
    } else {
      color = slots[column]?.color ?? takeColor();
    }

    slots[column] = null;
    const parents = commit.parents.filter((parent) => parent.length > 0);
    if (parents.length > 0) {
      const first = parents[0];
      const existing = findHash(first);
      if (existing !== -1 && slots[existing]) {
        const target = slots[existing];
        pending.push({
          fromRow,
          fromColumn: column,
          toColumn: existing,
          color: target.color,
          firstParent: true,
          fromHash: commit.hash,
          toHash: first,
        });
      } else {
        slots[column] = { hash: first, color };
        pending.push({
          fromRow,
          fromColumn: column,
          toColumn: column,
          color,
          firstParent: true,
          fromHash: commit.hash,
          toHash: first,
        });
      }

      for (const parent of parents.slice(1)) {
        let parentColumn = findHash(parent);
        let parentColor: number;
        if (parentColumn === -1 || !slots[parentColumn]) {
          parentColumn = slots.findIndex((slot, index) => slot === null && index !== column);
          parentColor = takeColor();
          const slot = { hash: parent, color: parentColor };
          if (parentColumn === -1) {
            parentColumn = slots.length;
            slots.push(slot);
          } else {
            slots[parentColumn] = slot;
          }
        } else {
          parentColor = slots[parentColumn]?.color ?? takeColor();
        }
        pending.push({
          fromRow,
          fromColumn: column,
          toColumn: parentColumn,
          color: parentColor,
          firstParent: false,
          fromHash: commit.hash,
          toHash: parent,
        });
      }
    }

    while (slots.length > 0 && slots[slots.length - 1] === null) {
      slots.pop();
    }

    rows.push({ commit, column, color });
  }

  const indexByHash = new Map(rows.map((row, index) => [row.commit.hash, index]));
  const edges = pending.map((edge) => ({
    ...edge,
    toRow: indexByHash.get(edge.toHash) ?? null,
  }));

  return { rows, edges };
}

export function graphColumnCount(rows: readonly GraphRow[], edges: readonly GraphEdge[]) {
  let columns = 1;
  for (const row of rows) {
    columns = Math.max(columns, row.column + 1);
  }
  for (const edge of edges) {
    columns = Math.max(columns, edge.fromColumn + 1, edge.toColumn + 1);
  }
  return columns;
}

export function columnX(column: number) {
  return GRAPH_GUTTER + column * GRAPH_COLUMN_WIDTH + GRAPH_COLUMN_WIDTH / 2;
}

function curveThenStraight(x1: number, y1: number, x2: number, y2: number) {
  if (Math.abs(x1 - x2) < 0.5 || y2 <= y1) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const bend = Math.min(GRAPH_ROW_HEIGHT, (y2 - y1) / 2);
  const yBend = y1 + bend;
  if (y2 - yBend < 0.5) {
    const mid = (y1 + y2) / 2;
    return `M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}`;
  }
  return `M ${x1} ${y1} C ${x1} ${yBend}, ${x2} ${y1}, ${x2} ${yBend} L ${x2} ${y2}`;
}

export function edgePath(edge: GraphEdge, rowCount: number) {
  const x1 = columnX(edge.fromColumn);
  const y1 = edge.fromRow * GRAPH_ROW_HEIGHT + GRAPH_ROW_HEIGHT / 2;
  const x2 = columnX(edge.toColumn);
  if (edge.toRow == null) {
    const y2 = Math.max(y1 + GRAPH_ROW_HEIGHT / 2, rowCount * GRAPH_ROW_HEIGHT);
    return curveThenStraight(x1, y1, x2, y2);
  }
  const y2 = edge.toRow * GRAPH_ROW_HEIGHT + GRAPH_ROW_HEIGHT / 2;
  return curveThenStraight(x1, y1, x2, y2);
}

export function edgeIntersects(edge: GraphEdge, start: number, end: number, rowCount: number) {
  const last = edge.toRow ?? Math.max(edge.fromRow, rowCount - 1);
  const lo = Math.min(edge.fromRow, last);
  const hi = Math.max(edge.fromRow, last);
  return hi >= start && lo < end;
}

function firstParentHash(commit: GraphCommit) {
  return commit.parents.find((parent) => parent.length > 0) ?? null;
}

/** First-parent chain through `hash`: older commits via parents[0], newer ones along the same lane. */
export function commitSpine(rows: readonly GraphRow[], hash: string) {
  const byHash = new Map(rows.map((row) => [row.commit.hash, row]));
  const children = new Map<string, GraphRow[]>();
  for (const row of rows) {
    const parent = firstParentHash(row.commit);
    if (!parent) continue;
    const list = children.get(parent);
    if (list) list.push(row);
    else children.set(parent, [row]);
  }

  const spine = new Set<string>();
  let current: string | null = hash;
  while (current && !spine.has(current)) {
    spine.add(current);
    const row = byHash.get(current);
    current = row ? firstParentHash(row.commit) : null;
  }

  let newer: string | null = hash;
  const walkedUp = new Set<string>([hash]);
  while (newer) {
    const kids: GraphRow[] = children.get(newer) ?? [];
    const parentRow = byHash.get(newer);
    const sameColumn: GraphRow[] = parentRow ? kids.filter((row) => row.column === parentRow.column) : [];
    const next: GraphRow | undefined = sameColumn[0] ?? kids[0];
    if (!next || walkedUp.has(next.commit.hash)) break;
    walkedUp.add(next.commit.hash);
    spine.add(next.commit.hash);
    newer = next.commit.hash;
  }

  return spine;
}

export function edgeOnSpine(edge: GraphEdge, spine: ReadonlySet<string>) {
  const from = spine.has(edge.fromHash);
  const to = spine.has(edge.toHash);
  if (edge.firstParent) {
    if (edge.toRow == null) return from;
    return from && to;
  }
  return from || to;
}
