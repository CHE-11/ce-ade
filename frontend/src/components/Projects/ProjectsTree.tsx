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
  Files,
  Folder,
  FolderOpen,
  FolderOpenDot,
  FolderPlus,
  Globe,
  Loader2,
  MessageSquare,
  MessageSquareX,
  Pencil,
  Pin,
  PinOff,
  Sparkles,
  Square,
  SquareTerminal,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent, type ReactNode } from "react";
import type { AgentProcessStatus, AgentSession } from "../../../../types/agents";
import type { Project } from "../../../../types/git";
import { activityKey, chatStatus, pollSessionStatuses, projectChatStatuses, rollupActivity, type AgentActivity, type AgentActivityKind } from "../../lib/agent-activity";
import { chatLabel } from "../../lib/agent-summary";
import { selectableAgents } from "../../lib/agent-models";
import { agentSessions } from "../../lib/agent-client";
import { cn } from "../../lib/cn";
import { closeProjectTabs, confirmLeaveProject, usePrompts } from "../../lib/editor-actions";
import { openSavedProject, openSavedProjectChat, openSavedProjectTab } from "../../lib/open-project";
import { fileName, projectKey, sameProject } from "../../lib/paths";
import { useAgents } from "../../lib/stores/agents";
import { activeTabOf, closeAgentEditorTabs, listedTabs, tabTitle, useEditor } from "../../lib/stores/editor";
import { sideOf, useLayout } from "../../lib/stores/layout";
import { orderedProjects, useActiveProject, useProjects } from "../../lib/stores/projects";
import { useSettings } from "../../lib/stores/settings";
import { domId, messageOf } from "../../lib/tree";
import { statPath } from "../../lib/workbench-client";
import { readState, writeState } from "../../lib/workspace-state";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";
import { FileIcon } from "../Editor/FileIcon";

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

function chatName(session: AgentSession) {
  return session.title?.trim() || session.requestSummary?.trim() || session.name || "Chat";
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
  const active = useActiveProject();
  const explorerOpen = useLayout((state) => {
    const explorerSide = sideOf(state, "explorer");
    if (!explorerSide) return false;
    const slot = state[explorerSide];
    return slot.open && slot.active === "explorer";
  });
  const filesProjectId = explorerOpen ? (active?.id ?? null) : null;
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
  const [chats, setChats] = useState<Record<string, ChatCache>>({});
  const [menu, setMenu] = useState<{ project: Project; x: number; y: number } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [renaming, setRenaming] = useState<{ key: string; value: string } | null>(null);
  const [stopping, setStopping] = useState<Record<string, boolean>>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const renamingRef = useRef<{ key: string; value: string } | null>(null);
  const renameArmed = useRef(false);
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
  const ordered = useMemo(() => orderedProjects(projects), [projects]);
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
  const liveKey = liveProject && active && projectKey(liveProject) === projectKey(active.path) ? `${liveAgent}:${liveSessions.map((item) => `${item.name}:${item.title ?? ""}:${item.requestSummary ?? ""}`).join("|")}` : "";
  const summaryStamp = useAgents((state) => state.summaryStamp);
  const tabsByProject = useMemo(() => {
    const map = new Map<string, ReturnType<typeof listedTabs>>();
    for (const project of ordered) map.set(project.id, listedTabs(project.path));
    return map;
  }, [ordered, tabStamp, active?.path, savedRevision]);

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
    if (!active) return;
    const key = projectKey(active.path);
    setExpanded((current) => {
      const onlyThis = Object.keys(current).every((item) => item === key);
      if (current[key] && (!singleOpen || onlyThis)) return current;
      const next = singleOpen ? { [key]: true } : { ...current, [key]: true };
      writeState(TREE_KEY, next);
      return next;
    });
  }, [active?.path, singleOpen]);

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
            return { name, sessions: await agentSessions(project.path, name), error: null };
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
    for (const project of ordered) loadProject(project);
  }, [ordered, loadProject]);

  useEffect(() => {
    if (!active || !liveKey) return;
    loadProject(active);
  }, [active, liveKey, loadProject]);

  useEffect(() => {
    if (!summaryStamp) return;
    const path = summaryStamp.split("\0")[0] ?? "";
    const project = ordered.find((item) => projectKey(item.path) === path);
    if (project) loadProject(project);
  }, [summaryStamp, ordered, loadProject]);

  const targetStamp = useMemo(
    () =>
      ordered
        .map((project) => {
          const agents = chats[projectKey(project.path)]?.agents ?? [];
          return `${projectKey(project.path)}:${agents.flatMap((agent) => agent.sessions.map((session) => `${agent.name}/${session.name}`)).join(",")}`;
        })
        .join("|"),
    [ordered, chats],
  );
  const chatsRef = useRef(chats);
  const orderedRef = useRef(ordered);
  chatsRef.current = chats;
  orderedRef.current = ordered;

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

  const removeProject = (project: Project) => {
    void (async () => {
      if (project.id === useProjects.getState().activeId && !(await confirmLeaveProject("remove this project"))) return;
      await useProjects.getState().remove(project.id);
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

  const closeChats = (project: Project, agent: AgentChats) => {
    const names = agent.sessions.map((session) => session.name);
    if (names.length === 0) return;
    void (async () => {
      const result = await useAgents.getState().closeChats(project.path, agent.name, names);
      closeAgentEditorTabs(project.path, agent.name, result.closed);
      loadProject(project);
      if (result.error) notice(result.error);
    })();
  };

  const removeChat = (project: Project, agent: string, session: AgentSession) => {
    void (async () => {
      const result = await useAgents.getState().closeChats(project.path, agent, [session.name]);
      closeAgentEditorTabs(project.path, agent, result.closed);
      loadProject(project);
      if (result.error) notice(result.error);
    })();
  };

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

  return (
    <div
      id="projects-tree"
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
      className={cn("flex min-h-0 flex-1 flex-col select-none", dragOver && "bg-sky-500/10 ring-1 ring-sky-500 ring-inset")}
    >
      <div id="projects-header" className="flex h-8 shrink-0 items-center gap-1 px-1">
        <div
          id="projects-root"
          className="pointer-events-none flex h-6 min-w-0 flex-1 items-center rounded px-2 text-left text-[11px] font-semibold tracking-wide text-zinc-400 uppercase select-none"
        >
          Projects
        </div>
        <HeaderButton
          id="projects-single-open"
          label={singleOpen ? "Keep one project open: on" : "Keep one project open: off"}
          pressed={singleOpen}
          onClick={toggleSingleOpen}
        >
          <FolderOpenDot id="projects-single-open-icon" size={14} />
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
      </div>
      <div id="projects-list" role="tree" aria-label="Projects" className="min-h-0 flex-1 overflow-auto pb-4">
        {ordered.length === 0 ? (
          <p id="projects-empty" className="px-3 py-2 text-xs text-zinc-600">
            Add a folder, or drop one here. Each project keeps its own editor tabs, files, and chats.
          </p>
        ) : (
          ordered.map((project) => {
            const key = projectKey(project.path);
            const open = Boolean(expanded[key]);
            const cache = chats[key];
            const shown = (cache?.agents ?? []).filter((agent) => agent.sessions.length > 0 || agent.error);
            const current = active?.id === project.id;
            const sessions = (cache?.agents ?? []).flatMap((agent) => agent.sessions.map((session) => ({ agent: agent.name, session: session.name })));
            const summary = rollupActivity(projectChatStatuses(project.path, sessions, activity, processStatus, liveProject, liveRunning));
            const tabs = tabsByProject.get(project.id) ?? [];
            const tabsKey = `${project.id}:tabs`;
            const tabsOpen = !collapsedAgents[tabsKey];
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
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setMenu({ project, x: event.clientX, y: event.clientY });
                  }}
                  className={cn(
                    "group flex h-[22px] cursor-pointer items-center gap-1 pr-2 text-xs",
                    current ? "row-selected text-zinc-100" : "text-zinc-300 hover:bg-zinc-800/60",
                  )}
                  style={{ paddingLeft: 8 }}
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
                  <span id={domId("project-name", project.id)} className="min-w-0 flex-1 truncate">
                    {project.name || fileName(project.path)}
                  </span>
                  {summary ? <StatusMark id={domId("project-status", project.id)} status={summary.activity} count={summary.count} /> : null}
                  {project.pinned ? <Pin id={domId("project-pin", project.id)} size={11} className="shrink-0 text-zinc-500" /> : null}
                  {open && cache?.loading ? <Loader2 id={domId("project-loading", project.id)} size={12} className="shrink-0 animate-spin text-zinc-500" /> : null}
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
                    {tabs.length > 0 ? (
                      <div id={domId("project-tabs", project.id)} role="none">
                        <div
                          id={domId("project-tabs-row", project.id)}
                          role="treeitem"
                          aria-expanded={tabsOpen}
                          onClick={() => setCollapsedAgents((current) => ({ ...current, [tabsKey]: tabsOpen }))}
                          className="group flex h-[22px] cursor-pointer items-center gap-1 pr-2 text-xs text-zinc-300 hover:bg-zinc-800/60"
                          style={{ paddingLeft: 28 }}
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
                            {tabs.map((tab) => {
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
                                  onKeyDown={(event) => {
                                    if (event.key === "Enter" && event.target === event.currentTarget) void openSavedProjectTab(project, tab);
                                  }}
                                  className={cn(
                                    "group flex h-[22px] w-full cursor-pointer items-center gap-1 pr-2 text-left text-xs hover:bg-zinc-800/60",
                                    focused ? "font-bold text-zinc-100" : "text-zinc-400 hover:text-zinc-200",
                                  )}
                                  style={{ paddingLeft: 50 }}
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
                            })}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {cache?.error ? (
                      <p id={domId("project-chats-error", project.id)} className="py-1 pr-2 text-[11px] text-red-300" style={{ paddingLeft: 46 }}>
                        {cache.error}
                      </p>
                    ) : null}
                    {shown.map((agent) => {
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
                            className="group flex h-[22px] cursor-pointer items-center gap-1 pr-2 text-xs text-zinc-300 hover:bg-zinc-800/60"
                            style={{ paddingLeft: 28 }}
                          >
                            <Chevron
                              id={domId("project-agent-chevron", agentKey)}
                              open={agentOpen}
                              onClick={(event) => {
                                event.stopPropagation();
                                setCollapsedAgents((current) => ({ ...current, [agentKey]: agentOpen }));
                              }}
                            />
                            <Sparkles id={domId("project-agent-icon", agentKey)} size={13} className="shrink-0 text-violet-300" />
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
                                <p id={domId("project-agent-error", agentKey)} className="py-1 pr-2 text-[11px] text-red-300" style={{ paddingLeft: 66 }}>
                                  {agent.error}
                                </p>
                              ) : (
                                agent.sessions.map((session) => {
                                  const chatKey = `${agentKey}:${session.name}`;
                                  const editing = renaming?.key === chatKey;
                                  const focused = focusedKey === `agent\0${key}\0${agent.name}\0${session.name}`;
                                  const status = statusFor(project.path, agent.name, session.name);
                                  return (
                                    <div
                                      id={domId("project-chat", chatKey)}
                                      key={chatKey}
                                      role="treeitem"
                                      aria-selected={focused}
                                      tabIndex={editing ? -1 : 0}
                                      title={editing ? undefined : chatLabel(session)}
                                      onClick={() => {
                                        if (!editing) void openSavedProjectChat(project, agent.name, session.name);
                                      }}
                                      onKeyDown={(event) => {
                                        if (event.key === "Enter" && event.target === event.currentTarget) void openSavedProjectChat(project, agent.name, session.name);
                                      }}
                                      className={cn(
                                        "group flex h-[22px] w-full cursor-pointer items-center gap-1 pr-2 text-left text-xs hover:bg-zinc-800/60",
                                        focused ? "font-bold text-zinc-100" : "text-zinc-400 hover:text-zinc-200",
                                      )}
                                      style={{ paddingLeft: 50 }}
                                    >
                                      <MessageSquare id={domId("project-chat-icon", chatKey)} size={12} className="shrink-0 text-zinc-500" />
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
                                              finishRename(project, agent.name, session, chatKey, true);
                                            } else if (event.key === "Escape") {
                                              event.preventDefault();
                                              finishRename(project, agent.name, session, chatKey, false);
                                            }
                                          }}
                                          onBlur={() => {
                                            if (!renameArmed.current) return;
                                            finishRename(project, agent.name, session, chatKey, true);
                                          }}
                                          className="min-w-0 flex-1 bg-transparent text-xs text-zinc-100 outline-none select-text"
                                        />
                                      ) : (
                                        <span id={domId("project-chat-name", chatKey)} className={cn("min-w-0 flex-1 truncate", focused && "underline decoration-zinc-100 underline-offset-2")}>
                                          {chatLabel(session)}
                                        </span>
                                      )}
                                      {editing || !status ? null : (
                                        <StatusMark
                                          id={domId("project-chat-status", chatKey)}
                                          status={status}
                                          stopLabel="Stop this chat"
                                          stopping={Boolean(stopping[activityKey(project.path, agent.name, session.name)])}
                                          onStop={() => stopChats(project, agent.name, [session.name])}
                                        />
                                      )}
                                      {editing ? null : (
                                        <>
                                          <RowAction id={domId("project-chat-rename", chatKey)} label="Rename chat" onClick={() => startRename(chatKey, session)}>
                                            <Pencil id={domId("project-chat-rename-icon", chatKey)} size={12} />
                                          </RowAction>
                                          <RowAction id={domId("project-chat-delete", chatKey)} label="Delete chat" danger onClick={() => removeChat(project, agent.name, session)}>
                                            <Trash2 id={domId("project-chat-delete-icon", chatKey)} size={12} />
                                          </RowAction>
                                        </>
                                      )}
                                    </div>
                                  );
                                })
                              )}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>
      {menu ? (
        <ContextMenu id={domId("project-menu", menu.project.id)} label={menu.project.name} x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          <ContextMenuItem
            id={domId("project-menu-new-agent", menu.project.id)}
            icon={<Sparkles />}
            label="New agent"
            disabled={!runtime?.ready || agentNames.length === 0}
            title={!runtime?.ready ? "The agent runtime is not ready" : agentNames.length === 0 ? "No agents are available" : "Start a new agent chat"}
            onClick={() => {
              const project = menu.project;
              setMenu(null);
              startAgent(project);
            }}
          />
          <ContextMenuItem
            id={domId("project-menu-pin", menu.project.id)}
            icon={menu.project.pinned ? <PinOff /> : <Pin />}
            label={menu.project.pinned ? "Unpin" : "Pin"}
            onClick={() => {
              const id = menu.project.id;
              setMenu(null);
              void useProjects.getState().togglePin(id);
            }}
          />
          <ContextMenuItem
            id={domId("project-menu-remove", menu.project.id)}
            icon={<Trash2 />}
            label="Remove"
            danger
            onClick={() => {
              const project = menu.project;
              setMenu(null);
              removeProject(project);
            }}
          />
        </ContextMenu>
      ) : null}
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

function Chevron({ id, open, onClick }: { id: string; open: boolean; onClick: (event: MouseEvent) => void }) {
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <button id={id} type="button" aria-label={open ? "Collapse" : "Expand"} onClick={onClick} className="flex size-4 shrink-0 items-center justify-center text-zinc-500 hover:text-zinc-200">
      <Icon id={`${id}-icon`} size={13} />
    </button>
  );
}
