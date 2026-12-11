import { useEffect, useState } from "react";
import type { DirEntry } from "../../../types/git";
import { dirName, fileName } from "./paths";
import { readState, writeState } from "./workspace-state";

export type ExplorerView = {
  changedOnly: boolean;
  flat: boolean;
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
  const record = saved && typeof saved === "object" && !Array.isArray(saved) ? { ...(saved as Record<string, unknown>) } : {};
  return {
    ...record,
    changedOnly: record.changedOnly === true,
    flat: record.flat === true,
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

export function explorerRowHeight() {
  if (typeof document === "undefined") return 22;
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--explorer-row-height");
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) && value > 0 ? value : 22;
}
