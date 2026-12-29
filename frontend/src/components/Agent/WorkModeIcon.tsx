import { Bot, Bug, Coins, GitBranch, ListTree, MessageCircle, ShieldCheck, Users, Zap } from "lucide-react";
import type { WorkModeId } from "../../lib/agent-work-modes";

export const WORK_MODE_COLORS: Record<string, string> = {
  plan: "text-yellow-400",
  ask: "text-green-400",
  agent: "text-purple-400",
  cheap: "text-emerald-400",
  jev: "text-sky-300",
  simple: "text-sky-400",
  debug: "text-orange-400",
  swarm: "text-red-400",
};

export function workModeColor(id: string) {
  return WORK_MODE_COLORS[id] ?? "text-violet-300";
}

export function WorkModeIcon({ id, mode, className }: { id: string; mode: WorkModeId; className?: string }) {
  const props = { id, size: 12, className };
  if (mode === "security-test") return <ShieldCheck {...props} />;
  if (mode === "plan") return <ListTree {...props} />;
  if (mode === "ask") return <MessageCircle {...props} />;
  if (mode === "debug") return <Bug {...props} />;
  if (mode === "swarm") return <Users {...props} />;
  if (mode === "cheap") return <Coins {...props} />;
  if (mode === "jev") return <GitBranch {...props} />;
  if (mode === "simple") return <Zap {...props} />;
  return <Bot {...props} />;
}
