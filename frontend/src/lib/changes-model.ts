import type { ReviewEntry, ReviewPair } from "../../../types/git";
import type { DiffRow } from "./line-diff";

export type ChangeFile = ReviewEntry & { repo: string; pair?: ReviewPair; error?: string; confirmed?: boolean };
export type ChangeSet = { project: string; revision: string; mode: "turn" | "git"; files: ChangeFile[]; partial: boolean };
export const fileKey = (f: ChangeFile) => JSON.stringify([f.repo, f.scope, f.path]);
// Prefix offsets include the bottom edge, so padding does not depend on mounted rows.
export function fileOffsets(keys: string[], closed: Set<string>, heights: Map<string,number>) {
  const offsets = [0];
  for (const key of keys) offsets.push(offsets[offsets.length-1] + (closed.has(key) ? 33 : heights.get(key) ?? 88));
  return offsets;
}

export function fileAt(offsets: number[], y: number) {
  let lo=0, hi=offsets.length-1;
  while (lo+1<hi) {
    const mid=(lo+hi)>>1;
    if (offsets[mid]<=y) lo=mid;
    else hi=mid;
  }
  return lo;
}

type Layout = { keys: string[]; offsets: number[] };

/** Keep the visible file in place. If it vanished, prefer its next surviving sibling. */
export function anchorAfterRefresh(previous: Layout, current: Layout, top: number) {
  const index = fileAt(previous.offsets, top);
  const key = previous.keys[index];
  const next = current.keys.indexOf(key);
  if (next >= 0) {
    const height = current.offsets[next + 1] - current.offsets[next];
    const within = Math.max(0, Math.min(top - previous.offsets[index], height - 1));
    return { key, top: current.offsets[next] + within };
  }
  const positions = new Map(current.keys.map((name, i) => [name, i]));
  for (let i = index + 1; i < previous.keys.length; i++) {
    const sibling = positions.get(previous.keys[i]);
    if (sibling !== undefined) return { key: current.keys[sibling], top: current.offsets[sibling] };
  }
  const fallback = Math.max(0, Math.min(index, current.keys.length - 1));
  return { key: current.keys[fallback], top: current.offsets[fallback] };
}

export function totals(files: ChangeFile[]) {
  let added = 0, removed = 0, unknown = 0;
  for (const file of files) {
    if (file.additions == null || file.deletions == null) unknown++;
    else { added += file.additions; removed += file.deletions; }
  }
  return { added, removed, unknown };
}

export function lineCounts(rows: DiffRow[]) {
  let additions = 0, deletions = 0;
  for (const row of rows) {
    if (row.kind === "same") continue;
    if (row.remote !== null) deletions++;
    if (row.stash !== null) additions++;
  }
  return { additions, deletions };
}

export function ordered(files: ChangeFile[]) {
  const order = ["Conflicts","Staged","Unstaged","Untracked","Observed","Tool"];
  return [...files].sort((a,b) => a.repo.localeCompare(b.repo) ||
    order.indexOf(a.scope)-order.indexOf(b.scope) || a.path.localeCompare(b.path));
}

export function observed(repo: string, path: string, pair?: ReviewPair, error?: string): ChangeFile {
  const status = !pair ? "unavailable" : pair.before === null ? "added" : pair.after === null ? "deleted" : "modified";
  return { repo, path, pair, error, status, scope: "Observed", previousPath: null, additions: null, deletions: null };
}
