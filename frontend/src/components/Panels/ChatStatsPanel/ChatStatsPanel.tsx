import { onSecond } from "../../../lib/runtime/shared-clock";
import { BarChart3, Copy, Eraser, Loader2, MoreHorizontal, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { builtinAgentLabel } from "../../../lib/agent-models";
import { chatLabel } from "../../../lib/agent-summary";
import { formatCost, formatDuration, formatTokens, hasUsage, projectTotals, totalsOf } from "../../../lib/chat-stats";
import { cn } from "../../../lib/cn";
import { sessionKey, useAgents } from "../../../lib/stores/agents";
import { useChatStats, useChatStatsFor } from "../../../lib/stores/chat-stats";
import { useSettings } from "../../../lib/stores/settings";
import { ContextMenu, ContextMenuItem } from "../../ContextMenu";
import { AgentBrandIcon, hasAgentBrand } from "../../Agent/AgentBrandIcon";
import { ActivitySection, SourcesSection, TurnsSection } from "../../Agent/ChatStats/ChatStatsActivity";
import { Section, type Sid } from "../../Agent/ChatStats/ChatStatsParts";
import { ContextMeter, CostRow, TokenCards } from "../../Agent/ChatStats/ChatStatsUsage";

type Props = {
  project: string | null;
  /** The panel is on screen. The running clock only ticks then. */
  visible: boolean;
  /** Id prefix so a side panel and an editor tab can show the panel together. */
  instance?: string;
};

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    return onSecond(() => setNow(Date.now()));
  }, [active]);
  return now;
}

function Empty({ sid, id, children }: { sid: Sid; id: string; children: string }) {
  return (
    <div id={sid(id)} className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-xs text-zinc-500">
      <BarChart3 id={sid(`${id}-icon`)} size={22} className="text-zinc-700" />
      <p id={sid(`${id}-copy`)}>{children}</p>
    </div>
  );
}

export function ChatStatsPanel({ project, visible, instance }: Props) {
  const sid: Sid = (id) => (instance ? `${instance}-${id}` : id);
  const active = useAgents(
    useShallow((state) => ({ agent: state.active.agent, name: state.active.name })),
  );
  const running = useAgents(
    useShallow((state) => {
      const current = state.states[sessionKey(state.active.agent, state.active.name)]?.running;
      return current ? { startedAt: current.startedAt, cancelling: current.cancelling } : null;
    }),
  );
  const sessions = useAgents((state) => state.sessions);
  const customAgents = useSettings((state) => state.agents.customAgents);
  const chat = useChatStatsFor(active.agent, active.name);
  const chats = useChatStats((state) => state.chats);
  const [menu, setMenu] = useState<{ x: number; y: number; right: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const now = useNow(visible && Boolean(running));

  const turns = useMemo(() => chat?.turns ?? [], [chat]);
  const totals = useMemo(() => totalsOf(turns, chat?.cost ?? null), [turns, chat?.cost]);
  const projectSummary = useMemo(() => projectTotals(Object.values(chats)), [chats]);
  const liveTurn = turns.length > 0 && turns[turns.length - 1].status === null ? turns[turns.length - 1] : null;
  const lastFinished = [...turns].reverse().find((turn) => turn.status !== null) ?? null;

  const agentLabel = customAgents.find((item) => item.name === active.agent)?.label || builtinAgentLabel(active.agent);
  const listed = sessions.find((item) => item.name === active.name);
  const title = listed ? chatLabel(listed) : active.name;
  const model = liveTurn?.model ?? lastFinished?.model ?? null;
  const thinking = liveTurn?.thinking ?? lastFinished?.thinking ?? null;
  const reportsUsage = turns.some((turn) => hasUsage(turn.usage));
  const finishedCount = turns.filter((turn) => turn.status !== null).length;

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (!project) {
    return (
      <div id={sid("chat-stats-panel")} data-text-find="" className="flex min-h-0 flex-1 flex-col">
        <Empty sid={sid} id="chat-stats-no-project">
          Open a project to see chat stats.
        </Empty>
      </div>
    );
  }

  const copyJson = () => {
    setMenu(null);
    const payload = { agent: active.agent, session: active.name, totals, stats: chat };
    void navigator.clipboard.writeText(JSON.stringify(payload, null, 2)).then(() => setCopied(true));
  };

  return (
    <div id={sid("chat-stats-panel")} data-text-find="" className="@container flex min-h-0 flex-1 flex-col select-none">
      <div id={sid("chat-stats-header")} className="flex h-8 shrink-0 items-center gap-1 px-3">
        <span id={sid("chat-stats-heading")} className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          Chat stats
        </span>
        {copied ? (
          <span id={sid("chat-stats-copied")} className="text-[10px] text-emerald-300">
            Copied
          </span>
        ) : null}
        <button
          id={sid("chat-stats-menu-button")}
          type="button"
          title="More actions"
          aria-label="More actions"
          aria-haspopup="menu"
          aria-expanded={Boolean(menu)}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setMenu({ x: rect.left, y: rect.bottom + 4, right: rect.right });
          }}
          className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
        >
          <MoreHorizontal id={sid("chat-stats-menu-icon")} size={14} />
        </button>
      </div>

      <div id={sid("chat-stats-chat")} className="flex shrink-0 items-center gap-2 px-3 pb-2">
        {hasAgentBrand(active.agent) ? (
          <AgentBrandIcon id={sid("chat-stats-agent-icon")} agent={active.agent} className="size-4" />
        ) : (
          <Sparkles id={sid("chat-stats-agent-icon")} size={14} className="shrink-0 text-violet-300" />
        )}
        <div id={sid("chat-stats-chat-text")} className="flex min-w-0 flex-1 flex-col">
          <span id={sid("chat-stats-chat-title")} className="truncate text-xs font-medium text-zinc-100" title={title}>
            {title}
          </span>
          <span id={sid("chat-stats-chat-model")} className="truncate text-[10px] text-zinc-500">
            {[agentLabel, model ?? "default model", thinking].filter(Boolean).join(" · ")}
          </span>
        </div>
        {running ? (
          <span
            id={sid("chat-stats-running")}
            className="flex shrink-0 items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] text-sky-200 tabular-nums"
          >
            <Loader2 id={sid("chat-stats-running-icon")} size={10} className="animate-spin" />
            {running.cancelling ? "Stopping" : "Running"} {formatDuration(now - running.startedAt)}
          </span>
        ) : null}
      </div>

      {turns.length === 0 ? (
        <Empty sid={sid} id="chat-stats-no-chat">
          Start a chat to collect stats. Tokens, cost, and sources show up after the first message.
        </Empty>
      ) : (
        <div id={sid("chat-stats-scroll")} className="min-h-0 flex-1 overflow-y-auto">
          <Section sid={sid} id="usage" title="Tokens" aside={totals.cost ? formatCost(totals.cost) : undefined}>
            {!reportsUsage && finishedCount > 0 ? (
              <p id={sid("chat-stats-no-usage")} className="mb-2 rounded-md border border-zinc-800 bg-zinc-900/60 px-2 py-1.5 text-[11px] leading-4 text-zinc-400">
                {agentLabel} has not sent token counts for this chat. Some agents only report the context window, and some report nothing.
              </p>
            ) : null}
            {(!active.agent.startsWith("freehand-wsl-") || reportsUsage) && <>
            <TokenCards sid={sid} usage={totals.usage} live={liveTurn?.usage ?? null} agentLabel={agentLabel} />
            <CostRow sid={sid} total={totals.cost} last={liveTurn?.cost ?? lastFinished?.cost ?? null} />
            </>}
          </Section>

          <Section sid={sid} id="context" title="Context window">
            <ContextMeter sid={sid} context={chat?.context ?? null} />
          </Section>

          <Section sid={sid} id="activity" title="Activity" aside={`${totals.turns} ${totals.turns === 1 ? "turn" : "turns"}`}>
            <ActivitySection sid={sid} totals={totals} />
          </Section>

          <Section sid={sid} id="sources" title="Sources" aside={String(totals.sources.length)}>
            <SourcesSection sid={sid} sources={totals.sources} />
          </Section>

          <Section sid={sid} id="turns" title="Turns" aside={String(turns.length)} defaultOpen={false}>
            <TurnsSection sid={sid} turns={turns} now={now} />
          </Section>
        </div>
      )}

      <footer id={sid("chat-stats-project")} className={cn("shrink-0 border-t border-zinc-800 px-3 py-1.5 text-[10px] text-zinc-500", turns.length === 0 && "mt-auto")}>
        <div id={sid("chat-stats-project-row")} className="flex items-center gap-2 tabular-nums">
          <span id={sid("chat-stats-project-label")} className="font-semibold tracking-wide uppercase">
            Project
          </span>
          <span id={sid("chat-stats-project-chats")}>
            {projectSummary.chats} {projectSummary.chats === 1 ? "chat" : "chats"}
          </span>
          <span id={sid("chat-stats-project-turns")}>{projectSummary.turns} turns</span>
          <span id={sid("chat-stats-project-tokens")} title="Tokens in and out across every chat in this project">
            {formatTokens(projectSummary.usage.input)} in · {formatTokens(projectSummary.usage.output)} out
          </span>
          {projectSummary.cost ? (
            <span id={sid("chat-stats-project-cost")} className="ml-auto text-zinc-300">
              {formatCost(projectSummary.cost)}
            </span>
          ) : null}
        </div>
      </footer>

      {menu ? (
        <ContextMenu id={sid("chat-stats-menu")} label="Chat stats actions" x={menu.x} y={menu.y} anchorRight={menu.right} onClose={() => setMenu(null)}>
          <ContextMenuItem id={sid("chat-stats-menu-copy")} icon={<Copy id={sid("chat-stats-menu-copy-glyph")} />} label="Copy as JSON" disabled={!chat} onClick={copyJson} />
          <ContextMenuItem
            id={sid("chat-stats-menu-reset")}
            icon={<Eraser id={sid("chat-stats-menu-reset-glyph")} />}
            label="Reset stats for this chat"
            danger
            disabled={!chat || finishedCount === 0}
            onClick={() => {
              setMenu(null);
              useChatStats.getState().resetChat(active.agent, active.name);
            }}
          />
        </ContextMenu>
      ) : null}
    </div>
  );
}
