import { Button } from "../Button";
import { cardActionLabel, type DashboardCard } from "./dashboard-cards";

type Props = {
  id: string;
  card: DashboardCard;
  busy: boolean;
  onOpen: () => void;
  onReview: () => void;
  onStop: () => void;
};

export function DashboardCardActions({ id, card, busy, onOpen, onReview, onStop }: Props) {
  if (card.reviewId) {
    return (
      <Button id={`${id}-review`} size="xs" variant="secondary" onClick={onReview}>
        {card.approval ? "Review" : "Answer"}
      </Button>
    );
  }
  if (card.kind === "running" && !card.approval && !card.question && !card.plan) {
    return (
      <span id={id} className="flex shrink-0 items-center">
        <Button
          id={`${id}-stop`}
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            onStop();
          }}
        >
          Stop
        </Button>
      </span>
    );
  }
  const urgent = card.approval || card.question || card.plan || card.kind === "attention" || card.kind === "failure";
  return (
    <Button
      id={`${id}-open`}
      size="xs"
      variant="ghost"
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
      className={urgent ? "text-zinc-200" : "text-zinc-500 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"}
    >
      {cardActionLabel(card)}
    </Button>
  );
}
