import { useEffect, useMemo, useState } from "react";
import type { RunningAgentTurn } from "../../../../types/agents";
import type { Project, RepoStatus } from "../../../../types/git";
import { activityKey, chatStatus, type AgentActivity } from "../../lib/agent-activity";
import { runningAgentTurns } from "../../lib/agent-client";
import { builtinAgentLabel } from "../../lib/agent-models";
import { chatLabel } from "../../lib/agent-summary";
import { waitingSince } from "../../lib/agent/waiting-requests";
import { fileName, projectKey, sameProject } from "../../lib/paths";
import { reconcile } from "../../lib/runtime/background-jobs";
import { savedChatOptions, useAgents } from "../../lib/stores/agents";
import { ALL_PROJECTS_ID, useProjects } from "../../lib/stores/projects";
import { useProjectChats } from "../Panels/ProjectsPanel/useProjectChats";
import type { DashboardCard } from "./dashboard-cards";
import { useDashboardState } from "./dashboard-state";
import { orderReviews, type ReviewChat, type ReviewItem } from "./review-queue";

export type DashboardProject = {
  id: string;
  name: string;
  path: string;
  git: RepoStatus | undefined;
  running: number;
  waiting: number;
  chats: number;
};

const RUNNING: AgentActivity = { kind: "running", label: "Running", detail: null };
const TURNS_POLL_MS = 20_000;

/** Turns the agent service is running, including ones started in another window. Those send no events here. */
function useRunningTurns() {
  const [turns, setTurns] = useState<Record<string, RunningAgentTurn>>({});
  useEffect(() => {
    let cancelled = false;
    const load = () => runningAgentTurns().then((rows) => {
      if (cancelled) return;
      const next = Object.fromEntries(rows.map((row) => [activityKey(row.project, row.agent, row.session), row]));
      setTurns((current) => {
        const keys = Object.keys(next);
        const same = keys.length === Object.keys(current).length && keys.every((key) => current[key]?.turnId === next[key].turnId);
        return same ? current : next;
      });
    }).catch(() => undefined);
    void load();
    const stop = reconcile(() => document.hidden ? undefined : load(), TURNS_POLL_MS);
    return () => {
      cancelled = true;
      stop();
    };
  }, []);
  return turns;
}

/** Everything the Dashboard shows, from every project. Filters are applied later, so none of them can hide a request here. */
export function useDashboard() {
  const {
    projects, activeId, liveProject, activity, liveRunning, processStatus, questions, approvals, customAgents, chats, chatsRef,
    gitStatuses, ordered, plans, loadProject, displayedChats, openChat,
  } = useProjectChats({ visible: true, treeVisible: true, activityVisible: true });
  const pendingPermissions = useAgents((state) => state.pendingPermissions);
  const pendingQuestions = useAgents((state) => state.pendingQuestions);
  const groups = useProjects((state) => state.groups);
  const groupPaths = useProjects((state) => state.groupPaths);
  const allProjectsPath = useProjects((state) => state.allProjectsPath);
  const dismissed = useDashboardState((state) => state.dismissed);
  const turns = useRunningTurns();

  useEffect(() => {
    const refresh = () => {
      for (const project of ordered) {
        const listed = chatsRef.current[projectKey(project.path)]?.agents.some((agent) => agent.sessions.length > 0);
        if (project.id === activeId || listed) loadProject(project);
      }
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [ordered, activeId, chatsRef, loadProject]);

  /** Chats also run in groups and in All projects, which are workspaces without an entry in the project list. */
  const places = useMemo(() => {
    const workspace = (id: string, name: string, path: string): Project =>
      ({ id, name, path, paths: [], localPath: true, pinned: false, lastOpenedAt: 0 });
    return [
      ...projects,
      ...groups.flatMap((group) => groupPaths[group.id] ? [workspace(group.id, group.name, groupPaths[group.id])] : []),
      ...(allProjectsPath ? [workspace(ALL_PROJECTS_ID, "All projects", allProjectsPath)] : []),
    ];
  }, [projects, groups, groupPaths, allProjectsPath]);

  const labels = useMemo(() => new Map(customAgents.map((agent) => [agent.name.trim().toLowerCase(), agent.label.trim()])), [customAgents]);
  const labelOf = (agent: string) => labels.get(agent.trim().toLowerCase()) || builtinAgentLabel(agent);

  const reviews = useMemo(() => {
    const chatOf = (request: { project?: string | null; agent?: string | null; session?: string | null }, fallback: string): ReviewChat => {
      const { project = null, agent = null, session = null } = request;
      const place = project ? places.find((item) => sameProject(item.path, project)) : undefined;
      const row = project && agent && session
        ? chats[projectKey(project)]?.agents.find((item) => item.name === agent)?.sessions.find((item) => item.name === session) : undefined;
      return {
        project, agent, session,
        projectId: place?.id ?? null,
        projectName: place?.name || (project ? fileName(project) : "No project"),
        agentLabel: agent ? labels.get(agent.trim().toLowerCase()) || builtinAgentLabel(agent) : "",
        title: row ? chatLabel(row) : fallback,
      };
    };
    const now = Date.now();
    const items: ReviewItem[] = [
      ...Object.values(pendingPermissions).map((request): ReviewItem => ({
        kind: "approval", id: request.requestId, since: waitingSince(request.requestId) ?? now, request,
        chat: chatOf(request, request.source === "task" ? "Terminal task" : "Chat"),
      })),
      ...Object.values(pendingQuestions).map((request): ReviewItem => ({
        kind: "question", id: request.requestId, since: waitingSince(request.requestId) ?? now, request, chat: chatOf(request, "Chat"),
      })),
    ];
    return orderReviews(items);
  }, [pendingPermissions, pendingQuestions, chats, places, labels]);

  // A chat can have multiple waiting requests. Jump to the oldest one from the board.
  const requests = new Map<string, ReviewItem>();
  for (const item of reviews) {
    const { project, agent, session } = item.chat;
    if (!project || !agent || !session) continue;
    const key = activityKey(project, agent, session);
    if (!requests.has(key)) requests.set(key, item);
  }

  const cards: DashboardCard[] = [];
  const rows: DashboardProject[] = [];
  let loading = false;
  let error: string | null = null;
  for (const project of ordered) {
    const cache = chats[projectKey(project.path)];
    if (cache?.loading) loading = true;
    const problem = cache?.error || cache?.agents.find((agent) => agent.error)?.error;
    if (problem && !error) error = `${project.name || fileName(project.path)}: ${problem}`;
    const projectName = project.name || fileName(project.path);
    const live = Boolean(liveProject && sameProject(liveProject, project.path));
    const own: DashboardCard[] = [];
    for (const { agentName, session } of displayedChats(project, cache?.saved).flatChats) {
      if (session.transcript) continue;
      const key = activityKey(project.path, agentName, session.name);
      const record = activity[key];
      const process = processStatus[key];
      // The service reports every chat it has a record for as running, so only real turns count.
      const service = turns[key];
      const working = (live && liveRunning.has(`${agentName}\0${session.name}`))
        || (!record && service && service.recordId === session.recordId);
      const status = working ? RUNNING : chatStatus(record, process?.state === "running" ? undefined : process, false);
      const cardKey = encodeURIComponent([project.id, agentName, session.name, session.recordId].join("\0"));
      const cause = status?.kind !== "failure" ? null
        : record?.activity.kind === "failure" ? record.activity : `${process?.exitCode}:${process?.signal}:${process?.summary}`;
      const failed = cause !== null && dismissed[cardKey] !== cause;
      const saved = savedChatOptions(project.path, agentName, session.name);
      const review = requests.get(key);
      const request = review?.kind === "approval" ? review.request : null;
      const used = Date.parse(session.lastUsedAt ?? session.createdAt ?? "");
      own.push({
        key: cardKey,
        projectId: project.id,
        projectPath: project.path,
        projectName,
        agent: agentName,
        agentLabel: labelOf(agentName),
        session: session.name,
        recordId: session.recordId,
        title: chatLabel(session),
        lastUsed: Number.isFinite(used) ? used : null,
        model: saved.model.trim(),
        thinking: saved.thinking,
        draft: "draft" in session && session.draft === true,
        kind: status?.kind === "failure" && !failed ? "idle" : status?.kind ?? "idle",
        cause,
        label: status?.kind === "failure" && !failed ? "Idle"
          : status?.kind === "attention" && record?.activity.kind === "done" ? "Finished"
          : status?.kind === "failure" ? "Failed" : status?.kind === "cancelled" ? "Stopped" : status?.label ?? "Idle",
        detail: status?.kind === "failure" && !failed ? null : status?.detail ?? null,
        approval: Boolean(request) || approvals.includes(key),
        question: review?.kind === "question" || questions.includes(key),
        plan: plans.has(key),
        reviewId: review?.id ?? null,
        permissionRequestId: request?.requestId ?? null,
        permissionTitle: request ? request.toolCall?.title || request.prompt || null : null,
      });
    }
    cards.push(...own);
    rows.push({
      id: project.id,
      name: projectName,
      path: project.path,
      git: gitStatuses[projectKey(project.path)],
      running: own.filter((card) => card.kind === "running" && !card.approval && !card.question).length,
      waiting: own.filter((card) => card.approval || card.question).length,
      chats: own.length,
    });
  }

  /** Opens a chat in its own tab, switching projects when needed. */
  const openChatAt = (projectId: string | null, agent: string, session: string) => {
    const place = places.find((item) => item.id === projectId);
    if (place) void openChat(place, agent, session);
  };
  const reload = (projectId: string) => {
    const project = ordered.find((item) => item.id === projectId);
    if (project) loadProject(project);
  };

  return { cards, reviews, projects: rows, turns, loading, error, openChatAt, reload, liveProject, places, labelOf };
}

export type Dashboard = ReturnType<typeof useDashboard>;
