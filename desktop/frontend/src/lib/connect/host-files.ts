// The files of a worktree on another computer, in the shape that the built-in Explorer needs.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import type { Change, Daemon, Entry, Session } from "../../../../../companion/src/lib/daemon";
import type { DirEntry } from "../../../../types/git";
import { useLayout, type LayoutState } from "../stores/layout";
import { fileName } from "../paths";
import { downloadFiles, uploadFiles, type UploadItem } from "./transfers";

/** Stays the same while the connection comes and goes, so the tree keeps its state. */
export type HostFiles = {
  key: string;
  list: (dir: string) => Promise<DirEntry[]>;
  index: () => Promise<{ files: string[]; hidden: string[]; truncated: boolean }>;
  stat: (path: string) => Promise<{ exists: boolean; folder: boolean }>;
  createFile: (path: string) => Promise<unknown>;
  createFolder: (path: string) => Promise<unknown>;
  move: (from: string, to: string, replace: boolean) => Promise<unknown>;
  remove: (path: string) => Promise<unknown>;
  upload: (folder: string, items: UploadItem[]) => Promise<boolean>;
  download: (paths: { path: string; folder: boolean }[], destination: string) => Promise<boolean>;
  /** Calls back when files changed on that computer. */
  watch: (changed: () => void) => () => void;
};

export type ExplorerHost = {
  files: HostFiles;
  computer: string;
  title: string;
  online: boolean;
  writable: boolean;
  /** Why nothing can be changed here. */
  reason?: string;
  active?: string;
  changes: { path: string; status: string }[];
  open: (path: string, options?: { preview?: boolean }) => void;
  /** Mentions the file in the open chat. */
  attach?: (path: string) => void;
  /** Runs before the file is replaced. Throws when it holds unsaved edits. */
  checkClosed: (path: string) => void;
  moved: (from: string, to: string) => void;
  removed: (path: string) => void;
};

export const useHostFiles = create<{
  host?: string;
  current?: ExplorerHost;
  unavailable?: string;
  closeProjectsExplorer?: () => void;
}>(() => ({}));

/** A Host answers only a few requests at once, and a large tree opens many folders. */
export function limited(limit: number) {
  const waiting: (() => void)[] = [];
  let active = 0;
  return async <T>(work: () => Promise<T>) => {
    if (active >= limit) await new Promise<void>(resolve => waiting.push(resolve));
    else active++;
    try { return await work(); }
    finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

export function gitStatus(code: string) {
  if (code === "??") return "untracked";
  if (code.includes("U") || code === "AA" || code === "DD") return "unmerged";
  const named: Record<string, string> = { A: "added", D: "deleted", R: "renamed", C: "copied", T: "typechange" };
  return named[code[0]] ?? "modified";
}

export function directoryRow({ path, directory }: Entry): DirEntry {
  const name = fileName(path);
  return { name, relativePath: path, kind: directory ? "folder" : "file", hidden: name.startsWith(".") };
}

// Keep the original prefix so existing Explorer views still match their saved state.
export const hostWorkspaceKey = (host: string, workspace: string) => `ce-ade-agent:${host}/${workspace}`;

export function hostFiles(host: string, client: Pick<Daemon, "call">, listeners: Session["listeners"], workspace: string): HostFiles {
  const queue = limited(6);
  const key = hostWorkspaceKey(host, workspace);
  const target = { key, client, workspace };
  return {
    key,
    list: dir => queue(async () => (await client.call("entries", { workspace, path: dir })).map(directoryRow)
      .sort((a, b) => Number(b.kind === "folder") - Number(a.kind === "folder") || a.name.localeCompare(b.name, undefined, { numeric: true }))),
    index: async () => {
      const { files, truncated } = await client.call("fileIndex", { workspace });
      return { files, truncated, hidden: files.filter(path => path.split("/").some(part => part.startsWith("."))) };
    },
    stat: path => queue(() => client.call("stat", { workspace, path })),
    createFile: path => client.call("newFile", { workspace, path }),
    createFolder: path => client.call("newFolder", { workspace, path }),
    move: (path, destination, replace) => client.call("movePath", { workspace, path, destination, replace }),
    remove: path => client.call("removePath", { workspace, path }),
    upload: (folder, items) => uploadFiles(target, folder, items),
    download: (paths, destination) => downloadFiles(target, paths, destination),
    watch(changed) {
      const listener = (changes: Change[]) => {
        if (changes.some(change => change.reset || (change.files && change.changed === workspace))) changed();
      };
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

const showsExplorer = (layout: LayoutState) => !layout.zen && (layout.left.open && layout.left.active === "explorer" ||
  layout.right.open && layout.right.active === "explorer" ||
  layout.bottomOpen && !layout.bottomCollapsed && layout.bottomTab === "explorer");

type Input = Omit<ExplorerHost, "files" | "changes" | "online"> & {
  host: string; session: Session; workspace?: string; git: boolean; unavailable?: string;
  closeProjectsExplorer?: () => void;
};

/** Publishes the selected worktree for the Explorer and the Projects companion pane. */
export function useFollowHostFiles(input: Input) {
  const { host, session, workspace, git, computer, title, writable, reason, active, unavailable, closeProjectsExplorer } = input;
  const { client, listeners, online } = session;
  const files = useMemo(() => workspace ? hostFiles(host, client, listeners, workspace) : undefined, [host, client, listeners, workspace]);
  const [changes, setChanges] = useState<{ key?: string; rows: ExplorerHost["changes"] }>({ rows: [] });
  const showing = useLayout(layout => showsExplorer(layout) || !!closeProjectsExplorer && !layout.zen && (
    layout.left.open && layout.left.active === "projects" || layout.right.open && layout.right.active === "projects"
  ));
  const actions = useRef(input);
  actions.current = input;

  useEffect(() => {
    if (!files || !workspace || !git || !online || !showing) return;
    let live = true;
    let timer = 0;
    async function read() {
      try {
        const rows = (await client.call("changes", { workspace: workspace! })).map(row => ({ path: row.path, status: gitStatus(row.status ?? "") }));
        if (live) setChanges(old => old.key === files!.key && JSON.stringify(old.rows) === JSON.stringify(rows) ? old : { key: files!.key, rows });
      } catch { /* The next change asks again. The tree works without marks. */ }
    }
    void read();
    const stop = files.watch(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(read, 600);
    });
    return () => {
      live = false;
      window.clearTimeout(timer);
      stop();
    };
  }, [files, workspace, git, online, showing, client]);

  const canAttach = !!input.attach;
  useLayoutEffect(() => {
    useHostFiles.setState({
      host, unavailable, closeProjectsExplorer: files ? closeProjectsExplorer : undefined,
      current: files && {
        files, computer, title, online, writable, reason, active,
        changes: changes.key === files.key ? changes.rows : [],
        open: (path, options) => actions.current.open(path, options),
        attach: canAttach ? path => actions.current.attach?.(path) : undefined,
        checkClosed: path => actions.current.checkClosed(path),
        moved: (from, to) => actions.current.moved(from, to),
        removed: path => actions.current.removed(path),
      },
    });
  }, [host, files, computer, title, online, writable, reason, active, changes, canAttach, unavailable, closeProjectsExplorer]);
  useLayoutEffect(() => () => {
    if (useHostFiles.getState().host === host) useHostFiles.setState({}, true);
  }, [host]);
}
