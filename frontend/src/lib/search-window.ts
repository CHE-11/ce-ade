import type { FileHits } from "./search-results";
import type { SearchTreeNode } from "./search-tree";

export type SearchSection = { project: string; name: string; nodes: SearchTreeNode<FileHits>[] };
type Block = {
  section: SearchSection;
  node: SearchTreeNode<FileHits> | null;
  depth: number;
  start: number;
  end: number;
};

// Index one block per visible file, folder or project. Hits stay in the
// original file array, even for a file with thousands of matching lines.
export function searchIndex(sections: SearchSection[], collapsed: Record<string, boolean>) {
  const blocks: Block[] = [];
  let count = 0;
  function visit(section: SearchSection, nodes: SearchTreeNode<FileHits>[], depth: number) {
    for (const node of nodes) {
      const start = count++;
      if (node.kind === "file" && !collapsed[node.file.key]) count += node.file.hits.length;
      blocks.push({ section, node, depth, start, end: count });
      if (node.kind === "folder" && !collapsed[node.key]) visit(section, node.children, depth + 1);
    }
  }
  for (const section of sections) {
    if (section.name) blocks.push({ section, node: null, depth: 0, start: count, end: ++count });
    visit(section, section.nodes, 0);
  }
  return { blocks, count };
}

// Keep the first visible match at its pixel offset when earlier rows disappear.
export function refreshedTop(before: ReturnType<typeof searchIndex>, after: ReturnType<typeof searchIndex>, top: number, row: number) {
  if (top <= 0 || row <= 0) return top;
  const line = Math.floor(top / row);
  const first = before.blocks.findIndex(block => block.end > line);
  if (first < 0) return top;
  function key({ section, node }: Block) {
    if (!node) return "project:" + section.project;
    return node.kind === "folder" ? "folder:" + node.key : "file:" + node.file.key;
  }
  const updated = new Map(after.blocks.map(block => [key(block), block]));
  for (let i = first; i < before.blocks.length; i++) {
    const old = before.blocks[i];
    const next = updated.get(key(old));
    if (!next) continue;
    let offset = Math.max(0, line - old.start);
    if (offset && old.node?.kind === "file" && next.node?.kind === "file") {
      const hit = old.node.file.hits[offset - 1];
      const match = next.node.file.hits.findIndex(item => item.line === hit.line && item.column === hit.column);
      if (match >= 0) offset = match + 1;
    }
    return Math.min(next.end - 1, next.start + offset) * row + top % row;
  }
  return top;
}

export function searchWindow(index: ReturnType<typeof searchIndex>, top: number, height: number, row: number) {
  const { count, blocks } = index;
  // Wrapped previews have variable height. Only compact rows use pixel offsets.
  if (row <= 0 || count <= 100) return { blocks, start: 0, end: count };
  const scroll = Math.max(0, Math.min(top, count * row - height));
  const start = Math.max(0, Math.floor(scroll / row) - 10);
  const end = Math.min(count, Math.ceil((scroll + height) / row) + 10);
  let low = 0;
  let high = blocks.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (blocks[mid].end <= start) low = mid + 1;
    else high = mid;
  }
  let limit = low;
  while (limit < blocks.length && blocks[limit].start < end) limit++;
  return { blocks: blocks.slice(low, limit), start, end };
}
