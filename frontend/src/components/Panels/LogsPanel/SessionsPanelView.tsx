import { Loader2, RefreshCw, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AgentSession } from "../../../../../types/agents";
import { agentSessions, isPaseoChat } from "../../../lib/agent-client";
import { BUILTIN_AGENTS, builtinAgentLabel, selectableAgents } from "../../../lib/agent-models";
import { cn } from "../../../lib/cn";
import { useAgents } from "../../../lib/stores/agents";
import { closeAgentEditorTabs, useEditor } from "../../../lib/stores/editor";
import { useSettings } from "../../../lib/stores/settings";
import { absoluteTime, relativeTime } from "../../../lib/time";
import { domId, messageOf } from "../../../lib/tree";
import { AgentBrandIcon, hasAgentBrand } from "../../Agent/AgentBrandIcon";

type ProviderSessions = {
  name: string;
  sessions: AgentSession[];
  error: string | null;
};

export function SessionsPanelView({ root, project }: { root: string; project: string | null }) {
  const builtinAgents = useAgents(state => state.runtime?.builtinAgents);
  const active = useAgents(state => state.active);
  const customAgents = useSettings((state) => state.agents.customAgents);
  const agentOrder = useSettings((state) => state.agents.agentOrder);
  const enabledAgents = useSettings((state) => state.agents.enabledAgents);
  const providers = useMemo(() => selectableAgents([
    ...BUILTIN_AGENTS, ...(builtinAgents ?? []), ...customAgents.map(item => item.name.trim()).filter(Boolean),
  ], enabledAgents, agentOrder), [agentOrder, builtinAgents, customAgents, enabledAgents]);
  const labelOf = (name: string) => customAgents.find((item) => item.name === name)?.label || builtinAgentLabel(name);
  const [rows, setRows] = useState<ProviderSessions[]>([]);
  const [loading, setLoading] = useState(false);
  const [killing, setKilling] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const ticket = useRef(0);
  const listed = useMemo(() => new Map(rows.map((row) => [row.name, row])), [rows]);

  const load = useCallback(() => {
    const request = ++ticket.current;
    if (!project || providers.length === 0) {
      setRows([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    void (async () => {
      const next = await Promise.all(
        providers.map(async (name) => {
          try {
            return { name, sessions: await agentSessions(project, name), error: null };
          } catch (caught) {
            return { name, sessions: [] as AgentSession[], error: messageOf(caught) };
          }
        }),
      );
      if (ticket.current !== request) return;
      setRows(next);
      setLoading(false);
    })();
  }, [project, providers]);

  const kill = async (agent: string, names: string[], all = false) => {
    if (!project || killing) return;
    const targets = names.map((name) => name.trim()).filter(Boolean);
    if (targets.length === 0) return;
    setKilling(all || targets.length !== 1 ? `${agent}:*` : `${agent}:${targets[0]}`);
    setNotice(null);
    const result = await useAgents.getState().closeChats(project, agent, targets);
    if (result.closed.length > 0) closeAgentEditorTabs(project, agent, result.closed);
    setNotice(result.error);
    setKilling(null);
    load();
  };

  useEffect(() => {
    load();
    return () => { ticket.current++; };
  }, [load]);

  return (
    <div id={`${root}-sessions`} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div id={`${root}-sessions-toolbar`} className="flex shrink-0 items-center gap-2 border-b border-zinc-800/80 px-3 py-2">
        <p id={`${root}-sessions-intro`} className="min-w-0 flex-1 text-[11px] leading-4 text-zinc-500">
          Open ACPX and Paseo sessions in this project.
        </p>
        <IconButton id={`${root}-sessions-refresh`} label="Refresh sessions" onClick={load}>
          <RefreshCw id={`${root}-sessions-refresh-icon`} size={13} className={loading ? "motion-safe:animate-spin" : undefined} />
        </IconButton>
      </div>
      {!project ? (
        <p id={`${root}-sessions-needs-project`} className="px-3 py-2 text-xs text-zinc-500">
          Open a project to list sessions.
        </p>
      ) : null}
      {project && providers.length === 0 ? (
        <p id={`${root}-sessions-none-enabled`} className="px-3 py-2 text-xs leading-5 text-zinc-500">
          No providers are selected. Turn one on in agent settings to list its sessions.
        </p>
      ) : null}
      {notice ? (
        <p id={`${root}-sessions-notice`} className="px-3 py-2 text-xs leading-5 text-red-300">
          {notice}
        </p>
      ) : null}
      {project && providers.length > 0 && loading && rows.length === 0 ? (
        <p id={`${root}-sessions-loading`} className="flex items-center gap-2 px-3 py-2 text-xs text-zinc-500">
          <Loader2 id={`${root}-sessions-loading-icon`} size={12} className="motion-safe:animate-spin" />
          Loading sessions…
        </p>
      ) : null}
      <div id={`${root}-sessions-list`} className="min-h-0 flex-1 overflow-y-auto pb-2">
        {project
          ? providers.map((name) => {
              const row = listed.get(name);
              const sessions = row?.sessions ?? [];
              const providerId = `${root}-provider-${domId("agent", name)}`;
              return (
                <section id={providerId} key={name}>
                  <div id={`${providerId}-row`} className="flex h-6 items-center gap-1.5 px-2 text-xs text-zinc-300">
                    {hasAgentBrand(name) ? (
                      <AgentBrandIcon id={`${providerId}-icon`} agent={name} />
                    ) : (
                      <Sparkles id={`${providerId}-icon`} size={13} className="shrink-0 text-violet-300" />
                    )}
                    <span id={`${providerId}-name`} className="min-w-0 flex-1 truncate">
                      {labelOf(name)}
                    </span>
                    {sessions.length > 0 ? (
                      <button
                        id={`${providerId}-kill`}
                        type="button"
                        title={`Kill all ${labelOf(name)} sessions`}
                        aria-label={`Kill all ${labelOf(name)} sessions`}
                        disabled={Boolean(killing)}
                        onClick={() => void kill(name, sessions.map((session) => session.name), true)}
                        className="flex size-5 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-red-500/15 hover:text-red-300 disabled:pointer-events-none disabled:opacity-40"
                      >
                        {killing === `${name}:*` ? (
                          <Loader2 id={`${providerId}-kill-icon`} size={11} className="motion-safe:animate-spin" />
                        ) : (
                          <X id={`${providerId}-kill-icon`} size={11} />
                        )}
                      </button>
                    ) : null}
                    <span id={`${providerId}-count`} className="shrink-0 pr-1 text-[10px] text-zinc-400 tabular-nums">
                      {row ? sessions.length : "…"}
                    </span>
                  </div>
                  {row?.error ? (
                    <p id={`${providerId}-error`} className="px-7 pb-1 text-[11px] leading-4 text-red-300">
                      {row.error}
                    </p>
                  ) : null}
                  {sessions.map((session, index) => {
                    const sessionId = `${providerId}-session-${index}`;
                    const title = session.title?.trim();
                    const primary = title || session.name || "Session";
                    const when = session.lastUsedAt ? relativeTime(session.lastUsedAt) : "";
                    const selected = active.agent === name && active.name === session.name;
                    const detail = [session.name, session.recordId, session.cwd, session.lastUsedAt ? absoluteTime(session.lastUsedAt) : ""].filter(Boolean).join(" · ");
                    const meta = [isPaseoChat(session.recordId) ? "Paseo" : "ACPX", title && session.name, session.recordId].filter(Boolean).join(" · ");
                    const killKey = `${name}:${session.name}`;
                    const canKill = Boolean(session.name.trim());
                    return (
                      <div
                        id={sessionId}
                        key={`${session.recordId}:${session.name}:${index}`}
                        className={cn("flex items-start pr-1", selected ? "bg-zinc-800/80 text-zinc-100" : "text-zinc-300 hover:bg-zinc-800/60")}
                      >
                        <button
                          id={`${sessionId}-open`}
                          type="button"
                          title={detail}
                          disabled={!canKill}
                          onClick={() => {
                            useAgents.getState().select(name, session.name, session.recordId);
                            useEditor.getState().openAgent(name, session.name);
                          }}
                          className="flex min-w-0 flex-1 flex-col gap-0.5 py-1 pl-7 text-left"
                        >
                          <span id={`${sessionId}-line`} className="flex w-full min-w-0 items-center gap-2">
                            <span id={`${sessionId}-title`} className="min-w-0 flex-1 truncate text-xs">
                              {primary}
                            </span>
                            {when ? (
                              <span id={`${sessionId}-time`} className="shrink-0 text-[10px] text-zinc-400">
                                {when}
                              </span>
                            ) : null}
                          </span>
                          {meta ? (
                            <span id={`${sessionId}-meta`} className="w-full truncate font-mono text-[10px] text-zinc-500">
                              {meta}
                            </span>
                          ) : null}
                        </button>
                        <button
                          id={`${sessionId}-kill`}
                          type="button"
                          title={canKill ? "Kill session" : "This session has no name"}
                          aria-label={canKill ? `Kill ${primary}` : "This session has no name"}
                          disabled={!canKill || Boolean(killing)}
                          onClick={() => void kill(name, [session.name])}
                          className="mt-1 flex size-6 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-red-500/15 hover:text-red-300 disabled:pointer-events-none disabled:opacity-40"
                        >
                          {killing === killKey ? (
                            <Loader2 id={`${sessionId}-kill-icon`} size={12} className="motion-safe:animate-spin" />
                          ) : (
                            <X id={`${sessionId}-kill-icon`} size={12} />
                          )}
                        </button>
                      </div>
                    );
                  })}
                </section>
              );
            })
          : null}
      </div>
    </div>
  );
}

function IconButton({ id, label, onClick, children }: { id: string; label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button id={id} type="button" title={label} aria-label={label} onClick={onClick} className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200">
      {children}
    </button>
  );
}
