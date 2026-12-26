import { Circle, CircleAlert, CircleDashed, CircleX } from "lucide-react";
import { cardWaiting, type ProjectsTabCard } from "./projects-board";

export function ProjectsTabStatusIcon({ id, card }: { id: string; card: ProjectsTabCard }) {
  if (cardWaiting(card)) return <CircleAlert id={id} size={13} className="shrink-0 text-amber-300" />;
  if (card.kind === "running") return <CircleDashed id={id} size={13} className="shrink-0 text-sky-300" />;
  if (card.kind === "failure") return <CircleX id={id} size={13} className="shrink-0 text-red-400" />;
  return <Circle id={id} size={13} className="shrink-0 text-zinc-600" />;
}
