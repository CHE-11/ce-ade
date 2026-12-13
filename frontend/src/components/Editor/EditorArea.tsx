import { Columns2, FileText, GitCompare, Rows2 } from "lucide-react";
import { Activity, memo, useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { AgentChat } from "../Agent/AgentChat";
import { DocsPanel } from "../Docs/DocsPanel";
import { SettingsPanel } from "../Settings/SettingsPanel";
import { ShortcutsPanel } from "../Shortcuts/ShortcutsPanel";
import { SkillFileEditor } from "./SkillFileEditor";
import { TerminalView } from "../Terminal/TerminalView";
import { cn } from "../../lib/cn";
import { finishInteraction } from "../../lib/interaction-metrics";
import { diffDocumentPath } from "../../lib/editor-actions";
import { isPdfPath } from "../../lib/paths";
import { loadDocument } from "../../lib/monaco/documents";
import { useEditor, type AgentEditorTab, type BrowserEditorTab, type DocsEditorTab, type FileTab, type Group, type SettingsEditorTab, type ShortcutsEditorTab, type SplitNode, type TerminalEditorTab, type ViewEditorTab } from "../../lib/stores/editor";
import { useSettings } from "../../lib/stores/settings";
import { domId } from "../../lib/tree";
import type { GitUi, Workspace } from "../../lib/use-git-ui";
import { useRailDrag } from "../../lib/rail-drag";
import { useTabDrag, type TabDropZone } from "../../lib/tab-drag";
import { ViewTab } from "./ViewTab";
import { readState, writeState } from "../../lib/workspace-state";
import { Breadcrumbs } from "./Breadcrumbs";
import { BrowserTab } from "./BrowserTab";
import { CodeEditor } from "./CodeEditor";
import { DiffEditorTab } from "./DiffEditorTab";
import { BinaryNotice, DiskChangedBar, DocumentLoading } from "./DocumentNotices";
import { EditorTabs } from "./EditorTabs";
import { GraphTabView, PullRequestsTabView, StashTabView } from "./GitTabs";
import { ImagePreview } from "./ImagePreview";
import { PdfPreview } from "./PdfPreview";

type Shared = {
  project: string;
  projectName: string;
  workspace: Workspace;
  ui: GitUi;
  repos: string[];
  gitToken: string;
  onReveal: (path: string) => void;
  onCheckForUpdates: () => void;
  checkingUpdates: boolean;
  agentFocus: number;
  onOpenDiff: (path: string) => void;
  onOpenAgentSettings: () => void;
  explorerReveal: { path: string; nonce: number } | null;
  searchSeed: { text: string; nonce: number } | null;
  onOpenTerminal: (cwd: string) => void;
  onAddProject: () => void;
};

type GroupProps = Shared & {
  group: Group;
  focused: boolean;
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
  const drag = useTabDrag();
  const rail = useRailDrag();
  if (drag?.groupId === groupId && drag.zone) return <DropOverlay id={`editor-drop-${groupId}`} zone={drag.zone} />;
  if (rail?.editor?.groupId === groupId && rail.editor.zone && !rail.editor.tabGroupId) return <DropOverlay id={`editor-drop-${groupId}`} zone={rail.editor.zone} />;
  return null;
}

function TabDragGhost() {
  const drag = useTabDrag();
  if (!drag) return null;
  return (
    <div
      id="editor-tab-drag-ghost"
      className="pointer-events-none fixed z-50 flex max-w-56 items-center rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 shadow-lg"
      style={{ left: drag.x + 10, top: drag.y + 14 }}
    >
      <span id="editor-tab-drag-ghost-title" className="truncate">
        {drag.title}
      </span>
    </div>
  );
}

const KEPT_AGENTS = 3;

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
  onCheckForUpdates,
  checkingUpdates,
  agentFocus,
  onOpenDiff,
  onOpenAgentSettings,
  explorerReveal,
  searchSeed,
  onOpenTerminal,
  onAddProject,
  sideBySide,
  onToggleSideBySide,
}: GroupProps) {
  const tab = useEditor((state) => (group.active ? state.tabs[group.active] : undefined));
  useEffect(() => { finishInteraction("tab"); }, [group.active]);
  const diffPdfPath = tab?.kind === "diff" && isPdfPath(tab.path) && tab.status !== "deleted" ? diffDocumentPath(tab, project) : null;
  const diffPdfMtime = useEditor((state) => (diffPdfPath ? (state.docs[diffPdfPath]?.mtimeMs ?? 0) : 0));
  const doc = useEditor((state) => (tab?.kind === "file" ? state.docs[tab.path] : undefined));
  const tabs = useEditor((state) => state.tabs);
  const fileStatus = useEditor(
    useShallow((state) => {
      const next: Record<string, string> = {};
      for (const id of group.tabs) {
        const item = state.tabs[id];
        if (item?.kind === "file") next[item.path] = state.docs[item.path]?.status ?? "";
      }
      return next;
    }),
  );
  const unloadedFiles = group.tabs
    .flatMap((id) => {
      const item = tabs[id];
      return item?.kind === "file" && item.id === group.active && !fileStatus[item.path] ? [item.path] : [];
    })
    .join("\n");
  useEffect(() => {
    if (!project || !unloadedFiles) return;
    for (const path of unloadedFiles.split("\n")) void loadDocument(project, path);
  }, [project, unloadedFiles]);
  useEffect(() => {
    if (!project || !diffPdfPath) return;
    if (useEditor.getState().docs[diffPdfPath]?.status === "pdf") return;
    void loadDocument(project, diffPdfPath);
  }, [project, diffPdfPath]);
  const keptAgents = useRef<string[]>([]);
  if (tab?.kind === "agent") {
    keptAgents.current = [tab.id, ...keptAgents.current.filter((id) => id !== tab.id)].slice(0, KEPT_AGENTS);
  }
  let settingsTab: SettingsEditorTab | null = null;
  let docsTab: DocsEditorTab | null = null;
  let shortcutsTab: ShortcutsEditorTab | null = null;
  const browserTabs: BrowserEditorTab[] = [];
  const terminalTabs: TerminalEditorTab[] = [];
  const viewTabs: ViewEditorTab[] = [];
  const fileTabs: FileTab[] = [];
  const agentTabs: AgentEditorTab[] = [];
  for (const id of group.tabs) {
    const item = tabs[id];
    if (!settingsTab && item?.kind === "settings") settingsTab = item;
    if (!docsTab && item?.kind === "docs") docsTab = item;
    if (!shortcutsTab && item?.kind === "shortcuts") shortcutsTab = item;
    if (item?.kind === "browser") browserTabs.push(item);
    if (item?.kind === "terminal") terminalTabs.push(item);
    if (item?.kind === "view") viewTabs.push(item);
    if (item?.kind === "file") fileTabs.push(item);
    if (item?.kind === "agent") agentTabs.push(item);
  }
  const mountedAgents = agentTabs.filter((item) => item.id === tab?.id || keptAgents.current.includes(item.id));

  let body: ReactNode = null;
  if (!tab) {
    body = (
      <div id={`editor-group-empty-${group.id}`} className="flex flex-1 items-center justify-center text-xs text-zinc-600">
        Open a file from the explorer or press Ctrl+P.
      </div>
    );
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
  } else if (tab.kind === "skill") {
    body = <SkillFileEditor key={tab.id} tab={tab} focused={focused} />;
  }

  return (
    <section
      id={`editor-group-${group.id}`}
      aria-label="Editor group"
      className={cn("editor-group flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-zinc-900", focused && "editor-group-focused")}
      onMouseDownCapture={() => {
        if (!focused) useEditor.getState().focusGroup(group.id);
      }}
    >
      <EditorTabs group={group} focused={focused} project={project} onReveal={onReveal} />
      <div id={`editor-group-body-${group.id}`} data-editor-body={group.id} className="relative flex min-h-0 flex-1 flex-col">
        {settingsTab ? (
          <div id={`settings-tab-host-${group.id}`} className={tab?.id === settingsTab.id ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}>
            <SettingsPanel
              initialTab={settingsTab.section}
              selectedPrompt={workspace.selectedPrompt}
              onSaved={(settings) => {
                void workspace.applyAppSettings(settings);
                ui.bumpSecurityPlan();
                useSettings.getState().apply(settings);
              }}
              onAiSaved={() => void workspace.refreshAi()}
              onCheckForUpdates={onCheckForUpdates}
              checkingUpdates={checkingUpdates}
            />
          </div>
        ) : null}
        {docsTab ? (
          <div id={`docs-tab-host-${group.id}`} className={tab?.id === docsTab.id ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}>
            <DocsPanel initialTab={docsTab.section} />
          </div>
        ) : null}
        {shortcutsTab ? (
          <div id={`shortcuts-tab-host-${group.id}`} className={tab?.id === shortcutsTab.id ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}>
            <ShortcutsPanel active={tab?.id === shortcutsTab.id} />
          </div>
        ) : null}
        {browserTabs.map((item) => (
          <div id={`browser-tab-host-${item.key}`} key={item.key} className={tab?.id === item.id ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}>
            <BrowserTab tab={item} active={tab?.id === item.id} />
          </div>
        ))}
        {terminalTabs.map((item) => (
          <div id={`terminal-tab-host-${item.key}`} key={item.key} className={tab?.id === item.id ? "flex min-h-0 min-w-0 flex-1 flex-col bg-chrome" : "hidden"}>
            <TerminalView
              terminalKey={item.key}
              cwd={item.cwd}
              shell={item.program || null}
              visible={tab?.id === item.id}
              focusNonce={tab?.id === item.id ? 1 : 0}
              clearNonce={0}
              onOpened={(_key, _id, shell) => useEditor.getState().setTerminal(item.id, { shell, exited: false })}
              onExit={() => useEditor.getState().setTerminal(item.id, { exited: true })}
              onError={(message) => workspace.reportError(message)}
            />
          </div>
        ))}
        {viewTabs.map((item) => (
          <div id={domId("editor-view-host", item.id)} key={item.id} className={tab?.id === item.id ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}>
            <ViewTab
              id={domId("editor-view", item.id)}
              tool={item.tool}
              project={project || null}
              projectName={projectName}
              workspace={workspace}
              ui={ui}
              explorerReveal={explorerReveal}
              searchSeed={searchSeed}
              active={tab?.id === item.id}
              onOpenTerminal={onOpenTerminal}
              onAddProject={onAddProject}
            />
          </div>
        ))}
        {fileTabs.map((item) => {
          const active = tab?.id === item.id;
          const status = fileStatus[item.path] ?? "";
          return (
            <div id={domId("editor-file-host", item.id)} key={item.id} className={active ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}>
              {active ? (
                <Breadcrumbs
                  groupId={group.id}
                  projectName={projectName}
                  path={item.path}
                  onReveal={onReveal}
                  actions={
                    <button
                      id={`file-diff-${group.id}`}
                      type="button"
                      onClick={() => onOpenDiff(item.path)}
                      className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                      title="Open Git diff"
                      aria-label="Open Git diff"
                    >
                      <GitCompare id={`file-diff-icon-${group.id}`} size={13} />
                    </button>
                  }
                />
              ) : null}
              {active && doc ? <DiskChangedBar project={project} path={item.path} doc={doc} /> : null}
              {active && status === "image" ? <ImagePreview project={project} path={item.path} mtimeMs={doc?.mtimeMs ?? 0} /> : null}
              {active && status === "pdf" ? (
                <PdfPreview
                  id={domId("pdf-preview", item.id)}
                  project={project}
                  path={item.path}
                  mtimeMs={doc?.mtimeMs ?? 0}
                  onOpenExternal={() => void workspace.openChange(project, item.path, "default")}
                />
              ) : null}
              {active && (status === "binary" || status === "tooLarge" || status === "error") && doc ? (
                <BinaryNotice path={item.path} doc={doc} onOpenExternal={() => void workspace.openChange(project, item.path, "default")} />
              ) : null}
              {active && (status === "loading" || status === "") ? <DocumentLoading id={domId("document-loading", item.id)} /> : null}
              {status === "ready" ? (
                <CodeEditor project={project} groupId={group.id} tab={item} focused={focused && active} visible={active} repos={repos} gitToken={gitToken} />
              ) : null}
            </div>
          );
        })}
        {mountedAgents.map((item) => (
          <Activity key={item.id} mode={tab?.id === item.id ? "visible" : "hidden"}>
          <div id={domId("editor-agent-host", item.id)} className="flex min-h-0 min-w-0 flex-1 flex-col">
            <AgentChat
              scope={domId("editor-agent", item.id)}
              project={project || null}
              agent={item.agent}
              sessionName={item.session}
              focusNonce={focused && tab?.id === item.id ? agentFocus : 0}
              groupId={group.id}
              tabId={item.id}
              onOpenDiff={onOpenDiff}
              onOpenSettings={onOpenAgentSettings}
            />
          </div>
          </Activity>
        ))}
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
export function EditorArea({ welcome, ...props }: AreaProps) {
  const groups = useEditor((state) => state.groups);
  const tree = useEditor((state) => state.tree);
  const activeGroup = useEditor((state) => state.activeGroup);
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
}
