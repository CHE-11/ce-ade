import { createPortal } from "react-dom";
import { loadSavedChats, useSavedChats, withSavedChats } from "../../Agent/SavedTranscripts";
import { attentionStatus } from "../../../../../companion/src/lib/catalog";
import { sessionSummary } from "../../../lib/agent/session-summary";
import { SavedChatRow, useSyncedChat } from "../../Agent/SavedChatRow";
import { useTaskApprovalChats } from "../../../lib/agent/use-task-approval-chats";
import { AgentTaskApprovalIcon } from "../../Agent/AgentTaskApprovalIcon";
import { useQuestionChats } from "../../../lib/agent/use-question-chats";
import { AgentQuestionIcon } from "../../Agent/AgentQuestionIcon";
import { AgentPlanIcon } from "../../Agent/AgentPlanIcon";
import { usePlanChats } from "../../../lib/agent/use-plan-chats";
import { reconcile } from "../../../lib/runtime/background-jobs";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openFolder } from "@tauri-apps/plugin-dialog";
import {
  Archive,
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
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent as ReactDragEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { AgentProcessStatus, AgentSession } from "../../../../../types/agents";
import type { LinkedWorktreeNames, Project, ProjectGroup, RepoStatus } from "../../../../../types/git";
import { activityKey, chatStatus, pollSessionStatuses, projectChatStatuses, rollupActivity, type AgentActivity, type AgentActivityKind } from "../../../lib/agent-activity";
import { chatLabel } from "../../../lib/agent-summary";
import { formatDuration } from "../../../lib/chat-stats";
import { lastRunDuration } from "../../../lib/stores/chat-stats";
import { builtinAgentLabel, selectableAgents } from "../../../lib/agent-models";
import { permissionForSession } from "../../../lib/agent-permissions";
import { agentSessions, agentSessionPresence, type SessionPresence } from "../../../lib/agent-client";
import { cn } from "../../../lib/cn";
import { closeProjectTabs, confirmLeaveProject, diffDocumentPath, usePrompts } from "../../../lib/editor-actions";
import { linkedWorktreeNames, openInTerminal, repoStatuses, revealInExplorer } from "../../../lib/git-client";
import { addProjectFolders, openSavedProject, openSavedProjectChat, openSavedProjectTab } from "../../../lib/open-project";
import { fileName, filePath, joinPath, projectKey, projectOwner, sameProject } from "../../../lib/paths";
import { savedChatOptions, sessionKey, useAgents } from "../../../lib/stores/agents";
import { failedChatStart, isDraftChat, isUnusedChat, withDraftChats, type ProjectChat } from "../../../lib/project-chat-drafts";
import { discardAbandonedChats, isAbandoned, isDraft } from "../../../lib/unused-chats";
import { activeTabOf, closeAgentEditorTabs, listedAgentTabs, listedTabs, tabTitle, useEditor, type Tab } from "../../../lib/stores/editor";
import { useLayout } from "../../../lib/stores/layout";
import { useTasks } from "../../../lib/stores/tasks";
import { summarizeTerminals, terminalLabel, terminalStatus, useTerminals, type TerminalStatus, type TerminalTab } from "../../../lib/stores/terminals";
import { ALL_PROJECTS_ID, groupIdOf, useProjects } from "../../../lib/stores/projects";
import { useSettings } from "../../../lib/stores/settings";
import { domId, messageOf, pickedFolderPath } from "../../../lib/tree";
import { foldersPresent } from "../../../lib/workbench-client";
import { readState, writeState } from "../../../lib/workspace-state";
import { showToast } from "@/lib/stores/toasts";
import { AgentBrandIcon, hasAgentBrand } from "../../Agent/AgentBrandIcon";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator, contextMenuPanelClass } from "../../ContextMenu";
import { ActionConfirmDialog } from "../../Dialogs/ActionConfirmDialog";
import { useNewProjectDialog } from "../../Dialogs/NewProjectDialog";
import { closeAgentFile, openFiles } from "@/lib/standalone";
import { RecentFiles } from "../../RecentFiles";
import { FileIcon } from "../../Editor/FileIcon";
import { ProjectsTreeSettings } from "./ProjectsTreeSettings";
import { FocusPanelView } from "./FocusPanelView";
import { chatProjects, includeProjects, scopeKey, useProjectScopeRevision } from "../../../lib/chat-projects";
import { selectProjects } from "../../../lib/project-selection";
import { focusChatStatus, focusTerminalStatus, type FocusItem } from "../../../lib/projects-focus";
import { PanelRows, usePanelScroll } from "../../PanelRows";
import { beginComposerDrag } from "../../../lib/composer-drag";
import { AGENT_DRAFT_PRESENCE_EVENT, AGENT_FLUSH_DRAFT_EVENT, PROJECT_DROP_EVENT, projectFolders, projectTabDrop, type ProjectDrop } from "../../../lib/agent-context";
import { openNewAgentChat } from "../../../lib/reuse-editor-tab";
import { inputBusy } from "../../../lib/input-gate";
import { writeProjectsTreeView as patchView } from "./projects-tree-view";
import { useProjectsTreeView } from "./useProjectsTreeView";
import { orderProjectChats } from "./project-chat-order";
import { writeProjectsTabView } from "./projects-tab-view";
import { useProjectsTabView } from "./useProjectsTabView";
import { ProjectsTabToolbar } from "./ProjectsTabToolbar";
import { ProjectsDashboardPanelView } from "./ProjectsDashboardPanelView";
import { ProjectsBoardPanelView } from "./ProjectsBoardPanelView";
import { cardWaiting, type ProjectsTabCard } from "./projects-board";

type DragKind = "project" | "group" | "chat" | "tab" | "all";


type Props = {
  visible?: boolean;
  explorerHost?: HTMLElement | null;
  focusOnly?: boolean;
  editor?: boolean;
  instance?: string;
  onAddProject: () => void;
};

function sameGitStatuses(left: Record<string, RepoStatus>, right: Record<string, RepoStatus>) {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of rightKeys) {
    const a = left[key];
    const b = right[key];
    if (!a || !b) return false;
    if (
      a.path !== b.path ||
      a.branch !== b.branch ||
      a.ahead !== b.ahead ||
      a.behind !== b.behind ||
      a.dirty !== b.dirty ||
      a.staged !== b.staged ||
      a.unstaged !== b.unstaged ||
      a.untracked !== b.untracked ||
      a.detached !== b.detached ||
      a.upstream !== b.upstream ||
      a.error !== b.error
    ) {
      return false;
    }
  }
  return true;
}

function sameProcessUpdates(current: Record<string, AgentProcessStatus>, updates: Record<string, AgentProcessStatus>) {
  for (const [key, next] of Object.entries(updates)) {
    const prev = current[key];
    if (
      !prev ||
      prev.state !== next.state ||
      prev.summary !== next.summary ||
      prev.exitCode !== next.exitCode ||
      prev.signal !== next.signal ||
      prev.uptime !== next.uptime
    ) {
      return false;
    }
  }
  return true;
}

type AgentChats = { closedRecords?: string[]; name: string; sessions: AgentSession[]; error: string | null };
const EMPTY_AGENTS: AgentChats[] = [];

type ChatCache = {
  saved?: Awaited<ReturnType<typeof loadSavedChats>>;
  agents: AgentChats[];
  loading: boolean;
  error: string | null;
};

const TREE_KEY = "projects-tree";
const HIDDEN_CHATS = "projects-tree-hidden-chats";
type HiddenChats = Record<string, string[]>;

const chatRowBackground = "odd:bg-zinc-800/15 even:bg-zinc-800/40 odd:hover:bg-zinc-800/75 even:hover:bg-zinc-800/75";
const plainChatRowBackground = "hover:bg-zinc-800/60";

function ChatRunTime({ id, project, agent, name }: { id: string; project: string; agent: string; name: string }) {
  const key = sessionKey(agent, name);
  const startedAt = useAgents(state => state.projectSessions(project)?.[key]?.running?.startedAt);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (startedAt == null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  const ms = startedAt == null ? lastRunDuration(project, key) : now - startedAt;
  if (ms == null) return null;
  const time = formatDuration(ms);
  const label = startedAt == null ? `Last run took ${time}` : `Running for ${time}`;
  return (
    <span id={id} title={label} aria-label={label} className="shrink-0 text-[11px] font-normal whitespace-nowrap text-zinc-400 tabular-nums">
      {time}
    </span>
  );
}

function closingKey(projectPath: string, agent: string, name: string) {
  return `${projectKey(projectPath)}\0${agent}\0${name}`;
}

function chatName(session: AgentSession) {
  return session.title?.trim() || session.requestSummary?.trim() || session.name || "Chat";
}

type MenuPoint = { x: number; y: number };

type TreeMenu =
  | (MenuPoint & { kind: "project"; project: Project; ids?: string[] })
  | (MenuPoint & { kind: "files"; project: Project })
  | (MenuPoint & { kind: "tabs"; project: Project })
  | (MenuPoint & { kind: "terminals"; project: Project })
  | (MenuPoint & { kind: "tab"; project: Project; tab: Tab })
  | (MenuPoint & { kind: "agent"; project: Project; agent: string })
  | (MenuPoint & { kind: "chat"; project: Project; agent: string; session: ProjectChat })
  | (MenuPoint & { kind: "group"; group: ProjectGroup })
  | (MenuPoint & { kind: "panel" });

function filled(value: string | null | undefined) {
  if (!value || !value.trim()) return null;
  return value;
}

function projectMatchesQuery(project: Project, needle: string) {
  if (!needle) return true;
  const name = (project.name || fileName(project.path)).toLowerCase();
  return name.includes(needle);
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

/** A chat is finished when it is not running and does not need attention. */
function chatIsFinished(status: AgentActivity | null) {
  return !attentionStatus(status?.kind);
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

function HeaderButton({
  id,
  label,
  pressed,
  expanded,
  controls,
  onClick,
  children,
}: {
  id: string;
  label: string;
  pressed?: boolean;
  expanded?: boolean;
  controls?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      id={id}
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={onClick}
      className={cn("flex size-6 items-center justify-center rounded", pressed ? "bg-sky-500/20 text-sky-300" : "text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200")}
    >
      {children}
    </button>
  );
}

function pointInTree(node: HTMLElement | null, position: { x: number; y: number }) {
  if (!node || node.getClientRects().length === 0) return false;
  const rect = node.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  const x = position.x / scale;
  const y = position.y / scale;
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

function groupAtPoint(position: { x: number; y: number }) {
  const scale = window.devicePixelRatio || 1;
  const node = document.elementFromPoint(position.x / scale, position.y / scale);
  if (!(node instanceof Element)) return null;
  return node.closest("[data-group-id]")?.getAttribute("data-group-id") ?? null;
}

function groupFromTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) return null;
  return target.closest("[data-group-id]")?.getAttribute("data-group-id") ?? null;
}

export const ProjectsPanel = memo(function ProjectsPanel({ visible = true, explorerHost, focusOnly = false, editor = false, instance, onAddProject }: Props) {
  useProjectScopeRevision();
  const view = useProjectsTreeView();
  const tabState = useProjectsTabView();
  const projectsTabLayout = editor ? tabState.view : "tree";
  const tabId = instance ? `${instance}-projects-tab` : "projects-tab";
  const currentChat = useEditor(state => {
    const tab = activeTabOf(state);
    return tab?.kind === "agent" ? tab : null;
  });
  const focusVisible = view.showFocus && (visible || Boolean(explorerHost));
  const treeVisible = visible && !focusOnly;
  const activityVisible = treeVisible || (focusVisible && view.focusEnabled);
  const visibleRef = useRef(activityVisible);
  visibleRef.current = activityVisible;
  const projects = useProjects((state) => state.projects);
  const groups = useProjects((state) => state.groups);
  const activeId = useProjects((state) => state.activeId);
  const filesProjectId = useLayout((state) => state.projectsExplorerProjectId);
  const runtime = useAgents((state) => state.runtime);
  const liveAgent = useAgents((state) => state.active.agent);
  const liveActive = useAgents((state) => state.active);
  const liveSessions = useAgents((state) => state.sessions);
  const liveProject = useAgents((state) => state.project);
  const pendingPermissions = useAgents((state) => state.pendingPermissions);
  const questions = useQuestionChats();
  const waitingPlans = usePlanChats();
  const approvals = useTaskApprovalChats();
  const projectHasApproval = (path: string) => approvals.some(key => key.startsWith(`${projectOwner(path)}\0`));
  const projectHasQuestion = (path: string) => questions.some(key => key.startsWith(`${projectOwner(path)}\0`));
  const activity = useAgents((state) => state.activity);
  const sessionStates = useAgents((state) => state.states);
  const liveRunningKey = useAgents(state => sessionSummary(state.states).runningNames);
  const liveRunning = useMemo(() => new Set(liveRunningKey ? liveRunningKey.split("\n") : []), [liveRunningKey]);
  const [processStatus, setProcessStatus] = useState<Record<string, AgentProcessStatus>>({});
  const customAgents = useSettings((state) => state.agents.customAgents);
  const enabledAgents = useSettings((state) => state.agents.enabledAgents);
  const agentOrder = useSettings((state) => state.agents.agentOrder);
  const singleOpen = useSettings((state) => state.singleProjectOpen);
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => readState<Record<string, boolean>>(TREE_KEY, {}));
  const [collapsedAgents, setCollapsedAgents] = useState<Record<string, boolean>>({});
  const [focusedGroupId, setFocusedGroupId] = useState<string | null>(null);
  const [focusedProjectId, setFocusedProjectId] = useState<string | null>(null);
  const [settingsMenu, setSettingsMenu] = useState<{ y: number; right: number } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [projectQuery, setProjectQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [chats, setChats] = useState<Record<string, ChatCache>>({});
  const [worktrees, setWorktrees] = useState<LinkedWorktreeNames>({});
  const chatDirectories = useMemo(() => {
    if (!treeVisible) return "";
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
    void linkedWorktreeNames(chatDirectories.split("\0")).then(names => {
      if (!cancelled) setWorktrees(names);
    }).catch(() => {
      if (!cancelled) setWorktrees({});
    });
    return () => { cancelled = true; };
  }, [chatDirectories]);
  const [menu, setMenu] = useState<TreeMenu | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [renaming, setRenaming] = useState<{ key: string; value: string } | null>(null);
  const [renamingGroup, setRenamingGroup] = useState<{ id: string; value: string } | null>(null);
  const [moveMenu, setMoveMenu] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [projectDrag, setProjectDrag] = useState<{ kind: DragKind; id: string; label: string; x: number; y: number } | null>(null);
  const [stopping, setStopping] = useState<Record<string, boolean>>({});
  /** projectKey -> the folder exists on this computer. Unchecked keys stay out of the map. */
  const [onDisk, setOnDisk] = useState<Record<string, boolean>>({});
  const [gitStatuses, setGitStatuses] = useState<Record<string, RepoStatus>>({});
  const [missingPrompt, setMissingPrompt] = useState<Project | null>(null);
  const [confirmCloseAll, setConfirmCloseAll] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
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
  const editorProject = useEditor((state) => state.project);
  const dirtyPaths = useEditor((state) =>
    Object.values(state.docs)
      .filter((doc) => doc.dirty)
      .map((doc) => doc.path)
      .join("\0"),
  );
  const focusActive = focusVisible && view.focusEnabled && !view.focusCollapsed;
  const panelTerminals = useTerminals((state) => focusActive || (treeVisible && !view.hideTerminals) ? state.terminals : null);
  const tabStamp = useEditor((state) => state.groups.map((group) => group.tabs.map((id) => {
    const tab = state.tabs[id];
    return tab?.kind === "terminal" ? `${id}:${tab.key}:${tab.shell}:${terminalStatus(tab)}` : id;
  }).join("\0")).join("|"));
  const savedRevision = useEditor((state) => state.savedRevision);
  const focusedKey = useEditor((state) => {
    if (!treeVisible) return "";
    const tab = activeTabOf(state);
    if (!state.project || !tab) return "";
    const root = projectKey(state.project);
    if (tab.kind === "agent") return `agent\0${root}\0${tab.agent}\0${tab.session}`;
    return `tab\0${root}\0${tab.id}`;
  });
  const acceptedDrop = useRef(0);
  const loads = useRef<Record<string, number>>({});
  /** Chats whose close is still running. A reload must not bring them back. */
  const closing = useRef(new Set<string>());
  const pendingOpens = useRef(new Map<string, AbortController>());
  useEffect(() => () => {
    for (const request of pendingOpens.current.values()) request.abort();
    pendingOpens.current.clear();
  }, []);
  const compareProjects = useCallback((left: Project, right: Project) => {
    if (view.recentFirst && left.lastOpenedAt !== right.lastOpenedAt) return right.lastOpenedAt - left.lastOpenedAt;
    return (left.name || fileName(left.path)).localeCompare(right.name || fileName(right.path), undefined, { sensitivity: "base" });
  }, [view.recentFirst]);
  const ordered = useMemo(() => [...projects].sort(compareProjects), [projects, compareProjects]);
  const projectPathStamp = projects.map((project) => `${project.localPath}:${project.path}`).join("\0");
  const activeProjectRef = useRef(activeId);
  activeProjectRef.current = activeId;
  useEffect(() => {
    if (!treeVisible) return;
    let cancelled = false;
    const local = projects.filter((project) => project.localPath);
    let cursor = 0;
    let refreshing = false;
    const refresh = (initial = false) => {
      if (refreshing) return;
      // Populate the edited-projects filter once, then rotate through inactive repos.
      const paths = new Set<string>();
      if (initial) {
        for (const project of local) paths.add(project.path);
      } else {
        const active = local.find(project => project.id === activeProjectRef.current);
        if (active) paths.add(active.path);
        for (let i = 0; i < local.length && paths.size < 3; i++) {
          paths.add(local[cursor].path);
          cursor = (cursor + 1) % local.length;
        }
      }
      if (!paths.size) {
        if (initial) setGitStatuses({});
        return;
      }
      refreshing = true;
      return repoStatuses([...paths]).then((statuses) => {
        if (cancelled) return;
        const updates = Object.fromEntries(statuses.map((status) => [projectKey(status.path), status]));
        setGitStatuses((current) => {
          const next = initial ? updates : { ...current, ...updates };
          return sameGitStatuses(current, next) ? current : next;
        });
      }).catch(() => undefined).finally(() => { refreshing = false; });
    };
    void refresh(true);
    const stopPolling = reconcile(() => {
      if (document.hidden || inputBusy()) return;
      return refresh();
    }, 30_000);
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [treeVisible, projectPathStamp]);
  const agentNames = useMemo(() => {
    const known: string[] = [];
    const seen = new Set<string>();
    const add = (name: string) => {
      const trimmed = name.trim();
      const key = trimmed.toLowerCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      known.push(trimmed);
    };
    for (const name of runtime?.builtinAgents ?? []) add(name);
    for (const agent of customAgents) add(agent.name);
    return selectableAgents(known, enabledAgents, agentOrder);
  }, [runtime, customAgents, enabledAgents, agentOrder]);
  const liveKey = liveProject && ordered.some((project) => project.id === activeId && projectKey(liveProject) === projectKey(project.path)) ? `${liveAgent}:${liveSessions.map((item) => `${item.name}:${item.title ?? ""}:${item.requestSummary ?? ""}`).join("|")}` : "";
  const summaryStamp = useAgents((state) => state.summaryStamp);
  const [, setDraftRevision] = useState(0);
  useEffect(() => {
    if (!treeVisible) return;
    const refresh = () => setDraftRevision(value => value + 1);
    window.addEventListener(AGENT_DRAFT_PRESENCE_EVENT, refresh);
    return () => window.removeEventListener(AGENT_DRAFT_PRESENCE_EVENT, refresh);
  }, [treeVisible]);
  const tabLayout = useEditor(state => view.chatSort === "tab" && treeVisible ? state.tree : null);
  const agentTabsByProject = useMemo(() => {
    const byProject = new Map<string, ReturnType<typeof listedAgentTabs>>();
    if (!treeVisible) return byProject;
    for (const project of ordered) {
      const tabs = listedAgentTabs(project.path, tabLayout !== null);
      if (tabs.length) byProject.set(project.id, tabs);
    }
    return byProject;
  }, [treeVisible, ordered, tabStamp, tabLayout, savedRevision, editorProject]);
  const lastTabsByProjectRef = useRef(new Map<string, ReturnType<typeof listedTabs>>());
  const tabsByProject = useMemo(() => {
    if (!activityVisible) return lastTabsByProjectRef.current;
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
      writeState(TREE_KEY, next);
      return next;
    });
  };

  useEffect(() => {
    if (focusOnly) return;
    const selected = ordered.find((project) => project.id === activeId);
    if (!selected) return;
    const key = projectKey(selected.path);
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
        writeState(TREE_KEY, next);
        return next;
      }
      const onlyThis = Object.keys(current).filter((item) => !item.startsWith("group:")).every((item) => item === key);
      if (current[key] && (!singleOpen || onlyThis)) return current;
      const next = singleOpen ? keepGroups({ [key]: true }) : { ...current, [key]: true };
      writeState(TREE_KEY, next);
      return next;
    });
  }, [activeId, ordered, singleOpen, focusOnly]);

  const activeGroupId = groups.find((group) => activeId !== null && group.projectIds.includes(activeId))?.id ?? null;
  useEffect(() => {
    if (focusOnly) return;
    if (!activeGroupId) return;
    const key = `group:${activeGroupId}`;
    setExpanded((current) => {
      if (current[key] !== false) return current;
      const next = { ...current };
      delete next[key];
      writeState(TREE_KEY, next);
      return next;
    });
  }, [activeGroupId, focusOnly]);

  useEffect(() => {
    setMoveMenu(false);
  }, [menu]);

  const plans = useMemo(() => {
    const listed = new Set<string>();
    if (!waitingPlans.length) return listed;
    for (const project of ordered) {
      for (const agent of chats[projectKey(project.path)]?.agents ?? []) {
        for (const session of agent.sessions) {
          const key = activityKey(project.path, agent.name, session.name);
          if (waitingPlans.includes(key) && chatStatus(activity[key], processStatus[key], false)?.kind !== "running") listed.add(key);
        }
      }
    }
    return listed;
  }, [waitingPlans, ordered, chats, activity, processStatus]);
  const projectHasPlan = (path: string) => [...plans].some(key => key.startsWith(`${projectOwner(path)}\0`));

  const attentionIds = useMemo(() => {
    if (!view.needsAttentionOnly) return null;
    const ids = new Set<string>();
    for (const project of ordered) {
      const key = projectKey(project.path);
      const sessions = (chats[key]?.agents ?? []).flatMap(agent =>
        agent.sessions.map(session => ({ agent: agent.name, session: session.name })),
      );
      const statuses = projectChatStatuses(project.path, sessions, activity, processStatus, liveProject, liveRunning);
      if (approvals.some(approval => approval.startsWith(`${key}\0`)) || questions.some(question => question.startsWith(`${key}\0`)) ||
        sessions.some(chat => plans.has(activityKey(project.path, chat.agent, chat.session))) ||
        statuses.some(status => !chatIsFinished(status))) {
        ids.add(project.id);
      }
    }
    return ids;
  }, [view.needsAttentionOnly, ordered, chats, activity, processStatus, liveProject, liveRunning, questions, approvals, plans]);
  const dirtyProjectIds = useMemo(
    () => new Set(projects.filter(project => gitStatuses[projectKey(project.path)]?.dirty).map(project => project.id)),
    [projects, gitStatuses],
  );
  const visibleProjects = useMemo(
    () => attentionIds ? ordered.filter(project => attentionIds.has(project.id)) : view.editedProjectsOnly
      ? ordered.filter(project => dirtyProjectIds.has(project.id))
      : ordered,
    [ordered, dirtyProjectIds, view.editedProjectsOnly, attentionIds],
  );
  const projectNeedle = searchOpen ? projectQuery.trim().toLowerCase() : "";
  const visibleById = useMemo(() => new Map(visibleProjects.map(project => [project.id, project])), [visibleProjects]);

  useEffect(() => {
    if (!searchOpen) return;
    searchInputRef.current?.focus();
  }, [searchOpen]);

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

  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const processRef = useRef(processStatus);
  processRef.current = processStatus;
  const hasWork = useCallback((path: string, agent: string, name: string) => {
    const store = useAgents.getState();
    const key = activityKey(path, agent, name);
    return store.hasChatWork(path, agent, name) || store.activity[key]?.activity.kind === "running" || processRef.current[key]?.state === "running";
  }, []);

  const loadProject = useCallback((project: Project) => {
    const key = projectKey(project.path);
    const ticket = (loads.current[key] ?? 0) + 1;
    loads.current[key] = ticket;
    if (project.id !== ALL_PROJECTS_ID && onDisk[key] !== true) {
      return;
    }
    setChats((current) => ({
      ...current,
      [key]: { saved: current[key]?.saved, agents: current[key]?.agents ?? [], loading: (current[key]?.agents.length ?? 0) === 0, error: null },
    }));
    void (async () => {
      if (agentNames.length === 0) {
        if (loads.current[key] === ticket) {
          setChats((current) => ({ ...current, [key]: { agents: [], loading: false, error: runtime?.message ?? null } }));
        }
        return;
      }
      const cached = chatsRef.current[key]?.agents ?? [];
      const tabs = listedAgentTabs(project.path);
      const results = await Promise.all(agentNames.map(async (name) => {
        const previous = cached.find((agent) => agent.name === name)?.sessions ?? [];
        const candidates = new Set(previous.map((row) => row.name));
        for (const tab of tabs) if (tab.agent === name) candidates.add(tab.session);
        const busy = (session: string) => closing.current.has(closingKey(project.path, name, session)) || hasWork(project.path, name, session);
        // Protect provisioning that finishes while the list or verification is in flight.
        for (const session of candidates) if (busy(session)) candidates.delete(session);
        let presence: Record<string, SessionPresence> = {};
        try {
          const records = await agentSessions(project.path, name, true);
          const sessions = records.filter(row => !row.closed);
          const closedRecords = records.filter(row => row.closed).map(row => row.recordId);
          const found = new Set(sessions.map((row) => row.name));
          const omitted = [...candidates].filter((session) => !found.has(session) && !busy(session));
          if (omitted.length && loads.current[key] === ticket) {
            presence = await agentSessionPresence(project.path, name, omitted);
          }
          const retained = previous.filter((row) => !found.has(row.name));
          return { name, closedRecords, sessions: [...sessions, ...retained], presence, busy, error: null };
        } catch (caught) {
          return { name, closedRecords: cached.find(agent => agent.name === name)?.closedRecords, sessions: previous, presence, busy, error: messageOf(caught) };
        }
      }));
      if (loads.current[key] !== ticket) return;
      const agents = results.map(({ name, sessions, error, presence, busy, closedRecords }) => {
        const removed = new Set(Object.keys(presence).filter((session) =>
          (presence[session] === "missing" || presence[session] === "closed") && !busy(session),
        ));
        // Keep unsent drafts and startup errors visible even before a local record exists.
        const states = useAgents.getState().projectSessions(project.path);
        const obsolete = [...removed].filter(session =>
          presence[session] === "closed" ||
          (!failedChatStart(states?.[sessionKey(name, session)]) && !isDraft(project.path, name, session)));
        if (obsolete.length) closeAgentEditorTabs(project.path, name, obsolete);
        return {
          name, error,
          closedRecords: [...(closedRecords ?? []), ...sessions.filter(row => closing.current.has(closingKey(project.path, name, row.name))).map(row => row.recordId)],
          sessions: sessions.filter((row) => !removed.has(row.name) && !closing.current.has(closingKey(project.path, name, row.name))),
        };
      });
      if (agents.some(agent => agent.sessions.length)) useAgents.getState().preloadPlans(project.path);
      setChats((current) => ({ ...current, [key]: { agents, saved: current[key]?.saved, loading: false, error: null } }));
      // Deleting any updates `summaryStamp`, which loads this project again.
      void discardAbandonedChats(project.path, agents);
      if (project.id === ALL_PROJECTS_ID) return;
      try {
        const saved = await loadSavedChats(project.path, agents, true);
        if (loads.current[key] !== ticket) return;
        setChats(current => ({ ...current, [key]: { ...current[key], saved } }));
      } catch (reason) {
        if (loads.current[key] !== ticket) return;
        setChats(current => ({ ...current, [key]: { ...current[key], error: messageOf(reason) } }));
      }
    })();
  }, [agentNames, onDisk, runtime?.message, hasWork]);

  useEffect(() => {
    const paths = projects.filter((project) => project.localPath).map((project) => project.path);
    if (paths.length === 0) {
      setOnDisk({});
      return;
    }
    let cancel = false;
    const check = () => {
      void foldersPresent(paths)
        .then((flags) => {
          if (cancel) return;
          const next: Record<string, boolean> = {};
          paths.forEach((path, index) => {
            next[projectKey(path)] = Boolean(flags[index]);
          });
          setOnDisk((current) => {
            const keys = Object.keys(next);
            if (keys.length === Object.keys(current).length && keys.every((item) => current[item] === next[item])) return current;
            return next;
          });
        })
        .catch(() => {
          if (cancel) return;
          setOnDisk((current) => {
            const next = { ...current };
            let changed = false;
            for (const path of paths) {
              const item = projectKey(path);
              if (next[item] === undefined) {
                next[item] = true;
                changed = true;
              }
            }
            return changed ? next : current;
          });
        });
    };
    check();
    window.addEventListener("focus", check);
    return () => {
      cancel = true;
      window.removeEventListener("focus", check);
    };
  }, [projects]);

  const staleChatsRef = useRef<Set<string> | "all" | null>(null);
  const queueStaleChat = (id: string) => {
    if (staleChatsRef.current === "all") return;
    if (!staleChatsRef.current) staleChatsRef.current = new Set();
    staleChatsRef.current.add(id);
  };

  // Opening or reordering a project changes lastOpenedAt, not its chat list.
  const chatPaths = JSON.stringify(ordered.map(({ id, path }) => [id, path]).sort());
  useEffect(() => {
    if (!visibleRef.current) {
      staleChatsRef.current = "all";
      return;
    }
    staleChatsRef.current = null;
    for (const project of ordered) loadProject(project);
  }, [chatPaths, loadProject]);

  useEffect(() => {
    if (!liveKey) return;
    const selected = ordered.find((project) => project.id === activeId);
    if (!selected) return;
    if (!visibleRef.current) {
      queueStaleChat(selected.id);
      return;
    }
    loadProject(selected);
  }, [activeId, chatPaths, liveKey, loadProject]);

  useEffect(() => {
    if (!summaryStamp) return;
    const path = summaryStamp.split("\0")[0] ?? "";
    const project = ordered.find((item) => projectKey(item.path) === path);
    if (!project) return;
    if (!visibleRef.current) {
      queueStaleChat(project.id);
      return;
    }
    loadProject(project);
  }, [summaryStamp, chatPaths, loadProject]);

  useEffect(() => {
    if (!activityVisible || !staleChatsRef.current) return;
    const pending = staleChatsRef.current;
    staleChatsRef.current = null;
    if (pending === "all") {
      for (const project of ordered) loadProject(project);
      return;
    }
    for (const project of ordered) {
      if (pending.has(project.id)) loadProject(project);
    }
  }, [activityVisible, ordered, loadProject]);

  const lastExpanded = useRef(expanded);
  useEffect(() => {
    const previous = lastExpanded.current;
    lastExpanded.current = expanded;
    if (!activityVisible) return;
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

  const hasChats = Object.values(chats).some(chat => chat.agents.some(agent => agent.sessions.length > 0));
  const orderedRef = useRef(ordered);
  orderedRef.current = ordered;

  useEffect(() => {
    if (!activityVisible || !runtime?.ready || !hasChats) return;
    let cancel = false;
    let busy = false;
    let cursor = 0;
    const poll = async () => {
      if (busy || cancel || document.hidden || inputBusy()) return;
      const targets: { project: string; agent: string; session: string }[] = [];
      for (const project of orderedRef.current) {
        for (const agent of chatsRef.current[projectKey(project.path)]?.agents ?? []) {
          for (const session of agent.sessions) {
            const key = activityKey(project.path, agent.name, session.name);
            if (useAgents.getState().activity[key]?.activity.kind === "running") continue;
            targets.push({ project: project.path, agent: agent.name, session: session.name });
          }
        }
      }
      if (targets.length === 0) return;
      busy = true;
      try {
        // Each probe starts the agent. Live turns already report through the event stream.
        const target = targets[cursor % targets.length];
        cursor = (cursor + 1) % targets.length;
        const updates = await pollSessionStatuses([target], () => cancel);
        if (!cancel && Object.keys(updates).length > 0) {
          setProcessStatus((current) => (sameProcessUpdates(current, updates) ? current : { ...current, ...updates }));
        }
      } finally {
        busy = false;
      }
    };
    const initial = window.setTimeout(() => void poll(), 1000);
    const stopPolling = reconcile(() => {
      if (document.hidden || inputBusy()) return;
      return poll();
    }, 30_000);
    return () => {
      cancel = true;
      window.clearTimeout(initial);
      stopPolling();
    };
  }, [activityVisible, runtime?.ready, hasChats]);

  const statusFor = (projectPath: string, agent: string, session: string) => {
    const live = Boolean(liveProject && sameProject(liveProject, projectPath) && liveRunning.has(`${agent}\0${session}`));
    return chatStatus(activity[activityKey(projectPath, agent, session)], processStatus[activityKey(projectPath, agent, session)], live);
  };

  const conversation = useSyncedChat("project-conversation");
  const [hiddenChats, setHiddenChats] = useState(() => readState<HiddenChats>(HIDDEN_CHATS, {}));
  function changeHidden(projectId: string, update: (ids: string[]) => string[]) {
    const current = readState<HiddenChats>(HIDDEN_CHATS, {});
    const next = { ...current, [projectId]: update(current[projectId] ?? []) };
    writeState(HIDDEN_CHATS, next);
    setHiddenChats(next);
  }
  function hideChat(projectId: string, id: string) {
    changeHidden(projectId, ids => [...ids, id]);
    showToast({
      message: "Synced chat hidden from the project tree",
      action: { label: "Undo", onClick: () => changeHidden(projectId, ids => ids.filter(value => value !== id)) },
    });
  }
  const liveCache = liveProject ? chats[projectKey(liveProject)] : undefined;
  const liveSaved = useSavedChats(visible && liveProject && expanded[projectKey(liveProject)] && liveCache ? liveProject : null,
    liveCache?.agents ?? EMPTY_AGENTS, true);

  const displayedChats = (project: Project, saved: ChatCache["saved"] = []) => {
    const local = withSavedChats(chats[projectKey(project.path)]?.agents ?? [], saved, true);
    const tabs = agentTabsByProject.get(project.id) ?? [];
    // Text typed before the tab was closed is still a draft.
    const closed = local.flatMap(agent => agent.sessions.filter(row => isUnusedChat(row)).map(row => ({ agent: agent.name, session: row.name })));
    const drafts = [...tabs, ...closed].filter(tab => !closing.current.has(closingKey(project.path, tab.agent, tab.session)) &&
      isDraft(project.path, tab.agent, tab.session));
    const agents = withDraftChats(local, drafts, project.path);
    const rank = (agent: string, session: AgentSession) => statusFor(project.path, agent, session.name)?.kind === "running" ? 0 : 1;
    const visible = agents.map((agent) => ({
      ...agent,
      sessions: agent.sessions.filter((session) =>
        session.transcript ? !hiddenChats[project.id]?.includes(session.transcript.id)
          : !isAbandoned(project.path, agent.name, session, tabs),
      ),
    })).filter((agent) => agent.sessions.length || agent.error);
    return orderProjectChats(visible, view, rank, tabs);
  };

  /** Lets a chat load its own record. Without it, every saved chat is searched by name. */
  const listedRecord = (project: Project, agent: string, name: string) => chatsRef.current[projectKey(project.path)]?.agents
    .find(item => item.name === agent)?.sessions.find(row => row.name === name)?.recordId || undefined;

  const openTab = (project: Project, tab: Tab) =>
    openSavedProjectTab(project, tab, tab.kind === "agent" ? listedRecord(project, tab.agent, tab.session) : undefined);

  const openChat = async (project: Project, agent: string, name: string) => {
    const closingId = closingKey(project.path, agent, name);
    if (closing.current.has(closingId)) return;
    // The newest click wins. A slower lookup must not take focus back.
    for (const pending of pendingOpens.current.values()) pending.abort();
    // An open tab needs no record lookup, the same as clicking it in the tab strip.
    const shown = agentTabsByProject.get(project.id)?.find(tab => tab.agent === agent && tab.session === name);
    if (shown) {
      await openTab(project, shown);
      return;
    }
    const request = new AbortController();
    pendingOpens.current.set(closingId, request);
    try {
      const work = hasWork(project.path, agent, name);
      const state = (await agentSessionPresence(project.path, agent, [name]))[name];
      if (request.signal.aborted) return;
      if (state === "missing" || state === "closed") {
        if (!work && !hasWork(project.path, agent, name)) {
          notice("This chat is no longer available.");
          loadProject(project);
          return;
        }
      } else if (state !== "present") {
        notice("Could not verify this saved chat. Try again later.");
        return;
      }
      const live = Boolean(liveProject && liveProject === project.path);
      const saved = (live && liveSaved.items) || chats[projectKey(project.path)]?.saved;
      const treeChats = displayedChats(project, saved).flatChats
        .filter((row) => !row.session.transcript)
        .map((row) => ({ agent: row.agentName, session: row.session.name }));
      await openSavedProjectChat(project, agent, name, request.signal, listedRecord(project, agent, name), treeChats);
    } catch (caught) {
      if (!request.signal.aborted) notice(messageOf(caught));
    } finally {
      if (pendingOpens.current.get(closingId) === request) pendingOpens.current.delete(closingId);
    }
  };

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
    for (const project of ordered) {
      const path = projectKey(project.path);
      const name = project.name || fileName(project.path);
      for (const agent of chats[path]?.agents ?? []) {
        for (const session of agent.sessions) {
          const key = activityKey(project.path, agent.name, session.name);
          const status = focusChatStatus(approvals.includes(key), questions.includes(key),
            statusFor(project.path, agent.name, session.name)?.kind, activity[key]?.activity.kind === "done", plans.has(key));
          if (!status) continue;
          items.push({
            key, project: name, title: session.title?.trim() || session.name, kind: "chat", status,
            displayTitle: chatLabel(session),
            open: () => openChat(project, agent.name, session.name),
          });
        }
      }
      for (const tab of terminalsByProject.get(project.id)?.panel ?? []) {
        const status = focusTerminalStatus(terminalStatus(tab), Boolean(tab.task || tab.command));
        const key = JSON.stringify([path, "panel", tab.key, tab.sessionKey, tab.taskRunId, tab.id]);
        if (!status || (status === "complete" && reviewed.has(key))) continue;
        items.push({
          key, project: name, title: tab.task || (tab.command ? "Terminal" : tab.title), kind: "terminal", status,
          open: async () => {
            if (await openPanelTerminal(project, tab) && status === "complete") {
              setReviewed(previous => new Set(previous).add(key));
            }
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
            await openSavedProjectTab(project, current);
            if (status === "complete") setReviewed(previous => new Set(previous).add(key));
          },
        });
      }
    }
    return items;
  }, [focusActive, ordered, chats, approvals, questions, plans, activity, processStatus, liveProject, liveRunning,
    terminalsByProject, editorProject, tabsByProject, reviewed]);

  const stopChats = (project: Project, agent: string, sessions: string[]) => {
    const keys = sessions.map((session) => activityKey(project.path, agent, session));
    if (keys.length === 0 || keys.every((key) => stopping[key])) return;
    setStopping((current) => ({ ...current, ...Object.fromEntries(keys.map((key) => [key, true])) }));
    void (async () => {
      const results = await Promise.allSettled(sessions.map((session) => useAgents.getState().stopChat(project.path, agent, session)));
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
    agent.sessions.filter((session) => statusFor(project.path, agent.name, session.name)?.kind === "running").map((session) => session.name);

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
    void (async () => {
      if (!(await openSavedProject(project.id))) return;
      if (openNewAgentChat(agent)) setOpen(projectKey(project.path), true);
    })();
  };

  const hasRunningAgents = (ids: string[]) => {
    const store = useAgents.getState();
    const { projects, allProjectsPath } = useProjects.getState();
    const paths = projects.filter(project => ids.includes(project.id)).map(project => project.path);
    if (allProjectsPath && projects.length >= 2 && projects.length - paths.length < 2) paths.push(allProjectsPath);
    return paths.some(path => {
      if (Object.values(store.projectSessions(path) ?? {}).some(chat => chat.running || chat.queue.length)) return true;
      const prefix = projectOwner(path) + "\0";
      return Object.keys(store.activity).some(key => key.startsWith(prefix) && store.activity[key].activity.kind === "running")
        || Object.keys(processRef.current).some(key => key.startsWith(prefix) && processRef.current[key].state === "running");
    });
  };

  const removeProject = (project: Project) => {
    void (async () => {
      if (project.id === useProjects.getState().activeId && !(await confirmLeaveProject("remove this project"))) return;
      if (hasRunningAgents([project.id])) {
        setPendingRemoval([project.id]);
        return;
      }
      await useProjects.getState().remove(project.id);
    })();
  };

  const folderAbsent = (project: Project) => project.id !== ALL_PROJECTS_ID && (!project.localPath || onDisk[projectKey(project.path)] === false);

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
    for (const project of ordered) next[projectKey(project.path)] = true;
    setExpanded(next);
    writeState(TREE_KEY, next);
    setCollapsedAgents({});
  };

  const collapseAll = () => {
    const next: Record<string, boolean> = {};
    for (const group of groups) next[`group:${group.id}`] = false;
    setExpanded(next);
    writeState(TREE_KEY, next);
  };

  const notice = (text: string) => usePrompts.getState().setNotice(text);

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

  const beginPointerDrag = (event: ReactPointerEvent, kind: DragKind, id: string, label: string, payload: () => ProjectDrop) => {
    if (event.button !== 0 || stopProjectDrag.current) return;
    const target = event.target;
    if (target instanceof Element && target.closest("button, input, textarea")) return;
    if (!(event.currentTarget instanceof HTMLElement)) return;
    stopProjectDrag.current = beginComposerDrag(event, event.currentTarget, {
      move(pointer, overComposer) {
        const list = rootRef.current?.querySelector<HTMLElement>("#projects-list");
        if (list && !overComposer) {
          const rect = list.getBoundingClientRect();
          if (pointer.clientY < rect.top + 18) list.scrollTop -= 8;
          else if (pointer.clientY > rect.bottom - 18) list.scrollTop += 8;
        }
        const dropAt = !overComposer && (kind === "project" || kind === "group")
          ? projectDragApi.current.hit(pointer.clientX, pointer.clientY, kind, id) : null;
        setDropTarget(dropAt);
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
        if (destination) {
          const detail = payload();
          if (detail.kind === "folders" && !detail.paths.length) {
            notice("No local project folders to attach.");
            return;
          }
          destination.dispatchEvent(new CustomEvent<ProjectDrop>(PROJECT_DROP_EVENT, { detail }));
        } else if (kind === "project" || kind === "group") {
          projectDragApi.current.drop(kind, id, projectDragApi.current.hit(pointer.clientX, pointer.clientY, kind, id));
        }
      },
    });
  };

  useEffect(() => () => stopProjectDrag.current?.(), []);

  projectDragApi.current.hit = (x, y, kind, id) => {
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
    useLayout.getState().toggleProjectsExplorer(project.id);
  };

  const openProjectTerminal = (project: Project) => {
    void (async () => {
      if (!(await openSavedProject(project.id))) return;
      if (!useEditor.getState().openTerminal(project.path)) notice("Could not open a terminal.");
    })();
  };

  /** Hides the chats and their tabs at once. The agent service shuts the agent down in the background. */
  const dropChats = (project: Project, agent: string, names: string[]) => {
    if (names.length === 0) return;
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
    const drafts = names.filter((name) => isDraft(project.path, agent, name));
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

  const addDropped = useCallback(async (paths: string[], groupId?: string | null) => {
    const now = Date.now();
    if (now - acceptedDrop.current < 400) return;
    acceptedDrop.current = now;
    try {
      const isFolder = await foldersPresent(paths);
      const folders = paths.filter((_, index) => isFolder[index]);
      if (folders.length > 0) await addProjectFolders(folders, groupId);
      const files = paths.filter((_, index) => !isFolder[index]);
      if (files.length) await openFiles(files, "agent");
    } catch (caught) {
      usePrompts.getState().setNotice(messageOf(caught));
    }
  }, []);

  useEffect(() => {
    if (focusOnly) return;
    let unlisten: (() => void) | null = null;
    let cancel = false;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (cancel) return;
        const payload = event.payload;
        if (payload.type === "leave") {
          setDragOver(false);
          return;
        }
        const inside = pointInTree(rootRef.current, payload.position);
        if (payload.type === "drop") {
          setDragOver(false);
          if (inside) void addDropped(payload.paths, groupAtPoint(payload.position));
          return;
        }
        setDragOver(inside);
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
  }, [addDropped, focusOnly]);

  const onDomDrop = (event: ReactDragEvent) => {
    event.preventDefault();
    setDragOver(false);
    const paths = [...event.dataTransfer.files]
      .map((file) => (file as File & { path?: string }).path)
      .filter((path): path is string => Boolean(path));
    if (paths.length > 0) void addDropped(paths, groupFromTarget(event.target));
  };

  const taken = new Set(groups.flatMap((group) => group.projectIds));
  const ungrouped = focusedGroupId ? [] : visibleProjects.filter((project) => !taken.has(project.id) && projectMatchesQuery(project, projectNeedle));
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
  const removingRunning = pendingRemoval.length === 1 || (pendingRemoval.length > 1 && hasRunningAgents(pendingRemoval));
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
    const target = event.target;
    if (target instanceof Element && target.closest("input, textarea")) return;
    event.preventDefault();
    event.stopPropagation();
    const bulk = next.kind === "project" && selectedIds.length > 1 && selection?.has(next.project.id);
    if (next.kind === "project" && !bulk) {
      anchor.current = next.project.id;
      setSelection(null);
    }
    if (!bulk && (next.kind === "project" || next.kind === "files") && offerRemoveMissing(next.project)) return;
    setMenu(next.kind === "project" && bulk ? { ...next, ids: selectedIds } : next);
  };

  const openedMenu = () => {
    if (!menu) return null;
    const close = () => setMenu(null);
    const closeAllProjects = (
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
      case "project": {
        const project = menu.project;
        const ids = menu.ids ?? [project.id];
        const bulk = ids.length > 1;
        const projectTabs = [...(tabsByProject.get(project.id) ?? []), ...listedAgentTabs(project.path)];
        const fileTabs = projectTabs.filter((tab) => tab.kind === "file" || tab.kind === "diff");
        const agentTabs = projectTabs.filter((tab) => tab.kind === "agent");
        const projectAgents = chats[projectKey(project.path)]?.agents ?? [];
        const projectChatCount = projectAgents.reduce((total, agent) => total + agent.sessions.length, 0);
        return (
          <ContextMenu id={domId("project-menu", project.id)} label={project.name} x={menu.x} y={menu.y} scrollParentId="projects-list" onClose={close}>
            {scopeActions(ids, project)}
            {bulk ? (
              <div id="project-selection-count" className="px-2 py-1 text-xs text-zinc-400">{ids.length} projects selected</div>
            ) : <>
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
              {view.agents === "flat" && projectChatCount > 0 ? (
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
                  {project.localPath && (
                    <ContextMenuItem
                      id={domId("project-menu-open-folder", project.id)}
                      icon={<FolderOpen />}
                      label="Open in File Explorer"
                      onClick={() => {
                        close();
                        void revealInExplorer(project.path, { openFolder: true }).catch((caught) => notice(messageOf(caught)));
                      }}
                    />
                  )}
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
                <ContextMenuItem
                  id={domId("project-menu-new-group", project.id)}
                  icon={<Group />}
                  label="New group"
                  title="Create a group for the selection"
                  onClick={() => {
                    close();
                    setSelection(null);
                    addGroup(ids);
                  }}
                />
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
                    if (bulk) setPendingRemoval(ids);
                    else removeProject(project);
                  }}
                />
              </>
            )}
            {!bulk && closeAllProjects}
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
      case "chat": {
        const project = menu.project;
        const agentName = menu.agent;
        const session = menu.session;
        const chatKey = `${project.id}:${agentName}:${session.name}`;
        const status = statusFor(project.path, agentName, session.name);
        const busy = Boolean(stopping[activityKey(project.path, agentName, session.name)]);
        const { flatChats } = displayedChats(project);
        const rows = view.agents === "flat" ? flatChats : flatChats.filter((row) => row.agentName === agentName);
        const index = rows.findIndex((row) => row.agentName === agentName && row.session.name === session.name);
        const above = index < 0 ? [] : rows.slice(0, index);
        const below = index < 0 ? [] : rows.slice(index + 1);
        const finished = rows.filter(row => !plans.has(activityKey(project.path, row.agentName, row.session.name))
          && chatIsFinished(statusFor(project.path, row.agentName, row.session.name)));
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
            <ContextMenuItem
              id="projects-panel-menu-group"
              icon={<Group />}
              label="New group"
              title="Organize projects in the list. A group is not a folder."
              onClick={() => {
                close();
                addGroup();
              }}
            />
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
            <ContextMenuSeparator id="projects-panel-menu-close-separator" />
            {closeAllProjects}
          </ContextMenu>
        );
    }
  };

  const tabProjects = (focusedProjectId
    ? visibleProjects.filter((project) => project.id === focusedProjectId)
    : focusedGroupId
      ? visibleProjects.filter((project) => groups.find((group) => group.id === focusedGroupId)?.projectIds.includes(project.id))
      : visibleProjects
  ).filter((project) => projectMatchesQuery(project, projectNeedle));
  const tabCards: ProjectsTabCard[] = [];
  let tabLoading = false;
  let tabError: string | null = null;
  if (editor) {
    for (const project of tabProjects) {
      const key = projectKey(project.path);
      const cache = chats[key];
      if (cache?.loading) tabLoading = true;
      if (cache?.error && !tabError) tabError = cache.error;
      const live = activeId === project.id && liveProject === project.path;
      const { flatChats } = displayedChats(project, (live && liveSaved.items) || cache?.saved);
      for (const row of flatChats) {
        if (row.session.transcript) continue;
        const agentName = row.agentName;
        const session = row.session;
        const status = statusFor(project.path, agentName, session.name);
        const saved = savedChatOptions(project.path, agentName, session.name);
        const liveState = liveProject && sameProject(liveProject, project.path)
          ? sessionStates[sessionKey(agentName, session.name)] : undefined;
        const permission = permissionForSession(pendingPermissions, {
          project: project.path,
          agent: agentName,
          sessionName: session.name,
          turnId: liveState?.running?.turnId ?? null,
          active: liveActive,
          items: liveState?.items,
        });
        const approval = Boolean(permission) || approvals.includes(activityKey(project.path, agentName, session.name));
        tabCards.push({
          key: `${project.id}:${agentName}:${session.name}`.replace(/[^a-zA-Z0-9:_-]+/g, "-"),
          projectId: project.id,
          projectPath: project.path,
          projectName: project.name || fileName(project.path),
          agent: agentName,
          agentLabel: customAgents.find((item) => item.name.trim().toLowerCase() === agentName.trim().toLowerCase())?.label.trim() || builtinAgentLabel(agentName),
          session: session.name,
          title: chatLabel(session),
          model: (liveState?.model || saved.model || "").trim(),
          thinking: liveState?.thinking ?? saved.thinking,
          draft: "draft" in session && session.draft === true,
          kind: status?.kind ?? "idle",
          label: status?.label ?? "Idle",
          detail: status?.detail ?? null,
          approval,
          question: questions.includes(activityKey(project.path, agentName, session.name)),
          plan: plans.has(activityKey(project.path, agentName, session.name)),
          permissionTurnId: permission?.turnId ?? null,
          permissionRequestId: permission?.requestId ?? null,
          permissionTitle: permission?.toolCall?.title || permission?.prompt || null,
        });
      }
    }
  }
  const tabDashboardProjects = tabProjects.map((project) => {
    const cards = tabCards.filter((card) => card.projectId === project.id);
    return {
      id: project.id,
      name: project.name || fileName(project.path),
      path: project.path,
      git: gitStatuses[projectKey(project.path)],
      running: cards.filter((card) => card.kind === "running").length,
      waiting: cards.filter(cardWaiting).length,
      chats: cards.length,
    };
  });
  const openTabCard = (card: ProjectsTabCard) => {
    const project = projects.find((item) => item.id === card.projectId);
    if (project) void openChat(project, card.agent, card.session);
  };
  const decideTabPermission = async (card: ProjectsTabCard, allow: boolean) => {
    if (!card.permissionRequestId) {
      openTabCard(card);
      return;
    }
    try {
      await useAgents.getState().respondPermission(card.permissionTurnId, card.permissionRequestId, allow, allow ? "once" : "deny");
    } catch (caught) {
      notice(messageOf(caught));
    }
  };
  const stopTabCard = async (card: ProjectsTabCard) => {
    const project = projects.find((item) => item.id === card.projectId);
    if (!project) return;
    try {
      await useAgents.getState().stopChat(project.path, card.agent, card.session);
    } catch (caught) {
      notice(messageOf(caught));
    }
  };
  const tabWaiting = tabCards.filter(cardWaiting).length;
  const tabRunning = tabCards.filter((card) => card.kind === "running" && !cardWaiting(card)).length;
  const projectHeaderButtons = (
    <>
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
      <HeaderButton
        id="projects-show-edited"
        label={view.editedProjectsOnly ? "Show All Projects" : "Show Edited Projects"}
        pressed={view.editedProjectsOnly}
        onClick={() => patchView({ editedProjectsOnly: !view.editedProjectsOnly, needsAttentionOnly: false })}
      >
        <GitBranch id="projects-show-edited-icon" size={14} />
      </HeaderButton>
      <HeaderButton
        id="projects-needs-attention"
        label="Needs Attention"
        pressed={view.needsAttentionOnly}
        onClick={() => patchView({ needsAttentionOnly: !view.needsAttentionOnly, editedProjectsOnly: false })}
      >
        <CircleAlert id="projects-needs-attention-icon" size={14} />
      </HeaderButton>
      {projectsTabLayout !== "tree" || singleOpen ? null : (
        <HeaderButton id="projects-expand-all" label="Expand all" onClick={expandAll}>
          <ChevronsUpDown id="projects-expand-all-icon" size={14} />
        </HeaderButton>
      )}
      {projectsTabLayout !== "tree" ? null : (
        <HeaderButton id="projects-collapse-all" label="Collapse all" onClick={collapseAll}>
          <ChevronsDownUp id="projects-collapse-all-icon" size={14} />
        </HeaderButton>
      )}
      <HeaderButton id="projects-new-project" label="New project" onClick={() => useNewProjectDialog.getState().openDialog()}>
        <FolderPlus id="projects-new-project-icon" size={14} />
      </HeaderButton>
      <HeaderButton id="projects-add-group" label="New group" onClick={() => addGroup()}>
        <Group id="projects-add-group-icon" size={14} />
      </HeaderButton>
      <button
        id="projects-tree-settings"
        type="button"
        title="Project tree settings"
        aria-label="Project tree settings"
        aria-haspopup="dialog"
        aria-expanded={settingsMenu !== null}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setSettingsMenu((current) => (current ? null : { y: rect.bottom + 4, right: rect.right }));
        }}
        className={cn(
          "flex size-6 items-center justify-center rounded",
          settingsMenu ? "bg-zinc-800 text-zinc-200" : "text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200",
        )}
      >
        <SlidersHorizontal id="projects-tree-settings-icon" size={15} strokeWidth={1.6} />
      </button>
    </>
  );

  return (
    <div
      id="projects-tree"
      data-text-find=""
      ref={rootRef}
      onDragOver={(event) => {
        if (![...event.dataTransfer.types].includes("Files")) return;
        event.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        setDragOver(false);
      }}
      onDrop={onDomDrop}
      onClickCapture={(event) => {
        if (!suppressProjectClick.current) return;
        suppressProjectClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
      onContextMenu={(event) => {
        const target = event.target;
        if (event.defaultPrevented || (target instanceof Element && target.closest("input, textarea"))) return;
        event.preventDefault();
        setMenu({ kind: "panel", x: event.clientX, y: event.clientY });
      }}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden select-none",
        dragOver && "bg-sky-500/10 ring-1 ring-sky-500 ring-inset",
      )}
    >
      {conversation.dialog}
      {editor ? (
        <ProjectsTabToolbar
          id={tabId}
          view={projectsTabLayout}
          boardGroup={tabState.boardGroup}
          waiting={tabWaiting}
          running={tabRunning}
          actions={projectHeaderButtons}
          onView={(next) => writeProjectsTabView({ view: next })}
          onBoardGroup={(boardGroup) => writeProjectsTabView({ boardGroup })}
        />
      ) : (
        <div id="projects-header" className="flex h-8 shrink-0 items-center justify-center gap-1 px-1">
          {projectHeaderButtons}
        </div>
      )}
      <RecentFiles />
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
            const focused = ordered.find((project) => project.id === focusedProjectId);
            return focused ? (focused.name || fileName(focused.path)) : "project";
          })()}</span>
        </button>
      ) : null}
      {searchOpen ? (
        <div id="projects-search" className="shrink-0 border-b border-zinc-800 px-1.5 py-1">
          <label id="projects-search-field" className="flex h-6 items-center gap-1 rounded border border-zinc-800 bg-zinc-950 px-1.5 focus-within:border-sky-500">
            <Search id="projects-search-icon" size={12} className="shrink-0 text-zinc-500" />
            <input
              id="projects-search-input"
              ref={searchInputRef}
              type="text"
              value={projectQuery}
              autoComplete="off"
              spellCheck={false}
              placeholder="Filter projects"
              aria-label="Filter projects"
              onChange={(event) => setProjectQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                if (projectQuery) {
                  setProjectQuery("");
                  return;
                }
                setSearchOpen(false);
              }}
              className="h-6 min-w-0 flex-1 bg-transparent text-[11px] text-zinc-200 outline-none select-text placeholder:text-zinc-600"
            />
            {projectQuery ? (
              <button
                id="projects-search-clear"
                type="button"
                title="Clear search"
                aria-label="Clear search"
                onClick={() => {
                  setProjectQuery("");
                  searchInputRef.current?.focus();
                }}
                className="flex size-5 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <X id="projects-search-clear-icon" size={12} />
              </button>
            ) : null}
          </label>
        </div>
      ) : null}
      {visible && projectsTabLayout === "dashboard" ? (
        <ProjectsDashboardPanelView
          id={`${tabId}-dashboard`}
          loading={tabLoading}
          error={tabError}
          cards={tabCards}
          projects={tabDashboardProjects}
          onOpenChat={openTabCard}
          onOpenProject={(projectId) => { void openSavedProject(projectId); }}
          onAllow={(card) => decideTabPermission(card, true)}
          onDeny={(card) => decideTabPermission(card, false)}
          onStop={stopTabCard}
        />
      ) : null}
      {visible && projectsTabLayout === "board" ? (
        <ProjectsBoardPanelView
          id={`${tabId}-board`}
          loading={tabLoading}
          error={tabError}
          group={tabState.boardGroup}
          cards={tabCards}
          projects={tabDashboardProjects.map((project) => ({ id: project.id, name: project.name }))}
          onOpenChat={openTabCard}
          onAllow={(card) => decideTabPermission(card, true)}
          onDeny={(card) => decideTabPermission(card, false)}
          onStop={stopTabCard}
        />
      ) : null}
      {visible && projectsTabLayout === "tree" && <div id="projects-list" ref={scrollRef} data-panel-scroll="" role="tree" aria-multiselectable="true" aria-label="Projects" className={cn("min-h-0 min-w-0 flex-1 overflow-auto pb-4", dropTarget === "root" && "bg-amber-500/10")}>
        {ordered.length === 0 && groups.length === 0 ? (
          <p id="projects-empty" className="px-3 py-2 text-xs text-zinc-600">
            Add a folder, or drop one here. Groups organize those folders in the list and are not folders on disk.
          </p>
        ) : (
          (() => {
            const renderProject = (project: Project, depth: number) => {
              const key = projectKey(project.path);
              const absent = folderAbsent(project);
              const open = Boolean(expanded[key]);
              const cache = chats[key];
              const current = activeId === project.id;
              const live = current && liveProject === project.path && !absent;
              const { shown, flatChats } = displayedChats(project, (live && liveSaved.items) || cache?.saved);
              const selected = selection?.has(project.id) ?? current;
              const sessions = flatChats.filter(row => !row.session.transcript).map((row) => ({ agent: row.agentName, session: row.session.name }));
              const summary = rollupActivity(projectChatStatuses(project.path, sessions, activity, processStatus, liveProject, liveRunning));
              const listed = tabsByProject.get(project.id) ?? [];
              const tabs = listed.filter(tab => tab.kind !== "terminal");
              const editorTerminals = listed.filter(tab => tab.kind === "terminal");
              const projectTerminals = terminalsByProject.get(project.id);
              const terminals = projectTerminals?.panel ?? [];
              const showTabs = !view.agentsOnly && tabs.length > 0;
              const showTerminals = !view.hideTerminals && (editorTerminals.length > 0 || terminals.length > 0);
              const savedError = live && liveSaved.error;
              const hasChildren = showTabs || showTerminals || flatChats.length > 0
                || Boolean(savedError)
                || Boolean(cache?.error && !absent)
                || shown.some(agent => agent.error && (view.agents === "provider" || !absent));
              const terminalSummary = projectTerminals && summarizeTerminals(projectTerminals.statuses);
              const terminalsKey = `${project.id}:terminals`;
              const terminalsOpen = !collapsedAgents[terminalsKey];
              const tabsKey = `${project.id}:tabs`;
              const tabsOpen = !collapsedAgents[tabsKey];
              const tabRow = (tab: Tab, depth: number) => {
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
                    onClick={() => void openTab(project, tab)}
                    onContextMenu={(event) => showMenu(event, { kind: "tab", project, tab, x: event.clientX, y: event.clientY })}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && event.target === event.currentTarget) void openTab(project, tab);
                    }}
                    className={cn(
                      "group flex w-full cursor-pointer items-center gap-1 text-left hover:bg-zinc-800/60",
                      focused ? "font-bold text-zinc-100" : "text-zinc-400 hover:text-zinc-200",
                    )}
                    style={projectsRowStyle(depth)}
                  >
                    {iconPath ? (
                      <FileIcon id={domId("project-tab-icon", tabKey)} path={iconPath} size={12} />
                    ) : browser ? (
                      <Globe id={domId("project-tab-icon", tabKey)} size={12} className="shrink-0 text-sky-300" />
                    ) : tab.kind === "terminal" ? (
                      <SquareTerminal id={domId("project-tab-icon", tabKey)} size={12} className="shrink-0" />
                    ) : (
                      <Files id={domId("project-tab-icon", tabKey)} size={12} className="shrink-0 text-zinc-500" />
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
                        <CloseIcon id={domId("project-tab-close-icon", tabKey)} size={12} />
                      </RowAction>
                    )}
                  </div>
                );
              };
              const chatRow = (agentName: string, session: ProjectChat, depth: number) => {
                const item = session.transcript;
                if (item) return (
                  <div id={domId("project-saved-row", project.id + item.id)} key={item.id}
                    className={cn("flex items-center gap-1", view.alternatingRows ? chatRowBackground : plainChatRowBackground)} style={projectsRowStyle(depth, view.chatDetails)}>
                    <SavedChatRow id={domId("project-saved", project.id + item.id)}
                      item={item} grouped={false} wrap={view.chatDetails}
                      style={{ minWidth: 0, alignSelf: "stretch" }}
                      onOpen={details => conversation.open({
                        details,
                        project: project.path, item, enabled: !absent && agentNames.includes(item.agent),
                        activate: live ? undefined : () => openSavedProject(project.id),
                        onDelete: live ? () => { liveSaved.refresh(); loadProject(project); } : undefined,
                      })} />
                    <RowAction id={domId("project-saved-hide", project.id + item.id)} label="Hide synced chat"
                      onClick={() => hideChat(project.id, item.id)}>
                      <X id={domId("project-saved-hide-icon", project.id + item.id)} size={12} />
                    </RowAction>
                  </div>
                );
                const agentKey = `${project.id}:${agentName}`;
                const chatKey = `${agentKey}:${session.name}`;
                const extras = chatProjects(scopeKey(project.path, agentName, session.name));
                const worktree = project.localPath && worktrees[session.cwd || project.path];
                const editing = renaming?.key === chatKey;
                const focused = focusedKey === `agent\0${key}\0${agentName}\0${session.name}`;
                const status = statusFor(project.path, agentName, session.name);
                const hasApproval = approvals.includes(activityKey(project.path, agentName, session.name));
                const hasQuestion = questions.includes(activityKey(project.path, agentName, session.name));
                const hasPlan = plans.has(activityKey(project.path, agentName, session.name));
                return (
                  <div
                    id={domId("project-chat", chatKey)}
                    key={chatKey}
                    role="treeitem"
                    aria-selected={focused}
                    tabIndex={editing ? -1 : 0}
                    title={editing ? undefined : chatLabel(session)}
                    onPointerDown={(event) => {
                      if (!editing && session.recordId) beginPointerDrag(event, "chat", chatKey, chatLabel(session), () => ({
                        kind: "chat",
                        chat: { project: project.path, agent: agentName, session: session.name, recordId: session.recordId, title: chatLabel(session) },
                      }));
                    }}
                    onClick={() => {
                      if (!editing) void openChat(project, agentName, session.name);
                    }}
                    onContextMenu={(event) => showMenu(event, { kind: "chat", project, agent: agentName, session, x: event.clientX, y: event.clientY })}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && event.target === event.currentTarget) void openChat(project, agentName, session.name);
                    }}
                    className={cn(
                      "group/chat flex w-full cursor-pointer items-center gap-1 text-left focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sky-400",
                      view.alternatingRows ? chatRowBackground : plainChatRowBackground,
                      view.chatDetails && "py-1",
                      focused ? "font-bold text-zinc-100" : "text-zinc-400 hover:text-zinc-200",
                    )}
                    style={projectsRowStyle(depth, view.chatDetails)}
                  >
                    {hasAgentBrand(agentName) ? (
                      <AgentBrandIcon id={domId("project-chat-icon", chatKey)} agent={agentName} className="size-3 shrink-0" />
                    ) : (
                      <Sparkles id={domId("project-chat-icon", chatKey)} size={12} className="shrink-0 text-violet-300" />
                    )}
                    {editing ? (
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
                    ) : (
                      <span
                        id={domId("project-chat-name", chatKey)}
                        className={cn("min-w-0 flex-1", view.chatDetails ? "break-all whitespace-normal" : "truncate", focused && "underline decoration-zinc-100 underline-offset-2")}
                      >
                        {chatLabel(session)}
                      </span>
                    )}
                    {view.chatDetails && !editing && !session.draft && (
                      <ChatRunTime id={domId("project-chat-time", chatKey)} project={project.path} agent={agentName} name={session.name} />
                    )}
                    {session.draft && !editing && (
                      <span id={domId("project-chat-draft", chatKey)} className="shrink-0 text-xs font-medium text-zinc-400">Draft</span>
                    )}
                    {worktree && (
                      <span id={domId("project-chat-worktree", chatKey)} title={worktree}
                        role="img" aria-label={`Worktree: ${worktree}`} className="shrink-0 text-zinc-400">
                        <TreePine id={domId("project-chat-worktree-icon", chatKey)} size={13} aria-hidden="true" />
                      </span>
                    )}
                    {extras.length > 0 && <span id={domId("project-chat-projects", chatKey)}
                      title={extras.map(row => row.path).join("\n")} className="shrink-0 whitespace-nowrap text-[10px] text-zinc-400">
                      {extras.length + 1} projects
                    </span>}
                    <div id={domId("project-chat-icons", chatKey)} className="flex shrink-0 items-center gap-1">
                      <div id={domId("project-chat-actions", chatKey)}
                        className="pointer-events-none flex gap-1 opacity-0 group-hover/chat:pointer-events-auto group-hover/chat:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100">
                        {editing ? null : (
                          <>
                            {session.recordId && (
                              <RowAction id={domId("project-chat-rename", chatKey)} label="Rename chat" onClick={() => startRename(chatKey, session)}>
                                <Pencil id={domId("project-chat-rename-icon", chatKey)} size={12} />
                              </RowAction>
                            )}
                            <RowAction id={domId("project-chat-close", chatKey)} label={isDraftChat(session) ? "Delete draft" : "Archive chat"} danger={isDraftChat(session)} onClick={() => removeChat(project, agentName, session)}>
                              {isDraftChat(session)
                                ? <Trash2 id={domId("project-chat-close-icon", chatKey)} size={12} />
                                : <Archive id={domId("project-chat-close-icon", chatKey)} size={12} />}
                            </RowAction>
                          </>
                        )}
                      </div>
                      <span id={domId("project-chat-status-slot", chatKey)} className="grid size-4 place-items-center">
                        {editing || (!status && !hasApproval && !hasQuestion && !hasPlan) ? null : (
                          <StatusMark
                            id={domId("project-chat-status", chatKey)}
                            hasApproval={hasApproval}
                            hasQuestion={hasQuestion}
                            hasPlan={hasPlan}
                            status={status}
                            stopLabel="Stop this chat"
                            stopping={Boolean(stopping[activityKey(project.path, agentName, session.name)])}
                            onStop={() => stopChats(project, agentName, [session.name])}
                          />
                        )}
                      </span>
                    </div>
                  </div>
                );
              };
              return (
                <div id={domId("project-node", project.id)} key={project.id} role="none" style={{ paddingBottom: "var(--projects-bottom-padding)" }}>
                  <div
                    id={domId("project-row", project.id)}
                    data-project-id={project.id}
                    role="treeitem"
                    aria-expanded={hasChildren ? open : undefined}
                    aria-selected={selected}
                    aria-current={current || undefined}
                    onClickCapture={event => selectRow(event, project.id)}
                    title={absent ? `${project.path} — this folder is not on this computer` : project.path}
                    onClick={(event) => {
                      if (suppressProjectClick.current) return;
                      const target = event.target;
                      const button = target instanceof Element ? target.closest("button") : null;
                      if (button?.id.startsWith("project-files") || button?.id.startsWith("project-focus") || button?.id.startsWith("project-chevron")) return;
                      if (offerRemoveMissing(project)) return;
                      closeAgentFile();
                      if (!current) {
                        if (!open) setOpen(key, true);
                        void openSavedProject(project.id);
                      }
                    }}
                    onContextMenu={(event) => {
                      showMenu(event, { kind: "project", project, x: event.clientX, y: event.clientY });
                    }}
                    onPointerDown={(event) => {
                      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
                      const all = project.id === ALL_PROJECTS_ID;
                      beginPointerDrag(event, all ? "all" : "project", project.id, project.name || fileName(project.path),
                        () => all ? projectFolders(projects) : projectFolders(projects, selection?.has(project.id) ? selectedIds : [project.id]));
                    }}
                    className={cn(
                      "group flex cursor-pointer select-none items-center gap-1",
                      selected ? "row-selected text-zinc-100" : "text-zinc-300 hover:bg-zinc-800/60",
                      dropTarget === `project:${project.id}` && "bg-amber-500/15",
                    )}
                    style={projectsRowStyle(depth)}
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
                      <span id={domId("project-indent", project.id)} className="size-4 shrink-0" aria-hidden />
                    )}
                    {hasChildren && open ? (
                      <FolderOpen id={domId("project-icon", project.id)} size={14} className="shrink-0 text-sky-400" />
                    ) : (
                      <Folder id={domId("project-icon-closed", project.id)} size={14} className="shrink-0 text-sky-400" />
                    )}
                    <span
                      id={domId("project-name", project.id)}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (suppressProjectClick.current) return;
                        if (offerRemoveMissing(project)) return;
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
                      {project.name || fileName(project.path)}
                    </span>
                    {open && cache?.loading ? <Loader2 id={domId("project-loading", project.id)} size={12} className="shrink-0 animate-spin text-zinc-500" /> : null}
                    {terminalSummary && <TerminalStatusIcon id={domId("project-terminal-summary", project.id)} {...terminalSummary} />}
                    <RowIcons id={domId("project-icons", project.id)}>
                      <span id={domId("project-status-slot", project.id)} className="grid place-items-center">
                        <StatusMark id={domId("project-status", project.id)} status={summary?.activity} count={summary?.count}
                          hasApproval={projectHasApproval(project.path)} hasQuestion={projectHasQuestion(project.path)} hasPlan={projectHasPlan(project.path)} />
                      </span>
                      <span id={domId("project-badge-slot", project.id)} className="grid place-items-center">
                        {gitStatuses[key]?.dirty ? <GitBranch id={domId("project-git-dirty", project.id)} size={12} className="shrink-0 text-red-400" aria-label="Uncommitted Git changes" /> : null}
                      </span>
                      <button
                        id={domId("project-focus", project.id)}
                        type="button"
                        aria-pressed={focusedProjectId === project.id}
                        aria-label={focusedProjectId === project.id ? "Unfocus this project" : "Focus this project"}
                        title={focusedProjectId === project.id ? "Unfocus this project" : "Focus this project"}
                        onClick={(event) => {
                          event.stopPropagation();
                          setFocusedGroupId(null);
                          setFocusedProjectId((current) => (current === project.id ? null : project.id));
                        }}
                        className={cn(
                          "relative z-10 flex size-4 shrink-0 items-center justify-center rounded transition-opacity",
                          focusedProjectId === project.id
                            ? "bg-sky-500/20 text-sky-300 opacity-100"
                            : "text-zinc-500 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-zinc-800 hover:text-zinc-200",
                        )}
                      >
                        <Focus id={domId("project-focus-icon", project.id)} size={12} />
                      </button>
                      <button
                        id={domId("project-files", project.id)}
                        type="button"
                        aria-pressed={filesProjectId === project.id}
                        aria-label={filesProjectId === project.id ? "Hide files" : "Show files"}
                        title={filesProjectId === project.id ? "Hide files" : "Show files"}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (offerRemoveMissing(project)) return;
                          toggleFiles(project);
                        }}
                        onContextMenu={(event) => showMenu(event, { kind: "files", project, x: event.clientX, y: event.clientY })}
                        className={cn(
                          "relative z-10 flex size-4 shrink-0 items-center justify-center rounded transition-opacity",
                          filesProjectId === project.id
                            ? "bg-sky-500/20 text-sky-300 opacity-100"
                            : "text-zinc-500 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-zinc-800 hover:text-zinc-200",
                        )}
                      >
                        <Files id={domId("project-files-icon", project.id)} size={13} />
                      </button>
                    </RowIcons>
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
                            <Files id={domId("project-tabs-icon", project.id)} size={13} className="shrink-0 text-zinc-400" />
                            <span id={domId("project-tabs-name", project.id)} className="min-w-0 flex-1 truncate">
                              Open tabs
                            </span>
                            <RowAction id={domId("project-tabs-close", project.id)} label="Close tabs" onClick={() => void closeProjectTabs(project.path, tabs)}>
                              <X id={domId("project-tabs-close-icon", project.id)} size={12} />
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
                            onContextMenu={(event) => showMenu(event, { kind: "terminals", project, x: event.clientX, y: event.clientY })}
                            className="flex w-full items-center gap-1 text-left text-zinc-300 hover:bg-zinc-800/60"
                            style={projectsRowStyle(depth + 1)}
                          >
                            {terminalsOpen
                              ? <ChevronDown id={domId("project-terminals-chevron", project.id)} size={13} className="w-4 text-zinc-500" />
                              : <ChevronRight id={domId("project-terminals-chevron", project.id)} size={13} className="w-4 text-zinc-500" />}
                            <SquareTerminal id={domId("project-terminals-icon", project.id)} size={13} className="text-zinc-400" />
                            Terminals
                          </button>
                          {terminalsOpen && (
                            <div id={domId("project-terminals-list", project.id)} role="group">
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
                                  <SquareTerminal id={domId("project-terminal-icon", tab.key)} size={12} className="shrink-0" />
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
                      {savedError && <p id="tree-saved-error" role="alert" className="px-3 text-xs text-red-300">{savedError}</p>}
                      {view.agents === "provider" ? shown.map((agent) => {
                        const agentKey = `${project.id}:${agent.name}`;
                        const agentOpen = !collapsedAgents[agentKey];
                        const agentHasApproval = approvals.some(key => key.startsWith(activityKey(project.path, agent.name, "")));
                        const agentHasQuestion = questions.some(key => key.startsWith(activityKey(project.path, agent.name, "")));
                        const agentHasPlan = agent.sessions.some(session => plans.has(activityKey(project.path, agent.name, session.name)));
                        const agentSummary = rollupActivity(agent.sessions.flatMap((session) => {
                          const status = statusFor(project.path, agent.name, session.name);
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
                                if (!agentOpen) loadProject(project);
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
                                <AgentBrandIcon id={domId("project-agent-icon", agentKey)} agent={agent.name} className="size-[13px]" />
                              ) : (
                                <Sparkles id={domId("project-agent-icon", agentKey)} size={13} className="shrink-0 text-violet-300" />
                              )}
                              <span id={domId("project-agent-name", agentKey)} className="min-w-0 flex-1 truncate">
                                {agent.name}
                              </span>
                              <RowIcons id={domId("project-agent-icons", agentKey)}>
                                <span id={domId("project-agent-status-slot", agentKey)} className="grid place-items-center">
                                  {agentSummary || agentHasApproval || agentHasQuestion || agentHasPlan ? (
                                    <StatusMark
                                      id={domId("project-agent-status", agentKey)}
                                      hasApproval={agentHasApproval}
                                      hasQuestion={agentHasQuestion}
                                      hasPlan={agentHasPlan}
                                      status={agentSummary?.activity}
                                      count={agentSummary?.count}
                                      stopLabel={agentSummary && agentSummary.count > 1 ? `Stop ${agentSummary.count} running ${agent.name} chats` : `Stop running ${agent.name} chat`}
                                      stopping={agent.sessions.some((session) => stopping[activityKey(project.path, agent.name, session.name)])}
                                      onStop={() => stopChats(project, agent.name, runningChats(project, agent))}
                                    />
                                  ) : null}
                                </span>
                                <span id={domId("project-agent-spacer", agentKey)} className="col-span-2" aria-hidden="true" />
                                <RowAction
                                  id={domId("project-agent-new-chat", agentKey)}
                                  label={`New ${agent.name} chat`}
                                  onClick={() => startAgentChat(project, agent.name)}
                                >
                                  <MessageSquarePlus id={domId("project-agent-new-chat-icon", agentKey)} size={12} />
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
                                {view.chatDetails ? agent.sessions.map(session => chatRow(agent.name, session, depth + 2)) : (
                                  <PanelRows items={agent.sessions} height="var(--projects-row-height)"
                                    pinned={renaming ? agent.sessions.findIndex(session => renaming.key === `${agentKey}:${session.name}`) : -1}>
                                    {session => chatRow(agent.name, session, depth + 2)}
                                  </PanelRows>
                                )}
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
                          {view.chatDetails ? flatChats.map(row => chatRow(row.agentName, row.session, depth + 1)) : (
                            <PanelRows items={flatChats} height="var(--projects-row-height)"
                              pinned={renaming ? flatChats.findIndex(row => renaming.key === `${project.id}:${row.agentName}:${row.session.name}`) : -1}>
                              {row => chatRow(row.agentName, row.session, depth + 1)}
                            </PanelRows>
                          )}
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
              if (list.length <= 80) return list.map(project => renderProject(project, depth));
              const rows: ReactNode[] = [];
              let start = 0;
              for (let i = 0; i <= list.length; i++) {
                if (i < list.length && !expanded[projectKey(list[i].path)]) continue;
                if (i > start) {
                  const run = list.slice(start, i);
                  rows.push(
                    <PanelRows key={`collapsed:${run[0].id}`} items={run} height="calc(var(--projects-row-height) + var(--projects-bottom-padding))"
                      pinned={projectDrag?.kind === "project" ? run.findIndex(item => item.id === projectDrag.id) : -1}>
                      {project => renderProject(project, depth)}
                    </PanelRows>,
                  );
                }
                if (i < list.length) rows.push(renderProject(list[i], depth));
                start = i + 1;
              }
              return rows;
            };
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
                  const summary = rollupActivity(members.flatMap((child) => {
                    const sessions = displayedChats(child).flatChats.map((row) => ({ agent: row.agentName, session: row.session.name }));
                    return projectChatStatuses(child.path, sessions, activity, processStatus, liveProject, liveRunning);
                  }));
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
                          "group flex cursor-pointer items-center gap-1 text-zinc-200 hover:bg-zinc-800/60",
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
                        <Group id={domId("project-group-icon", group.id)} size={14} className="shrink-0 text-amber-300" />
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
                        <RowIcons id={domId("project-group-icons", group.id)}>
                          <span id={domId("project-group-status-slot", group.id)} className="grid place-items-center">
                            <StatusMark
                              id={domId("project-group-status", group.id)}
                              status={summary?.activity}
                              count={summary?.count}
                              hasApproval={members.some(child => projectHasApproval(child.path))}
                              hasQuestion={members.some(child => projectHasQuestion(child.path))}
                              hasPlan={members.some(child => projectHasPlan(child.path))}
                            />
                          </span>
                          <span id={domId("project-group-badge-slot", group.id)} className="grid place-items-center">
                            {group.projectIds.some(id => dirtyProjectIds.has(id)) ? (
                              <GitBranch id={domId("project-group-git-dirty", group.id)} size={12} className="shrink-0 text-red-400" aria-label="At least one project has uncommitted Git changes" />
                            ) : null}
                          </span>
                          {editing ? null : (
                            <RowAction
                              id={domId("project-group-focus", group.id)}
                              label="Focus this group"
                              className={focusedGroupId === group.id ? "bg-sky-500/20 text-sky-300 opacity-100" : "opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"}
                              onClick={() => {
                                setFocusedProjectId(null);
                                setFocusedGroupId(group.id);
                              }}
                            >
                              <Focus id={domId("project-group-focus-icon", group.id)} size={12} />
                            </RowAction>
                          )}
                          {editing ? null : (
                            <button
                              id={domId("project-group-files", group.id)}
                              type="button"
                              aria-pressed={filesProjectId === group.id}
                              aria-label={filesProjectId === group.id ? "Hide files" : "Show files"}
                              title={filesProjectId === group.id ? "Hide files" : "Show files"}
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={(event) => {
                                event.stopPropagation();
                                useLayout.getState().toggleProjectsExplorer(group.id);
                              }}
                              className={cn(
                                "relative z-10 flex size-4 shrink-0 items-center justify-center rounded transition-opacity",
                                filesProjectId === group.id
                                  ? "bg-sky-500/20 text-sky-300 opacity-100"
                                  : "text-zinc-500 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-zinc-800 hover:text-zinc-200",
                              )}
                            >
                              <Files id={domId("project-group-files-icon", group.id)} size={13} />
                            </button>
                          )}
                        </RowIcons>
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
      {openedMenu()}
      <ActionConfirmDialog
        id="projects-remove-selected-dialog"
        title={removingRunning
          ? pendingRemoval.length === 1 ? "Stop running agents and remove project?" : "Stop running agents and remove projects?"
          : `Remove ${pendingRemoval.length} projects from the tree?`}
        copy={removingRunning
          ? "Running chats will stop and queued messages will be cleared. Your files and folders will stay on disk."
          : "Your files and folders will stay on disk."}
        confirmLabel={removingRunning ? "Stop and remove" : "Remove"}
        confirmTone="destructive"
        open={pendingRemoval.length > 0}
        onClose={() => setPendingRemoval([])}
        onConfirm={() => {
          setPendingRemoval([]);
          void (async () => {
            const { activeId, projects } = useProjects.getState();
            const leaving = activeId === ALL_PROJECTS_ID
              ? projects.filter(p => !pendingRemoval.includes(p.id)).length < 2
              : activeId && pendingRemoval.includes(activeId);
            if (pendingRemoval.length > 1 && leaving && !(await confirmLeaveProject("remove these projects"))) return;
            setSelection(null);
            await useProjects.getState().remove(pendingRemoval);
          })().catch(caught => notice(messageOf(caught)));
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
          if (project) removeProject(project);
        }}
      />
    </div>
  );
});

function RowIcons({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div id={id} className="grid shrink-0 grid-cols-[repeat(4,1rem)] place-items-center gap-1">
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
  if (hasApproval && (!onStop || status?.kind !== "running")) return <AgentTaskApprovalIcon id={id} />;
  if (hasQuestion && (!onStop || status?.kind !== "running")) return <AgentQuestionIcon id={id} />;
  if (hasPlan && (!onStop || status?.kind !== "running")) return <AgentPlanIcon id={id} />;
  if (!status) return null;
  const title = count && count > 1 ? `${count} chats · ${status.label}` : status.detail ? `${status.label} · ${status.detail}` : status.label;
  const { Icon, tone } = statusIcon(status.kind);
  if (onStop && status.kind === "running") {
    const label = stopping ? "Stopping…" : `${stopLabel ?? "Stop"} (${hasApproval ? "Waiting for terminal task approval" : hasQuestion ? "Waiting for your answer" : title})`;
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
        className={cn("group/stop relative z-10 flex size-4 shrink-0 items-center justify-center rounded", stopping ? "text-zinc-500" : cn(tone, "hover:bg-zinc-800 hover:text-red-300"))}
      >
        {hasApproval && !stopping ? <AgentTaskApprovalIcon id={`${id}-icon`} className="group-hover/stop:hidden" /> :
          hasQuestion && !stopping ? <AgentQuestionIcon id={`${id}-icon`} className="group-hover/stop:hidden" /> :
            hasPlan && !stopping ? <AgentPlanIcon id={`${id}-icon`} className="group-hover/stop:hidden" /> :
              <Loader2 id={`${id}-icon`} size={12} className={cn("animate-spin", !stopping && "group-hover/stop:hidden")} />}
        {stopping ? null : <Square id={`${id}-stop-icon`} size={9} className="hidden fill-current group-hover/stop:block" />}
      </button>
    );
  }
  return (
    <span id={id} role="img" title={title} aria-label={title} className={cn("flex shrink-0 items-center", tone)}>
      <Icon id={`${id}-icon`} size={12} className={cn(status.kind === "running" && "animate-spin")} />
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
        "flex size-4 shrink-0 items-center justify-center",
        running || status === "Complete" ? "text-emerald-400" : status.startsWith("Failed") ? "text-red-400" : "text-zinc-400",
      )}
    >
      {running ? (
        <svg id={`${id}-icon`} aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <circle id={`${id}-head`} cx="16" cy="4" r="2.5" fill="currentColor" stroke="none" />
          <path id={`${id}-body`} d="M5 10 8 6.5 13.5 8 17 12h4M13.5 8l-4 6 6 2.5L14 22M10 14l-3 4H2" />
        </svg>
      ) : (
        <Icon id={`${id}-icon`} size={14} aria-hidden="true" className={cn(status === "Starting" && "animate-spin")} />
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
        <RotateCcw id={domId("project-terminal-restart-icon", id)} size={12} />
      </RowAction>
      <RowAction id={domId("project-terminal-kill", id)} label={saved ? "Close saved terminal" : "Kill terminal"} danger onClick={onKill}>
        <X id={domId("project-terminal-kill-icon", id)} size={12} />
      </RowAction>
    </>
  );
}

function RowAction({ id, label, danger, className, onClick, children }: { id: string; label: string; danger?: boolean; className?: string; onClick: () => void; children: ReactNode }) {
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
        "flex size-4 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800",
        danger ? "hover:text-red-300" : "hover:text-zinc-200",
        className,
      )}
    >
      {children}
    </button>
  );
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
    <button id={id} type="button" aria-label={open ? "Collapse" : "Expand"} onClick={onClick} className="flex size-4 shrink-0 items-center justify-center text-zinc-500 hover:text-zinc-200">
      <Icon id={`${id}-icon`} size={13} />
    </button>
  );
}
