import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as chooseFiles } from "@tauri-apps/plugin-dialog";
import {
  AppWindow,
  BotOff,
  CaseSensitive,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Columns2,
  ClipboardPaste,
  Copy,
  Download,
  Scissors,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  FilePlus,
  Folder,
  FolderPlus,
  FolderSync,
  GalleryVertical,
  LightbulbOff,
  List,
  ListFilter,
  ListTree,
  Loader2,
  MessageSquarePlus,
  Pencil,
  Quote,
  RefreshCw,
  Search,
  Sparkles,
  SquareTerminal,
  Trash2,
  Upload,
  WholeWord,
  X,
} from "lucide-react";
import { memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import type { DirEntry, Project } from "../../../../../types/git";
import type { FsChanged, IndexStatus } from "../../../../../types/workbench";
import { attachToAgent } from "../../../lib/agent-context";
import type { ExplorerHost } from "../../../lib/connect/agent-files";
import { useTransfers } from "../../../lib/connect/transfers";
import { cn } from "../../../lib/cn";
import { observeResize } from "../../../lib/observe-resize";
import { useExplorerIgnore } from "../../../lib/use-explorer-ignore";
import {
  childEntries,
  explorerHiddenMatcher,
  explorerHiddenPaths,
  explorerRowHeight,
  explorerSearchRows,
  folderOpen,
  flatChangedRows,
  flatFileRows,
  handleExplorerVisibilityShortcut,
  parentFolders,
  setExplorerView,
  toggleExplorerHiddenFiles,
  treeRows,
  useExplorerView,
  type ExplorerSearchItem,
  type ExplorerSearchOptions,
} from "../../../lib/explorer-view";
import { hiddenFileMatcher } from "../../../lib/file-globs";
import { statusMark } from "../../../lib/file-status";
import { clipboardFilePaths, copyFilePaths, listDirectory } from "../../../lib/git-client";
import { NEW_FILE_EVENT } from "../../../lib/editor-actions";
import { type ExplorerChat, explorerChatItems, explorerDragPaths, explorerTargets } from "../../../lib/explorer-selection";
import { moveExplorerPath } from "../../../lib/explorer-move";
import { disposeDocument } from "../../../lib/monaco/documents";
import { type MoveOpenFiles, dirName, fileName, filePath, isAbsolutePath, joinPath, projectKey, relativeTo, removedPaths, sameProject } from "../../../lib/paths";
import { useAgents } from "../../../lib/stores/agents";
import { activeTabOf, useEditor } from "../../../lib/stores/editor";
import { domId as treeDomId, messageOf, missingFolderError } from "../../../lib/tree";
import type { Workspace } from "../../../lib/use-git-ui";
import { cancelPathDrag, startPathDrag, usePathDragHover, usePathDragPoint } from "../../../lib/path-drag";
import { dragHas, isPathDrag, readPathDrag } from "../../../lib/workbench-drag";
import { createFile, createFolder, deleteProjectPath, explorerIndex, importPaths, renameProjectPath, statPath } from "../../../lib/workbench-client";
import { explorerDestination, type ConflictChoice as Choice } from "../../../lib/explorer-conflict";
import { Button } from "../../Button";
import { Dialog } from "../../Dialogs/Dialog";
import { readState, writeState } from "../../../lib/workspace-state";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../../ContextMenu";
import { ActionConfirmDialog } from "../../Dialogs/ActionConfirmDialog";
import { BatchRenameDialog, type BatchFile } from "./BatchRenameDialog";
import { HostTransferStatus } from "./HostTransferStatus";
import { folderPathColor } from "@/lib/tree-style";
import { FileIcon } from "../../Editor/FileIcon";

type Draft = { mode: "file" | "folder" | "rename"; parent: string; target: string | null; value: string };

type Props = {
  project: string;
  projectName: string;
  roots?: Project[];
  workspace: Pick<Workspace, "activePath" | "diff" | "diffLoading" | "reportError" | "openChange" | "revealChange" | "revealInExplorer"> & Partial<Pick<Workspace, "openInTerminal">>;
  chatFiles?: {
    active?: string;
    hiddenFileGlobs?: string;
    hideHeader?: boolean;
    indexing?: boolean;
    viewModeAction?: ReactNode;
    closeAction?: ReactNode;
    appearance?: { rowHeight: number; fontSize: number; iconSize: number; fontFamily?: string; coloredFolders: boolean };
    attach?: (path: string, folder: boolean) => void;
    checkClosed: (path: string) => void;
    move: MoveOpenFiles;
    remove: (path: string, apply: () => Promise<void>) => Promise<void>;
    isDeleteShortcut?: (event: globalThis.KeyboardEvent) => boolean;
  };
  /** The files are on a paired computer. `project` is then only a name for the saved view. */
  host?: ExplorerHost;
  /** Path to expand to and select, with a nonce so the same path can be revealed twice. */
  reveal: { path: string; nonce: number; expand?: boolean } | null;
  visible?: boolean;
  onOpenTerminal?: (cwd: string) => void;
  onOpenFile?: (path: string, options?: { preview?: boolean; group?: string }) => void;
  onClose?: () => void;
  instance?: string;
  inactiveProject?: boolean;
  syncActive?: boolean;
  onToggleSync?: () => void;
};

const FLAT_VIRTUAL_THRESHOLD = 80;
const MAX_EXPLORER_CACHE = 4;
function deletePrompt(items: ReturnType<typeof explorerTargets>, computer?: string) {
  const names = items.slice(0, 4).map(item => item.path).join(", ");
  const extra = items.length > 4 ? `, and ${items.length - 4} more` : "";
  const summary = items.length === 1 ? names : `${items.length} items (${names}${extra})`;
  return "Delete " + summary + (items.some(item => item.folder) ? " and all folder contents" : "") +
    "? Any open tabs for these files will close and unsaved edits will be lost. Items move to the recycle bin " +
    (computer ? "on " + computer + "." : "when supported.");
}

const explorerEntriesCache = new Map<string, Record<string, DirEntry[]>>();

function readExplorerCache(key: string): Record<string, DirEntry[]> | null {
  const hit = explorerEntriesCache.get(key);
  if (!hit) return null;
  explorerEntriesCache.delete(key);
  explorerEntriesCache.set(key, hit);
  return hit;
}

function writeExplorerCache(key: string, value: Record<string, DirEntry[]>) {
  if (!key || Object.keys(value).length === 0) return;
  if (explorerEntriesCache.has(key)) explorerEntriesCache.delete(key);
  explorerEntriesCache.set(key, value);
  while (explorerEntriesCache.size > MAX_EXPLORER_CACHE) {
    const oldest = explorerEntriesCache.keys().next().value;
    if (oldest === undefined) break;
    explorerEntriesCache.delete(oldest);
  }
}

export const ExplorerPanel = memo(function ExplorerPanel({ project, projectName, roots, workspace, chatFiles, host, reveal, visible = true, onOpenTerminal, onOpenFile, onClose, instance, inactiveProject = false, syncActive = false, onToggleSync }: Props) {
  const sid = (id: string) => (instance ? `${instance}-${id}` : id);
  // The Agent may have both Explorers open; keep their tree IDs distinct.
  const domId = (id: string, path: string) => treeDomId(host ? sid(id) : id, path);
  const isMultiRoot = Boolean(roots);
  const rootMap = useMemo(() => new Map((roots ?? []).map((item) => [item.id, item])), [roots]);
  const resolveLocation = useCallback(
    (virtualPath: string) => {
      if (!roots) return { rootProject: project, rootId: null as string | null, relativePath: virtualPath };
      const slash = virtualPath.indexOf("/");
      const rootId = slash < 0 ? virtualPath : virtualPath.slice(0, slash);
      const rel = slash < 0 ? "" : virtualPath.slice(slash + 1);
      const matched = rootMap.get(rootId);
      return { rootProject: matched?.path ?? "", rootId, relativePath: rel };
    },
    [roots, rootMap, project],
  );
  const currentProjectKey = isMultiRoot
    ? `multi:${(roots ?? []).map((item) => `${item.id}:${projectKey(item.path)}`).join("|")}`
    : projectKey(project);
  const stateKey = `explorer:${currentProjectKey}`;
  const hostRef = useRef(host);
  hostRef.current = host;
  const hostFiles = host?.files;
  const readOnly = !!host && !host.writable;
  const hostBusy = useTransfers(state => !!hostFiles && state[hostFiles.key]?.state === "running");
  const [entries, setEntries] = useState<Record<string, DirEntry[]>>(() => readExplorerCache(currentProjectKey) ?? {});
  const appearance = chatFiles?.appearance;
  const rowHeight = appearance?.rowHeight;
  const iconSize = appearance?.iconSize ?? "1.08em";
  const view = useExplorerView();
  const { autoReveal = true } = view;
  const globs = chatFiles?.hiddenFileGlobs;
  const [indexedHidden, setIndexedHidden] = useState<string[]>([]);
  const hiddenPaths = useMemo(() => explorerHiddenPaths(entries, indexedHidden), [entries, indexedHidden]);
  const excluded = useMemo(() => {
    if (!globs) return undefined;
    const matches = hiddenFileMatcher(globs);
    return matches && isMultiRoot ? (path: string) => matches(resolveLocation(path).relativePath) : matches;
  }, [globs, isMultiRoot, resolveLocation]);
  const isHidden = useMemo(() => explorerHiddenMatcher(view.hideHiddenFiles ? hiddenPaths : null, excluded),
    [view.hideHiddenFiles, hiddenPaths, excluded]);
  // Keep the shared directory cache intact so toggling visibility needs no disk reads.
  const visibleEntries = useMemo(() => {
    if (!isHidden) return entries;
    return Object.fromEntries(Object.entries(entries).map(([dir, items]) => [
      dir, items.filter(item => !isHidden(item.relativePath)),
    ]));
  }, [entries, isHidden]);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const prevProjectKeyRef = useRef(currentProjectKey);
  const loadedProjectKeyRef = useRef(currentProjectKey);
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => readState<Record<string, boolean>>(stateKey, {}));
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [batch, setBatch] = useState<BatchFile[] | null>(null);
  const selectionAnchorRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isHidden) return;
    setSelected(path => path && isHidden(path) ? null : path);
    setSelectedPaths(paths => paths.filter(path => !isHidden(path)));
    if (selectionAnchorRef.current && isHidden(selectionAnchorRef.current)) selectionAnchorRef.current = null;
  }, [isHidden]);
  const [menu, setMenu] = useState<{ path: string; folder: boolean; x: number; y: number } | null>(null);
  const [filterMenu, setFilterMenu] = useState<{ x: number; y: number; right: number } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ReturnType<typeof explorerTargets> | null>(null);
  const [cutPaths, setCutPaths] = useState<string[]>([]);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const transferActive = useRef(false);
  const [conflict, setConflict] = useState<{ path: string; folder: boolean } | null>(null);
  const pendingChoice = useRef<((choice: Choice) => void) | null>(null);
  const choose = (choice: Choice) => {
    pendingChoice.current?.(choice);
    pendingChoice.current = null;
    setConflict(null);
  };
  useEffect(() => {
    transferActive.current = visible;
    setConflict(null);
    return () => {
      transferActive.current = false;
      pendingChoice.current?.("skip");
      pendingChoice.current = null;
    };
  }, [currentProjectKey, visible]);
  const [moving, setMoving] = useState(false);
  const [indexedPaths, setFlatFiles] = useState<string[] | null>(null);
  const flatFiles = useMemo(() => isHidden && indexedPaths
    ? indexedPaths.filter(path => !isHidden(path)) : indexedPaths, [indexedPaths, isHidden]);
  const [flatReady, setFlatReady] = useState(false);
  const [flatTruncated, setFlatTruncated] = useState(false);
  const [flatError, setFlatError] = useState<string | null>(null);
  const [windowRange, setWindowRange] = useState({ start: 0, end: 40 });
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchOptions, setSearchOptions] = useState<ExplorerSearchOptions>({});
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [chatFlat, setChatFlat] = useState(false);
  const flat = chatFiles ? !chatFiles.viewModeAction && chatFlat : view.flat;
  const agentOnly = !chatFiles && !host && view.agentOnly;
  const changedOnly = !chatFiles && (view.changedOnly || agentOnly);
  const changedOnlyRef = useRef(changedOnly);
  changedOnlyRef.current = changedOnly;
  const treeRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const pathHover = usePathDragHover();
  const movePathsRef = useRef<(paths: string[], folder: string) => Promise<void>>(async () => undefined);
  useEffect(() => () => cancelPathDrag(panelId), [panelId, currentProjectKey, visible]);
  const acceptedDrop = useRef(0);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const dirtyDirsRef = useRef(new Set<string>());
  const overflowPendingRef = useRef(false);
  const fsTimerRef = useRef(0);
  const collapsedWhileFiltered = useRef(new Set<string>());
  const loadFailed = useRef(new Set<string>());
  const changedFoldersRef = useRef(new Map<string, string>());
  const scrolledReveal = useRef("");
  const editorProject = useEditor((state) => state.project);
  const activePath = useEditor((state) => {
    const tab = activeTabOf(state);
    return tab?.kind === "file" ? tab.path : null;
  });
  const agentProject = useAgents((state) => state.project);
  const isAgentProject = Boolean(
    agentProject && (roots ? roots.some((item) => sameProject(agentProject, item.path)) : sameProject(agentProject, project)),
  );
  const agentChanged = useAgents((state) => state.changed);

  const load = useCallback(
    async (dir: string) => {
      const targetKey = currentProjectKey;
      if (roots && dir === "") {
        const rootEntries: DirEntry[] = roots.map((item) => ({
          name: item.name || fileName(item.path),
          relativePath: item.id,
          kind: "folder",
        }));
        setEntries((current) => ({ ...current, "": rootEntries }));
        setError(null);
        return;
      }
      const { rootProject, rootId, relativePath } = resolveLocation(dir);
      // Keep what is shown until the other computer answers again.
      if (!rootProject || (hostRef.current && !hostRef.current.online)) return;
      setLoading((current) => ({ ...current, [dir]: true }));
      try {
        const rows = await (hostFiles ? hostFiles.list(relativePath) : listDirectory(rootProject, relativePath));
        if (prevProjectKeyRef.current !== targetKey) return;
        loadFailed.current.delete(dir);
        const mapped = rootId ? rows.map(row => ({ ...row, relativePath: `${rootId}/${row.relativePath}` })) : rows;
        setEntries((current) => ({ ...current, [dir]: mapped }));
        if (dir === "") setError(null);
      } catch (caught) {
        if (prevProjectKeyRef.current !== targetKey) return;
        if (dir !== "") loadFailed.current.add(dir);
        if (dir === "") {
          const message = messageOf(caught);
          setError(missingFolderError(message) ? null : message);
        }
        setEntries((current) => {
          const next = { ...current };
          delete next[dir];
          return next;
        });
      } finally {
        if (prevProjectKeyRef.current === targetKey) {
          setLoading((current) => ({ ...current, [dir]: false }));
        }
      }
    },
    [currentProjectKey, roots, resolveLocation, hostFiles],
  );

  const reloadOpen = useCallback(() => {
    loadFailed.current.clear();
    const dirs = new Set<string>([""]);
    for (const [dir, open] of Object.entries(expandedRef.current)) {
      if (open) dirs.add(dir);
    }
    if (changedOnlyRef.current) {
      for (const folder of changedFoldersRef.current.keys()) {
        if (!collapsedWhileFiltered.current.has(folder)) dirs.add(folder);
      }
    }
    for (const dir of dirs) void load(dir);
  }, [load]);

  useEffect(() => {
    if (loadedProjectKeyRef.current === currentProjectKey) {
      writeExplorerCache(currentProjectKey, entries);
    }
  }, [entries, currentProjectKey]);

  useEffect(() => {
    const prevKey = prevProjectKeyRef.current;
    if (prevKey !== currentProjectKey) {
      writeExplorerCache(prevKey, entriesRef.current);
      prevProjectKeyRef.current = currentProjectKey;
    }
    const cached = readExplorerCache(currentProjectKey);
    loadedProjectKeyRef.current = currentProjectKey;
    collapsedWhileFiltered.current.clear();
    loadFailed.current.clear();
    dirtyDirsRef.current.clear();
    overflowPendingRef.current = false;
    window.clearTimeout(fsTimerRef.current);
    fsTimerRef.current = 0;
    setLoading({});
    setEntries(cached ?? {});
    setSelected(null);
    setSelectedPaths([]);
    selectionAnchorRef.current = null;
    setPendingDelete(null);
    setMenu(null);
    setCutPaths([]);
    setBatch(null);
    setDraft(null);
    setFlatFiles(null);
    setIndexedHidden([]);
    setFlatReady(false);
    setFlatTruncated(false);
    setFlatError(null);
    setSearchOpen(false);
    setSearchQuery("");
    setSearchOptions({});
    const nextExpanded = readState<Record<string, boolean>>(stateKey, {});
    setExpanded(nextExpanded);
    if (visibleRef.current) {
      if (cached) {
        const dirs = new Set<string>([""]);
        for (const [dir, open] of Object.entries(nextExpanded)) {
          if (open) dirs.add(dir);
        }
        for (const dir of dirs) void load(dir);
      } else {
        void load("");
      }
    } else {
      overflowPendingRef.current = true;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentProjectKey]);

  useEffect(() => {
    if (!visible) {
      for (const [dir, open] of Object.entries(expanded)) {
        if (open && !entries[dir] && !loading[dir]) dirtyDirsRef.current.add(dir);
      }
      return;
    }
    for (const [dir, open] of Object.entries(expanded)) {
      if (open && !entries[dir] && !loading[dir]) void load(dir);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, visible]);

  useEffect(() => {
    const flushFs = () => {
      fsTimerRef.current = 0;
      if (!visibleRef.current) return;
      if (overflowPendingRef.current) {
        overflowPendingRef.current = false;
        dirtyDirsRef.current.clear();
        reloadOpen();
        return;
      }
      if (dirtyDirsRef.current.size === 0) return;
      const dirs = [...dirtyDirsRef.current];
      dirtyDirsRef.current.clear();
      for (const dir of dirs) void load(dir);
    };
    if (hostFiles) {
      const stopWatching = hostFiles.watch(() => {
        overflowPendingRef.current = true;
        window.clearTimeout(fsTimerRef.current);
        fsTimerRef.current = window.setTimeout(flushFs, 300);
      });
      return () => {
        window.clearTimeout(fsTimerRef.current);
        fsTimerRef.current = 0;
        stopWatching();
      };
    }
    const stop = listen<FsChanged>("fs-changed", (event) => {
      if (roots) {
        const matched = roots.find((item) => sameProject(event.payload.project, item.path));
        if (!matched) return;
        if (event.payload.overflow) {
          overflowPendingRef.current = true;
        } else {
          for (const path of event.payload.paths) {
            const sub = dirName(path);
            const dir = sub ? `${matched.id}/${sub}` : matched.id;
            if (expandedRef.current[dir]) dirtyDirsRef.current.add(dir);
          }
        }
      } else {
        if (!sameProject(event.payload.project, project)) return;
        if (event.payload.overflow) {
          overflowPendingRef.current = true;
        } else {
          for (const path of event.payload.paths) {
            const dir = dirName(path);
            if (dir === "" || expandedRef.current[dir]) dirtyDirsRef.current.add(dir);
          }
        }
      }
      if (!overflowPendingRef.current && dirtyDirsRef.current.size === 0) return;
      window.clearTimeout(fsTimerRef.current);
      fsTimerRef.current = window.setTimeout(flushFs, 300);
    });
    return () => {
      window.clearTimeout(fsTimerRef.current);
      fsTimerRef.current = 0;
      void stop.then((unlisten) => unlisten());
    };
  }, [project, roots, load, reloadOpen, hostFiles]);

  const hostOnline = host?.online;
  useEffect(() => {
    if (!hostOnline) return;
    if (visibleRef.current) reloadOpen();
    else overflowPendingRef.current = true;
  }, [hostOnline, reloadOpen]);

  useEffect(() => {
    if (!visible) return;
    if (overflowPendingRef.current) {
      overflowPendingRef.current = false;
      dirtyDirsRef.current.clear();
      reloadOpen();
      return;
    }
    if (dirtyDirsRef.current.size > 0) {
      const dirs = [...dirtyDirsRef.current];
      dirtyDirsRef.current.clear();
      for (const dir of dirs) void load(dir);
    }
  }, [visible, load, reloadOpen]);

  const setOpen = (dir: string, open: boolean) => {
    if (open) collapsedWhileFiltered.current.delete(dir);
    else if (changedOnly) collapsedWhileFiltered.current.add(dir);
    setExpanded((current) => {
      const next = { ...current };
      if (open) next[dir] = true;
      else delete next[dir];
      writeState(stateKey, next);
      return next;
    });
  };

  const pendingAutoRevealRef = useRef<string | null>(null);

  const diffStamp = workspace.diff ? workspace.diff.files.map((file) => `${file.path}\0${file.status}`).join("\n") + (workspace.diff.truncated ? "\n*" : "") : "";
  const hostChanges = host?.changes;
  const gitMarks = useMemo(() => {
    const marks = new Map<string, string>();
    const folders = new Map<string, string>();
    if (hostChanges) {
      for (const { path, status } of hostChanges) {
        if (isHidden?.(path)) continue;
        marks.set(path, status);
        for (const parent of parentFolders(path)) {
          if (!folders.has(parent) || status === "unmerged") folders.set(parent, status);
        }
      }
      return { marks, folders };
    }
    const repo = workspace.activePath;
    if (!repo) return { marks, folders };
    for (const file of workspace.diff?.files ?? []) {
      const full = joinPath(repo, file.path);
      let relative: string | null = null;
      if (roots) {
        for (const item of roots) {
          const inner = relativeTo(item.path, full);
          if (inner !== null) {
            relative = inner ? `${item.id}/${inner}` : item.id;
            break;
          }
        }
      } else {
        relative = relativeTo(project, full);
      }
      if (relative === null || isHidden?.(relative)) continue;
      marks.set(relative, file.status);
      for (const parent of parentFolders(relative)) {
        if (!folders.has(parent) || file.status === "unmerged") folders.set(parent, file.status);
      }
    }
    return { marks, folders };
  }, [workspace.activePath, project, roots, diffStamp, isHidden, hostChanges]);
  const filterMarks = useMemo(() => {
    if (!agentOnly) return gitMarks;
    if (!isAgentProject) return { marks: new Map<string, string>(), folders: new Map<string, string>() };
    const matchedRoot = roots && agentProject ? roots.find((item) => sameProject(agentProject, item.path)) : null;
    const prefix = matchedRoot ? `${matchedRoot.id}/` : "";
    const marks = new Map<string, string>();
    const folders = new Map<string, string>();
    for (const file of Object.keys(agentChanged)) {
      const path = prefix + file;
      if (isHidden?.(path)) continue;
      marks.set(path, "agent");
      for (const parent of parentFolders(path)) folders.set(parent, "agent");
    }
    return { marks, folders };
  }, [agentOnly, agentChanged, gitMarks, isAgentProject, roots, agentProject, isHidden]);
  changedFoldersRef.current = filterMarks.folders;

  const deferredSearchQuery = useDeferredValue(searchQuery);
  const searchNeedle = searchOpen ? deferredSearchQuery.trim() : "";
  const searching = searchOpen && (!!searchNeedle || !!searchOptions.kind);
  const filteredList = searching && Object.values(searchOptions).some(Boolean);
  const searchItems = useMemo(() => {
    if (!searchOpen) return [] as ExplorerSearchItem[];
    const items = new Map<string, ExplorerSearchItem>();
    const add = (path: string, kind: ExplorerSearchItem["kind"]) => {
      if (!path) return;
      items.set(path, { path, name: fileName(path), kind });
    };
    if (changedOnly) {
      for (const path of filterMarks.marks.keys()) add(path, "file");
      for (const path of filterMarks.folders.keys()) add(path, "folder");
      for (const path of filterMarks.marks.keys()) {
        for (const parent of parentFolders(path)) add(parent, "folder");
      }
    } else {
      for (const path of flatFiles ?? []) {
        add(path, "file");
        for (const parent of parentFolders(path)) add(parent, "folder");
      }
      for (const list of Object.values(visibleEntries)) {
        for (const entry of list) add(entry.relativePath, entry.kind === "folder" ? "folder" : "file");
      }
    }
    return [...items.values()];
  }, [searchOpen, changedOnly, filterMarks, flatFiles, visibleEntries]);
  const rows = useMemo(() => {
    if (searching) return explorerSearchRows(searchItems, searchNeedle, flat, searchOptions);
    if (flat && changedOnly) return flatChangedRows(filterMarks.marks);
    if (flat) return flatFileRows(flatFiles ?? []);
    return treeRows(visibleEntries, expanded, changedOnly, filterMarks.marks, filterMarks.folders, collapsedWhileFiltered.current);
  }, [searching, searchItems, searchNeedle, searchOptions, flat, changedOnly, visibleEntries, expanded, flatFiles, filterMarks]);

  useEffect(() => {
    if (!changedOnly) {
      collapsedWhileFiltered.current.clear();
      return;
    }
    for (const folder of filterMarks.folders.keys()) {
      if (collapsedWhileFiltered.current.has(folder) || entries[folder] || loading[folder] || loadFailed.current.has(folder)) continue;
      void load(folder);
    }
  }, [changedOnly, diffStamp, entries, loading, filterMarks, load]);

  useEffect(() => {
    if (changedOnly || (!flat && !searchOpen)) return;
    let cancel = false;
    let timer = 0;
    const targetRoots = roots ?? [{ id: "", name: projectName, path: project, paths: [], localPath: true, pinned: false, lastOpenedAt: 0 }];
    const pull = () => {
      void Promise.all(
        targetRoots.map(async (item) => {
          const index = await (hostFiles ? hostFiles.index() : explorerIndex(item.path));
          if (!index) return { ready: false, truncated: false, files: [], hidden: [] };
          const prefix = roots ? `${item.id}/` : "";
          return {
            ready: true,
            truncated: index.truncated,
            files: index.files.map(file => prefix + file),
            hidden: index.hidden.map(path => prefix + path),
          };
        }),
      )
        .then((results) => {
          if (cancel) return;
          const allReady = results.length > 0 && results.every((result) => result.ready);
          if (!allReady) {
            setFlatReady(false);
            setFlatTruncated(false);
            return;
          }
          const files = results.flatMap((result) => result.files);
          setIndexedHidden(results.flatMap(result => result.hidden));
          setFlatFiles((current) => (current && current.length === files.length && current.every((file, index) => file === files[index]) ? current : files));
          setFlatReady(true);
          setFlatTruncated(results.some((result) => result.truncated));
          setFlatError(null);
        })
        .catch((caught) => {
          const message = messageOf(caught);
          if (!cancel) setFlatError(missingFolderError(message) ? null : message);
        });
    };
    pull();
    if (hostFiles) {
      const stop = hostFiles.watch(() => {
        window.clearTimeout(timer);
        timer = window.setTimeout(pull, 1000);
      });
      return () => {
        cancel = true;
        window.clearTimeout(timer);
        stop();
      };
    }
    const matchesRoot = (target: string) => targetRoots.some((item) => sameProject(target, item.path));
    const stops = [
      listen<IndexStatus>("index-ready", (event) => {
        if (matchesRoot(event.payload.project)) pull();
      }),
      listen<FsChanged>("fs-changed", (event) => {
        if (!matchesRoot(event.payload.project)) return;
        window.clearTimeout(timer);
        timer = window.setTimeout(pull, 200);
      }),
    ];
    return () => {
      cancel = true;
      window.clearTimeout(timer);
      void Promise.all(stops).then((unlistens) => {
        for (const unlisten of unlistens) unlisten();
      });
    };
  }, [flat, changedOnly, project, roots, projectName, searchOpen, hostFiles]);

  useEffect(() => {
    if (!searchOpen) return;
    searchInputRef.current?.focus();
  }, [searchOpen]);

  useEffect(() => {
    setWindowRange({ start: 0, end: 40 });
    treeRef.current?.scrollTo({ top: 0 });
  }, [flat, changedOnly, project, searchNeedle, searchOptions, searching]);

  const expandToPath = (path: string, expand: boolean) => {
    const parents = parentFolders(path);
    if (expand && path) parents.push(path);
    setExpanded((current) => {
      const next = { ...current };
      for (const parent of parents) {
        next[parent] = true;
        collapsedWhileFiltered.current.delete(parent);
      }
      writeState(stateKey, next);
      return next;
    });
  };

  useEffect(() => {
    if (!reveal) return;
    const path = reveal.path;
    setSearchOpen(false);
    setSearchQuery("");
    if (path) {
      let nextChanged = changedOnly;
      let nextFlat = flat;
      if (nextChanged && !filterMarks.marks.has(path) && !filterMarks.folders.has(path)) nextChanged = false;
      if (nextFlat && !(nextChanged ? filterMarks.marks.has(path) : (flatFiles?.includes(path) ?? false))) nextFlat = false;
      if (nextChanged !== changedOnly || nextFlat !== flat) setExplorerView({ changedOnly: nextChanged && !agentOnly, agentOnly: nextChanged && agentOnly, flat: nextFlat });
    }
    expandToPath(path, !!reveal.expand);
    setSelected(path || null);
    setSelectedPaths(path ? [path] : []);
    selectionAnchorRef.current = path || null;
    scrolledReveal.current = "";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal?.nonce]);

  const virtual = (flat || searching) && rows.length > FLAT_VIRTUAL_THRESHOLD;
  const windowStart = virtual ? Math.min(windowRange.start, rows.length) : 0;
  const windowEnd = virtual ? Math.min(Math.max(windowRange.end, windowStart), rows.length) : rows.length;
  const shownRows = useMemo(() => virtual ? rows.slice(windowStart, windowEnd) : rows, [rows, virtual, windowStart, windowEnd]);
  const ignoreMarks = useExplorerIgnore(currentProjectKey, shownRows, resolveLocation, visible && !host);
  useEffect(() => {
    if (!virtual) return;
    const node = treeRef.current;
    if (!node) return;
    const update = () => {
      const height = rowHeight ?? explorerRowHeight();
      const start = Math.max(0, Math.floor(node.scrollTop / height) - 8);
      const end = Math.min(rows.length, Math.ceil((node.scrollTop + node.clientHeight) / height) + 8);
      setWindowRange((current) => (current.start === start && current.end === end ? current : { start, end }));
    };
    update();
    node.addEventListener("scroll", update, { passive: true });
    const stopResize = observeResize(node, update);
    return () => {
      node.removeEventListener("scroll", update);
      stopResize();
    };
  }, [virtual, rows.length, rowHeight]);

  useEffect(() => {
    if (!reveal?.path) return;
    const path = reveal.path;
    const token = `${reveal.nonce}:${path}`;
    if (scrolledReveal.current === token) return;
    const index = rows.findIndex((row) => row.entry.relativePath === path);
    if (index < 0) return;
    const node = treeRef.current;
    if (!node) return;
    const height = rowHeight ?? explorerRowHeight();
    const top = index * height;
    const bottom = top + height;
    if (top < node.scrollTop || bottom > node.scrollTop + node.clientHeight) node.scrollTop = Math.max(0, top - height * 2);
    const timer = window.setTimeout(() => {
      node.querySelector<HTMLElement>(`#${domId("explorer-row", path)}`)?.scrollIntoView({ block: "nearest" });
      scrolledReveal.current = token;
    }, 80);
    return () => window.clearTimeout(timer);
  }, [reveal?.nonce, reveal?.path, rows, rowHeight]);

  const startDraft = (mode: Draft["mode"], base: string | null, folder: boolean) => {
    setMenu(null);
    if (readOnly) return;
    if (mode === "rename" && base) {
      if (roots && !base.includes("/")) return;
      setDraft({ mode, parent: dirName(base), target: base, value: fileName(base) });
      return;
    }
    const parent = base === null ? (roots?.[0]?.id ?? "") : folder ? base : dirName(base);
    if (parent) setOpen(parent, true);
    setDraft({ mode, parent, target: null, value: "" });
  };

  const startDraftRef = useRef(startDraft);
  startDraftRef.current = startDraft;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  useEffect(() => {
    const onNew = (event: Event) => {
      if (!visibleRef.current) return;
      if (onClose && !panelRef.current?.contains(document.activeElement)) return;
      const folder = (event as CustomEvent<{ folder?: boolean } | null>).detail?.folder === true;
      const base = selectedRef.current;
      const baseIsFolder = base !== null && Object.values(entries).some((list) => list.some((entry) => entry.relativePath === base && entry.kind === "folder"));
      startDraftRef.current(folder ? "folder" : "file", base, baseIsFolder);
    };
    window.addEventListener(NEW_FILE_EVENT, onNew);
    return () => window.removeEventListener(NEW_FILE_EVENT, onNew);
  }, [entries, onClose]);

  const moveOnHost = async (target: ExplorerHost, from: string, to: string, replace: boolean) => {
    if (replace) target.checkClosed(to);
    await target.files.move(from, to, replace);
    target.moved(from, to);
  };

  const relocate = async (from: string, to: string, replace = false) => {
    if (moving) return;
    const fromLoc = resolveLocation(from);
    const toLoc = resolveLocation(to);
    if (!fromLoc.rootProject || !fromLoc.relativePath) return;
    if (roots && fromLoc.rootId !== toLoc.rootId) return;
    setMoving(true);
    try {
      if (chatFiles) {
        await chatFiles.move([{ from, to }], () => renameProjectPath(project, from, to, [], replace));
      } else if (host) {
        await moveOnHost(host, from, to, replace);
      } else {
        await moveExplorerPath(fromLoc.rootProject, fromLoc.relativePath, toLoc.relativePath, replace);
      }
      if (prevProjectKeyRef.current !== currentProjectKey) return;
      const destination = dirName(to);
      await load(dirName(from));
      if (destination !== dirName(from)) {
        await load(destination);
        setOpen(destination, true);
      }
      if (prevProjectKeyRef.current !== currentProjectKey) return;
      setSelected(to);
      setSelectedPaths([to]);
      selectionAnchorRef.current = to;
    } finally {
      setMoving(false);
    }
  };

  const commitDraft = async () => {
    const current = draft;
    if (!current) return;
    const name = current.value.trim();
    setDraft(null);
    if (!name || name.includes("..")) return;
    const path = current.parent ? `${current.parent}/${name.replaceAll("\\", "/")}` : name.replaceAll("\\", "/");
    const loc = resolveLocation(path);
    if (!loc.rootProject || !loc.relativePath) return;
    try {
      if (current.mode === "file") {
        await (host ? host.files.createFile(path) : createFile(loc.rootProject, loc.relativePath));
        await load(current.parent);
        if (roots) useEditor.getState().openFile(joinPath(loc.rootProject, loc.relativePath));
        else if (onOpenFile) onOpenFile(path);
        else useEditor.getState().openFile(path);
      } else if (current.mode === "folder") {
        await (host ? host.files.createFolder(path) : createFolder(loc.rootProject, loc.relativePath));
        await load(current.parent);
        setOpen(path, true);
      } else if (current.target && current.target !== path) {
        await relocate(current.target, path);
        return;
      }
      selectSingle(path);
    } catch (caught) {
      workspace.reportError(messageOf(caught));
    }
  };

  const targets = () => explorerTargets(rows, selectedPaths, Boolean(roots));

  const requestDelete = () => {
    if (readOnly) return;
    const items = targets();
    if (items.length) setPendingDelete(items);
  };

  const deleteItem = async (target: { path: string }) => {
    const loc = resolveLocation(target.path);
    if (!loc.rootProject || !loc.relativePath) return;
    if (host) {
      await host.files.remove(target.path);
      host.removed(target.path);
      return;
    }
    const apply = () => deleteProjectPath(loc.rootProject, loc.relativePath);
    if (chatFiles) return chatFiles.remove(loc.relativePath, apply);

    const workspace = useEditor.getState().project;
    await apply();
    if (!workspace || prevProjectKeyRef.current !== currentProjectKey) return;
    const state = useEditor.getState();
    if (state.project !== workspace) return;
    const remaining = removedPaths(joinPath(loc.rootProject, loc.relativePath));
    const matches = (path: string) => remaining(filePath(workspace, path)) === null;
    const tabIds = Object.values(state.tabs)
      .filter(tab => (tab.kind === "file" && matches(tab.path)) ||
        (tab.kind === "diff" && matches(joinPath(tab.repo, tab.path))))
      .map(tab => tab.id);
    if (tabIds.length) state.closeTabs(tabIds);
    for (const path of Object.keys(state.docs)) {
      if (matches(path)) disposeDocument(workspace, path);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setPendingDelete(null);
    const parents = new Set<string>();
    const errors: string[] = [];
    setSelected(null);
    setSelectedPaths([]);
    selectionAnchorRef.current = null;
    setCutPaths([]);
    for (const item of pendingDelete) {
      if (prevProjectKeyRef.current !== currentProjectKey) return;
      try {
        await deleteItem(item);
        parents.add(dirName(item.path));
      } catch (error) {
        errors.push(item.path + ": " + messageOf(error));
      }
    }
    if (prevProjectKeyRef.current !== currentProjectKey) return;
    await Promise.all([...parents].map(parent => load(parent)));
    if (errors.length) workspace.reportError(errors.join("\n"));
  };

  const transferCurrent = () => transferActive.current && prevProjectKeyRef.current === currentProjectKey;
  const destinationFor = (root: string, folder: string, name: string) => {
    const path = (item: string) => folder ? folder + "/" + item : item;
    return explorerDestination(name, (item) => host ? host.files.stat(path(item)) : statPath(root, path(item)), async (isFolder) => {
      if (!transferCurrent()) return "skip";
      if (pendingChoice.current) throw new Error("Finish the current file transfer first.");
      return new Promise<Choice>((resolve) => {
        pendingChoice.current = resolve;
        setConflict({ path: path(name), folder: isFolder });
      });
    });
  };

  const movePaths = async (paths: string[], folder: string, cut = false) => {
    if (moving || copying || pendingChoice.current || !paths.length || readOnly) return;
    const destination = resolveLocation(folder);
    if (!destination.rootProject || paths.some(path => resolveLocation(path).rootId !== destination.rootId)) {
      workspace.reportError("Move items within their original project.");
      return;
    }
    if (paths.some(path => folder === path || folder.startsWith(path + "/"))) {
      if (cut) workspace.reportError("Cannot move a folder into itself.");
      return;
    }
    if (cut) setCutPaths([]);
    const moved: string[] = [];
    const refresh = new Set<string>();
    setMoving(true);
    try {
      for (const path of paths) {
        if (!transferCurrent()) break;
        if (dirName(path) === folder) continue;
        const from = resolveLocation(path);
        if (!from.relativePath) continue;
        const dest = await destinationFor(destination.rootProject, destination.relativePath, fileName(path));
        if (!dest || !transferCurrent()) continue;
        const to = folder ? folder + "/" + dest.name : dest.name;
        refresh.add(dirName(path));
        refresh.add(folder);
        if (chatFiles) await chatFiles.move([{ from: path, to }], () => renameProjectPath(project, path, to, [], dest.replace));
        else if (host) await moveOnHost(host, path, to, dest.replace);
        else await moveExplorerPath(destination.rootProject, from.relativePath, resolveLocation(to).relativePath, dest.replace);
        moved.push(to);
      }
    } catch (caught) {
      workspace.reportError(messageOf(caught));
    } finally {
      if (prevProjectKeyRef.current === currentProjectKey) await Promise.all([...refresh].map(load));
      if (transferCurrent() && moved.length) {
        setOpen(folder, true);
        setSelected(moved[0]);
        setSelectedPaths(moved);
        selectionAnchorRef.current = moved[0];
      }
      setMoving(false);
    }
  };
  movePathsRef.current = movePaths;

  const selectSingle = (path: string) => {
    setSelected(path);
    setSelectedPaths([path]);
    selectionAnchorRef.current = path;
  };

  const uploadTo = async (target: ExplorerHost, folder: string, sources: string[]) => {
    if (readOnly) {
      workspace.reportError(target.reason ?? "This device can only read these files.");
      return;
    }
    if (copying || moving || hostBusy || pendingChoice.current || !sources.length) return;
    // Answer name conflicts before anything is sent.
    setCopying(true);
    setDropTarget(null);
    const items: { source: string; name: string; replace: boolean }[] = [];
    try {
      for (const source of sources) {
        const dest = await destinationFor("", folder, fileName(source));
        if (!transferCurrent()) return;
        if (!dest) continue;
        if (dest.replace) target.checkClosed(folder ? folder + "/" + dest.name : dest.name);
        items.push({ source, ...dest });
      }
    } catch (error) {
      workspace.reportError(messageOf(error));
      return;
    } finally {
      setCopying(false);
    }
    if (!items.length) return;
    try {
      const sent = await target.files.upload(folder, items);
      if (prevProjectKeyRef.current !== currentProjectKey) return;
      if (folder) setOpen(folder, true);
      await load(folder);
      if (sent) selectSingle(folder ? folder + "/" + items[0].name : items[0].name);
    } catch (error) {
      workspace.reportError(messageOf(error));
    }
  };

  const chooseUpload = async (folder: string, directory: boolean) => {
    if (!host) return;
    const chosen = await chooseFiles({ multiple: true, directory, title: "Upload to " + host.computer });
    if (chosen && prevProjectKeyRef.current === currentProjectKey) await uploadTo(host, folder, [chosen].flat());
  };

  const download = async () => {
    const items = targets();
    if (!host || !items.length || hostBusy) return;
    const destination = await chooseFiles({ directory: true, title: "Download to" });
    if (!destination) return;
    try { await host.files.download(items, destination); }
    catch (error) { workspace.reportError(messageOf(error)); }
  };

  const importExternal = async (folder: string, sources: string[], paste = false) => {
    const now = Date.now();
    if (host) {
      // The webview and the page can both report the same drop.
      if (!paste && now - acceptedDrop.current < 400) return;
      if (!paste) acceptedDrop.current = now;
      await uploadTo(host, folder, [...new Set(sources.map(item => item.trim()).filter(Boolean))]);
      return;
    }
    if (copying || moving || pendingChoice.current || (!paste && now - acceptedDrop.current < 400)) return;
    const targetFolder = folder || (roots?.[0]?.id ?? "");
    const loc = resolveLocation(targetFolder);
    if (!loc.rootProject) return;
    const paths = [...new Set(sources.map((item) => item.trim()).filter(Boolean))];
    if (paths.length === 0) return;
    if (!paste) acceptedDrop.current = now;
    setCopying(true);
    setDropTarget(null);
    try {
      const errors: string[] = [];
      let first: string | undefined;
      for (const source of paths) {
        if (!transferCurrent()) return;
        try {
          const name = fileName(source);
          const dest = await destinationFor(loc.rootProject, loc.relativePath, name);
          if (!dest || !transferCurrent()) continue;
          if (dest.replace) chatFiles?.checkClosed(targetFolder ? targetFolder + "/" + dest.name : dest.name);
          const [created] = await importPaths(loc.rootProject, loc.relativePath, [source],
            dest.name === name ? undefined : dest.name, dest.replace);
          first ??= created;
        } catch (error) {
          errors.push(messageOf(error));
        }
      }
      if (prevProjectKeyRef.current !== currentProjectKey) return;
      if (first) selectSingle(loc.rootId ? `${loc.rootId}/${first}` : first);
      if (errors.length) workspace.reportError(errors.join("\n"));
    } finally {
      setCopying(false);
      if (prevProjectKeyRef.current === currentProjectKey) {
        if (targetFolder) setOpen(targetFolder, true);
        await load(targetFolder);
      }
    }
  };
  const importExternalRef = useRef(importExternal);
  importExternalRef.current = importExternal;

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let cancel = false;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "leave") {
          setDropTarget(null);
          return;
        }
        const folder = folderAtPoint(panelRef.current, payload.position);
        if (payload.type === "drop") {
          setDropTarget(null);
          if (folder === null) return;
          importExternalRef.current(folder, payload.paths);
          return;
        }
        setDropTarget(folder);
      })
      .then((stop) => {
        if (cancel) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      cancel = true;
      unlisten?.();
    };
  }, []);

  const open = (entry: DirEntry, preview: boolean) => {
    selectSingle(entry.relativePath);
    if (entry.kind === "folder") {
      if (filteredList) {
        setSearchOpen(false);
        if (flat) {
          if (chatFiles) setChatFlat(false);
          else setExplorerView({ flat: false });
        }
        pendingAutoRevealRef.current = entry.relativePath;
        expandToPath(entry.relativePath, true);
        return;
      }
      setOpen(entry.relativePath, !expanded[entry.relativePath]);
      return;
    }
    if (roots) {
      const loc = resolveLocation(entry.relativePath);
      if (loc.rootProject && loc.relativePath) {
        useEditor.getState().openFile(joinPath(loc.rootProject, loc.relativePath), { preview });
      }
      return;
    }
    if (onOpenFile) onOpenFile(entry.relativePath, { preview });
    else useEditor.getState().openFile(entry.relativePath, { preview });
  };

  const selectRow = (event: React.MouseEvent | KeyboardEvent<HTMLDivElement>, entry: DirEntry) => {
    const path = entry.relativePath;
    if (event.ctrlKey || event.metaKey) {
      setSelectedPaths((current) => current.includes(path) ? current.filter((item) => item !== path) : [...current, path]);
      setSelected(path);
      selectionAnchorRef.current = path;
      return;
    }
    if (event.shiftKey) {
      const anchor = selectionAnchorRef.current ?? selected ?? path;
      const anchorIndex = rows.findIndex((row) => row.entry.relativePath === anchor);
      const targetIndex = rows.findIndex((row) => row.entry.relativePath === path);
      if (anchorIndex >= 0 && targetIndex >= 0) {
        const range = rows.slice(Math.min(anchorIndex, targetIndex), Math.max(anchorIndex, targetIndex) + 1).map((row) => row.entry.relativePath);
        selectionAnchorRef.current = anchor;
        setSelectedPaths(range);
        setSelected(path);
        return;
      }
    }
    selectSingle(path);
  };

  const scrollToRow = (path: string) => {
    const index = rows.findIndex((row) => row.entry.relativePath === path);
    const node = treeRef.current;
    if (!node || index < 0) return;
    const height = rowHeight ?? explorerRowHeight();
    const top = index * height;
    const bottom = top + height;
    if (top < node.scrollTop) node.scrollTop = top;
    else if (bottom > node.scrollTop + node.clientHeight) node.scrollTop = bottom - node.clientHeight;
    window.requestAnimationFrame(() => {
      node.querySelector<HTMLElement>(`#${domId("explorer-row", path)}`)?.scrollIntoView({ block: "nearest" });
    });
  };

  const activeFilePath = useMemo(() => {
    if (chatFiles) return chatFiles.active ?? null;
    if (host) return host.active ?? null;
    if (!activePath) return null;
    if (roots) {
      for (const item of roots) {
        const inner = isAbsolutePath(activePath)
          ? relativeTo(item.path, activePath)
          : editorProject && sameProject(editorProject, item.path)
            ? activePath
            : null;
        if (inner) return `${item.id}/${inner}`;
      }
      return null;
    }
    return isAbsolutePath(activePath)
      ? relativeTo(project, activePath)
      : editorProject && sameProject(editorProject, project)
        ? activePath
        : null;
  }, [activePath, editorProject, project, roots, chatFiles, host?.active]);
  const activeRowPath = activeFilePath && !isHidden?.(activeFilePath) ? activeFilePath : null;

  useEffect(() => {
    if (!autoReveal || !visible || !activeRowPath) return;
    const frame = requestAnimationFrame(() => {
      selectSingle(activeRowPath);
      const missingParents = parentFolders(activeRowPath).filter((parent) => !expandedRef.current[parent]);
      if (missingParents.length > 0) {
        setExpanded((current) => {
          const next = { ...current };
          let changed = false;
          for (const parent of missingParents) {
            if (!next[parent]) {
              next[parent] = true;
              collapsedWhileFiltered.current.delete(parent);
              changed = true;
            }
          }
          if (!changed) return current;
          writeState(stateKey, next);
          return next;
        });
      }
      pendingAutoRevealRef.current = activeRowPath;
      scrollToRow(activeRowPath);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (pendingAutoRevealRef.current === activeRowPath) pendingAutoRevealRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoReveal, visible, activeRowPath, stateKey]);

  useEffect(() => {
    const target = pendingAutoRevealRef.current;
    if (!visible || !target) return;
    if (!rows.some((row) => row.entry.relativePath === target)) return;
    pendingAutoRevealRef.current = null;
    scrollToRow(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, visible]);

  const absolutePath = (path: string) => {
    const loc = resolveLocation(path);
    return joinPath(loc.rootProject, loc.relativePath);
  };

  const copySelection = async (cut: boolean) => {
    const paths = cut ? targets().map(item => item.path) : selectedPaths;
    setCutPaths([]);
    if (!paths.length) return;
    if (host) {
      if (!cut) workspace.reportError("Use Download to copy files from " + host.computer + " to this computer.");
      else if (!readOnly) setCutPaths(paths);
      return;
    }
    try {
      await copyFilePaths(paths.map(absolutePath));
      if (cut && prevProjectKeyRef.current === currentProjectKey) setCutPaths(paths);
    } catch (error) {
      workspace.reportError(messageOf(error));
    }
  };

  const paste = async (folder: string) => {
    if (copying || moving) return;
    if (host && cutPaths.length) return movePaths(cutPaths, folder, true);
    try {
      const paths = await clipboardFilePaths();
      if (prevProjectKeyRef.current !== currentProjectKey) return;
      if (!cutPaths.length || paths.length !== cutPaths.length ||
          !cutPaths.every((path, i) => sameProject(absolutePath(path), paths[i]))) {
        setCutPaths([]);
        await importExternal(folder, paths, true);
        return;
      }
      await movePaths(cutPaths, folder, true);
    } catch (error) {
      workspace.reportError(messageOf(error));
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (draft) return;
    if (chatFiles?.isDeleteShortcut?.(event.nativeEvent)) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) {
        const files = targets().filter(item => !item.folder);
        if (files.length) setPendingDelete(files);
      }
      return;
    }
    const index = rows.findIndex((row) => row.entry.relativePath === selected);
    const row = index >= 0 ? rows[index] : null;
    const key = event.key.toLowerCase();
    if (key === "escape" && cutPaths.length) {
      setCutPaths([]);
      event.stopPropagation();
    } else if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && ["c", "x", "v"].includes(key)) {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (key === "v") {
        void paste(row?.entry.kind === "folder" ? row.entry.relativePath : dirName(row?.entry.relativePath ?? ""));
      } else {
        void copySelection(key === "x");
      }
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = rows[Math.min(rows.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)))];
      if (next) {
        if (event.shiftKey) selectRow(event, next.entry);
        else selectSingle(next.entry.relativePath);
        scrollToRow(next.entry.relativePath);
      }
    } else if (event.key === "ArrowRight" && row?.entry.kind === "folder") {
      event.preventDefault();
      if (filteredList) open(row.entry, false);
      else setOpen(row.entry.relativePath, true);
    } else if (event.key === "ArrowLeft" && row) {
      event.preventDefault();
      if (row.entry.kind === "folder" && expanded[row.entry.relativePath]) setOpen(row.entry.relativePath, false);
      else if (!flat && !filteredList && dirName(row.entry.relativePath)) selectSingle(dirName(row.entry.relativePath));
    } else if (event.key === "Enter" && row) {
      event.preventDefault();
      open(row.entry, false);
    } else if (event.key === "F2" && row) {
      event.preventDefault();
      startDraft("rename", row.entry.relativePath, row.entry.kind === "folder");
    } else if (event.key === "Delete") {
      event.preventDefault();
      if (!event.repeat) requestDelete();
    }
  };

  const shownDrop = pathHover?.hoverPanelId === panelId ? pathHover.explorerFolder : dropTarget;
  const draggedRelative = pathHover?.sourcePanelId === panelId ? pathHover.relativePath : null;

  const draftRow = (parent: string, depth: number) =>
    draft && draft.mode !== "rename" && (flat ? parent === "" : draft.parent === parent) ? (
      <div id={sid("explorer-draft-row")} className="flex items-center gap-1" style={explorerRowStyle(depth)}>
        {flat ? null : <span id={sid("explorer-draft-spacer")} style={{ width: iconSize }} className="shrink-0" />}
        <FileIcon id={sid("explorer-draft-icon")} size={iconSize} path={draft.value || "new"} folder={draft.mode === "folder"} />
        <DraftInput id={sid("explorer-draft-input")} draft={draft} onChange={(value) => setDraft({ ...draft, value })} onCommit={() => void commitDraft()} onCancel={() => setDraft(null)} />
      </div>
    ) : null;

  const renderNode = (entry: DirEntry, depth: number, showPath: boolean, nested = true) => {
    const path = entry.relativePath;
    const folder = entry.kind === "folder";
    const currentFile = !folder && path === activeRowPath;
    const rowSelected = selectedPaths.includes(path);
    const isRootFolder = Boolean(roots && !path.includes("/"));
    const isOpen = folder && !showPath && (nested ? folderOpen(path, expanded, changedOnly, filterMarks.folders, collapsedWhileFiltered.current) : true);
    const status = folder ? gitMarks.folders.get(path) : gitMarks.marks.get(path);
    const mark = status ? statusMark(status) : null;
    const agentTouched = isAgentProject && !folder && agentChanged[resolveLocation(path).relativePath] !== undefined;
    const renaming = draft?.mode === "rename" && draft.target === path;
    const directory = dirName(path);
    const displayDirectory = roots && directory ? (() => {
      const slash = directory.indexOf("/");
      const rid = slash < 0 ? directory : directory.slice(0, slash);
      const rootEntry = rootMap.get(rid);
      const rootName = rootEntry ? (rootEntry.name || fileName(rootEntry.path)) : "";
      if (!rootName) return directory;
      return slash < 0 ? rootName : `${rootName}/${directory.slice(slash + 1)}`;
    })() : directory;
    const nodeLoc = resolveLocation(path);
    const hidden = hiddenPaths.has(path);
    const nameColor = hidden ? "text-zinc-400" : mark?.className;
    const ignored = ignoreMarks?.get(path);
    return (
      <div id={domId("explorer-node", path)} key={path} role="none">
        <div
          id={domId("explorer-row", path)}
          data-explorer-drop={path}
          data-explorer-folder={folder ? "true" : "false"}
          role="treeitem"
          aria-current={currentFile || undefined}
          aria-expanded={folder ? isOpen : undefined}
          aria-selected={rowSelected}
          onPointerDown={(event) => {
            if (renaming) return;
            const paths = explorerDragPaths(rows, selectedPaths, Boolean(roots), path);
            // Unlike a move, a mention keeps explicitly selected children of a selected folder.
            const selection = rowSelected && selectedPaths.length > 1 ? new Set(selectedPaths) : null;
            const agentItems = selection && !host ? rows.flatMap(({ entry }) => {
              if (!selection.has(entry.relativePath)) return [];
              const location = resolveLocation(entry.relativePath);
              const source = location.rootProject || project;
              return [{
                project: source,
                path: roots || onOpenFile ? joinPath(source, location.relativePath) : entry.relativePath,
                folder: entry.kind === "folder",
              }];
            }) : undefined;
            startPathDrag(event, {
              agentItems,
              panelId,
              explorerKey: currentProjectKey,
              project: nodeLoc.rootProject || project,
              path: roots || onOpenFile ? joinPath(nodeLoc.rootProject || project, nodeLoc.relativePath) : path,
              relativePath: nodeLoc.relativePath,
              folder,
              label: agentItems && agentItems.length > 1 ? `${agentItems.length} items` : folder ? `${entry.name}/` : entry.name,
              onMove: (toFolder) => {
                if (!isRootFolder && !readOnly && transferCurrent()) void movePathsRef.current(paths, toFolder);
              },
            });
          }}
          onClick={(event) => {
            treeRef.current?.focus({ preventScroll: true });
            if (event.ctrlKey || event.metaKey || event.shiftKey) {
              selectRow(event, entry);
              return;
            }
            open(entry, true);
          }}
          onDoubleClick={() => {
            if (!folder) {
              treeRef.current?.blur();
              if (roots) {
                if (nodeLoc.rootProject && nodeLoc.relativePath) {
                  useEditor.getState().openFile(joinPath(nodeLoc.rootProject, nodeLoc.relativePath), { preview: false });
                }
              } else if (onOpenFile) {
                onOpenFile(path, { preview: false });
              } else {
                useEditor.getState().openFile(path, { preview: false });
              }
            }
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            treeRef.current?.focus({ preventScroll: true });
            if (selectedPaths.includes(path)) setSelected(path);
            else selectSingle(path);
            setMenu({ path, folder, x: event.clientX, y: event.clientY });
          }}
          className={cn(
            "group flex cursor-pointer items-center gap-1 select-none",
            appearance && "leading-[1.2]",
            rowSelected ? "row-selected text-zinc-100" : "text-zinc-300 hover:bg-zinc-800/60",
            currentFile && "outline -outline-offset-1 outline-sky-400/60",
            (draggedRelative === path || cutPaths.includes(path)) && "opacity-40",
            shownDrop === path && "bg-sky-500/20",
          )}
          style={explorerRowStyle(depth, folder && appearance?.coloredFolders ? folderPathColor(path) : undefined)}
          title={isRootFolder ? nodeLoc.rootProject : fileName(path) === path ? undefined : (roots ? `${rootMap.get(nodeLoc.rootId ?? "")?.name ?? ""}/${nodeLoc.relativePath}` : path)}
        >
          {showPath ? null : (
            <span id={domId("explorer-chevron", path)} style={{ width: iconSize }} className="flex shrink-0 items-center justify-center text-zinc-500">
              {folder ? (
                loading[path] ? (
                  <Loader2 size="0.92em" className="animate-spin" />
                ) : isOpen ? (
                  <ChevronDown size="1em" />
                ) : (
                  <ChevronRight size="1em" />
                )
              ) : null}
            </span>
          )}
          <FileIcon id={domId("explorer-icon", path)} size={iconSize} path={path} folder={folder} open={isOpen} className={folder && appearance?.coloredFolders ? "text-inherit" : undefined} />
          {renaming && draft ? (
            <DraftInput id={sid("explorer-draft-input")} draft={draft} onChange={(value) => setDraft({ ...draft, value })} onCommit={() => void commitDraft()} onCancel={() => setDraft(null)} />
          ) : showPath ? (
            <>
              <span id={domId("explorer-name", path)} className={cn("min-w-0 max-w-[55%] truncate", nameColor)}>
                {entry.name}
              </span>
              {displayDirectory ? (
                <span id={domId("explorer-dir", path)} dir="rtl" className="min-w-0 flex-1 truncate text-left text-[0.9em] text-zinc-500">
                  {`\u202D${displayDirectory}\u202C`}
                </span>
              ) : (
                <span id={domId("explorer-dir", path)} className="min-w-0 flex-1" />
              )}
            </>
          ) : (
            <span id={domId("explorer-name", path)} className={cn("min-w-0 flex-1 truncate", nameColor)}>
              {entry.name}
            </span>
          )}
          {(agentTouched || (!renaming && (ignored || mark))) && (
            <span id={domId("explorer-indicators", path)} className="grid shrink-0 grid-cols-[1.08em_1.08em_0.85em_0.92em] place-items-center gap-x-1">
              {ignored?.agent && !renaming && (
                <span id={domId("explorer-agent-ignored", path)} className="col-start-1 row-start-1 text-violet-400" title="Ignored by the agent (.agentignore)">
                  <BotOff id={domId("explorer-agent-ignored-icon", path)} size="1.08em" role="img" aria-label="Ignored by the agent" />
                </span>
              )}
              {ignored?.suggestion && !renaming && (
                <span id={domId("explorer-suggestion-ignored", path)} className="col-start-2 row-start-1 text-amber-400" title="Inline AI suggestions disabled by ignore rules">
                  <LightbulbOff id={domId("explorer-suggestion-ignored-icon", path)} size="1.08em" role="img" aria-label="Ignored for inline AI suggestions" />
                </span>
              )}
              {agentTouched && (
                <Sparkles id={domId("explorer-agent", path)} size="0.85em" className="col-start-3 row-start-1 text-violet-300" aria-label="Changed by the agent" />
              )}
              {mark && !renaming && (folder ? (
                <span id={domId("explorer-dot", path)} className={cn("col-start-4 row-start-1 size-[0.46em] rounded-full bg-current", mark.className)} />
              ) : (
                <span id={domId("explorer-mark", path)} className={cn("col-start-4 row-start-1 text-[10px] font-semibold", mark.className)} title={mark.label}>
                  {mark.letter}
                </span>
              ))}
            </span>
          )}
          {hidden && !renaming && (
            <EyeOff
              id={domId("explorer-hidden", path)}
              size="1.08em"
              className="shrink-0 text-zinc-400"
              role="img"
              aria-label={folder ? "Hidden folder" : "Hidden file"}
            />
          )}
        </div>
        {nested && isOpen ? (
          <div id={domId("explorer-children", path)} role="group">
            {renderDir(path, depth + 1)}
          </div>
        ) : null}
      </div>
    );
  };

  const renderDir = (dir: string, depth: number): ReactNode => {
    const children = childEntries(dir, visibleEntries[dir], changedOnly, filterMarks.marks, filterMarks.folders);
    return (
      <>
        {draftRow(dir, depth)}
        {children.map((entry) => renderNode(entry, depth, false))}
      </>
    );
  };

  const listNote =
    changedOnly && workspace.diff?.truncated ? (
      <p id={sid("explorer-changed-note")} className="px-3 py-2 text-xs text-zinc-500">
        Showing the first changes only.
      </p>
    ) : !changedOnly && flat && flatTruncated ? (
      <p id={sid("explorer-flat-note")} className="px-3 py-2 text-xs text-zinc-500">
        Showing the first indexed files only.
      </p>
    ) : null;

  const run = (work: () => void) => () => {
    setMenu(null);
    work();
  };

  return (
    <div
      id={sid("explorer-panel")}
      data-text-find=""
      data-explorer-panel={panelId}
      data-explorer-project={currentProjectKey}
      ref={panelRef}
      aria-keyshortcuts="Control+H"
      onKeyDown={(event) => {
        if (!draft && event.currentTarget.contains(event.target as Node)) handleExplorerVisibilityShortcut(event);
      }}
      style={appearance ? {
        "--explorer-row-height": `${appearance.rowHeight}px`,
        "--explorer-text-size": `${appearance.fontSize}px`,
        "--explorer-draft-height": "var(--explorer-row-height)",
        fontFamily: appearance.fontFamily,
      } as CSSProperties : undefined}
      onDragOver={(event) => {
        const internal = isPathDrag(event.dataTransfer.types);
        const external = dragHas(event.dataTransfer.types, "Files");
        if (!internal && !external) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = internal ? "move" : "copy";
        setDropTarget(dropFolder(event.target));
      }}
      onDragLeave={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        setDropTarget(null);
      }}
      onDrop={(event) => {
        const from = isPathDrag(event.dataTransfer.types) ? (readPathDrag(event.dataTransfer)?.path ?? "") : "";
        const paths = externalPaths(event.dataTransfer);
        if (!from && paths.length === 0) return;
        event.preventDefault();
        const folder = dropFolder(event.target);
        setDropTarget(null);
        if (from) {
          const source = onOpenFile ? relativeTo(project, from) : from;
          if (source) void movePaths([source], folder);
          return;
        }
        void importExternal(folder, paths);
      }}
      className={cn(
        "flex min-h-0 flex-1 flex-col bg-chrome",
        inactiveProject && "outline-2 -outline-offset-2 outline-red-500/80",
      )}
    >
      {!chatFiles?.hideHeader && (
        <div id={sid("explorer-header")} className={cn("flex h-8 shrink-0 items-center gap-1 px-3", shownDrop === "" && "bg-sky-500/15")}>
          <span
            id={sid("explorer-title")}
            className={cn(
              "min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide uppercase",
              inactiveProject ? "text-red-400" : "text-zinc-400",
            )}
            title={host?.title ?? project}
          >
            {projectName}
          </span>
          {onToggleSync ? (
            <HeaderButton
              id={sid("explorer-sync")}
              label={syncActive ? "Sync with selected project (on)" : "Sync with selected project"}
              pressed={syncActive}
              onMouseDown={(event) => event.preventDefault()}
              onClick={onToggleSync}
            >
              <FolderSync id={sid("explorer-sync-icon")} size={14} />
            </HeaderButton>
          ) : null}
          {onClose ? (
            <HeaderButton id={sid("explorer-close")} label="Close explorer" onMouseDown={(event) => event.preventDefault()} onClick={onClose}>
              <X id={sid("explorer-close-icon")} size={14} />
            </HeaderButton>
          ) : null}
        </div>
      )}
      <div id={sid("explorer-actions")} className={cn(
        "flex shrink-0 items-center justify-center border-b border-zinc-800 [&>button]:shrink",
        chatFiles?.hideHeader ? "h-9 gap-0.5 px-1" : "gap-1 px-2 pb-1",
        chatFiles?.hideHeader && shownDrop === "" && "bg-sky-500/15",
      )}>
        <HeaderButton
          id={sid("explorer-search-toggle")}
          label={searchOpen ? "Hide file search" : "Search files and folders"}
          pressed={searchOpen}
          onClick={() => {
            setSearchOpen((open) => {
              if (open) setSearchQuery("");
              return !open;
            });
          }}
        >
          <Search id={sid("explorer-search-toggle-icon")} size={14} />
        </HeaderButton>
        <HeaderButton id={sid("explorer-refresh")} label={chatFiles?.indexing ? "Refresh (indexing)" : "Refresh"} onClick={reloadOpen}>
          <RefreshCw size={13} className={chatFiles?.indexing ? "text-sky-400 motion-safe:animate-spin" : undefined} />
        </HeaderButton>
        <HeaderButton
          id={sid("explorer-auto-reveal")}
          label="Auto-reveal current file"
          pressed={autoReveal}
          onClick={() => setExplorerView({ autoReveal: !autoReveal })}
        >
          <GalleryVertical id={sid("explorer-auto-reveal-icon")} size={14} />
        </HeaderButton>
        <HeaderButton
          id={sid("explorer-collapse")}
          label="Collapse all folders"
          onClick={() => {
            if (changedOnly) {
              for (const folder of filterMarks.folders.keys()) collapsedWhileFiltered.current.add(folder);
            }
            setExpanded({});
            writeState(stateKey, {});
          }}
        >
          <ChevronsDownUp size={14} />
        </HeaderButton>
        {!chatFiles && <HeaderButton
          id={sid("explorer-filter")}
          label={agentOnly ? "Filter: Agent files" : view.changedOnly ? "Filter: Changed files" : "Filter files"}
          pressed={changedOnly}
          expanded={filterMenu !== null}
          onClick={(event) => {
            if (filterMenu) {
              setFilterMenu(null);
              return;
            }
            const rect = event.currentTarget.getBoundingClientRect();
            setFilterMenu({ x: rect.left, y: rect.bottom + 2, right: rect.right });
          }}
        >
          <span className="relative flex items-center justify-center">
            {agentOnly ? (
              <Sparkles id={sid("explorer-filter-icon")} size={14} />
            ) : (
              <ListFilter id={sid("explorer-filter-icon")} size={14} />
            )}
            {changedOnly ? (
              <span id={sid("explorer-filter-dot")} className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-sky-400" />
            ) : null}
          </span>
        </HeaderButton>}
        <HeaderButton
          id={sid("explorer-hidden-toggle")}
          label={view.hideHiddenFiles ? "Show hidden files (Ctrl+H)" : "Hide hidden files (Ctrl+H)"}
          pressed={!view.hideHiddenFiles}
          onClick={toggleExplorerHiddenFiles}
        >
          <Eye id={sid("explorer-hidden-toggle-icon")} size={14} />
        </HeaderButton>
        {chatFiles?.viewModeAction ?? (
          <HeaderButton id={sid("explorer-view-mode")} label={flat ? "View as tree" : "View as list"} pressed={flat} onClick={() => chatFiles ? setChatFlat(!flat) : setExplorerView({ flat: !flat })}>
            {flat ? <ListTree id={sid("explorer-view-mode-icon")} size={14} /> : <List id={sid("explorer-view-mode-icon")} size={14} />}
          </HeaderButton>
        )}
        {!readOnly && <HeaderButton id={sid("explorer-new-file")} label="New file" onClick={() => startDraft("file", selected, Boolean(selected && entries[selected]))}>
          <FilePlus size={14} />
        </HeaderButton>}
        {!readOnly && <HeaderButton id={sid("explorer-new-folder")} label="New folder" onClick={() => startDraft("folder", selected, Boolean(selected && entries[selected]))}>
          <FolderPlus size={14} />
        </HeaderButton>}
        {host && !readOnly && (
          <HeaderButton id={sid("explorer-upload")} label={"Upload files to " + host.computer}
            onClick={() => void chooseUpload(!selected ? "" : entries[selected] ? selected : dirName(selected), false)}>
            <Upload id={sid("explorer-upload-icon")} size={14} />
          </HeaderButton>
        )}
        {chatFiles?.closeAction && (
          <div id={sid("explorer-close-action")} className="ml-auto shrink-0">{chatFiles.closeAction}</div>
        )}
      </div>
      {searchOpen ? (
        <div id={sid("explorer-search")} className="flex shrink-0 items-center gap-1 border-b border-zinc-800 px-2 py-1">
          <Search id={sid("explorer-search-icon")} size={12} className="shrink-0 text-zinc-500" />
          <input
            id={sid("explorer-search-input")}
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            autoComplete="off"
            spellCheck={false}
            placeholder="Filter files and folders"
            aria-label="Filter files and folders"
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              if (searchQuery) {
                setSearchQuery("");
                return;
              }
              setSearchOpen(false);
            }}
            className="h-6 min-w-0 flex-1 bg-transparent text-[11px] text-zinc-200 outline-none select-text placeholder:text-zinc-600"
          />
          {searchQuery ? (
            <button
              id={sid("explorer-search-clear")}
              type="button"
              title="Clear search"
              aria-label="Clear search"
              onClick={() => {
                setSearchQuery("");
                searchInputRef.current?.focus();
              }}
              className="flex size-5 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <X id={sid("explorer-search-clear-icon")} size={12} />
            </button>
          ) : null}
          <div id={sid("explorer-search-options")} role="group" aria-label="Search options" className="flex shrink-0 items-center gap-0.5 [&>button]:size-5">
            {([
              ["caseSensitive", "Match case", CaseSensitive],
              ["wholeWord", "Match whole word", WholeWord],
              ["exact", "Exact substring (disable fuzzy matching)", Quote],
              ["file", "Files only", FileText],
              ["folder", "Folders only", Folder],
            ] as const).map(([key, label, Icon]) => (
              <HeaderButton
                key={key}
                id={sid(`explorer-search-${key}`)}
                label={label}
                pressed={key === "file" || key === "folder" ? searchOptions.kind === key : !!searchOptions[key]}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setSearchOptions((current) => key === "file" || key === "folder"
                  ? { ...current, kind: current.kind === key ? undefined : key }
                  : { ...current, [key]: !current[key] })}
              >
                <Icon id={sid(`explorer-search-${key}-icon`)} size={13} />
              </HeaderButton>
            ))}
          </div>
        </div>
      ) : null}
      {host && readOnly && (
        <p id={sid("explorer-read-only")} title={host.reason} className="shrink-0 truncate border-b border-zinc-800 px-3 py-1 text-[11px] text-zinc-500">
          Read only{host.reason && " · " + host.reason}
        </p>
      )}
      {host && <HostTransferStatus id={sid("explorer-transfer")} host={host.files.key} computer={host.computer}
        reveal={(folder) => void workspace.revealInExplorer(folder)} />}
      {moving ? (
        <p id={sid("explorer-moving")} role="status" className="px-3 py-1 text-xs text-zinc-500">
          {host ? "Moving…" : "Moving and updating imports…"}
        </p>
      ) : null}
      {copying ? (
        <p id={sid("explorer-copying")} className="px-3 py-1 text-xs text-zinc-500">
          {host ? "Checking names…" : "Copying…"}
        </p>
      ) : null}
      <div
        id={sid("explorer-tree")}
        ref={treeRef}
        role="tree"
        aria-multiselectable="true"
        data-explorer-tree=""
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            setSelected(null);
            setSelectedPaths([]);
            selectionAnchorRef.current = null;
          }
        }}
        aria-label="Files"
        tabIndex={0}
        onKeyDown={onKeyDown}
        onContextMenu={(event) => {
          if (event.target === event.currentTarget) {
            event.preventDefault();
            setMenu({ path: "", folder: true, x: event.clientX, y: event.clientY });
          }
        }}
        className={cn("min-h-0 flex-1 overflow-auto pb-6 outline-none", shownDrop === "" && "bg-sky-500/10 ring-1 ring-sky-500 ring-inset")}
      >
        {error ? (
          <p id={sid("explorer-error")} className="px-3 py-2 text-xs text-red-300">
            {error}
          </p>
        ) : flat && !changedOnly && flatError ? (
          <p id={sid("explorer-flat-error")} className="px-3 py-2 text-xs text-red-300">
            {flatError}
          </p>
        ) : flat && !changedOnly && !flatReady ? (
          <p id={sid("explorer-indexing")} className="px-3 py-2 text-xs text-zinc-500">
            Indexing…
          </p>
        ) : !flat && !entries[""] && loading[""] ? (
          <p id={sid("explorer-loading")} className="px-3 py-2 text-xs text-zinc-500">
            Loading…
          </p>
        ) : changedOnly && rows.length === 0 && workspace.diffLoading ? (
          <p id={sid("explorer-loading")} className="px-3 py-2 text-xs text-zinc-500">
            Loading…
          </p>
        ) : searching && rows.length === 0 ? (
          <p id={sid("explorer-search-empty")} className="px-3 py-2 text-xs text-zinc-500">
            {!changedOnly && !flatReady && flatFiles === null ? "Indexing…" : searchNeedle ? `No matches for “${searchNeedle}”.` : `No ${searchOptions.kind}s found.`}
          </p>
        ) : rows.length === 0 && (changedOnly || flat) ? (
          <p id={sid("explorer-empty")} className="px-3 py-2 text-xs text-zinc-500">
            {changedOnly ? "No changed files" : "No files"}
          </p>
        ) : searching || flat ? (
          <>
            {draftRow("", 0)}
            {virtual && windowStart > 0 ? <div id={sid("explorer-flat-pad-top")} style={{ height: `calc(var(--explorer-row-height) * ${windowStart})` }} /> : null}
            {shownRows.map((row) => renderNode(row.entry, row.depth, flat || filteredList, false))}
            {virtual && windowEnd < rows.length ? <div id={sid("explorer-flat-pad-bottom")} style={{ height: `calc(var(--explorer-row-height) * ${rows.length - windowEnd})` }} /> : null}
            {listNote}
          </>
        ) : (
          <>
            {renderDir("", 0)}
            {listNote}
          </>
        )}
      </div>
      {inactiveProject ? (
        <div
          id={sid("explorer-inactive-project")}
          role="status"
          className="shrink-0 border-t border-red-900/70 bg-red-950/60 px-3 py-1 text-center text-[10px] font-medium text-red-300"
        >
          Not the currently selected project
        </div>
      ) : null}
      {filterMenu ? (
        <ContextMenu
          id={sid("explorer-filter-menu")}
          label="File filters"
          x={filterMenu.x}
          y={filterMenu.y}
          anchorRight={filterMenu.right}
          onClose={() => setFilterMenu(null)}
        >
          <ContextMenuItem
            id={sid("explorer-filter-all")}
            label="All files"
            trailing={!changedOnly ? <Check size={12} className="text-sky-300" /> : null}
            onClick={() => {
              setFilterMenu(null);
              setExplorerView({ changedOnly: false, agentOnly: false });
            }}
          />
          <ContextMenuItem
            id={sid("explorer-filter-changed")}
            icon={<ListFilter />}
            label="Changed files"
            trailing={view.changedOnly && !agentOnly ? <Check size={12} className="text-sky-300" /> : null}
            onClick={() => {
              setFilterMenu(null);
              setExplorerView({ changedOnly: !view.changedOnly, agentOnly: false });
            }}
          />
          {!host && <ContextMenuItem
            id={sid("explorer-filter-agent")}
            icon={<Sparkles />}
            label="Agent files"
            trailing={agentOnly ? <Check size={12} className="text-sky-300" /> : null}
            onClick={() => {
              setFilterMenu(null);
              setExplorerView({ agentOnly: !agentOnly, changedOnly: false });
            }}
          />}
          <ContextMenuSeparator id={sid("explorer-filter-visibility")} />
          <ContextMenuItem
            id={sid("explorer-filter-hidden")}
            label="Show hidden files"
            checked={!view.hideHiddenFiles}
            icon={!view.hideHiddenFiles ? <Check /> : null}
            trailing={<span id={sid("explorer-filter-hidden-shortcut")} className="text-zinc-400">Ctrl+H</span>}
            onClick={() => {
              setFilterMenu(null);
              toggleExplorerHiddenFiles();
            }}
          />
        </ContextMenu>
      ) : null}
      {menu ? (() => {
        const menuLoc = resolveLocation(menu.path);
        const menuRoot = menuLoc.rootProject || project;
        const menuRel = menuLoc.relativePath;
        const isRootEntry = Boolean(roots && menu.path && !menu.path.includes("/"));
        const menuFolder = menu.folder ? menu.path : dirName(menu.path);
        return (
        <ContextMenu id={sid("explorer-menu")} label="File actions" x={menu.x} y={menu.y} onClose={() => setMenu(null)} scrollParentId={sid("explorer-tree")}>
          {!readOnly && <>
          <ContextMenuItem id={sid("explorer-menu-new-file")} icon={<FilePlus />} label="New file…" onClick={() => startDraft("file", menu.path || null, menu.folder)} />
          <ContextMenuItem id={sid("explorer-menu-new-folder")} icon={<FolderPlus />} label="New folder…" onClick={() => startDraft("folder", menu.path || null, menu.folder)} />
          {host && <>
            <ContextMenuItem id={sid("explorer-menu-upload")} icon={<Upload />} label="Upload files…" disabled={hostBusy} onClick={run(() => void chooseUpload(menuFolder, false))} />
            <ContextMenuItem id={sid("explorer-menu-upload-folder")} icon={<Upload />} label="Upload folder…" disabled={hostBusy} onClick={run(() => void chooseUpload(menuFolder, true))} />
          </>}
          </>}
          {host && menu.path && <ContextMenuItem id={sid("explorer-menu-download")} icon={<Download />} label="Download…" disabled={hostBusy} onClick={run(() => void download())} />}
          {!readOnly && <>
          <ContextMenuSeparator id={sid("explorer-menu-clipboard")} />
          {menu.path && !isRootEntry && (
            <>
              <ContextMenuItem id={sid("explorer-menu-cut")} icon={<Scissors />} label="Cut" onClick={run(() => void copySelection(true))} />
              {!host && <ContextMenuItem id={sid("explorer-menu-copy")} icon={<Copy />} label="Copy" onClick={run(() => void copySelection(false))} />}
            </>
          )}
          <ContextMenuItem id={sid("explorer-menu-paste")} icon={<ClipboardPaste />} label="Paste" onClick={run(() => void paste(menuFolder))} />
          </>}
          {menu.path && menuRoot && !chatFiles && !host && (
            <ContextMenuItem id={sid("explorer-menu-open-chat")} icon={<MessageSquarePlus />} label="Open in Chat"
              onClick={run(() => {
                const attachments = explorerChatItems(rows, selectedPaths, menu.path).map(({ path, folder }) => {
                  const { rootProject, relativePath } = resolveLocation(path);
                  const absolute = !relativePath || !sameProject(rootProject, menuRoot);
                  return { path: absolute ? joinPath(rootProject, relativePath) : relativePath, absolute, folder, selection: null };
                });
                window.dispatchEvent(new CustomEvent<ExplorerChat>("ce-ade-open-explorer-chat", {
                  detail: { root: menuRoot, attachments },
                }));
              })} />
          )}
          {menu.path && !isRootEntry ? (
            <>
              <ContextMenuSeparator id={sid("explorer-menu-separator-1")} />
              {!menu.folder && !chatFiles && !host ? (
                <ContextMenuItem
                  id={sid("explorer-menu-open-side")}
                  icon={<Columns2 />}
                  label="Open to the side"
                  onClick={run(() => {
                    const state = useEditor.getState();
                    const openTarget = roots ? joinPath(menuRoot, menuRel) : menu.path;
                    if (state.groups.length < 2) {
                      if (!roots && onOpenFile) onOpenFile(menu.path);
                      else state.openFile(openTarget);
                      state.splitRight();
                    } else {
                      const other = state.groups.find((group) => group.id !== state.activeGroup);
                      if (!roots && onOpenFile) onOpenFile(menu.path, { group: other?.id });
                      else state.openFile(openTarget, { group: other?.id });
                    }
                  })}
                />
              ) : null}
              {!menu.folder && !host ? (
                <ContextMenuItem
                  id={sid("explorer-menu-open-default")}
                  icon={<AppWindow />}
                  label="Open in default app"
                  onClick={run(() => void workspace.openChange(menuRoot, menuRel, "default"))}
                />
              ) : null}
              {(host ? host.attach : !chatFiles || chatFiles.attach) && <ContextMenuItem
                id={sid("explorer-menu-agent")}
                icon={<Sparkles />}
                label={chatFiles || host ? "Attach to chat" : "Add to agent context"}
                onClick={run(() => {
                  if (chatFiles) return chatFiles.attach?.(menuRel, menu.folder);
                  if (host) return host.attach?.(menuRel);
                  const agentRoot = useAgents.getState().project;
                  const crossProject = !agentRoot || !sameProject(agentRoot, menuRoot);
                  attachToAgent({
                    path: crossProject || Boolean(roots) || Boolean(onOpenFile) ? joinPath(menuRoot, menuRel) : menuRel,
                    startLine: null,
                    endLine: null,
                    text: null,
                    language: "",
                    folder: menu.folder,
                  });
                })}
              />}
              {onOpenTerminal && <ContextMenuItem
                id={sid("explorer-menu-terminal")}
                icon={<SquareTerminal />}
                label="Open in Terminal"
                onClick={run(() => onOpenTerminal(joinPath(menuRoot, menu.folder ? menuRel : dirName(menuRel))))}
              />}
              {!host && <ContextMenuItem id={sid("explorer-menu-reveal")} icon={<ExternalLink />} label="Reveal in file manager" onClick={run(() => void workspace.revealChange(menuRoot, menuRel))} />}
              <ContextMenuSeparator id={sid("explorer-menu-separator-2")} />
              {!host && <ContextMenuItem id={sid("explorer-menu-copy-path")} icon={<Copy />} label="Copy path" onClick={run(() => void navigator.clipboard.writeText(joinPath(menuRoot, menuRel)))} />}
              <ContextMenuItem id={sid("explorer-menu-copy-relative")} icon={<Copy />} label="Copy relative path" onClick={run(() => void navigator.clipboard.writeText(menuRel))} />
              {!readOnly && <>
              <ContextMenuSeparator id={sid("explorer-menu-separator-3")} />
              <ContextMenuItem id={sid("explorer-menu-rename")} icon={<Pencil />} label="Rename…" trailing={<span id={sid("explorer-menu-rename-key")} className="text-[0.85em] text-zinc-500">F2</span>} onClick={() => startDraft("rename", menu.path, menu.folder)} />
              {!chatFiles && !host && (
                <ContextMenuItem
                  id={sid("explorer-menu-batch-rename")}
                  icon={<Pencil />}
                  label="Batch Rename…"
                  onClick={run(() => {
                    const paths = selectedPaths.includes(menu.path) ? selectedPaths : [menu.path];
                    const entries = new Map(rows.map(({ entry }) => [entry.relativePath, entry]));
                    setBatch(paths.flatMap((path) => {
                      const entry = entries.get(path);
                      const location = resolveLocation(path);
                      if (!entry || !location.relativePath) return [];
                      return [{ ...location, isFolder: entry.kind === "folder" }];
                    }));
                  })}
                />
              )}
              <ContextMenuItem
                id={sid("explorer-menu-delete")}
                icon={<Trash2 />}
                label="Delete"
                danger
                onClick={run(requestDelete)}
              />
              </>}
            </>
          ) : host ? null : (
            <>
              <ContextMenuSeparator id={sid("explorer-menu-separator-root")} />
              <ContextMenuItem id={sid("explorer-menu-reveal-root")} icon={<ExternalLink />} label="Open in File Explorer" onClick={run(() => void workspace.revealInExplorer(menuRoot))} />
              {onOpenTerminal && workspace.openInTerminal && <ContextMenuItem id={sid("explorer-menu-native-terminal-root")} icon={<SquareTerminal />} label="Open in Native Terminal" onClick={run(() => void workspace.openInTerminal?.(menuRoot))} />}
              {onOpenTerminal && <ContextMenuItem id={sid("explorer-menu-terminal-root")} icon={<SquareTerminal />} label="Open in Terminal" onClick={run(() => onOpenTerminal(menuRoot))} />}
            </>
          )}
        </ContextMenu>
        );
      })() : null}
      {batch && (
        <BatchRenameDialog
          id={sid("explorer-batch-rename")}
          files={batch}
          onClose={() => setBatch(null)}
          onApplied={() => {
            setBatch(null);
            setSelected(null);
            setSelectedPaths([]);
            selectionAnchorRef.current = null;
            reloadOpen();
          }}
        />
      )}
      {conflict && (
        <Dialog id={sid("explorer-conflict")} open title="Name already in use" onClose={() => choose("skip")}>
          <p id={sid("explorer-conflict-message")} className="wrap-break-word text-sm text-zinc-300">
            “{conflict.path}” already exists. {conflict.folder ? "Folders cannot be replaced." : "Replacing it overwrites the existing file."}
          </p>
          <div id={sid("explorer-conflict-actions")} className="mt-4 flex justify-end gap-2">
            <Button id={sid("explorer-conflict-skip")} variant="ghost" onClick={() => choose("skip")}>Skip</Button>
            <Button id={sid("explorer-conflict-copy")} variant="primary" autoFocus onClick={() => choose("copy")}>Append “ - Copy”</Button>
            {!conflict.folder && (
              <Button id={sid("explorer-conflict-replace")} variant="destructive" onClick={() => choose("replace")}>Replace</Button>
            )}
          </div>
        </Dialog>
      )}
      <ActionConfirmDialog
        id={sid("explorer-delete-dialog")}
        title={pendingDelete && pendingDelete.length > 1 ? "Delete items" : pendingDelete?.[0]?.folder ? "Delete folder" : "Delete file"}
        copy={pendingDelete ? deletePrompt(pendingDelete, host?.computer) : ""}
        confirmLabel="Delete"
        confirmTone="destructive"
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        onConfirm={() => void confirmDelete()}
      />
      <ExplorerDragGhost panelId={panelId} idPrefix={instance} />
    </div>
  );
});

function ExplorerDragGhost({ panelId, idPrefix }: { panelId: string; idPrefix?: string }) {
  const point = usePathDragPoint();
  if (!point || point.sourcePanelId !== panelId) return null;
  const gid = (id: string) => (idPrefix ? `${idPrefix}-${id}` : id);
  return (
    <div
      id={gid("explorer-drag-ghost")}
      className="pointer-events-none fixed z-50 flex max-w-56 items-center rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 shadow-lg"
      style={{ left: point.x + 10, top: point.y + 14 }}
    >
      <span id={gid("explorer-drag-ghost-title")} className="truncate">
        {point.label}
      </span>
    </div>
  );
}

export { HeaderButton as ExplorerHeaderButton };

function HeaderButton({ id, label, pressed, expanded, onMouseDown, onClick, children }: { id: string; label: string; pressed?: boolean; expanded?: boolean; onMouseDown?: (event: MouseEvent<HTMLButtonElement>) => void; onClick: (event: MouseEvent<HTMLButtonElement>) => void; children: ReactNode }) {
  return (
    <button
      id={id}
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      aria-expanded={expanded}
      onMouseDown={onMouseDown}
      onClick={onClick}
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded hover:bg-zinc-800 focus-visible:ring-1 focus-visible:ring-sky-400",
        pressed ? "bg-sky-500/20 text-sky-300 hover:text-sky-100" : "text-zinc-500 hover:text-zinc-200",
      )}
    >
      {children}
    </button>
  );
}

function DraftInput({ id, draft, onChange, onCommit, onCancel }: { id: string; draft: Draft; onChange: (value: string) => void; onCommit: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    input.focus();
    if (draft.mode === "rename") {
      const dot = draft.value.lastIndexOf(".");
      input.setSelectionRange(0, dot > 0 ? dot : draft.value.length);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <input
      id={id}
      ref={ref}
      value={draft.value}
      spellCheck={false}
      placeholder={draft.mode === "folder" ? "Folder name" : draft.mode === "file" ? "File name" : ""}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") onCommit();
        if (event.key === "Escape") onCancel();
      }}
      onBlur={onCommit}
      className="min-w-0 flex-1 cursor-text select-text rounded-sm border border-sky-500 bg-zinc-950 px-1 text-zinc-100 outline-none"
      style={{ height: "var(--explorer-draft-height, calc(var(--explorer-row-height) - 0.25rem))", fontSize: "var(--explorer-text-size)" }}
    />
  );
}

function dropFolder(target: EventTarget | null) {
  const element = target instanceof Element ? target : null;
  const row = element?.closest<HTMLElement>("[data-explorer-drop]");
  if (!row) return "";
  const path = row.dataset.explorerDrop ?? "";
  return row.dataset.explorerFolder === "true" ? path : dirName(path);
}

function folderAtPoint(panel: HTMLElement | null, position: { x: number; y: number }) {
  if (!panel || panel.getClientRects().length === 0) return null;
  const scale = window.devicePixelRatio || 1;
  const x = position.x / scale;
  const y = position.y / scale;
  const rect = panel.getBoundingClientRect();
  if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;
  const hit = document.elementFromPoint(x, y);
  if (!(hit instanceof Element) || !panel.contains(hit)) return "";
  return dropFolder(hit);
}

function externalPaths(data: DataTransfer) {
  return [...data.files].map((file) => (file as File & { path?: string }).path?.trim() ?? "").filter(Boolean);
}

function explorerRowStyle(depth: number, color?: string): CSSProperties {
  return {
    color,
    height: "var(--explorer-row-height)",
    paddingLeft: `calc(var(--explorer-padding) + ${depth} * var(--explorer-indent))`,
    paddingRight: "var(--explorer-padding)",
    fontSize: "var(--explorer-text-size)",
  };
}
