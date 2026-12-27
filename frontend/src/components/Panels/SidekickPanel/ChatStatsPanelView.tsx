import { onSecond } from "../../../lib/runtime/shared-clock";
import { BarChart3, Copy, Eraser, Loader2, MoreHorizontal, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { builtinAgentLabel, quotesForAdvertised } from "../../../lib/agent-models";
import { priceChat } from "../../../lib/chat-cost";
import { useAgentCatalog } from "../../../lib/stores/agent-catalog";
import { formatCost, formatDuration, formatTokens, hasUsage, totalsOf } from "../../../lib/chat-stats";
import { sessionKey, useAgents } from "../../../lib/stores/agents";
import { useChatStats, useChatStatsFor } from "../../../lib/stores/chat-stats";
import { useSettings } from "../../../lib/stores/settings";
import { ContextMenu, ContextMenuItem } from "../../ContextMenu";
import { AgentBrandIcon, hasAgentBrand } from "../../Agent/AgentBrandIcon";
import { ActivitySection, TurnsSection } from "../../Agent/ChatStats/ChatStatsActivity";
import { Section, type Sid } from "../../Agent/ChatStats/ChatStatsParts";
import { ContextMeter, CostRow, TokenCards } from "../../Agent/ChatStats/ChatStatsUsage";

type Props = {
  agent: string;
  name: string;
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

export function ChatStatsPanelView({ agent, name, visible, instance }: Props) {
  const sid: Sid = (id) => (instance ? `${instance}-${id}` : id);
  const running = useAgents(
    useShallow((state) => {
      const current = state.states[sessionKey(agent, name)]?.running;
      return current ? { startedAt: current.startedAt, cancelling: current.cancelling } : null;
    }),
  );
  const customAgents = useSettings((state) => state.agents.customAgents);
  const chat = useChatStatsFor(agent, name);
  const [menu, setMenu] = useState<{ x: number; y: number; right: number } | null>(null);
  useEffect(() => { setMenu(null); }, []);
  const [copied, setCopied] = useState(false);
  const now = useNow(visible && Boolean(running));

  const catalog = useAgentCatalog(state => state.catalog);
  const pricing = useMemo(() => {
    const turns = chat?.turns ?? [];
    const models = new Set(turns.flatMap(turn => !turn.cost && turn.model ? [turn.model] : []));
    const quotes = models.size ? quotesForAdvertised(catalog[agent] ?? [],
      Array.from(models, id => ({ id, name: id })), agent, catalog) : [];
    return priceChat(agent, turns, chat?.cost ?? null, quotes);
  }, [agent, catalog, chat]);
  const { turns } = pricing;
  const totals = useMemo(() => ({ ...totalsOf(turns), cost: pricing.total }), [turns, pricing.total]);
  const liveTurn = turns.length > 0 && turns[turns.length - 1].status === null ? turns[turns.length - 1] : null;
  const lastFinished = [...turns].reverse().find((turn) => turn.status !== null) ?? null;

  const agentLabel = customAgents.find((item) => item.name === agent)?.label || builtinAgentLabel(agent);
  const model = liveTurn?.model ?? lastFinished?.model ?? null;
  const thinking = liveTurn?.thinking ?? lastFinished?.thinking ?? null;
  const reportsUsage = turns.some((turn) => hasUsage(turn.usage));
  const finishedCount = turns.filter((turn) => turn.status !== null).length;

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copyJson = () => {
    setMenu(null);
    const payload = { agent, session: name, totals, stats: chat };
    void navigator.clipboard.writeText(JSON.stringify(payload, null, 2)).then(() => setCopied(true));
  };

  return (
    <div id={sid("chat-stats-panel")} data-text-find="" className="@container flex min-h-0 flex-1 flex-col select-none">
      <div id={sid("chat-stats-header")} className="absolute top-1 right-2 flex h-7 items-center gap-1">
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
          className="flex size-7 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
        >
          <MoreHorizontal id={sid("chat-stats-menu-icon")} size={14} />
        </button>
      </div>

      <div id={sid("chat-stats-chat")} className="flex shrink-0 items-center gap-2 px-3 pb-2">
        {hasAgentBrand(agent) ? (
          <AgentBrandIcon id={sid("chat-stats-agent-icon")} agent={agent} className="size-4" />
        ) : (
          <Sparkles id={sid("chat-stats-agent-icon")} size={14} className="shrink-0 text-violet-300" />
        )}
        <div id={sid("chat-stats-chat-text")} className="flex min-w-0 flex-1 flex-col">
          <span id={sid("chat-stats-chat-model")} title={[agentLabel, model ?? "default model", thinking].filter(Boolean).join(" / ")} className="truncate text-[11px] text-zinc-400">
            {[agentLabel, model ?? "default model", thinking].filter(Boolean).join(" · ")}
          </span>
        </div>
        {running ? (
          <span
            id={sid("chat-stats-running")}
            className="flex shrink-0 items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] text-sky-200 tabular-nums"
          >
            <Loader2 id={sid("chat-stats-running-icon")} size={10} className="motion-safe:animate-spin" />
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
          <Section sid={sid} id="usage" title="Tokens" aside={pricing.total ? (pricing.total.partial ? "Partial " : pricing.total.estimated ? "Est. " : "") + formatCost(pricing.total) : undefined}>
            {totals.usage.total != null && <div id={sid("chat-stats-total")} className="mb-2 text-xl font-medium tracking-tight text-zinc-100 tabular-nums">{formatTokens(totals.usage.total)}</div>}
            {!reportsUsage && finishedCount > 0 ? (
              <p id={sid("chat-stats-no-usage")} className="mb-2 rounded-md border border-zinc-800 bg-zinc-900/60 px-2 py-1.5 text-[11px] leading-4 text-zinc-400">
                {agentLabel} has not sent token counts for this chat. Some agents only report the context window, and some report nothing.
              </p>
            ) : null}
            {reportsUsage && <>
            <TokenCards sid={sid} usage={totals.usage} live={liveTurn?.usage ?? null} agentLabel={agentLabel} />
            <CostRow sid={sid} pricing={pricing} />
            </>}
          </Section>

          <Section sid={sid} id="context" title="Context window">
            <ContextMeter sid={sid} context={chat?.context ?? null} />
          </Section>

          <Section sid={sid} id="activity" title="Activity" aside={`${totals.turns} ${totals.turns === 1 ? "turn" : "turns"}`}>
            <ActivitySection sid={sid} totals={totals} />
          </Section>

          <Section sid={sid} id="turns" title="Turns" aside={String(turns.length)}>
            <TurnsSection sid={sid} turns={turns} now={now} />
          </Section>
        </div>
      )}

      {menu ? (
        <ContextMenu id={sid("chat-stats-menu")} label="Chat stats actions" x={menu.x} y={menu.y} anchorRight={menu.right} onClose={() => {setMenu(null); document.getElementById(sid("chat-stats-menu-button"))?.focus();}}>
          <ContextMenuItem id={sid("chat-stats-menu-copy")} icon={<Copy id={sid("chat-stats-menu-copy-glyph")} />} label="Copy as JSON" disabled={!chat} onClick={copyJson} />
          <ContextMenuItem
            id={sid("chat-stats-menu-reset")}
            icon={<Eraser id={sid("chat-stats-menu-reset-glyph")} />}
            label="Reset stats for this chat"
            danger
            disabled={!chat || finishedCount === 0}
            onClick={() => {
              setMenu(null);
              useChatStats.getState().resetChat(agent, name);
            }}
          />
        </ContextMenu>
      ) : null}
    </div>
  );
}
