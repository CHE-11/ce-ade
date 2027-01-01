import { Columns2, FileText, GitCompare, Play, Rows2 } from "lucide-react";
import { runEditorFile } from "../../lib/run-file";
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { AgentChat } from "../Agent/AgentChat";
import { PlanEditor } from "./PlanEditor";
import { SkillFileEditor } from "./SkillFileEditor";
import { TerminalPanelView } from "../Panels/TerminalPanel/TerminalPanelView";
import { cn } from "../../lib/cn";
import { finishInteraction } from "../../lib/interaction-metrics";
import { diffDocumentPath } from "../../lib/editor-actions";
import { isExcalidrawPath, isPdfPath } from "../../lib/paths";
import { isMarkdownDocument } from "../../lib/markdown-links";
import { documentModel, loadDocument } from "../../lib/monaco/documents";
import { MarkdownPreview, type MarkdownView } from "./MarkdownPreview";
import { MarkdownToc, MarkdownToolbar, type MarkdownMode } from "./MarkdownToolbar";
import {
  isExternalFile,
  useEditor,
  useDocumentSlice,
  type BrowserEditorTab,
  type Group,
  type SplitNode,
  type Tab,
  type TerminalEditorTab,
} from "../../lib/stores/editor";
import { domId } from "../../lib/tree";
import type { GitUi, Workspace } from "../../lib/use-git-ui";
import { useRailBodyZone } from "../../lib/rail-drag";
import { useTabBodyZone, useTabDrag, type TabDropZone } from "../../lib/tab-drag";
import { useTerminalBodyZone } from "../../lib/terminal-drag";
import { ViewTab } from "./ViewTab";
import { SourceControlChangesTab } from "./SourceControlChangesTab";
import { readState, writeState } from "../../lib/workspace-state";
import { Breadcrumbs } from "./Breadcrumbs";
import { BrowserTab } from "./BrowserTab";
import { useSettings } from "@/lib/stores/settings";
import { CodeEditor } from "./CodeEditor";
import { DiffEditorTab } from "./DiffEditorTab";
import { BinaryNotice, DiskChangedBar, DocumentLoading } from "./DocumentNotices";
import { ChatEditorTab } from "../ChatMode/ChatWorkspaceContext";
import { EditorTabs } from "./EditorTabs";
import { GraphTabView, PullRequestsTabView, StashTabView } from "./GitTabs";
import { ImagePreview } from "./ImagePreview";
import { PdfPreview } from "./PdfPreview";

const ExcalidrawEditor = lazy(() => import("./ExcalidrawEditor").then(module => ({ default: module.ExcalidrawEditor })));

type Shared = {
  project: string;
  projectName: string;
  workspace: Workspace;
  ui: GitUi;
  repos: string[];
  gitToken: string;
  onReveal: (path: string, expand?: boolean) => void;
  agentFocus: number;
  onOpenDiff: (path: string) => void;
  onOpenAgentSettings: () => void;
  explorerReveal: { path: string; nonce: number; expand?: boolean } | null;
  searchSeed: { text: string; nonce: number } | null;
  onOpenTerminal: (cwd: string) => void;
  onAddProject: () => void;
};

type GroupProps = Shared & {
  group: Group;
  focused: boolean;
  markdownMode: MarkdownMode;
  onMarkdownMode: (mode: MarkdownMode) => void;
  sideBySide: boolean;
  onToggleSideBySide: () => void;
};

const actionClass = "flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100";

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

function DropOverlay({ id, zone }: { id: string; zone: TabDropZone }) {
  return (
    <div id={id} className="pointer-events-none absolute inset-0 z-20">
      <div id={`${id}-frame`} className={cn("editor-drop-zone absolute flex items-center justify-center", ZONE_FRAME[zone])}>
        <span id={`${id}-label`} className="rounded bg-zinc-950/80 px-2 py-1 text-[11px] font-medium text-sky-100">
          {ZONE_LABEL[zone]}
        </span>
      </div>
    </div>
  );
}

export function EditorDropOverlay({ groupId }: { groupId: string }) {
  const tabZone = useTabBodyZone(groupId);
  const railZone = useRailBodyZone(groupId);
  const terminalZone = useTerminalBodyZone(groupId);
  const zone = tabZone ?? railZone ?? terminalZone;
  if (!zone) return null;
  return <DropOverlay id={`editor-drop-${groupId}`} zone={zone} />;
}

export function TabDragGhost() {
  const drag = useTabDrag();
  if (!drag) return null;
  return (
    <div
      id="editor-tab-drag-ghost"
      className="pointer-events-none fixed z-50 flex max-w-56 items-center rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 shadow-lg"
      style={{ left: drag.outside ? Math.max(0, Math.min(window.innerWidth - 190, drag.x)) : drag.x + 10, top: drag.outside ? Math.max(0, Math.min(window.innerHeight - 34, drag.y)) : drag.y + 14 }}
    >
      <span id="editor-tab-drag-ghost-title" className="truncate">
        {drag.outside ? "Open in New Window" : drag.title}
      </span>
    </div>
  );
}

const EditorGroup = memo(function EditorGroup({
  group,
  focused,
  project,
  projectName,
  workspace,
  ui,
  repos,
  gitToken,
  onReveal,
  agentFocus,
  onOpenDiff,
  onOpenAgentSettings,
  explorerReveal,
  searchSeed,
  onOpenTerminal,
  onAddProject,
  markdownMode,
  onMarkdownMode,
  sideBySide,
  onToggleSideBySide,
}: GroupProps) {
  const tab = useEditor((state) => (group.active ? state.tabs[group.active] : undefined));
  const browserZoom = useSettings(state => state.settings?.browserZoom);
  const devtoolsZoom = useSettings(state => state.settings?.devtoolsZoom);
  useEffect(() => {
    finishInteraction("tab");
  }, [group.active]);
  const diffPdfPath = tab?.kind === "diff" && isPdfPath(tab.path) && tab.status !== "deleted" ? diffDocumentPath(tab, project) : null;
  const diffPdfMtime = useDocumentSlice(diffPdfPath ?? null, doc => doc?.mtimeMs ?? 0);
  const doc = useDocumentSlice(tab?.kind === "file" ? tab.path : null, doc => doc);
  // Document edits leave the tab map intact. Avoid walking every open
  // tab or allocating a new selection on those store notifications.
  const selectHosts = useMemo(() => {
    let previous: Record<string, Tab> | undefined;
    let hosts: (BrowserEditorTab | TerminalEditorTab | Extract<Tab, {kind:"view"}>)[] = [];
    return (state: { tabs: Record<string, Tab> }) => {
      if (previous !== state.tabs) {
        previous = state.tabs;
        hosts = [];
        for (const id of group.tabs) {
          const item = state.tabs[id];
          if (item?.kind === "browser" || item?.kind === "terminal" || item?.kind === "view") hosts.push(item);
        }
      }
      return hosts;
    };
  }, [group.tabs]);
  const hosts = useEditor(useShallow(selectHosts));
  const activeFile = tab?.kind === "file" ? tab : null;
  const external = activeFile !== null && isExternalFile(project, activeFile.path);
  const activeFileStatus = doc?.status ?? "";
  const activeFileReady = activeFile !== null && activeFileStatus === "ready";
  const activeFilePath = activeFile?.path ?? null;
  const [sourceKey, setSourceKey] = useState<string | null>(null);
  const [navigation, setNavigation] = useState<MarkdownView | null>(null);
  const [tocKey, setTocKey] = useState<string | null>(null);
  const readingPosition = useRef({ path: "", line: 1 });
  const fileKey = activeFile ? `${project}\0${activeFile.id}\0${activeFile.path}` : null;
  const markdownKey = activeFileReady && isMarkdownDocument(activeFile.path, doc?.language)
    ? fileKey
    : null;
  // Live edits depend on a stable view identity. Only heading navigation is file-specific.
  const view = useMemo<MarkdownView | null>(() => {
    if (!markdownKey || markdownMode === "edit") return null;
    const live = markdownMode === "live";
    return navigation?.key === markdownKey && navigation.live === live ? navigation : { key: markdownKey, live };
  }, [markdownKey, markdownMode, navigation]);
  const previewing = view !== null;
  useEffect(() => {
    // A linked file can still be loading when its heading is requested.
    if (navigation && (navigation.key !== fileKey || markdownMode !== (navigation.live ? "live" : "read"))) {
      setNavigation(null);
    }
  }, [navigation, fileKey, markdownMode]);
  const tocOpen = markdownKey !== null && tocKey === markdownKey;
  const markdownModel = markdownKey && activeFile && (tocOpen || previewing) ? documentModel(project, activeFile.path) : null;
  const closeToc = useCallback(() => setTocKey(null), []);
  useEffect(() => {
    if (tocKey && tocKey !== markdownKey) closeToc();
  }, [tocKey, markdownKey, closeToc]);
  const jumpToHeading = useCallback((line: number) => {
    if (!markdownKey || !activeFilePath) return;
    if (view) setNavigation({ ...view, heading: line });
    else useEditor.getState().openFile(activeFilePath, { group: group.id, line });
  }, [markdownKey, activeFilePath, view, group.id]);

  useEffect(() => {
    if (!project || !activeFilePath || activeFileStatus) return;
    void loadDocument(project, activeFilePath);
  }, [project, activeFilePath, activeFileStatus]);

  useEffect(() => {
    if (!project || !diffPdfPath) return;
    if (useEditor.getState().docs[diffPdfPath]?.status === "pdf") return;
    void loadDocument(project, diffPdfPath);
  }, [project, diffPdfPath]);

  const browserTabs = hosts.filter((item): item is BrowserEditorTab => item.kind === "browser");
  const terminalTabs = hosts.filter((item): item is TerminalEditorTab => item.kind === "terminal");
  const viewTabs = hosts.filter(item => item.kind === "view").filter(item => item.tool === "sidekick" || item.id === group.active);
  const agentTab = tab?.kind === "agent" ? tab : null;

  let body: ReactNode = null;
  if (!tab) {
    body = (
      <div id={`editor-group-empty-${group.id}`} className="flex flex-1 items-center justify-center text-xs text-zinc-600">
        Open a file from the explorer or press Ctrl+P.
      </div>
    );
  } else if (tab.kind === "apiChat") {
    body = <ChatEditorTab key={tab.key} chatKey={tab.key} />;
  } else if (tab.kind === "changes") {
    body = <SourceControlChangesTab key={project + tab.id} tab={tab} project={project} workspace={workspace} gitToken={gitToken} />;
  } else if (tab.kind === "diff") {
    const documentPath = diffDocumentPath(tab, project);
    const pdf = isPdfPath(tab.path) && tab.status !== "deleted";
    body = (
      <>
        <Breadcrumbs
          groupId={group.id}
          projectName={projectName}
          path={documentPath ?? tab.path}
          onReveal={onReveal}
          actions={
            <>
              {pdf ? null : (
                <button id={`diff-layout-${group.id}`} type="button" onClick={onToggleSideBySide} className={actionClass} title="Switch diff layout">
                  {sideBySide ? <Rows2 id={`diff-layout-icon-${group.id}`} size={12} /> : <Columns2 id={`diff-layout-icon-${group.id}`} size={12} />}
                  {sideBySide ? "Inline" : "Side by side"}
                </button>
              )}
              {documentPath !== null && tab.status !== "deleted" ? (
                <button
                  id={`diff-open-file-${group.id}`}
                  type="button"
                  onClick={() => useEditor.getState().openFile(documentPath, { group: group.id })}
                  className={actionClass}
                  title="Open the working file"
                >
                  <FileText id={`diff-open-file-icon-${group.id}`} size={12} />
                  Open file
                </button>
              ) : null}
            </>
          }
        />
        {pdf ? (
          <PdfPreview
            id={domId("pdf-preview", tab.id)}
            project={documentPath !== null ? project : tab.repo}
            path={documentPath ?? tab.path}
            mtimeMs={diffPdfMtime}
            onOpenExternal={() => void workspace.openChange(tab.repo, tab.path, "default")}
          />
        ) : (
          <DiffEditorTab project={project} tab={tab} sideBySide={sideBySide} gitToken={gitToken} />
        )}
      </>
    );
  } else if (tab.kind === "graph") {
    body = <GraphTabView tab={tab} workspace={workspace} />;
  } else if (tab.kind === "prs") {
    body = <PullRequestsTabView tab={tab} workspace={workspace} ui={ui} />;
  } else if (tab.kind === "stash") {
    body = <StashTabView tab={tab} workspace={workspace} />;
  } else if (tab.kind === "plan") {
    body = <PlanEditor key={tab.id} tab={tab} focused={focused} />;
  } else if (tab.kind === "skill") {
    body = <SkillFileEditor key={tab.id} tab={tab} focused={focused} />;
  }

  return (
    <section
      id={`editor-group-${group.id}`}
      aria-label="Editor group"
      className={cn("editor-group flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-zinc-900", focused && "editor-group-focused")}
      onMouseDownCapture={(event) => {
        // Preserve the focused chat while using the tab menu in another split.
        if (event.target instanceof Element) {
          if (event.button === 2 && event.target.closest("[data-tab-id]")) return;
          if (event.target.closest("#editor-tab-menu")) return;
          // Sidekick in another split follows the focused chat, including during clicks.
          if (event.target.closest("[data-sidekick-panel]")) return;
        }
        if (!focused) useEditor.getState().focusGroup(group.id);
      }}
    >
      <EditorTabs group={group} focused={focused} project={project} onReveal={onReveal} />
      <div id={`editor-group-body-${group.id}`} data-editor-body={group.id} className="relative flex min-h-0 flex-1 flex-col">
        {browserTabs.map((item) => (
          <BrowserTab key={item.key} tab={item} active={tab?.id === item.id}
            defaultZoom={browserZoom} defaultDevtoolsZoom={devtoolsZoom} />
        ))}
        {terminalTabs.map((item) => (
          <div id={`terminal-tab-host-${item.key}`} key={item.key} className={tab?.id === item.id ? "flex min-h-0 min-w-0 flex-1 flex-col bg-chrome" : "hidden"}>
            <TerminalPanelView
              terminalKey={item.key}
              editorTabId={item.id}
              cwd={item.cwd}
              shell={item.program || null}
              visible={tab?.id === item.id}
              focusNonce={tab?.id === item.id ? 1 : 0}
              clearNonce={0}
              onFirstInput={() => useEditor.getState().setTerminal(item.id, { used: true })}
              onOpened={(_key, _id, shell) => useEditor.getState().setTerminal(item.id, { shell, exited: false })}
              onExit={(_key, exitCode) => useEditor.getState().setTerminal(item.id, { exited: true, exitCode })}
              onError={(message) => workspace.reportError(message)}
            />
          </div>
        ))}
        {viewTabs.map(tab => (
          <div id={domId("editor-view-host", tab.id)} key={tab.id} className={tab.id === group.active ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}>
            <ViewTab
              tabId={tab.id}
              sidekickView={tab.sidekickView}
              id={domId("editor-view", tab.id)}
              tool={tab.tool}
              project={project || null}
              projectName={projectName}
              workspace={workspace}
              ui={ui}
              explorerReveal={explorerReveal}
              searchSeed={searchSeed}
              active={tab.id === group.active}
              onOpenTerminal={onOpenTerminal}
              onAddProject={onAddProject}
            />
          </div>
        ))}
        {activeFile ? (
          <div id={domId("editor-file-chrome", group.id)} className={activeFileReady ? "flex shrink-0 flex-col" : "flex min-h-0 min-w-0 flex-1 flex-col"}>
            <Breadcrumbs
              groupId={group.id}
              projectName={projectName}
              path={activeFile.path}
              external={external}
              onReveal={onReveal}
              actions={<>
                {markdownKey ? (
                  <MarkdownToolbar
                    groupId={group.id}
                    mode={markdownMode}
                    onMode={onMarkdownMode}
                    tocOpen={tocOpen}
                    onToggleToc={tocOpen ? closeToc : () => setTocKey(markdownKey)}
                  />
                ) : null}
                <button
                  id={`editor-tab-run-${group.id}`}
                  type="button"
                  title="Run file"
                  aria-label="Run file"
                  disabled={!project}
                  onClick={() => void runEditorFile(project, group.id)}
                  className="rounded p-1 text-emerald-400 hover:bg-zinc-800 hover:text-emerald-300 disabled:opacity-40"
                >
                  <Play id={`editor-tab-run-icon-${group.id}`} size={14} strokeWidth={1.75} />
                </button>
                {!external && (
                  <button
                    id={`file-diff-${group.id}`}
                    type="button"
                    onClick={() => onOpenDiff(activeFile.path)}
                    className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                    title="Open Git diff"
                    aria-label="Open Git diff"
                  >
                    <GitCompare id={`file-diff-icon-${group.id}`} size={13} />
                  </button>
                )}
              </>}
            />
            {doc ? <DiskChangedBar project={project} path={activeFile.path} doc={doc} /> : null}
            {activeFileStatus === "image" ? <ImagePreview project={project} path={activeFile.path} mtimeMs={doc?.mtimeMs ?? 0} /> : null}
            {activeFileStatus === "pdf" ? (
              <PdfPreview
                id={domId("pdf-preview", activeFile.id)}
                project={project}
                path={activeFile.path}
                mtimeMs={doc?.mtimeMs ?? 0}
                onOpenExternal={() => void workspace.openChange(project, activeFile.path, "default")}
              />
            ) : null}
            {(activeFileStatus === "binary" || activeFileStatus === "tooLarge" || activeFileStatus === "error") && doc ? (
              <BinaryNotice path={activeFile.path} doc={doc} onOpenExternal={() => void workspace.openChange(project, activeFile.path, "default")} />
            ) : null}
            {activeFileStatus === "loading" || activeFileStatus === "" ? <DocumentLoading id={domId("document-loading", activeFile.id)} /> : null}
          </div>
        ) : null}
        {tocOpen && activeFile && markdownModel ? (
          <MarkdownToc key={`toc-${markdownKey}`} groupId={group.id} model={markdownModel} onClose={closeToc} onJump={jumpToHeading} />
        ) : null}
        {activeFile && view ? (
          <MarkdownPreview key={markdownKey} groupId={group.id} project={project} path={activeFile.path} workspace={workspace}
            model={markdownModel} view={view} setView={setNavigation} readingPosition={readingPosition} />
        ) : null}
        {activeFileReady ? (
          <div id={domId("editor-code-host", group.id)} className={previewing ? "hidden" : "flex min-h-0 min-w-0 flex-1 flex-col"}>
            {isExcalidrawPath(activeFile.path) && sourceKey !== `${project}\0${activeFile.path}` ? (
              <Suspense fallback={<DocumentLoading id={domId("excalidraw-loading", activeFile.id)} />}>
                <ExcalidrawEditor
                  key={`${project}\0${activeFile.id}\0${activeFile.path}`}
                  model={documentModel(project, activeFile.path)!}
                  focused={focused}
                  onOpenAsText={() => setSourceKey(`${project}\0${activeFile.path}`)}
                />
              </Suspense>
            ) : (
              <CodeEditor
                project={project}
                groupId={group.id}
                tab={activeFile}
                ready={activeFileReady}
                focused={focused && !previewing}
                visible={!previewing}
                readingPosition={readingPosition}
                repos={repos}
                gitToken={gitToken}
              />
            )}
          </div>
        ) : null}
        {agentTab ? (
          <div id={domId("editor-agent-host", agentTab.id)} key={`${project}\0${agentTab.id}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
            <AgentChat
              scope={domId("editor-agent", agentTab.id)}
              repos={repos}
              project={project || null}
              agent={agentTab.agent}
              sessionName={agentTab.session}
              focusNonce={focused ? agentFocus : 0}
              groupId={group.id}
              onOpenDiff={onOpenDiff}
              onOpenSettings={onOpenAgentSettings}
            />
          </div>
        ) : null}
        {tab?.kind === "settings" || tab?.kind === "docs" || tab?.kind === "shortcuts" || tab?.kind === "browser" || tab?.kind === "terminal" || tab?.kind === "view" || tab?.kind === "file" || tab?.kind === "agent" ? null : body}
        <EditorDropOverlay groupId={group.id} />
      </div>
    </section>
  );
});

function startRatio(event: ReactPointerEvent, splitId: string, row: boolean) {
  const parent = event.currentTarget.parentElement;
  if (!parent || event.button !== 0) return;
  event.preventDefault();
  const rect = parent.getBoundingClientRect();
  const ratioOf = (pointer: PointerEvent) => {
    const raw = row ? (pointer.clientX - rect.left) / rect.width : (pointer.clientY - rect.top) / rect.height;
    return Math.min(0.85, Math.max(0.15, raw));
  };
  const paint = (ratio: number) => {
    const first = document.getElementById(`editor-split-first-${splitId}`);
    const second = document.getElementById(`editor-split-second-${splitId}`);
    if (first) first.style.flexBasis = `${ratio * 100}%`;
    if (second) second.style.flexBasis = `${(1 - ratio) * 100}%`;
  };
  const move = (moveEvent: PointerEvent) => paint(ratioOf(moveEvent));
  const up = (upEvent: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    useEditor.getState().setSplitRatio(splitId, ratioOf(upEvent), true);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

function EditorBranch({ node, groups, ...props }: { node: SplitNode; groups: Group[] } & Omit<GroupProps, "group" | "focused">) {
  const activeGroup = useEditor((state) => state.activeGroup);
  if (node.kind === "group") {
    const group = groups.find((item) => item.id === node.id);
    if (!group) return null;
    return <EditorGroup {...props} group={group} focused={group.id === activeGroup} />;
  }
  const row = node.orientation === "row";
  return (
    <div id={`editor-split-${node.id}`} className={cn("flex min-h-0 min-w-0 flex-1", row ? "flex-row" : "flex-col")}>
      <div id={`editor-split-first-${node.id}`} className="flex min-h-0 min-w-0 overflow-hidden" style={{ flexBasis: `${node.ratio * 100}%`, flexGrow: 0, flexShrink: 1 }}>
        <EditorBranch node={node.first} groups={groups} {...props} />
      </div>
      <div
        id={`editor-split-resize-${node.id}`}
        role="separator"
        aria-orientation={row ? "vertical" : "horizontal"}
        aria-label="Resize editor panes"
        aria-valuenow={Math.round(node.ratio * 100)}
        aria-valuemin={15}
        aria-valuemax={85}
        tabIndex={0}
        onPointerDown={(event) => startRatio(event, node.id, row)}
        onDoubleClick={() => useEditor.getState().setSplitRatio(node.id, 0.5)}
        onKeyDown={(event) => {
          const grow = row ? "ArrowRight" : "ArrowDown";
          const shrink = row ? "ArrowLeft" : "ArrowUp";
          if (event.key !== grow && event.key !== shrink) return;
          event.preventDefault();
          useEditor.getState().setSplitRatio(node.id, node.ratio + (event.key === grow ? 0.05 : -0.05));
        }}
        className={row ? "splitter splitter-vertical" : "splitter splitter-horizontal"}
      />
      <div id={`editor-split-second-${node.id}`} className="flex min-h-0 min-w-0 overflow-hidden" style={{ flexBasis: `${(1 - node.ratio) * 100}%`, flexGrow: 0, flexShrink: 1 }}>
        <EditorBranch node={node.second} groups={groups} {...props} />
      </div>
    </div>
  );
}

type AreaProps = Shared & { welcome: ReactNode };

/** Editor groups in a split tree. With no open tabs the welcome view fills the area. */
export const EditorArea = memo(function EditorArea({ welcome, ...props }: AreaProps) {
  const groups = useEditor((state) => state.groups);
  const tree = useEditor((state) => state.tree);
  const activeGroup = useEditor((state) => state.activeGroup);
  const [markdownMode, setMarkdownMode] = useState<MarkdownMode>(() => {
    const saved = readState<unknown>("markdownMode", "edit");
    return saved === "read" || saved === "live" ? saved : "edit";
  });
  const onMarkdownMode = useCallback((mode: MarkdownMode) => {
    setMarkdownMode(mode);
    writeState("markdownMode", mode);
  }, []);
  const [sideBySide, setSideBySide] = useState(() => readState("diffSideBySide", true));
  const empty = groups.every((group) => group.tabs.length === 0);

  const toggleSideBySide = useCallback(() => {
    setSideBySide((current) => {
      writeState("diffSideBySide", !current);
      return !current;
    });
  }, []);

  const branchProps = {
    ...props,
    markdownMode,
    onMarkdownMode,
    sideBySide,
    onToggleSideBySide: toggleSideBySide,
  };

  if (empty) {
    return (
      <div id="editor-area" data-editor-body={activeGroup} className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-900">
        {welcome}
        <EditorDropOverlay groupId={activeGroup} />
      </div>
    );
  }

  return (
    <div id="editor-area" className="flex min-h-0 min-w-0 flex-1 bg-zinc-900">
      <EditorBranch node={tree} {...branchProps} groups={groups} />
      <TabDragGhost />
    </div>
  );
});
