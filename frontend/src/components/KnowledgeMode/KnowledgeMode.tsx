import { Activity, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { browserAddress } from "@/lib/browser-address";
import { openAppLink } from "@/lib/open-link";
import { Eye, EyeOff, X } from "lucide-react";
import { confirm, open as openFolder } from "@tauri-apps/plugin-dialog";
import { type MoveOpenFiles, fileName, joinPath, movedPaths, projectKey, relativeTo, removedPaths } from "@/lib/paths";
import { pickedFolderPath } from "@/lib/tree";
import { acquireProjectWatch } from "@/lib/project-watch";
import { createFolder, deleteProjectPath, foldersPresent, indexedFiles, indexProject, renameProjectPath } from "@/lib/workbench-client";
import { readRecentVaults, rememberVault, vaultName } from "@/lib/knowledge-recent";
import { vaultRunMark } from "@/lib/git-client";
import type { AppUpdates, Workspace } from "@/lib/use-git-ui";
import { ExplorerHeaderButton, ExplorerPanel } from "../Panels/ExplorerPanel/ExplorerPanel";
import { Splitter } from "../Splitter";
import { ChatModeStatusBar } from "../StatusBar/WorkbenchStatusBar";
import { panes, positions, resize, type Layout } from "@/lib/chat-panes";
import { isShortcutCapture } from "@/lib/commands";
import { knowledgeKey, knowledgeShortcutAction, knowledgeShortcutLabel } from "@/lib/knowledge-shortcuts";
import { cn } from "@/lib/cn";
import { attachmentInsertion } from "@/lib/knowledge-images";
import { knowledgeEditor, lineAt, onlyOccurrence, type NoteRange } from "@/lib/knowledge-editors";
import { editingChat } from "@/lib/stores/knowledge-ai";
import { useSettings } from "@/lib/stores/settings";
import {
  activateInLayout,
  applyKnowledgeTabDrop,
  closeInLayout,
  closeTabsInLayout,
  GRAPH_TAB,
  isVirtualTab,
  replaceActiveTab,
  tabTag,
  tagTab,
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
import { scaleByZoom, useFontZoom, useZoomLevel } from "@/lib/zoom";
import { knowledgeFonts, knowledgeSidebarMetrics } from "./knowledge-settings";
import type { TabDropZone } from "@/lib/tab-drag";
import {
  createUniqueVaultNote,
  createVaultNote,
  ensureVault,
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
  saveWithRecovery,
  writeVaultNote,
  type SavedQuery,
} from "@/lib/knowledge-vault-io";
import {
  closeKnowledgeRailSide,
  knowledgeSideOf,
  DEFAULT_VAULT_SETTINGS,
  DEFAULT_VAULT_WORKSPACE,
  KNOWLEDGE_RAIL_VERSION,
  moveKnowledgeRailItem,
  openKnowledgeRailPanel,
  parseVaultSettings,
  toggleKnowledgeRailPanel,
  type KnowledgePanelView,
  type KnowledgeRailBand,
  type KnowledgeRailEntry,
  type KnowledgeRailItem,
  type KnowledgeRailSide,
  type KnowledgeRailState,
  type KnowledgeView,
  type VaultSettings,
  type VaultWorkspace,
} from "@/lib/knowledge-vault";
import { otherVaultFiles } from "@/lib/knowledge-index";
import type { KnowledgePath } from "@/lib/knowledge-mentions";
import { aliasIndex, isVaultNote, linkUnlinkedMention, noteTitle, parseFrontmatter, resolveWikiLink, safeNoteFileName, slashPath, wikiLinkAt } from "@/lib/knowledge-wiki";
import { bindKnowledgeMouseNav, emptyNav, moveNav, pushNav, rewriteNavPaths, type KnowledgeNav } from "@/lib/knowledge-nav";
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
import { KnowledgePalette, type KnowledgePaletteMode, type PaletteItem } from "./KnowledgePalette";
import { KnowledgeSettingsDialog } from "./KnowledgeSettingsDialog";
import { KnowledgeVaultDialog } from "./KnowledgeVaultDialog";
import { KnowledgeLinkDialog, OpenKnowledgeLink } from "./KnowledgeLinkDialog";
import { KnowledgeHoverPreview, type HoverHandler, type HoverTarget } from "./KnowledgeHoverPreview";
import { KnowledgeChoiceDialog, KnowledgePromptDialog } from "./KnowledgePromptDialog";
import { KnowledgeProperties } from "./KnowledgeProperties";
import { KnowledgeChatPanel, type KnowledgeAsk } from "./KnowledgeChatPanel";
import { KNOWLEDGE_PANEL_TITLES, KNOWLEDGE_RAIL_META, KnowledgeActivityRail, KnowledgeRailDragGhost } from "./KnowledgeActivityRail";
import { useVault } from "./useVault";
import {
  KnowledgeBacklinksView,
  KnowledgeBrokenView,
  KnowledgeDataviewPanel,
  KnowledgeGraphView,
  KnowledgeOrphansView,
  KnowledgeOutlineView,
  KnowledgeOutgoingView,
  KnowledgeRecoveryView,
  KnowledgeSearchView,
  KnowledgeTagsView,
  KnowledgeTagResults,
  KnowledgeTrashView,
} from "./KnowledgeSideViews";

type Props = {
  confirmChange: React.Ref<() => Promise<boolean>>;
  visible: boolean;
  root?: string | null;
  files?: string[];
  fileNonce?: number;
  palette: KnowledgePaletteMode | null;
  setPalette: (mode: KnowledgePaletteMode | null) => void;
  workspace: Workspace;
  showStatusBar: boolean;
  updates: AppUpdates;
  onOpenEditorSettings: () => void;
  onRootChange: (root: string | undefined) => void;
  onShortcutsChange: (shortcuts: VaultSettings["shortcuts"]) => void;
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
    hidden: [],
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

/** Recent vaults to offer in the vault picker and the command palette. */
const RECENT_SHOWN = 5;

function previewScroller(paneId: string) {
  const id = "knowledge-preview-" + paneId;
  return document.getElementById(id + "-live") ?? document.getElementById(id);
}

export function KnowledgeMode({ confirmChange, visible, root, files, fileNonce, palette, setPalette, workspace, showStatusBar, updates, onOpenEditorSettings, onRootChange, onShortcutsChange }: Props) {
  const [sidebar, setSidebar] = useState(DEFAULT_VAULT_WORKSPACE.sidebar);
  const [rightPanelWidth, setRightPanelWidth] = useState(DEFAULT_VAULT_WORKSPACE.rightPanelWidth);
  const [rails, setRails] = useState<KnowledgeRailState>(defaultRails);
  const [chatAgent, setChatAgent] = useState(DEFAULT_VAULT_WORKSPACE.chatAgent);
  const [chatModel, setChatModel] = useState(DEFAULT_VAULT_WORKSPACE.chatModel);
  const [chatSession, setChatSession] = useState(DEFAULT_VAULT_WORKSPACE.chatSession);
  const [chatAsk, setChatAsk] = useState<KnowledgeAsk | null>(null);
  const [pendingAsk, setPendingAsk] = useState<string | KnowledgePath[] | null>(null);
  const [docs, setDocs] = useState<KnowledgeDocument[]>([]);
  const [layout, setLayout] = useState<Layout>(DEFAULT_VAULT_WORKSPACE.layout);
  const [focusedPane, setFocusedPane] = useState(DEFAULT_VAULT_WORKSPACE.focusedPane);
  const [views, setViews] = useState<Record<string, KnowledgeView>>({});
  const zoom = useZoomLevel();
  const [settings, setSettings] = useState<VaultSettings>(DEFAULT_VAULT_SETTINGS);
  const [error, setError] = useState("");
  const [recentVaults, setRecentVaults] = useState(readRecentVaults);
  const [restoring, setRestoring] = useState(!root && recentVaults.length > 0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  useEffect(() => { setLinkUrl(null); }, [root, visible]);
  const openExternalLink = useCallback(async (href: string) => {
    const url = /^https?:\/\//i.test(href) && browserAddress(href);
    if (!url) throw new Error("Invalid or unsupported web link.");
    if (settings.externalLinkTarget === "modal") setLinkUrl(url);
    else await openAppLink(url, "default");
  }, [settings.externalLinkTarget]);
  const editorPane = useRef<HTMLElement>(null);
  const [hover, setHover] = useState<HoverTarget | null>(null);
  const [activeTag, setActiveTag] = useState("");
  const [nav, setNav] = useState<KnowledgeNav>(emptyNav);
  const [savedQueries, setSavedQueries] = useState<SavedQuery[]>([]);
  const [trashItems, setTrashItems] = useState<{ name: string; path: string }[]>([]);
  const [prompt, setPrompt] = useState<{ kind: PromptKind; title: string; label: string; value: string } | null>(null);
  const [tagFrom, setTagFrom] = useState("");
  const [templates, setTemplates] = useState<{ name: string; path: string }[]>([]);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [graphLocal, setGraphLocal] = useState(false);
  const docsRef = useRef(docs);
  const layoutRef = useRef(layout);
  const settingsRef = useRef(settings);
  const focusedRef = useRef(focusedPane);
  const closeSelection = useRef<() => void>(null);
  const confirmingDelete = useRef(false);
  const viewsRef = useRef(views);
  const navRef = useRef(nav);
  const location = nav.stack[nav.index];
  const vaultReady = useRef(false);
  const [openedRoot, setOpenedRoot] = useState<string | null>(null);
  const vaultOpened = !!root && openedRoot === root;
  const active = visible && vaultOpened;
  useEffect(() => {
    if (active) onShortcutsChange(settings.shortcuts);
  }, [active, onShortcutsChange, settings.shortcuts]);
  const settingsWrites = useRef({ mtime: null as number | null, pending: Promise.resolve() });
  const workspaceMtime = useRef<number | null>(null);
  const autoSaveTimers = useRef(new Map<string, number>());
  const queuedSaves = useRef(new Set<string>());
  const opened = useRef(0);
  const fileChange = useRef({ running: false, revision: 0 });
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
    visible: vaultOpened,
    docs,
    hidden: () => [settingsRef.current.trashFolder],
    onError: setError,
    onChanged: paths => void refreshOpenFromDisk(paths),
  });

  const currentPane = paneById(layout, focusedPane);
  const graphActive = currentPane.active === GRAPH_TAB;
  const currentPath = isVirtualTab(currentPane.active) ? "" : currentPane.active;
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
  const chatShowing = (rails.left.open && rails.left.active === "chat") || (rails.right.open && rails.right.active === "chat");

  function openPanelView(view: KnowledgePanelView) {
    setRails(current => openKnowledgeRailPanel(current, view));
  }

  function openGraph(local?: boolean, paneId = focusedRef.current) {
    const tree = layoutRef.current;
    const previous = paneById(tree, paneId).active;
    if (previous && !isVirtualTab(previous) && settingsRef.current.autoSave === "onFocusChange") void save(previous);
    const target = openGraphInLayout(tree, paneId);
    if (local !== undefined) setGraphLocal(local);
    layoutRef.current = target.layout;
    setLayout(target.layout);
    setFocusedPane(target.paneId);
    recordNav(target.paneId, GRAPH_TAB);
  }

  function activateRailItem(item: KnowledgeRailItem) {
    if (item === "graph") return openGraph();
    setRails(current => toggleKnowledgeRailPanel(current, item));
  }

  function toggleRailIcon(item: KnowledgeRailEntry) {
    setRails(current => ({
      ...current,
      hidden: current.hidden.includes(item) ? current.hidden.filter(id => id !== item) : [...current.hidden, item],
    }));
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
      if (found) return onRootChange(last);
      setError("Could not find your last vault, " + last + ". Choose another folder.");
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
    // Keep the live documents when another mode covers the vault.
    if (!root) return;
    const watch = acquireProjectWatch(root);
    let currentWatch = true;
    vaultReady.current = false;
    setOpenedRoot(null);
    setRestoring(false);
    setError("");
    void watch.ready.then(async () => {
      if (!currentWatch) return;
      await indexProject(root);
      const vault = await ensureVault(root, useSettings.getState().settings?.tabStyle);
      if (!currentWatch) return;
      setSettings(vault.settings);
      settingsRef.current = vault.settings;
      settingsWrites.current = { mtime: vault.settingsMtime, pending: Promise.resolve() };
      workspaceMtime.current = vault.workspaceMtime;
      setSidebar(vault.workspace.sidebar);
      setRightPanelWidth(vault.workspace.rightPanelWidth);
      setRails({
        hidden: vault.workspace.hiddenRailItems,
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
      setChatAgent(vault.workspace.chatAgent);
      setChatModel(vault.workspace.chatModel);
      setChatSession(vault.workspace.chatSession);
      setChatAsk(null);
      setPendingAsk(null);
      graphNote.current = layoutPaths(vault.workspace.layout).find(isVaultNote) ?? "";
      setGraphLocal(false);
      setActiveTag("");
      setHover(null);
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
      setOpenedRoot(root);
      setRecentVaults(rememberVault(root));
      setError("");
      const initial = paneById(layout, vault.workspace.focusedPane);
      setNav(initial.active ? pushNav(emptyNav(), { paneId: initial.id, path: initial.active }) : emptyNav());
      setSavedQueries(await loadSavedQueries(root));
      await refresh();
    }).catch(reason => {
      if (!currentWatch) return;
      if (!vaultReady.current) onRootChange(undefined);
      setError(String(reason));
    });
    return () => { currentWatch = false; watch.release(); };
  }, [root]);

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
    if (!root || !vaultOpened || !vaultReady.current) return;
    const timer = window.setTimeout(() => {
      const workspaceState: VaultWorkspace = {
        version: 1,
        sidebar,
        leftOpen: rails.left.open,
        leftView: rails.left.active ?? "files",
        railVersion: KNOWLEDGE_RAIL_VERSION,
        hiddenRailItems: rails.hidden,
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
  }, [vaultOpened, root, sidebar, rightPanelWidth, rails, focusedPane, layout, views, chatShowing, chatAgent, chatModel, chatSession]);

  useEffect(() => {
    if (!active || !root || !trashShowing) return;
    void listTrash(root, settings.trashFolder).then(setTrashItems).catch(reason => setError(String(reason)));
  }, [active, root, trashShowing, settings.trashFolder, notes]);

  function recordNav(paneId: string, path: string, heading?: string) {
    if (skipNav.current || !path) return;
    const previous = navRef.current.stack[navRef.current.index];
    const scrollTop = previous && !previous.heading ? previewScroller(previous.paneId)?.scrollTop : undefined;
    setNav(current => pushNav(current, { paneId, path, heading }, scrollTop));
  }

  useLayoutEffect(() => {
    if (!active || location?.scrollTop === undefined || location.path !== currentPane.active) return;
    const scroller = previewScroller(currentPane.id);
    if (scroller) scroller.scrollTop = location.scrollTop;
  }, [location, currentPane.id, currentPane.active, active]);

  async function openLinked(path: string, paneId: string, heading?: string, newTab?: boolean) {
    if (newTab) return open(path, layoutRef.current, paneId, heading, "new");
    let targetPane = paneId;
    let tree = layoutRef.current;
    if (settingsRef.current.openLinksInNewPane && paneById(tree, paneId).active !== path) {
      tree = splitLayout(tree, paneId, "right");
      targetPane = panes(tree).find(pane => !panes(layoutRef.current).some(old => old.id === pane.id))?.id ?? paneId;
      layoutRef.current = tree;
      setLayout(tree);
    }
    await open(path, tree, targetPane, heading, newTab === false ? "current" : "reuse");
  }

  async function open(path: string, tree = layoutRef.current, paneId = focusedRef.current, heading?: string, mode: "current" | "new" | "reuse" = "reuse") {
    const revision = fileChange.current.revision;
    if (fileChange.current.running) return setError("Wait for the file operation to finish.");
    const existing = docsRef.current.find(doc => projectKey(doc.path) === projectKey(path));
    try {
      const doc = existing ?? await loadKnowledgeDocument(path);
      if (revision !== fileChange.current.revision) return;
      const base = layoutRef.current;
      const source = paneById(tree, paneId).active;
      if (mode !== "reuse" && !panes(base).some(pane => pane.id === paneId && pane.active === source)) return;
      const found = mode === "new" ? null : activateInLayout(base, doc.path, paneId);
      const previous = docsRef.current.find(item => item.path === source);
      // Keep drafts and pending saves open even when following a link in place.
      const replace = mode === "current" && !found && !!source && (!previous || (!previous.saving && !knowledgeDirty(previous)));
      const next = found?.layout ?? (replace ? replaceActiveTab(base, paneId, doc.path) : openInLayout(base, paneId, doc.path));
      const removeSource = replace && !layoutPaths(next).includes(source);
      if (removeSource) cancelAutoSave(source);
      setDocs(currentDocs => {
        const kept = removeSource ? currentDocs.filter(item => item.path !== source) : currentDocs;
        return kept.some(item => projectKey(item.path) === projectKey(doc.path)) ? kept : [...kept, doc];
      });
      layoutRef.current = next;
      setLayout(next);
      const nextPane = found?.paneId ?? paneById(next, paneId).id;
      setFocusedPane(nextPane);
      if (heading && (viewsRef.current[nextPane] ?? settingsRef.current.defaultView) === "source") {
        setViews(currentViews => ({ ...currentViews, [nextPane]: "live" }));
      }
      recordNav(nextPane, doc.path, heading);
      setError("");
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
    if (skipNav.current) return;
    const moved = moveNav(navRef.current, delta);
    if (!moved) return;
    setNav(moved.nav);
    skipNav.current = true;
    try {
      if (moved.entry.path === GRAPH_TAB) openGraph(undefined, moved.entry.paneId);
      else if (tabTag(moved.entry.path)) openTag(tabTag(moved.entry.path), moved.entry.paneId, true);
      else await open(moved.entry.path, layoutRef.current, moved.entry.paneId, moved.entry.heading);
    } finally {
      skipNav.current = false;
    }
  }

  useEffect(() => {
    if (!active || !files?.length || fileNonce === opened.current) return;
    opened.current = fileNonce ?? 0;
    void (async () => {
      for (const path of files) await open(path);
    })();
  }, [active, files, fileNonce]);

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

  async function save(path: string, restoredText?: string) {
    const doc = docsRef.current.find(item => item.path === path);
    if (!doc || (restoredText === undefined && !knowledgeDirty(doc))) return false;
    if (doc.saving) {
      if (restoredText === undefined) queuedSaves.current.add(path);
      return false;
    }
    cancelAutoSave(path);
    update(path, { saving: true });
    try {
      const relative = root ? relativeTo(root, path) : null;
      if (relative) await markYours([slashPath(relative)]);
      const write = () => saveKnowledgeDocument(restoredText === undefined ? doc : { ...doc, draft: restoredText });
      const { recoveryEnabled, recoveryLimit } = settingsRef.current;
      const saved = root && relative && isVaultNote(relative) && recoveryEnabled
        ? await saveWithRecovery(root, relative, doc.file.text, {
          limit: recoveryLimit, restoring: restoredText !== undefined, warn: setError,
        }, write)
        : await write();
      const latest = docsRef.current.find(item => item.path === path);
      update(path, { ...saved, draft: latest?.draft === doc.draft ? saved.file.text : latest?.draft ?? saved.file.text });
      if (relative) void refresh([relative]);
      return true;
    } catch (caught) {
      update(path, { error: String(caught), saving: false });
      if (restoredText !== undefined) throw caught;
      return false;
    } finally {
      if (queuedSaves.current.delete(path)) void save(path);
    }
  }

  async function restoreSnapshot(text: string) {
    if (!current || current.saving || knowledgeDirty(current)) return false;
    const backup = settingsRef.current.recoveryEnabled
      ? "The current version will be kept as a snapshot."
      : "Snapshots are off. The current version will be replaced without a backup.";
    if (!await confirm("Restore this snapshot and save " + fileName(current.path) + "? " + backup)) return false;
    if (paneById(layoutRef.current, focusedRef.current).active !== current.path || !docsRef.current.includes(current)) {
      throw new Error("The active note changed. Review it before restoring.");
    }
    return save(current.path, text);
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
    for (const path of closing) if (!remaining.includes(path)) cancelAutoSave(path);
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

  useImperativeHandle(confirmChange, () => confirmVaultChange, []);
  async function confirmVaultChange() {
    if (fileChange.current.running || docsRef.current.some(doc => doc.saving)) {
      setError("Wait for notes to finish saving before changing vaults.");
      return false;
    }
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
      if (await confirmVaultChange()) onRootChange(path);
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function openVault(newName?: string) {
    try {
      if (!await confirmVaultChange()) return;
      const picked = await openFolder({
        directory: true,
        multiple: false,
        title: newName ? "Choose where to create " + newName : "Open vault",
        defaultPath: root || undefined,
      });
      const path = pickedFolderPath(picked);
      if (!path) return;
      if (newName) {
        await createFolder(path, newName);
        onRootChange(joinPath(path, newName));
      } else if (!root || projectKey(path) !== projectKey(root)) {
        onRootChange(path);
      }
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function refreshAbsolute(path: string) {
    const relative = root && relativeTo(root, path);
    await refresh(relative ? [relative] : null);
  }

  async function createNote(name?: string, newPane = false) {
    if (!root) {
      setError("Open a vault first.");
      return;
    }
    try {
      const folder = settingsRef.current.newNoteFolder;
      const path = name === undefined
        ? (await createUniqueVaultNote(root, "Untitled", folder, "# Untitled\n\n")).absolute
        : await createVaultNote(root, name, folder);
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
    if (resolved) await open(joinPath(root, resolved), layoutRef.current, pane.id, link.heading);
    else if (settingsRef.current.createMissingNotes) await createNote(link.target);
    else setError("Note not found: " + link.target);
  }

  function persistSettings(next: VaultSettings) {
    const parsed = parseVaultSettings(next);
    const showBacklinksChanged = parsed.showBacklinks !== settingsRef.current.showBacklinks;
    setSettings(parsed);
    settingsRef.current = parsed;
    if (showBacklinksChanged) {
      setRails(current => {
        if (parsed.showBacklinks) return openKnowledgeRailPanel(current, "backlinks");
        const side = knowledgeSideOf(current, "backlinks");
        return side && current[side].active === "backlinks" ? closeKnowledgeRailSide(current, side) : current;
      });
    }
    if (parsed.autoSave === "afterDelay") {
      for (const doc of docsRef.current) {
        if (knowledgeDirty(doc)) scheduleAutoSave(doc.path);
      }
    } else {
      for (const path of [...autoSaveTimers.current.keys()]) cancelAutoSave(path);
    }
    if (!root) return;
    // Rapid edits must use the modification time from the previous write to this vault.
    const writes = settingsWrites.current;
    writes.pending = writes.pending.then(async () => {
      writes.mtime = (await saveVaultSettings(root, parsed, writes.mtime)).mtimeMs;
    }).catch(reason => {
      if (writes === settingsWrites.current) setError(String(reason));
    });
  }

  const hoverItem: HoverHandler = (item, event) => {
    if (!settingsRef.current.hoverPreview) return;
    setHover({ item, element: event.currentTarget, x: event.clientX, y: event.clientY, modified: event.ctrlKey || event.metaKey });
  };

  function openTag(tag: string, paneId: string, newTab: boolean) {
    if (!newTab) {
      setActiveTag(tag);
      openPanelView("tags");
      return;
    }
    const path = tagTab(tag);
    const next = openInLayout(layoutRef.current, paneId, path);
    layoutRef.current = next;
    setLayout(next);
    setFocusedPane(paneById(next, paneId).id);
    recordNav(paneId, path);
  }

  async function pasteFiles(paneId: string, doc: KnowledgeDocument, files: File[]) {
    if (!root || !files.length) return;
    const vault = settingsWrites.current;
    const folder = settingsRef.current.attachmentFolder;
    const editor = knowledgeEditor(paneId, doc.path);
    const caret = editor?.caret() ?? null;
    const range = editor?.selection() ?? (caret === null ? null : { start: caret, end: caret });
    const paths: string[] = [];
    try {
      for (const file of files) paths.push(await saveAttachmentFile(root, folder, file));
    } catch (caught) {
      if (vault === settingsWrites.current) setError(String(caught));
    }
    if (!paths.length || vault !== settingsWrites.current) return;
    const latest = docsRef.current.find(item => item.path === doc.path);
    if (!latest) return;
    // A slow copy must never replace text typed since the paste started.
    const insert = attachmentInsertion(latest.draft, latest.draft === doc.draft ? range : null, paths);
    const surface = knowledgeEditor(paneId, doc.path);
    if (surface) surface.replaceRange(insert, insert.text);
    else update(doc.path, { draft: latest.draft.slice(0, insert.start) + insert.text + latest.draft.slice(insert.end) });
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
    if (typeof pendingAsk === "string") {
      setChatAsk(current => ({ text: pendingAsk, nonce: (current?.nonce ?? 0) + 1 }));
    } else {
      document.getElementById("knowledge-chat")?.dispatchEvent(new CustomEvent("ce-ade-attach-path", { detail: pendingAsk }));
    }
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

  async function changeVaultFiles(nextPath: (path: string) => string | null, apply: () => Promise<unknown>) {
    if (!root || fileChange.current.running) throw new Error("Wait for the current file operation to finish.");
    const affected = docsRef.current.filter(doc => nextPath(doc.path) !== doc.path);
    if (affected.some(doc => doc.saving)) throw new Error("Wait for the selected files to finish saving.");
    fileChange.current.running = true;
    fileChange.current.revision++;
    for (const doc of affected) update(doc.path, { saving: true });
    let applied = false;
    try {
      await apply();
      applied = true;
      layoutRef.current = rewriteLayoutPaths(layoutRef.current, nextPath);
      setLayout(layoutRef.current);
      setFocusedPane(paneById(layoutRef.current, focusedRef.current).id);
      setNav(current => rewriteNavPaths(current, nextPath));
      graphNote.current = nextPath(graphNote.current) ?? "";
    } finally {
      fileChange.current.running = false;
      // Keep the latest drafts on failure and never resume a save for a deleted path.
      docsRef.current = docsRef.current.flatMap(doc => {
        const path = nextPath(doc.path);
        if (path === doc.path) return [doc];
        if (!applied) return [{ ...doc, saving: false }];
        if (path === null) return [];
        return [{ ...doc, path, file: { ...doc.file, path }, saving: false }];
      });
      setDocs(docsRef.current);
      for (const doc of affected) {
        cancelAutoSave(doc.path);
        const queued = queuedSaves.current.delete(doc.path);
        const path = applied ? nextPath(doc.path) : doc.path;
        if (path === null) continue;
        if (queued) void save(path);
        else scheduleAutoSave(path);
      }
    }
  }

  const moveVaultFiles: MoveOpenFiles = async (moves, apply) => {
    if (!root) throw new Error("The vault has closed.");
    const moved = movedPaths(moves, checkClosed, root);
    const before = notesRef.current;
    await changeVaultFiles(moved, apply);

    // Update links only after tabs follow the file, even if a later link write fails.
    try {
      if (moves.length !== 1) return;
      const [{ from, to }] = moves;
      if (!isVaultNote(from) || !isVaultNote(to)) return;
      const rename = noteRenameTargets(from, to);
      for (const note of before) {
        const path = moved(note.absolute);
        if (path === note.absolute && projectKey(note.path) === projectKey(to)) continue;
        const openDoc = docsRef.current.find(doc => projectKey(doc.path) === projectKey(path));
        const text = openDoc?.draft ?? note.text;
        const next = rewriteWikiTargets(text, rename);
        if (next === text) continue;
        if (openDoc) update(openDoc.path, { draft: next });
        else {
          const relative = path === note.absolute ? note.path : to;
          await markYours([relative]);
          await writeVaultNote(root, relative, next);
        }
      }
    } finally {
      await refresh();
    }
  };

  function startRename() {
    setPrompt({ kind: "rename", title: "Rename note", label: "New name", value: noteTitle(currentPath) });
  }

  async function renameCurrent(name: string) {
    if (!root || !currentNote) return;
    const folder = currentNote.path.split("/").slice(0, -1).join("/");
    const extension = currentNote.path.slice(currentNote.path.lastIndexOf("."));
    const nextRelative = slashPath((folder ? folder + "/" : "") + safeNoteFileName(name).replace(/\.md$/, extension));
    if (nextRelative === currentNote.path) return;
    try {
      if (current && knowledgeDirty(current)) await save(current.path);
      await moveVaultFiles([{ from: currentNote.path, to: nextRelative }],
        () => renameProjectPath(root, currentNote.path, nextRelative, [], false));
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function removeVaultFile(relative: string, apply: () => Promise<void>) {
    if (!root) return;
    const { useTrash, trashFolder } = settingsRef.current;
    await changeVaultFiles(removedPaths(joinPath(root, relative)),
      useTrash && isVaultNote(relative) ? () => moveNoteToTrash(root, relative, trashFolder) : apply);
    void refresh([relative]);
  }

  async function deleteCurrentFile() {
    const path = paneById(layoutRef.current, focusedRef.current).active;
    const relative = root && relativeTo(root, path);
    if (!root || !relative || isVirtualTab(path) || confirmingDelete.current) return;
    const doc = docsRef.current.find(item => item.path === path);
    if (!doc) return;
    confirmingDelete.current = true;
    try {
      const trash = settingsRef.current.useTrash && isVaultNote(relative);
      const question = trash ? `Move “${relative}” to vault trash?` : `Delete “${relative}”?`;
      if (!await confirm(question + " All tabs for this file will close and unsaved edits will be lost.", { kind: "warning" })) return;
      if (!docsRef.current.some(item => item.path === path && item.draft === doc.draft)) return;
      await removeVaultFile(relative, () => deleteProjectPath(root, relative));
    } catch (caught) {
      setError(String(caught));
    } finally {
      confirmingDelete.current = false;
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

  const commands = useMemo(() => {
    const items: PaletteItem[] = [
      { id: "new-note", label: "New note", group: "Commands", run: () => void createNote() },
      { id: "close-tab", label: "Close tab", group: "Commands", run: () => closeSelection.current?.() },
      { id: "next-tab", label: "Next tab", group: "Commands", run: () => cycleTab(1) },
      { id: "previous-tab", label: "Previous tab", group: "Commands", run: () => cycleTab(-1) },
      { id: "unique-note", label: "Create unique note", group: "Commands", run: () => void createUnique() },
      { id: "random-note", label: "Open random note", group: "Commands", run: () => void openRandom() },
      { id: "insert-template", label: "Insert template", group: "Commands", run: () => void openTemplates() },
      { id: "quick-switcher", label: "Quick switcher", group: "Commands", run: () => setPalette("files") },
      { id: "nav-back", label: "Navigate back", group: "Commands", run: () => void goNav(-1) },
      { id: "nav-forward", label: "Navigate forward", group: "Commands", run: () => void goNav(1) },
      { id: "toggle-reading", label: "Cycle note view", group: "Commands", run: () => cycleView() },
      { id: "split-right", label: "Split right", group: "Commands", run: () => setLayout(splitLayout(layoutRef.current, focusedRef.current, "right")) },
      { id: "split-down", label: "Split down", group: "Commands", run: () => setLayout(splitLayout(layoutRef.current, focusedRef.current, "down")) },
      { id: "follow-link", label: "Follow wiki link under cursor", group: "Commands", run: () => void followLink() },
      { id: "format-table", label: "Format table", group: "Commands", run: () => editLine(formatMarkdownTable) },
      { id: "extract-note", label: "Extract selection to note", group: "Commands", run: () => startExtract() },
      { id: "merge-note", label: "Merge note into current", group: "Commands", run: () => setPrompt({ kind: "merge", title: "Merge note", label: "Note to merge", value: "" }) },
      { id: "split-note", label: "Split note by headings", group: "Commands", run: () => void splitCurrent() },
      { id: "rename-note", label: "Rename note", group: "Commands", run: startRename },
      { id: "rename-tag", label: "Rename or merge tag", group: "Commands", run: () => setPrompt({ kind: "tag-from", title: "Rename tag", label: "Current tag", value: "" }) },
      { id: "delete-file", label: "Delete file", group: "Commands", run: () => void deleteCurrentFile() },
      { id: "show-search", label: "Search notes", group: "Commands", run: () => openPanelView("search") },
      { id: "show-graph", label: "Open graph", group: "Commands", run: () => openGraph(false) },
      { id: "show-local-graph", label: "Open local graph", group: "Commands", run: () => openGraph(true) },
      { id: "show-dataview", label: "Open Dataview", group: "Commands", run: () => openPanelView("dataview") },
      { id: "show-broken", label: "Show broken links", group: "Commands", run: () => openPanelView("broken") },
      { id: "show-orphans", label: "Show orphan notes", group: "Commands", run: () => openPanelView("orphans") },
      { id: "show-trash", label: "Open trash", group: "Commands", run: () => openPanelView("trash") },
      { id: "show-recovery", label: "Open file recovery", group: "Commands", run: () => openPanelView("recovery") },
      { id: "show-agent", label: "Open agent", group: "Commands", run: () => openPanelView("chat") },
      { id: "show-backlinks", label: "Show backlinks", group: "Commands", run: () => openPanelView("backlinks") },
      { id: "show-outline", label: "Show outline", group: "Commands", run: () => openPanelView("outline") },
      { id: "show-outgoing", label: "Show outgoing", group: "Commands", run: () => openPanelView("outgoing") },
      { id: "show-properties", label: "Show properties", group: "Commands", run: () => openPanelView("properties") },
      { id: "open-vault", label: "Open vault", group: "Commands", run: () => void openVault() },
      ...recentVaults.filter(path => projectKey(path) !== projectKey(root ?? "")).slice(0, RECENT_SHOWN).map(path => ({
        id: "open-recent-vault:" + path, label: "Open recent vault: " + vaultName(path), group: "Commands", detail: path, run: () => void openRecentVault(path),
      })),
      { id: "vault-settings", label: "Vault settings", group: "Commands", run: () => openKnowledgeSettings() },
      { id: "save-note", label: "Save note", group: "Commands", run: () => {
        const path = paneById(layoutRef.current, focusedRef.current).active;
        if (path) void save(path);
      } },
    ];
    return items.map(item => ({ ...item, detail: item.detail || knowledgeShortcutLabel(item.id, settings.shortcuts) }));
  }, [currentNote, root, recentVaults, settings.shortcuts, vaultFiles.paths]);

  const paletteItems = useMemo<PaletteItem[]>(() => {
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
  }, [notes, settings.showAliases, root, extraFiles, palette, commands]);

  useEffect(() => {
    const editor = editorPane.current;
    if (!active || !editor || settingsOpen || linkUrl || palette || prompt || templateOpen) return;
    return bindKnowledgeMouseNav(editor, delta => void goNav(delta));
  }, [active, settingsOpen, linkUrl, palette, prompt, templateOpen]);

  function shortcutFor(event: KeyboardEvent) {
    if (!active || event.defaultPrevented || event.isComposing || isShortcutCapture() ||
        settingsOpen || linkUrl || palette || prompt || templateOpen) return;
    const key = knowledgeKey(event);
    if (!key || (!key.includes("+") && !/^F\d+$/.test(key))) return;
    if (!(event.target instanceof Element)) return;
    const command = knowledgeShortcutAction(key, settingsRef.current.shortcuts, event.target, editorPane.current);
    if (command && !document.querySelector("[aria-modal='true']")) return command;
  }

  function cycleView() {
    const pane = paneById(layoutRef.current, focusedRef.current);
    const order: KnowledgeView[] = ["live", "preview", "source", "split"];
    const currentView = viewsRef.current[pane.id] ?? settingsRef.current.defaultView;
    const next = order[(order.indexOf(currentView) + 1) % order.length];
    setViews(currentViews => ({ ...currentViews, [pane.id]: next }));
  }

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const command = shortcutFor(event);
      if (!command || command === "delete-selection") return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat && command !== "next-tab" && command !== "previous-tab") return;
      if (command === "command-palette") setPalette("commands");
      else commands.find(item => item.id === command)?.run();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, palette, settingsOpen, linkUrl, prompt, templateOpen, commands]);

  useEffect(() => {
    if (!vaultOpened) return;
    if (!visible) {
      if (settingsRef.current.autoSave === "onFocusChange") saveDirtyNotes();
      return;
    }
    const onBlur = () => {
      if (settingsRef.current.autoSave === "onFocusChange") saveDirtyNotes();
    };
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [visible, vaultOpened]);

  useEffect(() => {
    return () => {
      for (const timer of autoSaveTimers.current.values()) window.clearTimeout(timer);
      autoSaveTimers.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!active) {
      setKnowledgeTabDropHandler(null);
      return;
    }
    setKnowledgeTabDropHandler(applyTabDrop);
    return () => setKnowledgeTabDropHandler(null);
  }, [active]);

  if (!vaultOpened) {
    return visible ? (
      <KnowledgeVaultDialog
        opening={restoring || !!root}
        error={error}
        onClearError={() => setError("")}
        recent={recentVaults.slice(0, RECENT_SHOWN)}
        onOpen={openVault}
        onRecent={openRecentVault}
      />
    ) : null;
  }

  const boxes = positions(layout);

  function renderSidePanelContent(side: KnowledgeRailSide, view: KnowledgePanelView) {
    function closePanel() {
      setRails(current => closeKnowledgeRailSide(current, side));
      const toggle = document.getElementById(KNOWLEDGE_RAIL_META[view].buttonId);
      (toggle ?? document.getElementById(`knowledge-${side}-rail`))?.focus();
    }

    if (view === "chat" && root) {
      return (
        <KnowledgeChatPanel
          embedded
          root={root}
          visible={visible && vaultOpened}
          paneId={focusedPane}
          notePath={current?.path ?? null}
          noteText={current && !current.file.binary && !current.file.tooLarge ? current.draft : null}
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
          onClose={closePanel}
          onBeforeSend={() => saveDirtyNotesAndWait()}
          onEdited={paths => { void refreshOpenFromDisk(paths); void refresh(paths); }}
          onOpen={(path, heading) => void openLinked(path, focusedRef.current, heading)}
          onSaveNote={(title, text) => void saveChatNote(title, text)}
        />
      );
    }
    const closeButton = (
      <ExplorerHeaderButton id={`knowledge-${side}-panel-close`} label={`Close ${side} panel`} onClick={closePanel}>
        <X id={`knowledge-${side}-panel-close-icon`} size={14} aria-hidden="true" />
      </ExplorerHeaderButton>
    );
    const headerId = side === "right" && view !== "chat" ? "knowledge-right-panel-title" : `knowledge-${side}-title`;
    const indexStatus = indexing && <span id={`knowledge-${side}-index-status`} className="min-w-0 truncate text-[11px] text-zinc-500">Indexing</span>;
    const HiddenIcon = settings.hideHiddenFiles ? Eye : EyeOff;
    const sidebarMetrics = knowledgeSidebarMetrics(settings);
    return (
      <>
        {(view !== "files" || !explorerRoot) && (
          <div id={headerId} className="flex h-9 shrink-0 items-center gap-1 border-b border-zinc-800 pr-1 pl-3 text-xs text-zinc-400">
            <span id={headerId + "-text"} className="mr-auto truncate">{KNOWLEDGE_PANEL_TITLES[view]}</span>
            {view !== "chat" && indexStatus}
            {closeButton}
          </div>
        )}
        {view === "chat" && (
          <p id="knowledge-chat-empty-vault" className="p-3 text-xs text-zinc-400">Open a vault folder to chat with your notes.</p>
        )}
        {view === "files" && (explorerRoot ? (
          <ExplorerPanel
            instance="knowledge-files"
            project={explorerRoot}
            projectName={vaultName(explorerRoot)}
            workspace={{ ...workspace, diff: null, reportError: setError }}
            visible={visible}
            reveal={null}
            chatFiles={{
              standalone: true,
              hideHeader: true,
              closeAction: closeButton,
              indexing,
              viewModeAction: (
                <ExplorerHeaderButton
                  id="knowledge-toggle-hidden-files"
                  label={settings.hideHiddenFiles ? "Show hidden files" : "Hide hidden files"}
                  onClick={() => persistSettings({ ...settings, hideHiddenFiles: !settings.hideHiddenFiles })}
                >
                  <HiddenIcon id="knowledge-hidden-files-icon" size={14} strokeWidth={1.75} aria-hidden="true" />
                </ExplorerHeaderButton>
              ),
              appearance: {
                fontSize: scaleByZoom(settings.sidebarFontSize, zoom),
                iconSize: scaleByZoom(sidebarMetrics.iconSize, zoom),
                rowHeight: scaleByZoom(sidebarMetrics.rowHeight, zoom),
                fontFamily: knowledgeFonts[settings.fontFamily],
                coloredFolders: settings.coloredFolders,
              },
              hiddenFileGlobs: settings.hideHiddenFiles ? settings.hiddenFileGlobs : undefined,
              active: current && relativeTo(explorerRoot, current.path) || undefined,
              attach: (path, folder) => setPendingAsk(items => [
                ...(Array.isArray(items) ? items : []), { path, folder },
              ]),
              checkClosed,
              move: moveVaultFiles,
              remove: removeVaultFile,
              isDeleteShortcut: event => shortcutFor(event) === "delete-selection",
            }}
            onOpenFile={name => void open(joinPath(explorerRoot, name))}
          />
        ) : (
          <p id="knowledge-explorer-empty" className="p-3 text-xs text-zinc-400">Open a vault folder to browse notes.</p>
        ))}
        {view === "search" && <KnowledgeSearchView root={explorerRoot} notes={notes} unsaved={unsaved} current={currentNote?.path ?? null} revision={revision} onOpen={(path, heading) => void openLinked(path, focusedRef.current, heading)} onAsk={askVault} onHover={hoverItem} />}
        {view === "tags" && <KnowledgeTagsView notes={notes} active={activeTag} onSelect={setActiveTag} onOpen={path => void open(path)} onHover={hoverItem} />}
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
        {view === "backlinks" && <KnowledgeBacklinksView notes={notes} path={currentNote?.path ?? ""} onOpen={path => void open(path)} onLinkMention={note => {
          if (!currentNote) return;
          void writeNote(note.absolute, linkUnlinkedMention(note.text, currentNote.title));
        }} />}
        {view === "outline" && <KnowledgeOutlineView note={currentNote} onHeading={(_line, text) => {
          const editorView = viewsRef.current[focusedPane] ?? settingsRef.current.defaultView;
          if (editorView === "source") setViews(currentViews => ({ ...currentViews, [focusedPane]: "live" }));
          recordNav(focusedPane, currentPath, text);
        }} />}
        {view === "outgoing" && <KnowledgeOutgoingView notes={notes} path={currentNote?.path ?? ""} onOpen={path => void open(path)} />}
        {view === "properties" && (current ? (
          <div id="knowledge-properties-view" className="min-h-0 flex-1 overflow-auto">
            <KnowledgeProperties key={current.path} id="knowledge-inspector-properties" frontmatter={parseFrontmatter(current.draft).data}
              text={current.draft} onChange={text => update(current.path, { draft: text })} />
          </div>
        ) : (
          <p id="knowledge-properties-empty" className="px-3 py-2 text-xs text-zinc-500">Open a note to edit its properties.</p>
        ))}
        {view === "broken" && <KnowledgeBrokenView notes={notes} onOpen={path => void open(path)} />}
        {view === "orphans" && <KnowledgeOrphansView notes={notes} onOpen={path => void open(path)} />}
        {view === "trash" && <KnowledgeTrashView items={trashItems} onRestore={path => {
          if (!root) return;
          void restoreTrashNote(root, path).then(restored => refresh([restored])).catch(reason => setError(String(reason)));
        }} />}
        {view === "recovery" && active && root && (
          <KnowledgeRecoveryView key={currentPath} root={root}
            relative={current && isVaultNote(current.path) ? relativeTo(root, current.path) ?? "" : ""}
            enabled={settings.recoveryEnabled} savedAt={current?.file.mtimeMs} savedText={current?.file.text}
            dirty={!!current && knowledgeDirty(current)} saving={!!current?.saving}
            onRestore={restoreSnapshot} />
        )}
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
          rails={rails}
          onToggleIcon={toggleRailIcon}
          graphActive={graphActive}
          visible={visible}
          settingsOpen={settingsOpen}
          onActivateItem={activateRailItem}
          onMoveItem={moveRailItem}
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
        <section id="knowledge-editor-pane" ref={editorPane} className="relative flex min-w-0 flex-1 flex-col">
          {[...boxes.groups.entries()].map(([pane, box]) => {
            const paneDoc = docs.find(doc => doc.path === pane.active);
            const showingGraph = pane.active === GRAPH_TAB;
            const tag = tabTag(pane.active);
            const view = views[pane.id] ?? (paneDoc && isVaultNote(paneDoc.path) ? settings.defaultView : "source");
            return (
              <div
                id={"knowledge-pane-" + pane.id}
                key={pane.id}
                data-knowledge-body={pane.id}
                className={cn("absolute flex min-h-0 flex-col overflow-hidden", focusedPane === pane.id && "ring-1 ring-inset ring-sky-900")}
                style={{ left: box.x + "%", top: box.y + "%", width: box.width + "%", height: box.height + "%" }}
                onFocus={() => setFocusedPane(pane.id)}
                onMouseDown={event => {
                  if (event.button === 0 && focusedPane !== pane.id && event.target instanceof Element &&
                      event.target.closest("[id^='knowledge-editor-body-']")) {
                    recordNav(pane.id, pane.active);
                  }
                  setFocusedPane(pane.id);
                }}
              >
                <KnowledgeModeTabs
                  closeSelection={currentPane.id === pane.id ? closeSelection : null}
                  settings={settings}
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
                {showingGraph ? null : tag ? (
                  <KnowledgeTagResults
                    id={"knowledge-tag-results-" + pane.id}
                    tag={tag}
                    notes={notes}
                    onOpen={(path, newTab) => void openLinked(path, pane.id, undefined, newTab)}
                    onHover={hoverItem}
                  />
                ) : paneDoc ? (
                  <KnowledgeModeEditor
                    paneId={pane.id}
                    doc={paneDoc}
                    view={view}
                    notes={notes}
                    heading={currentPane.id === pane.id && location?.path === pane.active ? location.heading : undefined}
                    settings={settings}
                    root={root}
                    onView={next => setViews(currentViews => ({ ...currentViews, [pane.id]: next }))}
                    onChange={text => update(paneDoc.path, { draft: text })}
                    onReload={() => void reload(paneDoc.path)}
                    onSave={() => void save(paneDoc.path)}
                    onClose={() => void close(pane.id, paneDoc.path)}
                    onOpenPath={(path, heading, newTab) => void openLinked(path, pane.id, heading, newTab)}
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
                    onHover={hoverItem}
                    onOpenTag={(tag, newTab) => openTag(tag, pane.id, newTab)}
                    onPasteFiles={files => void pasteFiles(pane.id, paneDoc, files)}
                    onInsertTemplate={() => void openTemplates()}
                    onRename={currentPane.id === pane.id && currentNote ? startRename : undefined}
                    onDelete={currentPane.id === pane.id && root && relativeTo(root, paneDoc.path) ? deleteCurrentFile : undefined}
                    onBack={() => void goNav(-1)}
                    onForward={() => void goNav(1)}
                  />
                ) : (
                  <button id={"knowledge-editor-empty-" + pane.id} type="button" onClick={() => setPalette("files")}
                    className="m-auto rounded px-2 py-1 text-sm text-zinc-400 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500">
                    Search vault files {knowledgeShortcutLabel("quick-switcher", settings.shortcuts)}
                  </button>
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
          rails={rails}
          onToggleIcon={toggleRailIcon}
          graphActive={graphActive}
          visible={visible}
          settingsOpen={settingsOpen}
          onActivateItem={activateRailItem}
          onMoveItem={moveRailItem}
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
      <KnowledgeSettingsDialog
        open={settingsOpen && visible}
        vaultPath={explorerRoot}
        settings={settings}
        onChange={persistSettings}
        onClose={() => setSettingsOpen(false)}
        onOpenVault={() => {
          setSettingsOpen(false);
          void openVault();
        }}
      />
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
      {visible && settings.hoverPreview && hover && <KnowledgeHoverPreview target={hover} notes={notes} onDismiss={setHover} />}
      {visible && <KnowledgeTabDragGhost />}
      {visible && <KnowledgeRailDragGhost />}
      {visible && !showStatusBar && <KnowledgeZoomKeys />}
      {visible && showStatusBar && <ChatModeStatusBar updates={updates} onOpenEditorSettings={onOpenEditorSettings} />}
    </div>
  );
}
