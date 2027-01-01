import type { SplitNode } from "./stores/editor";

/** Equal-height tab strips read left to right, even across separate column splits. */
export function visualGroupIds(tree: SplitNode) {
  const groups: { id: string; top: number }[] = [];
  function visit(node: SplitNode, top: number, bottom: number) {
    if (node.kind === "group") {
      groups.push({ id: node.id, top });
    } else if (node.orientation === "row") {
      visit(node.first, top, bottom);
      visit(node.second, top, bottom);
    } else {
      const middle = top + (bottom - top) * node.ratio;
      visit(node.first, top, middle);
      visit(node.second, middle, bottom);
    }
  }
  visit(tree, 0, 1);
  // Stable sorting keeps the left-to-right traversal order for each row.
  return groups.sort((a, b) => a.top - b.top).map(group => group.id);
}
