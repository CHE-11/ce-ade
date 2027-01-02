import { createPortal } from "react-dom";
import { ALL_COMPUTERS_VALUE, ComputerSelector } from "./ComputerSelector";
import { WorktreeSelector } from "./WorktreeSelector";
import { useHostComputers } from "../ConnectPanel/RemoteWorkbench";
import { ChatWorkspaceContext } from "../../ChatMode/ChatWorkspaceContext";
import { SavedChatRow, useSyncedChat } from "../../Agent/SavedChatRow";
import { AgentApprovalIcon } from "../../Agent/AgentApprovalIcon";
import { AgentQuestionIcon } from "../../Agent/AgentQuestionIcon";
import { AgentPlanIcon } from "../../Agent/AgentPlanIcon";
import { open as openFolder } from "@tauri-apps/plugin-dialog";
import {
  Archive,
  Monitor,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleSlash,
  CircleX,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Files,
  Focus,
  GitBranch,
  Folder,
  FolderOpen,
  FolderInput,
  FolderOutput,
  FolderPlus,
  Plus,
  Group,
  SlidersHorizontal,
  Globe,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  MessageSquareX,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  TreePine,
  Square,
  SquareTerminal,
  Trash2,
  X,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { AgentSession } from "../../../../../types/agents";
import type { ChatCheckout, Project, ProjectGroup } from "../../../../../types/git";
import { CHAT_ICONS_HOVER_CLASS, chatBackground, ProjectChatRow } from "./ProjectChatRow";
import { useComputers } from "@/lib/connect/computers";
import { backgroundProjects, hostProjectTree, useHostProjects, WatchProjects, type HostProjects } from "./host-projects";
import { useConnect } from "@/lib/stores/connect";
import { activityKey, projectChatActivity, rollupActivity, type AgentActivity, type AgentActivityKind } from "../../../lib/agent-activity";
import { chatLabel } from "../../../lib/agent-summary";
import { checkoutMarks, type CheckoutMark } from "../../../lib/chat-checkouts";
import { reconcile } from "../../../lib/runtime/background-jobs";
import { formatDuration } from "../../../lib/chat-stats";
import { lastRunDuration } from "../../../lib/stores/chat-stats";
import { cn } from "../../../lib/cn";
import { closeProjectTabs, confirmLeaveProject, diffDocumentPath, usePrompts } from "../../../lib/editor-actions";
import { chatCheckouts, openInTerminal, revealInExplorer } from "../../../lib/git-client";
import { openSavedProject, openSavedProjectTab } from "../../../lib/open-project";
import { fileName, filePath, joinPath, projectKey, sameProject } from "../../../lib/paths";
import { sessionKey, useAgents } from "../../../lib/stores/agents";
import { isDraftChat, type ProjectChat } from "../../../lib/project-chat-drafts";
import { isDraft } from "../../../lib/unused-chats";
import { activeTabOf, closeAgentEditorTabs, listedAgentTabs, listedTabs, tabTitle, useEditor, type Tab } from "../../../lib/stores/editor";
import { useLayout } from "../../../lib/stores/layout";
import { useTasks } from "../../../lib/stores/tasks";
import { useHostRuns } from "@/lib/connect/runs";
import { summarizeTerminals, terminalLabel, terminalStatus, useTerminals, type TerminalStatus, type TerminalTab } from "../../../lib/stores/terminals";
import { ALL_PROJECTS_ID, groupIdOf, useProjects } from "../../../lib/stores/projects";
import { useSettings } from "../../../lib/stores/settings";
import { domId, messageOf, pickedFolderPath } from "../../../lib/tree";
import { foldersPresent } from "../../../lib/workbench-client";
import { readState, writeState } from "../../../lib/workspace-state";
import { AgentBrandIcon, hasAgentBrand } from "../../Agent/AgentBrandIcon";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator, contextMenuPanelClass } from "../../ContextMenu";
import { ActionConfirmDialog } from "../../Dialogs/ActionConfirmDialog";
import { useNewProjectDialog } from "../../Dialogs/NewProjectDialog";
import { closeAgentFile } from "@/lib/standalone";
import { RecentFiles } from "../../RecentFiles";
import { FileIcon } from "../../Editor/FileIcon";
import { HeaderButton, projectMatchesQuery, ProjectSearchField } from "./ProjectsHeader";
import { ProjectsTreeSettings } from "./ProjectsTreeSettings";
import { chatIsFinished, closingKey, useProjectChats, type AgentChats } from "./useProjectChats";
import { useProjectDrop } from "./useProjectDrop";
import { FocusPanelView } from "./FocusPanelView";
import { chatProjects, includeProjects, scopeKey, useProjectScopeRevision } from "../../../lib/chat-projects";
import { selectProjects } from "../../../lib/project-selection";
import { needsRemovalConfirmation } from "./project-removal";
import { focusChatStatus, focusTerminalStatus, type FocusItem } from "../../../lib/projects-focus";
import { PanelRows, usePanelScroll } from "../../PanelRows";
import { beginComposerDrag } from "../../../lib/composer-drag";
import { AGENT_DRAFT_PRESENCE_EVENT, AGENT_FLUSH_DRAFT_EVENT, PROJECT_DROP_EVENT, projectFolders, projectTabDrop, type ProjectDrop } from "../../../lib/agent-context";
import { openNewAgentChat } from "../../../lib/reuse-editor-tab";
import { Network } from "lucide-react";
import { openNewOrchestrator, useOrchestratorAvailability } from "../../../lib/orchestrator";
import { orchestrationRows } from "./orchestrator-tree";
import { managedChat, prepareManagedClose, stopManagedChat } from "../../../lib/orchestrator-lifecycle";
import { readProjectsTreeView, writeProjectsTreeView as patchView } from "./projects-tree-view";
import { projectChatKey } from "./project-chat-order";
import { reorderSiblingKeys } from "./project-order";
import { useComputerViewAvailable, useProjectsTreeView } from "./useProjectsTreeView";
import { mergeProjectsByProject, orderMergedChats, type MergeProjectSource, type MergedProject } from "./merged-projects";

type DragKind = "project" | "group" | "chat" | "tab" | "all";
/** A null parent orders the projects themselves, otherwise the project's chats. */
type ManualList = { projectId: string | null; keys: string[] };

function moveRow({ projectId, keys }: ManualList, key: string, target: string, after: boolean) {
  const view = readProjectsTreeView();
  if (projectId === null) {
    if (view.projectSort !== "manual") return;
    const next = reorderSiblingKeys(view.manualProjectOrder, keys, key, target, after);
    if (next) patchView({ manualProjectOrder: next });
    return;
  }
  if (view.chatSort !== "manual") return;
  const next = reorderSiblingKeys(view.manualChatOrder[projectId] ?? [], keys, key, target, after);
  if (next) patchView({ manualChatOrder: { ...view.manualChatOrder, [projectId]: next } });
}

function moveRowByKey(event: ReactKeyboardEvent<HTMLElement>, list: ManualList, key: string) {
  if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
  event.preventDefault();
  event.stopPropagation();
  const down = event.key === "ArrowDown";
  const target = list.keys[list.keys.indexOf(key) + (down ? 1 : -1)];
  if (!target) return;
  const row = event.currentTarget;
  moveRow(list, key, target, down);
  requestAnimationFrame(() => {
    const current = row.isConnected ? row : document.getElementById(row.id);
    if (document.activeElement === document.body) current?.focus({ preventScroll: true });
    current?.scrollIntoView({ block: "nearest" });
  });
}

function manualRowStyle(dropTarget: string | null, key: string) {
  return cn("cursor-grab",
    dropTarget === `before:${key}` && "shadow-[inset_0_2px_0_var(--color-sky-500)]",
    dropTarget === `after:${key}` && "shadow-[inset_0_-2px_0_var(--color-sky-500)]");
}

type Props = {
  sidebar?: boolean;
  visible?: boolean;
  explorerHost?: HTMLElement | null;
  focusOnly?: boolean;
  onFocusOpen?: () => void;
  onAddProject: () => void;
};

const TREE_KEY = "projects-tree";

function ChatRunTime({ id, project, agent, name }: { id: string; project: string; agent: string; name: string }) {
  const key = sessionKey(agent, name);
  const startedAt = useAgents(state => state.projectSessions(project)?.[key]?.running?.startedAt);
  return <RunTime id={id} startedAt={startedAt} duration={startedAt == null ? lastRunDuration(project, key) : undefined} />;
}

function RunTime({ id, startedAt, duration }: { id: string; startedAt?: number | null; duration?: number | null }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (startedAt == null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  const ms = startedAt == null ? duration : now - startedAt;
  if (ms == null) return null;
  const time = formatDuration(ms);
  const label = startedAt == null ? `Last run took ${time}` : `Running for ${time}`;
  return (
    <span id={id} title={label} aria-label={label} className="shrink-0 text-[11px] font-normal whitespace-nowrap text-zinc-400 tabular-nums">
      {time}
    </span>
  );
}

function chatName(session: AgentSession) {
  return session.title?.trim() || session.requestSummary?.trim() || session.name || "Chat";
}

type MenuPoint = { x: number; y: number };

type TreeMenu =
  | (MenuPoint & { kind: "project"; project: Project; ids?: string[]; remoteIds?: string[] })
  | (MenuPoint & { kind: "hostProject"; rowId: string; name: string; expandKey: string; remoteIds: string[] })
  | (MenuPoint & { kind: "files"; project: Project })
  | (MenuPoint & { kind: "tabs"; project: Project })
  | (MenuPoint & { kind: "terminals"; project: Project })
  | (MenuPoint & { kind: "tab"; project: Project; tab: Tab })
  | (MenuPoint & { kind: "agent"; project: Project; agent: string })
  | (MenuPoint & { kind: "chat" | "hostChat"; project: Project; agent: string; session: ProjectChat })
  | (MenuPoint & { kind: "group"; group: ProjectGroup })
  | (MenuPoint & { kind: "panel" });

function filled(value: string | null | undefined) {
  if (!value || !value.trim()) return null;
  return value;
}

/** Copy text for a tab, plus a filesystem path the file manager can show. */
function tabLocations(projectPath: string, tab: Tab) {
  switch (tab.kind) {
    case "file": {
      const copy = filePath(projectPath, tab.path);
      return { copy: filled(copy), relative: filled(tab.path), reveal: filled(copy) };
    }
    case "diff": {
      const inside = diffDocumentPath(tab, projectPath);
      const copy = inside ? joinPath(projectPath, inside) : joinPath(tab.repo, tab.path);
      return { copy: filled(copy), relative: filled(inside ?? tab.path), reveal: filled(copy) };
    }
    case "terminal":
      return { copy: filled(tab.cwd), relative: null, reveal: filled(tab.cwd) };
    case "browser":
      return { copy: filled(tab.url), relative: null, reveal: null };
    case "graph":
    case "prs":
      return { copy: filled(tab.repo), relative: null, reveal: filled(tab.repo) };
    case "stash": {
      if (!tab.path) return { copy: filled(tab.repo), relative: null, reveal: filled(tab.repo) };
      const copy = joinPath(tab.repo, tab.path);
      return { copy: filled(copy), relative: filled(tab.path), reveal: filled(copy) };
    }
    case "changes":
    case "settings":
    case "docs":
    case "shortcuts":
    case "apiChat":
    case "agent":
    case "plan":
    case "view":
    case "skill":
      return { copy: null, relative: null, reveal: null };
  }
}

/** Saved work. A live terminal is still running, and a pinned tab stays put. */
function tabIsFinished(projectPath: string, tab: Tab, dirty: ReadonlySet<string>, live: boolean) {
  if (tab.pinned) return false;
  if (tab.kind === "terminal") return tab.exited;
  if (!live) return true;
  if (tab.kind === "file") return !dirty.has(tab.path);
  if (tab.kind === "diff") {
    const path = diffDocumentPath(tab, projectPath);
    return !path || !dirty.has(path);
  }
  return true;
}

function tabOpenIcon(tab: Tab) {
  const id = domId("project-tab-menu-open-glyph", tab.id);
  switch (tab.kind) {
    case "file":
    case "diff":
      return <FileIcon id={id} path={tab.path} />;
    case "stash":
      return tab.path ? <FileIcon id={id} path={tab.path} /> : <Files id={id} size={14} />;
    case "terminal":
      return <SquareTerminal id={id} />;
    case "browser":
      return <Globe id={id} />;
    default:
      return <Files id={id} size={14} />;
  }
}

// Hidden workspaces must not run a second Focus summary for the same chats.
export const ProjectFocusVisible = createContext(true);

export const ProjectsPanel = memo(function ProjectsPanel(props: Props) {
  const computers = useHostComputers();
  const remote = useConnect(state => state.remote);
  const view = useProjectsTreeView();
  const settingsCombined = useComputerViewAvailable() && view.computerView !== "selector";
  const allComputers = !settingsCombined && !!computers.length && view.allComputers;
  const combined = settingsCombined || allComputers;
  const host = !combined && (props.sidebar || props.focusOnly) && computers.some(device => device.id === remote) ? remote : "";
  return <>
    {combined && props.visible !== false && computers.map(device => <WatchProjects key={device.id} host={device.id}/>)}
    {!settingsCombined && !!computers.length && props.visible !== false && !props.focusOnly && (
      <div id="projects-selectors" className="@container mx-2 my-1 flex min-w-0 shrink-0 items-center gap-1">
        <ComputerSelector
          computers={computers}
          value={allComputers ? ALL_COMPUTERS_VALUE : host}
          onChange={next => {
            if (next === ALL_COMPUTERS_VALUE) {
              patchView({ allComputers: true });
              return;
            }
            if (view.allComputers) patchView({ allComputers: false });
            useConnect.setState({ remote: next });
          }}
        />
        <WorktreeSelector key={allComputers ? ALL_COMPUTERS_VALUE : host} host={host} all={allComputers} computers={computers}/>
      </div>
    )}
    <ProjectsTree key={allComputers ? "all-computers" : settingsCombined ? "combined" : host} {...props} host={host} combined={combined} mergeByProject={allComputers} computers={computers}/>
  </>;
});

const ProjectsTree = memo(function ProjectsTree({ host, combined, mergeByProject, computers, visible = true, explorerHost, focusOnly = false, onFocusOpen, onAddProject }: Props & { host: string; combined: boolean; mergeByProject: boolean; computers: ReturnType<typeof useHostComputers> }) {
  useProjectScopeRevision();
  const chatWorkspace = useContext(ChatWorkspaceContext);
  const view = useProjectsTreeView();
  const localComputerName = useConnect(state => state.view?.name?.trim()) || "This computer";
  const currentChat = useEditor(state => {
    const tab = activeTabOf(state);
    return tab?.kind === "agent" ? tab : null;
  });
  const focusVisible = useContext(ProjectFocusVisible) && view.showFocus && (visible || Boolean(explorerHost));
  const treeVisible = visible && !focusOnly;
  const activityVisible = treeVisible || (focusVisible && view.focusEnabled);
  const treeKey = mergeByProject ? TREE_KEY + ":all-computers" : combined ? TREE_KEY + ":computers" : host ? TREE_KEY + ":" + host : TREE_KEY;
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => readState<Record<string, boolean>>(treeKey, {}));
  const remote = useConnect(state => combined ? state.remote : host);
  const source = useHostProjects(state => state.source?.host === remote ? state.source : undefined);
  const archiving = useHostProjects(state => state.archiving);
  const hostSeen = useHostProjects(state => state.seen);
  const links = useComputers(state => combined ? state : undefined);
  const local = useProjectChats({ visible: !host && visible, treeVisible: !host && treeVisible, activityVisible: !host && activityVisible, expanded });
  const hosts = useMemo(() => computers.flatMap(device => {
    if (!combined && device.id !== host) return [];
    const link = links?.[device.id];
    const active = source?.host === device.id;
    const commands = active ? source : backgroundProjects(device.id, link);
    const tree = hostProjectTree(device.id, commands, view, local.compareProjects, hostSeen);
    return [{ device, link, source: commands, tree }];
  }), [combined, computers, host, links, source, view, local.compareProjects, hostSeen]);
  type HostEntry = (typeof hosts)[number];
  type CombinedProjectSource = MergeProjectSource & { owner?: HostEntry };
  const owners = useMemo(() => new Map(hosts.flatMap(owner =>
    owner.tree.ordered.map(project => [project.id, owner] as const))), [hosts]);
  const paired = host ? hosts[0]?.tree : undefined;
  const grouped = combined && !mergeByProject && view.computerView === "grouped";
  const showLocal = () => {
    if (combined && useConnect.getState().remote) useConnect.setState({ remote: "" });
  };
  const {
    projects, activeId, liveProject, questions, approvals, activity, liveRunning, turns, agentNames, chats,
    ordered, plans, attentionIds, visibleProjects, statusFor, displayedChats, openChat,
  } = paired ?? local;
  const {
    runtime, setChats, chatsRef, turnsRef, closing, pendingOpens, onDisk, setOnDisk, gitStatuses,
    editorProject, tabStamp, savedRevision, compareProjects, dirtyProjectIds, loadProject,
    hiddenChats, changeHidden, hideChat, openTab,
  } = local;
  const allOrdered = useMemo(() => combined
    ? [...ordered, ...hosts.flatMap(owner => owner.tree.ordered)].sort(compareProjects)
    : ordered, [combined, ordered, hosts, compareProjects]);
  const allMergedProjects = useMemo(() => {
    if (!mergeByProject) return [];
    const sources: CombinedProjectSource[] = [
      ...ordered.map(project => ({
        project,
        computerId: "",
        computerName: localComputerName,
        projectUuid: project.id,
      })),
      ...hosts.flatMap(owner => owner.tree.ordered.map(project => ({
        project,
        computerId: owner.device.id,
        computerName: owner.device.name,
        projectUuid: owner.tree.projectUuids.get(project.id),
        owner,
      }))),
    ];
    return mergeProjectsByProject(sources, compareProjects);
  }, [mergeByProject, ordered, hosts, localComputerName, compareProjects]);
  const localGroups = useProjects(state => state.groups);
  const groups = useMemo(() => host || combined ? [] : localGroups, [host, combined, localGroups]);
  const localFiles = useLayout(state => state.projectsExplorerProjectId);
  const filesProjectId = host ? (source?.browsing ? activeId : null) : localFiles;
  const singleOpen = useSettings((state) => state.singleProjectOpen);
  const orchestratorUnavailable = useOrchestratorAvailability();
  const [collapsedAgents, setCollapsedAgents] = useState<Record<string, boolean>>({});
  const [focusedGroupId, setFocusedGroupId] = useState<string | null>(null);
  const [focusedProjectId, setFocusedProjectId] = useState<string | null>(null);
  const [settingsMenu, setSettingsMenu] = useState<{ x: number; y: number } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [projectQuery, setProjectQuery] = useState("");
  const [worktrees, setWorktrees] = useState<Record<string, ChatCheckout>>({});
  const chatDirectories = useMemo(() => {
    if (host || !treeVisible) return "";
    const paths = new Set<string>();
    for (const project of projects) {
      if (!project.localPath) continue;
      for (const agent of chats[projectKey(project.path)]?.agents ?? []) {
        for (const session of agent.sessions) paths.add(session.cwd || project.path);
      }
    }
    return [...paths].sort().join("\0");
  }, [treeVisible, projects, chats]);
  useEffect(() => {
    if (!chatDirectories) return;
    let cancelled = false;
    const load = () => chatCheckouts(chatDirectories.split("\0")).then(next => {
      if (!cancelled) setWorktrees(current => JSON.stringify(current) === JSON.stringify(next) ? current : next);
    }).catch(() => undefined);
    void load();
    // A running chat can switch its branch.
    const stop = reconcile(load, 15_000, "focus");
    return () => { cancelled = true; stop(); };
  }, [chatDirectories]);
  const localMarks = useMemo(() => {
    const marks = new Map<string, CheckoutMark>();
    for (const project of host ? [] : projects) {
      if (!project.localPath) continue;
      const rows = (chats[projectKey(project.path)]?.agents ?? []).flatMap(agent => agent.sessions.map(session => ({
        key: activityKey(project.path, agent.name, session.name), checkout: worktrees[session.cwd || project.path],
      })));
      for (const [key, mark] of checkoutMarks(rows)) marks.set(key, mark);
    }
    return marks;
  }, [host, projects, chats, worktrees]);
  const [menu, setMenu] = useState<TreeMenu | null>(null);
  const [renaming, setRenaming] = useState<{ key: string; value: string } | null>(null);
  const [renamingGroup, setRenamingGroup] = useState<{ id: string; value: string } | null>(null);
  const [moveMenu, setMoveMenu] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [projectDrag, setProjectDrag] = useState<{ kind: DragKind; id: string; label: string; x: number; y: number } | null>(null);
  const [stopping, setStopping] = useState<Record<string, boolean>>({});
  const [missingPrompt, setMissingPrompt] = useState<Project | null>(null);
  const [confirmCloseAll, setConfirmCloseAll] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  // Find must see collapsed assignments without rewriting the saved tree.
  const [findExpansion, setFindExpansion] = useState<Record<string, boolean> | null>(null);
  useEffect(() => {
    const panel = rootRef.current;
    if (!panel) return;
    const find = () => setFindExpansion(current => panel.querySelector("[data-find-bar]") ? current ?? {} : null);
    find();
    panel.addEventListener("ce-ade-panel-find", find);
    return () => panel.removeEventListener("ce-ade-panel-find", find);
  }, []);
  const teamExpansion = findExpansion ?? expanded;
  const { dragOver, dropHandlers } = useProjectDrop(rootRef, !focusOnly && !host);
  const scrollRef = usePanelScroll(null);
  const projectDragApi = useRef({
    hit: (_x: number, _y: number, _kind: "project" | "group", _id: string): string | null => null,
    drop: (_kind: "project" | "group", _id: string, _target: string | null) => undefined as void,
  });
  const stopProjectDrag = useRef<(() => void) | null>(null);
  const suppressProjectClick = useRef(false);
  const renamingGroupRef = useRef<{ id: string; value: string } | null>(null);
  const groupRenameArmed = useRef(false);
  /** Path key the user just collapsed while selecting it, so selection does not open it again. */
  const leaveClosed = useRef<string | null>(null);
  const renamingRef = useRef<{ key: string; value: string } | null>(null);
  const renameArmed = useRef(false);
  const dirtyPaths = useEditor((state) =>
    Object.values(state.docs)
      .filter((doc) => doc.dirty)
      .map((doc) => doc.path)
      .join("\0"),
  );
  const focusActive = focusVisible && view.focusEnabled && !view.focusCollapsed;
  const hostRuns = useHostRuns(state => remote && state.current?.host === remote &&
    state.current.workspace === source?.workspace ? state.current.list : undefined);
  const hostTerminals = useMemo(() => hostRuns?.map((run, index) => ({
    ...run, label: run.task || "Terminal " + (index + 1),
    status: terminalStatus({ shell: run.id, hasCommand: !!run.task, exited: run.exit !== null, exitCode: run.exit }),
    open() {
      const current = useHostRuns.getState().current;
      if (current?.host === remote && current.workspace === source?.workspace) current.show(run.id);
    },
  } as const)), [hostRuns, remote, source?.workspace]);
  const panelTerminals = useTerminals((state) => !remote && (focusActive || (treeVisible && !view.hideTerminals)) ? state.terminals : null);
  const focusedKey = useEditor((state) => {
    if (!treeVisible || remote) return "";
    const tab = activeTabOf(state);
    if (!state.project || !tab) return "";
    const root = projectKey(state.project);
    if (tab.kind === "agent") return `agent\0${root}\0${tab.agent}\0${tab.session}`;
    return `tab\0${root}\0${tab.id}`;
  });
  const lastTabsByProjectRef = useRef(new Map<string, ReturnType<typeof listedTabs>>());
  const tabsByProject = useMemo(() => {
    if (host || !activityVisible) return lastTabsByProjectRef.current;
    const map = new Map<string, ReturnType<typeof listedTabs>>();
    for (const project of ordered) map.set(project.id, listedTabs(project.path));
    lastTabsByProjectRef.current = map;
    return map;
  }, [activityVisible, ordered, tabStamp, activeId, editorProject, savedRevision]);

  const terminalsByProject = useMemo(() => {
    const rows = new Map<string, { panel: TerminalTab[]; statuses: TerminalStatus[] }>();
    if (!panelTerminals) return rows;
    const byPath = new Map<string, TerminalTab[]>();
    for (const tab of panelTerminals) {
      const list = byPath.get(tab.project);
      if (list) list.push(tab);
      else byPath.set(tab.project, [tab]);
    }
    for (const project of ordered) {
      const panel = (byPath.get(projectKey(project.path)) ?? []).filter(tab =>
        !tab.projectId || tab.projectId === project.id || tab.projectId === tab.project);
      const statuses: TerminalStatus[] = panel.map(terminalStatus);
      for (const tab of tabsByProject.get(project.id) ?? []) {
        if (tab.kind !== "terminal") continue;
        statuses.push(editorProject && sameProject(editorProject, project.path) ? terminalStatus(tab) : "Saved");
      }
      if (statuses.length) rows.set(project.id, { panel, statuses });
    }
    return rows;
  }, [panelTerminals, ordered, tabsByProject, editorProject]);

  const setOpen = (key: string, open: boolean) => {
    setExpanded((current) => {
      const grouping = key.startsWith("group:");
      const next: Record<string, boolean> = {};
      if (grouping) {
        Object.assign(next, current);
        if (open) delete next[key];
        else next[key] = false;
      } else if (open && singleOpen) {
        for (const [item, value] of Object.entries(current)) {
          if (item.startsWith("group:")) next[item] = value;
        }
        next[key] = true;
      } else {
        Object.assign(next, current);
        if (open) next[key] = true;
        else delete next[key];
      }
      writeState(treeKey, next);
      return next;
    });
  };

  const revealedChild = useRef("");
  useEffect(() => {
    if (focusedKey === revealedChild.current) return;
    const [, root, agent, name] = focusedKey.split("\0");
    if (!name?.startsWith("assignment-")) { revealedChild.current = ""; return; }
    const parent = chats[root]?.agents.find(a => a.name === agent)?.sessions.find(s => s.name === name)?.orchestratorId;
    if (!parent) return;
    revealedChild.current = focusedKey;
    const key = `group:orchestrator:${parent}`;
    if (expanded[key] === false) setOpen(key, true);
    const project = ordered.find(item => projectKey(item.path) === root);
    if (!project) return;
    const merged = allMergedProjects.find(group => group.sources.some(item => item.project.id === project.id));
    const section = view.agents === "computer" ? domId("project-chat-computer-group", project.id) : `${merged?.id ?? project.id}:${agent}`;
    setCollapsedAgents(current => current[section] ? { ...current, [section]: false } : current);
  }, [focusedKey, chats, expanded, ordered, allMergedProjects, view.agents]);

  // A catalog refresh or a background turn must leave the user's folders alone.
  const currentId = remote ? hosts.find(owner => owner.device.id === remote)?.tree.activeId : activeId;
  const activePath = allOrdered.find(project => project.id === currentId)?.path;
  const activeExpandKey = mergeByProject
    ? allMergedProjects.find(group => group.sources.some(item => item.project.id === currentId))?.expandKey
    : activePath ? projectKey(activePath) : undefined;
  useEffect(() => {
    if (focusOnly || !activeExpandKey) return;
    const key = activeExpandKey;
    const collapsedOnSelect = leaveClosed.current === key;
    leaveClosed.current = null;
    setExpanded((current) => {
      const keepGroups = (next: Record<string, boolean>) => {
        for (const [item, value] of Object.entries(current)) {
          if (item.startsWith("group:")) next[item] = value;
        }
        return next;
      };
      if (collapsedOnSelect) {
        const next: Record<string, boolean> = singleOpen ? {} : { ...current };
        if (singleOpen) keepGroups(next);
        if (!singleOpen) delete next[key];
        const unchanged = Object.keys(current).length === Object.keys(next).length && Object.keys(next).every((item) => current[item] === next[item]);
        if (unchanged) return current;
        writeState(treeKey, next);
        return next;
      }
      const onlyThis = Object.keys(current).filter((item) => !item.startsWith("group:")).every((item) => item === key);
      if (current[key] && (!singleOpen || onlyThis)) return current;
      const next = singleOpen ? keepGroups({ [key]: true }) : { ...current, [key]: true };
      writeState(treeKey, next);
      return next;
    });
  }, [activeExpandKey, singleOpen, focusOnly, treeKey]);

  const activeGroupId = groups.find((group) => activeId !== null && group.projectIds.includes(activeId))?.id ?? null;
  useEffect(() => {
    if (focusOnly) return;
    if (!activeGroupId) return;
    const key = `group:${activeGroupId}`;
    setExpanded((current) => {
      if (current[key] !== false) return current;
      const next = { ...current };
      delete next[key];
      writeState(treeKey, next);
      return next;
    });
  }, [activeGroupId, focusOnly]);

  useEffect(() => {
    setMoveMenu(false);
  }, [menu]);

  const projectActivity = (project: Project, rows: ReturnType<typeof displayedChats>["flatChats"]) => {
    const sessions = rows.filter(row => !row.session.transcript)
      .map(({ agentName, session }) => ({ agent: agentName, session: session.name, recordId: session.recordId, phase: session.orchestration?.phase }));
    const tree = owners.get(project.id)?.tree ?? local;
    return projectChatActivity(project.path, sessions, tree.activity, tree.turns, tree.liveProject, tree.liveRunning, tree);
  };

  const projectNeedle = searchOpen ? projectQuery.trim().toLowerCase() : "";
  // Git status is only available on this computer. Keep that filter scoped
  // to Selector and leave its saved value intact while viewing all computers.
  const localRows = combined && !view.needsAttentionOnly ? ordered : visibleProjects;
  const visibleById = useMemo(() => new Map(localRows.map(project => [project.id, project])), [localRows]);

  const toggleProjectSearch = () => {
    if (searchOpen) {
      setSearchOpen(false);
      setProjectQuery("");
      return;
    }
    setSearchOpen(true);
  };

  const toggleSingleOpen = () => {
    void useSettings
      .getState()
      .saveSingleProjectOpen(!singleOpen)
      .catch((caught) => notice(messageOf(caught)));
  };

  const lastExpanded = useRef(expanded);
  useEffect(() => {
    const previous = lastExpanded.current;
    lastExpanded.current = expanded;
    if (host || !activityVisible) return;
    const refresh = () => {
      for (const project of ordered) {
        if (project.id === activeId || expanded[projectKey(project.path)]) loadProject(project);
      }
    };
    for (const project of ordered) {
      const key = projectKey(project.path);
      const parent = groups.find((group) => group.projectIds.includes(project.id));
      const reopened = parent && previous["group:" + parent.id] === false && expanded["group:" + parent.id] !== false;
      if (expanded[key] && (!previous[key] || reopened)) loadProject(project);
    }
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [activityVisible, expanded, ordered, activeId, groups, loadProject]);

  const conversation = useSyncedChat("project-conversation");
  const [reviewed, setReviewed] = useState<Set<string>>(() => new Set());
  const openPanelTerminal = async (project: Project, tab: TerminalTab) => {
    if (!(await openSavedProject(project.id))) return false;
    const store = useTerminals.getState();
    if (!store.terminals.some(item => item.project === projectKey(project.path) && item.key === tab.key && item.sessionKey === tab.sessionKey)) return false;
    useLayout.getState().showTool("terminal");
    store.activate(project.path, tab.key);
    return true;
  };

  const focusItems = useMemo(() => {
    if (!focusActive) return [];
    const items: FocusItem[] = [];
    for (const project of allOrdered) {
      const owner = owners.get(project.id);
      const { chats, approvals, questions, statusFor, activity, plans, openChat } = owner?.tree ?? local;
      const path = projectKey(project.path);
      const name = project.name || fileName(project.path);
      for (const agent of chats[path]?.agents ?? []) {
        for (const session of agent.sessions) {
          const key = activityKey(project.path, agent.name, session.name);
          const status = focusChatStatus(approvals.includes(key), questions.includes(key),
            statusFor(project.path, agent.name, session)?.kind, activity[key]?.activity.kind === "done", plans.has(key));
          if (!status) continue;
          items.push({
            key, project: name, title: session.title?.trim() || session.name, kind: "chat", status,
            displayTitle: chatLabel(session),
            open: async () => {
              if (!owner) showLocal();
              if (await openChat(project, agent.name, session.name)) onFocusOpen?.();
            },
          });
        }
      }
      if (remote) {
        if (owner?.device.id === remote && owner.tree.activeId === project.id) {
          for (const run of hostTerminals ?? []) {
            const status = focusTerminalStatus(run.status, !!run.task);
            const key = JSON.stringify([path, "agent-run", run.id]);
            if (!status || (status === "complete" && reviewed.has(key))) continue;
            items.push({
              key, project: name, title: run.label, kind: "terminal", status,
              open: async () => {
                run.open();
                if (status === "complete") setReviewed(previous => new Set(previous).add(key));
                onFocusOpen?.();
              },
            });
          }
        }
        continue;
      }
      for (const tab of terminalsByProject.get(project.id)?.panel ?? []) {
        const status = focusTerminalStatus(terminalStatus(tab), Boolean(tab.task || tab.command));
        const key = JSON.stringify([path, "panel", tab.key, tab.sessionKey, tab.taskRunId, tab.id]);
        if (!status || (status === "complete" && reviewed.has(key))) continue;
        items.push({
          key, project: name, title: tab.task || (tab.command ? "Terminal" : tab.title), kind: "terminal", status,
          open: async () => {
            showLocal();
          if (!await openPanelTerminal(project, tab)) return;
            if (status === "complete") setReviewed(previous => new Set(previous).add(key));
            onFocusOpen?.();
          },
        });
      }
      if (!editorProject || !sameProject(editorProject, project.path)) continue;
      for (const tab of tabsByProject.get(project.id) ?? []) {
        if (tab.kind !== "terminal") continue;
        const status = focusTerminalStatus(terminalStatus(tab), tab.hasCommand);
        const key = JSON.stringify([path, "editor", tab.key, tab.id]);
        if (!status || (status === "complete" && reviewed.has(key))) continue;
        items.push({
          key, project: name, title: tab.hasCommand ? "Editor terminal" : tab.title, kind: "terminal", status,
          open: async () => {
            const current = useEditor.getState().tabs[tab.id];
            if (current?.kind !== "terminal" || current.key !== tab.key) return;
            showLocal();
            if (!await openSavedProjectTab(project, current)) return;
            if (status === "complete") setReviewed(previous => new Set(previous).add(key));
            onFocusOpen?.();
          },
        });
      }
    }
    return items;
  }, [focusActive, allOrdered, owners, chats, approvals, questions, plans, activity, turns, liveProject, liveRunning,
    terminalsByProject, editorProject, tabsByProject, reviewed, onFocusOpen, remote, hostTerminals]);

  const stopChats = (project: Project, agent: string, sessions: string[]) => {
    const keys = sessions.map((session) => activityKey(project.path, agent, session));
    if (keys.length === 0 || keys.every((key) => stopping[key])) return;
    setStopping((current) => ({ ...current, ...Object.fromEntries(keys.map((key) => [key, true])) }));
    void (async () => {
      const results = await Promise.allSettled(sessions.map(session => managedChat(session)
        ? stopManagedChat(project.path, agent, session)
        : useAgents.getState().stopChat(project.path, agent, session)));
      setStopping((current) => {
        const next = { ...current };
        for (const key of keys) delete next[key];
        return next;
      });
      const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
      if (failed) notice(messageOf(failed.reason));
      loadProject(project);
    })();
  };

  const runningChats = (project: Project, agent: AgentChats) =>
    agent.sessions.filter((session) => statusFor(project.path, agent.name, session)?.kind === "running").map((session) => session.name);

  const startAgent = (project: Project, extras: Project[] = []) => {
    void (async () => {
      if (!(await openSavedProject(project.id))) return;
      const store = useAgents.getState();
      const current = store.project && sameProject(store.project, project.path) ? store.active.agent : "";
      const agent = [current, useSettings.getState().agents.defaultAgent, agentNames[0] ?? ""].find((name) =>
        agentNames.some((item) => item.toLowerCase() === name.toLowerCase()),
      );
      if (!agent || !store.project || !sameProject(store.project, project.path)) return;
      const id = openNewAgentChat(agent);
      if (!id) return;
      const tab = useEditor.getState().tabs[id];
      if (tab?.kind === "agent" && extras.length) includeProjects(project.path, tab.agent, tab.session, extras);
      setOpen(projectKey(project.path), true);
    })();
  };

  const startAgentChat = (project: Project, agent: string) => {
    const owner = owners.get(project.id);
    if (owner) return owner.source.start(owner.tree.workspaceIds.get(project.id)!, agent);
    showLocal();
    void (async () => {
      if (!(await openSavedProject(project.id))) return;
      if (openNewAgentChat(agent)) setOpen(projectKey(project.path), true);
    })();
  };

  const removeProjects = (ids: string[]) => {
    void (async () => {
      const { activeId, projects } = useProjects.getState();
      const leaving = activeId === ALL_PROJECTS_ID
        ? projects.filter(project => !ids.includes(project.id)).length < 2
        : activeId && ids.includes(activeId);
      if (leaving && !(await confirmLeaveProject(ids.length === 1 ? "remove this project" : "remove these projects"))) return;
      if (needsRemovalConfirmation(ids, turnsRef.current, chatsRef.current)) {
        setPendingRemoval(ids);
        return;
      }
      setSelection(null);
      await useProjects.getState().remove(ids);
    })().catch(caught => notice(messageOf(caught)));
  };

  const folderAbsent = (project: Project) => !owners.has(project.id) && project.id !== ALL_PROJECTS_ID && (!project.localPath || onDisk[projectKey(project.path)] === false);

  /** Missing folders cannot be opened. Ask whether to drop them from the list. */
  const offerRemoveMissing = (project: Project) => {
    if (!folderAbsent(project)) return false;
    setMenu(null);
    setMissingPrompt(project);
    return true;
  };

  const locateMissing = (project: Project) => {
    void (async () => {
      try {
        const picked = await openFolder({ directory: true, multiple: false, title: `Locate ${project.name}` });
        const path = pickedFolderPath(picked);
        if (!path) return;
        if (!(await foldersPresent([path]))[0]) throw new Error("Choose a folder that exists on this computer.");
        if (project.id === useProjects.getState().activeId && !(await confirmLeaveProject("relocate this project"))) return;
        const before = useProjects.getState().activeId;
        const linked = await useProjects.getState().locate(project.id, path);
        setMissingPrompt(null);
        setOnDisk((current) => ({ ...current, [projectKey(linked.path)]: true }));
        if (before === useProjects.getState().activeId || linked.id === useProjects.getState().activeId) {
          await openSavedProject(linked.id);
        }
      } catch (caught) {
        notice(messageOf(caught));
      }
    })();
  };

  const expandAll = () => {
    const next: Record<string, boolean> = {};
    if (mergeByProject) {
      for (const group of allMergedProjects) next[group.expandKey] = true;
    } else {
      for (const project of allOrdered) next[projectKey(project.path)] = true;
    }
    setExpanded(next);
    writeState(treeKey, next);
    setCollapsedAgents({});
  };

  const collapseAll = () => {
    const next: Record<string, boolean> = {};
    if (grouped) {
      next["group:computer:local"] = false;
      for (const { device } of hosts) next["group:computer:" + device.id] = false;
    }
    for (const group of groups) next[`group:${group.id}`] = false;
    setExpanded(next);
    writeState(treeKey, next);
  };

  const notice = (text: string) => usePrompts.getState().setNotice(text);
  const archiveAction = ({ source, tree }: HostEntry, chat: string) => {
    const archive = source.archive;
    const row = tree.rows.get(chat);
    if (!archive || !row || row.running || row.waiting || archiving.has(JSON.stringify([source.host, chat]))) return;
    return () => void archive(chat).catch(error => notice(messageOf(error)));
  };

  const rememberGroupRename = (next: { id: string; value: string } | null) => {
    renamingGroupRef.current = next;
    setRenamingGroup(next);
  };

  useEffect(() => {
    if (focusedGroupId && !groups.some(group => group.id === focusedGroupId)) setFocusedGroupId(null);
    if (renamingGroupRef.current && !groups.some(group => group.id === renamingGroupRef.current?.id)) {
      renamingGroupRef.current = null;
      groupRenameArmed.current = false;
      setRenamingGroup(null);
    }
  }, [groups, focusedGroupId]);

  const beginGroupRename = (group: ProjectGroup) => {
    groupRenameArmed.current = false;
    rememberGroupRename({ id: group.id, value: group.name });
  };

  const finishGroupRename = (id: string, save: boolean) => {
    const current = renamingGroupRef.current;
    if (!current || current.id !== id) return;
    rememberGroupRename(null);
    groupRenameArmed.current = false;
    if (!save) return;
    const name = current.value.trim();
    const saved = useProjects.getState().groups.find((group) => group.id === id)?.name ?? "";
    if (!name || name === saved) return;
    void useProjects.getState().renameGroup(id, name).catch((caught) => notice(messageOf(caught)));
  };

  const addGroup = (projectId?: string[]) => {
    void (async () => {
      try {
        const group = await useProjects.getState().createGroup();
        if (projectId) await useProjects.getState().moveToGroup(projectId, group.id);
        setOpen(`group:${group.id}`, true);
        beginGroupRename(group);
      } catch (caught) {
        notice(messageOf(caught));
      }
    })();
  };

  const moveProject = (projectId: string | string[], groupId: string | null) => {
    void useProjects.getState().moveToGroup(projectId, groupId).catch((caught) => notice(messageOf(caught)));
  };

  const beginPointerDrag = (event: ReactPointerEvent, kind: DragKind, id: string, label: string, payload: (() => ProjectDrop) | null, order?: ManualList) => {
    if (event.button !== 0 || stopProjectDrag.current || (!payload && !order)) return;
    const control = event.target instanceof Element && event.target.closest("button, input, textarea");
    if (control && control !== event.currentTarget) return;
    if (!(event.currentTarget instanceof HTMLElement)) return;
    const orderTarget = (pointer: PointerEvent) => {
      if (!order) return null;
      const attr = kind === "project" ? "data-project-id" : "data-chat-order";
      const row = document.elementFromPoint(pointer.clientX, pointer.clientY)?.closest<HTMLElement>(`[${attr}]`);
      const key = row?.getAttribute(attr);
      if (!row || !key || key === id || !rootRef.current?.contains(row) || !order.keys.includes(key)) return null;
      const rect = row.getBoundingClientRect();
      return { key, after: pointer.clientY >= rect.top + rect.height / 2 };
    };
    stopProjectDrag.current = beginComposerDrag(event, event.currentTarget, {
      allowComposer: !!payload,
      move(pointer, overComposer) {
        const list = rootRef.current?.querySelector<HTMLElement>("#projects-list");
        if (list && !overComposer) {
          const rect = list.getBoundingClientRect();
          if (pointer.clientY < rect.top + 18) list.scrollTop -= 8;
          else if (pointer.clientY > rect.bottom - 18) list.scrollTop += 8;
        }
        const sibling = !overComposer && orderTarget(pointer);
        setDropTarget(sibling ? `${sibling.after ? "after" : "before"}:${sibling.key}`
          : !overComposer && (kind === "project" || kind === "group")
            ? projectDragApi.current.hit(pointer.clientX, pointer.clientY, kind, id) : null);
        setProjectDrag({ kind, id, label, x: pointer.clientX, y: pointer.clientY });
      },
      stop() {
        stopProjectDrag.current = null;
        setProjectDrag(null);
        setDropTarget(null);
      },
      drop(pointer, destination) {
        suppressProjectClick.current = true;
        window.setTimeout(() => { suppressProjectClick.current = false; }, 0);
        if (destination && payload) {
          const detail = payload();
          if (detail.kind === "folders" && !detail.paths.length) {
            notice("No local project folders to attach.");
            return;
          }
          destination.dispatchEvent(new CustomEvent<ProjectDrop>(PROJECT_DROP_EVENT, { detail }));
          return;
        }
        const sibling = orderTarget(pointer);
        if (order && sibling) {
          moveRow(order, id, sibling.key, sibling.after);
        } else if (kind === "project" || kind === "group") {
          projectDragApi.current.drop(kind, id, projectDragApi.current.hit(pointer.clientX, pointer.clientY, kind, id));
        }
      },
    });
  };

  useEffect(() => () => stopProjectDrag.current?.(), []);

  projectDragApi.current.hit = (x, y, kind, id) => {
    if (combined || host) return null;
    const node = document.elementFromPoint(x, y);
    if (!(node instanceof Element) || !rootRef.current?.contains(node)) return null;
    if (kind === "group") {
      const group = node.closest<HTMLElement>("[data-group-id]");
      const groupId = group?.dataset.groupId;
      if (groupId && groupId !== id) return `group:${groupId}`;
      if (node.closest("#projects-list")) return "root";
      return null;
    }
    const group = node.closest<HTMLElement>("[data-group-id]");
    if (group?.dataset.groupId) return `group:${group.dataset.groupId}`;
    if (node.closest("[data-project-root]")) return "root";
    const row = node.closest<HTMLElement>("[data-project-id]");
    const projectId = row?.dataset.projectId;
    if (projectId === ALL_PROJECTS_ID) return "root";
    if (projectId && projectId !== id) return `project:${projectId}`;
    if (node.closest("#projects-list")) return "root";
    return null;
  };

  projectDragApi.current.drop = (kind, id, target) => {
    if (!target) return;
    if (kind === "project") {
      if (target === "root") {
        moveProject(id, null);
        return;
      }
      if (target.startsWith("group:")) {
        moveProject(id, target.slice("group:".length));
        return;
      }
      if (target.startsWith("project:")) {
        const projectId = target.slice("project:".length);
        moveProject(id, groupIdOf(useProjects.getState().groups, projectId));
      }
      return;
    }
    if (target.startsWith("group:")) {
      const beforeId = target.slice("group:".length);
      if (beforeId !== id) void useProjects.getState().moveGroup(id, beforeId).catch((caught) => notice(messageOf(caught)));
      return;
    }
    if (target === "root") void useProjects.getState().moveGroup(id, null).catch((caught) => notice(messageOf(caught)));
  };

  const toggleFiles = (project: Project) => {
    const owner = owners.get(project.id);
    if (owner) return owner.source.activate(owner.tree.workspaceIds.get(project.id)!, true);
    showLocal();
    useLayout.getState().toggleProjectsExplorer(project.id);
  };

  const openProjectTerminal = (project: Project) => {
    void (async () => {
      if (!(await openSavedProject(project.id))) return;
      if (!useEditor.getState().openTerminal(project.path)) notice("Could not open a terminal.");
    })();
  };

  /** Hides the chats and their tabs at once. The agent service shuts the agent down in the background. */
  const dropChats = async (project: Project, agent: string, names: string[]) => {
    if (names.length === 0) return;
    if (names.some(managedChat)) {
      try {
        if (!await prepareManagedClose(project.path, agent, names)) return;
      } catch (error) { notice(messageOf(error)); return; }
    }
    const keys = names.map((name) => closingKey(project.path, agent, name));
    for (const key of keys) {
      pendingOpens.current.get(key)?.abort();
      closing.current.add(key);
    }
    const hidden = new Set(names);
    const records = new Map(chatsRef.current[projectKey(project.path)]?.agents
      .find(item => item.name === agent)?.sessions.map(row => [row.name, row.recordId]));
    setChats((cache) => {
      const key = projectKey(project.path);
      const entry = cache[key];
      if (!entry) return cache;
      return {
        ...cache,
        [key]: {
          ...entry,
          agents: entry.agents.map((item) => (item.name === agent ? {
            ...item,
            closedRecords: [...(item.closedRecords ?? []), ...item.sessions.filter(row => hidden.has(row.name)).map(row => row.recordId)],
            sessions: item.sessions.filter((row) => !hidden.has(row.name)),
          } : item)),
        },
      };
    });
    window.dispatchEvent(new Event(AGENT_FLUSH_DRAFT_EVENT));
    const drafts = names.filter((name) => !managedChat(name) && isDraft(project.path, agent, name));
    const archives = names.filter((name) => !drafts.includes(name));
    closeAgentEditorTabs(project.path, agent, names);
    void (async () => {
      let error: string | null = null;
      if (drafts.length) {
        const result = await useAgents.getState().deleteDraftChats(project.path, agent, drafts, records);
        error = result.error;
        window.dispatchEvent(new Event(AGENT_DRAFT_PRESENCE_EVENT));
      }
      if (archives.length) {
        const result = await useAgents.getState().closeChats(project.path, agent, archives, records);
        error ??= result.error;
      }
      for (const key of keys) closing.current.delete(key);
      loadProject(project);
      if (error) notice(error);
    })();
  };

  const closeChats = (project: Project, agent: AgentChats) =>
    dropChats(
      project,
      agent.name,
      agent.sessions.map((session) => session.name),
    );

  const removeChat = (project: Project, agent: string, session: AgentSession) => dropChats(project, agent, [session.name]);

  const startRename = (chatKey: string, session: AgentSession) => {
    const next = { key: chatKey, value: session.title?.trim() || session.requestSummary?.trim() || session.name || "" };
    renameArmed.current = false;
    renamingRef.current = next;
    setRenaming(next);
  };

  const finishRename = (project: Project, agent: string, session: AgentSession, chatKey: string, save: boolean) => {
    const current = renamingRef.current;
    if (!current || current.key !== chatKey) return;
    renamingRef.current = null;
    renameArmed.current = false;
    setRenaming(null);
    if (!save) return;
    const title = current.value.trim();
    const saved = session.title?.trim() ?? "";
    if (title === saved) return;
    if (!saved && (title === (session.requestSummary?.trim() ?? "") || title === chatName(session))) return;
    void (async () => {
      try {
        await useAgents.getState().renameChat(project.path, agent, session.name, session.recordId, title);
        setChats((cache) => {
          const key = projectKey(project.path);
          const entry = cache[key];
          if (!entry) return cache;
          return {
            ...cache,
            [key]: {
              ...entry,
              agents: entry.agents.map((item) =>
                item.name === agent
                  ? { ...item, sessions: item.sessions.map((row) => (row.name === session.name ? { ...row, title: title || null } : row)) }
                  : item,
              ),
            },
          };
        });
        loadProject(project);
      } catch (caught) {
        notice(messageOf(caught));
        loadProject(project);
      }
    })();
  };

  const taken = new Set(groups.flatMap((group) => group.projectIds));
  const ungrouped = focusedGroupId ? [] : localRows.filter((project) => !taken.has(project.id) && projectMatchesQuery(project, projectNeedle));
  const visibleGroups = groups.flatMap((group) => {
    if (focusedGroupId && group.id !== focusedGroupId) return [];
    const members = group.projectIds
      .map(id => visibleById.get(id))
      .filter((project): project is Project => Boolean(project))
      .sort(compareProjects);
    if (attentionIds && members.length === 0) return [];
    if (!projectNeedle) {
      if (view.editedProjectsOnly && members.length === 0) return [];
      return [{ group, members }];
    }
    const groupHit = group.name.toLowerCase().includes(projectNeedle);
    const shownMembers = groupHit ? members : members.filter((project) => projectMatchesQuery(project, projectNeedle));
    if (!groupHit && shownMembers.length === 0) return [];
    return [{ group, members: shownMembers }];
  });

  const selectableIds = focusedProjectId ? projects.filter(p => p.id === focusedProjectId).map(p => p.id) : [
    ...visibleGroups.flatMap(({ group, members }) =>
      projectNeedle || expanded[`group:${group.id}`] !== false ? members.map(p => p.id) : []),
    ...ungrouped.map(p => p.id),
  ];
  const [selection, setSelection] = useState<Set<string> | null>(null);
  const anchor = useRef<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<string[]>([]);

  const selectedIds = selectableIds.filter(id => selection?.has(id));
  useEffect(() => {
    if (selection && selectedIds.length !== selection.size) setSelection(selectedIds.length ? new Set(selectedIds) : null);
  }, [selection, selectedIds]);

  const focus = <FocusPanelView visible={focusVisible} items={focusItems} planCount={plans.size} view={view} onView={patchView} />;
  if (focusOnly) return focus;

  const selectRow = (event: MouseEvent, id: string) => {
    if (suppressProjectClick.current || (event.target instanceof Element && event.target.closest("button"))) return;
    const toggle = event.ctrlKey || event.metaKey;
    if ((!toggle && !event.shiftKey) || !selectableIds.includes(id)) {
      anchor.current = id;
      setSelection(null);
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    const initial = !selection && activeId && selectableIds.includes(activeId) ? [activeId] : selectedIds;
    const next = selectProjects(selectableIds, initial, anchor.current ?? activeId, id, event.shiftKey, toggle);
    anchor.current = next.anchor;
    setSelection(next.ids);
  };

  const showMenu = (event: MouseEvent, next: TreeMenu) => {
    if (next.kind === "hostProject") {
      event.preventDefault();
      event.stopPropagation();
      setMenu(next);
      return;
    }
    if (host || ("project" in next && owners.has(next.project.id))) {
      event.preventDefault();
      event.stopPropagation();
      if (next.kind === "chat" && owners.get(next.project.id)?.source.catalog?.archive) setMenu({ ...next, kind: "hostChat" });
      return;
    }
    const target = event.target;
    if (target instanceof Element && target.closest("input, textarea")) return;
    event.preventDefault();
    event.stopPropagation();
    const bulk = next.kind === "project" && selectedIds.length > 1 && selection?.has(next.project.id);
    if ("project" in next && (next.kind !== "project" || !next.remoteIds?.length || bulk)) showLocal();
    if (next.kind === "project" && !bulk) {
      anchor.current = next.project.id;
      setSelection(null);
    }
    if (!bulk && (next.kind === "project" || next.kind === "files") && offerRemoveMissing(next.project)) return;
    setMenu(next.kind === "project" && bulk ? { ...next, ids: selectedIds } : next);
  };

  const openedMenu = () => {
    if (!menu) return null;
    const dismissProject = (rowId: string) => {
      setMenu(null);
      document.getElementById(domId("project-row", rowId))?.focus({ preventScroll: true });
    };
    const close = () => {
      // A merged menu should only switch to this computer for a local command.
      if (menu.kind === "project" && menu.remoteIds?.length) showLocal();
      setMenu(null);
    };
    const hostActions = (ids: string[], rowId: string, expandKey: string) => ids.map(id => {
      // Resolve live commands by the original computer and workspace, never by project name.
      const owner = owners.get(id);
      const workspace = owner?.tree.workspaceIds.get(id);
      if (!owner || !workspace) return null;
      const { source, device, tree } = owner;
      const name = device.name || "Host computer";
      const run = (action: () => void) => {
        dismissProject(rowId);
        setOpen(expandKey, true);
        action();
      };
      const hiding = source.browsing && tree.activeId === id;
      return (
        <div id={domId("project-menu-host", id)} key={id} role="group" aria-label={name} className="not-first:mt-1 not-first:border-t not-first:border-zinc-700 not-first:pt-1">
          <div id={domId("project-menu-computer", id)} title={name} className="flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-zinc-400">
            <Monitor id={domId("project-menu-computer-icon", id)} size={13} className="shrink-0" />
            <span id={domId("project-menu-computer-name", id)} className="max-w-64 truncate">{name}</span>
          </div>
          <ContextMenuItem id={domId("project-menu-open", id)} icon={<FolderOpen />} label="Open project"
            disabled={!source.canActivate} onClick={() => run(() => source.activate(workspace))} />
          <ContextMenuItem id={domId("project-menu-new-agent", id)} icon={<MessageSquarePlus />} label="New agent chat"
            disabled={!source.canCreate} onClick={() => run(() => source.start(workspace))} />
          {source.files && <ContextMenuItem id={domId("project-menu-files", id)} icon={<Files />} label={hiding ? "Hide files" : "Show files"}
            disabled={!source.canActivate} onClick={() => run(() => source.activate(workspace, true))} />}
          <ContextMenuItem id={domId("project-menu-refresh", id)} icon={<RotateCcw />} label="Refresh" title={`Refresh shared projects and chats on ${name}`}
            disabled={!source.canActivate || source.loading} onClick={() => { dismissProject(rowId); source.refresh(); }} />
        </div>
      );
    });
    const closeAllProjects = !combined && (
      <ContextMenuItem
        id="projects-menu-close-all"
        icon={<XCircle />}
        label="Close All Projects"
        title="Remove all projects and groups from the tree"
        disabled={projects.length === 0 && groups.length === 0}
        danger
        onClick={() => {
          close();
          setConfirmCloseAll(true);
        }}
      />
    );
    const copyText = (text: string) => {
      close();
      void navigator.clipboard.writeText(text);
    };
    const scopeActions = (ids: string[], primary?: Project) => {
      const local = projects.filter(p => p.localPath && ids.includes(p.id));
      const home = primary?.localPath ? primary : local.find(p => p.id === activeId) ?? local[0];
      if (!home) return null;
      const current = projects.find(p => p.localPath && editorProject && sameProject(p.path, editorProject));
      return <>
        {local.length > 1 && <ContextMenuItem id="projects-new-scoped-chat" icon={<MessageSquarePlus />}
          label={`New chat with ${local.length} projects`} title={`Primary project · ${home.name}`}
          disabled={!runtime?.ready || !agentNames.length} onClick={() => { close(); startAgent(home, local); }} />}
        {current && currentChat && local.some(p => p.id !== current.id) &&
          <ContextMenuItem id="projects-add-to-chat" icon={<Plus />} label="Add to current chat"
            onClick={() => { close(); includeProjects(current.path, currentChat.agent, currentChat.session, local); }} />}
      </>;
    };
    switch (menu.kind) {
      case "hostProject":
        return (
          <ContextMenu id={domId("project-menu", menu.rowId)} label={menu.name} x={menu.x} y={menu.y} scrollParentId="projects-list"
            className="max-h-[calc(100vh-1rem)] overflow-y-auto" onClose={() => dismissProject(menu.rowId)}>
            {hostActions(menu.remoteIds, menu.rowId, menu.expandKey)}
          </ContextMenu>
        );
      case "project": {
        const project = menu.project;
        const ids = menu.ids ?? [project.id];
        const bulk = ids.length > 1;
        const remoteIds = !bulk && menu.remoteIds?.length ? menu.remoteIds : undefined;
        const projectTabs = [...(tabsByProject.get(project.id) ?? []), ...listedAgentTabs(project.path)];
        const fileTabs = projectTabs.filter((tab) => tab.kind === "file" || tab.kind === "diff");
        const agentTabs = projectTabs.filter((tab) => tab.kind === "agent");
        const projectAgents = chats[projectKey(project.path)]?.agents ?? [];
        const projectChatCount = projectAgents.reduce((total, agent) => total + agent.sessions.length, 0);
        return (
          <ContextMenu id={domId("project-menu", project.id)} label={project.name} x={menu.x} y={menu.y} scrollParentId="projects-list"
            className={remoteIds && "max-h-[calc(100vh-1rem)] overflow-y-auto"} onClose={remoteIds ? () => dismissProject(project.id) : close}>
            {remoteIds && <div id={domId("project-menu-local", project.id)} className="px-2 py-1 text-xs font-medium text-zinc-400">This computer</div>}
            {bulk ? <>
              {scopeActions(ids, project)}
              <div id="project-selection-count" className="px-2 py-1 text-xs text-zinc-400">{ids.length} projects selected</div>
            </> : <>
              <ContextMenuItem
                id={domId("project-menu-new-agent", project.id)}
                icon={<Sparkles />}
                label="New agent"
                disabled={!runtime?.ready || agentNames.length === 0}
                title={!runtime?.ready ? "The agent runtime is not ready" : agentNames.length === 0 ? "No agents are available" : "Start a new agent chat"}
                onClick={() => {
                  close();
                  startAgent(project);
                }}
              />
              <ContextMenuItem id={domId("project-menu-new-orchestrator", project.id)} icon={<Network />} label="New Orchestrator"
                disabled={!!orchestratorUnavailable} title={orchestratorUnavailable ?? "Start a team in this Git project"}
                onClick={() => {
                  close(); showLocal();
                  void openSavedProject(project.id).then(opened => {
                    const current = useEditor.getState();
                    if (!opened || !current.project || !sameProject(current.project, project.path)) return;
                    setOpen(projectKey(project.path), true);
                    void openNewOrchestrator(current.activeGroup);
                  });
                }}/>
              {chatWorkspace && (
                <ContextMenuItem
                  id={domId("project-menu-new-api-chat", project.id)}
                  icon={<MessageSquarePlus />}
                  label="New API chat"
                  title="Start a new API chat"
                  onClick={() => {
                    close();
                    chatWorkspace.newChat();
                  }}
                />
              )}
              {scopeActions(ids, project)}
              <ContextMenuItem
                id={domId("project-menu-close-tabs", project.id)}
                icon={<XCircle />}
                label="Close All Tabs"
                disabled={projectTabs.length === 0}
                onClick={() => {
                  close();
                  void closeProjectTabs(project.path, projectTabs);
                }}
              />
              <ContextMenuItem
                id={domId("project-menu-close-file-tabs", project.id)}
                icon={<Files />}
                label="Close File Tabs"
                disabled={fileTabs.length === 0}
                onClick={() => {
                  close();
                  void closeProjectTabs(project.path, fileTabs);
                }}
              />
              <ContextMenuItem
                id={domId("project-menu-close-agent-tabs", project.id)}
                icon={<MessageSquareX />}
                label="Close Agent Tabs"
                disabled={agentTabs.length === 0}
                onClick={() => {
                  close();
                  void closeProjectTabs(project.path, agentTabs);
                }}
              />
              {!!hiddenChats[project.id]?.length && (
                <ContextMenuItem
                  id={domId("project-menu-restore-chats", project.id)}
                  icon={<MessageSquare />}
                  label="Show hidden synced chats"
                  onClick={() => { close(); changeHidden(project.id, () => []); }}
                />
              )}
              {view.agents !== "provider" && projectChatCount > 0 ? (
                <ContextMenuItem
                  id={domId("project-menu-close-chats", project.id)}
                  icon={<MessageSquareX />}
                  label="Close all chats"
                  onClick={() => {
                    close();
                    for (const agent of projectAgents) {
                      if (agent.sessions.length > 0) dropChats(project, agent.name, agent.sessions.map((session) => session.name));
                    }
                  }}
                />
              ) : null}
            </>}
            {project.id === ALL_PROJECTS_ID ? null : (
              <>
                {!bulk && <>
                  {project.localPath && <>
                    <ContextMenuItem
                      id={domId("project-menu-explorer", project.id)}
                      icon={<Files />}
                      label={localFiles === project.id ? "Close Explorer" : "Open Explorer"}
                      onClick={() => {
                        close();
                        toggleFiles(project);
                      }}
                    />
                    <ContextMenuItem
                      id={domId("project-menu-open-folder", project.id)}
                      icon={<FolderOpen />}
                      label="Open Native File Explorer"
                      onClick={() => {
                        close();
                        void revealInExplorer(project.path, { openFolder: true }).catch((caught) => notice(messageOf(caught)));
                      }}
                    />
                  </>}
                  <ContextMenuItem
                    id={domId("project-menu-native-terminal", project.id)}
                    icon={<SquareTerminal />}
                    label="Open in Native Terminal"
                    onClick={() => {
                      close();
                      void openInTerminal(project.path).catch((caught) => notice(messageOf(caught)));
                    }}
                  />
                </>}
                {groups.length > 0 ? (
                  <div
                    id={domId("project-menu-move-wrap", project.id)}
                    className="relative"
                    onMouseEnter={() => setMoveMenu(true)}
                    onMouseLeave={() => setMoveMenu(false)}
                  >
                    <ContextMenuItem
                      id={domId("project-menu-move", project.id)}
                      icon={<FolderInput />}
                      label="Move to group"
                      hasPopup
                      expanded={moveMenu}
                      onClick={() => setMoveMenu((open) => !open)}
                      trailing={<ChevronRight id={domId("project-menu-move-chevron", project.id)} className="size-3 shrink-0 text-zinc-500" />}
                    />
                    {moveMenu ? (
                      <div id={domId("project-menu-move-anchor", project.id)} className="absolute top-0 left-full z-10 pl-1">
                        <div id={domId("project-menu-groups", project.id)} role="menu" aria-label="Groups" className={cn(contextMenuPanelClass, "max-h-[70vh] overflow-auto")}>
                          {groups.map((group) => {
                            const currentGroup = ids.every(id => group.projectIds.includes(id));
                            return (
                              <ContextMenuItem
                                key={group.id}
                                id={domId("project-menu-group", `${project.id}:${group.id}`)}
                                icon={<Group />}
                                label={group.name}
                                disabled={currentGroup}
                                title={currentGroup ? "Already in this group" : `Move to ${group.name}`}
                                onClick={() => {
                                  close();
                                  setSelection(null);
                                  moveProject(ids, group.id);
                                }}
                              />
                            );
                          })}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {!combined && <ContextMenuItem
                  id={domId("project-menu-new-group", project.id)}
                  icon={<Group />}
                  label="New group"
                  title="Create a group for the selection"
                  onClick={() => {
                    close();
                    setSelection(null);
                    addGroup(ids);
                  }}
                />}
                {ids.some(id => groupIdOf(groups, id)) ? (
                  <ContextMenuItem
                    id={domId("project-menu-ungroup", project.id)}
                    icon={<FolderOutput />}
                    label="Remove from group"
                    onClick={() => {
                      close();
                      setSelection(null);
                      moveProject(ids, null);
                    }}
                  />
                ) : null}
                <ContextMenuItem
                  id={domId("project-menu-remove", project.id)}
                  icon={<Trash2 />}
                  label={bulk ? "Remove from tree" : "Remove"}
                  danger
                  onClick={() => {
                    close();
                    removeProjects(ids);
                  }}
                />
              </>
            )}
            {!bulk && closeAllProjects}
            {remoteIds && hostActions(remoteIds, project.id, projectKey(project.path))}
          </ContextMenu>
        );
      }
      case "files": {
        const project = menu.project;
        const showing = filesProjectId === project.id;
        return (
          <ContextMenu id={domId("project-files-menu", project.id)} label="Files" x={menu.x} y={menu.y} scrollParentId="projects-list" onClose={close}>
            <ContextMenuItem
              id={domId("project-files-menu-toggle", project.id)}
              icon={<Files />}
              label={showing ? "Hide files" : "Show files"}
              onClick={() => {
                close();
                toggleFiles(project);
              }}
            />
            <ContextMenuSeparator id={domId("project-files-menu-separator", project.id)} />
            <ContextMenuItem
              id={domId("project-files-menu-terminal", project.id)}
              icon={<SquareTerminal />}
              label="Open in Terminal"
              onClick={() => {
                close();
                openProjectTerminal(project);
              }}
            />
            <ContextMenuItem
              id={domId("project-files-menu-reveal", project.id)}
              icon={<ExternalLink />}
              label="Reveal in file manager"
              onClick={() => {
                close();
                void revealInExplorer(project.path).catch((caught) => notice(messageOf(caught)));
              }}
            />
          </ContextMenu>
        );
      }
      case "tabs": {
        const project = menu.project;
        const tabs = (tabsByProject.get(project.id) ?? []).filter(item => item.kind !== "terminal");
        return (
          <ContextMenu id={domId("project-tabs-menu", project.id)} label="Open tabs" x={menu.x} y={menu.y} scrollParentId="projects-list" onClose={close}>
            <ContextMenuItem
              id={domId("project-tabs-menu-close", project.id)}
              icon={<XCircle />}
              label="Close all tabs"
              disabled={tabs.length === 0}
              onClick={() => {
                close();
                void closeProjectTabs(project.path, tabs);
              }}
            />
          </ContextMenu>
        );
      }
      case "terminals": {
        const project = menu.project;
        const tabs = (tabsByProject.get(project.id) ?? []).filter(tab => tab.kind === "terminal");
        const panel = terminalsByProject.get(project.id)?.panel ?? [];
        return (
          <ContextMenu id={domId("project-terminals-menu", project.id)} label="Terminals" x={menu.x} y={menu.y} scrollParentId="projects-list" onClose={close}>
            <ContextMenuItem
              id={domId("project-terminals-menu-close", project.id)}
              icon={<XCircle />}
              label="Close All Terminals"
              disabled={tabs.length === 0 && panel.length === 0}
              onClick={async () => {
                close();
                if (!(await closeProjectTabs(project.path, tabs))) return;
                const { remove } = useTerminals.getState();
                for (const terminal of panel) remove(terminal.key);
              }}
            />
          </ContextMenu>
        );
      }
      case "tab": {
        const project = menu.project;
        const tab = menu.tab;
        const tabKey = `${project.id}:${tab.id}`;
        const places = tabLocations(project.path, tab);
        const sameSection = (item: Tab) => (item.kind === "terminal") === (tab.kind === "terminal");
        const sectionTabs = () => listedTabs(project.path).filter(sameSection);
        const tabs = (tabsByProject.get(project.id) ?? []).filter(sameSection);
        const index = tabs.findIndex((item) => item.id === tab.id);
        const above = tabs.slice(0, Math.max(0, index)).filter((item) => !item.pinned);
        const below = (index < 0 ? [] : tabs.slice(index + 1)).filter((item) => !item.pinned);
        const live = Boolean(editorProject && sameProject(editorProject, project.path));
        const dirty = new Set(dirtyPaths ? dirtyPaths.split("\0") : []);
        const finished = tabs.filter((item) => tabIsFinished(project.path, item, dirty, live));
        const canPin = Boolean(live && useEditor.getState().tabs[tab.id]);
        const hasPath = Boolean(places.copy || places.relative || places.reveal);
        const closeListed = (targets: Tab[]) => {
          close();
          void closeProjectTabs(project.path, targets);
        };
        return (
          <ContextMenu id={domId("project-tab-menu", tabKey)} label={tabTitle(tab)} x={menu.x} y={menu.y} scrollParentId="projects-list" onClose={close}>
            <ContextMenuItem
              id={domId("project-tab-menu-open", tabKey)}
              icon={tabOpenIcon(tab)}
              label="Open"
              onClick={() => {
                close();
                void openTab(project, tab);
              }}
            />
            <ContextMenuItem
              id={domId("project-tab-menu-close", tabKey)}
              icon={tab.kind === "agent" ? <Archive /> : <X />}
              label="Close"
              onClick={() => closeListed([tab])}
            />
            <ContextMenuItem
              id={domId("project-tab-menu-close-above", tabKey)}
              icon={<XCircle />}
              label="Close above"
              disabled={above.length === 0}
              onClick={() => {
                const current = sectionTabs();
                const at = current.findIndex((item) => item.id === tab.id);
                closeListed(current.slice(0, Math.max(0, at)).filter((item) => !item.pinned));
              }}
            />
            <ContextMenuItem
              id={domId("project-tab-menu-close-below", tabKey)}
              icon={<XCircle />}
              label="Close below"
              disabled={below.length === 0}
              onClick={() => {
                const current = sectionTabs();
                const at = current.findIndex((item) => item.id === tab.id);
                closeListed((at < 0 ? [] : current.slice(at + 1)).filter((item) => !item.pinned));
              }}
            />
            <ContextMenuItem
              id={domId("project-tab-menu-close-finished", tabKey)}
              icon={<XCircle />}
              label="Close finished"
              disabled={finished.length === 0}
              onClick={() => {
                const state = useEditor.getState();
                const liveNow = Boolean(state.project && sameProject(state.project, project.path));
                const dirtyNow = new Set(Object.values(state.docs).filter((doc) => doc.dirty).map((doc) => doc.path));
                closeListed(sectionTabs().filter((item) => tabIsFinished(project.path, item, dirtyNow, liveNow)));
              }}
            />
            <ContextMenuItem
              id={domId("project-tab-menu-close-others", tabKey)}
              icon={<XCircle />}
              label="Close other tabs"
              disabled={above.length + below.length === 0}
              onClick={() => closeListed(sectionTabs().filter((item) => item.id !== tab.id && !item.pinned))}
            />
            {canPin ? (
              <>
                <ContextMenuSeparator id={domId("project-tab-menu-separator-pin", tabKey)} />
                <ContextMenuItem
                  id={domId("project-tab-menu-pin", tabKey)}
                  icon={tab.pinned ? <PinOff /> : <Pin />}
                  label={tab.pinned ? "Unpin" : "Pin"}
                  onClick={() => {
                    close();
                    useEditor.getState().pinTab(tab.id, !tab.pinned);
                  }}
                />
              </>
            ) : null}
            {hasPath ? (
              <>
                <ContextMenuSeparator id={domId("project-tab-menu-separator-path", tabKey)} />
                {places.copy ? (
                  <ContextMenuItem
                    id={domId("project-tab-menu-copy", tabKey)}
                    icon={<Copy />}
                    label="Copy path"
                    onClick={() => copyText(places.copy ?? "")}
                  />
                ) : null}
                {places.relative ? (
                  <ContextMenuItem
                    id={domId("project-tab-menu-copy-relative", tabKey)}
                    icon={<Copy />}
                    label="Copy relative path"
                    onClick={() => copyText(places.relative ?? "")}
                  />
                ) : null}
                {places.reveal ? (
                  <ContextMenuItem
                    id={domId("project-tab-menu-reveal", tabKey)}
                    icon={<ExternalLink />}
                    label="Reveal in file manager"
                    onClick={() => {
                      const path = places.reveal;
                      close();
                      if (path) void revealInExplorer(path).catch((caught) => notice(messageOf(caught)));
                    }}
                  />
                ) : null}
              </>
            ) : null}
          </ContextMenu>
        );
      }
      case "agent": {
        const project = menu.project;
        const agentName = menu.agent;
        const agentKey = `${project.id}:${agentName}`;
        const entry = chats[projectKey(project.path)]?.agents.find((item) => item.name === agentName) ?? null;
        const running = entry ? runningChats(project, entry) : [];
        const busy = entry?.sessions.some((session) => stopping[activityKey(project.path, entry.name, session.name)]) ?? false;
        return (
          <ContextMenu id={domId("project-agent-menu", agentKey)} label={agentName} x={menu.x} y={menu.y} scrollParentId="projects-list" onClose={close}>
            <ContextMenuItem
              id={domId("project-agent-menu-new", agentKey)}
              icon={<MessageSquarePlus />}
              label="New chat"
              disabled={!runtime?.ready}
              title={!runtime?.ready ? "The agent runtime is not ready" : `Start a new ${agentName} chat`}
              onClick={() => {
                close();
                startAgentChat(project, agentName);
              }}
            />
            {running.length > 0 || (entry && entry.sessions.length > 0) ? <ContextMenuSeparator id={domId("project-agent-menu-separator", agentKey)} /> : null}
            {running.length > 0 ? (
              <ContextMenuItem
                id={domId("project-agent-menu-stop", agentKey)}
                icon={<Square />}
                label="Stop running chats"
                disabled={busy}
                onClick={() => {
                  close();
                  if (entry) stopChats(project, entry.name, running);
                }}
              />
            ) : null}
            {entry && entry.sessions.length > 0 ? (
              <ContextMenuItem
                id={domId("project-agent-menu-close", agentKey)}
                icon={<MessageSquareX />}
                label="Close chats"
                onClick={() => {
                  close();
                  closeChats(project, entry);
                }}
              />
            ) : null}
          </ContextMenu>
        );
      }
      case "hostChat": {
        const { project, agent, session } = menu;
        const owner = owners.get(project.id);
        const archive = owner && archiveAction(owner, session.name);
        const chatKey = `${project.id}:${agent}:${session.name}`;
        const dismiss = () => {
          close();
          document.getElementById(domId("project-chat", chatKey))?.focus({ preventScroll: true });
        };
        return (
          <ContextMenu id={domId("project-chat-menu", chatKey)} label={chatLabel(session)} x={menu.x} y={menu.y} scrollParentId="projects-list" onClose={dismiss}>
            <ContextMenuItem id={domId("project-chat-menu-close", chatKey)} icon={<Archive />} label="Archive chat"
              disabled={!archive} onClick={() => { dismiss(); archive?.(); }} />
          </ContextMenu>
        );
      }
      case "chat": {
        const project = menu.project;
        const agentName = menu.agent;
        const session = menu.session;
        const chatKey = `${project.id}:${agentName}:${session.name}`;
        const status = statusFor(project.path, agentName, session);
        const busy = Boolean(stopping[activityKey(project.path, agentName, session.name)]);
        const { flatChats } = displayedChats(project);
        const visible = orchestrationRows(flatChats, teamExpansion).rows;
        const rows = view.agents === "provider" ? visible.filter((row) => row.agentName === agentName) : visible;
        const index = rows.findIndex((row) => row.agentName === agentName && row.session.name === session.name);
        const above = index < 0 ? [] : rows.slice(0, index);
        const below = index < 0 ? [] : rows.slice(index + 1);
        const finished = rows.filter(row => !plans.has(activityKey(project.path, row.agentName, row.session.name))
          && chatIsFinished(statusFor(project.path, row.agentName, row.session)));
        const closeListed = (targets: typeof rows) => {
          close();
          const grouped = new Map<string, string[]>();
          for (const row of targets) {
            const names = grouped.get(row.agentName) ?? [];
            names.push(row.session.name);
            grouped.set(row.agentName, names);
          }
          for (const [agent, names] of grouped) dropChats(project, agent, names);
        };
        return (
          <ContextMenu id={domId("project-chat-menu", chatKey)} label={chatLabel(session)} x={menu.x} y={menu.y} scrollParentId="projects-list" onClose={close}>
            <ContextMenuItem
              id={domId("project-chat-menu-open", chatKey)}
              icon={<MessageSquare />}
              label="Open"
              onClick={() => {
                close();
                void openChat(project, agentName, session.name);
              }}
            />
            <ContextMenuItem
              id={domId("project-chat-menu-rename", chatKey)}
              icon={<Pencil />}
              label="Rename"
              disabled={!session.recordId}
              onClick={() => {
                close();
                startRename(chatKey, session);
              }}
            />
            <ContextMenuSeparator id={domId("project-chat-menu-separator", chatKey)} />
            {status?.kind === "running" ? (
              <ContextMenuItem
                id={domId("project-chat-menu-stop", chatKey)}
                icon={<Square />}
                label="Stop"
                disabled={busy}
                onClick={() => {
                  close();
                  stopChats(project, agentName, [session.name]);
                }}
              />
            ) : null}
            <ContextMenuItem
              id={domId("project-chat-menu-close", chatKey)}
              icon={isDraftChat(session) ? <Trash2 /> : <Archive />}
              label={isDraftChat(session) ? "Delete draft" : "Close"}
              danger={isDraftChat(session)}
              onClick={() => closeListed([{ agentName, session }])}
            />
            <ContextMenuItem
              id={domId("project-chat-menu-close-above", chatKey)}
              icon={<XCircle />}
              label="Close above"
              disabled={above.length === 0}
              onClick={() => closeListed(above)}
            />
            <ContextMenuItem
              id={domId("project-chat-menu-close-below", chatKey)}
              icon={<XCircle />}
              label="Close below"
              disabled={below.length === 0}
              onClick={() => closeListed(below)}
            />
            <ContextMenuItem
              id={domId("project-chat-menu-close-finished", chatKey)}
              icon={<XCircle />}
              label="Close finished"
              disabled={finished.length === 0}
              onClick={() => closeListed(finished)}
            />
          </ContextMenu>
        );
      }
      case "group": {
        const group = menu.group;
        return (
          <ContextMenu id={domId("project-group-menu", group.id)} label={group.name} x={menu.x} y={menu.y} scrollParentId="projects-list" onClose={close}>
            {scopeActions(group.projectIds)}
            <ContextMenuItem
              id={domId("project-group-menu-rename", group.id)}
              icon={<Pencil />}
              label="Rename"
              onClick={() => {
                close();
                beginGroupRename(group);
              }}
            />
            <ContextMenuItem
              id={domId("project-group-menu-up", group.id)}
              icon={<ChevronRight className="-rotate-90" />}
              label="Move up"
              disabled={groups.findIndex((item) => item.id === group.id) <= 0}
              onClick={() => {
                close();
                const index = useProjects.getState().groups.findIndex((item) => item.id === group.id);
                const before = useProjects.getState().groups[index - 1];
                if (before) void useProjects.getState().moveGroup(group.id, before.id).catch((caught) => notice(messageOf(caught)));
              }}
            />
            <ContextMenuItem
              id={domId("project-group-menu-down", group.id)}
              icon={<ChevronRight className="rotate-90" />}
              label="Move down"
              disabled={groups.findIndex((item) => item.id === group.id) >= groups.length - 1}
              onClick={() => {
                close();
                const list = useProjects.getState().groups;
                const index = list.findIndex((item) => item.id === group.id);
                const before = list[index + 2]?.id ?? null;
                if (index >= 0 && index < list.length - 1) void useProjects.getState().moveGroup(group.id, before).catch((caught) => notice(messageOf(caught)));
              }}
            />
            <ContextMenuItem
              id={domId("project-group-menu-delete", group.id)}
              icon={<Trash2 />}
              label="Delete group"
              title="Removes the group. Projects stay in the list."
              danger
              onClick={() => {
                close();
                void useProjects.getState().removeGroup(group.id).catch((caught) => notice(messageOf(caught)));
              }}
            />
            {closeAllProjects}
          </ContextMenu>
        );
      }
      case "panel":
        return (
          <ContextMenu id="projects-panel-menu" label="Projects" x={menu.x} y={menu.y} scrollParentId="projects-list" onClose={close}>
            <ContextMenuItem
              id="projects-panel-menu-new-project"
              icon={<Plus />}
              label="New project"
              onClick={() => {
                close();
                useNewProjectDialog.getState().openDialog();
              }}
            />
            <ContextMenuItem
              id="projects-panel-menu-add"
              icon={<FolderPlus />}
              label="Add project"
              onClick={() => {
                close();
                onAddProject();
              }}
            />
            {!combined && <ContextMenuItem
              id="projects-panel-menu-group"
              icon={<Group />}
              label="New group"
              title="Organize projects in the list. A group is not a folder."
              onClick={() => {
                close();
                addGroup();
              }}
            />}
            {chatWorkspace && (
              <ContextMenuItem
                id="projects-panel-menu-new-api-chat"
                icon={<MessageSquarePlus />}
                label="New API chat"
                title="Start a new API chat"
                onClick={() => {
                  close();
                  chatWorkspace.newChat();
                }}
              />
            )}
            {singleOpen ? null : (
              <ContextMenuItem
                id="projects-panel-menu-expand"
                icon={<ChevronsUpDown />}
                label="Expand all"
                onClick={() => {
                  close();
                  expandAll();
                }}
              />
            )}
            <ContextMenuItem
              id="projects-panel-menu-collapse"
              icon={<ChevronsDownUp />}
              label="Collapse all"
              onClick={() => {
                close();
                collapseAll();
              }}
            />
            <ContextMenuSeparator id="projects-panel-menu-focus-separator" />
            <ContextMenuItem
              id="projects-panel-menu-focus-view"
              icon={view.showFocus ? <EyeOff /> : <Eye />}
              label={view.showFocus ? "Hide Focus view" : "Show Focus view"}
              onClick={() => {
                close();
                patchView({ showFocus: !view.showFocus });
              }}
            />
            {!combined && <ContextMenuSeparator id="projects-panel-menu-close-separator" />}
            {closeAllProjects}
          </ContextMenu>
        );
    }
  };

  return (
    <div
      id="projects-tree"
      data-text-find=""
      ref={rootRef}
      {...(host ? {} : dropHandlers)}
      onClickCapture={(event) => {
        if (!suppressProjectClick.current) return;
        suppressProjectClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
      onContextMenu={(event) => {
        const target = event.target;
        if (host || event.defaultPrevented || (target instanceof Element && target.closest("input, textarea"))) return;
        event.preventDefault();
        setMenu({ kind: "panel", x: event.clientX, y: event.clientY });
      }}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden select-none",
        dragOver && "bg-sky-500/10 ring-1 ring-sky-500 ring-inset",
      )}
    >
      {!host && conversation.dialog}
      <div id="projects-header" className="flex h-8 shrink-0 items-center justify-center gap-1 px-1">
        <HeaderButton
          id="projects-search-toggle"
          label={searchOpen ? "Hide project search" : "Search projects"}
          pressed={searchOpen}
          expanded={searchOpen}
          controls={searchOpen ? "projects-search" : undefined}
          onClick={toggleProjectSearch}
        >
          <Search id="projects-search-toggle-icon" size={14} />
        </HeaderButton>
        {combined && remote && (
          <HeaderButton id="projects-return-local" label="Return to this computer (Alt+Left)" onClick={showLocal}>
            <Monitor id="projects-return-local-icon" size={14} />
          </HeaderButton>
        )}
        {host || combined ? (
          <HeaderButton id="daemon-refresh" label="Refresh shared projects and chats" onClick={() => hosts.forEach(owner => owner.source.refresh())}>
            <RotateCcw id="daemon-refresh-icon" size={14} className={cn(hosts.some(owner => owner.source.loading) && "motion-safe:animate-spin")} />
          </HeaderButton>
        ) : <HeaderButton
          id="projects-show-edited"
          label={view.editedProjectsOnly ? "Show All Projects" : "Show Edited Projects"}
          pressed={view.editedProjectsOnly}
          onClick={() => patchView({ editedProjectsOnly: !view.editedProjectsOnly, needsAttentionOnly: false })}
        >
          <GitBranch id="projects-show-edited-icon" size={14} />
        </HeaderButton>}
        <HeaderButton
          id="projects-needs-attention"
          label="Needs Attention"
          pressed={view.needsAttentionOnly}
          onClick={() => patchView({ needsAttentionOnly: !view.needsAttentionOnly, editedProjectsOnly: false })}
        >
          <CircleAlert id="projects-needs-attention-icon" size={14} />
        </HeaderButton>
        {singleOpen ? null : (
          <HeaderButton id="projects-expand-all" label="Expand all" onClick={expandAll}>
            <ChevronsUpDown id="projects-expand-all-icon" size={14} />
          </HeaderButton>
        )}
        <HeaderButton id="projects-collapse-all" label="Collapse all" onClick={collapseAll}>
          <ChevronsDownUp id="projects-collapse-all-icon" size={14} />
        </HeaderButton>
        {!host && <>
          <HeaderButton id="projects-new-project" label="New project" onClick={() => { showLocal(); useNewProjectDialog.getState().openDialog(); }}>
            <FolderPlus id="projects-new-project-icon" size={14} />
          </HeaderButton>
          {!combined && <HeaderButton id="projects-add-group" label="New group" onClick={() => addGroup()}>
            <Group id="projects-add-group-icon" size={14} />
          </HeaderButton>}
        </>}
        <button
          id="projects-tree-settings"
          type="button"
          title="Project tree settings"
          aria-label="Project tree settings"
          aria-haspopup="dialog"
          aria-expanded={settingsMenu !== null}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setSettingsMenu((current) => (current ? null : { x: rect.left + rect.width / 2, y: rect.bottom + 4 }));
          }}
          className={cn(
            "flex size-6 items-center justify-center rounded",
            settingsMenu ? "bg-zinc-800 text-zinc-200" : "text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200",
          )}
        >
          <SlidersHorizontal id="projects-tree-settings-icon" size={15} strokeWidth={1.6} />
        </button>
      </div>
      {!remote && <RecentFiles />}
      {focusedGroupId ? (
        <button
          id="projects-unfocus-group"
          type="button"
          onClick={() => setFocusedGroupId(null)}
          className="flex h-7 w-full shrink-0 items-center justify-center gap-1 border-b border-zinc-800 bg-zinc-900/70 px-2 text-xs text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <X id="projects-unfocus-group-icon" size={13} />
          <span>Unfocus {groups.find((group) => group.id === focusedGroupId)?.name ?? "group"}</span>
        </button>
      ) : focusedProjectId ? (
        <button
          id="projects-unfocus-project"
          type="button"
          onClick={() => setFocusedProjectId(null)}
          className="flex h-7 w-full shrink-0 items-center justify-center gap-1 border-b border-zinc-800 bg-zinc-900/70 px-2 text-xs text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <X id="projects-unfocus-project-icon" size={13} />
          <span>Unfocus {(() => {
            const focused = allOrdered.find((project) => project.id === focusedProjectId);
            return focused ? (focused.name || fileName(focused.path)) : "project";
          })()}</span>
        </button>
      ) : null}
      {searchOpen ? (
        <ProjectSearchField id="projects-search" query={projectQuery} onQuery={setProjectQuery} onClose={() => setSearchOpen(false)} />
      ) : null}
      {visible && <div id="projects-list" ref={scrollRef} data-panel-scroll="" role="tree" aria-multiselectable="true" aria-label="Projects" className={cn("min-h-0 min-w-0 flex-1 overflow-auto pb-4", dropTarget === "root" && "bg-amber-500/10")}>
        {!combined && ordered.length === 0 && groups.length === 0 ? (
          <p id="projects-empty" className="px-3 py-2 text-xs text-zinc-600">
            {host ? source?.catalog ? "No shared projects. Share a project in Connect on the other computer." : "Loading shared projects…"
              : "Add a folder, or drop one here. Groups organize those folders in the list and are not folders on disk."}
          </p>
        ) : (
          (() => {
            const renderTabRow = (project: Project, tab: Tab, depth: number) => {
              const key = projectKey(project.path);
              const tabKey = `${project.id}:${tab.id}`;
              const focused = focusedKey === `tab\0${key}\0${tab.id}`;
              const iconPath = tab.kind === "file" || tab.kind === "diff" ? tab.path : tab.kind === "stash" ? tab.path : null;
              const browser = tab.kind === "browser";
              const CloseIcon = tab.kind === "agent" ? Archive : X;
              return (
                <div
                  id={domId("project-tab", tabKey)}
                  key={tabKey}
                  role="treeitem"
                  aria-selected={focused}
                  tabIndex={0}
                  title={tab.kind === "terminal" ? tab.cwd : tabTitle(tab)}
                  onPointerDown={(event) => beginPointerDrag(event, "tab", tabKey, tabTitle(tab),
                    () => projectTabDrop(tab, tabLocations(project.path, tab).reveal, tabTitle(tab)))}
                  onClick={() => { showLocal(); void openTab(project, tab); }}
                  onContextMenu={(event) => showMenu(event, { kind: "tab", project, tab, x: event.clientX, y: event.clientY })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && event.target === event.currentTarget) { showLocal(); void openTab(project, tab); }
                  }}
                  className={cn(
                    "group flex w-full cursor-pointer items-center gap-1 text-left hover:bg-zinc-800/60",
                    focused ? "font-bold text-zinc-100" : "text-zinc-400 hover:text-zinc-200",
                  )}
                  style={projectsRowStyle(depth)}
                >
                  {iconPath ? (
                    <FileIcon id={domId("project-tab-icon", tabKey)} path={iconPath} size="0.92em" />
                  ) : browser ? (
                    <Globe id={domId("project-tab-icon", tabKey)} size="0.92em" className="shrink-0 text-sky-300" />
                  ) : tab.kind === "terminal" ? (
                    <SquareTerminal id={domId("project-tab-icon", tabKey)} size="0.92em" className="shrink-0" />
                  ) : (
                    <Files id={domId("project-tab-icon", tabKey)} size="0.92em" className="shrink-0 text-zinc-500" />
                  )}
                  <span id={domId("project-tab-name", tabKey)} className={cn("min-w-0 flex-1 truncate", focused && "underline decoration-zinc-100 underline-offset-2")}>
                    {tabTitle(tab)}
                  </span>
                  {tab.kind === "terminal" && (
                    <TerminalStatusIcon
                      id={domId("project-terminal-status", tabKey)}
                      status={!editorProject || !sameProject(editorProject, project.path) ? "Saved" : terminalStatus(tab)}
                    />
                  )}
                  {tab.kind === "terminal" ? (
                    <TerminalActions
                      id={tabKey}
                      saved={!editorProject || !sameProject(editorProject, project.path)}
                      onRestart={() => {
                        const editor = useEditor.getState();
                        if (editor.project && sameProject(editor.project, project.path)) editor.restartTerminal(tab.id);
                        else void openTab(project, tab);
                      }}
                      onKill={() => void closeProjectTabs(project.path, [tab])}
                    />
                  ) : (
                    <RowAction id={domId("project-tab-close", tabKey)} label="Close tab" onClick={() => void closeProjectTabs(project.path, [tab])}>
                      <CloseIcon id={domId("project-tab-close-icon", tabKey)} size="0.92em" />
                    </RowAction>
                  )}
                </div>
              );
            };
            const renderChatRow = (project: Project, agentName: string, session: ProjectChat, depth: number, chatComputerName?: string, list?: ManualList, team?: ChatRow[], parentId?: string, firstChildId?: string) => {
              const owner = owners.get(project.id);
              const source = owner?.source;
              const sourceHost = source?.host;
              const paired = owner?.tree;
              const { statusFor, approvals, questions, plans, openChat, liveProject } = paired ?? local;
              const key = projectKey(project.path);
              const absent = folderAbsent(project);
              const current = currentId === project.id;
              const live = current && liveProject === project.path && !absent;
              const wrap = view.chatDetails || Boolean(chatComputerName);
              const chatKey = projectChatKey(project.id, agentName, session.name);
              const editing = renaming?.key === chatKey;
              const onMove = list && !editing ? (event: ReactKeyboardEvent<HTMLElement>) => moveRowByKey(event, list, chatKey) : undefined;
              const orderStyle = onMove && manualRowStyle(dropTarget, chatKey);
              const item = session.transcript;
              if (item) return (
                <div id={domId("project-saved-row", project.id + item.id)} key={project.id + ":" + item.id}
                  data-chat-order={onMove ? chatKey : undefined}
                  className={cn("grid grid-cols-[minmax(0,1fr)_var(--projects-icon-slot)_1.08em] items-center gap-x-1 [&>button>span]:mr-(--projects-indent)", chatBackground(view.alternatingRows), orderStyle)} style={projectsRowStyle(depth, wrap)}>
                  <SavedChatRow id={domId("project-saved", project.id + item.id)}
                    item={item} grouped={false} wrap={view.chatDetails} computerName={chatComputerName}
                    onKeyDown={onMove}
                    onPointerDown={list ? event => beginPointerDrag(event, "chat", chatKey, chatLabel(session), null, list) : undefined}
                    style={{ minWidth: 0, alignSelf: "stretch", gridColumn: "1 / -1", gridRow: 1 }}
                    onOpen={details => conversation.open({
                      details,
                      project: project.path, item, enabled: !absent && agentNames.includes(item.agent),
                      activate: live ? undefined : () => openSavedProject(project.id),
                      onDelete: live ? () => loadProject(project) : undefined,
                    })} />
                  <RowAction id={domId("project-saved-hide", project.id + item.id)} label="Hide synced chat"
                    className="col-start-2 row-start-1"
                    onClick={() => hideChat(project.id, item.id)}>
                    <X id={domId("project-saved-hide-icon", project.id + item.id)} size="0.92em" />
                  </RowAction>
                </div>
              );
              const extras = sourceHost ? [] : chatProjects(scopeKey(project.path, agentName, session.name));
              const checkout = (paired?.marks ?? localMarks).get(activityKey(project.path, agentName, session.name));
              const CheckoutIcon = checkout?.color ? TreePine : GitBranch;
              const focused = sourceHost ? sourceHost === remote && source?.selected === session.name : focusedKey === `agent\0${key}\0${agentName}\0${session.name}`;
              const status = statusFor(project.path, agentName, session);
              const hasApproval = approvals.includes(activityKey(project.path, agentName, session.name));
              const hasQuestion = questions.includes(activityKey(project.path, agentName, session.name));
              const hasPlan = plans.has(activityKey(project.path, agentName, session.name));
              const archive = owner && archiveAction(owner, session.name);
              const pendingArchive = source && archiving.has(JSON.stringify([source.host, session.name]));
              return (
                <ProjectChatRow
                  id={domId("project-chat", chatKey)}
                  key={chatKey}
                  chatKey={chatKey}
                  progress={session.orchestration}
                  parentId={parentId}
                  firstChildId={firstChildId}
                  level={depth + 1}
                  team={team && {
                    open: teamExpansion[`group:orchestrator:${session.recordId}`] !== false,
                    count: team.length,
                    running: team.filter(row => statusFor(project.path, agentName, row.session)?.kind === "running").length,
                    attention: team.some(row => {
                      const k = activityKey(project.path, agentName, row.session.name);
                      const kind = statusFor(project.path, agentName, row.session)?.kind;
                      return questions.includes(k) || approvals.includes(k) || kind === "failure" || kind === "attention";
                    }),
                    toggle: open => {
                      const key = `group:orchestrator:${session.recordId}`;
                      if (findExpansion) setFindExpansion({ ...findExpansion, [key]: open });
                      else setOpen(key, open);
                    },
                  }}
                  agent={agentName}
                  label={chatLabel(session)}
                  computerName={chatComputerName}
                  focused={focused}
                  editing={editing}
                  view={view}
                  style={projectsRowStyle(depth, wrap)}
                  className={orderStyle}
                  onKeyDown={onMove}
                  onPointerDown={editing ? undefined : event => beginPointerDrag(event, "chat", chatKey, chatLabel(session),
                    !sourceHost && session.recordId ? () => ({
                      kind: "chat",
                      chat: { project: project.path, agent: agentName, session: session.name, recordId: session.recordId, title: chatLabel(session) },
                    }) : null, list)}
                  onOpen={() => {
                    if (!sourceHost) showLocal();
                    void openChat(project, agentName, session.name);
                  }}
                  onContextMenu={(event) => showMenu(event, { kind: "chat", project, agent: agentName, session, x: event.clientX, y: event.clientY })}
                  actions={!editing && (!source || archive) && (
                    <div
                      id={domId("project-chat-actions", chatKey)}
                      className={cn("flex gap-1", CHAT_ICONS_HOVER_CLASS)}
                    >
                      {!source && session.recordId && (
                        <RowAction id={domId("project-chat-rename", chatKey)} label="Rename chat" onClick={() => startRename(chatKey, session)}>
                          <Pencil id={domId("project-chat-rename-icon", chatKey)} size="0.92em" />
                        </RowAction>
                      )}
                      <RowAction id={domId("project-chat-close", chatKey)} label={isDraftChat(session) ? "Delete draft" : "Archive chat"} danger={isDraftChat(session)} onClick={archive ?? (() => removeChat(project, agentName, session))}>
                        {isDraftChat(session)
                          ? <Trash2 id={domId("project-chat-close-icon", chatKey)} size="0.92em" />
                          : <Archive id={domId("project-chat-close-icon", chatKey)} size="0.92em" />}
                      </RowAction>
                    </div>
                  )}
                  status={pendingArchive ? <Loader2 id={domId("project-chat-archiving", chatKey)} aria-label="Archiving chat" size="0.92em" className="motion-safe:animate-spin" /> : !editing && (status || hasApproval || hasQuestion || hasPlan) && (
                    <StatusMark
                      id={domId("project-chat-status", chatKey)}
                      hasApproval={hasApproval}
                      hasQuestion={hasQuestion}
                      hasPlan={hasPlan}
                      status={status}
                      stopLabel="Stop this chat"
                      stopping={Boolean(stopping[activityKey(project.path, agentName, session.name)])}
                      onStop={sourceHost ? undefined : () => stopChats(project, agentName, [session.name])}
                    />
                  )}
                >
                  {editing && (
                    <input
                      id={domId("project-chat-rename-input", chatKey)}
                      value={renaming.value}
                      autoFocus
                      maxLength={120}
                      aria-label="Chat name"
                      onClick={(event) => event.stopPropagation()}
                      onFocus={(event) => {
                        renameArmed.current = true;
                        const input = event.currentTarget;
                        input.setSelectionRange(0, input.value.length, "backward");
                        input.scrollLeft = 0;
                        requestAnimationFrame(() => {
                          input.scrollLeft = 0;
                        });
                      }}
                      onChange={(event) => {
                        const next = { key: chatKey, value: event.target.value };
                        renamingRef.current = next;
                        setRenaming(next);
                      }}
                      onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === "Enter") {
                          event.preventDefault();
                          finishRename(project, agentName, session, chatKey, true);
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          finishRename(project, agentName, session, chatKey, false);
                        }
                      }}
                      onBlur={() => {
                        if (!renameArmed.current) return;
                        finishRename(project, agentName, session, chatKey, true);
                      }}
                      className="min-w-0 flex-1 bg-transparent text-zinc-100 outline-none select-text"
                    />
                  )}
                  {!sourceHost && view.chatDetails && !editing && !session.draft && (
                    <ChatRunTime id={domId("project-chat-time", chatKey)} project={project.path} agent={agentName} name={session.name} />
                  )}
                  {session.draft && !editing && (
                    <span id={domId("project-chat-draft", chatKey)} className="shrink-0 text-xs font-medium text-zinc-400">Draft</span>
                  )}
                  {checkout && (
                    <span id={domId("project-chat-worktree", chatKey)} title={checkout.label}
                      role="img" aria-label={checkout.label.replaceAll("\n", ", ")} className="shrink-0 text-zinc-400" style={{ color: checkout.color }}>
                      <CheckoutIcon id={domId("project-chat-worktree-icon", chatKey)} size="1em" aria-hidden="true" />
                    </span>
                  )}
                  {extras.length > 0 && <span id={domId("project-chat-projects", chatKey)}
                    title={extras.map(row => row.path).join("\n")} className="shrink-0 whitespace-nowrap text-[10px] text-zinc-400">
                    {extras.length + 1} projects
                  </span>}
                </ProjectChatRow>
              );
            };
            type ChatRow = { agentName: string; session: ProjectChat; source?: CombinedProjectSource };
            const renderChatRows = (project: Project, rows: ChatRow[], depth: number) => {
              if (!rows.length) return null;
              const hierarchy = orchestrationRows(rows, teamExpansion);
              rows = hierarchy.rows;
              const byComputer = view.agents === "computer";
              const rowKey = (row: ChatRow) => projectChatKey(row.source?.project.id ?? project.id, row.agentName, row.session.name);
              // Use all siblings, not just the mounted window of PanelRows. Running-first
              // creates two independent ranges that cannot be dragged into each other.
              const lists = new Map<ChatRow, ManualList>();
              if (view.chatSort === "manual") {
                const siblings = new Map<string, ManualList>();
                for (const row of rows) {
                  const owner = row.source?.project ?? project;
                  const tree = owners.get(owner.id)?.tree ?? local;
                  const running = (item: ChatRow) => tree.statusFor(owner.path, item.agentName, item.session)?.kind === "running";
                  const busy = view.runningFirst && (running(row) || hierarchy.parents.get(row)?.some(running));
                  const family = hierarchy.nested.has(row) ? rowKey(hierarchy.nested.get(row)!) : "roots";
                  const range = `${family}:${busy ? "running" : "idle"}`;
                  const list = siblings.get(range) ?? { projectId: project.id, keys: [] as string[] };
                  siblings.set(range, list);
                  list.keys.push(rowKey(row));
                  lists.set(row, list);
                }
              }
              const chatId = (row?: ChatRow) => row && domId("project-chat", rowKey(row));
              const render = (row: ChatRow) => renderChatRow(row.source?.project ?? project, row.agentName, row.session,
                depth + Number(byComputer) + Number(hierarchy.nested.has(row)), byComputer ? undefined : row.source?.computerName, lists.get(row),
                hierarchy.parents.get(row), chatId(hierarchy.nested.get(row)), chatId(hierarchy.parents.get(row)?.[0]));
              const children = () => view.chatDetails || (mergeByProject && !byComputer) ? rows.map(render) : (
                <PanelRows items={rows} height="var(--projects-row-height)"
                  pinned={renaming ? rows.findIndex(row => renaming.key === rowKey(row)) : -1}>
                  {render}
                </PanelRows>
              );
              if (!byComputer) return children();
              const origin = rows[0].source?.project ?? project;
              const computer = rows[0].source?.computerName ?? owners.get(origin.id)?.device.name ?? localComputerName;
              const section = domId("project-chat-computer-group", origin.id);
              const open = !collapsedAgents[section];
              const setSectionOpen = (value: boolean) => setCollapsedAgents(previous => ({ ...previous, [section]: !value }));
              return (
                <div id={section} key={section} role="none">
                  <button id={`${section}-toggle`} type="button" role="treeitem" aria-expanded={open} title={computer}
                    onClick={() => setSectionOpen(!open)}
                    onKeyDown={event => {
                      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                      event.preventDefault();
                      setSectionOpen(event.key === "ArrowRight");
                    }}
                    style={projectsRowStyle(depth)}
                    className="flex w-full items-center gap-1 text-left text-zinc-300 hover:bg-zinc-800/60 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sky-400">
                    <ChevronRight id={`${section}-chevron`} size="1em" aria-hidden className={cn("w-(--projects-icon-slot) shrink-0 text-zinc-400", open && "rotate-90")} />
                    <Monitor id={`${section}-icon`} size="1em" aria-hidden className="shrink-0 text-zinc-400" />
                    <span id={`${section}-name`} className="min-w-0 flex-1 truncate">{computer}</span>
                    <span id={`${section}-count`} className="pr-1 text-xs tabular-nums text-zinc-400">{rows.length}</span>
                  </button>
                  {open && <div id={`${section}-chats`} role="group" aria-label={computer}>{children()}</div>}
                </div>
              );
            };
            const projectList = (rows: { id: string }[]): ManualList | undefined => view.projectSort === "manual"
              ? { projectId: null, keys: rows.map(row => row.id) } : undefined;
            const renderProject = (project: Project, depth: number, order?: ManualList) => {
              const owner = owners.get(project.id);
              const source = owner?.source;
              const host = source?.host;
              const paired = owner?.tree;
              const workspace = paired?.workspaceIds.get(project.id);
              const { chats, displayedChats, statusFor, approvals, questions, plans } = paired ?? local;
              const filesProjectId = source ? (source.browsing ? paired?.activeId : null) : localFiles;
              const computerName = combined && !grouped ? owner?.device.name : undefined;
              const key = projectKey(project.path);
              const absent = folderAbsent(project);
              const open = Boolean(expanded[key]);
              const cache = chats[key];
              const current = currentId === project.id;
              const { shown, flatChats } = displayedChats(project, cache?.saved);
              const selected = !host && !remote && selection ? selection.has(project.id) : current;
              const { statuses, hasApproval, hasQuestion, hasPlan } = projectActivity(project, flatChats);
              const summary = rollupActivity(statuses);
              const listed = tabsByProject.get(project.id) ?? [];
              const tabs = listed.filter(tab => tab.kind !== "terminal");
              const sharedRuns = host && host === remote && paired?.activeId === project.id ? hostTerminals : undefined;
              const editorTerminals = remote ? [] : listed.filter(tab => tab.kind === "terminal");
              const projectTerminals = terminalsByProject.get(project.id);
              const terminals = projectTerminals?.panel ?? [];
              const showTabs = !view.agentsOnly && tabs.length > 0;
              const showTerminals = !view.hideTerminals && (editorTerminals.length > 0 || terminals.length > 0 || !!sharedRuns?.length);
              const hasChildren = showTabs || showTerminals || flatChats.length > 0
                || Boolean(cache?.error && !absent)
                || shown.some(agent => agent.error && (view.agents === "provider" || !absent));
              const terminalSummary = sharedRuns ? summarizeTerminals(sharedRuns.map(run => run.status))
                : projectTerminals && summarizeTerminals(projectTerminals.statuses);
              const terminalsKey = `${project.id}:terminals`;
              const terminalsOpen = !collapsedAgents[terminalsKey];
              const tabsKey = `${project.id}:tabs`;
              const tabsOpen = !collapsedAgents[tabsKey];
              const tabRow = (tab: Tab, depth: number) => renderTabRow(project, tab, depth);
              return (
                <div id={domId("project-node", project.id)} key={project.id} role="none" style={{ paddingBottom: "var(--projects-bottom-padding)" }}>
                  <div
                    id={domId("project-row", project.id)}
                    data-project-id={project.id}
                    role="treeitem"
                    aria-expanded={hasChildren ? open : undefined}
                    aria-selected={selected}
                    aria-current={current || undefined}
                    onClickCapture={event => { if (!host) selectRow(event, project.id); }}
                    title={computerName ? `${computerName} · ${paired?.paths.get(project.id)}` : paired?.paths.get(project.id) ?? (absent ? `${project.path} — this folder is not on this computer` : project.path)}
                    tabIndex={host || order ? 0 : undefined}
                    aria-keyshortcuts={order ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
                    onKeyDown={event => {
                      if (event.currentTarget !== event.target) return;
                      if (order) moveRowByKey(event, order, project.id);
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        if (!host) return event.currentTarget.click();
                        if (workspace) source?.activate(workspace);
                        setOpen(key, true);
                      } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                        event.preventDefault();
                        setOpen(key, event.key === "ArrowRight");
                      }
                    }}
                    onClick={(event) => {
                      if (suppressProjectClick.current) return;
                      const target = event.target;
                      const button = target instanceof Element ? target.closest("button") : null;
                      if (button?.id.startsWith("project-files") || button?.id.startsWith("project-focus") || button?.id.startsWith("project-chevron")) return;
                      if (offerRemoveMissing(project)) return;
                      if (host) {
                        if (!current && workspace) source?.activate(workspace);
                        if (!open) setOpen(key, true);
                        return;
                      }
                      showLocal();
                      closeAgentFile();
                      if (!current) {
                        if (!open) setOpen(key, true);
                        void openSavedProject(project.id);
                      }
                    }}
                    onContextMenu={(event) => {
                      const point = { x: event.clientX, y: event.clientY };
                      showMenu(event, host
                        ? { ...point, kind: "hostProject", rowId: project.id, name: project.name, expandKey: key, remoteIds: [project.id] }
                        : { ...point, kind: "project", project });
                    }}
                    onPointerDown={(event) => {
                      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
                      const all = project.id === ALL_PROJECTS_ID;
                      beginPointerDrag(event, all ? "all" : "project", project.id, project.name || fileName(project.path),
                        host ? null : () => all ? projectFolders(projects) : projectFolders(projects, selection?.has(project.id) ? selectedIds : [project.id]), order);
                    }}
                    className={cn(
                      "group relative flex cursor-pointer select-none items-center gap-1",
                      selected ? "row-selected text-zinc-100" : "text-zinc-300 hover:bg-zinc-800/60",
                      dropTarget === `project:${project.id}` && "bg-amber-500/15",
                      order && "focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-sky-500",
                      order && manualRowStyle(dropTarget, project.id),
                    )}
                    style={projectsRowStyle(depth, !!computerName)}
                  >
                    {hasChildren ? (
                      <Chevron
                        id={domId("project-chevron", project.id)}
                        open={open}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (offerRemoveMissing(project)) return;
                          setOpen(key, !open);
                        }}
                      />
                    ) : (
                      <span id={domId("project-indent", project.id)} className="size-(--projects-icon-slot) shrink-0" aria-hidden />
                    )}
                    {hasChildren && open ? (
                      <FolderOpen id={domId("project-icon", project.id)} size="1.08em" className="shrink-0 text-sky-400" />
                    ) : (
                      <Folder id={domId("project-icon-closed", project.id)} size="1.08em" className="shrink-0 text-sky-400" />
                    )}
                    <span
                      id={domId("project-name", project.id)}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (suppressProjectClick.current) return;
                        if (offerRemoveMissing(project)) return;
                        if (host) {
                          if (!current && workspace) source?.activate(workspace);
                          setOpen(key, !current || !open);
                          return;
                        }
                        showLocal();
                        closeAgentFile();
                        if (current) {
                          if (hasChildren) setOpen(key, !open);
                          return;
                        }
                        if (!open) setOpen(key, true);
                        void openSavedProject(project.id);
                      }}
                      className={cn("min-w-0 flex-1 truncate", absent && "text-red-400")}
                    >
                      {computerName ? (
                        <span id={domId("project-label", project.id)} className="flex flex-col py-1 leading-tight">
                          <span id={domId("project-title", project.id)} className="truncate">{project.name || fileName(project.path)}</span>
                          <span id={domId("project-computer", project.id)} className="mt-0.5 flex items-center gap-1 text-[0.85em] text-zinc-400">
                            <Monitor id={domId("project-computer-icon", project.id)} size="1em" className="shrink-0" aria-hidden />
                            <span id={domId("project-computer-name", project.id)} className="truncate">{computerName}</span>
                          </span>
                        </span>
                      ) : project.name || fileName(project.path)}
                    </span>
                    {open && cache?.loading ? <Loader2 id={domId("project-loading", project.id)} size="0.92em" className="shrink-0 animate-spin text-zinc-500" /> : null}
                    {terminalSummary && <TerminalStatusIcon id={domId("project-terminal-summary", project.id)} {...terminalSummary} />}
                    {(() => {
                      const hasStatus = Boolean(summary?.activity || hasApproval || hasQuestion || hasPlan);
                      const hasDirty = !host && Boolean(gitStatuses[key]?.dirty);
                      const focusActive = focusedProjectId === project.id;
                      const filesActive = (!host || source?.files) && filesProjectId === project.id;
                      const hasVisibleIcons = hasStatus || hasDirty || focusActive || filesActive;
                      return (
                        <RowIcons id={domId("project-icons", project.id)} visible={hasVisibleIcons}>
                          {hasStatus && (
                            <span id={domId("project-status-slot", project.id)} className="grid size-(--projects-icon-slot) shrink-0 place-items-center">
                              <StatusMark id={domId("project-status", project.id)} status={summary?.activity} count={summary?.count}
                                hasApproval={hasApproval} hasQuestion={hasQuestion} hasPlan={hasPlan} />
                            </span>
                          )}
                          {host ? source?.canCreate && (
                            <RowAction id={domId("project-new-chat", project.id)} label="New agent chat" hoverOnly
                              onClick={() => workspace && source?.start(workspace)}>
                              <MessageSquarePlus id={domId("project-new-chat-icon", project.id)} size="1em" />
                            </RowAction>
                          ) : hasDirty ? (
                            <span id={domId("project-badge-slot", project.id)} className="grid size-(--projects-icon-slot) shrink-0 place-items-center">
                              <GitBranch id={domId("project-git-dirty", project.id)} size="0.92em" className="shrink-0 text-red-400" aria-label="Uncommitted Git changes" />
                            </span>
                          ) : null}
                          <button
                            id={domId("project-focus", project.id)}
                            type="button"
                            aria-pressed={focusActive}
                            aria-label={focusActive ? "Unfocus this project" : "Focus this project"}
                            title={focusActive ? "Unfocus this project" : "Focus this project"}
                            onClick={(event) => {
                              event.stopPropagation();
                              setFocusedGroupId(null);
                              setFocusedProjectId((current) => (current === project.id ? null : project.id));
                            }}
                            className={cn(
                              "flex shrink-0 items-center justify-center rounded transition-opacity",
                              focusActive
                                ? "relative z-10 size-(--projects-icon-slot) bg-sky-500/20 text-sky-300 opacity-100"
                                : cn("text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200", HOVER_ICON_SLOT_CLASS),
                            )}
                          >
                            <Focus id={domId("project-focus-icon", project.id)} size="0.92em" />
                          </button>
                          {(!host || source?.files) && <button
                            id={domId("project-files", project.id)}
                            type="button"
                            aria-pressed={filesActive}
                            aria-label={filesActive ? "Hide files" : "Show files"}
                            title={filesActive ? "Hide files" : "Show files"}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (offerRemoveMissing(project)) return;
                              toggleFiles(project);
                            }}
                            onContextMenu={(event) => showMenu(event, { kind: "files", project, x: event.clientX, y: event.clientY })}
                            className={cn(
                              "flex shrink-0 items-center justify-center rounded transition-opacity",
                              filesActive
                                ? "relative z-10 size-(--projects-icon-slot) bg-sky-500/20 text-sky-300 opacity-100"
                                : cn("text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200", HOVER_ICON_SLOT_CLASS),
                            )}
                          >
                            <Files id={domId("project-files-icon", project.id)} size="1em" />
                          </button>}
                        </RowIcons>
                      );
                    })()}
                  </div>
                  {hasChildren && open ? (
                    <div id={domId("project-children", project.id)} role="group">
                      {showTabs && view.tabs === "split" ? (
                        <div id={domId("project-tabs", project.id)} role="none">
                          <div
                            id={domId("project-tabs-row", project.id)}
                            role="treeitem"
                            aria-expanded={tabsOpen}
                            onClick={() => setCollapsedAgents((current) => ({ ...current, [tabsKey]: tabsOpen }))}
                            onContextMenu={(event) => showMenu(event, { kind: "tabs", project, x: event.clientX, y: event.clientY })}
                            className="group flex cursor-pointer items-center gap-1 text-zinc-300 hover:bg-zinc-800/60"
                            style={projectsRowStyle(depth + 1)}
                          >
                            <Chevron
                              id={domId("project-tabs-chevron", project.id)}
                              open={tabsOpen}
                              onClick={(event) => {
                                event.stopPropagation();
                                setCollapsedAgents((current) => ({ ...current, [tabsKey]: tabsOpen }));
                              }}
                            />
                            <Files id={domId("project-tabs-icon", project.id)} size="1em" className="shrink-0 text-zinc-400" />
                            <span id={domId("project-tabs-name", project.id)} className="min-w-0 flex-1 truncate">
                              Open tabs
                            </span>
                            <RowAction id={domId("project-tabs-close", project.id)} label="Close tabs" onClick={() => void closeProjectTabs(project.path, tabs)}>
                              <X id={domId("project-tabs-close-icon", project.id)} size="0.92em" />
                            </RowAction>
                          </div>
                          {tabsOpen ? (
                            <div id={domId("project-tabs-list", project.id)} role="group">
                              <PanelRows items={tabs} height="var(--projects-row-height)">{tab => tabRow(tab, depth + 2)}</PanelRows>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                      {showTabs && view.tabs === "flat" ? (
                        <PanelRows items={tabs} height="var(--projects-row-height)">{tab => tabRow(tab, depth + 1)}</PanelRows>
                      ) : null}
                      {showTerminals && (
                        <div id={domId("project-terminals", project.id)} role="none">
                          <button
                            id={domId("project-terminals-row", project.id)}
                            type="button"
                            role="treeitem"
                            aria-expanded={terminalsOpen}
                            onClick={() => setCollapsedAgents(current => ({ ...current, [terminalsKey]: terminalsOpen }))}
                            onContextMenu={host ? undefined : (event) => showMenu(event, { kind: "terminals", project, x: event.clientX, y: event.clientY })}
                            className="flex w-full items-center gap-1 text-left text-zinc-300 hover:bg-zinc-800/60"
                            style={projectsRowStyle(depth + 1)}
                          >
                            {terminalsOpen
                              ? <ChevronDown id={domId("project-terminals-chevron", project.id)} size="1em" className="w-(--projects-icon-slot) shrink-0 text-zinc-500" />
                              : <ChevronRight id={domId("project-terminals-chevron", project.id)} size="1em" className="w-(--projects-icon-slot) shrink-0 text-zinc-500" />}
                            <SquareTerminal id={domId("project-terminals-icon", project.id)} size="1em" className="text-zinc-400" />
                            Terminals
                          </button>
                          {terminalsOpen && (
                            <div id={domId("project-terminals-list", project.id)} role="group">
                              {sharedRuns?.map(run => (
                                <button id={domId("project-terminal", run.id)} key={run.id} type="button" role="treeitem"
                                  title={run.label} onClick={run.open} style={projectsRowStyle(depth + 2)}
                                  className="flex w-full items-center gap-1 text-left text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sky-400">
                                  <SquareTerminal id={domId("project-terminal-icon", run.id)} size="0.92em" className="shrink-0"/>
                                  <span id={domId("project-terminal-name", run.id)} className="min-w-0 flex-1 truncate">{run.label}</span>
                                  <TerminalStatusIcon id={domId("project-terminal-status", run.id)} status={run.status}/>
                                </button>
                              ))}
                              {editorTerminals.map(tab => tabRow(tab, depth + 2))}
                              {terminals.map(tab => (
                                <div
                                  id={domId("project-terminal", tab.key)}
                                  key={tab.key}
                                  role="treeitem"
                                  tabIndex={0}
                                  onKeyDown={(event) => {
                                    if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                                      event.preventDefault();
                                      event.currentTarget.click();
                                    }
                                  }}
                                  title={tab.cwd}
                                  onClick={() => void openPanelTerminal(project, tab)}
                                  className="flex w-full cursor-pointer items-center gap-1 text-left text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200"
                                  style={projectsRowStyle(depth + 2)}
                                >
                                  <SquareTerminal id={domId("project-terminal-icon", tab.key)} size="0.92em" className="shrink-0" />
                                  <span id={domId("project-terminal-name", tab.key)} className="min-w-0 flex-1 truncate">{terminalLabel(tab)}</span>
                                  <TerminalStatusIcon id={domId("project-terminal-status", tab.key)} status={terminalStatus(tab)} />
                                  <TerminalActions
                                    id={tab.key}
                                    onRestart={() => {
                                      if (tab.task) void useTasks.getState().rerun(project.path, tab.task).catch((caught) => notice(messageOf(caught)));
                                      else useTerminals.getState().restartShell(tab.key);
                                    }}
                                    onKill={() => useTerminals.getState().remove(tab.key)}
                                  />
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      {cache?.error && !absent ? (
                        <p id={domId("project-chats-error", project.id)} className="py-1 text-red-300" style={projectsNoteStyle(depth)}>
                          {cache.error}
                        </p>
                      ) : null}
                      {view.agents === "provider" ? shown.map((agent) => {
                        const agentKey = `${project.id}:${agent.name}`;
                        const agentOpen = !collapsedAgents[agentKey];
                        const agentHasApproval = approvals.some(key => key.startsWith(activityKey(project.path, agent.name, "")));
                        const agentHasQuestion = questions.some(key => key.startsWith(activityKey(project.path, agent.name, "")));
                        const agentHasPlan = agent.sessions.some(session => plans.has(activityKey(project.path, agent.name, session.name)));
                        const agentSummary = rollupActivity(agent.sessions.flatMap((session) => {
                          const status = statusFor(project.path, agent.name, session);
                          return status ? [status] : [];
                        }));
                        return (
                          <div id={domId("project-agent", agentKey)} key={agentKey} role="none">
                            <div
                              id={domId("project-agent-row", agentKey)}
                              role="treeitem"
                              aria-expanded={agentOpen}
                              title={agent.name}
                              onClick={() => {
                                if (!host && !agentOpen) loadProject(project);
                                setCollapsedAgents((current) => ({ ...current, [agentKey]: agentOpen }));
                              }}
                              onContextMenu={(event) => showMenu(event, { kind: "agent", project, agent: agent.name, x: event.clientX, y: event.clientY })}
                              className="group flex cursor-pointer items-center gap-1 text-zinc-300 hover:bg-zinc-800/60"
                              style={projectsRowStyle(depth + 1)}
                            >
                              <Chevron
                                id={domId("project-agent-chevron", agentKey)}
                                open={agentOpen}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setCollapsedAgents((current) => ({ ...current, [agentKey]: agentOpen }));
                                }}
                              />
                              {hasAgentBrand(agent.name) ? (
                                <AgentBrandIcon id={domId("project-agent-icon", agentKey)} agent={agent.name} className="size-[1em]" />
                              ) : (
                                <Sparkles id={domId("project-agent-icon", agentKey)} size="1em" className="shrink-0 text-violet-300" />
                              )}
                              <span id={domId("project-agent-name", agentKey)} className="min-w-0 flex-1 truncate">
                                {agent.name}
                              </span>
                              <RowIcons id={domId("project-agent-icons", agentKey)}>
                                {(agentSummary || agentHasApproval || agentHasQuestion || agentHasPlan) && (
                                  <span id={domId("project-agent-status-slot", agentKey)} className="grid size-(--projects-icon-slot) shrink-0 place-items-center">
                                    <StatusMark
                                      id={domId("project-agent-status", agentKey)}
                                      hasApproval={agentHasApproval}
                                      hasQuestion={agentHasQuestion}
                                      hasPlan={agentHasPlan}
                                      status={agentSummary?.activity}
                                      count={agentSummary?.count}
                                      stopLabel={agentSummary && agentSummary.count > 1 ? `Stop ${agentSummary.count} running ${agent.name} chats` : `Stop running ${agent.name} chat`}
                                      stopping={agent.sessions.some((session) => stopping[activityKey(project.path, agent.name, session.name)])}
                                      onStop={host ? undefined : () => stopChats(project, agent.name, runningChats(project, agent))}
                                    />
                                  </span>
                                )}
                                <RowAction
                                  id={domId("project-agent-new-chat", agentKey)}
                                  label={`New ${agent.name} chat`}
                                  onClick={() => startAgentChat(project, agent.name)}
                                >
                                  <MessageSquarePlus id={domId("project-agent-new-chat-icon", agentKey)} size="0.92em" />
                                </RowAction>
                              </RowIcons>
                            </div>
                            {agentOpen ? (
                              <div id={domId("project-agent-chats", agentKey)} role="group">
                                {agent.error && !absent ? (
                                  <p id={domId("project-agent-error", agentKey)} className="py-1 text-red-300" style={projectsNoteStyle(depth + 1)}>
                                    {agent.error}
                                  </p>
                                ) : null}
                                {renderChatRows(project, agent.sessions.map(session => ({ agentName: agent.name, session })), depth + 2)}
                              </div>
                            ) : null}
                          </div>
                        );
                      }) : (
                        <>
                          {shown
                            .filter((agent) => agent.error && !absent)
                            .map((agent) => (
                              <p
                                id={domId("project-agent-error", `${project.id}:${agent.name}`)}
                                key={agent.name}
                                className="py-1 text-red-300"
                                style={projectsNoteStyle(depth)}
                              >
                                {agent.error}
                              </p>
                            ))}
                          {renderChatRows(project, flatChats, depth + 1)}
                        </>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            };
            const renderMergedProject = (group: MergedProject<CombinedProjectSource>, depth: number, order?: ManualList) => {
              const localSource = group.localSource;
              const localAbsent = localSource ? folderAbsent(localSource.project) : false;
              const liveLocal = localSource && !localAbsent ? localSource : undefined;
              const absent = Boolean(localSource && localAbsent && group.remoteSources.length === 0);
              const activeSource = group.sources.find(item => item.project.id === currentId);
              const current = Boolean(activeSource);
              const open = Boolean(expanded[group.expandKey]);
              const selected = liveLocal && !remote && selection ? selection.has(liveLocal.project.id) : current;
              const allChatItems: { source: CombinedProjectSource; agentName: string; session: ProjectChat; computerName: string }[] = [];
              const allStatuses: AgentActivity[] = [];
              let hasApproval = false;
              let hasQuestion = false;
              let hasPlan = false;
              let anyLoading = false;
              const projectErrors: { key: string; text: string }[] = [];
              const agentErrors: { key: string; agent: string; text: string }[] = [];
              const tabPositions = new Map<string, number>();
              let tabIndex = 0;

              for (const item of group.sources) {
                const srcProject = item.project;
                const srcKey = projectKey(srcProject.path);
                const srcTree = item.owner?.tree ?? local;
                const srcAbsent = folderAbsent(srcProject);
                const srcCache = srcTree.chats[srcKey];
                if (srcCache?.loading) anyLoading = true;
                if (srcCache?.error && !srcAbsent) projectErrors.push({ key: srcProject.id, text: srcCache.error });
                const { shown, flatChats } = srcTree.displayedChats(srcProject, srcCache?.saved);
                for (const agent of shown) {
                  if (agent.error && (view.agents === "provider" || !srcAbsent)) {
                    agentErrors.push({ key: `${srcProject.id}:${agent.name}`, agent: agent.name, text: agent.error });
                  }
                }
                for (const row of flatChats) {
                  allChatItems.push({ source: item, agentName: row.agentName, session: row.session, computerName: item.computerName });
                }
                const act = projectActivity(srcProject, flatChats);
                allStatuses.push(...act.statuses);
                if (act.hasApproval) hasApproval = true;
                if (act.hasQuestion) hasQuestion = true;
                if (act.hasPlan) hasPlan = true;
                if (view.chatSort === "tab") {
                  const openTabsForSource = item.owner
                    ? (item.owner.source.tabs ?? []).flatMap(session => {
                        const provider = item.owner?.source.catalog?.chats.find(chat => chat.id === session)?.provider;
                        return provider ? [{ agent: provider, session }] : [];
                      })
                    : listedAgentTabs(srcProject.path, true);
                  for (const tab of openTabsForSource) {
                    const posKey = `${srcProject.id}\0${tab.agent}\0${tab.session}`;
                    if (!tabPositions.has(posKey)) tabPositions.set(posKey, tabIndex++);
                  }
                }
              }

              const { providerGroups, computerGroups, flatChats } = orderMergedChats(
                allChatItems,
                view,
                row => (row.source.owner?.tree ?? local).statusFor(row.source.project.path, row.agentName, row.session)?.kind === "running" ? 0 : 1,
                row => tabPositions.get(`${row.source.project.id}\0${row.agentName}\0${row.session.name}`) ?? tabIndex,
                group.id,
              );
              const summary = rollupActivity(allStatuses);
              const listed = liveLocal ? (tabsByProject.get(liveLocal.project.id) ?? []) : [];
              const tabs = listed.filter(tab => tab.kind !== "terminal");
              const activeRemoteSource = group.remoteSources.find(item => item.owner?.device.id === remote && item.owner.tree.activeId === item.project.id);
              const sharedRuns = activeRemoteSource ? hostTerminals : undefined;
              const editorTerminals = !remote && liveLocal ? listed.filter(tab => tab.kind === "terminal") : [];
              const projectTerminals = liveLocal ? terminalsByProject.get(liveLocal.project.id) : undefined;
              const terminals = projectTerminals?.panel ?? [];
              const showTabs = !view.agentsOnly && tabs.length > 0;
              const showTerminals = !view.hideTerminals && (editorTerminals.length > 0 || terminals.length > 0 || !!sharedRuns?.length);
              const hasChildren = showTabs || showTerminals || flatChats.length > 0 || projectErrors.length > 0 || agentErrors.length > 0;
              const combinedTerminalStatuses = [...(sharedRuns?.map(run => run.status) ?? []), ...(projectTerminals?.statuses ?? [])];
              const terminalSummary = combinedTerminalStatuses.length ? summarizeTerminals(combinedTerminalStatuses) : undefined;
              const terminalsKey = `${group.id}:terminals`;
              const terminalsOpen = !collapsedAgents[terminalsKey];
              const tabsKey = `${group.id}:tabs`;
              const tabsOpen = !collapsedAgents[tabsKey];
              const primaryRemote = group.remoteSources[0];
              const primaryRemoteWorkspace = primaryRemote?.owner?.tree.workspaceIds.get(primaryRemote.project.id);
              const activeRemoteFiles = activeSource?.owner?.source.files ? activeSource : undefined;
              const filesTarget = activeRemoteFiles ?? liveLocal ?? group.remoteSources.find(item => item.owner?.source.files);
              const filesActive = Boolean(filesTarget && (filesTarget.owner
                ? (filesTarget.owner.source.browsing && filesTarget.owner.tree.activeId === filesTarget.project.id)
                : localFiles === filesTarget.project.id));
              const rowTitle = group.sources.map(item => {
                const pathLabel = item.owner
                  ? item.owner.tree.paths.get(item.project.id) ?? item.project.name
                  : folderAbsent(item.project)
                    ? `${item.project.path} — this folder is not on this computer`
                    : item.project.path;
                return `${item.computerName} · ${pathLabel}`;
              }).join("\n");
              const activateMerged = () => {
                if (liveLocal) {
                  showLocal();
                  closeAgentFile();
                  void openSavedProject(liveLocal.project.id);
                  return;
                }
                if (primaryRemoteWorkspace) primaryRemote?.owner?.source.activate(primaryRemoteWorkspace);
              };

              return (
                <div id={domId("project-node", group.id)} key={group.id} role="none" style={{ paddingBottom: "var(--projects-bottom-padding)" }}>
                  <div
                    id={domId("project-row", group.id)}
                    data-project-id={group.id}
                    role="treeitem"
                    aria-expanded={hasChildren ? open : undefined}
                    aria-selected={selected}
                    aria-current={current || undefined}
                    onClickCapture={event => { if (liveLocal) selectRow(event, liveLocal.project.id); }}
                    title={rowTitle}
                    tabIndex={0}
                    aria-keyshortcuts={order ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
                    onKeyDown={event => {
                      if (event.currentTarget !== event.target) return;
                      if (order) moveRowByKey(event, order, group.id);
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        if (absent && localSource && offerRemoveMissing(localSource.project)) return;
                        activateMerged();
                        setOpen(group.expandKey, true);
                      } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                        event.preventDefault();
                        setOpen(group.expandKey, event.key === "ArrowRight");
                      }
                    }}
                    onClick={(event) => {
                      if (suppressProjectClick.current) return;
                      const target = event.target;
                      const button = target instanceof Element ? target.closest("button") : null;
                      if (button?.id.startsWith("project-files") || button?.id.startsWith("project-focus") || button?.id.startsWith("project-chevron")) return;
                      if (absent && localSource && offerRemoveMissing(localSource.project)) return;
                      if (!current) {
                        if (!open) setOpen(group.expandKey, true);
                        activateMerged();
                        return;
                      }
                      if (!open) setOpen(group.expandKey, true);
                    }}
                    onContextMenu={(event) => {
                      const point = { x: event.clientX, y: event.clientY };
                      const remoteIds = group.remoteSources.map(item => item.project.id);
                      if (liveLocal || remoteIds.length) {
                        showMenu(event, liveLocal
                          ? { ...point, kind: "project", project: liveLocal.project, remoteIds }
                          : { ...point, kind: "hostProject", rowId: group.id, name: group.name, expandKey: group.expandKey, remoteIds });
                        return;
                      }
                      if (absent && localSource && offerRemoveMissing(localSource.project)) return;
                      event.preventDefault();
                      event.stopPropagation();
                    }}
                    onPointerDown={(event) => {
                      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
                      const all = group.id === ALL_PROJECTS_ID;
                      beginPointerDrag(event, all ? "all" : "project", group.id, group.name,
                        !liveLocal ? null : () => all ? projectFolders(projects) : projectFolders(projects, selection?.has(group.id) ? selectedIds : [group.id]), order);
                    }}
                    className={cn(
                      "group relative flex cursor-pointer select-none items-center gap-1 focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-sky-500",
                      selected ? "row-selected text-zinc-100" : "text-zinc-300 hover:bg-zinc-800/60",
                      dropTarget === `project:${group.id}` && "bg-amber-500/15",
                      order && manualRowStyle(dropTarget, group.id),
                    )}
                    style={projectsRowStyle(depth)}
                  >
                    {hasChildren ? (
                      <Chevron
                        id={domId("project-chevron", group.id)}
                        open={open}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (absent && localSource && offerRemoveMissing(localSource.project)) return;
                          setOpen(group.expandKey, !open);
                        }}
                      />
                    ) : (
                      <span id={domId("project-indent", group.id)} className="size-(--projects-icon-slot) shrink-0" aria-hidden />
                    )}
                    {hasChildren && open ? (
                      <FolderOpen id={domId("project-icon", group.id)} size="1.08em" className="shrink-0 text-sky-400" />
                    ) : (
                      <Folder id={domId("project-icon-closed", group.id)} size="1.08em" className="shrink-0 text-sky-400" />
                    )}
                    <span
                      id={domId("project-name", group.id)}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (suppressProjectClick.current) return;
                        if (absent && localSource && offerRemoveMissing(localSource.project)) return;
                        if (current) {
                          if (hasChildren) setOpen(group.expandKey, !open);
                          return;
                        }
                        if (!open) setOpen(group.expandKey, true);
                        activateMerged();
                      }}
                      className={cn("min-w-0 flex-1 truncate", absent && "text-red-400")}
                    >
                      {group.name}
                    </span>
                    {open && anyLoading ? <Loader2 id={domId("project-loading", group.id)} size="0.92em" className="shrink-0 animate-spin text-zinc-500" /> : null}
                    {terminalSummary && <TerminalStatusIcon id={domId("project-terminal-summary", group.id)} {...terminalSummary} />}
                    {(() => {
                      const hasStatus = Boolean(summary?.activity || hasApproval || hasQuestion || hasPlan);
                      const hasDirty = Boolean(liveLocal && gitStatuses[projectKey(liveLocal.project.path)]?.dirty);
                      const focusActive = focusedProjectId === group.id;
                      const hasVisibleIcons = hasStatus || hasDirty || focusActive || filesActive;
                      return (
                        <RowIcons id={domId("project-icons", group.id)} visible={hasVisibleIcons}>
                          {hasStatus && (
                            <span id={domId("project-status-slot", group.id)} className="grid size-(--projects-icon-slot) shrink-0 place-items-center">
                              <StatusMark id={domId("project-status", group.id)} status={summary?.activity} count={summary?.count}
                                hasApproval={hasApproval} hasQuestion={hasQuestion} hasPlan={hasPlan} />
                            </span>
                          )}
                          {!liveLocal && primaryRemote?.owner?.source.canCreate ? (
                            <RowAction id={domId("project-new-chat", group.id)} label="New agent chat" hoverOnly
                              onClick={() => primaryRemoteWorkspace && primaryRemote.owner?.source.start(primaryRemoteWorkspace)}>
                              <MessageSquarePlus id={domId("project-new-chat-icon", group.id)} size="1em" />
                            </RowAction>
                          ) : hasDirty ? (
                            <span id={domId("project-badge-slot", group.id)} className="grid size-(--projects-icon-slot) shrink-0 place-items-center">
                              <GitBranch id={domId("project-git-dirty", group.id)} size="0.92em" className="shrink-0 text-red-400" aria-label="Uncommitted Git changes" />
                            </span>
                          ) : null}
                          <button
                            id={domId("project-focus", group.id)}
                            type="button"
                            aria-pressed={focusActive}
                            aria-label={focusActive ? "Unfocus this project" : "Focus this project"}
                            title={focusActive ? "Unfocus this project" : "Focus this project"}
                            onClick={(event) => {
                              event.stopPropagation();
                              setFocusedGroupId(null);
                              setFocusedProjectId((currentFocused) => (currentFocused === group.id ? null : group.id));
                            }}
                            className={cn(
                              "flex shrink-0 items-center justify-center rounded transition-opacity",
                              focusActive
                                ? "relative z-10 size-(--projects-icon-slot) bg-sky-500/20 text-sky-300 opacity-100"
                                : cn("text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200", HOVER_ICON_SLOT_CLASS),
                            )}
                          >
                            <Focus id={domId("project-focus-icon", group.id)} size="0.92em" />
                          </button>
                          {filesTarget && (
                            <button
                              id={domId("project-files", group.id)}
                              type="button"
                              aria-pressed={filesActive}
                              aria-label={filesActive ? "Hide files" : "Show files"}
                              title={filesActive ? "Hide files" : "Show files"}
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={(event) => {
                                event.stopPropagation();
                                if (absent && localSource && offerRemoveMissing(localSource.project)) return;
                                toggleFiles(filesTarget.project);
                              }}
                              onContextMenu={filesTarget.owner ? undefined : (event) => showMenu(event, { kind: "files", project: filesTarget.project, x: event.clientX, y: event.clientY })}
                              className={cn(
                                "flex shrink-0 items-center justify-center rounded transition-opacity",
                                filesActive
                                  ? "relative z-10 size-(--projects-icon-slot) bg-sky-500/20 text-sky-300 opacity-100"
                                  : cn("text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200", HOVER_ICON_SLOT_CLASS),
                              )}
                            >
                              <Files id={domId("project-files-icon", group.id)} size="1em" />
                            </button>
                          )}
                        </RowIcons>
                      );
                    })()}
                  </div>
                  {hasChildren && open ? (
                    <div id={domId("project-children", group.id)} role="group">
                      {showTabs && liveLocal && view.tabs === "split" ? (
                        <div id={domId("project-tabs", group.id)} role="none">
                          <div
                            id={domId("project-tabs-row", group.id)}
                            role="treeitem"
                            aria-expanded={tabsOpen}
                            onClick={() => setCollapsedAgents((currentCollapsed) => ({ ...currentCollapsed, [tabsKey]: tabsOpen }))}
                            onContextMenu={(event) => showMenu(event, { kind: "tabs", project: liveLocal.project, x: event.clientX, y: event.clientY })}
                            className="group flex cursor-pointer items-center gap-1 text-zinc-300 hover:bg-zinc-800/60"
                            style={projectsRowStyle(depth + 1)}
                          >
                            <Chevron
                              id={domId("project-tabs-chevron", group.id)}
                              open={tabsOpen}
                              onClick={(event) => {
                                event.stopPropagation();
                                setCollapsedAgents((currentCollapsed) => ({ ...currentCollapsed, [tabsKey]: tabsOpen }));
                              }}
                            />
                            <Files id={domId("project-tabs-icon", group.id)} size="1em" className="shrink-0 text-zinc-400" />
                            <span id={domId("project-tabs-name", group.id)} className="min-w-0 flex-1 truncate">
                              Open tabs
                            </span>
                            <RowAction id={domId("project-tabs-close", group.id)} label="Close tabs" onClick={() => void closeProjectTabs(liveLocal.project.path, tabs)}>
                              <X id={domId("project-tabs-close-icon", group.id)} size="0.92em" />
                            </RowAction>
                          </div>
                          {tabsOpen ? (
                            <div id={domId("project-tabs-list", group.id)} role="group">
                              <PanelRows items={tabs} height="var(--projects-row-height)">{tab => renderTabRow(liveLocal.project, tab, depth + 2)}</PanelRows>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                      {showTabs && liveLocal && view.tabs === "flat" ? (
                        <PanelRows items={tabs} height="var(--projects-row-height)">{tab => renderTabRow(liveLocal.project, tab, depth + 1)}</PanelRows>
                      ) : null}
                      {showTerminals && (
                        <div id={domId("project-terminals", group.id)} role="none">
                          <button
                            id={domId("project-terminals-row", group.id)}
                            type="button"
                            role="treeitem"
                            aria-expanded={terminalsOpen}
                            onClick={() => setCollapsedAgents(currentCollapsed => ({ ...currentCollapsed, [terminalsKey]: terminalsOpen }))}
                            onContextMenu={!liveLocal ? undefined : (event) => showMenu(event, { kind: "terminals", project: liveLocal.project, x: event.clientX, y: event.clientY })}
                            className="flex w-full items-center gap-1 text-left text-zinc-300 hover:bg-zinc-800/60"
                            style={projectsRowStyle(depth + 1)}
                          >
                            {terminalsOpen
                              ? <ChevronDown id={domId("project-terminals-chevron", group.id)} size="1em" className="w-(--projects-icon-slot) shrink-0 text-zinc-500" />
                              : <ChevronRight id={domId("project-terminals-chevron", group.id)} size="1em" className="w-(--projects-icon-slot) shrink-0 text-zinc-500" />}
                            <SquareTerminal id={domId("project-terminals-icon", group.id)} size="1em" className="text-zinc-400" />
                            Terminals
                          </button>
                          {terminalsOpen && (
                            <div id={domId("project-terminals-list", group.id)} role="group">
                              {sharedRuns?.map(run => (
                                <button id={domId("project-terminal", run.id)} key={run.id} type="button" role="treeitem"
                                  title={run.label} onClick={run.open} style={projectsRowStyle(depth + 2)}
                                  className="flex w-full items-center gap-1 text-left text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sky-400">
                                  <SquareTerminal id={domId("project-terminal-icon", run.id)} size="0.92em" className="shrink-0"/>
                                  <span id={domId("project-terminal-name", run.id)} className="min-w-0 flex-1 truncate">{run.label}</span>
                                  <TerminalStatusIcon id={domId("project-terminal-status", run.id)} status={run.status}/>
                                </button>
                              ))}
                              {liveLocal && editorTerminals.map(tab => renderTabRow(liveLocal.project, tab, depth + 2))}
                              {liveLocal && terminals.map(tab => (
                                <div
                                  id={domId("project-terminal", tab.key)}
                                  key={tab.key}
                                  role="treeitem"
                                  tabIndex={0}
                                  onKeyDown={(event) => {
                                    if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                                      event.preventDefault();
                                      event.currentTarget.click();
                                    }
                                  }}
                                  title={tab.cwd}
                                  onClick={() => { showLocal(); void openPanelTerminal(liveLocal.project, tab); }}
                                  className="flex w-full cursor-pointer items-center gap-1 text-left text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200"
                                  style={projectsRowStyle(depth + 2)}
                                >
                                  <SquareTerminal id={domId("project-terminal-icon", tab.key)} size="0.92em" className="shrink-0" />
                                  <span id={domId("project-terminal-name", tab.key)} className="min-w-0 flex-1 truncate">{terminalLabel(tab)}</span>
                                  <TerminalStatusIcon id={domId("project-terminal-status", tab.key)} status={terminalStatus(tab)} />
                                  <TerminalActions
                                    id={tab.key}
                                    onRestart={() => {
                                      if (tab.task) void useTasks.getState().rerun(liveLocal.project.path, tab.task).catch((caught) => notice(messageOf(caught)));
                                      else useTerminals.getState().restartShell(tab.key);
                                    }}
                                    onKill={() => useTerminals.getState().remove(tab.key)}
                                  />
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      {projectErrors.map(error => (
                        <p id={domId("project-chats-error", error.key)} key={error.key} className="py-1 text-red-300" style={projectsNoteStyle(depth)}>
                          {error.text}
                        </p>
                      ))}
                      {view.agents === "provider" ? (
                        <>
                          {providerGroups.map(providerGroup => {
                            const agentKey = `${group.id}:${providerGroup.name}`;
                            const agentOpen = !collapsedAgents[agentKey];
                            const providerStatuses = providerGroup.items.flatMap(item => {
                              const status = (item.source.owner?.tree ?? local).statusFor(item.source.project.path, item.agentName, item.session);
                              return status ? [status] : [];
                            });
                            const agentSummary = rollupActivity(providerStatuses);
                            const agentHasApproval = providerGroup.items.some(item =>
                              (item.source.owner?.tree ?? local).approvals.includes(activityKey(item.source.project.path, item.agentName, item.session.name)));
                            const agentHasQuestion = providerGroup.items.some(item =>
                              (item.source.owner?.tree ?? local).questions.includes(activityKey(item.source.project.path, item.agentName, item.session.name)));
                            const agentHasPlan = providerGroup.items.some(item =>
                              (item.source.owner?.tree ?? local).plans.has(activityKey(item.source.project.path, item.agentName, item.session.name)));
                            const localRunningNames = liveLocal
                              ? providerGroup.items
                                .filter(item => !item.source.owner && local.statusFor(item.source.project.path, item.agentName, item.session)?.kind === "running")
                                .map(item => item.session.name)
                              : [];
                            const supportsProvider = (candidate: CombinedProjectSource | undefined) => {
                              if (!candidate) return false;
                              if (candidate.owner) {
                                return candidate.owner.source.canCreate && candidate.owner.tree.agentNames.some(name => name.toLowerCase() === providerGroup.name.toLowerCase());
                              }
                              return !folderAbsent(candidate.project) && agentNames.some(name => name.toLowerCase() === providerGroup.name.toLowerCase());
                            };
                            const newChatTarget = [activeSource, liveLocal, ...group.remoteSources].find(supportsProvider) ?? liveLocal ?? primaryRemote;
                            const providerErrors = agentErrors.filter(error => error.agent.toLowerCase() === providerGroup.name.toLowerCase());
                            return (
                              <div id={domId("project-agent", agentKey)} key={agentKey} role="none">
                                <div
                                  id={domId("project-agent-row", agentKey)}
                                  role="treeitem"
                                  aria-expanded={agentOpen}
                                  title={providerGroup.name}
                                  onClick={() => {
                                    if (liveLocal && !agentOpen) loadProject(liveLocal.project);
                                    setCollapsedAgents((currentCollapsed) => ({ ...currentCollapsed, [agentKey]: agentOpen }));
                                  }}
                                  onContextMenu={liveLocal ? (event) => showMenu(event, { kind: "agent", project: liveLocal.project, agent: providerGroup.name, x: event.clientX, y: event.clientY }) : undefined}
                                  className="group flex cursor-pointer items-center gap-1 text-zinc-300 hover:bg-zinc-800/60"
                                  style={projectsRowStyle(depth + 1)}
                                >
                                  <Chevron
                                    id={domId("project-agent-chevron", agentKey)}
                                    open={agentOpen}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      setCollapsedAgents((currentCollapsed) => ({ ...currentCollapsed, [agentKey]: agentOpen }));
                                    }}
                                  />
                                  {hasAgentBrand(providerGroup.name) ? (
                                    <AgentBrandIcon id={domId("project-agent-icon", agentKey)} agent={providerGroup.name} className="size-[1em]" />
                                  ) : (
                                    <Sparkles id={domId("project-agent-icon", agentKey)} size="1em" className="shrink-0 text-violet-300" />
                                  )}
                                  <span id={domId("project-agent-name", agentKey)} className="min-w-0 flex-1 truncate">
                                    {providerGroup.name}
                                  </span>
                                  <RowIcons id={domId("project-agent-icons", agentKey)}>
                                    {(agentSummary || agentHasApproval || agentHasQuestion || agentHasPlan) && (
                                      <span id={domId("project-agent-status-slot", agentKey)} className="grid size-(--projects-icon-slot) shrink-0 place-items-center">
                                        <StatusMark
                                          id={domId("project-agent-status", agentKey)}
                                          hasApproval={agentHasApproval}
                                          hasQuestion={agentHasQuestion}
                                          hasPlan={agentHasPlan}
                                          status={agentSummary?.activity}
                                          count={agentSummary?.count}
                                          stopLabel={agentSummary && agentSummary.count > 1 ? `Stop ${agentSummary.count} running ${providerGroup.name} chats` : `Stop running ${providerGroup.name} chat`}
                                          stopping={Boolean(liveLocal && localRunningNames.some(name => stopping[activityKey(liveLocal.project.path, providerGroup.name, name)]))}
                                          onStop={liveLocal && localRunningNames.length > 0 ? () => stopChats(liveLocal.project, providerGroup.name, localRunningNames) : undefined}
                                        />
                                      </span>
                                    )}
                                    {newChatTarget && (
                                      <RowAction
                                        id={domId("project-agent-new-chat", agentKey)}
                                        label={`New ${providerGroup.name} chat`}
                                        onClick={() => startAgentChat(newChatTarget.project, providerGroup.name)}
                                      >
                                        <MessageSquarePlus id={domId("project-agent-new-chat-icon", agentKey)} size="0.92em" />
                                      </RowAction>
                                    )}
                                  </RowIcons>
                                </div>
                                {agentOpen ? (
                                  <div id={domId("project-agent-chats", agentKey)} role="group">
                                    {providerErrors.map(error => (
                                      <p id={domId("project-agent-error", error.key)} key={error.key} className="py-1 text-red-300" style={projectsNoteStyle(depth + 1)}>
                                        {error.text}
                                      </p>
                                    ))}
                                    {renderChatRows(group.primary.project, providerGroup.items, depth + 2)}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })}
                          {agentErrors
                            .filter(error => !providerGroups.some(item => item.name.toLowerCase() === error.agent.toLowerCase()))
                            .map(error => (
                              <p id={domId("project-agent-error", error.key)} key={error.key} className="py-1 text-red-300" style={projectsNoteStyle(depth)}>
                                {error.text}
                              </p>
                            ))}
                        </>
                      ) : (
                        <>
                          {agentErrors.map(error => (
                            <p id={domId("project-agent-error", error.key)} key={error.key} className="py-1 text-red-300" style={projectsNoteStyle(depth)}>
                              {error.text}
                            </p>
                          ))}
                          {view.agents === "computer"
                            ? computerGroups.map(section => renderChatRows(group.primary.project, section.items, depth + 1))
                            : renderChatRows(group.primary.project, flatChats, depth + 1)}
                        </>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            };
            // Expanded projects can contain wrapped text and arbitrary child
            // heights. Window only the fixed-height runs on either side.
            const renderProjects = (list: Project[], depth: number) => {
              const order = projectList(list);
              const render = (project: Project) => renderProject(project, depth, order);
              if (list.length <= 80) return list.map(render);
              const rows: ReactNode[] = [];
              let start = 0;
              for (let i = 0; i <= list.length; i++) {
                if (i < list.length && !expanded[projectKey(list[i].path)] && !(combined && !grouped && owners.has(list[i].id))) continue;
                if (i > start) {
                  const run = list.slice(start, i);
                  rows.push(
                    <PanelRows key={`collapsed:${run[0].id}`} items={run} height="calc(var(--projects-row-height) + var(--projects-bottom-padding))"
                      pinned={projectDrag?.kind === "project" ? run.findIndex(item => item.id === projectDrag.id) : -1}>
                      {render}
                    </PanelRows>,
                  );
                }
                if (i < list.length) rows.push(render(list[i]));
                start = i + 1;
              }
              return rows;
            };
            if (combined && mergeByProject) {
              const allowedIds = new Set<string>([
                ...localRows.map(project => project.id),
                ...hosts.flatMap(owner => owner.tree.visibleProjects.map(project => project.id)),
              ]);
              const mergedList = allMergedProjects.flatMap(group => {
                if (focusedProjectId && group.id !== focusedProjectId) return [];
                const visibleSources = group.sources.filter(item => allowedIds.has(item.project.id));
                if (!visibleSources.length) return [];
                const matchedSources = !projectNeedle || group.name.toLowerCase().includes(projectNeedle)
                  ? visibleSources
                  : visibleSources.filter(item => item.computerName.toLowerCase().includes(projectNeedle));
                if (!matchedSources.length) return [];
                return [{
                  ...group,
                  sources: matchedSources,
                  localSource: matchedSources.find(item => !item.computerId),
                  remoteSources: matchedSources.filter(item => Boolean(item.computerId)),
                }];
              });
              const filtered = !!projectNeedle || !!focusedProjectId || view.needsAttentionOnly;
              const hostNotices = hosts.flatMap(owner => {
                const link = owner.link;
                const commands = owner.source;
                const status = !link?.session?.online ? link?.status ?? "Connecting…"
                  : link.error || (!commands?.catalog ? "Loading projects…" : "");
                const pages = commands?.catalog && commands.catalog.count > 100;
                if (!status && !pages) return [];
                return [{ id: owner.device.id, name: owner.device.name, commands, status }];
              });
              const order = projectList(mergedList);
              return <>
                {mergedList.map(group => renderMergedProject(group, 0, order))}
                {hostNotices.map(({ id, name, commands, status }) => {
                  const prefix = "projects-computer-" + id;
                  return <div id={prefix} key={id} role="none">
                    <div id={prefix + "-projects"} aria-label={name}>
                      {status && (
                        <p id={prefix + "-status"} role="status" className="break-words px-3 py-1 text-xs text-zinc-400">
                          {name} · {status}
                        </p>
                      )}
                      <ChatPages id={prefix} source={commands} name={name} />
                    </div>
                  </div>;
                })}
                {filtered && !mergedList.length && <p id="projects-search-empty" className="px-3 py-2 text-xs text-zinc-400">No matching projects.</p>}
                {!filtered && !mergedList.length && !hostNotices.length && (
                  <p id="projects-empty" className="px-3 py-2 text-xs text-zinc-600">
                    Add a folder, or share a project in Connect on another computer.
                  </p>
                )}
              </>;
            }
            if (combined) {
              const sections = [
                { id: "local", name: "This computer", projects: localRows, owner: undefined },
                ...hosts.map(owner => ({
                  id: owner.device.id, name: owner.device.name, projects: owner.tree.visibleProjects, owner,
                })),
              ].map(section => {
                const matchComputer = section.name.toLowerCase().includes(projectNeedle);
                const members = section.projects.filter(project =>
                  (!focusedProjectId || project.id === focusedProjectId) &&
                  (matchComputer || projectMatchesQuery(project, projectNeedle)));
                return { ...section, members };
              });
              const filtered = !!projectNeedle || !!focusedProjectId || view.needsAttentionOnly;
              const rows = sections.flatMap(section => section.members).sort(compareProjects);
              return <>
                {!grouped && renderProjects(rows, 0)}
                {sections.map(({ id, name, owner, members }) => {
                  const key = "group:computer:" + id;
                  const open = !!projectNeedle || !!focusedProjectId || expanded[key] !== false;
                  const link = owner?.link;
                  const commands = owner?.source;
                  const status = !owner ? "" : !link?.session?.online ? link?.status ?? "Connecting…"
                    : link.error || (!commands?.catalog ? "Loading projects…" : "");
                  const pages = commands?.catalog && commands.catalog.count > 100;
                  if (!grouped && !status && !pages) return null;
                  if (filtered && !members.length && !status && !pages) return null;
                  const prefix = "projects-computer-" + id;
                  return <div id={prefix} key={id} role="none">
                    {grouped && (
                      <button id={prefix + "-toggle"} type="button" role="treeitem" aria-expanded={open}
                        title={name} onClick={() => setOpen(key, !open)}
                        onKeyDown={event => {
                          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                          event.preventDefault();
                          setOpen(key, event.key === "ArrowRight");
                        }}
                        style={projectsRowStyle(0)}
                        className="flex w-full items-center gap-1 text-left font-medium text-zinc-200 hover:bg-zinc-800/60 focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-sky-500">
                        <ChevronRight id={prefix + "-chevron"} size="1em" aria-hidden className={cn("shrink-0 text-zinc-400", open && "rotate-90")} />
                        <Monitor id={prefix + "-icon"} size="1.08em" aria-hidden className="shrink-0 text-zinc-400" />
                        <span id={prefix + "-name"} className="min-w-0 flex-1 truncate">{name}</span>
                        <span id={prefix + "-count"} className="pr-1 text-xs font-normal tabular-nums text-zinc-400">{members.length}</span>
                      </button>
                    )}
                    {(!grouped || open) && <div id={prefix + "-projects"} role={grouped ? "group" : undefined} aria-label={name}>
                      {grouped && renderProjects(members, 1)}
                      {(status || (grouped && !members.length)) && (
                        <p id={prefix + "-status"} role="status" className="break-words px-3 py-1 text-xs text-zinc-400">
                          {!grouped && name + " · "}{status || (owner ? "No shared projects" : "No local projects")}
                        </p>
                      )}
                      {commands && <ChatPages id={prefix} source={commands} name={grouped ? undefined : name} />}
                    </div>}
                  </div>;
                })}
                {filtered && !rows.length && <p id="projects-search-empty" className="px-3 py-2 text-xs text-zinc-400">No matching projects.</p>}
              </>;
            }
            if (focusedProjectId) {
              const focused = ordered.find((project) => project.id === focusedProjectId) ?? null;
              if (!focused || (attentionIds && !attentionIds.has(focused.id)) || !projectMatchesQuery(focused, projectNeedle)) {
                return (
                  <p id="projects-search-empty" className="px-3 py-2 text-xs text-zinc-600">
                    No matching projects.
                  </p>
                );
              }
              return <>{renderProject(focused, 0)}</>;
            }
            if ((projectNeedle || attentionIds) && ungrouped.length === 0 && visibleGroups.length === 0) {
              return (
                <p id="projects-search-empty" className="px-3 py-2 text-xs text-zinc-600">
                  {projectNeedle ? "No matching projects." : "No projects need attention."}
                </p>
              );
            }
            return (
              <>
                {visibleGroups.map(({ group, members }) => {
                  const groupKey = `group:${group.id}`;
                  const open = projectNeedle ? true : expanded[groupKey] !== false;
                  const editing = renamingGroup?.id === group.id;
                  const terminalSummary = summarizeTerminals(members.flatMap(child => terminalsByProject.get(child.id)?.statuses ?? []));
                  const memberActivity = members.map(child =>
                    projectActivity(child, displayedChats(child, chats[projectKey(child.path)]?.saved).flatChats));
                  const summary = rollupActivity(memberActivity.flatMap(item => item.statuses));
                  return (
                    <div id={domId("project-group", group.id)} key={group.id} data-group-id={group.id} role="none">
                      <div
                        id={domId("project-group-row", group.id)}
                        role="treeitem"
                        aria-expanded={open}
                        title="Group. This organizes projects in the list and is not a folder."
                        onPointerDown={(event) => {
                          if (editing) return;
                          beginPointerDrag(event, "group", group.id, group.name, () => projectFolders(projects, group.projectIds));
                        }}
                        onClick={(event) => {
                          const target = event.target;
                          if (target instanceof Element && target.closest("button, input")) return;
                          setOpen(groupKey, !open);
                        }}
                        onContextMenu={(event) => showMenu(event, { kind: "group", group, x: event.clientX, y: event.clientY })}
                        className={cn(
                          "group relative flex cursor-pointer items-center gap-1 text-zinc-200 hover:bg-zinc-800/60",
                          dropTarget === groupKey && "bg-amber-500/15",
                        )}
                        style={projectsRowStyle(0)}
                      >
                        <Chevron
                          id={domId("project-group-chevron", group.id)}
                          open={open}
                          onClick={(event) => {
                            event.stopPropagation();
                            setOpen(groupKey, !open);
                          }}
                        />
                        <Group id={domId("project-group-icon", group.id)} size="1.08em" className="shrink-0 text-amber-300" />
                        <span
                          id={domId("project-group-count", group.id)}
                          title={`${members.length} ${members.length === 1 ? "project" : "projects"}`}
                          aria-label={`${members.length} ${members.length === 1 ? "project" : "projects"}`}
                          className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-amber-500/20 px-1 text-[0.85em] leading-none font-semibold text-amber-100 tabular-nums"
                        >
                          {members.length}
                        </span>
                        {editing ? (
                          <input
                            id={domId("project-group-rename-input", group.id)}
                            value={renamingGroup.value}
                            autoFocus
                            maxLength={120}
                            aria-label="Group name"
                            onClick={(event) => event.stopPropagation()}
                            onFocus={(event) => {
                              groupRenameArmed.current = true;
                              event.currentTarget.select();
                            }}
                            onChange={(event) => rememberGroupRename({ id: group.id, value: event.target.value })}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                finishGroupRename(group.id, true);
                              } else if (event.key === "Escape") {
                                event.preventDefault();
                                finishGroupRename(group.id, false);
                              }
                            }}
                            onBlur={() => {
                              if (!groupRenameArmed.current) return;
                              finishGroupRename(group.id, true);
                            }}
                            className="min-w-0 flex-1 bg-transparent text-zinc-100 outline-none select-text"
                          />
                        ) : (
                          <span id={domId("project-group-name", group.id)} className="min-w-0 flex-1 truncate">
                            {group.name}
                          </span>
                        )}
                        {terminalSummary && <TerminalStatusIcon id={domId("project-group-terminal-summary", group.id)} {...terminalSummary} />}
                        {(() => {
                          const groupHasApproval = memberActivity.some(item => item.hasApproval);
                          const groupHasQuestion = memberActivity.some(item => item.hasQuestion);
                          const groupHasPlan = memberActivity.some(item => item.hasPlan);
                          const groupHasStatus = Boolean(summary?.activity || groupHasApproval || groupHasQuestion || groupHasPlan);
                          const groupHasDirty = group.projectIds.some(id => dirtyProjectIds.has(id));
                          const groupFocusActive = !editing && focusedGroupId === group.id;
                          const groupFilesActive = !editing && filesProjectId === group.id;
                          const groupHasVisibleIcons = groupHasStatus || groupHasDirty || groupFocusActive || groupFilesActive;
                          if (!groupHasVisibleIcons && editing) return null;
                          return (
                            <RowIcons id={domId("project-group-icons", group.id)} visible={groupHasVisibleIcons}>
                              {groupHasStatus && (
                                <span id={domId("project-group-status-slot", group.id)} className="grid size-(--projects-icon-slot) shrink-0 place-items-center">
                                  <StatusMark
                                    id={domId("project-group-status", group.id)}
                                    status={summary?.activity}
                                    count={summary?.count}
                                    hasApproval={groupHasApproval}
                                    hasQuestion={groupHasQuestion}
                                    hasPlan={groupHasPlan}
                                  />
                                </span>
                              )}
                              {groupHasDirty && (
                                <span id={domId("project-group-badge-slot", group.id)} className="grid size-(--projects-icon-slot) shrink-0 place-items-center">
                                  <GitBranch id={domId("project-group-git-dirty", group.id)} size="0.92em" className="shrink-0 text-red-400" aria-label="At least one project has uncommitted Git changes" />
                                </span>
                              )}
                              {editing ? null : (
                                <RowAction
                                  id={domId("project-group-focus", group.id)}
                                  label="Focus this group"
                                  hoverOnly={!groupFocusActive}
                                  className={groupFocusActive ? "relative z-10 bg-sky-500/20 text-sky-300 opacity-100" : "transition-opacity"}
                                  onClick={() => {
                                    setFocusedProjectId(null);
                                    setFocusedGroupId(group.id);
                                  }}
                                >
                                  <Focus id={domId("project-group-focus-icon", group.id)} size="0.92em" />
                                </RowAction>
                              )}
                              {editing ? null : (
                                <button
                                  id={domId("project-group-files", group.id)}
                                  type="button"
                                  aria-pressed={groupFilesActive}
                                  aria-label={groupFilesActive ? "Hide files" : "Show files"}
                                  title={groupFilesActive ? "Hide files" : "Show files"}
                                  onMouseDown={(event) => event.preventDefault()}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    useLayout.getState().toggleProjectsExplorer(group.id);
                                  }}
                                  className={cn(
                                    "flex shrink-0 items-center justify-center rounded transition-opacity",
                                    groupFilesActive
                                      ? "relative z-10 size-(--projects-icon-slot) bg-sky-500/20 text-sky-300 opacity-100"
                                      : cn("text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200", HOVER_ICON_SLOT_CLASS),
                                  )}
                                >
                                  <Files id={domId("project-group-files-icon", group.id)} size="1em" />
                                </button>
                              )}
                            </RowIcons>
                          );
                        })()}
                      </div>
                      {open ? (
                        <div
                          id={domId("project-group-projects", group.id)}
                          role="group"
                        >
                          {members.length === 0 ? (
                            <p id={domId("project-group-empty", group.id)} className="py-1 text-zinc-600" style={projectsNoteStyle(0)}>
                              Drop a project here.
                            </p>
                          ) : (
                            renderProjects(members, 1)
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
                {renderProjects(ungrouped, 0)}
                {projectDrag?.kind === "project" && groupIdOf(groups, projectDrag.id) ? (
                  <div
                    id="projects-root-drop"
                    data-project-root=""
                    className={cn(
                      "mx-2 mt-1 rounded border border-dashed px-2 py-1.5 text-xs",
                      dropTarget === "root" ? "border-amber-400 bg-amber-500/15 text-amber-100" : "border-zinc-700 text-zinc-500",
                    )}
                  >
                    Drop here to move out of the group
                  </div>
                ) : null}
              </>
            );
          })()
        )}
      </div>}
      {!combined && source && <ChatPages id="daemon" source={source} />}
      {explorerHost ? createPortal(focus, explorerHost) : focus}
      {settingsMenu ? (
        <ProjectsTreeSettings
          anchor={settingsMenu}
          view={view}
          singleOpen={singleOpen}
          onClose={() => setSettingsMenu(null)}
          onView={patchView}
          onSingleOpen={toggleSingleOpen}
        />
      ) : null}
      {projectDrag ? (
        <div
          id="project-drag-ghost"
          className="pointer-events-none fixed z-50 flex max-w-56 items-center rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 shadow-lg select-none"
          style={{ left: projectDrag.x + 12, top: projectDrag.y + 12 }}
        >
          <span id="project-drag-ghost-label" className="truncate">{projectDrag.label}</span>
        </div>
      ) : null}
      {(!host || menu?.kind === "hostChat" || menu?.kind === "hostProject") && openedMenu()}
      <ActionConfirmDialog
        id="projects-remove-selected-dialog"
        title={pendingRemoval.length === 1 ? "Stop running agents and remove project?" : "Stop running agents and remove projects?"}
        copy="Running chats will stop and queued messages will be cleared. Your files and folders will stay on disk."
        confirmLabel="Stop and remove"
        confirmTone="destructive"
        open={pendingRemoval.length > 0}
        onClose={() => setPendingRemoval([])}
        onConfirm={() => {
          setPendingRemoval([]);
          setSelection(null);
          void useProjects.getState().remove(pendingRemoval).catch(caught => notice(messageOf(caught)));
        }}
      />
      <ActionConfirmDialog
        id="projects-close-all-dialog"
        title="Close all projects?"
        copy="This will close all projects and delete all project groups. Your files and folders will stay on disk."
        confirmLabel="Close All Projects"
        confirmTone="destructive"
        open={confirmCloseAll}
        onClose={() => setConfirmCloseAll(false)}
        onConfirm={() => {
          setConfirmCloseAll(false);
          void (async () => {
            if (!(await confirmLeaveProject("close all projects"))) return;
            await useProjects.getState().closeAll();
          })().catch((caught) => notice(messageOf(caught)));
        }}
      />
      <ActionConfirmDialog
        id="project-missing-dialog"
        title="Project folder is missing"
        copy={
          missingPrompt
            ? `This computer can't find ${missingPrompt.name} at ${missingPrompt.path}. Locate its folder or remove it from the project list. Removing it won't delete any files.`
            : "Locate this project folder or remove it from the project list."
        }
        confirmLabel="Remove"
        confirmTone="destructive"
        secondaryLabel="Locate folder"
        onSecondary={() => {
          if (missingPrompt) locateMissing(missingPrompt);
        }}
        open={missingPrompt !== null}
        onClose={() => setMissingPrompt(null)}
        onConfirm={() => {
          const project = missingPrompt;
          setMissingPrompt(null);
          if (project) removeProjects([project.id]);
        }}
      />
    </div>
  );
});

const ROW_ICONS_HOVER_CLASS =
  "pointer-events-none absolute right-0 size-0 overflow-hidden opacity-0 group-hover:pointer-events-auto group-hover:static group-hover:size-auto group-hover:overflow-visible group-hover:opacity-100 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:static has-[:focus-visible]:size-auto has-[:focus-visible]:overflow-visible has-[:focus-visible]:opacity-100";

const HOVER_ICON_SLOT_CLASS =
  "pointer-events-none absolute right-0 size-0 overflow-hidden opacity-0 group-hover:pointer-events-auto group-hover:relative group-hover:z-10 group-hover:size-(--projects-icon-slot) group-hover:overflow-visible group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:relative focus-visible:z-10 focus-visible:size-(--projects-icon-slot) focus-visible:overflow-visible focus-visible:opacity-100";

function RowIcons({ id, visible = true, children }: { id: string; visible?: boolean; children: ReactNode }) {
  return (
    <div id={id} className={cn("flex shrink-0 items-center gap-1", !visible && ROW_ICONS_HOVER_CLASS)}>
      {children}
    </div>
  );
}

type StatusMarkProps = {
  id: string;
  status: AgentActivity | null | undefined;
  hasApproval: boolean;
  hasQuestion: boolean;
  hasPlan: boolean;
  count?: number;
  /** Makes the running spinner a stop button. */
  onStop?: () => void;
  stopLabel?: string;
  stopping?: boolean;
};

function StatusMark({ id, status, count, hasApproval, hasQuestion, hasPlan, onStop, stopLabel, stopping }: StatusMarkProps) {
  if (hasApproval && (!onStop || status?.kind !== "running")) return <AgentApprovalIcon id={id} className="size-[0.92em]" />;
  if (hasQuestion && (!onStop || status?.kind !== "running")) return <AgentQuestionIcon id={id} className="size-[0.92em]" />;
  if (hasPlan && (!onStop || status?.kind !== "running")) return <AgentPlanIcon id={id} className="size-[0.92em]" />;
  if (!status) return null;
  const title = count && count > 1 ? `${count} chats · ${status.label}` : status.detail ? `${status.label} · ${status.detail}` : status.label;
  const { Icon, tone } = statusIcon(status.kind);
  if (onStop && status.kind === "running") {
    const label = stopping ? "Stopping…" : `${stopLabel ?? "Stop"} (${hasApproval ? "Waiting for approval" : hasQuestion ? "Waiting for your answer" : title})`;
    return (
      <button
        id={id}
        type="button"
        title={label}
        aria-label={label}
        aria-disabled={stopping}
        onClick={(event) => {
          event.stopPropagation();
          if (!stopping) onStop();
        }}
        onKeyDown={(event) => event.stopPropagation()}
        className={cn("group/stop relative z-10 flex size-(--projects-icon-slot) shrink-0 items-center justify-center rounded", stopping ? "text-zinc-500" : cn(tone, "hover:bg-zinc-800 hover:text-red-300"))}
      >
        {hasApproval && !stopping ? <AgentApprovalIcon id={`${id}-icon`} className="size-[0.92em] group-hover/stop:hidden" /> :
          hasQuestion && !stopping ? <AgentQuestionIcon id={`${id}-icon`} className="size-[0.92em] group-hover/stop:hidden" /> :
            hasPlan && !stopping ? <AgentPlanIcon id={`${id}-icon`} className="size-[0.92em] group-hover/stop:hidden" /> :
              <Loader2 id={`${id}-icon`} size="0.92em" className={cn("animate-spin", !stopping && "group-hover/stop:hidden")} />}
        {stopping ? null : <Square id={`${id}-stop-icon`} size="0.7em" className="hidden fill-current group-hover/stop:block" />}
      </button>
    );
  }
  return (
    <span id={id} role="img" title={title} aria-label={title} className={cn("flex shrink-0 items-center", tone)}>
      <Icon id={`${id}-icon`} size="0.92em" className={cn(status.kind === "running" && "animate-spin")} />
    </span>
  );
}

function statusIcon(kind: AgentActivityKind): { Icon: LucideIcon; tone: string } {
  switch (kind) {
    case "running":
      return { Icon: Loader2, tone: "text-violet-300" };
    case "attention":
      return { Icon: CircleAlert, tone: "text-amber-300" };
    case "failure":
      return { Icon: CircleX, tone: "text-red-300" };
    case "cancelled":
      return { Icon: CircleSlash, tone: "text-zinc-500" };
    case "done":
      return { Icon: CircleCheck, tone: "text-emerald-400" };
    case "idle":
      return { Icon: CircleDashed, tone: "text-zinc-600" };
  }
}

function TerminalStatusIcon({ id, status, label = status }: { id: string; status: TerminalStatus | "Failed"; label?: string }) {
  const running = status === "Running" || status === "Ready";
  const Icon = status === "Complete" ? CircleCheck
    : status === "Starting" ? Loader2
      : status === "Idle" ? CircleDashed
        : status === "Saved" ? Save
          : status === "Exited" ? CircleSlash
            : CircleX;
  return (
    <span
      id={id}
      role="img"
      title={label}
      aria-label={label}
      className={cn(
        "flex size-(--projects-icon-slot) shrink-0 items-center justify-center",
        running || status === "Complete" ? "text-emerald-400" : status.startsWith("Failed") ? "text-red-400" : "text-zinc-400",
      )}
    >
      {running ? (
        <svg id={`${id}-icon`} aria-hidden="true" width="1.23em" height="1.23em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <circle id={`${id}-head`} cx="16" cy="4" r="2.5" fill="currentColor" stroke="none" />
          <path id={`${id}-body`} d="M5 10 8 6.5 13.5 8 17 12h4M13.5 8l-4 6 6 2.5L14 22M10 14l-3 4H2" />
        </svg>
      ) : (
        <Icon id={`${id}-icon`} size="1.08em" aria-hidden="true" className={cn(status === "Starting" && "animate-spin")} />
      )}
    </span>
  );
}

function TerminalActions({ id, saved, onRestart, onKill }: {
  id: string;
  saved?: boolean;
  onRestart: () => void;
  onKill: () => void;
}) {
  return (
    <>
      <RowAction id={domId("project-terminal-restart", id)} label={saved ? "Open saved terminal" : "Restart terminal"} onClick={onRestart}>
        <RotateCcw id={domId("project-terminal-restart-icon", id)} size="0.92em" />
      </RowAction>
      <RowAction id={domId("project-terminal-kill", id)} label={saved ? "Close saved terminal" : "Kill terminal"} danger onClick={onKill}>
        <X id={domId("project-terminal-kill-icon", id)} size="0.92em" />
      </RowAction>
    </>
  );
}

function RowAction({ id, label, danger, hoverOnly, className, onClick, children }: { id: string; label: string; danger?: boolean; hoverOnly?: boolean; className?: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      id={id}
      type="button"
      title={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className={cn(
        "flex shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800",
        hoverOnly ? HOVER_ICON_SLOT_CLASS : "size-(--projects-icon-slot)",
        danger ? "hover:text-red-300" : "hover:text-zinc-200",
        className,
      )}
    >
      {children}
    </button>
  );
}

function ChatPages({ id, source, name }: { id: string; source: HostProjects; name?: string }) {
  const { catalog, offset, page } = source;
  if (!catalog || catalog.count <= 100) return null;
  return <div id={id + "-pages"} className="flex flex-wrap items-center justify-between gap-1 px-2 text-xs text-zinc-400">
    {name && <span id={id + "-caption"} className="truncate" title={name}>{name}</span>}
    <button id={id + "-previous"} type="button" disabled={!offset} className="p-1 hover:text-zinc-100 disabled:opacity-40" onClick={() => page(offset - 100)}>Previous chats</button>
    <button id={id + "-next"} type="button" disabled={offset + 100 >= catalog.count} className="p-1 hover:text-zinc-100 disabled:opacity-40" onClick={() => page(offset + 100)}>Next chats</button>
  </div>;
}

function projectsRowStyle(depth: number, wrap = false): CSSProperties {
  const height = "var(--projects-row-height)";
  return {
    ...(wrap ? { minHeight: height } : { height }),
    paddingLeft: `calc(var(--projects-padding) + ${depth} * var(--projects-indent))`,
    paddingRight: "var(--projects-padding)",
    fontSize: "var(--projects-text-size)",
  };
}

function projectsNoteStyle(depth: number): CSSProperties {
  return {
    paddingLeft: `calc(var(--projects-padding) + ${depth} * var(--projects-indent) + var(--projects-label-offset))`,
    paddingRight: "var(--projects-padding)",
    fontSize: "var(--projects-text-size)",
  };
}

function Chevron({ id, open, onClick }: { id: string; open: boolean; onClick: (event: MouseEvent) => void }) {
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <button id={id} type="button" aria-label={open ? "Collapse" : "Expand"} onClick={onClick} className="flex size-(--projects-icon-slot) shrink-0 items-center justify-center text-zinc-500 hover:text-zinc-200">
      <Icon id={`${id}-icon`} size="1em" />
    </button>
  );
}
