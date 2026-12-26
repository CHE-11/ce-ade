import { Button } from "../../Button";
import { cardActionLabel, type ProjectsTabCard } from "./projects-board";

type Props = {
  id: string;
  card: ProjectsTabCard;
  busy: boolean;
  onOpen: () => void;
  onAllow: () => void;
  onDeny: () => void;
  onStop: () => void;
};

export function ProjectsTabActions({ id, card, busy, onOpen, onAllow, onDeny, onStop }: Props) {
  if (card.permissionRequestId) {
    return (
      <span id={id} className="flex shrink-0 items-center gap-1">
        <Button
          id={`${id}-allow`}
          size="xs"
          variant="primary"
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            onAllow();
          }}
        >
          Allow
        </Button>
        <Button
          id={`${id}-deny`}
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            onDeny();
          }}
        >
          Deny
        </Button>
      </span>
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
