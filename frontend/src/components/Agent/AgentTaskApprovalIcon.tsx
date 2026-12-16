import { CircleAlert } from "lucide-react";
import { cn } from "../../lib/cn";

export function AgentTaskApprovalIcon({ id, size = 12, className }: { id: string; size?: number; className?: string }) {
  return <CircleAlert id={id} size={size} aria-label="Waiting for terminal task approval" className={cn("shrink-0 text-amber-300", className)} />;
}
