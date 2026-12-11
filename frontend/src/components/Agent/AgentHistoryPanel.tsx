import { ChevronDown, ChevronRight, List, ListTree, Loader2, MessageSquare, MessageSquarePlus, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AgentSession } from "../../../../types/agents";
import { agentSessions } from "../../lib/agent-client";
import { chatLabel } from "../../lib/agent-summary";
import { BUILTIN_AGENTS, selectableAgents } from "../../lib/agent-models";
import { AgentBrandIcon, hasAgentBrand } from "./AgentBrandIcon";
import { cn } from "../../lib/cn";
import { sameProject } from "../../lib/paths";
import { sessionKey, useAgents, type SessionState } from "../../lib/stores/agents";
import { useEditor } from "../../lib/stores/editor";
import { useSettings } from "../../lib/stores/settings";
import { absoluteTime, relativeTime } from "../../lib/time";
import { domId, messageOf } from "../../lib/tree";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";

type AgentChats = { name: string; sessions: AgentSession[]; error: string | null };

const GROUP_KEY = "ce-ade.agent-history-group";

function readGroupedByProvider() {
  try {
    return localStorage.getItem(GROUP_KEY) !== "0";
  } catch {
    return true;
  }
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
  agent,
  session,
  provider,
  running,
  selected,
  grouped,
  onOpen,
  onMenu,
}: {
  agent: string;
  session: AgentSession;
  provider: string | null;
  running: boolean;
  selected: boolean;
  grouped: boolean;
  onOpen: () => void;
  onMenu: (x: number, y: number) => void;
}) {
  const chatId = domId("agent-history-chat", `${agent}:${session.name}`);
  const when = session.lastUsedAt ? relativeTime(session.lastUsedAt) : "";
  const label = chatLabel(session);
  const tip = [provider, label, session.lastUsedAt ? absoluteTime(session.lastUsedAt) : ""].filter(Boolean).join(" · ");
  return (
    <button
      id={chatId}
      type="button"
      title={tip}
      onClick={onOpen}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(event.clientX, event.clientY);
      }}
      className={cn(
        "flex h-[22px] w-full items-center gap-1.5 pr-3 text-left text-xs select-none",
        grouped ? "pl-7" : "pl-2",
        selected ? "row-selected text-zinc-100" : "text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200",
      )}
    >
      {grouped ? (
        running ? (
          <Loader2 id={`${chatId}-icon`} size={12} className="shrink-0 animate-spin text-violet-300" />
        ) : (
          <MessageSquare id={`${chatId}-icon`} size={12} className="shrink-0 text-zinc-500" />
        )
      ) : hasAgentBrand(agent) ? (
        <AgentBrandIcon id={`${chatId}-icon`} agent={agent} className="size-3" />
      ) : (
        <Sparkles id={`${chatId}-icon`} size={12} className="shrink-0 text-violet-300" />
      )}
      {!grouped && running ? <Loader2 id={`${chatId}-running`} size={12} className="shrink-0 animate-spin text-violet-300" /> : null}
      <span id={`${chatId}-name`} className="min-w-0 flex-1 truncate">
        {label}
      </span>
      {when ? (
        <span id={`${chatId}-time`} className="shrink-0 text-[10px] text-zinc-600">
          {when}
        </span>
      ) : null}
    </button>
  );
}

export function AgentHistoryPanel({ project, active }: Props) {
  const runtime = useAgents((state) => state.runtime);
  const customAgents = useSettings((state) => state.agents.customAgents);
  const enabledAgents = useSettings((state) => state.agents.enabledAgents);
  const agentOrder = useSettings((state) => state.agents.agentOrder);
  const agentNames = useMemo(() => {
    const names = new Set<string>(runtime?.builtinAgents.length ? runtime.builtinAgents : BUILTIN_AGENTS);
    for (const agent of customAgents) {
      if (agent.name.trim()) names.add(agent.name);
    }
    return selectableAgents([...names], enabledAgents, agentOrder);
  }, [runtime, customAgents, enabledAgents, agentOrder]);
  const [agents, setAgents] = useState<AgentChats[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [grouped, setGrouped] = useState(readGroupedByProvider);
  const [menu, setMenu] = useState<{ agent: string; name: string; x: number; y: number } | null>(null);
  const ticket = useRef(0);
  const seenProject = useRef(project);

  const listStamp = useAgents((state) => {
    const parts = [state.project ?? "", state.active.agent, state.summaryStamp];
    for (const session of state.sessions) parts.push(`${session.name}:${session.title ?? ""}:${session.requestSummary ?? ""}:${session.lastUsedAt ?? ""}`);
    for (const item of Object.values(state.states)) {
      if (item.recordId) parts.push(`${item.key}:${item.recordId}`);
    }
    return parts.join("|");
  });
  const runningStamp = useAgents((state) =>
    Object.values(state.states)
      .filter((item) => item.running)
      .map((item) => item.key)
      .sort()
      .join("|"),
  );
  const selectedKey = useAgents((state) =>
    project && state.project && sameProject(state.project, project) ? `${state.active.agent}:${state.active.name}` : "",
  );

  const load = useCallback(() => {
    const request = ++ticket.current;
    if (!project) {
      setAgents([]);
      setLoading(false);
      setError(null);
      return;
    }
    if (!runtime?.ready) {
      setLoading(false);
      return;
    }
    if (agentNames.length === 0) {
      setAgents([]);
      setLoading(false);
      setError(runtime.message);
      return;
    }
    setLoading(true);
    setError(null);
    void (async () => {
      const next = await Promise.all(
        agentNames.map(async (name) => {
          try {
            return { name, sessions: await agentSessions(project, name), error: null };
          } catch (caught) {
            return { name, sessions: [] as AgentSession[], error: messageOf(caught) };
          }
        }),
      );
      if (ticket.current !== request) return;
      setAgents(next);
      setLoading(false);
    })();
  }, [project, runtime, agentNames]);

  useEffect(() => {
    if (seenProject.current === project) return;
    seenProject.current = project;
    setAgents([]);
    setError(null);
    setNotice(null);
    setMenu(null);
  }, [project]);

  useEffect(() => {
    if (!active) return;
    load();
  }, [active, load, listStamp]);

  const displayed = useMemo(() => {
    const store = useAgents.getState();
    const running = new Set(Object.values(store.states).filter((item) => item.running).map((item) => `${item.agent}:${item.name}`));
    return agents.map((agent) => {
      const extra = Object.values(store.states).filter((item) => item.agent === agent.name);
      const sessions = mergeSessions(agent.sessions, extra).sort(byRecent(agent.name, running));
      return { ...agent, sessions };
    });
  }, [agents, listStamp, runningStamp]);

  const groups = displayed.filter((agent) => agent.sessions.length > 0);
  const flat = useMemo(() => {
    const running = new Set(runningStamp ? runningStamp.split("|").filter(Boolean) : []);
    return displayed
      .flatMap((agent) => agent.sessions.map((session) => ({ agent: agent.name, session })))
      .sort((left, right) => {
        const leftRunning = running.has(`${left.agent}:${left.session.name}`) ? 0 : 1;
        const rightRunning = running.has(`${right.agent}:${right.session.name}`) ? 0 : 1;
        if (leftRunning !== rightRunning) return leftRunning - rightRunning;
        const leftStamp = left.session.lastUsedAt ?? "\uffff";
        const rightStamp = right.session.lastUsedAt ?? "\uffff";
        return rightStamp.localeCompare(leftStamp);
      });
  }, [displayed, runningStamp]);
  const failed = displayed.filter((agent) => agent.error && agent.sessions.length === 0);
  const allFailed = displayed.length > 0 && groups.length === 0 && failed.length === displayed.length;
  const labelOf = (name: string) => customAgents.find((agent) => agent.name === name)?.label || name;
  const canStart = Boolean(project && runtime?.ready && agentNames.length > 0);

  const startChat = (agent?: string) => {
    if (!project) return;
    const store = useAgents.getState();
    const current = store.project && sameProject(store.project, project) ? store.active.agent : "";
    const chosen = [agent ?? "", current, useSettings.getState().agents.defaultAgent, agentNames[0] ?? ""].find((name) =>
      agentNames.some((item) => item.toLowerCase() === name.toLowerCase()),
    );
    if (!chosen) return;
    const name = store.createSession(chosen);
    if (name) useEditor.getState().openAgent(chosen, name);
  };

  const openChat = (agent: string, name: string) => {
    useAgents.getState().select(agent, name);
    useEditor.getState().openAgent(agent, name);
  };

  const closeChat = (agent: string, name: string) => {
    const key = sessionKey(agent, name);
    void useAgents.getState().closeSession(agent, name).then(() => {
      const failed = useAgents.getState().states[key];
      if (failed) {
        setNotice(failed.error ?? "Could not close that chat.");
        return;
      }
      setNotice(null);
      const ids = Object.values(useEditor.getState().tabs)
        .filter((tab) => tab.kind === "agent" && tab.agent === agent && tab.session === name)
        .map((tab) => tab.id);
      if (ids.length > 0) useEditor.getState().closeTabs(ids);
      load();
    });
  };

  const current = useAgents.getState();

  return (
    <div id="agent-history-panel" data-text-find="" className="flex min-h-0 flex-1 flex-col select-none">
      <div id="agent-history-header" className="flex h-8 shrink-0 items-center gap-1 px-3">
        <span id="agent-history-title" className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          Agent history
        </span>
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
        <HeaderButton id="agent-history-refresh" label="Refresh chats" disabled={!project || !runtime?.ready} onClick={load}>
          <RefreshCw id="agent-history-refresh-icon" size={13} className={loading ? "animate-spin" : undefined} />
        </HeaderButton>
        <HeaderButton id="agent-history-new" label="New chat" disabled={!canStart} onClick={() => startChat()}>
          <MessageSquarePlus id="agent-history-new-icon" size={14} />
        </HeaderButton>
      </div>

      {!project ? (
        <p id="agent-history-no-project" className="px-3 py-2 text-xs leading-5 text-zinc-500">
          Open a project to see its agent chats. Each chat stays with that folder.
        </p>
      ) : null}

      {project && runtime && !runtime.ready ? (
        <p id="agent-history-runtime" className="px-3 pb-2 text-xs leading-5 text-amber-200">
          {runtime.message ?? "acpx is not ready. Chats load once it is available."}
        </p>
      ) : null}

      {project && !runtime ? (
        <p id="agent-history-runtime-checking" className="px-3 py-2 text-xs text-zinc-500">
          Checking for acpx…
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

      {project && !loading && groups.length === 0 && !error && !allFailed && runtime?.ready ? (
        <div id="agent-history-empty" className="flex flex-col gap-2 px-3 py-2">
          <p id="agent-history-empty-copy" className="text-xs leading-5 text-zinc-500">
            No chats yet. A new chat is kept with this project.
          </p>
          <button
            id="agent-history-empty-new"
            type="button"
            disabled={!canStart}
            onClick={() => startChat()}
            className="self-start rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-700 disabled:opacity-40"
          >
            New chat
          </button>
        </div>
      ) : null}

      {project && loading && groups.length === 0 && !error ? (
        <p id="agent-history-loading" className="flex items-center gap-2 px-3 py-2 text-xs text-zinc-500">
          <Loader2 id="agent-history-loading-icon" size={12} className="animate-spin" />
          Loading chats…
        </p>
      ) : null}

      <div id="agent-history-list" className="min-h-0 flex-1 overflow-y-auto pb-2">
        {grouped
          ? groups.map((agent) => {
              const open = !collapsed[agent.name];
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
                      {agent.sessions.map((session) => (
                        <ChatRow
                          key={session.name}
                          agent={agent.name}
                          session={session}
                          provider={null}
                          running={Boolean(current.states[sessionKey(agent.name, session.name)]?.running)}
                          selected={selectedKey === `${agent.name}:${session.name}`}
                          grouped
                          onOpen={() => openChat(agent.name, session.name)}
                          onMenu={(x, y) => setMenu({ agent: agent.name, name: session.name, x, y })}
                        />
                      ))}
                    </div>
                  ) : null}
                </section>
              );
            })
          : flat.map((row) => (
              <ChatRow
                key={`${row.agent}:${row.session.name}`}
                agent={row.agent}
                session={row.session}
                provider={labelOf(row.agent)}
                running={Boolean(current.states[sessionKey(row.agent, row.session.name)]?.running)}
                selected={selectedKey === `${row.agent}:${row.session.name}`}
                grouped={false}
                onOpen={() => openChat(row.agent, row.session.name)}
                onMenu={(x, y) => setMenu({ agent: row.agent, name: row.session.name, x, y })}
              />
            ))}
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

      {menu ? (
        <ContextMenu id="agent-history-menu" label={menu.name} x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          <ContextMenuItem
            id="agent-history-menu-close"
            icon={<Trash2 />}
            label="Close chat"
            danger
            disabled={Boolean(useAgents.getState().states[sessionKey(menu.agent, menu.name)]?.running)}
            onClick={() => {
              const target = menu;
              setMenu(null);
              closeChat(target.agent, target.name);
            }}
          />
        </ContextMenu>
      ) : null}
    </div>
  );
}
