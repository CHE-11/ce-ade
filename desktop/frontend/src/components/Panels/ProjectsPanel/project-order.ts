import type { Project } from "../../../../../types/git";
import { fileName } from "../../../lib/paths";
import type { ProjectsTreeView } from "./projects-tree-view";

export function projectComparator(sort: ProjectsTreeView["projectSort"], order: readonly string[]) {
  const positions = sort === "manual" ? new Map(order.map((id, index) => [id, index])) : null;
  return (left: Project, right: Project) => {
    if (positions) {
      const diff = (positions.get(left.id) ?? positions.size) - (positions.get(right.id) ?? positions.size);
      if (diff) return diff;
    }
    if (sort === "recent" && left.lastOpenedAt !== right.lastOpenedAt) return right.lastOpenedAt - left.lastOpenedAt;
    return (left.name || fileName(left.path)).localeCompare(right.name || fileName(right.path), undefined, { sensitivity: "base" });
  };
}

/** Snapshot visible siblings only, leaving hidden rows and other groups in their saved slots. */
export function reorderSiblingKeys(saved: readonly string[], siblings: readonly string[], from: string, target: string, after: boolean) {
  const start = siblings.indexOf(from);
  const end = siblings.indexOf(target);
  if (start < 0 || end < 0 || start === end) return null;
  const insert = end + Number(after) - Number(start < end);
  if (start === insert) return null;
  const moved = [...siblings];
  moved.splice(start, 1);
  moved.splice(insert, 0, from);
  const visible = new Set(siblings);
  let index = 0;
  const next = saved.map(key => visible.has(key) ? moved[index++] : key);
  return next.concat(moved.slice(index));
}
