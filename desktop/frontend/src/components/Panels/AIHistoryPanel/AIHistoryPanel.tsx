import { confirm } from "@tauri-apps/plugin-dialog";
import { ChatHistoryTools, ChatWorkspaceContext } from "../../ChatMode/ChatWorkspaceContext";
import { historyRowClass, useApiHistory } from "../../ChatMode/useApiHistory";
import { MessageMatches } from "./MessageMatches";
import { historyTeams } from "../ProjectsPanel/orchestrator-tree";
import { agentTranscripts, transcriptSettings } from "../../../lib/git-client";
import { useSavedChats, withSavedChats, type ChatListItem } from "../../Agent/SavedTranscripts";
import { SavedChatRow, useSyncedChat } from "../../Agent/SavedChatRow";
import { sessionSummary } from "../../../lib/agent/session-summary";
import { useApprovalChats } from "../../../lib/agent/use-approval-chats";
import { AgentApprovalIcon } from "../../Agent/AgentApprovalIcon";
import { useQuestionChats } from "../../../lib/agent/use-question-chats";
import { activityKey } from "../../../lib/agent-activity";
import { AgentQuestionIcon } from "../../Agent/AgentQuestionIcon";
import { AgentPlanIcon } from "../../Agent/AgentPlanIcon";
import { usePlanChats } from "../../../lib/agent/use-plan-chats";
import { createPortal } from "react-dom";
import { beginComposerDrag } from "../../../lib/composer-drag";
import { PROJECT_DROP_EVENT, type ProjectDrop } from "../../../lib/agent-context";
import { openNewAgentChat } from "../../../lib/reuse-editor-tab";
import { PanelRows, usePanelScroll } from "../../PanelRows";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, ChevronDown, ChevronRight, CircleX, FileSearch, List, ListTree, Loader2, MessageSquare, Network, Pencil, RefreshCw, Search, Sparkles, Trash2, Type, X } from "lucide-react";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ContextType, type ReactNode } from "react";
import type { AgentSession } from "../../../../../types/agents";
import { agentRecentSessions, agentSessions, reopenAgentSession } from "../../../lib/agent-client";
import { chatLabel } from "../../../lib/agent-summary";
import {
  compareHistoryStamp,
  historyChatScore,
  historyTimeline,
  readHistoryOldestFirst,
  storeHistoryNamesOnly,
  storeHistoryOldestFirst,
} from "../../../lib/agent-history-search";
import { BUILTIN_AGENTS, chatRuntimeOf, RUNTIME_LABELS, selectableAgents } from "../../../lib/agent-models";
import { AgentBrandIcon, hasAgentBrand } from "../../Agent/AgentBrandIcon";
import { cn } from "../../../lib/cn";
import { sameProject } from "../../../lib/paths";
import { sessionKey, useAgents, type SessionState } from "../../../lib/stores/agents";
import { activeTabOf, useEditor } from "../../../lib/stores/editor";
import { useSettings } from "../../../lib/stores/settings";
import { absoluteTime, relativeTime } from "../../../lib/time";
import { domId, messageOf } from "../../../lib/tree";
import { ContextMenu, ContextMenuItem } from "../../ContextMenu";

type AgentChats = { name: string; sessions: AgentSession[]; error: string | null };

const GROUP_KEY = "ce-ade.agent-history-group-default-flat";

function readGroupedByProvider() {
  try {
    return localStorage.getItem(GROUP_KEY) === "1";
  } catch {
    return false;
  }
}

const TIME_GROUPS = ["Last Hour", "Last 4 Hours", "Today", "Yesterday", "This Week", "Older than a week", "Date unknown"] as const;
type TimeGroup = (typeof TIME_GROUPS)[number];

function timeGroup(iso: string | null) {
  if (!iso) return "Date unknown" as const;
  const stamp = new Date(iso).getTime();
  if (!Number.isFinite(stamp)) return "Date unknown" as const;
  const now = new Date();
  const date = new Date(stamp);
  const elapsed = now.getTime() - stamp;
  if (elapsed >= 0 && elapsed < 60 * 60 * 1000) return "Last Hour" as const;
  if (elapsed >= 60 * 60 * 1000 && elapsed < 4 * 60 * 60 * 1000) return "Last 4 Hours" as const;
  if (date.toDateString() === now.toDateString()) return "Today" as const;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday" as const;
  const weekStart = new Date(now);
  weekStart.setHours(0, 0, 0, 0);
  weekStart.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  if (date >= weekStart) return "This Week" as const;
  if (elapsed > 7 * 24 * 60 * 60 * 1000) return "Older than a week" as const;
  return "This Week" as const;
}

function storeGroupedByProvider(grouped: boolean) {
  try {
    localStorage.setItem(GROUP_KEY, grouped ? "1" : "0");
  } catch {
    // Ignore quota and private-mode failures; the toggle still applies for this session.
  }
}

type Props = {
  project: string | null;
  /** Loads when this view is the one on screen. */
  active: boolean;
};

function remembered(state: SessionState) {
  return Boolean(state.recordId || state.running);
}

function mergeSessions(listed: AgentSession[], extra: SessionState[]) {
  const names = new Set(listed.map((session) => session.name));
  const added: AgentSession[] = [];
  for (const state of extra) {
    if (names.has(state.name) || !remembered(state)) continue;
    names.add(state.name);
    added.push({
      recordId: state.recordId ?? "",
      name: state.name,
      cwd: "",
      closed: false,
      lastUsedAt: null,
      title: null,
      requestSummary: null,
    });
  }
  const seen = new Set<string>();
  return [...added, ...listed].filter((session) => {
    if (seen.has(session.name)) return false;
    seen.add(session.name);
    return true;
  });
}

function byRecent(agent: string, running: ReadonlySet<string>) {
  return (left: AgentSession, right: AgentSession) => {
    const leftRunning = running.has(`${agent}:${left.name}`) ? 0 : 1;
    const rightRunning = running.has(`${agent}:${right.name}`) ? 0 : 1;
    if (leftRunning !== rightRunning) return leftRunning - rightRunning;
    const leftStamp = left.lastUsedAt ?? "\uffff";
    const rightStamp = right.lastUsedAt ?? "\uffff";
    return rightStamp.localeCompare(leftStamp);
  };
}

function HeaderButton({
  id,
  label,
  disabled,
  pressed,
  onClick,
  children,
}: {
  id: string;
  label: string;
  disabled?: boolean;
  pressed?: boolean;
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
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-30 disabled:hover:bg-transparent",
        pressed && "text-zinc-200",
      )}
    >
      {children}
    </button>
  );
}

function ChatRow({
  project,
  agent,
  session,
  provider,
  running,
  hasApproval,
  hasQuestion,
  hasPlan,
  selected,
  grouped,
  parent,
  team,
  editing,
  renamingValue,
  onOpen,
  onMenu,
  onStartRename,
  onRenameFocus,
  onRenameChange,
  onRenameFinish,
}: {
  project: string | null;
  agent: string;
  session: AgentSession;
  provider: string | null;
  running: boolean;
  hasApproval: boolean;
  hasQuestion: boolean;
  hasPlan: boolean;
  selected: boolean;
  grouped: boolean;
  parent?: AgentSession;
  team?: { children: AgentSession[]; expanded: boolean; toggle?: () => void };
  editing: boolean;
  renamingValue: string;
  onOpen: () => void;
  onMenu: (x: number, y: number) => void;
  onStartRename: () => void;
  onRenameFocus: () => void;
  onRenameChange: (value: string) => void;
  onRenameFinish: (save: boolean) => void;
}) {
  const chatId = domId("agent-history-chat", `${agent}:${session.name}`);
  const when = session.lastUsedAt ? relativeTime(session.lastUsedAt, true) : "";
  const label = chatLabel(session);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const dragged = useRef(false);
  useEffect(() => () => cancel.current?.(), [project, agent, session.name]);
  const runtime = chatRuntimeOf(session.recordId, agent);
  const tip = [team ? "Orchestrator" : parent ? `Assignment in ${chatLabel(parent)}` : "", provider, `Runs on ${RUNTIME_LABELS[runtime]}`, label, session.closed ? "Closed — select to reopen" : "", session.lastUsedAt ? absoluteTime(session.lastUsedAt) : ""].filter(Boolean).join(" · ");
  return (
    <div
      id={chatId}
      role="button"
      tabIndex={editing ? -1 : 0}
      title={editing ? undefined : `${tip} · Drag to attach to an agent chat`}
      onPointerDown={(event) => {
        if (editing || !project || event.button !== 0 || cancel.current) return;
        if (event.target instanceof Element && event.target.closest("button, input")) return;
        dragged.current = false;
        cancel.current = beginComposerDrag(event, event.currentTarget, {
          move(pointer) {
            dragged.current = true;
            setDrag({ x: pointer.clientX, y: pointer.clientY });
          },
          stop() {
            cancel.current = null;
            setDrag(null);
          },
          drop(_, composer) {
            composer?.dispatchEvent(new CustomEvent<ProjectDrop>(PROJECT_DROP_EVENT, {
              detail: {
                kind: "chat",
                chat: { project, agent, session: session.name, recordId: session.recordId, title: label },
                closed: session.closed,
              },
            }));
          },
        });
      }}
      onClick={(event) => {
        if (editing) return;
        if (event.target instanceof Element && event.target.closest("button, input")) return;
        if (!dragged.current || event.detail === 0) onOpen();
      }}
      onKeyDown={(event) => {
        if (editing || event.target !== event.currentTarget) return;
        if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
          const right = event.key === "ArrowRight";
          const target = right ? team?.children[0] : parent;
          if (team?.toggle && right !== team.expanded) team.toggle();
          else if (target) document.getElementById(domId("agent-history-chat", `${agent}:${target.name}`))?.focus();
          else return;
          event.preventDefault();
        }
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      onContextMenu={(event) => {
        if (event.target instanceof Element && event.target.closest("input")) return;
        event.preventDefault();
        if (!session.closed || session.recordId) onMenu(event.clientX, event.clientY);
      }}
      className={cn(
        "group flex h-[22px] w-full cursor-pointer items-center gap-1.5 pr-3 text-left select-none",
        parent ? grouped ? "pl-12" : "pl-7" : grouped ? "pl-7" : "pl-2",
        historyRowClass(selected),
      )}
    >
      {drag && createPortal(
        <div aria-hidden="true" className="pointer-events-none fixed z-50 max-w-56 truncate rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 shadow-lg"
          style={{ left: drag.x + 12, top: drag.y + 12 }}>
          {label}
        </div>, document.body,
      )}
      {parent && <span aria-hidden className="-mr-0.5 h-3 w-2 shrink-0 self-start rounded-bl border-b border-l border-zinc-600" />}
      {team?.toggle && <button id={`${chatId}-expand`} type="button" aria-expanded={team.expanded}
        aria-label={`${team.expanded ? "Collapse" : "Expand"} assignments for ${label}`}
        className="-mr-1 grid size-4 shrink-0 place-items-center rounded text-zinc-400 hover:bg-zinc-700 focus-visible:ring-1 focus-visible:ring-sky-400"
        onClick={team.toggle}>{team.expanded ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}</button>}
      {team ? <Network id={`${chatId}-icon`} size={13} role="img" aria-label="Orchestrator" className="shrink-0 text-sky-400" /> : hasAgentBrand(agent) ? (
        <AgentBrandIcon id={`${chatId}-icon`} agent={agent} className="size-3" />
      ) : (
        <Sparkles id={`${chatId}-icon`} size={12} className="shrink-0 text-violet-300" />
      )}
      {hasApproval ? <AgentApprovalIcon id={`${chatId}-approval`} /> :
        hasQuestion ? <AgentQuestionIcon id={`${chatId}-question`} /> :
        hasPlan ? <AgentPlanIcon id={`${chatId}-plan`} /> :
        running ? <Loader2 id={`${chatId}-running`} size={12} className="shrink-0 animate-spin text-violet-300" /> : null}
      {editing ? (
        <input
          id={`${chatId}-rename-input`}
          value={renamingValue}
          autoFocus
          maxLength={120}
          aria-label="Chat name"
          onClick={(event) => event.stopPropagation()}
          onFocus={(event) => {
            onRenameFocus();
            const input = event.currentTarget;
            input.setSelectionRange(0, input.value.length, "backward");
            input.scrollLeft = 0;
            requestAnimationFrame(() => {
              input.scrollLeft = 0;
            });
          }}
          onChange={(event) => onRenameChange(event.target.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") {
              event.preventDefault();
              onRenameFinish(true);
            } else if (event.key === "Escape") {
              event.preventDefault();
              onRenameFinish(false);
            }
          }}
          onBlur={() => onRenameFinish(true)}
          className="min-w-0 flex-1 bg-transparent text-zinc-100 outline-none select-text"
        />
      ) : (
        <>
          <span id={`${chatId}-name`} className="min-w-0 flex-1 truncate">
            {label}
          </span>
          {team?.toggle && !team.expanded && <span className="text-[10px] text-zinc-400 tabular-nums" title="Assignment chats">{team.children.length}</span>}
          {session.recordId ? (
            <button
              id={`${chatId}-rename`}
              type="button"
              title="Rename chat"
              aria-label="Rename chat"
              onClick={(event) => {
                event.stopPropagation();
                onStartRename();
              }}
              className="hidden size-4 shrink-0 items-center justify-center rounded text-zinc-500 group-hover:flex group-focus-within:flex hover:bg-zinc-800 hover:text-zinc-200"
            >
              <Pencil id={`${chatId}-rename-icon`} size={12} />
            </button>
          ) : null}
          {session.closed ? (
            <CircleX id={`${chatId}-closed`} size={12} role="img" aria-label="Closed" className="shrink-0 text-zinc-500" />
          ) : null}
          <img
            id={`${chatId}-runtime`}
            src="/icon.png"
            alt={RUNTIME_LABELS[runtime]}
            draggable={false}
            className="size-4 shrink-0"
          />
          {when ? (
            <span id={`${chatId}-time`} className="shrink-0 text-zinc-600">
              {when}
            </span>
          ) : null}
        </>
      )}
    </div>
  );
}

export function AIHistoryPanel(props: Props) {
  const chat = useContext(ChatWorkspaceContext);
  return chat && <HistoryContents {...props} chat={chat} />;
}

function HistoryContents({ project, active, chat }: Props & { chat: NonNullable<ContextType<typeof ChatWorkspaceContext>> }) {
  const questions = useQuestionChats();
  const plans = usePlanChats();
  const approvals = useApprovalChats();
  const runtime = useAgents((state) => state.runtime);
  const customAgents = useSettings((state) => state.agents.customAgents);
  const enabledAgents = useSettings((state) => state.agents.enabledAgents);
  const agentOrder = useSettings((state) => state.agents.agentOrder);
  const agentNames = useMemo(() => {
    const names = new Set<string>(runtime?.builtinAgents.length ? runtime.builtinAgents : BUILTIN_AGENTS);
    for (const agent of customAgents) {
      if (agent.name.trim()) names.add(agent.name);
    }
    const enabled = selectableAgents([...names], enabledAgents, agentOrder);
    return enabled;
  }, [runtime, customAgents, enabledAgents, agentOrder]);
  const [agents, setAgents] = useState<AgentChats[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [collapsedTimes, setCollapsedTimes] = useState<Partial<Record<TimeGroup, boolean>>>({});
  const [grouped, setGrouped] = useState(readGroupedByProvider);
  const [collapsedTeams, setCollapsedTeams] = useState<Record<string, boolean>>({});
  const { namesOnly, setNamesOnly } = chat;
  const { query, search: setQuery } = chat.history;
  const [oldestFirst, setOldestFirst] = useState(readHistoryOldestFirst);
  const indexed = useSettings(state => state.agents.cacheChatPages === true);
  const searching = Boolean(query.trim());
  const api = useApiHistory({ ...chat.history, visible: active && chat.history.visible }, namesOnly, searching && oldestFirst);
  const searchMessages = Boolean(project && indexed && searching && !namesOnly);
  const pendingSearch = searching && !namesOnly && chat.history.visible && !chat.history.matches;
  const [menu, setMenu] = useState<{ agent: string; session: ChatListItem; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<{ key: string; value: string } | null>(null);
  const renamingRef = useRef<{ key: string; value: string } | null>(null);
  const renameArmed = useRef(false);
  const ticket = useRef(0);
  const seenProject = useRef(project);
  const loadedProject = useRef<string | null>(null);

  const listedSessions = useAgents(state => state.sessions);
  const listProject = useAgents(state => state.project);
  const listAgent = useAgents(state => state.active.agent);
  const summaryStamp = useAgents(state => state.summaryStamp);
  const records = useAgents(state => active ? sessionSummary(state.states).records : "");
  const listStamp = useMemo(() => {
    const parts = [listProject ?? "", listAgent, summaryStamp];
    for (const session of listedSessions) parts.push(`${session.name}:${session.title ?? ""}:${session.requestSummary ?? ""}:${session.lastUsedAt ?? ""}`);
    if (records) parts.push(records);
    return parts.join("|");
  }, [listProject, listAgent, summaryStamp, listedSessions, records]);
  const runningStamp = useAgents(state => active ? sessionSummary(state.states).runningKeys : "");
  const lastChat = useAgents((state) =>
    project && state.project && sameProject(state.project, project) ? `${state.active.agent}:${state.active.name}` : "",
  );
  // Switching between already-open editor tabs does not select a chat in the store.
  const selectedKey = useEditor(state => {
    const tab = activeTabOf(state);
    return project && state.project && sameProject(state.project, project) && tab?.kind === "agent"
      ? `${tab.agent}:${tab.session}` : "";
  }) || lastChat;

  const load = useCallback(() => {
    const request = ++ticket.current;
    if (!project) {
      setAgents([]);
      setLoading(false);
      setError(null);
      return;
    }
    if (agentNames.length === 0) {
      setAgents([]);
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    // Race a bounded index preview for the active provider against the full
    // directory scan. Never overwrite a finished refresh with its preview.
    if (indexed && loadedProject.current !== project && agentNames.includes(listAgent)) {
      void agentRecentSessions(project, listAgent).then(sessions => {
        if (sessions.length && request === ticket.current && loadedProject.current !== project) {
          setAgents([{ name: listAgent, sessions, error: null }]);
        }
      }).catch(() => { /* The full listing below remains authoritative. */ });
    }
    void (async () => {
      const next = await Promise.all(
        agentNames.map(async (name) => {
          try {
            return { name, sessions: await agentSessions(project, name, true, indexed), error: null };
          } catch (caught) {
            return { name, sessions: [] as AgentSession[], error: messageOf(caught) };
          }
        }),
      );
      if (ticket.current !== request) return;
      loadedProject.current = project;
      setAgents(next);
      setLoading(false);
    })();
  }, [project, agentNames, indexed, listAgent]);

  useEffect(() => {
    if (seenProject.current === project) return;
    seenProject.current = project;
    loadedProject.current = null;
    setCollapsedTeams({});
    setAgents([]);
    setError(null);
    setNotice(null);
    setMenu(null);
    renamingRef.current = null;
    renameArmed.current = false;
    setRenaming(null);
  }, [project]);

  useEffect(() => {
    if (!active) {
      setMenu(null);
      renamingRef.current = null;
      renameArmed.current = false;
      setRenaming(null);
      return;
    }
    load();
    return () => { ticket.current++; };
  }, [active, load, listStamp]);

  const displayed = useMemo(() => {
    if (!active || seenProject.current !== project) return [];
    const store = useAgents.getState();
    if (!project || !store.project || !sameProject(store.project, project)) return agents;
    const running = new Set<string>();
    const extras = new Map<string, SessionState[]>();
    for (const item of Object.values(store.states)) {
      if (item.running) running.add(`${item.agent}:${item.name}`);
      const list = extras.get(item.agent);
      if (list) list.push(item);
      else extras.set(item.agent, [item]);
    }
    return agents.filter(agent => agentNames.includes(agent.name)).map((agent) => {
      const extra = extras.get(agent.name) ?? [];
      const sessions = mergeSessions(agent.sessions, extra).sort(byRecent(agent.name, running));
      return { ...agent, sessions };
    });
  }, [active, agents, listStamp, runningStamp, project, agentNames]);

  const saved = useSavedChats(active ? project : null, displayed);
  const conversation = useSyncedChat("history-conversation");
  const groups = useMemo(() => {
    const running = new Set(runningStamp ? runningStamp.split("|").filter(Boolean) : []);
    return withSavedChats(displayed, saved.items ?? []).filter(agent => agent.sessions.length > 0)
      .map(agent => ({ ...agent, sessions: agent.sessions.sort(byRecent(agent.name, running)) }));
  }, [displayed, saved.items, runningStamp]);
  const labelOf = (name: string) => customAgents.find((agent) => agent.name === name)?.label || name;
  const filteredGroups = useMemo(() => {
    const needle = query.trim();
    if (!needle) return groups;
    return groups.map(agent => {
      const provider = labelOf(agent.name);
      const sessions = agent.sessions
        .map(session => ({ session, score: historyChatScore(session, provider, needle) }))
        .filter(row => row.score > 0)
        .sort((left, right) => compareHistoryStamp(left.session.lastUsedAt, right.session.lastUsedAt, oldestFirst) || right.score - left.score)
        .map(row => row.session);
      return { ...agent, sessions };
    }).filter(agent => agent.sessions.length > 0);
  }, [groups, query, customAgents, oldestFirst]);
  const teams = useMemo(() => historyTeams(groups), [groups]);
  const selectedFamily = teams.parentKeys.get(selectedKey);
  useEffect(() => {
    // Reveal a newly selected assignment once, not on every list refresh.
    if (selectedFamily) setCollapsedTeams(old => old[selectedFamily] ? { ...old, [selectedFamily]: false } : old);
  }, [selectedKey, selectedFamily]);
  const visible = (agent: string, session: ChatListItem) => {
    const parent = teams.parents.get(session);
    return searching || !parent || !collapsedTeams[`${agent}:${parent.recordId}`];
  };
  const groupedRows = useMemo(() => !grouped ? [] : filteredGroups.map(group => ({
    ...group, sessions: teams.arrange(group.sessions.map(session => ({ session }))).map(row => row.session),
  })), [grouped, filteredGroups, teams]);
  const timeline = useMemo(() => grouped || api.openOnly ? [] :
    teams.arrange(historyTimeline(filteredGroups, api.results, searching && oldestFirst)),
    [teams, filteredGroups, grouped, api.openOnly, api.results, searching, oldestFirst]);
  const timeBuckets = useMemo(() => {
    if (grouped || searching) return [];
    const buckets = new Map<TimeGroup, typeof timeline>();
    for (const label of TIME_GROUPS) buckets.set(label, []);
    for (const row of timeline) buckets.get(timeGroup(row.stamp))?.push(row);
    return TIME_GROUPS.map(label => ({ label, rows: buckets.get(label) ?? [] })).filter(bucket => bucket.rows.length);
  }, [timeline, grouped, searching]);
  const hasMatches = filteredGroups.length > 0 || api.results.length > 0;
  const failed = displayed.filter((agent) => agent.error && agent.sessions.length === 0);
  const allFailed = displayed.length > 0 && groups.length === 0 && failed.length === displayed.length;
  const canStart = Boolean(project && agentNames.length > 0);

  const startChat = (agent?: string) => {
    if (!project) return;
    const store = useAgents.getState();
    const current = store.project && sameProject(store.project, project) ? store.active.agent : "";
    const chosen = [agent ?? "", current, useSettings.getState().agents.defaultAgent, agentNames[0] ?? ""].find((name) =>
      agentNames.some((item) => item.toLowerCase() === name.toLowerCase()),
    );
    if (chosen) openNewAgentChat(chosen);
  };

  const openChat = async (agent: string, session: AgentSession) => {
    if (!project) return;
    if (session.closed) {
      try {
        await reopenAgentSession(project, agent, session.name, session.recordId);
      } catch (caught) {
        setNotice(messageOf(caught));
        return;
      }
      if (!sameProject(useAgents.getState().project ?? "", project)) return;
      load();
    }
    setNotice(null);
    const name = session.name;
    useAgents.getState().select(agent, name, session.recordId);
    if (session.closed) void useAgents.getState().refreshSessions();
    useEditor.getState().openAgent(agent, name);
  };

  const deleteConversation = async (agent: string, session: ChatListItem) => {
    setMenu(null);
    if (!project) return;
    const { transcript, name, recordId } = session;
    const scope = transcript ? "the shared copy on all computers" : "the local session and any shared copy on all computers";
    try {
      if (!await confirm(`Permanently delete “${chatLabel(session)}”?\n\nThis removes ${scope}. This cannot be undone.`,
        { title: "Delete conversation", kind: "warning", okLabel: "Delete", cancelLabel: "Cancel" })) return;
      if (seenProject.current !== project) return;
      if (transcript) {
        const { path } = await transcriptSettings();
        await agentTranscripts(project, [], undefined, undefined, path, transcript.id);
      } else {
        if (session.orchestratorId) {
          const { prepareManagedClose } = await import("../../../lib/orchestrator-lifecycle");
          if (!await prepareManagedClose(project, agent, [name], "delete") || seenProject.current !== project) return;
        }
        await useAgents.getState().deleteSession({ project, agent, name, recordId });
        if (seenProject.current !== project || useAgents.getState().project !== project) return;
        closeChatTabs(agent, name);
      }
      if (seenProject.current !== project) return;
      setNotice(null);
      saved.refresh();
      load();
    } catch (caught) {
      if (seenProject.current === project) setNotice(messageOf(caught));
    }
  };

  const closeChatTabs = (agent: string, name: string) => {
    const ids = Object.values(useEditor.getState().tabs)
      .filter((tab) => tab.kind === "agent" && tab.agent === agent && tab.session === name)
      .map((tab) => tab.id);
    if (ids.length > 0) useEditor.getState().closeTabs(ids);
  };

  const closeChat = (agent: string, name: string) => {
    const key = sessionKey(agent, name);
    void useAgents.getState().closeSession(agent, name).then(closed => {
      if (!closed || project !== seenProject.current) return;
      const failed = useAgents.getState().states[key];
      if (failed) {
        setNotice(failed.error ?? "Could not close that chat.");
        return;
      }
      setNotice(null);
      closeChatTabs(agent, name);
      load();
    });
  };

  const startRename = (chatKey: string, session: AgentSession) => {
    if (!session.recordId) return;
    const next = { key: chatKey, value: session.title?.trim() || session.requestSummary?.trim() || session.name || "" };
    renameArmed.current = false;
    renamingRef.current = next;
    setRenaming(next);
  };

  const finishRename = (agent: string, session: AgentSession, chatKey: string, save: boolean) => {
    const current = renamingRef.current;
    if (!current || current.key !== chatKey) return;
    renamingRef.current = null;
    renameArmed.current = false;
    setRenaming(null);
    if (!save || !project || !session.recordId) return;
    const title = current.value.trim();
    const saved = session.title?.trim() ?? "";
    if (title === saved) return;
    const fallback = session.requestSummary?.trim() || session.name || "Chat";
    if (!saved && (title === (session.requestSummary?.trim() ?? "") || title === fallback)) return;
    const targetProject = project;
    void (async () => {
      try {
        await useAgents.getState().renameChat(targetProject, agent, session.name, session.recordId, title);
        if (!sameProject(seenProject.current ?? "", targetProject)) return;
        setAgents((list) =>
          list.map((item) =>
            item.name === agent
              ? { ...item, sessions: item.sessions.map((row) => (row.name === session.name ? { ...row, title: title || null } : row)) }
              : item,
          ),
        );
        setNotice(null);
        load();
      } catch (caught) {
        if (!sameProject(seenProject.current ?? "", targetProject)) return;
        setNotice(messageOf(caught));
        load();
      }
    })();
  };

  const scrollRef = usePanelScroll(project);
  if (!active) return null;
  const current = useAgents.getState();

  const renderChatRow = (agentName: string, session: ChatListItem, provider: string | null, groupedRow: boolean) => {
    const chatKey = `${agentName}:${session.name}`;
    const item = session.transcript;
    if (item) return project && <SavedChatRow key={chatKey} id={domId("agent-history-chat", chatKey)}
      item={item} grouped={groupedRow} compactMetadata onMenu={(x, y) => setMenu({ agent: agentName, session, x, y })}
      onOpen={details => conversation.open({ details,
        project, item, enabled: agentNames.includes(agentName), onDelete: saved.refresh,
      })} />;
    const editing = renaming?.key === chatKey;
    const children = teams.members.get(session)?.sessions;
    const key = `${agentName}:${session.recordId}`;
    const expanded = searching || !collapsedTeams[key];
    const attention = children && !expanded ? [session, ...children] : [session];
    return (
      <ChatRow
        key={chatKey}
        project={project}
        agent={agentName}
        session={session}
        provider={provider}
        parent={teams.parents.get(session)}
        team={children && { children: searching ? [] : children, expanded, toggle: !searching && children.length
          ? () => setCollapsedTeams(old => ({ ...old, [key]: !old[key] })) : undefined }}
        running={attention.some(chat => current.states[sessionKey(agentName, chat.name)]?.running)}
        hasApproval={!!project && attention.some(chat => approvals.includes(activityKey(project, agentName, chat.name)))}
        hasQuestion={!!project && attention.some(chat => questions.includes(activityKey(project, agentName, chat.name)))}
        hasPlan={Boolean(project && !session.closed && plans.includes(activityKey(project, agentName, session.name)))}
        selected={!chat.history.active && !session.closed && selectedKey === chatKey}
        grouped={groupedRow}
        editing={editing}
        renamingValue={editing ? renaming.value : ""}
        onOpen={() => void openChat(agentName, session)}
        onMenu={(x, y) => setMenu({ agent: agentName, session, x, y })}
        onStartRename={() => startRename(chatKey, session)}
        onRenameFocus={() => {
          renameArmed.current = true;
        }}
        onRenameChange={(value) => {
          const next = { key: chatKey, value };
          renamingRef.current = next;
          setRenaming(next);
        }}
        onRenameFinish={(save) => {
          if (!renameArmed.current && save) return;
          finishRename(agentName, session, chatKey, save);
        }}
      />
    );
  };

  const renderRows = (rows: typeof timeline) => (
    <PanelRows
      items={rows}
      height="22px"
      units={api.details ? row => row.kind === "chat" ? 2 : 1 : undefined}
      pinned={renaming ? rows.findIndex(row => row.kind === "agent" && renaming.key === `${row.agent}:${row.session.name}`) : -1}
    >{row => row.kind === "chat" ? api.chatRow(row.chat) : renderChatRow(row.agent, row.session, labelOf(row.agent), false)}</PanelRows>
  );

  const searchLabel = api.openOnly ? "Search tabs" : namesOnly ? "Search chat names" : "Search chats and messages";
  const header = (
    <div id="agent-history-header" className="flex min-h-8 shrink-0 flex-wrap items-center gap-1 px-2">
      <span id="agent-history-title" className="min-w-0 flex-1 truncate text-xs font-medium" title={chat.showFiles ? "Chat files" : "AI History Panel"}>
        {chat.showFiles ? "Chat files" : "AI History Panel"}
      </span>
      {!chat.showFiles && <HeaderButton id="agent-history-refresh" label="Refresh chats" onClick={() => { load(); chat.refresh(); }}>
        <RefreshCw id="agent-history-refresh-icon" size={13} className={loading ? "animate-spin" : undefined} />
      </HeaderButton>}
      <ChatHistoryTools />
    </div>
  );
  if (chat.showFiles) return (
    <div id="agent-history-panel" className="flex min-h-0 min-w-0 flex-1 flex-col">{header}{chat.files}</div>
  );

  return (
    <div id="agent-history-panel" data-text-find="" className="@container flex min-h-0 min-w-0 flex-1 flex-col select-none">
      {header}
      <div id="agent-history-actions" className="flex shrink-0 flex-wrap items-center gap-1 px-2 pb-2">
        <button id="agent-history-new" type="button" disabled={!canStart} onClick={() => startChat()}
          className="flex h-7 grow items-center justify-center gap-1 whitespace-nowrap rounded bg-zinc-800/70 px-1 text-xs font-medium hover:bg-zinc-800 focus-visible:outline-sky-500 disabled:opacity-40">
          <Sparkles id="agent-history-new-icon" size={14} className="hidden @[270px]:block" />
          New agent chat
        </button>
        {api.actions}
      </div>
      <div id="agent-history-search-row" className="flex shrink-0 flex-wrap items-center gap-1 px-2 pb-2">
        <label id="agent-history-search-label" className="flex h-7 min-w-20 flex-1 items-center gap-2 rounded border border-zinc-800 focus-within:border-sky-500 bg-zinc-950/40 px-2 text-zinc-500">
          <Search id="agent-history-search-icon" size={13} className="shrink-0" />
          <input
            id="agent-history-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={searchLabel}
            aria-label={searchLabel}
            className="min-w-0 flex-1 bg-transparent text-xs text-zinc-200 outline-none placeholder:text-zinc-600 [&::-webkit-search-cancel-button]:hidden"
          />
          {query ? (
            <button
              id="agent-history-search-clear"
              type="button"
              title="Clear search"
              aria-label="Clear search"
              onClick={() => setQuery("")}
              className="flex size-5 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <X id="agent-history-search-clear-icon" size={12} />
            </button>
          ) : null}
        </label>
        <HeaderButton
          id="agent-history-search-names"
          label={namesOnly ? "Search chats and messages" : "Search chat names only"}
          pressed={namesOnly}
          onClick={() => {
            storeHistoryNamesOnly(!namesOnly);
            setNamesOnly(!namesOnly);
          }}
        >
          {namesOnly ? <Type id="agent-history-search-names-icon" size={13} /> : <FileSearch id="agent-history-search-names-icon" size={13} />}
        </HeaderButton>
        {!api.openOnly && searching ? (
          <HeaderButton
            id="agent-history-search-sort"
            label={oldestFirst ? "Sort newest first" : "Sort oldest first"}
            pressed={oldestFirst}
            onClick={() =>
              setOldestFirst((current) => {
                const next = !current;
                storeHistoryOldestFirst(next);
                return next;
              })
            }
          >
            {oldestFirst ? <ArrowUpNarrowWide id="agent-history-search-sort-icon" size={13} /> : <ArrowDownWideNarrow id="agent-history-search-sort-icon" size={13} />}
          </HeaderButton>
        ) : null}
        {!api.openOnly && (
          <HeaderButton
            id="agent-history-group"
            label={grouped ? "Don't group by provider" : "Group by provider"}
            pressed={grouped}
            onClick={() =>
              setGrouped((current) => {
                const next = !current;
                storeGroupedByProvider(next);
                return next;
              })
            }
          >
            {grouped ? <ListTree id="agent-history-group-icon" size={13} /> : <List id="agent-history-group-icon" size={13} />}
          </HeaderButton>
        )}
        {api.controls}
      </div>
      {api.overlay}
      {chat.loading}
      {api.openOnly ? api.openTabsView : <>
        {!project && !searching && !chat.loading && !api.results.length ? (
          <p id="agent-history-no-project" className="px-3 py-2 text-xs leading-5 text-zinc-500">
            Open a project to see its agent chats. Each chat stays with that folder.
          </p>
        ) : null}

        {error ? (
          <p id="agent-history-error" className="px-3 pb-2 text-xs text-red-300">
            {error}
          </p>
        ) : null}

        {notice ? (
          <p id="agent-history-notice" className="px-3 pb-2 text-xs text-amber-300">
            {notice}
          </p>
        ) : null}

        {allFailed ? (
          <p id="agent-history-agents-error" className="px-3 pb-2 text-xs text-red-300">
            {failed[0]?.error}
          </p>
        ) : null}

        {project && !loading && !searching && !chat.loading && !hasMatches && !error && !allFailed ? (
          <p id="agent-history-empty" className="px-3 py-2 text-xs text-zinc-500">No saved chats yet.</p>
        ) : null}

        {project && loading && groups.length === 0 && !error ? (
          <p id="agent-history-loading" className="flex items-center gap-2 px-3 py-2 text-xs text-zinc-500">
            <Loader2 id="agent-history-loading-icon" size={12} className="animate-spin" />
            Loading chats…
          </p>
        ) : null}

        <div id="agent-history-list" onContextMenu={api.onContextMenu} ref={scrollRef} data-panel-scroll=""
          style={{ fontSize: api.fontSize }} className="min-h-0 flex-1 overflow-y-auto pb-2 leading-tight text-zinc-400">
          {conversation.dialog}
          {searchMessages && project && <MessageMatches key={JSON.stringify([project,query.trim(),oldestFirst])}
            project={project} groups={groups} query={query.trim()} oldest={oldestFirst} hasNameMatches={hasMatches || pendingSearch} onOpen={openChat} />}
          {saved.error && <p id="saved-transcript-error" role="alert" className="px-3 text-xs text-red-300">{saved.error}</p>}
          {pendingSearch && <p id="api-history-searching" role="status" className="px-3 py-1 text-xs text-zinc-500">Searching API chats…</p>}
          {searching && !hasMatches && !pendingSearch && !searchMessages && !chat.loading && !loading ? (
            <p id="agent-history-search-empty" className="px-3 py-2 text-xs leading-5 text-zinc-500">
              No chats match that search.
            </p>
          ) : null}
          {grouped && api.results.length > 0 && (
            <section id="api-history-group">
              <button id="api-history-group-row" type="button" aria-expanded={!collapsed["api-chats"]}
                onClick={() => setCollapsed(current => ({ ...current, "api-chats": !current["api-chats"] }))}
                className="flex h-6 w-full items-center gap-1 px-2 text-left text-xs text-zinc-300 hover:bg-zinc-800/60">
                {collapsed["api-chats"] ? <ChevronRight id="api-history-chevron" size={13} /> : <ChevronDown id="api-history-chevron" size={13} />}
                <MessageSquare id="api-history-icon" size={13} />
                <span id="api-history-label" className="flex-1">API chats</span>
                <span id="api-history-count" className="pr-1 text-[10px] text-zinc-500">{api.results.length}</span>
              </button>
              {!collapsed["api-chats"] && <div id="api-history-rows" className="pl-5">
                <PanelRows items={api.results} height={api.details ? "44px" : "22px"}>{api.chatRow}</PanelRows>
              </div>}
            </section>
          )}
          {grouped
            ? groupedRows.map((agent) => {
                const open = !collapsed[agent.name];
                const sessions = agent.sessions.filter(session => visible(agent.name, session));
                const agentId = domId("agent-history-agent", agent.name);
                return (
                  <section id={agentId} key={agent.name}>
                    <button
                      id={`${agentId}-row`}
                      type="button"
                      aria-expanded={open}
                      onClick={() => setCollapsed((current) => ({ ...current, [agent.name]: open }))}
                      className="flex h-6 w-full items-center gap-1 px-2 text-left text-xs text-zinc-300 select-none hover:bg-zinc-800/60"
                    >
                      {open ? (
                        <ChevronDown id={`${agentId}-chevron`} size={13} className="shrink-0 text-zinc-500" />
                      ) : (
                        <ChevronRight id={`${agentId}-chevron`} size={13} className="shrink-0 text-zinc-500" />
                      )}
                      {hasAgentBrand(agent.name) ? (
                        <AgentBrandIcon id={`${agentId}-icon`} agent={agent.name} />
                      ) : (
                        <Sparkles id={`${agentId}-icon`} size={13} className="shrink-0 text-violet-300" />
                      )}
                      <span id={`${agentId}-name`} className="min-w-0 flex-1 truncate">
                        {labelOf(agent.name)}
                      </span>
                      <span id={`${agentId}-count`} className="shrink-0 pr-1 text-[10px] text-zinc-600 tabular-nums">
                        {agent.sessions.length}
                      </span>
                    </button>
                    {open ? (
                      <div id={`${agentId}-chats`}>
                        <PanelRows
                          items={sessions}
                          height="22px"
                          pinned={renaming ? sessions.findIndex((session) => renaming.key === `${agent.name}:${session.name}`) : -1}
                        >{session => renderChatRow(agent.name, session, null, true)}</PanelRows>
                      </div>
                    ) : null}
                  </section>
                );
              })
            : searching
            ? (
              <div id="agent-history-search-results">{renderRows(timeline)}</div>
            )
            : timeBuckets.map((bucket) => {
                const open = !collapsedTimes[bucket.label];
                const sectionId = domId("agent-history-time", bucket.label);
                return (
                  <section id={sectionId} key={bucket.label} className="mt-2 first:mt-0">
                    <button
                      id={`${sectionId}-row`}
                      type="button"
                      aria-expanded={open}
                      onClick={() => setCollapsedTimes((current) => ({ ...current, [bucket.label]: open }))}
                      className="flex h-7 w-full items-center gap-1 px-2 text-left text-[10px] font-semibold tracking-wide text-zinc-500 uppercase select-none hover:bg-zinc-800/60 hover:text-zinc-300"
                    >
                      {open ? (
                        <ChevronDown id={`${sectionId}-chevron`} size={13} className="shrink-0" />
                      ) : (
                        <ChevronRight id={`${sectionId}-chevron`} size={13} className="shrink-0" />
                      )}
                      <span id={`${sectionId}-name`} className="min-w-0 flex-1">{bucket.label}</span>
                      <span id={`${sectionId}-count`} className="tabular-nums">{bucket.rows.length}</span>
                    </button>
                    {open ? (
                      <div id={`${sectionId}-chats`}>
                        {renderRows(bucket.rows.filter(row => row.kind === "chat" || visible(row.agent, row.session)))}
                      </div>
                    ) : null}
                  </section>
                );
              })}

          {!allFailed
            ? failed.map((agent) => {
                const agentId = domId("agent-history-agent-error", agent.name);
                return (
                  <p id={agentId} key={agent.name} className="px-3 py-1 text-[11px] text-red-300">
                    <span id={`${agentId}-name`}>{labelOf(agent.name)}: </span>
                    {agent.error}
                  </p>
                );
              })
            : null}
        </div>

      </>}
      {menu ? (
        <ContextMenu id="agent-history-menu" label={chatLabel(menu.session)} x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          {menu.session.transcript ? (
            <ContextMenuItem id="agent-history-menu-details" icon={<MessageSquare />} label="Sharing details"
              onClick={() => {
                setMenu(null);
                if (project && menu.session.transcript) void conversation.open({ details: true, project,
                  item: menu.session.transcript, enabled: agentNames.includes(menu.agent), onDelete: saved.refresh });
              }} />
          ) : (
          <ContextMenuItem
            id="agent-history-menu-rename"
            icon={<Pencil />}
            label="Rename"
            disabled={!menu.session.recordId}
            title={menu.session.recordId ? "Rename this chat" : "This chat is not saved yet"}
            onClick={() => {
              const target = menu;
              setMenu(null);
              startRename(`${target.agent}:${target.session.name}`, target.session);
            }}
          />
          )}
          {!menu.session.transcript && !menu.session.closed ? (
            <ContextMenuItem
              id="agent-history-menu-close"
              icon={<Trash2 />}
              label="Close chat"
              danger
              disabled={Boolean(useAgents.getState().states[sessionKey(menu.agent, menu.session.name)]?.running)}
              onClick={() => {
                const target = menu;
                setMenu(null);
                closeChat(target.agent, target.session.name);
              }}
            />
          ) : null}
          <ContextMenuItem
            id="agent-history-menu-delete"
            icon={<Trash2 />}
            label="Delete conversation"
            danger
            disabled={menu.session.transcript
              ? Boolean(menu.session.transcript.runningOn?.length || menu.session.transcript.title.endsWith(" (conflict)"))
              : !menu.session.recordId || Boolean(current.states[sessionKey(menu.agent, menu.session.name)]?.running)}
            onClick={() => void deleteConversation(menu.agent, menu.session)}
          />
        </ContextMenu>
      ) : null}
    </div>
  );
}
