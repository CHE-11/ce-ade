import { ArrowUpRight, Check, ChevronRight, FileText, Loader2, Square } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import type { RunningAgentTurn } from "../../../../types/agents";
import { activityKey } from "../../lib/agent-activity";
import { liveChat } from "../../lib/agent/chat-message";
import { cn } from "../../lib/cn";
import { useAgents } from "../../lib/stores/agents";
import { messageOf } from "../../lib/tree";
import { ChatPeek } from "./ChatPeek";
import { useClock } from "./clock";
import { cardStatusLabel, type DashboardCard } from "./dashboard-cards";
import { dismissFailure, toggleCard, toggleSelectCard, useDashboardState } from "./dashboard-state";
import { Age, IconButton, ProviderIcon, Section, TextButton } from "./DashboardParts";
import { DashboardStatusIcon } from "./DashboardStatusIcon";
import { cardRowId, focusCard, holdFocus } from "./focus-row";
import { elapsedLabel } from "./review-queue";
import type { Dashboard } from "./useDashboard";

function RunningTime({ id, startedAt }: { id: string; startedAt: number }) {
  const now = useClock(1000);
  return <time id={id} title={`Started ${new Date(startedAt).toLocaleString()}`} className="text-xs whitespace-nowrap text-sky-300 tabular-nums">{elapsedLabel(now - startedAt)}</time>;
}

function ChatRow({ card, turn, compact, anySelected, onOpen }: { card: DashboardCard; turn?: RunningAgentTurn; compact: boolean; anySelected: boolean; onOpen: () => void }) {
  const id = cardRowId(card.key);
  const open = useDashboardState((state) => Boolean(state.open[card.key]));
  const selected = useDashboardState((state) => Boolean(state.selectedKeys[card.key]));
  const draft = useDashboardState((state) => Boolean(state.replies[card.key]));
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const running = card.kind === "running";
  const started = running ? liveChat({ project: card.projectPath, agent: card.agent, session: card.session, recordId: card.recordId })?.running?.startedAt ?? turn?.startedAt : null;
  const stop = async () => {
    if (stopping) return;
    const refocus = holdFocus(id);
    setStopping(true);
    setError("");
    try {
      await useAgents.getState().stopChat(card.projectPath, card.agent, card.session);
      refocus();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setStopping(false);
    }
  };
  const meta = [card.agentLabel, card.model, card.thinking].filter(Boolean).join(" · ");
  const status = cardStatusLabel(card);
  const showStatus = card.plan || card.draft || card.kind === "attention" || card.kind === "failure" || card.kind === "cancelled";
  return (
    <div id={id} data-card={card.key} className="group/row min-w-0">
      <div
        id={`${id}-row`}
        className={cn(
          "flex min-w-0 items-center gap-1 pr-2 hover:bg-zinc-900/70 focus-within:bg-zinc-900/70",
          open && "bg-zinc-900/60",
          selected && "bg-sky-500/8",
        )}
      >
        <button
          id={`${id}-select`}
          type="button"
          role="checkbox"
          aria-checked={selected}
          aria-label={`Select ${card.title}`}
          title={selected ? "Deselect chat" : "Select for bulk actions"}
          onClick={() => toggleSelectCard(card.key)}
          className={cn(
            "ml-2 flex size-4 shrink-0 items-center justify-center rounded border transition-opacity focus-visible:opacity-100 focus-visible:outline-1 focus-visible:outline-sky-500",
            selected
              ? "border-sky-500 bg-sky-500/20 text-sky-300 opacity-100"
              : cn("border-zinc-700 bg-zinc-950 text-transparent hover:border-zinc-500", anySelected ? "opacity-100" : "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100"),
          )}
        >
          <Check id={`${id}-select-icon`} size={11} />
        </button>
        <button
          id={`${id}-toggle`}
          type="button"
          aria-expanded={open}
          aria-controls={open ? `${id}-peek` : undefined}
          title={`${card.title}\n${card.projectPath}\n${meta}\n${card.detail || status}`}
          onClick={() => toggleCard(card.key, !open)}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2.5 rounded-sm pr-1 pl-1.5 text-left focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-sky-500",
            compact ? "py-1.5" : "py-2.5",
          )}
        >
          <ChevronRight id={`${id}-chevron`} size={13} className={cn("shrink-0 text-zinc-500 motion-safe:transition-transform", open && "rotate-90 text-zinc-200")} />
          <ProviderIcon id={`${id}-agent`} agent={card.agent} className="size-4" />
          <span id={`${id}-name`} className="min-w-0 flex-1">
            <span id={`${id}-heading`} className="flex items-center gap-1.5">
              <span id={`${id}-title`} className="truncate text-[12px] font-medium text-zinc-100">{card.title}</span>
              {draft ? <FileText id={`${id}-draft`} size={12} aria-label="Unsent reply" className="shrink-0 text-sky-300" /> : null}
            </span>
            <span id={`${id}-meta`} className="mt-0.5 block truncate text-[11px] text-zinc-400">
              {card.projectName} <span id={`${id}-sep`} className="px-0.5 text-zinc-600">·</span> {card.agentLabel}
              {card.model ? <span id={`${id}-model`} className="text-zinc-400"> · {card.model}</span> : null}
            </span>
          </span>
          <span id={`${id}-state`} className="flex shrink-0 items-center gap-1.5 text-xs">
            {running || showStatus ? <DashboardStatusIcon id={`${id}-status-icon`} card={card} /> : null}
            {started != null ? <RunningTime id={`${id}-elapsed`} startedAt={started} />
              : showStatus || running ? <span id={`${id}-status`} className={cn("hidden text-zinc-300 @sm:inline", card.kind === "failure" && "text-red-300")}>{status}</span>
                : card.lastUsed ? <Age id={`${id}-age`} at={card.lastUsed} /> : null}
          </span>
        </button>
        {running ? <IconButton id={`${id}-stop`} icon={stopping ? Loader2 : Square} disabled={stopping} label={`Stop ${card.title}`} onClick={() => void stop()} className="hover:text-red-300" /> : null}
        <IconButton id={`${id}-open`} icon={ArrowUpRight} label={`Open chat · ${card.title}`} onClick={onOpen} />
      </div>
      {error ? <p id={`${id}-error`} role="alert" className="px-3 py-2 text-xs text-red-300">{error}</p> : null}
      {open ? <ChatPeek id={`${id}-peek`} card={card} turn={turn} onOpen={onOpen} /> : null}
    </div>
  );
}

type Props = {
  id: string;
  title: string;
  cards: DashboardCard[];
  data: Dashboard;
  limit?: number;
  compact?: boolean;
};

export function DashboardChats({ id, title, cards, data, limit, compact = false }: Props) {
  const [expanded, setExpanded] = useState(false);
  const anySelected = useDashboardState((state) => Object.keys(state.selectedKeys).length > 0);
  if (!cards.length) return null;
  const rows = expanded || !limit ? cards : cards.slice(0, limit);
  const unread = cards.filter((card) => !card.plan && card.kind === "attention");
  const failures = cards.filter((card) => card.kind === "failure" && card.cause !== null);

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const key = target.closest<HTMLElement>("[data-card]")?.dataset.card;
    if (!key) return;
    if (event.key === "Escape" && useDashboardState.getState().open[key]) {
      event.preventDefault();
      event.stopPropagation();
      toggleCard(key, false);
      focusCard(key);
      return;
    }
    if (target.id !== cardRowId(key) + "-toggle") return;
    const index = rows.findIndex((card) => card.key === key);
    const next = event.key === "ArrowDown" ? rows[index + 1] : event.key === "ArrowUp" ? rows[index - 1] : null;
    if (next) {
      event.preventDefault();
      focusCard(next.key);
    }
  };

  return (
    <Section
      id={id}
      title={title}
      count={cards.length}
      action={
        <>
          {unread.length > 1 ? (
            <TextButton
              id={`${id}-mark-all-read`}
              onClick={() => {
                const store = useAgents.getState();
                for (const card of unread) store.markSeen(card.projectPath, card.agent, card.session);
              }}
            >
              Mark all read
            </TextButton>
          ) : null}
          {failures.length > 1 ? (
            <TextButton
              id={`${id}-dismiss-all`}
              onClick={() => {
                for (const card of failures) {
                  if (card.cause !== null) dismissFailure(card.key, card.cause);
                }
              }}
            >
              Dismiss failures
            </TextButton>
          ) : null}
          {limit && cards.length > limit ? (
            <TextButton id={`${id}-all`} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? "Show fewer" : "Show all"}
            </TextButton>
          ) : null}
        </>
      }
    >
      <div id={`${id}-list`} onKeyDown={move} className="divide-y divide-zinc-800/80 overflow-hidden rounded-lg border border-zinc-800">
        {rows.map((card) => (
          <ChatRow
            key={card.key}
            card={card}
            compact={compact}
            anySelected={anySelected}
            turn={data.turns[activityKey(card.projectPath, card.agent, card.session)]}
            onOpen={() => data.openChatAt(card.projectId, card.agent, card.session)}
          />
        ))}
      </div>
    </Section>
  );
}
