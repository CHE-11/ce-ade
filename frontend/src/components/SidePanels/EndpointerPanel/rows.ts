import type { Endpoint } from "../../../lib/Endpointer";

export type Column = "method" | "endpoint" | "matches";
export type Sort = { column: Column; descending: boolean };

export function endpointRows(items: Endpoint[], isCurrent: (item: Endpoint) => boolean = () => false) {
  const counts = { backend: new Map<string, number>(), frontend: new Map<string, number>() };
  for (const { label, side } of items) {
    counts[side].set(label, (counts[side].get(label) ?? 0) + 1);
  }
  return items.map(item => {
    const split = item.label.indexOf(" ");
    const other = item.side === "backend" ? "frontend" : "backend";
    return {
      ...item,
      current: isCurrent(item),
      method: item.label.slice(0, split),
      endpoint: item.label.slice(split + 1),
      matches: counts[other].get(item.label) ?? 0,
    };
  });
}

type Row = ReturnType<typeof endpointRows>[number];

export function groupRows(items: Row[], currentOnly: boolean) {
  const scoped = currentOnly ? items.filter(item => item.current) : items;
  const backend = scoped.filter(item => item.side === "backend");
  const frontend = scoped.filter(item => item.side === "frontend");
  const preferFrontend = frontend.some(item => item.current) && !backend.some(item => item.current);
  const preferred = preferFrontend || (!backend.length && frontend.length) ? "frontend" : "backend";
  return { backend, frontend, preferred } as const;
}

export function searchRows(rows: Row[], query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  if (!terms[0]) return rows;
  return rows.filter(row => {
    const text = (row.label + " " + row.path).toLowerCase();
    return terms.every(term => text.includes(term));
  });
}

export function allFolderKeys(rows: Row[]) {
  const keys = new Set<string>();
  for (const entry of displayRows(rows, true, new Set())) {
    if ("children" in entry) keys.add(entry.key);
  }
  return keys;
}

type Leaf = { row: Row; name: string; depth: number };
type Folder = { name: string; key: string; depth: number; count: number; children: (Folder | Leaf)[] };

// Insert in table sort order so each folder stays together even when sorted by method or count.
export function displayRows(rows: Row[], tree: boolean, collapsed: ReadonlySet<string>) {
  const entries: (Folder | Leaf)[] = [];
  const root: (Folder | Leaf)[] = [];
  const folders = new Map<string, Folder>();
  for (const row of rows) {
    if (!tree) {
      entries.push({ row, name: row.endpoint, depth: 0 });
      continue;
    }
    const path = row.endpoint.split(/[?#]/, 1)[0];
    const parts = path.split("/").filter(Boolean);
    const last = parts.pop();
    const name = last ? last + row.endpoint.slice(path.lastIndexOf(last) + last.length) : row.endpoint;
    let children = root;
    let key = "";
    for (const [depth, part] of parts.entries()) {
      key += "/" + part;
      let folder = folders.get(key);
      if (!folder) {
        folder = { name: part, key, depth, count: 0, children: [] };
        folders.set(key, folder);
        children.push(folder);
      }
      folder.count++;
      children = folder.children;
    }
    children.push({ row, name, depth: parts.length });
  }
  const stack = root.reverse();
  while (stack.length) {
    const entry = stack.pop()!;
    entries.push(entry);
    if ("children" in entry && !collapsed.has(entry.key)) {
      for (let i = entry.children.length - 1; i >= 0; i--) stack.push(entry.children[i]);
    }
  }
  return entries;
}
const collator = new Intl.Collator(undefined, { numeric: true });

export function sortedRows(rows: Row[], { column, descending }: Sort) {
  return [...rows].sort((a, b) => {
    const diff = column === "matches" ? a.matches - b.matches : collator.compare(a[column], b[column]);
    return (descending ? -diff : diff) || collator.compare(a.label, b.label) ||
      collator.compare(a.root, b.root) || collator.compare(a.path, b.path) || a.line - b.line;
  });
}
