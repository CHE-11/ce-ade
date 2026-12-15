import { MessageCircleQuestion } from "lucide-react";
import { cn } from "../../lib/cn";

export function AgentQuestionIcon({ id, size = 12, className }: { id: string; size?: number; className?: string }) {
  return <MessageCircleQuestion id={id} size={size} aria-label="Waiting for your answer" className={cn("shrink-0 text-sky-300", className)} />;
}
