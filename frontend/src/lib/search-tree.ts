import { fileName } from "./paths";

type TreeFile = {
  key: string;
  path: string;
  hits: readonly unknown[];
};

export type SearchFolderNode<T> = {
  kind: "folder";
  key: string;
  /** Compressed label, such as `src/components`. */
  label: string;
  path: string;
  count: number;
  children: SearchTreeNode<T>[];
};

export type SearchFileNode<T> = {
  kind: "file";
  file: T;
  count: number;
};

export type SearchTreeNode<T> = SearchFolderNode<T> | SearchFileNode<T>;

type Draft = {
  name: string;
  path: string;
  folders: Map<string, Draft>;
  files: TreeFile[];
};

function byName(left: string, right: string) {
  return left.localeCompare(right, undefined, { sensitivity: "base", numeric: true });
}

/** Folders first, then files. A chain of single-child folders becomes one row. */
export function buildSearchTree<T extends TreeFile>(files: readonly T[], scope: string): SearchTreeNode<T>[] {
  const root: Draft = { name: "", path: "", folders: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.replaceAll("\\", "/").split("/").filter(Boolean);
    let cursor = root;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const name = parts[index] ?? "";
      const path = parts.slice(0, index + 1).join("/");
      let next = cursor.folders.get(name);
      if (!next) {
        next = { name, path, folders: new Map(), files: [] };
        cursor.folders.set(name, next);
      }
      cursor = next;
    }
    cursor.files.push(file);
  }
  return seal(root, scope);
}

function seal<T extends TreeFile>(folder: Draft, scope: string): SearchTreeNode<T>[] {
  const folders = [...folder.folders.values()].sort((left, right) => byName(left.name, right.name));
  const files = [...folder.files].sort((left, right) => byName(fileName(left.path), fileName(right.path)));
  const nodes: SearchTreeNode<T>[] = [];
  for (const child of folders) {
    let current = child;
    const names = [current.name];
    while (current.files.length === 0 && current.folders.size === 1) {
      const only = current.folders.values().next().value;
      if (!only) break;
      current = only;
      names.push(current.name);
    }
    const children = seal<T>(current, scope);
    nodes.push({
      kind: "folder",
      key: `dir\0${scope}\0${current.path}`,
      label: names.join("/"),
      path: current.path,
      count: children.reduce((total, node) => total + node.count, 0),
      children,
    });
  }
  for (const file of files) {
    nodes.push({ kind: "file", file: file as T, count: file.hits.length });
  }
  nodes.sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === "folder" ? -1 : 1;
    const leftName = left.kind === "folder" ? left.label : fileName(left.file.path);
    const rightName = right.kind === "folder" ? right.label : fileName(right.file.path);
    return byName(leftName, rightName);
  });
  return nodes;
}

export function folderKeys<T>(nodes: readonly SearchTreeNode<T>[]): string[] {
  const keys: string[] = [];
  for (const node of nodes) {
    if (node.kind !== "folder") continue;
    keys.push(node.key);
    keys.push(...folderKeys(node.children));
  }
  return keys;
}

export function filesInNode<T extends TreeFile>(node: SearchTreeNode<T>): T[] {
  if (node.kind === "file") return [node.file];
  return node.children.flatMap((child) => filesInNode(child));
}
