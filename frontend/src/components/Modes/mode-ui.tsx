import {
  Bot,
  Bug,
  Coins,
  Cpu,
  Flag,
  GitBranch,
  GitFork,
  GitMerge,
  ListTree,
  MessageCircle,
  SearchCheck,
  ShieldCheck,
  Users,
  Workflow,
  Zap,
} from "lucide-react";
import type { ModeDefinition, ModeEdgeWhen, ModeNodeKind } from "../../../../types/git";
import { engineOf } from "../../lib/agent-modes";
import { cn } from "../../lib/cn";
import { AgentBrandIcon, hasAgentBrand } from "../Agent/AgentBrandIcon";

export type NodeKindMeta = {
  kind: ModeNodeKind;
  label: string;
  shortLabel: string;
  hint: string;
  cardClass: string;
  badgeClass: string;
  accentClass: string;
  editable: boolean;
  runsAgent: boolean;
};

export const NODE_KIND_META: Record<ModeNodeKind, NodeKindMeta> = {
  turn: {
    kind: "turn",
    label: "Agent step",
    shortLabel: "Step",
    hint: "Run an agent turn with its own provider, model, and instruction.",
    cardClass: "border-violet-800/70 bg-violet-950/35 hover:border-violet-600/80",
    badgeClass: "bg-violet-950 text-violet-200 border border-violet-800/70",
    accentClass: "text-violet-300",
    editable: true,
    runsAgent: true,
  },
  review: {
    kind: "review",
    label: "Review",
    shortLabel: "Review",
    hint: "Read-only critique step. Output FIX to trigger conditional fix branches.",
    cardClass: "border-emerald-600/50 bg-emerald-950/35 hover:border-emerald-500/70",
    badgeClass: "bg-emerald-950 text-emerald-300 border border-emerald-600/50",
    accentClass: "text-emerald-300",
    editable: true,
    runsAgent: true,
  },
  verify: {
    kind: "verify",
    label: "Verify",
    shortLabel: "Verify",
    hint: "Read-only verification step. Output FAILED or BLOCKED on failure.",
    cardClass: "border-emerald-600/50 bg-emerald-950/35 hover:border-emerald-500/70",
    badgeClass: "bg-emerald-950 text-emerald-300 border border-emerald-600/50",
    accentClass: "text-emerald-300",
    editable: true,
    runsAgent: true,
  },
  jev: {
    kind: "jev",
    label: "Jev router",
    shortLabel: "Jev",
    hint: "Runs first. Sends prompt text to TypeSafe. Routine, low-risk work uses a lighter model when available. Other work keeps the selected model. Set the key in Settings → Decision Models.",
    cardClass: "border-sky-800 bg-sky-950/35 hover:border-sky-500",
    badgeClass: "border border-sky-700 bg-sky-950 text-sky-200",
    accentClass: "text-sky-300",
    editable: true,
    runsAgent: false,
  },
  route: {
    kind: "route",
    label: "Router",
    shortLabel: "Route",
    hint: "Triage step that can branch via ESCALATE, FIX, or FAILED prefixes.",
    cardClass: "border-amber-900/80 bg-amber-950/35 hover:border-amber-400/60",
    badgeClass: "bg-amber-950 text-amber-200 border border-amber-900/80",
    accentClass: "text-amber-300",
    editable: true,
    runsAgent: true,
  },
  parallel: {
    kind: "parallel",
    label: "Parallel split",
    shortLabel: "Parallel",
    hint: "Fan out to multiple agent steps that run simultaneously.",
    cardClass: "border-sky-800/70 bg-sky-950/35 hover:border-sky-500/70",
    badgeClass: "bg-sky-950 text-sky-300 border border-sky-800/70",
    accentClass: "text-sky-300",
    editable: true,
    runsAgent: false,
  },
  join: {
    kind: "join",
    label: "Join",
    shortLabel: "Join",
    hint: "Wait for all incoming parallel branches and combine their reports.",
    cardClass: "border-zinc-700 bg-zinc-900/90 hover:border-zinc-600",
    badgeClass: "bg-zinc-900 text-zinc-300 border border-zinc-700",
    accentClass: "text-zinc-300",
    editable: true,
    runsAgent: false,
  },
  engine: {
    kind: "engine",
    label: "Built-in engine",
    shortLabel: "Engine",
    hint: "Coordinated by ce-ade's built-in engine. Clone this mode to customize freely.",
    cardClass: "border-red-900/80 bg-red-950/35 hover:border-red-600/60",
    badgeClass: "bg-red-950 text-red-300 border border-red-900/80",
    accentClass: "text-red-300",
    editable: false,
    runsAgent: false,
  },
  finish: {
    kind: "finish",
    label: "Final reply",
    shortLabel: "Finish",
    hint: "Produces the visible reply in your active chat session.",
    cardClass: "border-sky-800/80 bg-sky-950/40 hover:border-sky-500/70",
    badgeClass: "bg-sky-950 text-sky-300 border border-sky-800/70",
    accentClass: "text-sky-300",
    editable: false,
    runsAgent: true,
  },
};

export const EDITABLE_NODE_KINDS: readonly ModeNodeKind[] = [
  "turn",
  "review",
  "verify",
  "route",
  "jev",
  "parallel",
  "join",
];

export const EDGE_CONDITIONS: { value: ModeEdgeWhen; label: string; short: string; badgeClass: string; strokeClass: string }[] = [
  { value: "always", label: "Always", short: "", badgeClass: "border-zinc-700 bg-zinc-900 text-zinc-300", strokeClass: "text-zinc-600" },
  { value: "on-fix", label: "On FIX", short: "on FIX", badgeClass: "border-amber-900 bg-amber-950 text-amber-200", strokeClass: "text-amber-400" },
  { value: "on-escalate", label: "On ESCALATE", short: "on ESCALATE", badgeClass: "border-violet-800 bg-violet-950 text-violet-200", strokeClass: "text-violet-300" },
  { value: "on-fail", label: "On FAILED / BLOCKED", short: "on FAIL", badgeClass: "border-red-900 bg-red-950 text-red-300", strokeClass: "text-red-400" },
];

export function edgeConditionMeta(when: ModeEdgeWhen) {
  return EDGE_CONDITIONS.find((item) => item.value === when) ?? EDGE_CONDITIONS[0];
}

export function NodeKindIcon({ id, kind, size = 13, className }: { id: string; kind: ModeNodeKind; size?: number; className?: string }) {
  const props = { id, size, className: cn("shrink-0", NODE_KIND_META[kind].accentClass, className) };
  switch (kind) {
    case "review":
      return <SearchCheck {...props} />;
    case "verify":
      return <ShieldCheck {...props} />;
    case "jev":
    case "route":
      return <GitBranch {...props} />;
    case "parallel":
      return <GitFork {...props} />;
    case "join":
      return <GitMerge {...props} />;
    case "engine":
      return <Cpu {...props} />;
    case "finish":
      return <Flag {...props} />;
    default:
      return <Bot {...props} />;
  }
}

export function ModeGlyph({ id, mode, size = 13, className }: { id: string; mode: ModeDefinition; size?: number; className?: string }) {
  const props = { id, size, className: cn("shrink-0", className) };
  if (mode.id === "plan") return <ListTree {...props} className={cn("shrink-0 text-amber-300", className)} />;
  if (mode.id === "ask") return <MessageCircle {...props} className={cn("shrink-0 text-emerald-400", className)} />;
  if (mode.id === "debug") return <Bug {...props} className={cn("shrink-0 text-amber-400", className)} />;
  if (mode.id === "swarm") return <Users {...props} className={cn("shrink-0 text-red-400", className)} />;
  if (mode.id === "jev") return <GitBranch {...props} className={cn("shrink-0 text-sky-300", className)} />;
  if (mode.id === "cheap") return <Coins {...props} className={cn("shrink-0 text-emerald-300", className)} />;
  if (mode.id === "simple") return <Zap {...props} className={cn("shrink-0 text-sky-400", className)} />;
  if (mode.id === "agent") return <Bot {...props} className={cn("shrink-0 text-violet-300", className)} />;
  return engineOf(mode) === "pipeline"
    ? <Workflow {...props} className={cn("shrink-0 text-sky-300", className)} />
    : <Bot {...props} className={cn("shrink-0 text-violet-300", className)} />;
}

export function ProviderGlyph({
  id,
  agent,
  label,
  size = "sm",
  className,
}: {
  id: string;
  agent: string;
  label?: string;
  size?: "xs" | "sm";
  className?: string;
}) {
  const iconSize = size === "xs" ? "size-3" : "size-3.5";
  if (hasAgentBrand(agent)) {
    return <AgentBrandIcon id={id} agent={agent} className={cn(iconSize, className)} />;
  }
  const initial = ((label ?? agent).trim()[0] ?? "?").toUpperCase();
  return (
    <span
      id={id}
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-sm border border-zinc-700 bg-zinc-800 font-semibold text-zinc-200",
        size === "xs" ? "size-3.5 text-[8px]" : "size-4 text-[9px]",
        className,
      )}
    >
      {initial}
    </span>
  );
}

export function engineLabel(engine: ReturnType<typeof engineOf>): string {
  switch (engine) {
    case "cheap":
      return "Cheap engine";
    case "swarm":
      return "Swarm engine";
    case "pipeline":
      return "Multi-step pipeline";
    default:
      return "Single turn";
  }
}

export function executableStepCount(mode: ModeDefinition): number {
  return mode.graph.nodes.filter((node) => node.kind !== "engine" && node.kind !== "join").length;
}
