import { useEffect, useMemo, useRef, useState } from "react";
import { Baseline, BookOpen, CalendarDays, CheckSquare, Database, Files, FolderOpen, FolderSearch, Ghost, Hash, History, Link2Off, MessageSquare, Network, Plus, Search, Settings, Table2, Trash2 } from "lucide-react";
import { confirm, open as openFolder } from "@tauri-apps/plugin-dialog";
import { fileName, joinPath, projectKey, relativeTo } from "@/lib/paths";
import { pickedFolderPath } from "@/lib/tree";
import { acquireProjectWatch } from "@/lib/project-watch";
import { deleteProjectPath, indexProject, renameProjectPath } from "@/lib/workbench-client";
import { fileCommitPatch, fileHistory, vaultRunMark } from "@/lib/git-client";
import type { FileCommit } from "../../../../types/git";
import type { AppUpdates, Workspace } from "@/lib/use-git-ui";
import { ExplorerPanel } from "../Panels/ExplorerPanel/ExplorerPanel";
import { Splitter } from "../Splitter";
import { ChatModeStatusBar } from "../StatusBar/WorkbenchStatusBar";
import { panes, positions, resize, type Layout } from "@/lib/chat-panes";
import { eventBinding } from "@/lib/commands";
import { cn } from "@/lib/cn";
import { useLayout } from "@/lib/stores/layout";
import { knowledgeEditor, lineAt, onlyOccurrence, type NoteRange } from "@/lib/knowledge-editors";
import { editingChat } from "@/lib/stores/knowledge-ai";
import {
  activateInLayout,
  applyKnowledgeTabDrop,
  closeInLayout,
  closeTabsInLayout,
  layoutPaths,
  openInLayout,
  keepLiveLayout,
  paneById,
  rewriteLayoutPaths,
  splitLayout,
} from "@/lib/knowledge-layout";
import {
  setKnowledgeTabDropHandler,
  useKnowledgeBodyZone,
  useKnowledgeTabDrag,
  type KnowledgeTabDrag,
} from "@/lib/knowledge-tab-drag";
import { useFontZoom } from "@/lib/zoom";
import type { TabDropZone } from "@/lib/tab-drag";
import {
  createDailyNote,
  createUniqueVaultNote,
  createVaultNote,
  ensureVault,
  listNoteSnapshots,
  listTemplates,
  listTrash,
  loadSavedQueries,
  moveNoteToTrash,
  readVaultText,
  restoreTrashNote,
  rewriteVaultTag,
  saveAttachmentFile,
  saveSavedQueries,
  saveVaultSettings,
  saveVaultWorkspace,
  snapshotNote,
  writeVaultNote,
  type SavedQuery,
} from "@/lib/knowledge-vault-io";
import {
  DEFAULT_VAULT_SETTINGS,
  DEFAULT_VAULT_WORKSPACE,
  parseVaultSettings,
  type KnowledgeLeftView,
  type KnowledgeRightView,
  type KnowledgeView,
  type VaultSettings,
  type VaultWorkspace,
} from "@/lib/knowledge-vault";
import type { VaultNote } from "@/lib/knowledge-index";
import { aliasIndex, isVaultNote, linkUnlinkedMention, noteTitle, resolveWikiLink, safeNoteFileName, slashPath, toggleTaskLine, wikiLinkAt } from "@/lib/knowledge-wiki";
import { emptyNav, moveNav, pushNav, type KnowledgeNav } from "@/lib/knowledge-nav";
import { applyTemplate, uniqueNoteName } from "@/lib/knowledge-templates";
import { extractSelection, formatMarkdownTable, mergeNotes, noteRenameTargets, rewriteTag, rewriteWikiTargets, splitNoteByHeadings, wikiTargetFor } from "@/lib/knowledge-refactor";
import {
  confirmKnowledgeClose,
  KnowledgeModeEditor,
  KnowledgeModeTabs,
  knowledgeDirty,
  loadKnowledgeDocument,
  saveKnowledgeDocument,
  type KnowledgeDocument,
} from "./KnowledgeModeEditor";
import { KnowledgePalette, type PaletteItem } from "./KnowledgePalette";
import { KnowledgeSettingsDialog } from "./KnowledgeSettingsDialog";
import { KnowledgeHoverPreview, noteHover, tagHover, type HoverTarget } from "./KnowledgeHoverPreview";
import { KnowledgeChoiceDialog, KnowledgePromptDialog } from "./KnowledgePromptDialog";
import { KnowledgeProperties } from "./KnowledgeProperties";
import { KnowledgeChatPanel, type KnowledgeAsk } from "./KnowledgeChatPanel";
import { useVault } from "./useVault";
import {
  KnowledgeBacklinksView,
  KnowledgeBasesView,
  KnowledgeBrokenView,
  KnowledgeDataviewPanel,
  KnowledgeGraphView,
  KnowledgeHistoryView,
  KnowledgeOrphansView,
  KnowledgeOutlineView,
  KnowledgeOutgoingView,
  KnowledgeRecoveryView,
  KnowledgeSearchView,
  KnowledgeTagsView,
  KnowledgeTasksView,
  KnowledgeTrashView,
} from "./KnowledgeSideViews";

type Props = {
  visible: boolean;
  root?: string | null;
  files?: string[];
  fileNonce?: number;
  commandNonce?: number;
  workspace: Workspace;
  showStatusBar: boolean;
  updates: AppUpdates;
  onOpenEditorSettings: () => void;
  onRootChange?: (root: string) => void;
};

type PromptKind = "rename" | "tag-from" | "tag-to" | "extract" | "merge";

const rail = "rounded-md p-2 text-zinc-400 hover:bg-zinc-800 hover:text-white";
const railOn = "rounded-md bg-zinc-800 p-2 text-sky-300";
const railCaption = "line-clamp-2 w-full min-w-0 px-1 py-0.5 text-center text-[8px] leading-[1.15] [overflow-wrap:anywhere]";

function knowledgeRailButtonClass(labels: boolean, active = false) {
  if (!labels) return active ? railOn : rail;
  return cn(
    "flex min-h-11 w-full min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 py-1 transition-colors",
    active ? "bg-zinc-800 text-sky-300" : "text-zinc-400 hover:bg-zinc-800 hover:text-white",
  );
}

const ZONE_FRAME: Record<TabDropZone, string> = {
  left: "inset-y-2 left-2 w-[46%]",
  right: "inset-y-2 right-2 w-[46%]",
  up: "inset-x-2 top-2 h-[46%]",
  down: "inset-x-2 bottom-2 h-[46%]",
  center: "inset-[16%]",
};

const ZONE_LABEL: Record<TabDropZone, string> = {
  left: "Split left",
  right: "Split right",
  up: "Split up",
  down: "Split down",
  center: "Open here",
};

const LEFT_TITLE: Record<KnowledgeLeftView, string> = {
  files: "Files",
  search: "Search",
  tags: "Tags",
  graph: "Graph",
  dataview: "Dataview",
  bases: "Bases",
  tasks: "Tasks",
  broken: "Broken links",
  orphans: "Orphans",
  trash: "Trash",
  recovery: "Recovery",
  vault: "Vault",
};

function KnowledgeZoomKeys() {
  useFontZoom();
  return null;
}

function KnowledgeDropOverlay({ paneId }: { paneId: string }) {
  const zone = useKnowledgeBodyZone(paneId);
  if (!zone) return null;
  return (
    <div id={"knowledge-drop-" + paneId} className="pointer-events-none absolute inset-0 z-20">
      <div id={"knowledge-drop-frame-" + paneId} className={cn("editor-drop-zone absolute flex items-center justify-center", ZONE_FRAME[zone])}>
        <span id={"knowledge-drop-label-" + paneId} className="rounded bg-zinc-950/80 px-2 py-1 text-[11px] font-medium text-sky-100">
          {ZONE_LABEL[zone]}
        </span>
      </div>
    </div>
  );
}

function KnowledgeTabDragGhost() {
  const drag = useKnowledgeTabDrag();
  if (!drag) return null;
  return (
    <div
      id="knowledge-tab-drag-ghost"
      className="pointer-events-none fixed z-50 flex max-w-56 items-center rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 shadow-lg"
      style={{ left: drag.x + 10, top: drag.y + 14 }}
    >
      <span id="knowledge-tab-drag-ghost-title" className="truncate">{drag.title}</span>
    </div>
  );
}

export function KnowledgeMode({ visible, root, files, fileNonce, commandNonce, workspace, showStatusBar, updates, onOpenEditorSettings, onRootChange }: Props) {
  const labels = useLayout(state => state.railLabels);
  const [sidebar, setSidebar] = useState(DEFAULT_VAULT_WORKSPACE.sidebar);
  const [rightWidth, setRightWidth] = useState(DEFAULT_VAULT_WORKSPACE.rightWidth);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [leftView, setLeftView] = useState<KnowledgeLeftView>("files");
  const [rightView, setRightView] = useState<KnowledgeRightView>("backlinks");
  const [chatOpen, setChatOpen] = useState(DEFAULT_VAULT_WORKSPACE.chatOpen);
  const [chatWidth, setChatWidth] = useState(DEFAULT_VAULT_WORKSPACE.chatWidth);
  const [chatAgent, setChatAgent] = useState(DEFAULT_VAULT_WORKSPACE.chatAgent);
  const [chatModel, setChatModel] = useState(DEFAULT_VAULT_WORKSPACE.chatModel);
  const [chatSession, setChatSession] = useState(DEFAULT_VAULT_WORKSPACE.chatSession);
  const [chatAsk, setChatAsk] = useState<KnowledgeAsk | null>(null);
  const [pendingAsk, setPendingAsk] = useState<string | null>(null);
  const [docs, setDocs] = useState<KnowledgeDocument[]>([]);
  const [layout, setLayout] = useState<Layout>(DEFAULT_VAULT_WORKSPACE.layout);
  const [focusedPane, setFocusedPane] = useState(DEFAULT_VAULT_WORKSPACE.focusedPane);
  const [views, setViews] = useState<Record<string, KnowledgeView>>({});
  const [settings, setSettings] = useState<VaultSettings>(DEFAULT_VAULT_SETTINGS);
  const [error, setError] = useState("");
  const [palette, setPalette] = useState<"files" | "commands" | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [headingJump, setHeadingJump] = useState<{ pane: string; heading: string } | null>(null);
  const [hover, setHover] = useState<HoverTarget | null>(null);
  const [nav, setNav] = useState<KnowledgeNav>(emptyNav);
  const [savedQueries, setSavedQueries] = useState<SavedQuery[]>([]);
  const [trashItems, setTrashItems] = useState<{ name: string; path: string }[]>([]);
  const [recoveryItems, setRecoveryItems] = useState<{ name: string; path: string; stamp: number }[]>([]);
  const [historyItems, setHistoryItems] = useState<FileCommit[]>([]);
  const [historyPatch, setHistoryPatch] = useState("");
  const [prompt, setPrompt] = useState<{ kind: PromptKind; title: string; label: string; value: string } | null>(null);
  const [tagFrom, setTagFrom] = useState("");
  const [templates, setTemplates] = useState<{ name: string; path: string }[]>([]);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [graphLocal, setGraphLocal] = useState(false);
  const docsRef = useRef(docs);
  const layoutRef = useRef(layout);
  const settingsRef = useRef(settings);
  const focusedRef = useRef(focusedPane);
  const viewsRef = useRef(views);
  const navRef = useRef(nav);
  const vaultReady = useRef(false);
  const [vaultOpened, setVaultOpened] = useState(false);
  const settingsMtime = useRef<number | null>(null);
  const workspaceMtime = useRef<number | null>(null);
  const autoSaveTimers = useRef(new Map<string, number>());
  const queuedSaves = useRef(new Set<string>());
  const opened = useRef(0);
  const commandsOpened = useRef(0);
  const skipNav = useRef(false);
  const extracting = useRef<{ range: NoteRange; draft: string } | null>(null);
  docsRef.current = docs;
  layoutRef.current = layout;
  settingsRef.current = settings;
  focusedRef.current = focusedPane;
  viewsRef.current = views;
  navRef.current = nav;
  const { notes, notesRef, indexing, revision, refresh } = useVault({
    root,
    visible,
    docs,
    hidden: () => [settingsRef.current.trashFolder],
    onError: setError,
    onChanged: paths => void refreshOpenFromDisk(paths),
  });

  const currentPane = paneById(layout, focusedPane);
  const currentPath = currentPane?.active ?? "";
  const current = docs.find(doc => doc.path === currentPath);
  const currentNote = notes.find(note => projectKey(note.absolute) === projectKey(currentPath)) ?? null;
  const explorerRoot = root ?? "";
  const openPaths = useMemo(() => layoutPaths(layout).flatMap(path => relativeTo(explorerRoot, path) || []), [layout, explorerRoot]);
  const unsaved = useMemo(() => docs.flatMap(doc => {
    if (!knowledgeDirty(doc)) return [];
    const relative = relativeTo(explorerRoot, doc.path);
    return relative ? [slashPath(relative)] : [];
  }), [docs, explorerRoot]);

  /** Tells a running AI edit which notes you changed yourself, so undoing it keeps them. */
  async function markYours(paths: string[]) {
    if (root && paths.length && editingChat(root)) await vaultRunMark(root, paths);
  }

  useEffect(() => {
    if (!visible || !root) return;
    const watch = acquireProjectWatch(root);
    let currentWatch = true;
    vaultReady.current = false;
    setVaultOpened(false);
    setError("");
    void watch.ready.then(async () => {
      if (!currentWatch) return;
      await indexProject(root);
      const vault = await ensureVault(root);
      if (!currentWatch) return;
      setSettings(vault.settings);
      settingsRef.current = vault.settings;
      settingsMtime.current = vault.settingsMtime;
      workspaceMtime.current = vault.workspaceMtime;
      setSidebar(vault.workspace.sidebar);
      setRightWidth(vault.workspace.rightWidth);
      setLeftOpen(vault.workspace.leftOpen);
      setRightOpen(vault.settings.showBacklinks && vault.workspace.rightOpen);
      setLeftView(vault.workspace.leftView === "vault" ? "files" : vault.workspace.leftView);
      setRightView(vault.workspace.rightView);
      setChatOpen(vault.workspace.chatOpen);
      setChatWidth(vault.workspace.chatWidth);
      setChatAgent(vault.workspace.chatAgent);
      setChatModel(vault.workspace.chatModel);
      setChatSession(vault.workspace.chatSession);
      setChatAsk(null);
      setPendingAsk(null);
      setLayout(vault.workspace.layout);
      setFocusedPane(vault.workspace.focusedPane);
      setViews(vault.workspace.views);
      const restored: KnowledgeDocument[] = [];
      for (const path of layoutPaths(vault.workspace.layout)) {
        try { restored.push(await loadKnowledgeDocument(path)); }
        catch { /* Skip notes that moved or were deleted since the last session. */ }
      }
      if (!currentWatch) return;
      setDocs(restored);
      const layout = keepLiveLayout(vault.workspace.layout, restored.map(doc => doc.path));
      layoutRef.current = layout;
      setLayout(layout);
      vaultReady.current = true;
      setVaultOpened(true);
      setError("");
      setNav(emptyNav());
      setSavedQueries(await loadSavedQueries(root));
      await refresh();
    }).catch(reason => { if (currentWatch) setError(String(reason)); });
    return () => { currentWatch = false; watch.release(); };
  }, [root, visible]);

  useEffect(() => {
    const check = (event: Event) => {
      if (docsRef.current.some(doc => doc.saving)) event.preventDefault();
      if (docsRef.current.some(knowledgeDirty)) {
        (event as CustomEvent<{ dirty: boolean }>).detail.dirty = true;
      }
    };
    window.addEventListener("check-window-close", check);
    return () => window.removeEventListener("check-window-close", check);
  }, []);

  useEffect(() => {
    if (!visible || !root || !vaultReady.current) return;
    const timer = window.setTimeout(() => {
      const workspaceState: VaultWorkspace = {
        version: 1,
        sidebar,
        rightWidth,
        leftOpen,
        rightOpen,
        leftView,
        rightView,
        focusedPane,
        layout,
        views,
        chatOpen,
        chatWidth,
        chatAgent,
        chatModel,
        chatSession,
      };
      void saveVaultWorkspace(root, workspaceState, workspaceMtime.current).then(result => {
        workspaceMtime.current = result.mtimeMs;
      }).catch(reason => setError(String(reason)));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [visible, root, sidebar, rightWidth, leftOpen, rightOpen, leftView, rightView, focusedPane, layout, views, chatOpen, chatWidth, chatAgent, chatModel, chatSession]);

  useEffect(() => {
    if (!root || leftView !== "trash") return;
    void listTrash(root, settings.trashFolder).then(setTrashItems).catch(reason => setError(String(reason)));
  }, [root, leftView, settings.trashFolder, notes]);

  useEffect(() => {
    if (!root || leftView !== "recovery" || !currentNote) {
      if (leftView !== "recovery") return;
      setRecoveryItems([]);
      return;
    }
    void listNoteSnapshots(root, currentNote.path).then(setRecoveryItems).catch(reason => setError(String(reason)));
  }, [root, leftView, currentNote]);

  useEffect(() => {
    if (!root || rightView !== "history" || !currentPath) {
      setHistoryItems([]);
      setHistoryPatch("");
      return;
    }
    let currentLoad = true;
    setHistoryPatch("");
    void fileHistory(currentPath, 40)
      .then(items => { if (currentLoad) setHistoryItems(items); })
      .catch(reason => { if (currentLoad) setError(String(reason)); });
    return () => { currentLoad = false; };
  }, [root, rightView, currentPath]);

  function recordNav(paneId: string, path: string) {
    if (skipNav.current || !path) return;
    setNav(current => pushNav(current, { paneId, path }));
  }

  async function openLinked(path: string, paneId: string, heading?: string) {
    let targetPane = paneId;
    let tree = layoutRef.current;
    if (settingsRef.current.openLinksInNewPane) {
      tree = splitLayout(tree, paneId, "right");
      targetPane = panes(tree).find(pane => pane.id !== paneId)?.id ?? paneId;
      layoutRef.current = tree;
      setLayout(tree);
    }
    await open(path, tree, targetPane);
    if (!heading) return;
    const view = viewsRef.current[targetPane] ?? settingsRef.current.defaultView;
    if (view === "source") setViews(currentViews => ({ ...currentViews, [targetPane]: "live" }));
    setHeadingJump({ pane: targetPane, heading });
  }

  async function open(path: string, tree = layoutRef.current, paneId = focusedRef.current, focus = true) {
    const existing = docsRef.current.find(doc => projectKey(doc.path) === projectKey(path));
    try {
      const doc = existing ?? await loadKnowledgeDocument(path);
      if (!existing) setDocs(currentDocs => currentDocs.some(item => projectKey(item.path) === projectKey(doc.path)) ? currentDocs : [...currentDocs, doc]);
      const base = tree === layoutRef.current ? layoutRef.current : tree;
      const found = activateInLayout(base, doc.path);
      const next = found?.layout ?? openInLayout(base, paneId, doc.path);
      layoutRef.current = next;
      setLayout(next);
      const nextPane = found?.paneId ?? paneId;
      setFocusedPane(nextPane);
      recordNav(nextPane, doc.path);
      if (focus) setError("");
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function openInNewPane(path: string) {
    const paneId = focusedRef.current;
    const tree = splitLayout(layoutRef.current, paneId, "right");
    const target = panes(tree).find(pane => pane.id !== paneId)?.id ?? paneId;
    layoutRef.current = tree;
    setLayout(tree);
    await open(path, tree, target);
  }

  async function goNav(delta: number) {
    const moved = moveNav(navRef.current, delta);
    if (!moved) return;
    setNav(moved.nav);
    skipNav.current = true;
    try {
      await open(moved.entry.path, layoutRef.current, moved.entry.paneId);
    } finally {
      skipNav.current = false;
    }
  }

  useEffect(() => {
    if (!visible || !files?.length || fileNonce === opened.current) return;
    opened.current = fileNonce ?? 0;
    void (async () => {
      for (const path of files) await open(path);
    })();
  }, [visible, files, fileNonce]);

  useEffect(() => {
    if (!visible || !commandNonce || commandNonce === commandsOpened.current) return;
    commandsOpened.current = commandNonce;
    setPalette("commands");
  }, [visible, commandNonce]);

  function cancelAutoSave(path: string) {
    const timer = autoSaveTimers.current.get(path);
    if (timer) window.clearTimeout(timer);
    autoSaveTimers.current.delete(path);
  }

  function scheduleAutoSave(path: string) {
    cancelAutoSave(path);
    if (settingsRef.current.autoSave !== "afterDelay") return;
    const doc = docsRef.current.find(item => item.path === path);
    if (!doc || !knowledgeDirty(doc)) return;
    autoSaveTimers.current.set(path, window.setTimeout(() => {
      autoSaveTimers.current.delete(path);
      if (settingsRef.current.autoSave === "afterDelay") void save(path);
    }, Math.max(200, settingsRef.current.autoSaveDelay)));
  }

  function update(path: string, change: Partial<KnowledgeDocument>) {
    const next = docsRef.current.map(doc => doc.path === path ? { ...doc, ...change } : doc);
    docsRef.current = next;
    setDocs(next);
    if (change.draft !== undefined) scheduleAutoSave(path);
  }

  async function save(path: string) {
    cancelAutoSave(path);
    const doc = docsRef.current.find(item => item.path === path);
    if (!doc || !knowledgeDirty(doc)) return;
    if (doc.saving) {
      queuedSaves.current.add(path);
      return;
    }
    update(path, { saving: true });
    try {
      if (root && isVaultNote(path)) {
        const relative = relativeTo(root, path);
        if (relative) await snapshotNote(root, relative, doc.file.text, settingsRef.current.recoveryLimit);
      }
      const relative = root ? relativeTo(root, path) : null;
      if (relative) await markYours([slashPath(relative)]);
      const saved = await saveKnowledgeDocument(doc);
      const latest = docsRef.current.find(item => item.path === path);
      update(path, { ...saved, draft: latest?.draft === doc.draft ? saved.file.text : latest?.draft ?? saved.file.text });
      if (relative) void refresh([relative]);
    } catch (caught) {
      update(path, { error: String(caught), saving: false });
    } finally {
      if (queuedSaves.current.delete(path)) void save(path);
    }
  }

  function saveDirtyNotes() {
    for (const doc of docsRef.current) {
      if (knowledgeDirty(doc)) void save(doc.path);
    }
  }

  async function saveDirtyNotesAndWait() {
    for (const doc of docsRef.current) {
      if (knowledgeDirty(doc)) await save(doc.path);
    }
  }

  /** `paths` are vault-relative. Null checks every open note. */
  async function refreshOpenFromDisk(paths: readonly string[] | null = null) {
    const changed = paths && root ? new Set(paths.map(path => projectKey(joinPath(root, path)))) : null;
    for (const doc of docsRef.current) {
      if (knowledgeDirty(doc) || doc.saving) continue;
      if (changed && !changed.has(projectKey(doc.path))) continue;
      try {
        const next = await loadKnowledgeDocument(doc.path);
        const latest = docsRef.current.find(item => item.path === doc.path);
        if (!latest || knowledgeDirty(latest) || latest.saving) continue;
        if (next.file.text !== latest.file.text || next.file.mtimeMs !== latest.file.mtimeMs) update(doc.path, next);
      } catch {
        /* The note may have been moved or deleted. */
      }
    }
  }

  function openKnowledgeSettings() {
    setPalette(null);
    setSettingsOpen(true);
  }

  async function reload(path: string) {
    const doc = docsRef.current.find(item => item.path === path);
    if (!doc || doc.saving) return;
    cancelAutoSave(path);
    if (knowledgeDirty(doc) && !await confirm("Discard edits and reload from disk?")) return;
    try {
      const next = await loadKnowledgeDocument(path);
      update(path, next);
    } catch (caught) {
      update(path, { error: String(caught) });
    }
  }

  async function close(paneId: string, path: string) {
    const stillOpen = layoutPaths(layoutRef.current).filter(item => item !== path || panes(layoutRef.current).some(pane => pane.id !== paneId && pane.tabs.includes(path)));
    const doc = docsRef.current.find(item => item.path === path);
    if (doc && !stillOpen.includes(path) && !await confirmKnowledgeClose(doc)) return;
    if (!stillOpen.includes(path)) cancelAutoSave(path);
    const next = closeInLayout(layoutRef.current, paneId, path);
    layoutRef.current = next;
    setLayout(next);
    const remaining = layoutPaths(next);
    setDocs(currentDocs => currentDocs.filter(item => remaining.includes(item.path)));
    const pane = paneById(next, paneId);
    setFocusedPane(pane.id);
  }

  async function closeMany(paneId: string, paths: string[]) {
    const unique = [...new Set(paths)];
    const closing: string[] = [];
    for (const path of unique) {
      const stillOpen = panes(layoutRef.current).some(pane => pane.id !== paneId && pane.tabs.includes(path));
      const doc = docsRef.current.find(item => item.path === path);
      if (doc && !stillOpen && !await confirmKnowledgeClose(doc)) continue;
      closing.push(path);
    }
    if (!closing.length) return;
    const next = closeTabsInLayout(layoutRef.current, paneId, closing);
    layoutRef.current = next;
    setLayout(next);
    const remaining = layoutPaths(next);
    setDocs(currentDocs => currentDocs.filter(item => remaining.includes(item.path)));
    setFocusedPane(paneById(next, paneId).id);
  }

  function applyTabDrop(drag: KnowledgeTabDrag) {
    const tree = layoutRef.current;
    const before = new Set(panes(tree).map(pane => pane.id));
    const next = applyKnowledgeTabDrop(tree, drag);
    layoutRef.current = next;
    setLayout(next);
    const created = panes(next).find(pane => !before.has(pane.id));
    setFocusedPane(created?.id ?? drag.targetPaneId ?? drag.stripPaneId ?? drag.paneId);
  }

  function cycleTab(delta: number) {
    const pane = paneById(layoutRef.current, focusedRef.current);
    if (pane.tabs.length < 2) return;
    const index = Math.max(0, pane.tabs.indexOf(pane.active));
    const path = pane.tabs[(index + delta + pane.tabs.length) % pane.tabs.length];
    const next = openInLayout(layoutRef.current, pane.id, path);
    layoutRef.current = next;
    setLayout(next);
    recordNav(pane.id, path);
  }

  function checkClosed(relative: string) {
    if (!root) return;
    const target = projectKey(joinPath(root, relative));
    for (const doc of docsRef.current) {
      const key = projectKey(doc.path);
      if (key === target || key.startsWith(target + "/")) throw new Error("Close " + fileName(doc.path) + " first.");
    }
  }

  async function openVault() {
    if (docsRef.current.some(knowledgeDirty) && !await confirm("Discard unsaved notes and open another vault?")) return;
    try {
      const picked = await openFolder({
        directory: true,
        multiple: false,
        title: "Open vault",
        defaultPath: root || undefined,
      });
      const path = pickedFolderPath(picked);
      if (!path) return;
      if (root && projectKey(path) === projectKey(root)) return;
      onRootChange?.(path);
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function refreshAbsolute(path: string) {
    const relative = root && relativeTo(root, path);
    await refresh(relative ? [relative] : null);
  }

  async function createNote(name = "Untitled", newPane = false) {
    if (!root) {
      setError("Open a vault first.");
      return;
    }
    try {
      const path = await createVaultNote(root, name, settingsRef.current.newNoteFolder);
      if (newPane) await openInNewPane(path);
      else await open(path);
      await refreshAbsolute(path);
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function openDaily() {
    if (!root) {
      setError("Open a vault first.");
      return;
    }
    try {
      const path = await createDailyNote(root, settingsRef.current.dailyNotesFolder);
      await open(path);
      await refreshAbsolute(path);
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function createUnique() {
    await createNote(uniqueNoteName());
  }

  async function openRandom() {
    const pool = notesRef.current;
    if (!pool.length) {
      setError("No notes to open.");
      return;
    }
    await open(pool[Math.floor(Math.random() * pool.length)].absolute);
  }

  async function followLink() {
    const pane = paneById(layoutRef.current, focusedRef.current);
    const doc = docsRef.current.find(item => item.path === pane.active);
    if (!doc || !root) return;
    const offset = knowledgeEditor(pane.id, doc.path)?.caret() ?? null;
    const link = offset === null ? null : wikiLinkAt(doc.draft, offset);
    if (!link) {
      setError("Place the cursor on a [[wiki link]] first.");
      return;
    }
    const resolved = resolveWikiLink(relativeTo(root, doc.path) ?? doc.path, link.target, notesRef.current.map(note => note.path), aliasIndex(notesRef.current));
    if (resolved) await open(joinPath(root, resolved));
    else if (settingsRef.current.createMissingNotes) await createNote(link.target);
    else setError("Note not found: " + link.target);
  }

  function persistSettings(next: VaultSettings) {
    const parsed = parseVaultSettings(next);
    setSettings(parsed);
    settingsRef.current = parsed;
    setRightOpen(open => parsed.showBacklinks ? open : false);
    if (parsed.autoSave === "afterDelay") {
      for (const doc of docsRef.current) {
        if (knowledgeDirty(doc)) scheduleAutoSave(doc.path);
      }
    } else {
      for (const path of [...autoSaveTimers.current.keys()]) cancelAutoSave(path);
    }
    if (!root) return;
    void saveVaultSettings(root, parsed, settingsMtime.current).then(result => {
      settingsMtime.current = result.mtimeMs;
    }).catch(reason => setError(String(reason)));
  }

  function hoverNote(note: VaultNote | null, x: number, y: number, openNow = false) {
    if (!settingsRef.current.hoverPreview) return;
    if (!note) {
      setHover(null);
      return;
    }
    if (openNow) {
      setHover(null);
      void open(note.absolute);
      return;
    }
    setHover(noteHover(note, x, y));
  }

  function hoverTag(tag: string | null, x: number, y: number, openNow = false) {
    if (!settingsRef.current.hoverPreview) return;
    if (!tag) {
      setHover(null);
      return;
    }
    if (openNow) {
      setHover(null);
      setLeftOpen(true);
      setLeftView("tags");
      return;
    }
    setHover(tagHover(tag, notesRef.current, x, y));
  }

  async function pasteFiles(files: File[]) {
    if (!root || !current) return;
    try {
      const inserts: string[] = [];
      for (const file of files) {
        const relative = await saveAttachmentFile(root, settingsRef.current.attachmentFolder, file);
        inserts.push(/\.(png|jpe?g|gif|webp|svg|md|markdown|mdx)$/i.test(relative) ? "![[" + relative + "]]" : "[[" + relative + "]]");
      }
      if (inserts.length) update(current.path, { draft: current.draft.replace(/\s*$/, "") + "\n\n" + inserts.join("\n") + "\n" });
    } catch (caught) {
      setError(String(caught));
    }
  }

  function askVault(question: string) {
    setPendingAsk(question);
  }

  useEffect(() => {
    if (pendingAsk === null) return;
    if (!chatOpen) {
      setChatOpen(true);
      return;
    }
    setChatAsk(current => ({ text: pendingAsk, nonce: (current?.nonce ?? 0) + 1 }));
    setPendingAsk(null);
  }, [pendingAsk, chatOpen]);

  async function saveChatNote(title: string, text: string) {
    if (!root) return;
    try {
      const note = await createUniqueVaultNote(root, title, settingsRef.current.newNoteFolder, text);
      await open(note.absolute);
      await refresh([note.relative]);
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function writeNote(path: string, text: string) {
    const doc = docsRef.current.find(item => projectKey(item.path) === projectKey(path));
    if (doc) {
      update(doc.path, { draft: text });
      return;
    }
    if (!root) return;
    const relative = relativeTo(root, path);
    if (!relative) return;
    try {
      await markYours([slashPath(relative)]);
      await writeVaultNote(root, relative, text);
      await refresh([relative]);
    } catch (caught) {
      setError(String(caught));
    }
  }

  /** The selection of the focused pane. The Reading view has no editor, so its text must occur only once in the note. */
  function selectionRange(doc: KnowledgeDocument): NoteRange | null {
    const paneId = focusedRef.current;
    const range = knowledgeEditor(paneId, doc.path)?.selection();
    if (range) return range;
    const selection = window.getSelection();
    const body = document.getElementById("knowledge-editor-body-" + paneId);
    if (!selection || !body?.contains(selection.anchorNode) || !body.contains(selection.focusNode)) return null;
    return onlyOccurrence(doc.draft, selection.toString());
  }

  /** Changes the line with the cursor in the focused pane. */
  function editLine(change: (text: string, line: number) => string) {
    const pane = paneById(layoutRef.current, focusedRef.current);
    const doc = docsRef.current.find(item => item.path === pane.active);
    if (!doc) return;
    const caret = knowledgeEditor(pane.id, doc.path)?.caret() ?? null;
    if (caret === null) {
      setError("Place the cursor in the note first.");
      return;
    }
    update(doc.path, { draft: change(doc.draft, lineAt(doc.draft, caret)) });
  }

  async function insertTemplate(path: string) {
    if (!root || !current) return;
    try {
      const text = applyTemplate(await readVaultText(root, path), noteTitle(current.path));
      update(current.path, { draft: current.draft.replace(/\s*$/, "") + "\n\n" + text.replace(/\s*$/, "") + "\n" });
      setTemplateOpen(false);
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function openTemplates() {
    if (!root) return;
    try {
      setTemplates(await listTemplates(root, settingsRef.current.templatesFolder));
      setTemplateOpen(true);
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function renameCurrent(name: string) {
    if (!root || !currentNote) return;
    const folder = currentNote.path.split("/").slice(0, -1).join("/");
    const nextRelative = slashPath((folder ? folder + "/" : "") + safeNoteFileName(name));
    if (nextRelative === currentNote.path) return;
    try {
      if (current && knowledgeDirty(current)) await save(current.path);
      await renameProjectPath(root, currentNote.path, nextRelative, [], false);
      const rename = noteRenameTargets(currentNote.path, nextRelative);
      for (const note of notesRef.current) {
        const next = rewriteWikiTargets(note.text, rename);
        if (next === note.text) continue;
        const openDoc = docsRef.current.find(doc => projectKey(doc.path) === projectKey(note.absolute));
        if (openDoc) update(openDoc.path, { draft: rewriteWikiTargets(openDoc.draft, rename) });
        else {
          await markYours([note.path]);
          await writeVaultNote(root, note.path, next);
        }
      }
      const nextAbsolute = joinPath(root, nextRelative);
      const nextDocs = docsRef.current.map(doc => projectKey(doc.path) === projectKey(currentNote.absolute) ? { ...doc, path: nextAbsolute } : doc);
      docsRef.current = nextDocs;
      setDocs(nextDocs);
      const nextLayout = rewriteLayoutPaths(layoutRef.current, path => projectKey(path) === projectKey(currentNote.absolute) ? nextAbsolute : path);
      layoutRef.current = nextLayout;
      setLayout(nextLayout);
      await open(nextAbsolute);
      await refresh();
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function trashCurrent() {
    if (!root || !currentNote) return;
    const pane = paneById(layoutRef.current, focusedRef.current);
    const path = currentNote.path;
    try {
      if (pane.active) await close(pane.id, pane.active);
      if (layoutPaths(layoutRef.current).some(item => projectKey(item) === projectKey(currentNote.absolute))) return;
      if (settingsRef.current.useTrash) await moveNoteToTrash(root, path, settingsRef.current.trashFolder);
      else await deleteProjectPath(root, path);
      await refresh([path]);
    } catch (caught) {
      setError(String(caught));
    }
  }

  function draftOf(path: string) {
    return docsRef.current.find(doc => doc.path === path)?.draft;
  }

  function changedWhileWriting(created: string[]) {
    return "The note changed, so its text was left as it was. Created " + created.join(", ") + ".";
  }

  async function extractCurrent(title: string) {
    if (!root || !current) return;
    const { path: source, draft } = current;
    const range = extracting.current?.draft === draft ? extracting.current.range : null;
    extracting.current = null;
    if (!range) {
      setError("The note changed. Select the text to extract again.");
      return;
    }
    try {
      const note = await createUniqueVaultNote(root, title, settingsRef.current.newNoteFolder, extractSelection(draft, range.start, range.end, title).note);
      if (draftOf(source) !== draft) throw new Error(changedWhileWriting([note.relative]));
      const target = wikiTargetFor(note.relative, notesRef.current.map(item => item.path));
      update(source, { draft: extractSelection(draft, range.start, range.end, title, target).source });
      await open(note.absolute);
      await refresh([note.relative]);
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function mergeCurrent(name: string) {
    if (!root || !current || !currentNote) return;
    const other = notesRef.current.find(note => note.title.toLowerCase() === name.toLowerCase() || note.path.toLowerCase() === name.toLowerCase());
    if (!other) {
      setError("Note not found: " + name);
      return;
    }
    try {
      update(current.path, { draft: mergeNotes(current.draft, other.text, other.title) });
      for (const pane of panes(layoutRef.current)) {
        if (pane.tabs.some(tab => projectKey(tab) === projectKey(other.absolute))) await close(pane.id, other.absolute);
      }
      if (layoutPaths(layoutRef.current).some(item => projectKey(item) === projectKey(other.absolute))) return;
      if (settingsRef.current.useTrash) await moveNoteToTrash(root, other.path, settingsRef.current.trashFolder);
      else await deleteProjectPath(root, other.path);
      await refresh([other.path]);
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function splitCurrent() {
    if (!root || !current) return;
    const { path: source, draft } = current;
    const parts = splitNoteByHeadings(draft);
    if (!parts.length) {
      setError("Need at least two headings to split this note.");
      return;
    }
    try {
      const created: string[] = [];
      for (const part of parts) created.push((await createUniqueVaultNote(root, part.title, settingsRef.current.newNoteFolder, part.text)).relative);
      await refresh(created);
      if (draftOf(source) !== draft) throw new Error(changedWhileWriting(created));
      const catalog = [...notesRef.current.map(note => note.path), ...created];
      const links = created.map(path => "- [[" + wikiTargetFor(path, catalog) + "]]");
      update(source, { draft: "# " + noteTitle(source) + "\n\n" + links.join("\n") + "\n" });
    } catch (caught) {
      setError(String(caught));
    }
  }

  /** Opening the dialog can clear a selection in the Reading view, so it is read first. */
  function startExtract() {
    const path = paneById(layoutRef.current, focusedRef.current).active;
    const doc = docsRef.current.find(item => item.path === path);
    const range = doc && selectionRange(doc);
    if (!range) {
      setError("Select text to extract first.");
      return;
    }
    extracting.current = { range, draft: doc.draft };
    setPrompt({ kind: "extract", title: "Extract note", label: "New note title", value: "Untitled" });
  }

  async function submitPrompt(value: string) {
    const kind = prompt?.kind;
    setPrompt(null);
    if (kind === "rename") await renameCurrent(value);
    else if (kind === "extract") await extractCurrent(value);
    else if (kind === "merge") await mergeCurrent(value);
    else if (kind === "tag-from") {
      setTagFrom(value);
      setPrompt({ kind: "tag-to", title: "Rename tag", label: "New tag", value });
    } else if (kind === "tag-to" && root) {
      try {
        // Open notes change as drafts below. Writing them here too would conflict with unsaved text.
        const open = new Set(docsRef.current.map(doc => projectKey(doc.path)));
        const closed = notesRef.current.filter(note => !open.has(projectKey(note.absolute)));
        await markYours(closed.filter(note => rewriteTag(note.text, tagFrom, value) !== note.text).map(note => note.path));
        await rewriteVaultTag(root, closed, tagFrom, value);
        for (const doc of docsRef.current) update(doc.path, { draft: rewriteTag(doc.draft, tagFrom, value) });
        await refresh();
      } catch (caught) {
        setError(String(caught));
      }
    }
  }

  const paletteItems = useMemo<PaletteItem[]>(() => {
    const commands: PaletteItem[] = [
      { id: "new-note", label: "New note", group: "Commands", detail: "Ctrl+N", run: () => void createNote() },
      { id: "unique-note", label: "Create unique note", group: "Commands", run: () => void createUnique() },
      { id: "random-note", label: "Open random note", group: "Commands", run: () => void openRandom() },
      { id: "daily-note", label: "Open daily note", group: "Commands", detail: "Ctrl+Shift+D", run: () => void openDaily() },
      { id: "insert-template", label: "Insert template", group: "Commands", run: () => void openTemplates() },
      { id: "quick-switcher", label: "Quick switcher", group: "Commands", detail: "Ctrl+O", run: () => setPalette("files") },
      { id: "nav-back", label: "Navigate back", group: "Commands", detail: "Alt+Left", run: () => void goNav(-1) },
      { id: "nav-forward", label: "Navigate forward", group: "Commands", detail: "Alt+Right", run: () => void goNav(1) },
      { id: "toggle-reading", label: "Toggle reading view", group: "Commands", detail: "Ctrl+E", run: () => cycleView() },
      { id: "split-right", label: "Split right", group: "Commands", detail: "Ctrl+\\", run: () => setLayout(splitLayout(layoutRef.current, focusedRef.current, "right")) },
      { id: "split-down", label: "Split down", group: "Commands", run: () => setLayout(splitLayout(layoutRef.current, focusedRef.current, "down")) },
      { id: "follow-link", label: "Follow wiki link under cursor", group: "Commands", run: () => void followLink() },
      { id: "toggle-task", label: "Toggle task", group: "Commands", run: () => editLine(toggleTaskLine) },
      { id: "format-table", label: "Format table", group: "Commands", run: () => editLine(formatMarkdownTable) },
      { id: "extract-note", label: "Extract selection to note", group: "Commands", run: () => startExtract() },
      { id: "merge-note", label: "Merge note into current", group: "Commands", run: () => setPrompt({ kind: "merge", title: "Merge note", label: "Note to merge", value: "" }) },
      { id: "split-note", label: "Split note by headings", group: "Commands", run: () => void splitCurrent() },
      { id: "rename-note", label: "Rename note", group: "Commands", run: () => setPrompt({ kind: "rename", title: "Rename note", label: "New name", value: currentNote?.title ?? "" }) },
      { id: "rename-tag", label: "Rename or merge tag", group: "Commands", run: () => setPrompt({ kind: "tag-from", title: "Rename tag", label: "Current tag", value: "" }) },
      { id: "trash-note", label: "Move note to trash", group: "Commands", run: () => void trashCurrent() },
      { id: "show-search", label: "Search notes", group: "Commands", run: () => { setLeftOpen(true); setLeftView("search"); } },
      { id: "show-graph", label: "Open graph", group: "Commands", run: () => { setGraphLocal(false); setLeftOpen(true); setLeftView("graph"); } },
      { id: "show-local-graph", label: "Open local graph", group: "Commands", run: () => { setGraphLocal(true); setLeftOpen(true); setLeftView("graph"); } },
      { id: "show-dataview", label: "Open Dataview", group: "Commands", run: () => { setLeftOpen(true); setLeftView("dataview"); } },
      { id: "show-bases", label: "Open Bases", group: "Commands", run: () => { setLeftOpen(true); setLeftView("bases"); } },
      { id: "show-tasks", label: "Open tasks", group: "Commands", run: () => { setLeftOpen(true); setLeftView("tasks"); } },
      { id: "show-broken", label: "Show broken links", group: "Commands", run: () => { setLeftOpen(true); setLeftView("broken"); } },
      { id: "show-orphans", label: "Show orphan notes", group: "Commands", run: () => { setLeftOpen(true); setLeftView("orphans"); } },
      { id: "show-trash", label: "Open trash", group: "Commands", run: () => { setLeftOpen(true); setLeftView("trash"); } },
      { id: "show-recovery", label: "Open file recovery", group: "Commands", run: () => { setLeftOpen(true); setLeftView("recovery"); } },
      { id: "show-history", label: "Show git history", group: "Commands", run: () => { setRightOpen(true); setRightView("history"); } },
      { id: "open-vault", label: "Open vault", group: "Commands", run: () => void openVault() },
      { id: "vault-settings", label: "Vault settings", group: "Commands", run: () => openKnowledgeSettings() },
      { id: "save-note", label: "Save note", group: "Commands", detail: "Ctrl+S", run: () => {
        const path = paneById(layoutRef.current, focusedRef.current).active;
        if (path) void save(path);
      } },
    ];
    const filesItems = notes.map(note => ({
      id: note.path,
      label: settings.showAliases && note.aliases[0] ? note.title + " · " + note.aliases[0] : note.title,
      detail: note.path,
      group: "Notes",
      run: (options?: { newPane?: boolean }) => void (options?.newPane ? openInNewPane(note.absolute) : open(note.absolute)),
    }));
    return [...filesItems, ...commands];
  }, [notes, settings.showAliases, currentNote]);

  function cycleView() {
    const pane = paneById(layoutRef.current, focusedRef.current);
    const order: KnowledgeView[] = ["live", "preview", "source", "split"];
    const currentView = viewsRef.current[pane.id] ?? settingsRef.current.defaultView;
    const next = order[(order.indexOf(currentView) + 1) % order.length];
    setViews(currentViews => ({ ...currentViews, [pane.id]: next }));
  }

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || settingsOpen) return;
      const pressed = eventBinding(event);
      const run = (action: () => void) => { event.preventDefault(); event.stopPropagation(); action(); };
      if (!pressed) {
        if ((event.ctrlKey || event.metaKey) && (event.key === "[" || event.code === "BracketLeft")) run(() => void goNav(-1));
        else if ((event.ctrlKey || event.metaKey) && (event.key === "]" || event.code === "BracketRight")) run(() => void goNav(1));
        return;
      }
      if (pressed === "Mod+P" || pressed === "Mod+Shift+P") run(() => setPalette("commands"));
      else if (pressed === "Mod+O") run(() => setPalette("files"));
      else if (pressed === "Mod+N") run(() => void createNote());
      else if (pressed === "Mod+E") run(() => cycleView());
      else if (pressed === "Mod+Backslash") run(() => setLayout(splitLayout(layoutRef.current, focusedRef.current, "right")));
      else if (pressed === "Mod+Shift+D") run(() => void openDaily());
      else if (pressed === "Mod+Shift+F") run(() => { setLeftOpen(true); setLeftView("search"); });
      else if (pressed === "Alt+ArrowLeft" || pressed === "Mod+[") run(() => void goNav(-1));
      else if (pressed === "Alt+ArrowRight" || pressed === "Mod+]") run(() => void goNav(1));
      else if (pressed === "Mod+W") run(() => {
        const pane = paneById(layoutRef.current, focusedRef.current);
        if (pane.active) void close(pane.id, pane.active);
      });
      else if (pressed === "Mod+Tab") run(() => cycleTab(1));
      else if (pressed === "Mod+Shift+Tab") run(() => cycleTab(-1));
      else if (pressed === "Escape" && palette) run(() => setPalette(null));
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [visible, palette, settingsOpen]);

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (eventBinding(event) !== "Mod+S") return;
      event.preventDefault();
      event.stopPropagation();
      const path = paneById(layoutRef.current, focusedRef.current).active;
      if (path) void save(path);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [visible]);

  useEffect(() => {
    if (!visible) {
      if (settingsRef.current.autoSave === "onFocusChange") saveDirtyNotes();
      return;
    }
    const onBlur = () => {
      if (settingsRef.current.autoSave === "onFocusChange") saveDirtyNotes();
    };
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [visible]);

  useEffect(() => {
    return () => {
      for (const timer of autoSaveTimers.current.values()) window.clearTimeout(timer);
      autoSaveTimers.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!visible) {
      setKnowledgeTabDropHandler(null);
      return;
    }
    setKnowledgeTabDropHandler(applyTabDrop);
    return () => setKnowledgeTabDropHandler(null);
  }, [visible]);

  const boxes = positions(layout);
  const leftButtons: { id: KnowledgeLeftView; label: string; icon: typeof Files }[] = [
    { id: "files", label: "Files", icon: Files },
    { id: "search", label: "Search", icon: Search },
    { id: "tags", label: "Tags", icon: Hash },
    { id: "graph", label: "Graph", icon: Network },
    { id: "dataview", label: "Dataview", icon: Table2 },
    { id: "bases", label: "Bases", icon: Database },
    { id: "tasks", label: "Tasks", icon: CheckSquare },
    { id: "broken", label: "Broken links", icon: Link2Off },
    { id: "orphans", label: "Orphans", icon: Ghost },
    { id: "trash", label: "Trash", icon: Trash2 },
    { id: "recovery", label: "Recovery", icon: History },
  ];

  return (
    <div id="knowledge-mode" className={visible ? "flex min-h-0 flex-1 flex-col" : "hidden"} inert={!visible}>
      <main id="knowledge-workspace" className="relative flex min-h-0 flex-1">
        <nav id="knowledge-left-rail" aria-label="Knowledge navigation" className={cn("flex shrink-0 flex-col items-center overflow-x-hidden overflow-y-auto border-r border-zinc-800 bg-chrome py-1", labels ? "w-14 gap-2" : "w-11 gap-1")}>
          {leftButtons.map(item => {
            const Icon = item.icon;
            const active = leftOpen && leftView === item.id;
            return (
              <button
                id={"knowledge-toggle-" + item.id}
                key={item.id}
                type="button"
                title={item.label}
                aria-label={item.label}
                aria-pressed={active}
                aria-controls={item.id === "files" ? "knowledge-explorer" : undefined}
                className={knowledgeRailButtonClass(labels, active)}
                onClick={() => { setLeftView(item.id); setLeftOpen(open => leftView === item.id ? !open : true); }}
              >
                <Icon id={"knowledge-" + item.id + "-icon"} size={18} />
                {labels ? <span id={"knowledge-toggle-" + item.id + "-caption"} className={railCaption}>{item.label}</span> : null}
              </button>
            );
          })}
          <button id="knowledge-new-note" type="button" title="New note" aria-label="New note" className={knowledgeRailButtonClass(labels)} onClick={() => void createNote()}>
            <Plus id="knowledge-new-note-icon" size={18} />
            {labels ? <span id="knowledge-new-note-caption" className={railCaption}>New note</span> : null}
          </button>
          <button id="knowledge-daily-note" type="button" title="Daily note" aria-label="Daily note" className={knowledgeRailButtonClass(labels)} onClick={() => void openDaily()}>
            <CalendarDays id="knowledge-daily-note-icon" size={18} />
            {labels ? <span id="knowledge-daily-note-caption" className={railCaption}>Daily note</span> : null}
          </button>
          <button id="knowledge-command-palette" type="button" title="Command palette" aria-label="Command palette" className={knowledgeRailButtonClass(labels)} onClick={() => setPalette("commands")}>
            <FolderSearch id="knowledge-command-palette-icon" size={18} />
            {labels ? <span id="knowledge-command-palette-caption" className={railCaption}>Commands</span> : null}
          </button>
          <button id="knowledge-toggle-chat" type="button" title="Chat" aria-label="Chat" aria-pressed={chatOpen} className={knowledgeRailButtonClass(labels, chatOpen)} onClick={() => setChatOpen(open => !open)}>
            <MessageSquare id="knowledge-chat-icon" size={18} />
            {labels ? <span id="knowledge-chat-caption" className={railCaption}>Chat</span> : null}
          </button>
          {visible && <div id="knowledge-settings-slot" className={cn("mt-auto flex flex-col items-center", labels ? "w-full gap-2" : "gap-1")}>
            <button
              id="knowledge-rail-labels"
              type="button"
              aria-label={labels ? "Hide labels" : "Show labels"}
              aria-pressed={labels}
              title={labels ? "Hide labels" : "Show labels"}
              className={knowledgeRailButtonClass(labels, labels)}
              onClick={() => useLayout.getState().toggleRailLabels()}
            >
              <Baseline id="knowledge-rail-labels-icon" size={20} strokeWidth={1.5} />
              {labels ? <span id="knowledge-rail-labels-caption" className={railCaption}>Labels</span> : null}
            </button>
            <button id="knowledge-vault-settings-button" type="button" aria-label="Vault settings" title="Vault settings" aria-pressed={settingsOpen} className={knowledgeRailButtonClass(labels, settingsOpen)} onClick={() => openKnowledgeSettings()}>
              <BookOpen id="knowledge-vault-settings-icon" size={18} />
              {labels ? <span id="knowledge-vault-settings-caption" className={railCaption}>Vault</span> : null}
            </button>
            <button id="knowledge-open-settings" type="button" aria-label="Knowledge settings" title="Knowledge settings" aria-pressed={settingsOpen} className={knowledgeRailButtonClass(labels, settingsOpen)} onClick={() => openKnowledgeSettings()}>
              <Settings id="knowledge-settings-icon" size={20} strokeWidth={1.5} />
              {labels ? <span id="knowledge-settings-caption" className={railCaption}>Settings</span> : null}
            </button>
          </div>}
        </nav>
        {leftOpen && (
          <>
            <aside id="knowledge-explorer" aria-label="Explorer" style={{ width: sidebar }} className="flex min-w-0 shrink-0 flex-col overflow-hidden bg-chrome">
              <div id="knowledge-left-title" className="flex h-9 items-center justify-between border-b border-zinc-800 px-3 text-xs text-zinc-400">
                {leftView === "files" ? (
                  <button id="knowledge-open-vault" type="button" title="Open vault" aria-label="Open vault" className="flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 text-xs text-zinc-300 hover:bg-zinc-800 hover:text-white" onClick={() => void openVault()}>
                    <FolderOpen id="knowledge-open-vault-icon" size={14} strokeWidth={1.75} />
                    <span id="knowledge-open-vault-label">Open vault</span>
                  </button>
                ) : (
                  <span id="knowledge-left-title-text">{LEFT_TITLE[leftView]}</span>
                )}
                {indexing && <span id="knowledge-index-status" className="text-[11px] text-zinc-500">Indexing</span>}
              </div>
              {leftView === "files" && (explorerRoot ? (
                <ExplorerPanel
                  instance="knowledge-files"
                  project={explorerRoot}
                  projectName={fileName(explorerRoot) || explorerRoot}
                  workspace={{ ...workspace, diff: null, reportError: setError }}
                  visible={visible}
                  reveal={null}
                  chatFiles={{
                    standalone: true,
                    active: current && relativeTo(explorerRoot, current.path) || undefined,
                    checkClosed,
                    move: async (from, to, replace) => {
                      checkClosed(from);
                      checkClosed(to);
                      await renameProjectPath(explorerRoot, from, to, [], replace);
                      if (isVaultNote(from) && isVaultNote(to)) {
                        const rename = noteRenameTargets(from, to);
                        for (const note of notesRef.current) {
                          const next = rewriteWikiTargets(note.text, rename);
                          if (next === note.text) continue;
                          const openDoc = docsRef.current.find(doc => projectKey(doc.path) === projectKey(note.absolute));
                          if (openDoc) update(openDoc.path, { draft: rewriteWikiTargets(openDoc.draft, rename) });
                          else {
                            await markYours([note.path]);
                            await writeVaultNote(explorerRoot, note.path, next);
                          }
                        }
                        await refresh();
                      }
                    },
                    remove: async relative => {
                      if (settingsRef.current.useTrash && isVaultNote(relative)) await moveNoteToTrash(explorerRoot, relative, settingsRef.current.trashFolder);
                      else await deleteProjectPath(explorerRoot, relative);
                    },
                  }}
                  onOpenFile={name => void open(joinPath(explorerRoot, name))}
                />
              ) : (
                <p id="knowledge-explorer-empty" className="p-3 text-xs text-zinc-400">Open a vault folder to browse notes.</p>
              ))}
              {leftView === "search" && <KnowledgeSearchView root={explorerRoot} notes={notes} unsaved={unsaved} current={currentNote?.path ?? null} revision={revision} onOpen={(path, heading) => void openLinked(path, focusedRef.current, heading)} onAsk={askVault} onHover={hoverNote} />}
              {leftView === "tags" && <KnowledgeTagsView notes={notes} onOpen={path => void open(path)} onHoverTag={hoverTag} />}
              {leftView === "graph" && <KnowledgeGraphView key={graphLocal ? "local" : "vault"} notes={notes} active={currentPath} localDefault={graphLocal} onOpen={path => void open(path)} />}
              {leftView === "dataview" && (
                <KnowledgeDataviewPanel
                  notes={notes}
                  current={currentNote}
                  saved={savedQueries}
                  onOpen={path => void open(path)}
                  onSaveQuery={(name, query) => {
                    if (!root) return;
                    const next = [...savedQueries.filter(item => item.query !== query), { id: String(Date.now()), name, query }];
                    setSavedQueries(next);
                    void saveSavedQueries(root, next).catch(reason => setError(String(reason)));
                  }}
                />
              )}
              {leftView === "bases" && <KnowledgeBasesView notes={notes} onOpen={path => void open(path)} onChangeNote={(path, text) => void writeNote(path, text)} />}
              {leftView === "tasks" && <KnowledgeTasksView notes={notes} onOpen={path => void open(path)} onToggle={(note, line) => void writeNote(note.absolute, toggleTaskLine(note.text, line))} />}
              {leftView === "broken" && <KnowledgeBrokenView notes={notes} onOpen={path => void open(path)} />}
              {leftView === "orphans" && <KnowledgeOrphansView notes={notes} onOpen={path => void open(path)} />}
              {leftView === "trash" && <KnowledgeTrashView items={trashItems} onRestore={path => {
                if (!root) return;
                void restoreTrashNote(root, path).then(restored => refresh([restored])).catch(reason => setError(String(reason)));
              }} />}
              {leftView === "recovery" && <KnowledgeRecoveryView items={recoveryItems} onRestore={path => {
                if (!root || !current) return;
                void readVaultText(root, path).then(text => update(current.path, { draft: text })).catch(reason => setError(String(reason)));
              }} />}
            </aside>
            <Splitter id="knowledge-explorer-resize" orientation="vertical" size={sidebar} min={164} max={420}
              label="Resize knowledge explorer" onResize={setSidebar} onReset={() => setSidebar(252)} />
          </>
        )}
        <section id="knowledge-editor-pane" className="relative flex min-w-0 flex-1 flex-col">
          {[...boxes.groups.entries()].map(([pane, box]) => {
            const paneDocs = pane.tabs.map(path => docs.find(doc => doc.path === path)).filter((doc): doc is KnowledgeDocument => Boolean(doc));
            const paneDoc = paneDocs.find(doc => doc.path === pane.active);
            const view = views[pane.id] ?? (paneDoc && isVaultNote(paneDoc.path) ? settings.defaultView : "source");
            return (
              <div
                id={"knowledge-pane-" + pane.id}
                key={pane.id}
                data-knowledge-body={pane.id}
                className={cn("absolute flex min-h-0 flex-col overflow-hidden", focusedPane === pane.id && "ring-1 ring-inset ring-sky-900")}
                style={{ left: box.x + "%", top: box.y + "%", width: box.width + "%", height: box.height + "%" }}
                onMouseDown={() => setFocusedPane(pane.id)}
              >
                <KnowledgeModeTabs
                  paneId={pane.id}
                  docs={paneDocs}
                  active={pane.active}
                  root={root}
                  onSelect={path => {
                    const previous = pane.active;
                    if (previous && previous !== path && settingsRef.current.autoSave === "onFocusChange") void save(previous);
                    setFocusedPane(pane.id);
                    const next = openInLayout(layoutRef.current, pane.id, path);
                    layoutRef.current = next;
                    setLayout(next);
                    recordNav(pane.id, path);
                  }}
                  onClose={path => void close(pane.id, path)}
                  onCloseMany={paths => void closeMany(pane.id, paths)}
                  onSplit={(paneId, direction) => {
                    const next = splitLayout(layoutRef.current, paneId, direction);
                    layoutRef.current = next;
                    setLayout(next);
                    setFocusedPane(panes(next).find(item => item.id !== paneId)?.id ?? paneId);
                  }}
                />
                {paneDoc ? (
                  <KnowledgeModeEditor
                    paneId={pane.id}
                    doc={paneDoc}
                    view={view}
                    notes={notes}
                    readable={settings.readableLineLength}
                    heading={headingJump?.pane === pane.id ? headingJump.heading : undefined}
                    settings={settings}
                    root={root}
                    onView={next => setViews(currentViews => ({ ...currentViews, [pane.id]: next }))}
                    onChange={text => update(paneDoc.path, { draft: text })}
                    onReload={() => void reload(paneDoc.path)}
                    onSave={() => void save(paneDoc.path)}
                    onClose={() => void close(pane.id, paneDoc.path)}
                    onOpenPath={(path, heading) => { void openLinked(path, pane.id, heading); }}
                    onCreateNote={name => void createNote(name)}
                    onError={message => setError(message)}
                    onSplit={direction => {
                      const next = splitLayout(layoutRef.current, pane.id, direction);
                      layoutRef.current = next;
                      setLayout(next);
                      setFocusedPane(panes(next).find(item => item.id !== pane.id)?.id ?? pane.id);
                    }}
                    onFollowLink={() => {
                      focusedRef.current = pane.id;
                      setFocusedPane(pane.id);
                      void followLink();
                    }}
                    onHoverNote={hoverNote}
                    onHoverTag={hoverTag}
                    onPasteFiles={files => void pasteFiles(files)}
                    onInsertTemplate={() => void openTemplates()}
                    onBack={() => void goNav(-1)}
                    onForward={() => void goNav(1)}
                  />
                ) : !root ? (
                  <div id={"knowledge-vault-empty-" + pane.id} className="m-auto flex flex-col items-center gap-3 px-4 text-center">
                    <p id={"knowledge-vault-empty-text-" + pane.id} className="text-sm text-zinc-400">Open a vault folder to browse and edit notes.</p>
                    <button
                      id={"knowledge-vault-empty-open-" + pane.id}
                      type="button"
                      className="flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-sky-500"
                      onClick={() => void openVault()}
                    >
                      <FolderOpen id={"knowledge-vault-empty-open-icon-" + pane.id} size={14} strokeWidth={1.75} />
                      <span id={"knowledge-vault-empty-open-label-" + pane.id}>Open vault</span>
                    </button>
                  </div>
                ) : (
                  <p id={"knowledge-editor-empty-" + pane.id} className="m-auto text-sm text-zinc-400">Open a note, or press Ctrl+O.</p>
                )}
                <KnowledgeDropOverlay paneId={pane.id} />
              </div>
            );
          })}
          {[...boxes.dividers.entries()].map(([split, box]) => (
            <div
              id={"knowledge-split-" + split.id}
              key={split.id}
              role="separator"
              aria-orientation={split.row ? "vertical" : "horizontal"}
              className={cn("absolute z-10 bg-zinc-800", split.row ? "w-1 cursor-col-resize" : "h-1 cursor-row-resize")}
              style={split.row
                ? { left: `calc(${box.x + box.width * split.ratio}% - 2px)`, top: box.y + "%", height: box.height + "%" }
                : { top: `calc(${box.y + box.height * split.ratio}% - 2px)`, left: box.x + "%", width: box.width + "%" }}
              onPointerDown={event => {
                event.preventDefault();
                const host = event.currentTarget.parentElement;
                if (!host) return;
                const move = (moveEvent: PointerEvent) => {
                  const rect = host.getBoundingClientRect();
                  const ratio = split.row ? (moveEvent.clientX - rect.left - rect.width * box.x / 100) / (rect.width * box.width / 100)
                    : (moveEvent.clientY - rect.top - rect.height * box.y / 100) / (rect.height * box.height / 100);
                  setLayout(currentLayout => resize(currentLayout, split.id, ratio));
                };
                const up = () => {
                  window.removeEventListener("pointermove", move);
                  window.removeEventListener("pointerup", up);
                };
                window.addEventListener("pointermove", move);
                window.addEventListener("pointerup", up);
              }}
            />
          ))}
        </section>
        {rightOpen && settings.showBacklinks && (
          <>
            <Splitter id="knowledge-right-resize" orientation="vertical" size={rightWidth} min={180} max={420} invert
              label="Resize knowledge inspector" onResize={setRightWidth} onReset={() => setRightWidth(240)} />
            <aside id="knowledge-inspector" aria-label="Note inspector" style={{ width: rightWidth }} className="flex min-w-0 shrink-0 flex-col overflow-hidden border-l border-zinc-800 bg-chrome">
              <div id="knowledge-right-tabs" className="knowledge-tabs-scroll flex h-9 items-center gap-1 overflow-x-auto overflow-y-hidden border-b border-zinc-800 px-2">
                {(["backlinks", "outline", "outgoing", "properties", "history"] as KnowledgeRightView[]).map(view => (
                  <button id={"knowledge-right-" + view} key={view} type="button" className={cn("rounded px-2 py-1 text-xs", rightView === view ? "bg-zinc-800 text-white" : "text-zinc-400 hover:bg-zinc-800")} onClick={() => setRightView(view)}>
                    {view === "backlinks" ? "Backlinks" : view === "outline" ? "Outline" : view === "outgoing" ? "Outgoing" : view === "properties" ? "Properties" : "History"}
                  </button>
                ))}
              </div>
              {rightView === "backlinks" && <KnowledgeBacklinksView notes={notes} path={currentNote?.path ?? ""} onOpen={path => void open(path)} onLinkMention={note => {
                if (!currentNote) return;
                void writeNote(note.absolute, linkUnlinkedMention(note.text, currentNote.title));
              }} />}
              {rightView === "outline" && <KnowledgeOutlineView note={currentNote} onHeading={(_line, text) => {
                const view = viewsRef.current[focusedPane] ?? settingsRef.current.defaultView;
                if (view === "source") setViews(currentViews => ({ ...currentViews, [focusedPane]: "live" }));
                setHeadingJump({ pane: focusedPane, heading: text });
              }} />}
              {rightView === "outgoing" && <KnowledgeOutgoingView notes={notes} path={currentNote?.path ?? ""} onOpen={path => void open(path)} />}
              {rightView === "properties" && current && <KnowledgeProperties id="knowledge-inspector-properties" frontmatter={currentNote?.frontmatter ?? {}} text={current.draft} onChange={text => update(current.path, { draft: text })} />}
              {rightView === "history" && <KnowledgeHistoryView items={historyItems} patch={historyPatch} onOpen={hash => {
                const commit = historyItems.find(item => item.hash === hash);
                if (commit) void fileCommitPatch(currentPath, commit).then(setHistoryPatch).catch(reason => setError(String(reason)));
              }} />}
            </aside>
          </>
        )}
        {chatOpen && root && (
          <>
            <Splitter id="knowledge-chat-resize" orientation="vertical" size={chatWidth} min={260} max={640} invert
              label="Resize knowledge chat" onResize={setChatWidth} onReset={() => setChatWidth(DEFAULT_VAULT_WORKSPACE.chatWidth)} />
            <KnowledgeChatPanel
              root={root}
              width={chatWidth}
              visible={visible && vaultOpened}
              paneId={focusedPane}
              notePath={current?.path ?? null}
              noteText={current?.draft ?? null}
              notes={notes}
              openPaths={openPaths}
              agent={chatAgent}
              model={chatModel}
              session={chatSession}
              contextLimit={settings.contextLimit}
              ask={chatAsk}
              onAgent={setChatAgent}
              onModel={setChatModel}
              onSession={setChatSession}
              onClose={() => setChatOpen(false)}
              onBeforeSend={() => saveDirtyNotesAndWait()}
              onEdited={paths => { void refreshOpenFromDisk(paths); void refresh(paths); }}
              onOpen={(path, heading) => void openLinked(path, focusedRef.current, heading)}
              onSaveNote={(title, text) => void saveChatNote(title, text)}
            />
          </>
        )}
        {error && (
          <div id="knowledge-mode-error" role="alert" className="absolute inset-x-4 bottom-3 z-30 flex items-center justify-between rounded border border-red-900 bg-zinc-900 p-3 text-xs text-red-300">
            <span id="knowledge-mode-error-text">{error}</span>
            <button id="knowledge-error-close" type="button" aria-label="Dismiss" onClick={() => setError("")}>Dismiss</button>
          </div>
        )}
      </main>
      <KnowledgePalette
        open={Boolean(palette) && visible}
        mode={palette ?? "files"}
        items={paletteItems}
        onClose={() => setPalette(null)}
        onCreate={(query, newPane) => void createNote(query, newPane)}
        onAsk={askVault}
      />
      <KnowledgeSettingsDialog open={settingsOpen && visible} settings={settings} onChange={persistSettings} onClose={() => setSettingsOpen(false)} />
      <KnowledgePromptDialog
        open={Boolean(prompt) && visible}
        title={prompt?.title ?? ""}
        label={prompt?.label ?? ""}
        value={prompt?.value ?? ""}
        onSubmit={value => void submitPrompt(value)}
        onClose={() => setPrompt(null)}
      />
      <KnowledgeChoiceDialog
        open={templateOpen && visible}
        title="Insert template"
        items={templates.map(item => ({ id: item.path, label: item.name, detail: item.path }))}
        onPick={path => void insertTemplate(path)}
        onClose={() => setTemplateOpen(false)}
      />
      {visible && settings.hoverPreview && <KnowledgeHoverPreview target={hover} onOpen={path => { setHover(null); void open(path); }} />}
      {visible && <KnowledgeTabDragGhost />}
      {visible && !showStatusBar && <KnowledgeZoomKeys />}
      {visible && showStatusBar && <ChatModeStatusBar updates={updates} onOpenEditorSettings={onOpenEditorSettings} />}
    </div>
  );
}
