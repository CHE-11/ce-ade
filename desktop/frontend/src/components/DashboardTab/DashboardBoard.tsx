import { ChevronLeft, ChevronRight, FileText } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import type { RunningAgentTurn } from "../../../../types/agents";
import { activityKey } from "../../lib/agent-activity";
import { liveChat } from "../../lib/agent/chat-message";
import { cn } from "../../lib/cn";
import { AgentBrandIcon, hasAgentBrand } from "../Agent/AgentBrandIcon";
import { BoardPeekDrawer } from "./BoardPeekDrawer";
import { useClock } from "./clock";
import { cardStatusLabel, groupBoardCards, type DashboardCard } from "./dashboard-cards";
import { setBoardInspect, useDashboardState } from "./dashboard-state";
import { writeDashboardView, type DashboardBoardGroup, type DashboardBoardSort } from "./dashboard-view";
import { DashboardCardActions } from "./DashboardCardActions";
import { Age } from "./DashboardParts";
import { DashboardStatusIcon } from "./DashboardStatusIcon";
import { elapsedLabel, type ReviewChat, type ReviewItem } from "./review-queue";

type Props = {
  id: string;
  loading: boolean;
  group: DashboardBoardGroup;
  sort?: DashboardBoardSort;
  compact?: boolean;
  collapsedColumns?: string[];
  cards: DashboardCard[];
  projects: { id: string; name: string }[];
  reviews?: ReviewItem[];
  turns?: Record<string, RunningAgentTurn>;
  onOpenChat: (card: DashboardCard) => void;
  onOpenReviewChat?: (chat: ReviewChat) => void;
  onReview: (id: string) => void;
  onStop: (card: DashboardCard) => Promise<void> | void;
};

function CardElapsed({ id, startedAt }: { id: string; startedAt: number }) {
  const now = useClock(1000);
  return <time id={id} className="shrink-0 text-[10px] text-sky-300 tabular-nums">{elapsedLabel(now - startedAt)}</time>;
}

export function DashboardBoard({
  id,
  loading,
  group,
  sort = "urgency",
  compact = false,
  collapsedColumns = [],
  cards,
  projects,
  reviews = [],
  turns = {},
  onOpenChat,
  onOpenReviewChat,
  onReview,
  onStop,
}: Props) {
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const inspectKey = useDashboardState((state) => state.boardInspectKey);
  const replies = useDashboardState((state) => state.replies);
  const columns = groupBoardCards(cards, group, projects, sort);
  const collapsedSet = new Set(collapsedColumns);

  const inspectedCard = inspectKey ? cards.find((c) => c.key === inspectKey) ?? null : null;
  const inspectedReview = inspectedCard?.reviewId ? reviews.find((r) => r.id === inspectedCard.reviewId) : undefined;

  const toggleCollapse = (columnId: string) => {
    const next = collapsedSet.has(columnId)
      ? collapsedColumns.filter((item) => item !== columnId)
      : [...collapsedColumns, columnId];
    writeDashboardView({ collapsedColumns: next });
  };

  const run = async (card: DashboardCard, action: (card: DashboardCard) => Promise<void> | void) => {
    if (busy[card.key]) return;
    setBusy((current) => ({ ...current, [card.key]: true }));
    try {
      await action(card);
    } finally {
      setBusy((current) => {
        const next = { ...current };
        delete next[card.key];
        return next;
      });
    }
  };

  const handleCardKeyDown = (event: KeyboardEvent<HTMLButtonElement>, colIndex: number, cardIndex: number, card: DashboardCard) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "o" || event.key === "O") {
      event.preventDefault();
      onOpenChat(card);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const col = columns[colIndex];
      const next = col?.cards[cardIndex + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) {
        event.preventDefault();
        document.getElementById(`${id}-card-${next.key}-open`)?.focus();
      }
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const step = event.key === "ArrowRight" ? 1 : -1;
      for (let idx = colIndex + step; idx >= 0 && idx < columns.length; idx += step) {
        const col = columns[idx];
        if (!collapsedSet.has(col.id) && col.cards.length) {
          event.preventDefault();
          const target = col.cards[Math.min(cardIndex, col.cards.length - 1)];
          document.getElementById(`${id}-card-${target.key}-open`)?.focus();
          return;
        }
      }
    }
  };

  if (loading && cards.length === 0) {
    return <p id={`${id}-loading`} className="px-4 py-3 text-xs text-zinc-500">Loading chats...</p>;
  }
  if (group === "provider" && columns.length === 0) {
    return <p id={`${id}-empty`} className="px-4 py-3 text-xs text-zinc-400">No agent chats to place on the board.</p>;
  }

  return (
    <div id={id} className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <div id={`${id}-columns-wrap`} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div id={`${id}-columns`} className="flex min-h-0 min-w-0 flex-1 overflow-x-auto">
          {columns.map((column, colIndex) => {
            const collapsed = collapsedSet.has(column.id);
            const dotClass = column.id === "waiting" ? "bg-amber-400"
              : column.id === "running" ? "bg-sky-400"
                : column.id === "failure" ? "bg-red-400" : "bg-zinc-600";
            if (collapsed) {
              return (
                <section
                  id={`${id}-column-${column.id}`}
                  key={column.id}
                  className="flex min-h-0 w-10 shrink-0 flex-col items-center border-r border-zinc-800 bg-zinc-900/20 py-2 last:border-r-0"
                >
                  <button
                    id={`${id}-column-${column.id}-expand`}
                    type="button"
                    title={`Expand ${column.label} (${column.cards.length})`}
                    aria-label={`Expand ${column.label} column (${column.cards.length} chats)`}
                    onClick={() => toggleCollapse(column.id)}
                    className="flex flex-col items-center gap-2 rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-1 focus-visible:outline-sky-500"
                  >
                    <ChevronRight id={`${id}-column-${column.id}-expand-icon`} size={13} />
                    <span id={`${id}-column-${column.id}-dot`} className={cn("size-1.5 rounded-full", dotClass)} />
                    <span id={`${id}-column-${column.id}-count`} className="text-[11px] tabular-nums">{column.cards.length}</span>
                    <span
                      id={`${id}-column-${column.id}-title`}
                      className="mt-1 text-[11px] font-medium text-zinc-400 [writing-mode:vertical-rl]"
                    >
                      {column.label}
                    </span>
                  </button>
                </section>
              );
            }
            return (
              <section
                id={`${id}-column-${column.id}`}
                key={column.id}
                className="flex min-h-0 w-80 max-w-[94%] shrink-0 grow flex-col border-r border-zinc-800 last:border-r-0"
              >
                <header id={`${id}-column-${column.id}-header`} className="flex h-9 shrink-0 items-center gap-2 px-3">
                  <span id={`${id}-column-${column.id}-dot`} className={cn("size-1.5 shrink-0 rounded-full", dotClass)} />
                  <h2 id={`${id}-column-${column.id}-title`} className="min-w-0 flex-1 truncate text-[12px] font-medium text-zinc-300">{column.label}</h2>
                  <span id={`${id}-column-${column.id}-count`} className="tabular-nums text-[11px] text-zinc-500">{column.cards.length}</span>
                  <button
                    id={`${id}-column-${column.id}-collapse`}
                    type="button"
                    title={`Collapse ${column.label}`}
                    aria-label={`Collapse ${column.label} column`}
                    onClick={() => toggleCollapse(column.id)}
                    className="flex size-5 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 focus-visible:outline-1 focus-visible:outline-sky-500"
                  >
                    <ChevronLeft id={`${id}-column-${column.id}-collapse-icon`} size={12} />
                  </button>
                </header>
                <div id={`${id}-column-${column.id}-cards`} className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
                  {column.cards.length === 0 ? (
                    <p id={`${id}-column-${column.id}-empty`} className="px-2 py-2 text-[11px] text-zinc-600">No chats</p>
                  ) : column.cards.map((card, cardIndex) => {
                    const selected = inspectKey === card.key;
                    const draft = Boolean(replies[card.key]);
                    const turn = turns[activityKey(card.projectPath, card.agent, card.session)];
                    const started = card.kind === "running"
                      ? liveChat({ project: card.projectPath, agent: card.agent, session: card.session, recordId: card.recordId })?.running?.startedAt ?? turn?.startedAt
                      : null;
                    return (
                      <div
                        id={`${id}-card-${card.key}`}
                        key={card.key}
                        className={cn(
                          "group mb-2 rounded-lg border border-zinc-800 px-2.5 hover:bg-zinc-900 focus-within:bg-zinc-900",
                          compact ? "py-1.5" : "py-2.5",
                          selected && "border-sky-500/60 bg-sky-500/5",
                        )}
                      >
                        <div id={`${id}-card-${card.key}-row`} className="flex items-start gap-1.5">
                          <button
                            id={`${id}-card-${card.key}-open`}
                            type="button"
                            aria-pressed={selected}
                            title={`${card.title}\n${card.projectPath}\n${card.agentLabel} · ${cardStatusLabel(card)}\nClick to inspect, O to open in Agent`}
                            onClick={() => setBoardInspect(selected ? null : card.key)}
                            onDoubleClick={() => onOpenChat(card)}
                            onKeyDown={(event) => handleCardKeyDown(event, colIndex, cardIndex, card)}
                            className="flex min-w-0 flex-1 flex-col gap-1 text-left focus-visible:outline-1 focus-visible:outline-sky-500"
                          >
                            <span id={`${id}-card-${card.key}-title-row`} className="flex w-full min-w-0 items-center gap-1.5">
                              <DashboardStatusIcon id={`${id}-card-${card.key}-status-icon`} card={card} />
                              <span id={`${id}-card-${card.key}-title`} className="min-w-0 flex-1 truncate text-[13px] text-zinc-100">{card.title}</span>
                              {draft ? <FileText id={`${id}-card-${card.key}-draft`} size={11} aria-label="Unsent reply" className="shrink-0 text-sky-300" /> : null}
                              {started != null ? (
                                <CardElapsed id={`${id}-card-${card.key}-elapsed`} startedAt={started} />
                              ) : card.lastUsed ? (
                                <Age id={`${id}-card-${card.key}-age`} at={card.lastUsed} className="text-[10px]" />
                              ) : null}
                            </span>
                            <span id={`${id}-card-${card.key}-meta`} className="flex w-full min-w-0 items-center gap-1 pl-5 text-[11px] text-zinc-500">
                              {hasAgentBrand(card.agent) ? (
                                <AgentBrandIcon id={`${id}-card-${card.key}-icon`} agent={card.agent} className="size-3" />
                              ) : (
                                <span id={`${id}-card-${card.key}-icon`} className="size-3 shrink-0 rounded-sm bg-zinc-700" />
                              )}
                              <span id={`${id}-card-${card.key}-project`} className="truncate">{card.projectName}</span>
                              <span id={`${id}-card-${card.key}-sep`} className="text-zinc-700">·</span>
                              <span id={`${id}-card-${card.key}-provider`} className="truncate">{card.agentLabel}</span>
                              {card.model ? <span id={`${id}-card-${card.key}-model`} className="truncate">· {card.model}</span> : null}
                            </span>
                            {card.permissionTitle || card.detail ? (
                              <span
                                id={`${id}-card-${card.key}-status`}
                                className={cn(
                                  "w-full truncate pl-5 text-xs",
                                  card.approval || card.question || card.plan || card.kind === "attention" ? "text-amber-300"
                                    : card.kind === "running" ? "text-sky-300"
                                      : card.kind === "failure" ? "text-red-400" : "text-zinc-500",
                                )}
                              >
                                {card.permissionTitle || card.detail || cardStatusLabel(card)}
                              </span>
                            ) : (
                              <span id={`${id}-card-${card.key}-status`} className="sr-only">{cardStatusLabel(card)}</span>
                            )}
                          </button>
                          <DashboardCardActions
                            id={`${id}-card-${card.key}-actions`}
                            card={card}
                            busy={Boolean(busy[card.key])}
                            onOpen={() => onOpenChat(card)}
                            onReview={() => {
                              if (card.reviewId && reviews.some((r) => r.id === card.reviewId)) {
                                setBoardInspect(card.key);
                              } else if (card.reviewId) {
                                onReview(card.reviewId);
                              }
                            }}
                            onStop={() => { void run(card, onStop); }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
        {loading ? <p id={`${id}-refreshing`} className="px-4 pb-2 text-[11px] text-zinc-600">Refreshing chats...</p> : null}
      </div>

      {inspectedCard ? (
        <BoardPeekDrawer
          id={`${id}-drawer`}
          card={inspectedCard}
          turn={turns[activityKey(inspectedCard.projectPath, inspectedCard.agent, inspectedCard.session)]}
          review={inspectedReview}
          onOpenChat={onOpenChat}
          onOpenReviewChat={(chat) => {
            if (onOpenReviewChat) onOpenReviewChat(chat);
            else onOpenChat(inspectedCard);
          }}
          onClose={() => {
            const key = inspectedCard.key;
            setBoardInspect(null);
            document.getElementById(`${id}-card-${key}-open`)?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </div>
  );
}
