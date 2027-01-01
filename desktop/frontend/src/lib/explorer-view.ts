import { useEffect, useState } from "react";
import type { DirEntry } from "../../../types/git";
import { dirName, fileName } from "./paths";
import { readState, writeState } from "./workspace-state";

export type ExplorerView = {
  autoReveal: boolean;
  changedOnly: boolean;
  agentOnly: boolean;
  flat: boolean;
  hideHiddenFiles: boolean;
};

export type ExplorerRow = {
  entry: DirEntry;
  depth: number;
};

const KEY = "explorerView";

type StoredView = ExplorerView & Record<string, unknown>;

let current: StoredView | null = null;
const listeners = new Set<(view: ExplorerView) => void>();

function readView(): StoredView {
  const saved = readState<unknown>(KEY, null);
  const { hideDotfiles, ...record } = saved && typeof saved === "object" && !Array.isArray(saved) ? saved as Record<string, unknown> : {};
  return {
    ...record,
    // Older Explorer views always followed the active file.
    autoReveal: record.autoReveal !== false,
    changedOnly: record.changedOnly === true,
    agentOnly: record.agentOnly === true,
    flat: record.flat === true,
    hideHiddenFiles: (record.hideHiddenFiles ?? hideDotfiles) === true,
  };
}

export function explorerView(): ExplorerView {
  current ??= readView();
  return current;
}

export function setExplorerView(patch: Partial<ExplorerView>) {
  const next = { ...explorerView(), ...patch };
  current = next;
  writeState(KEY, next);
  for (const listener of listeners) listener(next);
}

export function useExplorerView() {
  const [view, setView] = useState(explorerView);
  useEffect(() => {
    const listener = (next: ExplorerView) => setView(next);
    listeners.add(listener);
    setView(explorerView());
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return view;
}

export function toggleExplorerHiddenFiles() {
  setExplorerView({ hideHiddenFiles: !explorerView().hideHiddenFiles });
}

export function handleExplorerVisibilityShortcut(event: React.KeyboardEvent) {
  if (event.defaultPrevented || !event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
  if (event.key.toLowerCase() !== "h") return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) toggleExplorerHiddenFiles();
}

export function explorerHiddenPaths(entries: Record<string, DirEntry[]>, indexed: string[]) {
  const hidden = new Set(indexed);
  // A newly read directory takes precedence over the last index snapshot.
  for (const children of Object.values(entries)) {
    for (const item of children) {
      if (item.hidden) hidden.add(item.relativePath);
      else hidden.delete(item.relativePath);
    }
  }
  return hidden;
}

export function explorerHiddenMatcher(hidden: ReadonlySet<string> | null, excluded?: (path: string) => boolean) {
  if (!hidden?.size) return excluded;
  return (path: string) => {
    if (excluded?.(path)) return true;
    // Flat lists and search results can include descendants of a hidden folder.
    for (let part = path; part; part = dirName(part)) {
      if (hidden.has(part)) return true;
    }
    return false;
  };
}

export function parentFolders(path: string) {
  const parts = path.split("/").filter(Boolean);
  return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"));
}

export function comparePath(left: string, right: string) {
  const byLower = left.toLowerCase().localeCompare(right.toLowerCase());
  if (byLower !== 0) return byLower;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareEntries(left: DirEntry, right: DirEntry) {
  if (left.kind !== right.kind) return left.kind === "folder" ? -1 : 1;
  return comparePath(left.name, right.name);
}

/** Files and folders to show under `dir`. Changed mode keeps git changes and adds deleted paths that are no longer on disk. */
export function childEntries(
  dir: string,
  listed: readonly DirEntry[] | undefined,
  changedOnly: boolean,
  marks: ReadonlyMap<string, string>,
  folders: ReadonlyMap<string, string>,
): DirEntry[] {
  if (!changedOnly) return listed ? [...listed] : [];
  const listedRows = listed ?? [];
  const present = new Set(listedRows.map((entry) => entry.relativePath));
  const extras: DirEntry[] = [];
  for (const path of folders.keys()) {
    if (dirName(path) !== dir || present.has(path)) continue;
    present.add(path);
    extras.push({ name: fileName(path), relativePath: path, kind: "folder" });
  }
  for (const path of marks.keys()) {
    if (dirName(path) !== dir || present.has(path)) continue;
    present.add(path);
    extras.push({ name: fileName(path), relativePath: path, kind: "file" });
  }
  const merged = extras.length > 0 ? [...listedRows, ...extras].sort(compareEntries) : listedRows;
  return merged.filter((entry) => (entry.kind === "folder" ? folders.has(entry.relativePath) : marks.has(entry.relativePath)));
}

export function folderOpen(path: string, expanded: Record<string, boolean>, changedOnly: boolean, folders: ReadonlyMap<string, string>, collapsed: ReadonlySet<string>) {
  if (expanded[path]) return true;
  return changedOnly && folders.has(path) && !collapsed.has(path);
}

export function treeRows(
  entries: Record<string, DirEntry[] | undefined>,
  expanded: Record<string, boolean>,
  changedOnly: boolean,
  marks: ReadonlyMap<string, string>,
  folders: ReadonlyMap<string, string>,
  collapsed: ReadonlySet<string>,
): ExplorerRow[] {
  const rows: ExplorerRow[] = [];
  const walk = (dir: string, depth: number) => {
    for (const entry of childEntries(dir, entries[dir], changedOnly, marks, folders)) {
      rows.push({ entry, depth });
      if (entry.kind === "folder" && folderOpen(entry.relativePath, expanded, changedOnly, folders, collapsed)) walk(entry.relativePath, depth + 1);
    }
  };
  walk("", 0);
  return rows;
}

export function flatChangedRows(marks: ReadonlyMap<string, string>): ExplorerRow[] {
  return [...marks.keys()].sort(comparePath).map((path) => ({
    entry: { name: fileName(path), relativePath: path, kind: "file" },
    depth: 0,
  }));
}

export function flatFileRows(files: readonly string[]): ExplorerRow[] {
  return files.map((path) => ({
    entry: { name: fileName(path), relativePath: path, kind: "file" },
    depth: 0,
  }));
}

export type ExplorerSearchItem = {
  path: string;
  name: string;
  kind: "file" | "folder";
};

function compactText(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function subsequenceScore(haystack: string, needle: string) {
  if (!needle) return 1;
  let index = 0;
  let score = 0;
  let streak = 0;
  for (const char of needle) {
    const found = haystack.indexOf(char, index);
    if (found < 0) return 0;
    streak = found === index ? streak + 1 : 0;
    score += 1 + streak;
    index = found + 1;
  }
  return score;
}

function withinOneEdit(left: string, right: string) {
  if (left === right) return true;
  if (Math.abs(left.length - right.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (left.length > right.length) i += 1;
    else if (right.length > left.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  if (i < left.length || j < right.length) edits += 1;
  return edits <= 1;
}

function typoHit(haystack: string, token: string) {
  if (token.length < 3) return false;
  const parts = haystack.split(/[^a-z0-9]+/).filter(Boolean);
  if (parts.some((part) => withinOneEdit(part, token))) return true;
  return withinOneEdit(haystack, token);
}

function tokenScore(path: string, name: string, token: string) {
  const pathLower = path.toLowerCase();
  const nameLower = name.toLowerCase();
  const tokenLower = token.toLowerCase();
  if (!tokenLower) return 1;
  if (nameLower === tokenLower) return 120;
  if (nameLower.startsWith(tokenLower)) return 100;
  if (nameLower.includes(tokenLower)) return 88;
  if (pathLower.includes(tokenLower)) return 76;
  const compactName = compactText(nameLower);
  const compactPath = compactText(pathLower);
  const compactToken = compactText(tokenLower);
  if (compactToken) {
    if (compactName.includes(compactToken)) return 70;
    if (compactPath.includes(compactToken)) return 62;
  }
  if (tokenLower.length < 2) return 0;
  const nameSub = subsequenceScore(nameLower, tokenLower);
  if (nameSub > 0) return 36 + Math.min(24, nameSub);
  const compactSub = compactToken ? subsequenceScore(compactName, compactToken) : 0;
  if (compactSub > 0) return 32 + Math.min(20, compactSub);
  const pathSub = subsequenceScore(pathLower, tokenLower);
  if (pathSub > 0) return 20 + Math.min(16, pathSub);
  if (typoHit(nameLower, tokenLower) || typoHit(pathLower, tokenLower)) return 16;
  return 0;
}

/** Loose file match: substrings, compact names, subsequences, and one-character typos. Higher is better. */
export function explorerSearchScore(path: string, name: string, query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return 1;
  const whole = tokenScore(path, name, needle);
  const tokens = needle.split(/[\s/\\]+/).filter(Boolean);
  if (tokens.length <= 1) return whole;
  let total = 0;
  for (const token of tokens) {
    const score = tokenScore(path, name, token);
    if (score <= 0) return whole;
    total += score;
  }
  return Math.max(whole, total);
}

function insideMatchedFolder(path: string, matchedFolders: ReadonlySet<string>) {
  for (const parent of parentFolders(path)) {
    if (matchedFolders.has(parent)) return true;
  }
  return false;
}

export type ExplorerSearchOptions = {
  caseSensitive?: boolean;
  wholeWord?: boolean;
  exact?: boolean;
  kind?: ExplorerSearchItem["kind"];
};

function filteredSearchRows(items: readonly ExplorerSearchItem[], needle: string, options: ExplorerSearchOptions): ExplorerRow[] {
  const normalize = (value: string) => options.caseSensitive ? value : value.toLowerCase();
  const query = normalize(needle.replace(/\\/g, "/"));
  const usePath = query.includes("/");
  const word = options.wholeWord && query
    ? new RegExp("(?<![\\p{L}\\p{M}\\p{N}_])" + query.replace(/[.*+?^$()|[\]\\]/g, "\\$&") + "(?![\\p{L}\\p{M}\\p{N}_])", "u")
    : null;
  const matches: { item: ExplorerSearchItem; score: number }[] = [];
  for (const item of items) {
    if (options.kind && item.kind !== options.kind) continue;
    const value = normalize(usePath ? item.path : item.name);
    if (word && !word.test(value)) continue;
    let score = 1;
    if (query) {
      if (options.exact || word || options.caseSensitive) {
        if (value === query) score = 120;
        else if (value.startsWith(query)) score = 100;
        else if (value.includes(query)) score = 88;
        else if (options.exact || word) continue;
        else score = Math.min(60, subsequenceScore(value, query));
      } else {
        score = explorerSearchScore(value, item.name, query);
      }
    }
    if (score > 0) matches.push({ item, score });
  }
  return matches
    .sort((a, b) => b.score - a.score || comparePath(a.item.path, b.item.path))
    .map(({ item }) => ({ entry: { name: item.name, relativePath: item.path, kind: item.kind }, depth: 0 }));
}

/** Keep tree context for loose searches and show only direct matches for filtered searches. */
export function explorerSearchRows(items: readonly ExplorerSearchItem[], query: string, flat: boolean, options: ExplorerSearchOptions = {}): ExplorerRow[] {
  const needle = query.trim();
  if (!needle && !options.kind) return [];
  if (options.kind || options.caseSensitive || options.wholeWord || options.exact) {
    return filteredSearchRows(items, needle, options);
  }
  const scores = new Map<string, number>();
  const matchedFolders = new Set<string>();
  const byPath = new Map(items.map((item) => [item.path, item]));
  for (const item of items) {
    const score = explorerSearchScore(item.path, item.name, needle);
    if (score <= 0) continue;
    scores.set(item.path, score);
    if (item.kind === "folder") matchedFolders.add(item.path);
  }
  const keep = new Set<string>();
  const include = (path: string) => {
    keep.add(path);
    for (const parent of parentFolders(path)) keep.add(parent);
  };
  for (const item of items) {
    if (scores.has(item.path) || insideMatchedFolder(item.path, matchedFolders)) include(item.path);
  }
  if (flat) {
    return items
      .filter((item) => item.kind === "file" && keep.has(item.path))
      .sort((left, right) => (scores.get(right.path) ?? 0) - (scores.get(left.path) ?? 0) || comparePath(left.path, right.path))
      .map((item) => ({
        entry: { name: item.name, relativePath: item.path, kind: "file" as const },
        depth: 0,
      }));
  }
  for (const path of [...keep]) {
    for (const parent of parentFolders(path)) {
      if (!byPath.has(parent)) byPath.set(parent, { path: parent, name: fileName(parent), kind: "folder" });
      keep.add(parent);
    }
    if (!byPath.has(path)) {
      const kind = matchedFolders.has(path) || [...keep].some((other) => other.startsWith(`${path}/`)) ? "folder" : "file";
      byPath.set(path, { path, name: fileName(path), kind });
    }
  }
  const children = new Map<string, ExplorerSearchItem[]>();
  for (const path of keep) {
    const item = byPath.get(path);
    if (!item) continue;
    const parent = dirName(path);
    const list = children.get(parent) ?? [];
    list.push(item);
    children.set(parent, list);
  }
  for (const list of children.values()) {
    list.sort((left, right) => {
      if (left.kind !== right.kind) return left.kind === "folder" ? -1 : 1;
      return comparePath(left.name, right.name);
    });
  }
  const rows: ExplorerRow[] = [];
  const walk = (dir: string, depth: number) => {
    for (const item of children.get(dir) ?? []) {
      rows.push({
        entry: { name: item.name, relativePath: item.path, kind: item.kind },
        depth,
      });
      if (item.kind === "folder") walk(item.path, depth + 1);
    }
  };
  walk("", 0);
  return rows;
}

export function explorerRowHeight() {
  if (typeof document === "undefined") return 22;
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--explorer-row-height");
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) && value > 0 ? value : 22;
}
