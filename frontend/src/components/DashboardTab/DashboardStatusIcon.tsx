import { Circle, CircleCheck, CircleSlash, CircleX, FileText, Loader2, MessageCircleQuestion, ShieldAlert, type LucideIcon } from "lucide-react";
import { cn } from "../../lib/cn";
import { cardStatusLabel, type DashboardCard } from "./dashboard-cards";

type Status = Pick<DashboardCard, "approval" | "question" | "plan" | "kind" | "label" | "draft" | "permissionRequestId">;

function statusMark(card: Status): [LucideIcon, string] {
  if (card.approval) return [ShieldAlert, "text-amber-300"];
  if (card.question) return [MessageCircleQuestion, "text-sky-300"];
  if (card.kind === "failure") return [CircleX, "text-red-400"];
  if (card.plan) return [FileText, "text-amber-300"];
  if (card.kind === "attention") return [CircleCheck, "text-emerald-400"];
  if (card.kind === "running") return [Loader2, "text-sky-300 motion-safe:animate-spin"];
  if (card.kind === "cancelled") return [CircleSlash, "text-zinc-500"];
  return [Circle, "text-zinc-600"];
}

export function DashboardStatusIcon({ id, card }: { id: string; card: DashboardCard }) {
  const [Icon, tone] = statusMark(card);
  return <Icon id={id} size={14} aria-label={cardStatusLabel(card)} role="img" className={cn("shrink-0", tone)} />;
}
