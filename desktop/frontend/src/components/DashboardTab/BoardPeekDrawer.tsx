import { ArrowUpRight, X } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import type { RunningAgentTurn } from "../../../../types/agents";
import { messageOf } from "../../lib/tree";
import { Button } from "../Button";
import { ChatPeek } from "./ChatPeek";
import { cardStatusLabel, type DashboardCard } from "./dashboard-cards";
import { IconButton, ProviderIcon } from "./DashboardParts";
import { DashboardStatusIcon } from "./DashboardStatusIcon";
import { ReviewCard, type ReviewActions } from "./ReviewCard";
import type { ReviewChat, ReviewItem } from "./review-queue";

const STEADY_MS = 450;

type Props = {
  id: string;
  card: DashboardCard;
  turn: RunningAgentTurn | undefined;
  review: ReviewItem | undefined;
  onOpenChat: (card: DashboardCard) => void;
  onOpenReviewChat: (chat: ReviewChat) => void;
  onClose: () => void;
};

export function BoardPeekDrawer({ id, card, turn, review, onOpenChat, onOpenReviewChat, onClose }: Props) {
  const openedAt = useRef(performance.now());
  useEffect(() => {
    openedAt.current = performance.now();
  }, [card.key, review?.id]);

  const actions = useMemo<ReviewActions>(() => ({
    blocked: () => (performance.now() - openedAt.current < STEADY_MS
      ? "This request just opened. Activate again to confirm your answer."
      : null),
    openChat: onOpenReviewChat,
    answer: async (_requestId, _outcome, send) => {
      try {
        await send();
        return null;
      } catch (caught) {
        return messageOf(caught);
      }
    },
  }), [onOpenReviewChat]);

  return (
    <aside
      id={id}
      aria-label={`Inspect ${card.title}`}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      className="flex min-h-0 w-full shrink-0 flex-col border-l border-zinc-800 bg-zinc-950 @3xl:w-[440px] @5xl:w-[500px] max-@3xl:absolute max-@3xl:inset-y-0 max-@3xl:right-0 max-@3xl:z-20 max-@3xl:max-w-[92%] max-@3xl:shadow-2xl"
    >
      <header id={`${id}-header`} className="flex shrink-0 items-start gap-2 border-b border-zinc-800 px-3.5 py-2.5">
        <ProviderIcon id={`${id}-provider`} agent={card.agent} className="mt-0.5 size-4" />
        <div id={`${id}-heading`} className="min-w-0 flex-1">
          <div id={`${id}-title-row`} className="flex items-center gap-1.5">
            <DashboardStatusIcon id={`${id}-status-icon`} card={card} />
            <h2 id={`${id}-title`} className="truncate text-[13px] font-medium text-zinc-100">{card.title}</h2>
          </div>
          <p id={`${id}-meta`} className="mt-0.5 truncate text-[11px] text-zinc-400">
            {card.projectName} · {card.agentLabel}
            {card.model ? ` · ${card.model}` : ""} · {cardStatusLabel(card)}
          </p>
        </div>
        <div id={`${id}-header-actions`} className="flex shrink-0 items-center gap-1">
          <Button id={`${id}-open`} size="xs" variant="secondary" title="Open in Agent (O)" onClick={() => onOpenChat(card)}>
            <ArrowUpRight id={`${id}-open-icon`} size={12} /> Open
          </Button>
          <IconButton id={`${id}-close`} icon={X} label="Close inspector (Esc)" onClick={onClose} />
        </div>
      </header>
      <div id={`${id}-body`} className="min-h-0 flex-1 overflow-y-auto">
        {review ? (
          <div id={`${id}-review`} className="border-b border-zinc-800">
            <ReviewCard
              id={`${id}-review-card`}
              entry={{ item: review }}
              tabbable
              actions={actions}
            />
          </div>
        ) : null}
        <ChatPeek id={`${id}-peek`} card={card} turn={turn} onOpen={() => onOpenChat(card)} />
      </div>
    </aside>
  );
}
