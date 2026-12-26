import { useState } from "react";
import { AgentBrandIcon, hasAgentBrand } from "../../Agent/AgentBrandIcon";
import { cn } from "../../../lib/cn";
import { cardStatusLabel, groupBoardCards, type ProjectsTabCard } from "./projects-board";
import type { ProjectsBoardGroup } from "./projects-tab-view";
import { ProjectsTabActions } from "./ProjectsTabActions";
import { ProjectsTabStatusIcon } from "./ProjectsTabStatusIcon";

type Props = {
  id: string;
  loading: boolean;
  error: string | null;
  group: ProjectsBoardGroup;
  cards: ProjectsTabCard[];
  projects: { id: string; name: string }[];
  onOpenChat: (card: ProjectsTabCard) => void;
  onAllow: (card: ProjectsTabCard) => Promise<void> | void;
  onDeny: (card: ProjectsTabCard) => Promise<void> | void;
  onStop: (card: ProjectsTabCard) => Promise<void> | void;
};

export function ProjectsBoardPanelView({
  id, loading, error, group, cards, projects, onOpenChat, onAllow, onDeny, onStop,
}: Props) {
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const columns = groupBoardCards(cards, group, projects);

  const run = async (card: ProjectsTabCard, action: (card: ProjectsTabCard) => Promise<void> | void) => {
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

  if (loading && cards.length === 0) {
    return <p id={`${id}-loading`} className="px-4 py-3 text-xs text-zinc-500">Loading chats...</p>;
  }
  if (group === "provider" && columns.length === 0) {
    return <p id={`${id}-empty`} className="px-4 py-3 text-xs text-zinc-600">No agent chats to place on the board.</p>;
  }

  return (
    <div id={id} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {error ? <p id={`${id}-error`} className="px-4 py-1 text-xs text-red-400">{error}</p> : null}
      <div id={`${id}-columns`} className="flex min-h-0 min-w-0 flex-1 overflow-x-auto">
        {columns.map((column) => (
          <section
            id={`${id}-column-${column.id}`}
            key={column.id}
            className="flex min-h-0 w-72 shrink-0 flex-col border-r border-zinc-800"
          >
            <header id={`${id}-column-${column.id}-header`} className="flex h-9 shrink-0 items-center gap-2 px-3">
              <span
                id={`${id}-column-${column.id}-dot`}
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  column.id === "waiting" ? "bg-amber-400"
                    : column.id === "running" ? "bg-sky-400"
                      : column.id === "failure" ? "bg-red-400" : "bg-zinc-600",
                )}
              />
              <h2 id={`${id}-column-${column.id}-title`} className="min-w-0 flex-1 truncate text-[12px] font-medium text-zinc-300">{column.label}</h2>
              <span id={`${id}-column-${column.id}-count`} className="tabular-nums text-[11px] text-zinc-500">{column.cards.length}</span>
            </header>
            <div id={`${id}-column-${column.id}-cards`} className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
              {column.cards.length === 0 ? (
                <p id={`${id}-column-${column.id}-empty`} className="px-2 py-2 text-[11px] text-zinc-600">No chats</p>
              ) : column.cards.map((card) => (
                <div
                  id={`${id}-card-${card.key}`}
                  key={card.key}
                  className="group mb-0.5 rounded-md px-2 py-1.5 hover:bg-zinc-900"
                >
                  <div id={`${id}-card-${card.key}-row`} className="flex items-start gap-1.5">
                    <button
                      id={`${id}-card-${card.key}-open`}
                      type="button"
                      onClick={() => onOpenChat(card)}
                      className="flex min-w-0 flex-1 flex-col gap-1 text-left focus-visible:outline-1 focus-visible:outline-sky-500"
                    >
                      <span id={`${id}-card-${card.key}-title-row`} className="flex min-w-0 items-center gap-1.5">
                        <ProjectsTabStatusIcon id={`${id}-card-${card.key}-status-icon`} card={card} />
                        <span id={`${id}-card-${card.key}-title`} className="truncate text-[13px] text-zinc-100">{card.title}</span>
                      </span>
                      <span id={`${id}-card-${card.key}-meta`} className="flex min-w-0 items-center gap-1 pl-5 text-[11px] text-zinc-500">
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
                            "truncate pl-5 text-[11px]",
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
                    <ProjectsTabActions
                      id={`${id}-card-${card.key}-actions`}
                      card={card}
                      busy={Boolean(busy[card.key])}
                      onOpen={() => onOpenChat(card)}
                      onAllow={() => { void run(card, onAllow); }}
                      onDeny={() => { void run(card, onDeny); }}
                      onStop={() => { void run(card, onStop); }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
      {loading ? <p id={`${id}-refreshing`} className="px-4 pb-2 text-[11px] text-zinc-600">Refreshing chats...</p> : null}
    </div>
  );
}
