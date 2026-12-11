import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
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
  Folder,
  FolderOpen,
  FolderOpenDot,
  FolderPlus,
  Folders,
  Ellipsis,
  Globe,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  MessageSquareX,
  Pencil,
  Pin,
  PinOff,
  Sparkles,
  Square,
  SquareTerminal,
  Trash2,
  X,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent as ReactDragEvent, type MouseEvent, type ReactNode } from "react";
import type { AgentProcessStatus, AgentSession } from "../../../../types/agents";
import type { Project } from "../../../../types/git";
import { activityKey, chatStatus, pollSessionStatuses, projectChatStatuses, rollupActivity, type AgentActivity, type AgentActivityKind } from "../../lib/agent-activity";
import { chatLabel } from "../../lib/agent-summary";
import { selectableAgents } from "../../lib/agent-models";
import { agentSessions } from "../../lib/agent-client";
import { cn } from "../../lib/cn";
import { closeProjectTabs, confirmLeaveProject, diffDocumentPath, registerProjectChatDismiss, usePrompts } from "../../lib/editor-actions";
import { revealInExplorer } from "../../lib/git-client";
import { openSavedProject, openSavedProjectChat, openSavedProjectTab } from "../../lib/open-project";
import { fileName, filePath, joinPath, projectKey, sameProject } from "../../lib/paths";
import { useAgents } from "../../lib/stores/agents";
import { activeTabOf, closeAgentEditorTabs, listedTabs, tabTitle, useEditor, type Tab } from "../../lib/stores/editor";
import { sideOf, useLayout } from "../../lib/stores/layout";
import { ALL_PROJECTS_ID, useProjects } from "../../lib/stores/projects";
import { useSettings } from "../../lib/stores/settings";
import { domId, messageOf } from "../../lib/tree";
import { statPath } from "../../lib/workbench-client";
import { readState, writeState } from "../../lib/workspace-state";
import { AgentBrandIcon, hasAgentBrand } from "../Agent/AgentBrandIcon";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../ContextMenu";
import { FileIcon } from "../Editor/FileIcon";
import { ProjectsTreeSettings } from "./ProjectsTreeSettings";
import { readProjectsTreeView, writeProjectsTreeView, type ProjectsTreeView } from "./projects-tree-view";

type Props = {
  onAddProject: () => void;
};

type AgentChats = { name: string; sessions: AgentSession[]; error: string | null };

type ChatCache = {
  agents: AgentChats[];
  loading: boolean;
  error: string | null;
};

const TREE_KEY = "projects-tree";

function closingKey(projectPath: string, agent: string, name: string) {
  return `${projectKey(projectPath)}\0${agent}\0${name}`;
}

function chatName(session: AgentSession) {
  return session.title?.trim() || session.requestSummary?.trim() || session.name || "Chat";
}

type MenuPoint = { x: number; y: number };

type TreeMenu =
  | (MenuPoint & { kind: "project"; project: Project })
  | (MenuPoint & { kind: "files"; project: Project })
  | (MenuPoint & { kind: "tabs"; project: Project })
  | (MenuPoint & { kind: "tab"; project: Project; tab: Tab })
  | (MenuPoint & { kind: "agent"; project: Project; agent: string })
  | (MenuPoint & { kind: "chat"; project: Project; agent: string; session: AgentSession })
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
    case "settings":
    case "docs":
    case "shortcuts":
    case "agent":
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
  return !status || status.kind === "done" || status.kind === "cancelled" || status.kind === "idle";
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

function HeaderButton({ id, label, pressed, onClick, children }: { id: string; label: string; pressed?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      id={id}
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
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

export function ProjectsTree({ onAddProject }: Props) {
  const projects = useProjects((state) => state.projects);
  const activeId = useProjects((state) => state.activeId);
  const allProjectsPath = useProjects((state) => state.allProjectsPath);
  const explorerOpen = useLayout((state) => {
    const explorerSide = sideOf(state, "explorer");
    if (!explorerSide) return false;
    const slot = state[explorerSide];
    return slot.open && slot.active === "explorer";
  });
  const filesProjectId = explorerOpen ? activeId : null;
  const runtime = useAgents((state) => state.runtime);
  const liveAgent = useAgents((state) => state.active.agent);
  const liveSessions = useAgents((state) => state.sessions);
  const liveProject = useAgents((state) => state.project);
  const activity = useAgents((state) => state.activity);
  const liveRunningKey = useAgents((state) =>
    Object.values(state.states)
      .filter((item) => item.running)
      .map((item) => `${item.agent}\0${item.name}`)
      .sort()
      .join("\n"),
  );
  const liveRunning = useMemo(() => new Set(liveRunningKey ? liveRunningKey.split("\n") : []), [liveRunningKey]);
  const [processStatus, setProcessStatus] = useState<Record<string, AgentProcessStatus>>({});
  const customAgents = useSettings((state) => state.agents.customAgents);
  const enabledAgents = useSettings((state) => state.agents.enabledAgents);
  const agentOrder = useSettings((state) => state.agents.agentOrder);
  const singleOpen = useSettings((state) => state.singleProjectOpen);
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => readState<Record<string, boolean>>(TREE_KEY, {}));
  const [collapsedAgents, setCollapsedAgents] = useState<Record<string, boolean>>({});
  const [view, setView] = useState<ProjectsTreeView>(readProjectsTreeView);
  const [settingsMenu, setSettingsMenu] = useState<{ x: number; y: number; right: number } | null>(null);
  const [chats, setChats] = useState<Record<string, ChatCache>>({});
  const [menu, setMenu] = useState<TreeMenu | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [renaming, setRenaming] = useState<{ key: string; value: string } | null>(null);
  const [stopping, setStopping] = useState<Record<string, boolean>>({});
  const rootRef = useRef<HTMLDivElement>(null);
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
  const tabStamp = useEditor((state) => state.groups.map((group) => group.tabs.join("\0")).join("|"));
  const savedRevision = useEditor((state) => state.savedRevision);
  const focusedKey = useEditor((state) => {
    const tab = activeTabOf(state);
    if (!state.project || !tab) return "";
    const root = projectKey(state.project);
    if (tab.kind === "agent") return `agent\0${root}\0${tab.agent}\0${tab.session}`;
    return `tab\0${root}\0${tab.id}`;
  });
  const acceptedDrop = useRef(0);
  const loads = useRef<Record<string, number>>({});
  /** Chats whose acpx close is still running. A reload must not bring them back. */
  const closing = useRef(new Set<string>());
  const ordered = useMemo(
    () =>
      [...projects].sort((left, right) => {
        if (view.pinnedFirst && left.pinned !== right.pinned) return left.pinned ? -1 : 1;
        if (view.recentFirst && left.lastOpenedAt !== right.lastOpenedAt) return right.lastOpenedAt - left.lastOpenedAt;
        return (left.name || fileName(left.path)).localeCompare(right.name || fileName(right.path), undefined, { sensitivity: "base" });
      }),
    [projects, view.pinnedFirst, view.recentFirst],
  );
  const projectRows = useMemo(() => {
    if (view.showAllProjects === false || ordered.length < 2 || !allProjectsPath) return ordered;
    return [{ id: ALL_PROJECTS_ID, name: "ALL PROJECTS", path: allProjectsPath, pinned: false, lastOpenedAt: 0 }, ...ordered];
  }, [ordered, allProjectsPath, view.showAllProjects]);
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
  const liveKey = liveProject && projectRows.some((project) => project.id === activeId && projectKey(liveProject) === projectKey(project.path)) ? `${liveAgent}:${liveSessions.map((item) => `${item.name}:${item.title ?? ""}:${item.requestSummary ?? ""}`).join("|")}` : "";
  const summaryStamp = useAgents((state) => state.summaryStamp);
  const tabsByProject = useMemo(() => {
    const map = new Map<string, ReturnType<typeof listedTabs>>();
    for (const project of projectRows) map.set(project.id, listedTabs(project.path));
    return map;
  }, [projectRows, tabStamp, activeId, savedRevision]);

  const setOpen = (key: string, open: boolean) => {
    setExpanded((current) => {
      const next: Record<string, boolean> = open && singleOpen ? {} : { ...current };
      if (open) next[key] = true;
      else delete next[key];
      writeState(TREE_KEY, next);
      return next;
    });
  };

  useEffect(() => {
    const selected = projectRows.find((project) => project.id === activeId);
    if (!selected) return;
    const key = projectKey(selected.path);
    const collapsedOnSelect = leaveClosed.current === key;
    leaveClosed.current = null;
    setExpanded((current) => {
      if (collapsedOnSelect) {
        const next: Record<string, boolean> = singleOpen ? {} : { ...current };
        if (!singleOpen) delete next[key];
        const unchanged = Object.keys(current).length === Object.keys(next).length && Object.keys(next).every((item) => current[item]);
        if (unchanged) return current;
        writeState(TREE_KEY, next);
        return next;
      }
      const onlyThis = Object.keys(current).every((item) => item === key);
      if (current[key] && (!singleOpen || onlyThis)) return current;
      const next = singleOpen ? { [key]: true } : { ...current, [key]: true };
      writeState(TREE_KEY, next);
      return next;
    });
  }, [activeId, projectRows, singleOpen]);

  const patchView = (patch: Partial<ProjectsTreeView>) => {
    setView((current) => {
      const next = { ...current, ...patch };
      writeProjectsTreeView(next);
      return next;
    });
  };

  const showAllProjects = view.showAllProjects !== false;

  const toggleAllProjects = () => {
    const next = !showAllProjects;
    if (next || activeId !== ALL_PROJECTS_ID) {
      patchView({ showAllProjects: next });
      return;
    }
    const fallback = ordered[0];
    if (!fallback) {
      patchView({ showAllProjects: false });
      return;
    }
    void (async () => {
      if (!(await openSavedProject(fallback.id))) return;
      patchView({ showAllProjects: false });
    })();
  };

  const toggleSingleOpen = () => {
    void useSettings
      .getState()
      .saveSingleProjectOpen(!singleOpen)
      .catch((caught) => notice(messageOf(caught)));
  };

  const loadProject = useCallback((project: Project) => {
    const key = projectKey(project.path);
    const ticket = (loads.current[key] ?? 0) + 1;
    loads.current[key] = ticket;
    setChats((current) => ({
      ...current,
      [key]: { agents: current[key]?.agents ?? [], loading: (current[key]?.agents.length ?? 0) === 0, error: null },
    }));
    void (async () => {
      if (agentNames.length === 0) {
        if (loads.current[key] === ticket) {
          setChats((current) => ({ ...current, [key]: { agents: [], loading: false, error: runtime?.message ?? null } }));
        }
        return;
      }
      const agents = await Promise.all(
        agentNames.map(async (name) => {
          try {
            const sessions = await agentSessions(project.path, name);
            return { name, sessions: sessions.filter((session) => !closing.current.has(closingKey(project.path, name, session.name))), error: null };
          } catch (caught) {
            return { name, sessions: [], error: messageOf(caught) };
          }
        }),
      );
      if (loads.current[key] !== ticket) return;
      setChats((current) => ({ ...current, [key]: { agents, loading: false, error: null } }));
    })();
  }, [agentNames, runtime?.message]);

  useEffect(() => {
    for (const project of projectRows) loadProject(project);
  }, [projectRows, loadProject]);

  useEffect(() => {
    if (!liveKey) return;
    const selected = projectRows.find((project) => project.id === activeId);
    if (selected) loadProject(selected);
  }, [activeId, projectRows, liveKey, loadProject]);

  useEffect(() => {
    if (!summaryStamp) return;
    const path = summaryStamp.split("\0")[0] ?? "";
    const project = projectRows.find((item) => projectKey(item.path) === path);
    if (project) loadProject(project);
  }, [summaryStamp, projectRows, loadProject]);

  const targetStamp = useMemo(
    () =>
      projectRows
        .map((project) => {
          const agents = chats[projectKey(project.path)]?.agents ?? [];
          return `${projectKey(project.path)}:${agents.flatMap((agent) => agent.sessions.map((session) => `${agent.name}/${session.name}`)).join(",")}`;
        })
        .join("|"),
    [projectRows, chats],
  );
  const chatsRef = useRef(chats);
  const orderedRef = useRef(projectRows);
  chatsRef.current = chats;
  orderedRef.current = projectRows;

  useEffect(() => {
    if (!runtime?.ready) return;
    let cancel = false;
    let busy = false;
    const poll = async () => {
      if (busy || cancel) return;
      const targets: { project: string; agent: string; session: string }[] = [];
      for (const project of orderedRef.current) {
        for (const agent of chatsRef.current[projectKey(project.path)]?.agents ?? []) {
          for (const session of agent.sessions) targets.push({ project: project.path, agent: agent.name, session: session.name });
        }
      }
      if (targets.length === 0) return;
      busy = true;
      try {
        const updates = await pollSessionStatuses(targets, () => cancel);
        if (!cancel && Object.keys(updates).length > 0) setProcessStatus((current) => ({ ...current, ...updates }));
      } finally {
        busy = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 5000);
    return () => {
      cancel = true;
      window.clearInterval(timer);
    };
  }, [runtime?.ready, targetStamp]);

  const statusFor = (projectPath: string, agent: string, session: string) => {
    const live = Boolean(liveProject && sameProject(liveProject, projectPath) && liveRunning.has(`${agent}\0${session}`));
    return chatStatus(activity[activityKey(projectPath, agent, session)], processStatus[activityKey(projectPath, agent, session)], live);
  };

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

  const startAgent = (project: Project) => {
    void (async () => {
      if (!(await openSavedProject(project.id))) return;
      const store = useAgents.getState();
      const current = store.project && sameProject(store.project, project.path) ? store.active.agent : "";
      const agent = [current, useSettings.getState().agents.defaultAgent, agentNames[0] ?? ""].find((name) =>
        agentNames.some((item) => item.toLowerCase() === name.toLowerCase()),
      );
      if (!agent) return;
      const name = store.createSession(agent);
      if (!name) return;
      setOpen(projectKey(project.path), true);
      useEditor.getState().openAgent(agent, name);
    })();
  };

  const startAgentChat = (project: Project, agent: string) => {
    void (async () => {
      if (!(await openSavedProject(project.id))) return;
      const name = useAgents.getState().createSession(agent);
      if (!name) return;
      setOpen(projectKey(project.path), true);
      useEditor.getState().openAgent(agent, name);
    })();
  };

  const removeProject = (project: Project) => {
    void (async () => {
      if (project.id === useProjects.getState().activeId && !(await confirmLeaveProject("remove this project"))) return;
      await useProjects.getState().remove(project.id);
    })();
  };

  const expandAll = () => {
    const next: Record<string, boolean> = {};
    for (const project of projectRows) next[projectKey(project.path)] = true;
    setExpanded(next);
    writeState(TREE_KEY, next);
    setCollapsedAgents({});
  };

  const collapseAll = () => {
    setExpanded({});
    writeState(TREE_KEY, {});
  };

  const notice = (text: string) => usePrompts.getState().setNotice(text);

  const toggleFiles = (project: Project) => {
    void (async () => {
      const layout = useLayout.getState();
      const explorerSide = sideOf(layout, "explorer");
      const projectsSide = sideOf(layout, "projects");
      const explorer = explorerSide ? layout[explorerSide] : null;
      const showingThis = Boolean(explorer?.open && explorer.active === "explorer" && useProjects.getState().activeId === project.id);
      if (showingThis) {
        if (explorerSide && explorerSide === projectsSide) useLayout.getState().showTool("projects");
        else useLayout.getState().toggleTool("explorer");
        return;
      }
      if (!(await openSavedProject(project.id))) return;
      useLayout.getState().showTool("explorer");
    })();
  };

  const openProjectTerminal = (project: Project) => {
    void (async () => {
      if (!(await openSavedProject(project.id))) return;
      if (!useEditor.getState().openTerminal(project.path)) notice("Could not open a terminal.");
    })();
  };

  /** Hides the chats and their tabs at once. acpx shuts the agent down in the background. */
  const dropChats = (project: Project, agent: string, names: string[]) => {
    if (names.length === 0) return;
    const keys = names.map((name) => closingKey(project.path, agent, name));
    for (const key of keys) closing.current.add(key);
    const hidden = new Set(names);
    setChats((cache) => {
      const key = projectKey(project.path);
      const entry = cache[key];
      if (!entry) return cache;
      return {
        ...cache,
        [key]: {
          ...entry,
          agents: entry.agents.map((item) => (item.name === agent ? { ...item, sessions: item.sessions.filter((row) => !hidden.has(row.name)) } : item)),
        },
      };
    });
    closeAgentEditorTabs(project.path, agent, names);
    void (async () => {
      const result = await useAgents.getState().closeChats(project.path, agent, names);
      for (const key of keys) closing.current.delete(key);
      loadProject(project);
      if (result.error) notice(result.error);
    })();
  };

  const closeChats = (project: Project, agent: AgentChats) =>
    dropChats(
      project,
      agent.name,
      agent.sessions.map((session) => session.name),
    );

  const dropChatsRef = useRef(dropChats);
  dropChatsRef.current = dropChats;
  useEffect(() => {
    return registerProjectChatDismiss((project, agent, names) => {
      const state = useProjects.getState();
      const match =
        state.projects.find((item) => sameProject(item.path, project)) ??
        (state.allProjectsPath && sameProject(state.allProjectsPath, project)
          ? { id: ALL_PROJECTS_ID, name: "ALL PROJECTS", path: state.allProjectsPath, pinned: false, lastOpenedAt: 0 }
          : null);
      if (!match) {
        void useAgents.getState().closeChats(project, agent, names);
        return;
      }
      dropChatsRef.current(match, agent, names);
    });
  }, []);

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

  const addDropped = useCallback(async (paths: string[]) => {
    const now = Date.now();
    if (now - acceptedDrop.current < 400) return;
    acceptedDrop.current = now;
    const folders: string[] = [];
    for (const path of paths) {
      try {
        const stat = await statPath(path, "");
        if (stat.exists && stat.folder) folders.push(path);
      } catch {
        // A path that cannot be opened is not a project folder.
      }
    }
    if (folders.length === 0) return;
    const state = useProjects.getState();
    const switching = folders.some((path) => {
      const existing = state.projects.find((item) => sameProject(item.path, path));
      return !existing || existing.id !== state.activeId;
    });
    if (switching && !(await confirmLeaveProject())) return;
    for (const path of folders) await useProjects.getState().add(path);
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let cancel = false;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "leave") {
          setDragOver(false);
          return;
        }
        const inside = pointInTree(rootRef.current, payload.position);
        if (payload.type === "drop") {
          setDragOver(false);
          if (inside) void addDropped(payload.paths);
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
  }, [addDropped]);

  const onDomDrop = (event: ReactDragEvent) => {
    event.preventDefault();
    setDragOver(false);
    const paths = [...event.dataTransfer.files]
      .map((file) => (file as File & { path?: string }).path)
      .filter((path): path is string => Boolean(path));
    if (paths.length > 0) void addDropped(paths);
  };

  const showMenu = (event: MouseEvent, next: TreeMenu) => {
    const target = event.target;
    if (target instanceof Element && target.closest("input, textarea")) return;
    event.preventDefault();
    event.stopPropagation();
    setMenu(next);
  };

  const openedMenu = () => {
    if (!menu) return null;
    const close = () => setMenu(null);
    const copyText = (text: string) => {
      close();
      void navigator.clipboard.writeText(text);
    };
    switch (menu.kind) {
      case "project": {
        const project = menu.project;
        const projectTabs = tabsByProject.get(project.id) ?? [];
        const projectAgents = chats[projectKey(project.path)]?.agents ?? [];
        const projectChatCount = projectAgents.reduce((total, agent) => total + agent.sessions.length, 0);
        return (
          <ContextMenu id={domId("project-menu", project.id)} label={project.name} x={menu.x} y={menu.y} scrollParentId="projects-list" onClose={close}>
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
            {view.tabs === "flat" && !view.agentsOnly && projectTabs.length > 0 ? (
              <ContextMenuItem
                id={domId("project-menu-close-tabs", project.id)}
                icon={<XCircle />}
                label="Close all tabs"
                onClick={() => {
                  close();
                  void closeProjectTabs(project.path, projectTabs);
                }}
              />
            ) : null}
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
            {project.id === ALL_PROJECTS_ID ? null : (
              <>
                <ContextMenuItem
                  id={domId("project-menu-pin", project.id)}
                  icon={project.pinned ? <PinOff /> : <Pin />}
                  label={project.pinned ? "Unpin" : "Pin"}
                  onClick={() => {
                    close();
                    void useProjects.getState().togglePin(project.id);
                  }}
                />
                <ContextMenuItem
                  id={domId("project-menu-remove", project.id)}
                  icon={<Trash2 />}
                  label="Remove"
                  danger
                  onClick={() => {
                    close();
                    removeProject(project);
                  }}
                />
              </>
            )}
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
              label="Open in terminal"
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
        const tabs = tabsByProject.get(project.id) ?? [];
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
      case "tab": {
        const project = menu.project;
        const tab = menu.tab;
        const tabKey = `${project.id}:${tab.id}`;
        const places = tabLocations(project.path, tab);
        const tabs = tabsByProject.get(project.id) ?? [];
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
                void openSavedProjectTab(project, tab);
              }}
            />
            <ContextMenuItem
              id={domId("project-tab-menu-close", tabKey)}
              icon={<X />}
              label="Close"
              onClick={() => closeListed([tab])}
            />
            <ContextMenuItem
              id={domId("project-tab-menu-close-above", tabKey)}
              icon={<XCircle />}
              label="Close above"
              disabled={above.length === 0}
              onClick={() => {
                const current = listedTabs(project.path);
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
                const current = listedTabs(project.path);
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
                closeListed(listedTabs(project.path).filter((item) => tabIsFinished(project.path, item, dirtyNow, liveNow)));
              }}
            />
            <ContextMenuItem
              id={domId("project-tab-menu-close-others", tabKey)}
              icon={<XCircle />}
              label="Close other tabs"
              disabled={above.length + below.length === 0}
              onClick={() => closeListed(listedTabs(project.path).filter((item) => item.id !== tab.id && !item.pinned))}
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
        const sessions = chats[projectKey(project.path)]?.agents.find((item) => item.name === agentName)?.sessions ?? [];
        const index = sessions.findIndex((item) => item.name === session.name);
        const above = index < 0 ? [] : sessions.slice(0, index);
        const below = index < 0 ? [] : sessions.slice(index + 1);
        const finished = sessions.filter((item) => chatIsFinished(statusFor(project.path, agentName, item.name)));
        const closeListed = (targets: AgentSession[]) => {
          close();
          dropChats(project, agentName, targets.map((item) => item.name));
        };
        return (
          <ContextMenu id={domId("project-chat-menu", chatKey)} label={chatLabel(session)} x={menu.x} y={menu.y} scrollParentId="projects-list" onClose={close}>
            <ContextMenuItem
              id={domId("project-chat-menu-open", chatKey)}
              icon={<MessageSquare />}
              label="Open"
              onClick={() => {
                close();
                void openSavedProjectChat(project, agentName, session.name);
              }}
            />
            <ContextMenuItem
              id={domId("project-chat-menu-rename", chatKey)}
              icon={<Pencil />}
              label="Rename"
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
              icon={<X />}
              label="Close"
              onClick={() => closeListed([session])}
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
      case "panel":
        return (
          <ContextMenu id="projects-panel-menu" label="Projects" x={menu.x} y={menu.y} scrollParentId="projects-list" onClose={close}>
            <ContextMenuItem
              id="projects-panel-menu-add"
              icon={<FolderPlus />}
              label="Add project"
              onClick={() => {
                close();
                onAddProject();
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
            <ContextMenuSeparator id="projects-panel-menu-separator" />
            <ContextMenuItem
              id="projects-panel-menu-single"
              icon={<FolderOpenDot />}
              label="Keep one project open"
              title={singleOpen ? "Keep one project open: on" : "Keep one project open: off"}
              onClick={() => {
                close();
                toggleSingleOpen();
              }}
            />
          </ContextMenu>
        );
    }
  };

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
      onContextMenu={(event) => {
        const target = event.target;
        if (event.defaultPrevented || (target instanceof Element && target.closest("input, textarea"))) return;
        event.preventDefault();
        setMenu({ kind: "panel", x: event.clientX, y: event.clientY });
      }}
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden select-none", dragOver && "bg-sky-500/10 ring-1 ring-sky-500 ring-inset")}
    >
      <div id="projects-header" className="flex h-8 shrink-0 items-center gap-1 px-1">
        <div
          id="projects-root"
          className="pointer-events-none flex h-6 min-w-0 flex-1 items-center rounded px-2 text-left text-[11px] font-semibold tracking-wide text-zinc-400 uppercase select-none"
        >
          Projects
        </div>
        <HeaderButton
          id="projects-all-projects"
          label={showAllProjects ? "Hide All Projects" : "Show All Projects"}
          pressed={showAllProjects}
          onClick={toggleAllProjects}
        >
          <Folders id="projects-all-projects-icon" size={14} />
        </HeaderButton>
        {singleOpen ? null : (
          <HeaderButton id="projects-expand-all" label="Expand all" onClick={expandAll}>
            <ChevronsUpDown id="projects-expand-all-icon" size={14} />
          </HeaderButton>
        )}
        <HeaderButton id="projects-collapse-all" label="Collapse all" onClick={collapseAll}>
          <ChevronsDownUp id="projects-collapse-all-icon" size={14} />
        </HeaderButton>
        <HeaderButton id="projects-add" label="Add project folder" onClick={onAddProject}>
          <FolderPlus id="projects-add-icon" size={14} />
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
            setSettingsMenu((current) => (current ? null : { x: rect.left, y: rect.bottom + 4, right: rect.right }));
          }}
          className={cn(
            "flex size-6 items-center justify-center rounded",
            settingsMenu ? "bg-sky-500/20 text-sky-300" : "text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200",
          )}
        >
          <Ellipsis id="projects-tree-settings-icon" size={14} />
        </button>
      </div>
      <div id="projects-list" role="tree" aria-label="Projects" className="min-h-0 min-w-0 flex-1 overflow-auto pb-4">
        {ordered.length === 0 ? (
          <p id="projects-empty" className="px-3 py-2 text-xs text-zinc-600">
            Add a folder, or drop one here. Each project keeps its own editor tabs, files, and chats.
          </p>
        ) : (
          projectRows.map((project) => {
            const key = projectKey(project.path);
            const open = Boolean(expanded[key]);
            const cache = chats[key];
            const shown = (cache?.agents ?? []).filter((agent) => agent.sessions.length > 0 || agent.error);
            const current = activeId === project.id;
            const sessions = (cache?.agents ?? []).flatMap((agent) => agent.sessions.map((session) => ({ agent: agent.name, session: session.name })));
            const chatCount = (cache?.agents ?? []).reduce((total, agent) => total + agent.sessions.length, 0);
            const summary = rollupActivity(projectChatStatuses(project.path, sessions, activity, processStatus, liveProject, liveRunning));
            const tabs = tabsByProject.get(project.id) ?? [];
            const tabsKey = `${project.id}:tabs`;
            const tabsOpen = !collapsedAgents[tabsKey];
            const orderedSessions = (agentName: string, sessions: AgentSession[]) => {
              if (!view.runningFirst) return sessions;
              return [...sessions].sort((left, right) => {
                const rank = (session: AgentSession) => (statusFor(project.path, agentName, session.name)?.kind === "running" ? 0 : 1);
                return rank(left) - rank(right);
              });
            };
            const flatChats = shown.flatMap((agent) => (agent.error ? [] : agent.sessions.map((session) => ({ agentName: agent.name, session }))));
            if (view.runningFirst) {
              flatChats.sort((left, right) => {
                const rank = (row: { agentName: string; session: AgentSession }) =>
                  statusFor(project.path, row.agentName, row.session.name)?.kind === "running" ? 0 : 1;
                return rank(left) - rank(right);
              });
            }
            const tabRow = (tab: Tab, depth: number) => {
              const tabKey = `${project.id}:${tab.id}`;
              const focused = focusedKey === `tab\0${key}\0${tab.id}`;
              const iconPath = tab.kind === "file" || tab.kind === "diff" ? tab.path : tab.kind === "stash" ? tab.path : null;
              const browser = tab.kind === "browser";
              return (
                <div
                  id={domId("project-tab", tabKey)}
                  key={tabKey}
                  role="treeitem"
                  aria-selected={focused}
                  tabIndex={0}
                  title={tab.kind === "terminal" ? tab.cwd : tabTitle(tab)}
                  onClick={() => void openSavedProjectTab(project, tab)}
                  onContextMenu={(event) => showMenu(event, { kind: "tab", project, tab, x: event.clientX, y: event.clientY })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && event.target === event.currentTarget) void openSavedProjectTab(project, tab);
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
                    <SquareTerminal id={domId("project-tab-icon", tabKey)} size={12} className={cn("shrink-0", tab.exited ? "text-zinc-600" : "text-emerald-400")} />
                  ) : (
                    <Files id={domId("project-tab-icon", tabKey)} size={12} className="shrink-0 text-zinc-500" />
                  )}
                  <span id={domId("project-tab-name", tabKey)} className={cn("min-w-0 flex-1 truncate", focused && "underline decoration-zinc-100 underline-offset-2")}>
                    {tabTitle(tab)}
                  </span>
                  <RowAction id={domId("project-tab-close", tabKey)} label="Close tab" onClick={() => void closeProjectTabs(project.path, [tab])}>
                    <X id={domId("project-tab-close-icon", tabKey)} size={12} />
                  </RowAction>
                </div>
              );
            };
            const chatRow = (agentName: string, session: AgentSession, depth: number) => {
              const agentKey = `${project.id}:${agentName}`;
              const chatKey = `${agentKey}:${session.name}`;
              const editing = renaming?.key === chatKey;
              const focused = focusedKey === `agent\0${key}\0${agentName}\0${session.name}`;
              const status = statusFor(project.path, agentName, session.name);
              return (
                <div
                  id={domId("project-chat", chatKey)}
                  key={chatKey}
                  role="treeitem"
                  aria-selected={focused}
                  tabIndex={editing ? -1 : 0}
                  title={editing ? undefined : chatLabel(session)}
                  onClick={() => {
                    if (!editing) void openSavedProjectChat(project, agentName, session.name);
                  }}
                  onContextMenu={(event) => showMenu(event, { kind: "chat", project, agent: agentName, session, x: event.clientX, y: event.clientY })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && event.target === event.currentTarget) void openSavedProjectChat(project, agentName, session.name);
                  }}
                  className={cn(
                    "group flex w-full cursor-pointer items-center gap-1 text-left hover:bg-zinc-800/60",
                    view.chatDetails && "py-1",
                    focused ? "font-bold text-zinc-100" : "text-zinc-400 hover:text-zinc-200",
                  )}
                  style={projectsRowStyle(depth, view.chatDetails)}
                >
                  {hasAgentBrand(agentName) ? (
                    <AgentBrandIcon id={domId("project-chat-icon", chatKey)} agent={agentName} className="size-3" />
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
                      onFocus={() => {
                        renameArmed.current = true;
                      }}
                      onChange={(event) => {
                        const next = { key: chatKey, value: event.target.value };
                        renamingRef.current = next;
                        setRenaming(next);
                      }}
                      onKeyDown={(event) => {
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
                      className={cn("min-w-0 flex-1", view.chatDetails ? "break-words whitespace-normal" : "truncate", focused && "underline decoration-zinc-100 underline-offset-2")}
                    >
                      {chatLabel(session)}
                    </span>
                  )}
                  {editing || !status ? null : (
                    <StatusMark
                      id={domId("project-chat-status", chatKey)}
                      status={status}
                      stopLabel="Stop this chat"
                      stopping={Boolean(stopping[activityKey(project.path, agentName, session.name)])}
                      onStop={() => stopChats(project, agentName, [session.name])}
                    />
                  )}
                  {editing ? null : (
                    <>
                      <RowAction id={domId("project-chat-rename", chatKey)} label="Rename chat" onClick={() => startRename(chatKey, session)}>
                        <Pencil id={domId("project-chat-rename-icon", chatKey)} size={12} />
                      </RowAction>
                      <RowAction id={domId("project-chat-close", chatKey)} label="Close chat" onClick={() => removeChat(project, agentName, session)}>
                        <X id={domId("project-chat-close-icon", chatKey)} size={12} />
                      </RowAction>
                    </>
                  )}
                </div>
              );
            };
            return (
              <div id={domId("project-node", project.id)} key={project.id} role="none">
                <div
                  id={domId("project-row", project.id)}
                  role="treeitem"
                  aria-expanded={open}
                  aria-selected={current}
                  title={project.path}
                  onClick={(event) => {
                    const target = event.target;
                    const button = target instanceof Element ? target.closest("button") : null;
                    if (button?.id.startsWith("project-files") || button?.id.startsWith("project-chevron")) return;
                    if (!open) setOpen(key, true);
                    void openSavedProject(project.id);
                  }}
                  onContextMenu={(event) => showMenu(event, { kind: "project", project, x: event.clientX, y: event.clientY })}
                  className={cn(
                    "group flex cursor-pointer items-center gap-1",
                    current ? "row-selected text-zinc-100" : "text-zinc-300 hover:bg-zinc-800/60",
                  )}
                  style={projectsRowStyle(0)}
                >
                  <Chevron
                    id={domId("project-chevron", project.id)}
                    open={open}
                    onClick={(event) => {
                      event.stopPropagation();
                      setOpen(key, !open);
                    }}
                  />
                  {open ? (
                    <FolderOpen id={domId("project-icon", project.id)} size={14} className="shrink-0 text-sky-400" />
                  ) : (
                    <Folder id={domId("project-icon-closed", project.id)} size={14} className="shrink-0 text-sky-400" />
                  )}
                  <span
                    id={domId("project-name", project.id)}
                    onClick={(event) => {
                      event.stopPropagation();
                      const nextOpen = !open;
                      if (!nextOpen && !current) leaveClosed.current = key;
                      setOpen(key, nextOpen);
                      void (async () => {
                        const opened = await openSavedProject(project.id);
                        if (!opened && leaveClosed.current === key) leaveClosed.current = null;
                      })();
                    }}
                    className="min-w-0 flex-1 truncate"
                  >
                    {project.name || fileName(project.path)}
                  </span>
                  {summary ? <StatusMark id={domId("project-status", project.id)} status={summary.activity} count={summary.count} /> : null}
                  {project.pinned ? <Pin id={domId("project-pin", project.id)} size={11} className="shrink-0 text-zinc-500" /> : null}
                  {open && cache?.loading ? <Loader2 id={domId("project-loading", project.id)} size={12} className="shrink-0 animate-spin text-zinc-500" /> : null}
                  {view.agentsOnly ? null : (
                    <span
                      id={domId("project-tab-count", project.id)}
                      title={`${tabs.length} open ${tabs.length === 1 ? "tab" : "tabs"}`}
                      aria-label={`${tabs.length} open ${tabs.length === 1 ? "tab" : "tabs"}`}
                      className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-sky-500/30 px-1 text-[0.85em] leading-none font-semibold text-sky-100 tabular-nums"
                    >
                      {tabs.length}
                    </span>
                  )}
                  <span
                    id={domId("project-chat-count", project.id)}
                    title={`${chatCount} ${chatCount === 1 ? "chat" : "chats"}`}
                    aria-label={`${chatCount} ${chatCount === 1 ? "chat" : "chats"}`}
                    className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-violet-500/30 px-1 text-[0.85em] leading-none font-semibold text-violet-100 tabular-nums"
                  >
                    {chatCount}
                  </span>
                  <button
                    id={domId("project-files", project.id)}
                    type="button"
                    aria-pressed={filesProjectId === project.id}
                    aria-label={filesProjectId === project.id ? "Hide files" : "Show files"}
                    title={filesProjectId === project.id ? "Hide files" : "Show files"}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleFiles(project);
                    }}
                    onContextMenu={(event) => showMenu(event, { kind: "files", project, x: event.clientX, y: event.clientY })}
                    className={cn(
                      "relative z-10 flex size-4 shrink-0 items-center justify-center rounded",
                      filesProjectId === project.id ? "bg-sky-500/20 text-sky-300" : "text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200",
                    )}
                  >
                    <Files id={domId("project-files-icon", project.id)} size={13} />
                  </button>
                </div>
                {open ? (
                  <div id={domId("project-children", project.id)} role="group">
                    {!view.agentsOnly && view.tabs === "split" && tabs.length > 0 ? (
                      <div id={domId("project-tabs", project.id)} role="none">
                        <div
                          id={domId("project-tabs-row", project.id)}
                          role="treeitem"
                          aria-expanded={tabsOpen}
                          onClick={() => setCollapsedAgents((current) => ({ ...current, [tabsKey]: tabsOpen }))}
                          onContextMenu={(event) => showMenu(event, { kind: "tabs", project, x: event.clientX, y: event.clientY })}
                          className="group flex cursor-pointer items-center gap-1 text-zinc-300 hover:bg-zinc-800/60"
                          style={projectsRowStyle(1)}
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
                            {tabs.map((tab) => tabRow(tab, 2))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {!view.agentsOnly && view.tabs === "flat" ? tabs.map((tab) => tabRow(tab, 1)) : null}
                    {cache?.error ? (
                      <p id={domId("project-chats-error", project.id)} className="py-1 text-red-300" style={projectsNoteStyle(0)}>
                        {cache.error}
                      </p>
                    ) : null}
                    {view.agents === "provider" ? shown.map((agent) => {
                      const agentKey = `${project.id}:${agent.name}`;
                      const agentOpen = !collapsedAgents[agentKey];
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
                            onClick={() => setCollapsedAgents((current) => ({ ...current, [agentKey]: agentOpen }))}
                            onContextMenu={(event) => showMenu(event, { kind: "agent", project, agent: agent.name, x: event.clientX, y: event.clientY })}
                            className="group flex cursor-pointer items-center gap-1 text-zinc-300 hover:bg-zinc-800/60"
                            style={projectsRowStyle(1)}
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
                            {agentSummary ? (
                              <StatusMark
                                id={domId("project-agent-status", agentKey)}
                                status={agentSummary.activity}
                                count={agentSummary.count}
                                stopLabel={agentSummary.count > 1 ? `Stop ${agentSummary.count} running ${agent.name} chats` : `Stop running ${agent.name} chat`}
                                stopping={agent.sessions.some((session) => stopping[activityKey(project.path, agent.name, session.name)])}
                                onStop={() => stopChats(project, agent.name, runningChats(project, agent))}
                              />
                            ) : null}
                            {agent.sessions.length > 0 ? (
                              <RowAction id={domId("project-agent-close", agentKey)} label="Close chats" onClick={() => closeChats(project, agent)}>
                                <MessageSquareX id={domId("project-agent-close-icon", agentKey)} size={12} />
                              </RowAction>
                            ) : null}
                          </div>
                          {agentOpen ? (
                            <div id={domId("project-agent-chats", agentKey)} role="group">
                              {agent.error ? (
                                <p id={domId("project-agent-error", agentKey)} className="py-1 text-red-300" style={projectsNoteStyle(1)}>
                                  {agent.error}
                                </p>
                              ) : (
                                orderedSessions(agent.name, agent.sessions).map((session) => chatRow(agent.name, session, 2))
                              )}
                            </div>
                          ) : null}
                        </div>
                      );
                    }) : (
                      <>
                        {shown
                          .filter((agent) => agent.error)
                          .map((agent) => (
                            <p
                              id={domId("project-agent-error", `${project.id}:${agent.name}`)}
                              key={agent.name}
                              className="py-1 text-red-300"
                              style={projectsNoteStyle(0)}
                            >
                              {agent.error}
                            </p>
                          ))}
                        {flatChats.map((row) => chatRow(row.agentName, row.session, 1))}
                      </>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>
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
      {openedMenu()}
    </div>
  );
}

type StatusMarkProps = {
  id: string;
  status: AgentActivity;
  count?: number;
  /** Makes the running spinner a stop button. */
  onStop?: () => void;
  stopLabel?: string;
  stopping?: boolean;
};

function StatusMark({ id, status, count, onStop, stopLabel, stopping }: StatusMarkProps) {
  const title = count && count > 1 ? `${count} chats · ${status.label}` : status.detail ? `${status.label} · ${status.detail}` : status.label;
  const { Icon, tone } = statusIcon(status.kind);
  if (onStop && status.kind === "running") {
    const label = stopping ? "Stopping…" : `${stopLabel ?? "Stop"} (${title})`;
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
        <Loader2 id={`${id}-icon`} size={12} className={cn("animate-spin", !stopping && "group-hover/stop:hidden")} />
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

function RowAction({ id, label, danger, onClick, children }: { id: string; label: string; danger?: boolean; onClick: () => void; children: ReactNode }) {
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
