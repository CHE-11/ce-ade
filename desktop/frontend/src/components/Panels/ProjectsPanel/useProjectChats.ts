import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { attentionStatus } from "../../../../../../companion/src/lib/catalog";
import type { AgentSession, RunningAgentTurn } from "../../../../../types/agents";
import type { Project, RepoStatus } from "../../../../../types/git";
import { activityKey, projectChatStatus, projectChatActivity, type AgentActivity } from "../../../lib/agent-activity";
import { agentSessions, agentSessionPresence, runningAgentTurns, type SessionPresence } from "../../../lib/agent-client";
import { AGENT_DRAFT_PRESENCE_EVENT } from "../../../lib/agent-context";
import { selectableAgents } from "../../../lib/agent-models";
import { sessionSummary } from "../../../lib/agent/session-summary";
import { usePlanChats } from "../../../lib/agent/use-plan-chats";
import { useQuestionChats } from "../../../lib/agent/use-question-chats";
import { useApprovalChats } from "../../../lib/agent/use-approval-chats";
import { usePrompts } from "../../../lib/editor-actions";
import { repoStatuses } from "../../../lib/git-client";
import { inputBusy } from "../../../lib/input-gate";
import { openSavedProjectChat, openSavedProjectTab } from "../../../lib/open-project";
import { projectKey, sameProject } from "../../../lib/paths";
import { failedChatStart, isUnusedChat, withDraftChats } from "../../../lib/project-chat-drafts";
import { reconcile } from "../../../lib/runtime/background-jobs";
import { sessionKey, useAgents } from "../../../lib/stores/agents";
import { closeAgentEditorTabs, listedAgentTabs, useEditor, type Tab } from "../../../lib/stores/editor";
import { ALL_PROJECTS_ID, useProjects } from "../../../lib/stores/projects";
import { useSettings } from "../../../lib/stores/settings";
import { useConnect } from "../../../lib/stores/connect";
import { terminalStatus } from "../../../lib/stores/terminals";
import { showToast } from "../../../lib/stores/toasts";
import { messageOf } from "../../../lib/tree";
import { discardAbandonedChats, isAbandoned, isDraft } from "../../../lib/unused-chats";
import { foldersPresent } from "../../../lib/workbench-client";
import { readState, writeState } from "../../../lib/workspace-state";
import { loadSavedChats, watchSavedChats, withSavedChats } from "../../Agent/SavedTranscripts";
import { orderProjectChats } from "./project-chat-order";
import { indexTeams } from "./orchestrator-tree";
import { projectComparator } from "./project-order";
import { useProjectsTreeView } from "./useProjectsTreeView";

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

/** One snapshot covers all projects, including turns that outlived their window. */
function useRunningTurns(visible: boolean) {
  const [turns, setTurns] = useState<Record<string, RunningAgentTurn>>({});
  // Other devices start turns here without this window.
  const hosting = useConnect(state => !!state.view?.hosting && state.view.devices.some(device => device.role === "pilot"));
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let busy = false;
    const load = async () => {
      if (busy || cancelled) return;
      busy = true;
      try {
        const rows = await runningAgentTurns();
        if (cancelled) return;
        const next = Object.fromEntries(rows.map(row => [activityKey(row.project, row.agent, row.session), row]));
        setTurns(current => {
          const keys = Object.keys(next);
          const same = keys.length === Object.keys(current).length && keys.every(key =>
            current[key]?.turnId === next[key].turnId && current[key].recordId === next[key].recordId);
          return same ? current : next;
        });
      } catch {
        // Keep the last snapshot until the next successful read.
      } finally {
        busy = false;
      }
    };
    void load();
    const stop = reconcile(load, hosting ? 4_000 : 20_000, "focus");
    return () => {
      cancelled = true;
      stop();
    };
  }, [visible, hosting]);
  return turns;
}

export type AgentChats = { closedRecords?: string[]; name: string; sessions: AgentSession[]; error: string | null };

type ChatCache = {
  saved?: Awaited<ReturnType<typeof loadSavedChats>>;
  agents: AgentChats[];
  loading: boolean;
  error: string | null;
};

/** What the views last loaded. One that opens again shows this at once and refreshes it, instead of starting empty. */
const last: { chats: Record<string, ChatCache>; onDisk: Record<string, boolean>; git: Record<string, RepoStatus> } = { chats: {}, onDisk: {}, git: {} };

/** A load that was cut off when its view closed is not running anymore. */
function lastChats() {
  return Object.fromEntries(Object.entries(last.chats).map(([key, cache]) => [key, { ...cache, loading: false, error: null }]));
}

const HIDDEN_CHATS = "projects-tree-hidden-chats";
type HiddenChats = Record<string, string[]>;

export function closingKey(projectPath: string, agent: string, name: string) {
  return `${projectKey(projectPath)}\0${agent}\0${name}`;
}

/** A chat is finished when it is not running and does not need attention. */
export function chatIsFinished(status: AgentActivity | null) {
  return !attentionStatus(status?.kind);
}

const notice = (text: string) => usePrompts.getState().setNotice(text);

type Options = {
  visible: boolean;
  /** The project list or dashboard is on screen. */
  treeVisible: boolean;
  /** Chat activity is needed, including for Focus while the list itself is hidden. */
  activityVisible: boolean;
  /** Tree rows by project key. The live project's synced chats load while its row is open. */
  expanded?: Record<string, boolean>;
};

/** Every project's chats, Git status and agent activity. Shared by the Projects panel and the Dashboard. */
export function useProjectChats({ visible, treeVisible, activityVisible, expanded }: Options) {
  const view = useProjectsTreeView();
  const visibleRef = useRef(activityVisible);
  visibleRef.current = activityVisible;
  const projects = useProjects((state) => state.projects);
  const activeId = useProjects((state) => state.activeId);
  const runtime = useAgents((state) => state.runtime);
  const liveAgent = useAgents((state) => state.active.agent);
  const liveSessions = useAgents((state) => state.sessions);
  const liveProject = useAgents((state) => state.project);
  const questions = useQuestionChats();
  const waitingPlans = usePlanChats();
  const approvals = useApprovalChats();
  const activity = useAgents((state) => state.activity);
  const liveRunningKey = useAgents(state => sessionSummary(state.states).runningNames);
  const liveRunning = useMemo(() => new Set(liveRunningKey ? liveRunningKey.split("\n") : []), [liveRunningKey]);
  const turns = useRunningTurns(activityVisible);
  const customAgents = useSettings((state) => state.agents.customAgents);
  const enabledAgents = useSettings((state) => state.agents.enabledAgents);
  const agentOrder = useSettings((state) => state.agents.agentOrder);
  const [chats, setChats] = useState<Record<string, ChatCache>>(lastChats);
  /** projectKey -> the folder exists on this computer. Unchecked keys stay out of the map. */
  const [onDisk, setOnDisk] = useState<Record<string, boolean>>(() => last.onDisk);
  const [gitStatuses, setGitStatuses] = useState<Record<string, RepoStatus>>(() => last.git);
  useEffect(() => {
    last.chats = chats;
    last.onDisk = onDisk;
    last.git = gitStatuses;
  }, [chats, onDisk, gitStatuses]);
  const editorProject = useEditor((state) => state.project);
  const tabStamp = useEditor((state) => state.groups.map((group) => group.tabs.map((id) => {
    const tab = state.tabs[id];
    return tab?.kind === "terminal" ? `${id}:${tab.key}:${tab.shell}:${terminalStatus(tab)}` : id;
  }).join("\0")).join("|"));
  const savedRevision = useEditor((state) => state.savedRevision);
  const loads = useRef<Record<string, number>>({});
  /** Chats whose close is still running. A reload must not bring them back. */
  const closing = useRef(new Set<string>());
  const pendingOpens = useRef(new Map<string, AbortController>());
  useEffect(() => () => {
    for (const request of pendingOpens.current.values()) request.abort();
    pendingOpens.current.clear();
  }, []);
  const compareProjects = useMemo(() => projectComparator(view.projectSort, view.manualProjectOrder),
    [view.projectSort, view.manualProjectOrder]);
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

  const statusFor = useCallback((path: string, agent: string, session: AgentSession) => {
    const key = activityKey(path, agent, session.name);
    const live = Boolean(liveProject && sameProject(liveProject, path) && liveRunning.has(`${agent}\0${session.name}`));
    return projectChatStatus(activity[key], turns[key], session.recordId, live, session.orchestration?.phase);
  }, [activity, turns, liveProject, liveRunning]);

  const plans = useMemo(() => {
    const listed = new Set<string>();
    if (!waitingPlans.length) return listed;
    for (const project of ordered) {
      for (const agent of chats[projectKey(project.path)]?.agents ?? []) {
        for (const session of agent.sessions) {
          const key = activityKey(project.path, agent.name, session.name);
          if (waitingPlans.includes(key) && statusFor(project.path, agent.name, session)?.kind !== "running") listed.add(key);
        }
      }
    }
    return listed;
  }, [waitingPlans, ordered, chats, statusFor]);

  const attentionIds = useMemo(() => {
    if (!view.needsAttentionOnly) return null;
    const ids = new Set<string>();
    for (const project of ordered) {
      const key = projectKey(project.path);
      const cache = chats[key];
      const sessions = withSavedChats(cache?.agents ?? [], cache?.saved ?? [], true).flatMap(agent =>
        agent.sessions.filter(session => !session.transcript).map(session => ({ agent: agent.name, session: session.name, recordId: session.recordId, phase: session.orchestration?.phase })),
      );
      const { statuses, hasApproval, hasQuestion, hasPlan } = projectChatActivity(
        project.path, sessions, activity, turns, liveProject, liveRunning, { approvals, questions, plans },
      );
      if (hasApproval || hasQuestion || hasPlan || statuses.some(status => !chatIsFinished(status))) {
        ids.add(project.id);
      }
    }
    return ids;
  }, [view.needsAttentionOnly, ordered, chats, activity, turns, liveProject, liveRunning, questions, approvals, plans]);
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

  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const hasWork = useCallback((path: string, agent: string, name: string) => {
    const store = useAgents.getState();
    const key = activityKey(path, agent, name);
    if (store.hasChatWork(path, agent, name)) return true;
    const record = store.activity[key];
    if (record) return record.activity.kind === "running";
    const turn = turnsRef.current[key];
    if (!turn) return false;
    const listed = chatsRef.current[projectKey(path)]?.agents.find(item => item.name === agent)?.sessions.find(row => row.name === name);
    return !listed || listed.recordId === turn.recordId;
  }, []);

  // Initial loads and sync notifications share one snapshot per project. A slow
  // read from before an archive must not overwrite a newer listing.
  const savedLoads = useRef(new WeakMap<AgentChats[], symbol>());
  const refreshSaved = useCallback(async (project: Project, agents: AgentChats[]) => {
    const key = projectKey(project.path);
    const request = Symbol();
    savedLoads.current.set(agents, request);
    let result: Partial<ChatCache>;
    try {
      result = { saved: await loadSavedChats(project.path, agents, true), error: null };
    } catch (reason) {
      result = { error: messageOf(reason) };
    }
    if (savedLoads.current.get(agents) !== request) return;
    savedLoads.current.delete(agents);
    setChats(current => current[key]?.agents === agents
      ? { ...current, [key]: { ...current[key], ...result } }
      : current);
  }, []);

  const folder = useSettings(state => state.settings?.settingsFolder);
  useEffect(() => {
    if (!visible || !expanded) return;
    return watchSavedChats(() => {
      for (const project of ordered) {
        const key = projectKey(project.path);
        const cache = chatsRef.current[key];
        if (expanded[key] && onDisk[key] && cache && !cache.loading && project.id !== ALL_PROJECTS_ID) {
          void refreshSaved(project, cache.agents);
        }
      }
    });
  }, [visible, expanded, ordered, onDisk, refreshSaved]);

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
      void refreshSaved(project, agents);
    })();
  }, [agentNames, onDisk, runtime?.message, hasWork, refreshSaved, folder]);

  useEffect(() => {
    if (!treeVisible) return;
    const stop = listen<{ project: string }>("orchestrator-changed", ({ payload }) => {
      const owner = projects.find(p => projectKey(p.path) === projectKey(payload.project));
      if (owner) loadProject(owner);
    });
    return () => { void stop.then(unlisten => unlisten()); };
  }, [treeVisible, projects, loadProject]);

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

  /** Running turns of chats that this window did not start, by key with their project. */
  const foreignTurns = useRef(new Map<string, string>());
  useEffect(() => {
    if (!activityVisible) return;
    const changed = new Set<string>();
    for (const [key, project] of foreignTurns.current) if (!turns[key]) {
      foreignTurns.current.delete(key);
      changed.add(project);
    }
    for (const [key, turn] of Object.entries(turns)) {
      if (foreignTurns.current.has(key) || useAgents.getState().hasChatWork(turn.project, turn.agent, turn.session)) continue;
      const project = projectKey(turn.project);
      foreignTurns.current.set(key, project);
      const listed = chatsRef.current[project]?.agents.find(item => item.name === turn.agent)?.sessions.some(row => row.name === turn.session);
      if (!listed) changed.add(project);
    }
    for (const project of ordered) if (changed.has(projectKey(project.path))) loadProject(project);
  }, [turns, activityVisible]);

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

  const displayedChats = (project: Project, saved: ChatCache["saved"] = []) => {
    const local = withSavedChats(chats[projectKey(project.path)]?.agents ?? [], saved, true);
    const tabs = agentTabsByProject.get(project.id) ?? [];
    // Text typed before the tab was closed is still a draft.
    const closed = local.flatMap(agent => agent.sessions.filter(row => isUnusedChat(row)).map(row => ({ agent: agent.name, session: row.name })));
    const drafts = [...tabs, ...closed].filter(tab => !closing.current.has(closingKey(project.path, tab.agent, tab.session)) &&
      isDraft(project.path, tab.agent, tab.session));
    const agents = withDraftChats(local, drafts, project.path);
    const running = (agent: string, session: AgentSession) => statusFor(project.path, agent, session)?.kind === "running";
    const { members, active } = indexTeams(agents, running);
    const rank = (agent: string, session: AgentSession) => active.has(session) || running(agent, session) ? 0 : 1;
    const nested = new Set<AgentSession>();
    for (const group of members.values()) {
      if (!group.sessions.length) continue;
      orderProjectChats([group], { ...view, agents: "provider" }, rank, tabs, project.id);
      for (const child of group.sessions) nested.add(child);
    }
    const visible = agents.map((agent) => ({
      ...agent,
      sessions: agent.sessions.filter((session) =>
        session.transcript ? !hiddenChats[project.id]?.includes(session.transcript.id)
          : !nested.has(session) && (!!session.orchestratorId || !isAbandoned(project.path, agent.name, session, tabs)),
      ),
    })).filter((agent) => agent.sessions.length || agent.error);
    const result = orderProjectChats(visible, view, rank, tabs, project.id);
    // Keep the complete list for activity, archives and editor navigation. Only
    // rendering applies the collapse preference, never the project totals.
    if (nested.size) {
      for (const agent of result.shown) {
        agent.sessions = agent.sessions.flatMap(session => [session, ...(members.get(session)?.sessions ?? [])]);
      }
      result.flatChats = result.flatChats.flatMap(row => [row, ...(members.get(row.session)?.sessions ?? [])
        .map(session => ({ agentName: row.agentName, session }))]);
    }
    return result;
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
      return openTab(project, shown);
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
      const saved = chats[projectKey(project.path)]?.saved;
      const treeChats = view.chatSort === "manual" ? undefined : displayedChats(project, saved).flatChats
        .filter((row) => !row.session.transcript)
        .map((row) => ({ agent: row.agentName, session: row.session.name }));
      return await openSavedProjectChat(project, agent, name, request.signal, listedRecord(project, agent, name), treeChats);
    } catch (caught) {
      if (!request.signal.aborted) notice(messageOf(caught));
    } finally {
      if (pendingOpens.current.get(closingId) === request) pendingOpens.current.delete(closingId);
    }
  };

  return {
    projects, activeId, runtime, liveProject, questions, approvals, activity, liveRunning, turns,
    customAgents, agentNames, chats, setChats, chatsRef, turnsRef, closing, pendingOpens, onDisk,
    setOnDisk, gitStatuses, editorProject, tabStamp, savedRevision, compareProjects, ordered, plans,
    attentionIds, dirtyProjectIds, visibleProjects, loadProject, statusFor, hiddenChats, changeHidden,
    hideChat, displayedChats, openTab, openChat,
  };
}
