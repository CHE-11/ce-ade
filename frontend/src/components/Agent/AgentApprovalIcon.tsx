import { CircleAlert } from "lucide-react";
import { cn } from "../../lib/cn";

export function AgentApprovalIcon({ id, size = 12, className }: { id: string; size?: number; className?: string }) {
  return <CircleAlert id={id} size={size} aria-label="Waiting for approval" className={cn("shrink-0 text-amber-300", className)} />;
}
