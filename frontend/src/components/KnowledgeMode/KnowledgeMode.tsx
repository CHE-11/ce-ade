import { Activity, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { browserAddress } from "@/lib/browser-address";
import { openAppLink } from "@/lib/open-link";
import { ArrowUpRight, FolderOpen, History, Link2, ListTree, PanelRightClose, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { confirm, open as openFolder } from "@tauri-apps/plugin-dialog";
import { fileName, joinPath, projectKey, relativeTo } from "@/lib/paths";
import { pickedFolderPath } from "@/lib/tree";
import { acquireProjectWatch } from "@/lib/project-watch";
import { deleteProjectPath, foldersPresent, indexedFiles, indexProject, renameProjectPath } from "@/lib/workbench-client";
import { readRecentVaults, rememberVault, vaultName } from "@/lib/knowledge-recent";
import { fileCommitPatch, fileHistory, vaultRunMark } from "@/lib/git-client";
import type { FileCommit } from "../../../../types/git";
import type { AppUpdates, Workspace } from "@/lib/use-git-ui";
import { ExplorerPanel } from "../Panels/ExplorerPanel/ExplorerPanel";
import { Splitter } from "../Splitter";
import { ChatModeStatusBar } from "../StatusBar/WorkbenchStatusBar";
import { panes, positions, resize, type Layout } from "@/lib/chat-panes";
import { eventBinding } from "@/lib/commands";
import { cn } from "@/lib/cn";
import { knowledgeEditor, lineAt, onlyOccurrence, type NoteRange } from "@/lib/knowledge-editors";
import { editingChat } from "@/lib/stores/knowledge-ai";
import {
  activateInLayout,
  applyKnowledgeTabDrop,
  closeInLayout,
  closeTabsInLayout,
  GRAPH_TAB,
  layoutPaths,
  openGraphInLayout,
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
  closeKnowledgeRailSide,
  DEFAULT_VAULT_SETTINGS,
  DEFAULT_VAULT_WORKSPACE,
  KNOWLEDGE_RAIL_VERSION,
  moveKnowledgeRailItem,
  openKnowledgeRailPanel,
  parseVaultSettings,
  toggleKnowledgeRailPanel,
  type KnowledgePanelView,
  type KnowledgeRailBand,
  type KnowledgeRailItem,
  type KnowledgeRailSide,
  type KnowledgeRailState,
  type KnowledgeRightView,
  type KnowledgeView,
  type VaultSettings,
  type VaultWorkspace,
} from "@/lib/knowledge-vault";
import { otherVaultFiles, type VaultNote } from "@/lib/knowledge-index";
import { aliasIndex, isVaultNote, linkUnlinkedMention, noteTitle, resolveWikiLink, safeNoteFileName, slashPath, wikiLinkAt } from "@/lib/knowledge-wiki";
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
import { VaultFiles } from "./VaultFiles";
import { wikiFiles } from "@/lib/knowledge-completion";
import { KnowledgePalette, type PaletteItem } from "./KnowledgePalette";
import { KnowledgeSettingsDialog } from "./KnowledgeSettingsDialog";
import { KnowledgeLinkDialog, OpenKnowledgeLink } from "./KnowledgeLinkDialog";
import { KnowledgeHoverPreview, noteHover, tagHover, type HoverTarget } from "./KnowledgeHoverPreview";
import { KnowledgeChoiceDialog, KnowledgePromptDialog } from "./KnowledgePromptDialog";
import { KnowledgeProperties } from "./KnowledgeProperties";
import { KnowledgeChatPanel, type KnowledgeAsk } from "./KnowledgeChatPanel";
import { KNOWLEDGE_PANEL_TITLES, KnowledgeActivityRail, KnowledgeRailDragGhost } from "./KnowledgeActivityRail";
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

function defaultRails(): KnowledgeRailState {
  return {
    left: {
      open: DEFAULT_VAULT_WORKSPACE.leftOpen,
      active: DEFAULT_VAULT_WORKSPACE.leftView === "vault" ? "files" : DEFAULT_VAULT_WORKSPACE.leftView,
      order: [...DEFAULT_VAULT_WORKSPACE.leftOrder],
      topCount: DEFAULT_VAULT_WORKSPACE.leftTopCount,
    },
    right: {
      open: DEFAULT_VAULT_WORKSPACE.rightPanelOpen,
      active: DEFAULT_VAULT_WORKSPACE.rightPanelView,
      order: [...DEFAULT_VAULT_WORKSPACE.rightOrder],
      topCount: DEFAULT_VAULT_WORKSPACE.rightTopCount,
    },
  };
}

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

/** Recent vaults to offer in the empty pane and the command palette. */
const RECENT_SHOWN = 5;

/** All five labels need about 21rem, so the tabs show icons in a narrower inspector. */
const INSPECTOR_VIEWS: { view: KnowledgeRightView; label: string; icon: LucideIcon }[] = [
  { view: "backlinks", label: "Backlinks", icon: Link2 },
  { view: "outline", label: "Outline", icon: ListTree },
  { view: "outgoing", label: "Outgoing", icon: ArrowUpRight },
  { view: "properties", label: "Properties", icon: SlidersHorizontal },
  { view: "history", label: "History", icon: History },
];

export function KnowledgeMode({ visible, root, files, fileNonce, commandNonce, workspace, showStatusBar, updates, onOpenEditorSettings, onRootChange }: Props) {
  const [sidebar, setSidebar] = useState(DEFAULT_VAULT_WORKSPACE.sidebar);
  const [rightWidth, setRightWidth] = useState(DEFAULT_VAULT_WORKSPACE.rightWidth);
  const [rightPanelWidth, setRightPanelWidth] = useState(DEFAULT_VAULT_WORKSPACE.rightPanelWidth);
  const [rails, setRails] = useState<KnowledgeRailState>(defaultRails);
  const [rightOpen, setRightOpen] = useState(true);
  const [rightView, setRightView] = useState<KnowledgeRightView>("backlinks");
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
  const [recentVaults, setRecentVaults] = useState(readRecentVaults);
  /** True until the last vault has been checked, so the pane does not ask for a folder first. */
  const [restoring, setRestoring] = useState(recentVaults.length > 0);
  const [missingVault, setMissingVault] = useState("");
  const [palette, setPalette] = useState<"files" | "commands" | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  useEffect(() => { setLinkUrl(null); }, [root, visible]);
  const openExternalLink = useCallback(async (href: string) => {
    const url = /^https?:\/\//i.test(href) && browserAddress(href);
    if (!url) throw new Error("Invalid or unsupported web link.");
    if (settings.externalLinkTarget === "modal") setLinkUrl(url);
    else await openAppLink(url, "default");
  }, [settings.externalLinkTarget]);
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
  const graphActive = currentPane.active === GRAPH_TAB;
  const currentPath = graphActive ? "" : currentPane.active;
  const current = docs.find(doc => doc.path === currentPath);
  const currentNote = notes.find(note => projectKey(note.absolute) === projectKey(currentPath)) ?? null;
  const graphNote = useRef("");
  useEffect(() => {
    if (currentNote) graphNote.current = currentNote.absolute;
  }, [currentNote]);
  const explorerRoot = root ?? "";
  const openPaths = useMemo(() => layoutPaths(layout).flatMap(path => relativeTo(explorerRoot, path) || []), [layout, explorerRoot]);
  const unsaved = useMemo(() => docs.flatMap(doc => {
    if (!knowledgeDirty(doc)) return [];
    const relative = relativeTo(explorerRoot, doc.path);
    return relative ? [slashPath(relative)] : [];
  }), [docs, explorerRoot]);

  const trashShowing = (rails.left.open && rails.left.active === "trash") || (rails.right.open && rails.right.active === "trash");
  const recoveryShowing = (rails.left.open && rails.left.active === "recovery") || (rails.right.open && rails.right.active === "recovery");
  const chatShowing = (rails.left.open && rails.left.active === "chat") || (rails.right.open && rails.right.active === "chat");

  function openPanelView(view: KnowledgePanelView) {
    setRails(current => openKnowledgeRailPanel(current, view));
  }

  function openGraph(local?: boolean, paneId = focusedRef.current) {
    const tree = layoutRef.current;
    const previous = paneById(tree, paneId).active;
    if (previous && previous !== GRAPH_TAB && settingsRef.current.autoSave === "onFocusChange") void save(previous);
    const target = openGraphInLayout(tree, paneId);
    if (local !== undefined) setGraphLocal(local);
    layoutRef.current = target.layout;
    setLayout(target.layout);
    setFocusedPane(target.paneId);
    recordNav(target.paneId, GRAPH_TAB);
  }

  function activateRailItem(item: KnowledgeRailItem) {
    if (item === "graph") return openGraph();
    if (item === "commands") {
      setPalette("commands");
      return;
    }
    setRails(current => toggleKnowledgeRailPanel(current, item));
  }

  function moveRailItem(item: KnowledgeRailItem, side: KnowledgeRailSide, index?: number, band?: KnowledgeRailBand) {
    setRails(current => moveKnowledgeRailItem(current, item, side, index, band));
  }

  /** Tells a running AI edit which notes you changed yourself, so undoing it keeps them. */
  async function markYours(paths: string[]) {
    if (root && paths.length && editingChat(root)) await vaultRunMark(root, paths);
  }

  // Opens the last vault again when Knowledge mode starts without a folder.
  useEffect(() => {
    if (!visible || root || !restoring) return;
    let currentCheck = true;
    const [last, ...older] = readRecentVaults();
    void (async () => {
      if (!last) return;
      const [found] = await foldersPresent([last]);
      if (!currentCheck) return;
      if (found) return onRootChange?.(last);
      setMissingVault(last);
      const present = await foldersPresent(older);
      if (currentCheck) setRecentVaults(older.filter((_, index) => present[index]));
    })().catch(reason => {
      if (currentCheck) setError(String(reason));
    }).finally(() => {
      if (currentCheck) setRestoring(false);
    });
    return () => { currentCheck = false; };
  }, [visible, root, restoring]);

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
      setRightPanelWidth(vault.workspace.rightPanelWidth);
      setRails({
        left: {
          open: vault.workspace.leftOpen,
          active: vault.workspace.leftView === "vault" ? "files" : vault.workspace.leftView,
          order: [...vault.workspace.leftOrder],
          topCount: vault.workspace.leftTopCount,
        },
        right: {
          open: vault.workspace.rightPanelOpen,
          active: vault.workspace.rightPanelView,
          order: [...vault.workspace.rightOrder],
          topCount: vault.workspace.rightTopCount,
        },
      });
      setRightOpen(vault.workspace.rightOpen);
      setRightView(vault.workspace.rightView);
      setChatAgent(vault.workspace.chatAgent);
      setChatModel(vault.workspace.chatModel);
      setChatSession(vault.workspace.chatSession);
      setChatAsk(null);
      setPendingAsk(null);
      graphNote.current = layoutPaths(vault.workspace.layout).find(isVaultNote) ?? "";
      setGraphLocal(false);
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
      setRecentVaults(rememberVault(root));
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
        leftOpen: rails.left.open,
        rightOpen,
        leftView: rails.left.active ?? "files",
        rightView,
        railVersion: KNOWLEDGE_RAIL_VERSION,
        leftOrder: rails.left.order,
        leftTopCount: rails.left.topCount,
        rightOrder: rails.right.order,
        rightTopCount: rails.right.topCount,
        rightPanelOpen: rails.right.open,
        rightPanelView: rails.right.active,
        rightPanelWidth,
        focusedPane,
        layout,
        views,
        chatOpen: chatShowing,
        chatWidth: rightPanelWidth,
        chatAgent,
        chatModel,
        chatSession,
      };
      void saveVaultWorkspace(root, workspaceState, workspaceMtime.current).then(result => {
        workspaceMtime.current = result.mtimeMs;
      }).catch(reason => setError(String(reason)));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [visible, root, sidebar, rightWidth, rightPanelWidth, rails, rightOpen, rightView, focusedPane, layout, views, chatShowing, chatAgent, chatModel, chatSession]);

  useEffect(() => {
    if (!root || !trashShowing) return;
    void listTrash(root, settings.trashFolder).then(setTrashItems).catch(reason => setError(String(reason)));
  }, [root, trashShowing, settings.trashFolder, notes]);

  useEffect(() => {
    if (!root || !recoveryShowing || !currentNote) {
      if (!recoveryShowing) return;
      setRecoveryItems([]);
      return;
    }
    void listNoteSnapshots(root, currentNote.path).then(setRecoveryItems).catch(reason => setError(String(reason)));
  }, [root, recoveryShowing, currentNote]);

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
      if (moved.entry.path === GRAPH_TAB) openGraph(undefined, moved.entry.paneId);
      else await open(moved.entry.path, layoutRef.current, moved.entry.paneId);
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

  async function confirmVaultChange() {
    return !docsRef.current.some(knowledgeDirty) || await confirm("Discard unsaved notes and open another vault?");
  }

  async function openRecentVault(path: string) {
    try {
      const [found] = await foldersPresent([path]);
      if (!found) {
        setRecentVaults(current => current.filter(item => item !== path));
        setError("Could not find the vault folder " + path + ".");
        return;
      }
      if (await confirmVaultChange()) onRootChange?.(path);
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function openVault() {
    if (!await confirmVaultChange()) return;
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
    if (vaultFiles.paths.includes(link.target)) return open(joinPath(root, link.target));
    const resolved = resolveWikiLink(relativeTo(root, doc.path) ?? doc.path, link.target, notesRef.current.map(note => note.path), aliasIndex(notesRef.current));
    if (resolved) await open(joinPath(root, resolved));
    else if (settingsRef.current.createMissingNotes) await createNote(link.target);
    else setError("Note not found: " + link.target);
  }

  function persistSettings(next: VaultSettings) {
    const parsed = parseVaultSettings(next);
    const showBacklinksChanged = parsed.showBacklinks !== settingsRef.current.showBacklinks;
    setSettings(parsed);
    settingsRef.current = parsed;
    if (showBacklinksChanged) setRightOpen(parsed.showBacklinks);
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
      openPanelView("tags");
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
    if (!chatShowing) {
      setRails(current => openKnowledgeRailPanel(current, "chat"));
      return;
    }
    setChatAsk(current => ({ text: pendingAsk, nonce: (current?.nonce ?? 0) + 1 }));
    setPendingAsk(null);
  }, [pendingAsk, chatShowing]);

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

  const [extraFiles, setExtraFiles] = useState<{ root: string; paths: string[] } | null>(null);
  useEffect(() => {
    if (!visible || !root || !vaultOpened) {
      setExtraFiles(null);
      return;
    }
    let current = true;
    void indexedFiles(root).then(paths => {
      if (current) setExtraFiles({ root, paths: otherVaultFiles(paths, settings.trashFolder) });
    }).catch(reason => {
      if (!current) return;
      setExtraFiles({ root, paths: [] });
      setError("Could not search other vault files. " + String(reason));
    });
    return () => { current = false; };
  }, [visible, root, vaultOpened, revision, settings.trashFolder]);

  const vaultFiles = useMemo(() => {
    const paths = root && extraFiles?.root === root ? extraFiles.paths : [];
    return { root: root ?? "", paths, matches: wikiFiles(notes, paths), revision };
  }, [root, notes, extraFiles, revision]);

  const paletteItems = useMemo<PaletteItem[]>(() => {
    const commands: PaletteItem[] = [
      { id: "new-note", label: "New note", group: "Commands", detail: "Ctrl+N", run: () => void createNote() },
      { id: "unique-note", label: "Create unique note", group: "Commands", run: () => void createUnique() },
      { id: "random-note", label: "Open random note", group: "Commands", run: () => void openRandom() },
      { id: "insert-template", label: "Insert template", group: "Commands", run: () => void openTemplates() },
      { id: "quick-switcher", label: "Quick switcher", group: "Commands", detail: "Ctrl+P", run: () => setPalette("files") },
      { id: "nav-back", label: "Navigate back", group: "Commands", detail: "Alt+Left", run: () => void goNav(-1) },
      { id: "nav-forward", label: "Navigate forward", group: "Commands", detail: "Alt+Right", run: () => void goNav(1) },
      { id: "toggle-reading", label: "Toggle reading view", group: "Commands", detail: "Ctrl+E", run: () => cycleView() },
      { id: "split-right", label: "Split right", group: "Commands", detail: "Ctrl+\\", run: () => setLayout(splitLayout(layoutRef.current, focusedRef.current, "right")) },
      { id: "split-down", label: "Split down", group: "Commands", run: () => setLayout(splitLayout(layoutRef.current, focusedRef.current, "down")) },
      { id: "follow-link", label: "Follow wiki link under cursor", group: "Commands", run: () => void followLink() },
      { id: "format-table", label: "Format table", group: "Commands", run: () => editLine(formatMarkdownTable) },
      { id: "extract-note", label: "Extract selection to note", group: "Commands", run: () => startExtract() },
      { id: "merge-note", label: "Merge note into current", group: "Commands", run: () => setPrompt({ kind: "merge", title: "Merge note", label: "Note to merge", value: "" }) },
      { id: "split-note", label: "Split note by headings", group: "Commands", run: () => void splitCurrent() },
      { id: "rename-note", label: "Rename note", group: "Commands", run: () => setPrompt({ kind: "rename", title: "Rename note", label: "New name", value: currentNote?.title ?? "" }) },
      { id: "rename-tag", label: "Rename or merge tag", group: "Commands", run: () => setPrompt({ kind: "tag-from", title: "Rename tag", label: "Current tag", value: "" }) },
      { id: "trash-note", label: "Move note to trash", group: "Commands", run: () => void trashCurrent() },
      { id: "show-search", label: "Search notes", group: "Commands", run: () => openPanelView("search") },
      { id: "show-graph", label: "Open graph", group: "Commands", run: () => openGraph(false) },
      { id: "show-local-graph", label: "Open local graph", group: "Commands", run: () => openGraph(true) },
      { id: "show-dataview", label: "Open Dataview", group: "Commands", run: () => openPanelView("dataview") },
      { id: "show-bases", label: "Open Bases", group: "Commands", run: () => openPanelView("bases") },
      { id: "show-broken", label: "Show broken links", group: "Commands", run: () => openPanelView("broken") },
      { id: "show-orphans", label: "Show orphan notes", group: "Commands", run: () => openPanelView("orphans") },
      { id: "show-trash", label: "Open trash", group: "Commands", run: () => openPanelView("trash") },
      { id: "show-recovery", label: "Open file recovery", group: "Commands", run: () => openPanelView("recovery") },
      { id: "show-agent", label: "Open agent", group: "Commands", run: () => openPanelView("chat") },
      { id: "show-history", label: "Show git history", group: "Commands", run: () => { setRightOpen(true); setRightView("history"); } },
      { id: "open-vault", label: "Open vault", group: "Commands", run: () => void openVault() },
      ...recentVaults.filter(path => projectKey(path) !== projectKey(root ?? "")).slice(0, RECENT_SHOWN).map(path => ({
        id: "open-recent-vault:" + path, label: "Open recent vault: " + vaultName(path), group: "Commands", detail: path, run: () => void openRecentVault(path),
      })),
      { id: "vault-settings", label: "Vault settings", group: "Commands", run: () => openKnowledgeSettings() },
      { id: "save-note", label: "Save note", group: "Commands", detail: "Ctrl+S", run: () => {
        const path = paneById(layoutRef.current, focusedRef.current).active;
        if (path) void save(path);
      } },
    ];
    function fileItem(path: string, absolute: string, label: string): PaletteItem {
      return {
        id: path, label, detail: path, group: "Files",
        run: options => void (options?.newPane ? openInNewPane(absolute) : open(absolute)),
      };
    }
    const files = notes.map(note => fileItem(note.path, note.absolute,
      settings.showAliases && note.aliases[0] ? note.title + " · " + note.aliases[0] : note.title));
    if (palette === "files" && root && extraFiles?.root === root) {
      for (const path of extraFiles.paths) files.push(fileItem(path, joinPath(root, path), fileName(path)));
    }
    return [...files, ...commands];
  }, [notes, settings.showAliases, currentNote, root, extraFiles, palette, recentVaults]);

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
      if (event.defaultPrevented || event.isComposing || settingsOpen || linkUrl) return;
      const pressed = eventBinding(event);
      const run = (action: () => void) => { event.preventDefault(); event.stopPropagation(); action(); };
      if (!pressed) {
        if ((event.ctrlKey || event.metaKey) && (event.key === "[" || event.code === "BracketLeft")) run(() => void goNav(-1));
        else if ((event.ctrlKey || event.metaKey) && (event.key === "]" || event.code === "BracketRight")) run(() => void goNav(1));
        return;
      }
      if (pressed === "Mod+P" || pressed === "Mod+O") run(() => setPalette("files"));
      else if (pressed === "Mod+Shift+P") run(() => setPalette("commands"));
      else if (pressed === "Mod+N") run(() => void createNote());
      else if (pressed === "Mod+E") run(() => cycleView());
      else if (pressed === "Mod+Backslash") run(() => setLayout(splitLayout(layoutRef.current, focusedRef.current, "right")));
      else if (pressed === "Mod+Shift+F") run(() => openPanelView("search"));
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
  }, [visible, palette, settingsOpen, linkUrl, vaultFiles.paths]);

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || linkUrl) return;
      if (eventBinding(event) !== "Mod+S") return;
      event.preventDefault();
      event.stopPropagation();
      const path = paneById(layoutRef.current, focusedRef.current).active;
      if (path) void save(path);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [visible, linkUrl]);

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

  function renderSidePanelContent(side: KnowledgeRailSide, view: KnowledgePanelView) {
    if (view === "chat") {
      if (!root) {
        return (
          <>
            <div id={`knowledge-${side}-title`} className="flex h-9 items-center justify-between border-b border-zinc-800 px-3 text-xs text-zinc-400">
              <span id={`knowledge-${side}-title-text`}>{KNOWLEDGE_PANEL_TITLES[view]}</span>
            </div>
            <p id="knowledge-chat-empty-vault" className="p-3 text-xs text-zinc-400">Open a vault folder to chat with your notes.</p>
          </>
        );
      }
      return (
        <KnowledgeChatPanel
          embedded
          root={root}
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
          onClose={() => setRails(current => closeKnowledgeRailSide(current, side))}
          onBeforeSend={() => saveDirtyNotesAndWait()}
          onEdited={paths => { void refreshOpenFromDisk(paths); void refresh(paths); }}
          onOpen={(path, heading) => void openLinked(path, focusedRef.current, heading)}
          onSaveNote={(title, text) => void saveChatNote(title, text)}
        />
      );
    }
    const headerId = side === "left" ? "knowledge-left-title" : "knowledge-right-panel-title";
    return (
      <>
        <div id={headerId} className="flex h-9 items-center justify-between border-b border-zinc-800 px-3 text-xs text-zinc-400">
          {view === "files" ? (
            <button id="knowledge-open-vault" type="button" title="Open vault" aria-label="Open vault" className="flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 text-xs text-zinc-300 hover:bg-zinc-800 hover:text-white" onClick={() => void openVault()}>
              <FolderOpen id="knowledge-open-vault-icon" size={14} strokeWidth={1.75} />
              <span id="knowledge-open-vault-label">Open vault</span>
            </button>
          ) : (
            <span id={headerId + "-text"}>{KNOWLEDGE_PANEL_TITLES[view]}</span>
          )}
          {indexing && <span id={`knowledge-${side}-index-status`} className="text-[11px] text-zinc-500">Indexing</span>}
        </div>
        {view === "files" && (explorerRoot ? (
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
        {view === "search" && <KnowledgeSearchView root={explorerRoot} notes={notes} unsaved={unsaved} current={currentNote?.path ?? null} revision={revision} onOpen={(path, heading) => void openLinked(path, focusedRef.current, heading)} onAsk={askVault} onHover={hoverNote} />}
        {view === "tags" && <KnowledgeTagsView notes={notes} onOpen={path => void open(path)} onHoverTag={hoverTag} />}
        {view === "dataview" && (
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
        {view === "bases" && <KnowledgeBasesView notes={notes} onOpen={path => void open(path)} onChangeNote={(path, text) => void writeNote(path, text)} />}
        {view === "broken" && <KnowledgeBrokenView notes={notes} onOpen={path => void open(path)} />}
        {view === "orphans" && <KnowledgeOrphansView notes={notes} onOpen={path => void open(path)} />}
        {view === "trash" && <KnowledgeTrashView items={trashItems} onRestore={path => {
          if (!root) return;
          void restoreTrashNote(root, path).then(restored => refresh([restored])).catch(reason => setError(String(reason)));
        }} />}
        {view === "recovery" && <KnowledgeRecoveryView items={recoveryItems} onRestore={path => {
          if (!root || !current) return;
          void readVaultText(root, path).then(text => update(current.path, { draft: text })).catch(reason => setError(String(reason)));
        }} />}
      </>
    );
  }

  return (
    <div id="knowledge-mode" className={visible ? "flex min-h-0 flex-1 flex-col" : "hidden"} inert={!visible}>
      <OpenKnowledgeLink.Provider value={openExternalLink}>
      <VaultFiles.Provider value={vaultFiles}>
      <main id="knowledge-workspace" className="relative flex min-h-0 flex-1">
        <KnowledgeActivityRail
          side="left"
          slot={rails.left}
          graphActive={graphActive}
          visible={visible}
          inspectorOpen={rightOpen}
          settingsOpen={settingsOpen}
          onActivateItem={activateRailItem}
          onMoveItem={moveRailItem}
          onToggleInspector={() => setRightOpen(open => !open)}
          onOpenSettings={openKnowledgeSettings}
        />
        {rails.left.open && rails.left.active && (
          <>
            <aside id="knowledge-explorer" aria-label={KNOWLEDGE_PANEL_TITLES[rails.left.active]} style={{ width: sidebar }} className="flex min-w-0 shrink-0 flex-col overflow-hidden bg-chrome">
              {renderSidePanelContent("left", rails.left.active)}
            </aside>
            <Splitter id="knowledge-explorer-resize" orientation="vertical" size={sidebar} min={164} max={640}
              label="Resize knowledge sidebar" onResize={setSidebar} onReset={() => setSidebar(DEFAULT_VAULT_WORKSPACE.sidebar)} />
          </>
        )}
        <section id="knowledge-editor-pane" className="relative flex min-w-0 flex-1 flex-col">
          {[...boxes.groups.entries()].map(([pane, box]) => {
            const paneDoc = docs.find(doc => doc.path === pane.active);
            const showingGraph = pane.active === GRAPH_TAB;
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
                  paths={pane.tabs}
                  docs={docs}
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
                {pane.tabs.includes(GRAPH_TAB) && (
                  <Activity mode={showingGraph ? "visible" : "hidden"}>
                    <KnowledgeGraphView
                      notes={notes}
                      active={graphNote.current}
                      local={graphLocal}
                      setLocal={setGraphLocal}
                      onOpen={path => void open(path, layoutRef.current, pane.id)}
                    />
                  </Activity>
                )}
                {showingGraph ? null : paneDoc ? (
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
                ) : !root && restoring ? (
                  <p id={"knowledge-vault-restoring-" + pane.id} role="status" className="m-auto px-4 text-sm text-zinc-400">Opening vault…</p>
                ) : !root ? (
                  <div id={"knowledge-vault-empty-" + pane.id} className="m-auto flex max-w-full flex-col items-center gap-3 px-4 text-center">
                    <p id={"knowledge-vault-empty-text-" + pane.id} className="max-w-full text-sm wrap-anywhere text-zinc-400">
                      {missingVault ? "Could not find your last vault, " + missingVault + ". Open another folder to continue." : "Open a vault folder to browse and edit notes."}
                    </p>
                    <button
                      id={"knowledge-vault-empty-open-" + pane.id}
                      type="button"
                      className="flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-sky-500"
                      onClick={() => void openVault()}
                    >
                      <FolderOpen id={"knowledge-vault-empty-open-icon-" + pane.id} size={14} strokeWidth={1.75} />
                      <span id={"knowledge-vault-empty-open-label-" + pane.id}>Open vault</span>
                    </button>
                    {recentVaults.length > 0 && (
                      <div id={"knowledge-vault-recent-" + pane.id} role="group" aria-labelledby={"knowledge-vault-recent-title-" + pane.id} className="mt-2 flex w-72 max-w-full flex-col text-left">
                        <span id={"knowledge-vault-recent-title-" + pane.id} className="px-2 pb-1 text-xs font-medium text-zinc-400">Recent vaults</span>
                        {recentVaults.slice(0, RECENT_SHOWN).map((path, index) => (
                          <button
                            id={"knowledge-vault-recent-" + pane.id + "-" + index}
                            key={path}
                            type="button"
                            title={path}
                            className="flex min-w-0 flex-col rounded px-2 py-1 text-left hover:bg-zinc-800 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-500"
                            onClick={() => void openRecentVault(path)}
                          >
                            <span id={"knowledge-vault-recent-name-" + pane.id + "-" + index} className="truncate text-xs text-zinc-100">{vaultName(path)}</span>
                            <span id={"knowledge-vault-recent-path-" + pane.id + "-" + index} className="truncate text-xs text-zinc-400">{path}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <p id={"knowledge-editor-empty-" + pane.id} className="m-auto text-sm text-zinc-400">Press Ctrl+P to search vault files.</p>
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
        {rightOpen && (
          <>
            <Splitter id="knowledge-right-resize" orientation="vertical" size={rightWidth} min={180} max={420} invert
              label="Resize knowledge inspector" onResize={setRightWidth} onReset={() => setRightWidth(240)} />
            <aside id="knowledge-inspector" aria-label="Note inspector" style={{ width: rightWidth }} className="flex min-w-0 shrink-0 flex-col overflow-hidden border-l border-zinc-800 bg-chrome">
              <div id="knowledge-right-header" className="flex h-9 items-center border-b border-zinc-800 pr-1.5 pl-2">
                <div id="knowledge-right-tabs" className="@container knowledge-tabs-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden">
                  {INSPECTOR_VIEWS.map(({ view, label, icon: Icon }) => (
                    <button id={"knowledge-right-" + view} key={view} type="button" title={label} aria-label={label} aria-pressed={rightView === view}
                      className={cn(
                        "inline-flex size-6 shrink-0 items-center justify-center rounded text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-400 @min-[21.5rem]:w-auto @min-[21.5rem]:px-2",
                        rightView === view ? "bg-zinc-800 text-white" : "text-zinc-400 hover:bg-zinc-800",
                      )}
                      onClick={() => setRightView(view)}>
                      <Icon id={"knowledge-right-" + view + "-icon"} size={14} aria-hidden="true" className="shrink-0 @min-[21.5rem]:hidden" />
                      <span id={"knowledge-right-" + view + "-label"} className="hidden @min-[21.5rem]:inline">{label}</span>
                    </button>
                  ))}
                </div>
                <button
                  id="knowledge-inspector-collapse"
                  type="button"
                  title="Collapse inspector"
                  aria-label="Collapse inspector"
                  className="ml-1 inline-flex size-6 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-400"
                  onClick={() => {
                    setRightOpen(false);
                    requestAnimationFrame(() => document.getElementById("knowledge-toggle-inspector")?.focus());
                  }}
                >
                  <PanelRightClose id="knowledge-inspector-collapse-icon" size={14} aria-hidden="true" />
                </button>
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
        {rails.right.open && rails.right.active && (
          <>
            <Splitter id="knowledge-right-panel-resize" orientation="vertical" size={rightPanelWidth} min={220} max={640} invert
              label="Resize right sidebar" onResize={setRightPanelWidth} onReset={() => setRightPanelWidth(DEFAULT_VAULT_WORKSPACE.rightPanelWidth)} />
            <aside id="knowledge-right-panel" aria-label={KNOWLEDGE_PANEL_TITLES[rails.right.active]} style={{ width: rightPanelWidth }} className="flex min-w-0 shrink-0 flex-col overflow-hidden border-l border-zinc-800 bg-chrome">
              {renderSidePanelContent("right", rails.right.active)}
            </aside>
          </>
        )}
        <KnowledgeActivityRail
          side="right"
          slot={rails.right}
          graphActive={graphActive}
          visible={visible}
          inspectorOpen={rightOpen}
          settingsOpen={settingsOpen}
          onActivateItem={activateRailItem}
          onMoveItem={moveRailItem}
          onToggleInspector={() => setRightOpen(open => !open)}
          onOpenSettings={openKnowledgeSettings}
        />
        {error && (
          <div id="knowledge-mode-error" role="alert" className="absolute inset-x-4 bottom-3 z-30 flex items-center justify-between rounded border border-red-900 bg-zinc-900 p-3 text-xs text-red-300">
            <span id="knowledge-mode-error-text">{error}</span>
            <button id="knowledge-error-close" type="button" aria-label="Dismiss" onClick={() => setError("")}>Dismiss</button>
          </div>
        )}
      </main>
      </VaultFiles.Provider>
      </OpenKnowledgeLink.Provider>
      {visible && linkUrl && <KnowledgeLinkDialog url={linkUrl} onClose={() => setLinkUrl(null)} />}
      <KnowledgePalette
        open={Boolean(palette) && visible}
        mode={palette ?? "files"}
        items={paletteItems}
        loadingFiles={palette === "files" && !!root && extraFiles?.root !== root}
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
      {visible && <KnowledgeRailDragGhost />}
      {visible && !showStatusBar && <KnowledgeZoomKeys />}
      {visible && showStatusBar && <ChatModeStatusBar updates={updates} onOpenEditorSettings={onOpenEditorSettings} />}
    </div>
  );
}
