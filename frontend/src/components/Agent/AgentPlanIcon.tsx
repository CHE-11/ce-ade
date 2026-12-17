import { FileText } from "lucide-react";
import { cn } from "../../lib/cn";

export function AgentPlanIcon({ id, size = 12, className }: { id: string; size?: number; className?: string }) {
  return <FileText id={id} size={size} aria-label="Plan awaiting review" className={cn("shrink-0 text-yellow-400", className)} />;
}
